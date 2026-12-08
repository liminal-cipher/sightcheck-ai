"""Draft seat positions and glyph-shape sequences from a CAD vector seat plan.

For plans such as the NTOK Dalorum drawings: seats are repeated stroked
chair shapes and seat labels are filled glyph outlines (vector paths), not
text. Nothing here reads a character. The script

1. joins touching stroked paths into components and keeps the repeated
   closed shapes that enclose a label: these are the seats;
2. assigns each filled glyph outline to the seat that encloses it and orders
   a seat's glyphs left to right, marking orders it cannot settle;
3. clusters all glyph outlines by shape (translation and scale normalized,
   never rotation normalized, so 6/9 and M/W stay apart) into classes;
4. reads labels that are real text (e.g. box seat numbers) from the PDF text
   layer, as extract_seats.py does.

Output, per plan: <stem>.vector-seats.json/.csv (positions, orientation and
glyph class sequence per seat), <stem>.overlay.png for visual review, and for
the whole run a glyph sheet (every class with examples) plus a
glyph-names.csv template where a human names each class once. When seats
carry text-only numbers, zone-names.csv asks the human to name each group of
them. apply_glyph_names.py turns the named classes into seat labels.

When several PDFs are given, their glyphs are clustered together so one
naming covers the venue. The script exits with code 2, and writes nothing,
when a plan has no repeated seat shape enclosing labels.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import cv2
import fitz
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ENDPOINT_TOLERANCE_PT = 0.5
CURVE_SAMPLES = 8
GLYPH_RASTER = 32
SUPERSAMPLE = 4


class NoSeatShapeError(RuntimeError):
    """The plan has no repeated closed shape that encloses labels."""


# ---------------------------------------------------------------- geometry

def bezier(p0, p1, p2, p3, n=CURVE_SAMPLES):
    t = np.linspace(0, 1, n + 1)[1:, None]
    a, b, c, d = (np.array(p, float) for p in (p0, p1, p2, p3))
    return list(map(tuple, (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d))


def polygon_area_centroid(points):
    pts = np.asarray(points, float)
    x, y = pts[:, 0], pts[:, 1]
    xn, yn = np.roll(x, -1), np.roll(y, -1)
    cross = x * yn - xn * y
    area = cross.sum() / 2
    if abs(area) < 1e-9:
        return 0.0, float(pts[:, 0].mean()), float(pts[:, 1].mean())
    return abs(area), ((x + xn) * cross).sum() / (6 * area), ((y + yn) * cross).sum() / (6 * area)


def point_in_polygon(pt, poly):
    x, y = pt
    inside = False
    n = len(poly)
    for i in range(n):
        x0, y0 = poly[i]
        x1, y1 = poly[(i + 1) % n]
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            inside = not inside
    return inside


def bbox(points):
    pts = np.asarray(points, float)
    return [float(pts[:, 0].min()), float(pts[:, 1].min()), float(pts[:, 0].max()), float(pts[:, 1].max())]


def bbox_union(boxes):
    return [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]


def center(box):
    return ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)


# ---------------------------------------------------------------- PDF input

def _pt(p, matrix):
    a, b, c, d, e, f = matrix  # plain arithmetic: fitz.Point * Matrix is slow over 100k points
    return (a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f)


def drawing_record(drawing, matrix):
    """One PDF path as {'kind', 'color', 'segments': [[(x, y), ...]], 'subpaths': [[(x, y), ...]]}.

    segments: one polyline per path item (curves sampled), used for stroke
    connectivity. subpaths: closed outlines for filled shapes. Coordinates are
    in the displayed (rotation-applied) page space.
    """
    segments, subpaths, current = [], [], []
    for item in drawing['items']:
        op = item[0]
        if op == 'l':
            seg = [_pt(item[1], matrix), _pt(item[2], matrix)]
        elif op == 'c':
            seg = [_pt(item[1], matrix)] + bezier(*(_pt(p, matrix) for p in item[1:5]))
        elif op == 're':
            r = item[1]
            seg = [_pt(p, matrix) for p in (r.tl, r.tr, r.br, r.bl, r.tl)]
        elif op == 'qu':
            q = item[1]
            seg = [_pt(p, matrix) for p in (q.ul, q.ur, q.lr, q.ll, q.ul)]
        else:
            continue
        segments.append(seg)
        if current and math.dist(current[-1], seg[0]) > 1e-3:
            subpaths.append(current)
            current = []
        current = current + seg[(1 if current else 0):]
        if op in ('re', 'qu'):
            subpaths.append(current)
            current = []
    if current:
        subpaths.append(current)
    return {'kind': drawing['type'], 'color': drawing.get('color'), 'fill': drawing.get('fill'),
            'segments': segments, 'subpaths': [s for s in subpaths if len(s) >= 3]}


def load_page(pdf_path: Path):
    """Return (page size, path records, text spans) in displayed page coordinates."""
    with fitz.open(pdf_path) as document:
        if len(document) != 1:
            raise ValueError(f'Expected a one-page plan, found {len(document)} pages: {pdf_path}')
        page = document[0]
        matrix = tuple(page.rotation_matrix)
        records = [drawing_record(d, matrix) for d in page.get_drawings()]
        spans = []
        for block in page.get_text('rawdict')['blocks']:
            for line in block.get('lines', []):
                for span in line['spans']:
                    text = ''.join(c['c'] for c in span['chars']).strip()
                    if text:
                        r = fitz.Rect(span['bbox']) * page.rotation_matrix
                        spans.append({'text': text, 'font': span['font'], 'size': round(span['size'], 2),
                                      'bbox': [r.x0, r.y0, r.x1, r.y1]})
        return (page.rect.width, page.rect.height), records, spans


# ---------------------------------------------------------------- seats

def stroke_components(records, tolerance=ENDPOINT_TOLERANCE_PT):
    """Join stroked path items whose endpoints touch; return components with an outline when closed."""
    segments = [seg for r in records if r['kind'] == 's' for seg in r['segments']]
    parent = list(range(len(segments)))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    grid = defaultdict(list)
    for i, seg in enumerate(segments):
        for p in (seg[0], seg[-1]):
            grid[(round(p[0] / tolerance), round(p[1] / tolerance))].append((i, p))
    for (gx, gy), members in grid.items():
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for j, q in grid.get((gx + dx, gy + dy), []):
                    for i, p in members:
                        if math.dist(p, q) <= tolerance:
                            a, b = find(i), find(j)
                            if a != b:
                                parent[a] = b
    groups = defaultdict(list)
    for i in range(len(segments)):
        groups[find(i)].append(i)
    components = []
    for idx in groups.values():
        segs = [segments[i] for i in idx]
        outline = chain_outline(segs, tolerance)
        lengths = sorted(sum(math.dist(a, b) for a, b in zip(s, s[1:])) for s in segs)
        components.append({'segments': segs, 'lengths': lengths, 'length': sum(lengths),
                           'bbox': bbox([p for s in segs for p in s]), 'outline': outline})
    return components


def chain_outline(segs, tolerance):
    """Walk the segments end to end; return the closed polygon, or None if they do not form one loop."""
    if len(segs) < 2 and not (segs and math.dist(segs[0][0], segs[0][-1]) <= tolerance):
        return None
    remaining = list(segs[1:])
    poly = list(segs[0])
    while remaining:
        tail = poly[-1]
        for k, s in enumerate(remaining):
            if math.dist(tail, s[0]) <= tolerance:
                poly += s[1:]
                break
            if math.dist(tail, s[-1]) <= tolerance:
                poly += s[::-1][1:]
                break
        else:
            return None
        remaining.pop(k)
    if math.dist(poly[0], poly[-1]) > tolerance or len(poly) < 4:
        return None
    return poly[:-1]


def shape_classes(components, tolerance):
    """Group closed components whose sorted item lengths agree within tolerance (rotation invariant)."""
    classes = []
    for ci, comp in enumerate(components):
        if comp['outline'] is None:
            continue
        lengths = np.array(comp['lengths'])
        for cls in classes:
            ref = cls['lengths']
            if len(ref) == len(lengths) and np.abs(ref - lengths).max() <= tolerance:
                cls['members'].append(ci)
                break
        else:
            classes.append({'lengths': lengths, 'members': [ci]})
    return classes


def enclosing(points, polygons_with_boxes):
    """For each point, the index of the smallest enclosing polygon, or None."""
    result = []
    for pt in points:
        best = None
        for k, (poly, box, area) in enumerate(polygons_with_boxes):
            if box[0] <= pt[0] <= box[2] and box[1] <= pt[1] <= box[3] and point_in_polygon(pt, poly):
                if best is None or area < polygons_with_boxes[best][2]:
                    best = k
        result.append(best)
    return result


def find_seats(components, label_points, min_repeats=5, min_labeled_share=0.5, length_tolerance=1.0):
    """Pick the repeated closed shapes whose members mostly enclose a label.

    Returns (seat components, per-class summary). A shape class qualifies when
    it has at least min_repeats members and at least min_labeled_share of them
    enclose a label point. Unlabeled members of a qualifying class are kept as
    seats without a label.
    """
    classes = shape_classes(components, length_tolerance)
    candidates = [c for c in classes if len(c['members']) >= min_repeats]
    polys = []
    owner = []
    for cls_index, cls in enumerate(candidates):
        for ci in cls['members']:
            outline = components[ci]['outline']
            polys.append((outline, bbox(outline), polygon_area_centroid(outline)[0]))
            owner.append((cls_index, ci))
    hits = enclosing(label_points, polys)
    labeled = defaultdict(set)
    for k in hits:
        if k is not None:
            labeled[owner[k][0]].add(owner[k][1])
    seats, summary = [], []
    for cls_index, cls in enumerate(candidates):
        share = len(labeled[cls_index]) / len(cls['members'])
        chosen = share >= min_labeled_share
        summary.append({'members': len(cls['members']), 'items': len(cls['lengths']),
                        'perimeter_pt': round(float(cls['lengths'].sum()), 2),
                        'labeled_members': len(labeled[cls_index]), 'selected': chosen})
        if chosen:
            seats += [components[ci] for ci in cls['members']]
    summary.sort(key=lambda s: (-s['selected'], -s['labeled_members'], -s['members']))
    if not seats:
        raise NoSeatShapeError(
            f'no repeated closed stroke shape (>= {min_repeats} copies) encloses labels in at least '
            f'{min_labeled_share:.0%} of its copies; this plan does not look like a labeled vector seat plan')
    return seats, summary


def seat_orientation(component, outline_center):
    """Direction the seat faces, in degrees counter-clockwise from page right (page up = 90).

    In these CAD chair blocks the cushion's rear edge is its longest single
    curve; the seat faces away from it. Without curves the facing is unknown.
    """
    curves = [s for s in component['segments'] if len(s) > 2]
    if not curves:
        return None
    rear = max(curves, key=lambda s: math.dist(s[0], s[-1]))
    mid = rear[len(rear) // 2]
    dx, dy = outline_center[0] - mid[0], outline_center[1] - mid[1]
    return round(math.degrees(math.atan2(-dy, dx)) % 360, 1)


# ---------------------------------------------------------------- glyphs

def glyph_records(records):
    """Filled outlines (one path per glyph in these CAD exports) with their box."""
    return [{'subpaths': r['subpaths'], 'bbox': bbox([p for s in r['subpaths'] for p in s])}
            for r in records if r['kind'] == 'f' and r['subpaths']]


def rasterize(subpaths, size=GLYPH_RASTER):
    """Scale-normalized raster: the outline's box fills size-2 px on its longer side, centered.

    Even-odd fill by XOR of subpaths, so holes come out right for either
    winding convention. Supersampled, then area-averaged: coordinate noise of
    a fraction of a pixel changes the result only slightly.
    """
    box = bbox([p for s in subpaths for p in s])
    w, h = box[2] - box[0], box[3] - box[1]
    big = size * SUPERSAMPLE
    scale = (big - 2 * SUPERSAMPLE) / max(w, h, 1e-6)
    ox = (big - w * scale) / 2
    oy = (big - h * scale) / 2
    canvas = np.zeros((big, big), np.uint8)
    for s in subpaths:
        layer = np.zeros_like(canvas)
        pts = np.array([[(x - box[0]) * scale + ox, (y - box[1]) * scale + oy] for x, y in s])
        cv2.fillPoly(layer, [np.round(pts * 16).astype(np.int32)], 1, lineType=cv2.LINE_8, shift=4)
        canvas ^= layer
    return cv2.resize(canvas.astype(np.float32), (size, size), interpolation=cv2.INTER_AREA)


def shape_distance_matrix(rasters, aspects, aspect_tolerance=0.15):
    """Soft Jaccard distance (1 - sum(min)/sum(max)); pairs whose aspect ratios differ too much get 1."""
    flat = np.stack([r.ravel() for r in rasters]).astype(np.float32)
    n = len(flat)
    dist = np.ones((n, n), np.float32)
    for i in range(n):
        mins = np.minimum(flat[i], flat).sum(1)
        maxs = np.maximum(flat[i], flat).sum(1)
        dist[i] = 1 - mins / np.maximum(maxs, 1e-6)
    log_aspect = np.log(np.asarray(aspects, float))
    dist[np.abs(log_aspect[:, None] - log_aspect[None, :]) > aspect_tolerance] = 1.0
    np.fill_diagonal(dist, 0)
    return dist


def complete_linkage(dist, threshold):
    """Agglomerative clustering where every pair inside a cluster is within threshold."""
    n = len(dist)
    d = dist.astype(np.float64).copy()
    np.fill_diagonal(d, np.inf)
    d[d > threshold] = np.inf  # a pair beyond threshold can never share a cluster
    members = {i: [i] for i in range(n)}
    while len(members) > 1:
        k = int(np.argmin(d))
        a, b = divmod(k, n)
        if not np.isfinite(d[a, b]):
            break
        merged = np.maximum(d[a], d[b])
        d[a], d[:, a] = merged, merged
        d[a, a] = np.inf
        d[b], d[:, b] = np.inf, np.inf
        members[a] += members.pop(b)
    return list(members.values())


def cluster_glyphs(glyphs, threshold, aspect_tolerance=0.15):
    """Assign glyph['class'] ids (c01, c02, ... by descending count); return class summaries.

    Identical rasters are merged first so the quadratic step runs on distinct
    shapes only.
    """
    rasters, keys, unique_index = [], {}, []
    for g in glyphs:
        r = rasterize(g['subpaths'])
        key = np.round(r * 8).astype(np.uint8).tobytes()
        box = g['bbox']
        aspect = max(box[2] - box[0], 1e-3) / max(box[3] - box[1], 1e-3)
        if key not in keys:
            keys[key] = len(rasters)
            rasters.append((r, aspect))
        unique_index.append(keys[key])
    if not rasters:
        return []
    dist = shape_distance_matrix([r for r, _ in rasters], [a for _, a in rasters], aspect_tolerance)
    clusters = complete_linkage(dist, threshold)
    counts = Counter(unique_index)
    sizes = [sum(counts[u] for u in c) for c in clusters]
    order = sorted(range(len(clusters)), key=lambda k: (-sizes[k], min(clusters[k])))
    unique_class = {}
    summaries = []
    for rank, k in enumerate(order, 1):
        class_id = f'c{rank:02d}'
        for u in clusters[k]:
            unique_class[u] = class_id
        inner = dist[np.ix_(clusters[k], clusters[k])]
        others = [u for c in clusters if c is not clusters[k] for u in c]
        nearest = float(dist[np.ix_(clusters[k], others)].min()) if others else None
        summaries.append({'class_id': class_id, 'count': sizes[k], 'distinct_shapes': len(clusters[k]),
                          'max_inner_distance': round(float(inner.max()), 4),
                          'nearest_other_distance': None if nearest is None else round(nearest, 4)})
    for g, u in zip(glyphs, unique_index):
        g['class'] = unique_class[u]
        g['raster'] = rasters[u][0]
    return summaries


def order_glyphs(glyphs, overlap_limit=0.3):
    """Left-to-right reading order; return (ordered glyphs, ambiguity reason or None).

    The order is ambiguous when the glyphs are not on one line (some pair has
    no vertical overlap) or two neighbors overlap horizontally by more than
    overlap_limit of the narrower one.
    """
    ordered = sorted(glyphs, key=lambda g: center(g['bbox'])[0])
    for a in ordered:
        for b in ordered:
            if min(a['bbox'][3], b['bbox'][3]) - max(a['bbox'][1], b['bbox'][1]) <= 0:
                return ordered, 'not_one_line'
    for a, b in zip(ordered, ordered[1:]):
        overlap = min(a['bbox'][2], b['bbox'][2]) - max(a['bbox'][0], b['bbox'][0])
        narrower = min(a['bbox'][2] - a['bbox'][0], b['bbox'][2] - b['bbox'][0])
        if overlap > overlap_limit * max(narrower, 1e-6):
            return ordered, 'horizontal_overlap'
    return ordered, None


def group_free_glyphs(glyphs, gap_ratio=0.5):
    """Group glyphs outside seats into label groups: boxes closer than gap_ratio x glyph height join."""
    n = len(glyphs)
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for i in range(n):
        for j in range(i + 1, n):
            a, b = glyphs[i]['bbox'], glyphs[j]['bbox']
            gap = gap_ratio * min(a[3] - a[1], b[3] - b[1])
            gx = max(a[0], b[0]) - min(a[2], b[2])
            gy = max(a[1], b[1]) - min(a[3], b[3])
            if gx <= gap and gy <= gap:
                parent[find(i)] = find(j)
    groups = defaultdict(list)
    for i in range(n):
        groups[find(i)].append(glyphs[i])
    return list(groups.values())


# ---------------------------------------------------------------- one plan

def group_text_seats(seats, gap_pt):
    """Single-linkage groups of text-labeled seats (centers closer than gap_pt), ids T1, T2, ... left to right."""
    text_seats = [s for s in seats if s['label_source'] == 'text']
    parent = {s['seat_id']: s['seat_id'] for s in text_seats}

    def find(a):
        while parent[a] != a:
            a = parent[a]
        return a

    for i, a in enumerate(text_seats):
        for b in text_seats[i + 1:]:
            if math.dist(a['center_pt'], b['center_pt']) <= gap_pt:
                parent[find(a['seat_id'])] = find(b['seat_id'])
    groups = defaultdict(list)
    for s in text_seats:
        groups[find(s['seat_id'])].append(s)
    ordered = sorted(groups.values(), key=lambda g: sum(s['center_pt'][0] for s in g) / len(g))
    result = []
    for k, members in enumerate(ordered, 1):
        group_id = f'T{k}'
        for s in members:
            s['text_group'] = group_id
        result.append({'group_id': group_id, 'seats': len(members),
                       'texts': sorted((s['text'] for s in members), key=lambda t: (len(t), t)),
                       'bbox_pt': [round(v, 2) for v in bbox_union([s['outline_bbox_pt'] for s in members])]})
    return result


def extract_plan(pdf_path: Path, min_repeats=5, text_group_gap=3.0):
    """Seats, their glyphs (classes not yet assigned) and free labels for one plan."""
    page_size, records, spans = load_page(pdf_path)
    components = stroke_components(records)
    glyphs = glyph_records(records)
    glyph_points = [center(g['bbox']) for g in glyphs]
    span_points = [center(s['bbox']) for s in spans]
    seat_components, shape_summary = find_seats(components, glyph_points + span_points, min_repeats)
    polys = [(c['outline'], bbox(c['outline']), polygon_area_centroid(c['outline'])[0]) for c in seat_components]
    glyph_seat = enclosing(glyph_points, polys)
    span_seat = enclosing(span_points, polys)
    centroids = [polygon_area_centroid(c['outline'])[1:] for c in seat_components]
    order = sorted(range(len(seat_components)), key=lambda k: (centroids[k][1], centroids[k][0]))  # top to bottom
    seat_id = {k: f's{rank:04d}' for rank, k in enumerate(order, 1)}
    seats = []
    for k in order:
        comp = seat_components[k]
        cx, cy = centroids[k]
        own_glyphs = [g for g, s in zip(glyphs, glyph_seat) if s == k]
        own_spans = [sp for sp, s in zip(spans, span_seat) if s == k]
        for g in own_glyphs:
            g['seat_id'] = seat_id[k]
        ordered, issue = order_glyphs(own_glyphs) if own_glyphs else ([], None)
        source = ('mixed' if own_glyphs and own_spans else 'glyphs' if own_glyphs
                  else 'text' if own_spans else 'none')
        spans_sorted = sorted(own_spans, key=lambda sp: sp['bbox'][0])
        seats.append({
            'seat_id': seat_id[k],
            'center_pt': [round(cx, 2), round(cy, 2)],
            'outline_bbox_pt': [round(v, 2) for v in polys[k][1]],
            'outline_pt': [[round(x, 2), round(y, 2)] for x, y in comp['outline']],
            'facing_deg': seat_orientation(comp, (cx, cy)),
            'perimeter_pt': round(comp['length'], 2),
            'label_source': source,
            'glyphs': ordered,
            'order_issue': issue,
            'text': ''.join(sp['text'] for sp in spans_sorted) if own_spans else None,
            'text_bbox_pt': ([round(v, 2) for v in bbox_union([sp['bbox'] for sp in own_spans])]
                             if own_spans else None),
            'text_group': None,
        })
    sizes = sorted(math.dist(s['outline_bbox_pt'][:2], s['outline_bbox_pt'][2:]) for s in seats)
    seat_size = sizes[len(sizes) // 2]
    text_groups = group_text_seats(seats, text_group_gap * seat_size)
    free = [g for g, s in zip(glyphs, glyph_seat) if s is None]
    free_groups = []
    for n, members in enumerate(sorted(group_free_glyphs(free), key=lambda m: center(bbox_union([g['bbox'] for g in m]))[::-1]), 1):
        ordered, issue = order_glyphs(members)
        gid = f'L{n:03d}'
        for g in members:
            g['free_group'] = gid
        free_groups.append({'group_id': gid, 'glyphs': ordered, 'order_issue': issue,
                            'bbox_pt': [round(v, 2) for v in bbox_union([g['bbox'] for g in members])]})
    free_text = [{'text': sp['text'], 'font': sp['font'], 'size': sp['size'],
                  'bbox_pt': [round(v, 2) for v in sp['bbox']]} for sp, s in zip(spans, span_seat) if s is None]
    return {'pdf': pdf_path, 'page_size_pt': page_size, 'seat_size_pt': seat_size, 'seats': seats,
            'seat_shapes': shape_summary, 'glyphs': glyphs, 'free_groups': free_groups,
            'free_text': free_text, 'text_groups': text_groups}


def glyph_entry(g):
    return {'class': g['class'], 'bbox_pt': [round(v, 2) for v in g['bbox']]}


def plan_json(plan, parameters):
    seats = []
    for s in plan['seats']:
        seat = {k: v for k, v in s.items() if k != 'glyphs'}
        seat['glyphs'] = [glyph_entry(g) for g in s['glyphs']]
        seat['class_sequence'] = [g['class'] for g in s['glyphs']]
        seats.append(seat)
    free_groups = [{**{k: v for k, v in grp.items() if k != 'glyphs'},
                    'class_sequence': [g['class'] for g in grp['glyphs']],
                    'glyphs': [glyph_entry(g) for g in grp['glyphs']]} for grp in plan['free_groups']]
    by_source = Counter(s['label_source'] for s in seats)
    summary = {
        'seats': len(seats),
        'seat_shape_classes_selected': sum(x['selected'] for x in plan['seat_shapes']),
        'seats_by_label_source': dict(by_source),
        'seats_with_order_issue': sum(bool(s['order_issue']) for s in seats),
        'glyphs': len(plan['glyphs']),
        'glyphs_in_seats': sum('seat_id' in g for g in plan['glyphs']),
        'glyph_classes_used': len({g['class'] for g in plan['glyphs']}),
        'glyphs_per_seat': dict(sorted(Counter(len(s['glyphs']) for s in seats).items())),
        'free_label_groups': len(free_groups),
        'free_text_spans': len(plan['free_text']),
        'text_groups': len(plan['text_groups']),
        'needs_review': True,
    }
    return {
        'source_filename': plan['pdf'].name,
        'source_path': str(plan['pdf'].resolve()),
        'page_size_pt': list(plan['page_size_pt']),
        'coordinate_system': ('PDF points in the displayed page (page rotation applied), top-left origin; '
                              'facing_deg counter-clockwise from page right, page up = 90'),
        'extractor_scope': ('one-page CAD vector plan: seats are repeated closed stroke shapes enclosing '
                            'their label; labels are filled glyph outlines or text'),
        'parameters': parameters,
        'summary': summary,
        'seat_shapes': plan['seat_shapes'],
        'text_groups': plan['text_groups'],
        'free_label_groups': free_groups,
        'free_text': plan['free_text'],
        'seats': seats,
    }


SEAT_CSV_FIELDS = ['seat_id', 'center_x_pt', 'center_y_pt', 'facing_deg', 'label_source', 'class_sequence',
                   'order_issue', 'text', 'text_group']


def write_seat_csv(path, seats):
    with path.open('w', encoding='utf-8', newline='') as f:
        writer = csv.DictWriter(f, SEAT_CSV_FIELDS)
        writer.writeheader()
        for s in seats:
            writer.writerow({'seat_id': s['seat_id'], 'center_x_pt': s['center_pt'][0],
                             'center_y_pt': s['center_pt'][1], 'facing_deg': s['facing_deg'],
                             'label_source': s['label_source'], 'class_sequence': ' '.join(s['class_sequence']),
                             'order_issue': s['order_issue'] or '', 'text': s['text'] or '',
                             'text_group': s['text_group'] or ''})


# ---------------------------------------------------------------- images

def render_page(pdf_path, zoom, clip=None):
    with fitz.open(pdf_path) as document:
        page = document[0]
        # get_pixmap's clip is in the displayed (rotated) page space, like every coordinate here.
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=fitz.Rect(clip) if clip else None, alpha=False)
        return Image.frombytes('RGB', (pix.width, pix.height), pix.samples)


def render_overlay(plan, data, path, zoom=1.5):
    """Seat outlines (green; text-labeled orange; unlabeled red), label boxes (blue; order issue magenta),
    glyph groups outside seats (purple) and text groups (orange box)."""
    image = render_page(plan['pdf'], zoom)
    draw = ImageDraw.Draw(image)
    scale = lambda pts: [(x * zoom, y * zoom) for x, y in pts]
    box = lambda b, pad=0: [b[0] * zoom - pad, b[1] * zoom - pad, b[2] * zoom + pad, b[3] * zoom + pad]
    colors = {'glyphs': (0, 160, 0), 'text': (255, 140, 0), 'none': (230, 0, 0), 'mixed': (230, 0, 0)}
    for s in data['seats']:
        draw.polygon(scale(s['outline_pt']), outline=colors[s['label_source']], width=3)
        if s['glyphs']:
            draw.rectangle(box(bbox_union([g['bbox_pt'] for g in s['glyphs']]), 1),
                           outline=(220, 0, 220) if s['order_issue'] else (0, 70, 255), width=4 if s['order_issue'] else 2)
        if s['text_bbox_pt']:
            draw.rectangle(box(s['text_bbox_pt'], 1), outline=(255, 140, 0), width=2)
    for g in data['free_label_groups']:
        draw.rectangle(box(g['bbox_pt'], 3), outline=(120, 0, 200), width=3)
    font = ImageFont.load_default(size=28)
    for g in data['text_groups']:
        draw.rectangle(box(g['bbox_pt'], 8), outline=(255, 140, 0), width=3)
        draw.text((g['bbox_pt'][0] * zoom, g['bbox_pt'][3] * zoom + 12), g['group_id'], fill=(255, 140, 0), font=font)
    image.save(path)


def example_glyphs(members, k):
    """k members spread over the class (first, last and evenly between)."""
    if len(members) <= k:
        return members
    return [members[round(i * (len(members) - 1) / (k - 1))] for i in range(k)]


def render_glyph_sheet(plans, classes, path, examples=8, context=2):
    """One row per class: id and count, normalized shapes of spread-out members, and the first
    members in context (label crop from the PDF with the glyph boxed in red)."""
    members = defaultdict(list)
    for plan in plans:
        for g in plan['glyphs']:
            members[g['class']].append((plan, g))
    cell, crop_h = 48, 64
    font = ImageFont.load_default(size=18)
    small = ImageFont.load_default(size=12)
    rows = []
    for c in classes:
        row = Image.new('RGB', (150 + examples * (cell + 6) + context * 200, crop_h + 8), 'white')
        draw = ImageDraw.Draw(row)
        draw.text((6, 8), c['class_id'], fill='black', font=font)
        draw.text((6, 34), f"n={c['count']}", fill=(90, 90, 90), font=small)
        draw.text((6, 50), f"shapes={c['distinct_shapes']}", fill=(90, 90, 90), font=small)
        x = 150
        for _, g in example_glyphs(members[c['class_id']], examples):
            tile = Image.fromarray((255 - g['raster'] * 255).astype(np.uint8)).resize((cell, cell), Image.LANCZOS)
            row.paste(tile.convert('RGB'), (x, (crop_h + 8 - cell) // 2))
            draw.rectangle([x - 1, (crop_h + 8 - cell) // 2 - 1, x + cell, (crop_h + 8 + cell) // 2], outline=(200, 200, 200))
            x += cell + 6
        x += 10
        for plan, g in members[c['class_id']][:context]:
            label = bbox_union([h['bbox'] for h in plan['glyphs']
                                if h.get('seat_id', h.get('free_group')) == g.get('seat_id', g.get('free_group'))])
            height = label[3] - label[1]
            pad = height * 0.35
            clip = [label[0] - pad, label[1] - pad, label[2] + pad, label[3] + pad]
            zoom = crop_h / (clip[3] - clip[1])
            crop = render_page(plan['pdf'], zoom, clip)
            d = ImageDraw.Draw(crop)
            b = g['bbox']
            d.rectangle([(b[0] - clip[0]) * zoom - 1, (b[1] - clip[1]) * zoom - 1,
                         (b[2] - clip[0]) * zoom + 1, (b[3] - clip[1]) * zoom + 1], outline=(230, 0, 0), width=2)
            crop = crop.crop((0, 0, min(crop.width, 190), crop.height))
            row.paste(crop, (x, 4))
            x += 200
        rows.append(row)
    sheet = Image.new('RGB', (max(r.width for r in rows), sum(r.height + 2 for r in rows)), (210, 210, 210))
    y = 0
    for r in rows:
        sheet.paste(r, (0, y))
        y += r.height + 2
    sheet.save(path)


def render_glyph_members(plans, classes, path, cell=22, per_line=48):
    """Every glyph of every class, so a reviewer can confirm no class mixes two characters."""
    members = defaultdict(list)
    for plan in plans:
        for g in plan['glyphs']:
            members[g['class']].append(g)
    font = ImageFont.load_default(size=14)
    blocks = []
    for c in classes:
        glyphs = members[c['class_id']]
        lines = (len(glyphs) + per_line - 1) // per_line
        block = Image.new('L', (70 + per_line * cell, lines * cell + 4), 255)
        draw = ImageDraw.Draw(block)
        draw.text((4, 3), c['class_id'], fill=0, font=font)
        for i, g in enumerate(glyphs):
            tile = Image.fromarray((255 - g['raster'] * 255).astype(np.uint8)).resize((cell - 2, cell - 2), Image.LANCZOS)
            block.paste(tile, (70 + (i % per_line) * cell, 2 + (i // per_line) * cell))
        blocks.append(block)
    sheet = Image.new('L', (max(b.width for b in blocks), sum(b.height + 3 for b in blocks)), 160)
    y = 0
    for b in blocks:
        sheet.paste(b, (0, y))
        y += b.height + 3
    sheet.save(path)


# ---------------------------------------------------------------- run

NAME_FIELDS = ['class_id', 'count', 'distinct_shapes', 'plans', 'example', 'max_inner_distance',
               'nearest_other_distance', 'name', 'suggested', 'agent_guess_unverified']
ZONE_FIELDS = ['plan', 'group_id', 'seats', 'texts', 'bbox_pt', 'name', 'suggested', 'agent_guess_unverified']


def write_names_template(path, plans, classes):
    where = defaultdict(Counter)
    first = {}
    for plan in plans:
        for g in plan['glyphs']:
            where[g['class']][plan['pdf'].stem] += 1
            if g['class'] not in first:
                first[g['class']] = f"{plan['pdf'].stem} {g.get('seat_id') or g.get('free_group')}"
    with path.open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, NAME_FIELDS)
        writer.writeheader()
        for c in classes:
            writer.writerow({'class_id': c['class_id'], 'count': c['count'], 'distinct_shapes': c['distinct_shapes'],
                             'plans': ' '.join(f'{k}:{v}' for k, v in sorted(where[c['class_id']].items())),
                             'example': first[c['class_id']], 'max_inner_distance': c['max_inner_distance'],
                             'nearest_other_distance': c['nearest_other_distance'],
                             'name': '', 'suggested': '', 'agent_guess_unverified': ''})


def write_zone_template(path, plans):
    with path.open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, ZONE_FIELDS)
        writer.writeheader()
        for plan in plans:
            for g in plan['text_groups']:
                writer.writerow({'plan': plan['pdf'].stem, 'group_id': g['group_id'], 'seats': g['seats'],
                                 'texts': ' '.join(g['texts']), 'bbox_pt': ' '.join(f'{v:.0f}' for v in g['bbox_pt']),
                                 'name': '', 'suggested': '', 'agent_guess_unverified': ''})


def run(pdfs, output_dir: Path, threshold, min_repeats=5, write_templates=True):
    """Extract every plan, cluster their glyphs together and write all outputs; return the run summary."""
    plans = [extract_plan(p, min_repeats) for p in pdfs]  # raises before anything is written
    glyphs = [g for plan in plans for g in plan['glyphs']]
    classes = cluster_glyphs(glyphs, threshold)
    output_dir.mkdir(parents=True, exist_ok=True)
    parameters = {'glyph_distance_threshold': threshold, 'min_seat_shape_repeats': min_repeats,
                  'endpoint_tolerance_pt': ENDPOINT_TOLERANCE_PT, 'glyph_raster_px': GLYPH_RASTER}
    summary = {'plans': {}, 'glyph_classes': len(classes), 'glyphs': len(glyphs)}
    for plan in plans:
        stem = plan['pdf'].stem
        data = plan_json(plan, parameters)
        (output_dir / f'{stem}.vector-seats.json').write_text(
            json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        write_seat_csv(output_dir / f'{stem}.vector-seats.csv', data['seats'])
        render_overlay(plan, data, output_dir / f'{stem}.overlay.png')
        summary['plans'][stem] = data['summary']
    (output_dir / 'glyph-classes.json').write_text(json.dumps(
        {'parameters': parameters, 'plans': [p['pdf'].name for p in plans], 'classes': classes},
        ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    render_glyph_sheet(plans, classes, output_dir / 'glyph-sheet.png')
    render_glyph_members(plans, classes, output_dir / 'glyph-members.png')
    if write_templates:
        names = output_dir / 'glyph-names.csv'
        if names.exists():
            summary['glyph_names_template'] = f'kept existing {names.name}'
        else:
            write_names_template(names, plans, classes)
            summary['glyph_names_template'] = str(names)
        if any(p['text_groups'] for p in plans):
            zones = output_dir / 'zone-names.csv'
            if not zones.exists():
                write_zone_template(zones, plans)
            summary['zone_names_template'] = str(zones)
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('pdf', type=Path, nargs='+', help='One-page vector plan(s); glyphs are clustered together')
    parser.add_argument('--output-dir', type=Path, required=True, help='Untracked output directory')
    parser.add_argument('--threshold', type=float, default=0.10,
                        help='Glyph shape distance (1 - soft IoU) under which every pair in a class must fall')
    parser.add_argument('--min-repeats', type=int, default=5, help='Copies a seat shape needs to count as repeated')
    args = parser.parse_args()
    for pdf in args.pdf:
        if not pdf.is_file():
            parser.error(f'PDF does not exist: {pdf}')
    try:
        summary = run(args.pdf, args.output_dir, args.threshold, args.min_repeats)
    except NoSeatShapeError as error:
        print(json.dumps({'error': 'no_seat_shape', 'message': str(error)}, ensure_ascii=False))
        return 2
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
