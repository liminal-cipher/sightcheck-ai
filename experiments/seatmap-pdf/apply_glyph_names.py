"""Compose seat labels from human-named glyph classes, then check them against the plan's structure.

Reads the output folder of extract_vector_seats.py. Only the `name` column of
glyph-names.csv (and of zone-names.csv for text-numbered seat groups) is used:
`suggested` and `agent_guess_unverified` are never read into a label. A seat
abstains, with a reason code, when its label cannot be composed without
guessing:

- no_label: the seat shape encloses no glyph and no text
- mixed_label_sources: it encloses both glyph outlines and text
- order_ambiguous: the extractor could not settle the glyph order
- unnamed_class: a glyph class in its sequence has no name (blank or "?")
- label_pattern_mismatch: the composed label is not row letter(s) + number
  (glyph labels) or a bare number (text labels)
- zone_unnamed: a text-numbered seat whose group has no zone name

Glyph labels on these plans print row and number but no zone (numbers run on
across the blocks of a row), so their zone is recorded as "main", the
placeholder check_seatmap.py uses for lettered rows. Text-numbered seats get
the zone the human gave their group and no row.

Structure checks reuse check_seatmap.check unchanged. That function assumes
straight horizontal rows (and vertical columns for zones named BOX*), so each
seat is given coordinates in a frame where its row is straight: main seats in
polar coordinates around the point the seats face (arc length along the row,
distance from that point across it), text-numbered groups along their own
principal axis. Flags are leads for a human, not errors; an empty flag list is
not evidence that the labels are right.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from PIL import ImageDraw, ImageFont

from check_seatmap import SEVERE, check, measure, norm

GLYPH_LABEL = re.compile(r'^(?P<row>[A-Z]+)(?P<number>[1-9]\d{0,2})$')
TEXT_LABEL = re.compile(r'^(?P<number>[1-9]\d{0,2})$')
UNSURE = {'', '?'}
MAIN_ZONE = 'main'


class NamesFileError(ValueError):
    """The names file does not belong to this extraction or has an unusable name."""


def read_csv(path: Path):
    """Rows of a CSV saved as UTF-8 (with or without BOM) or, as Korean Excel does, CP949."""
    raw = path.read_bytes()
    for encoding in ('utf-8-sig', 'cp949'):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise NamesFileError(f'{path.name}: neither UTF-8 nor CP949')
    return list(csv.DictReader(text.splitlines()))


def clean_name(value, where):
    name = (value or '').strip()
    if name in UNSURE:
        return None
    if re.search(r'\s', name):
        raise NamesFileError(f'{where}: name {name!r} contains whitespace')
    return name


def read_glyph_names(path: Path, class_ids):
    """{class_id: name or None}. Only the `name` column is read; every class id must match the extraction."""
    rows = read_csv(path)
    if not rows or 'class_id' not in rows[0] or 'name' not in rows[0]:
        raise NamesFileError(f'{path.name}: needs class_id and name columns')
    names = {}
    for row in rows:
        cid = (row['class_id'] or '').strip()
        if cid in names:
            raise NamesFileError(f'{path.name}: class {cid} listed twice')
        names[cid] = clean_name(row['name'], f'{path.name} {cid}')
    if set(names) != set(class_ids):
        missing, extra = sorted(set(class_ids) - set(names)), sorted(set(names) - set(class_ids))
        raise NamesFileError(f'{path.name} does not match this extraction (missing {missing}, unknown {extra}); '
                             're-run extraction or use the names file written with it')
    return names


def read_zone_names(path: Path | None):
    """{(plan stem, group_id): name or None}; empty when there is no zone file."""
    if path is None or not path.exists():
        return {}
    return {(row['plan'].strip(), row['group_id'].strip()): clean_name(row['name'], f"{path.name} {row['group_id']}")
            for row in read_csv(path)}


def compose(seat, names, zones, plan):
    """Return {'status': 'composed'|'abstain', 'reason', 'label', 'zone', 'row', 'number'} for one seat."""
    result = {'seat_id': seat['seat_id'], 'status': 'abstain', 'reason': None, 'label': None,
              'zone': None, 'row': None, 'number': None, 'detail': None}
    source = seat['label_source']
    if source == 'none':
        result['reason'] = 'no_label'
    elif source == 'mixed':
        result['reason'] = 'mixed_label_sources'
    elif source == 'text':
        match = TEXT_LABEL.fullmatch(seat['text'] or '')
        zone = zones.get((plan, seat['text_group']))
        if not match:
            result['reason'], result['detail'] = 'label_pattern_mismatch', seat['text']
        elif not zone:
            result['reason'], result['detail'] = 'zone_unnamed', seat['text_group']
        else:
            result.update(status='composed', label=f"{zone} {match['number']}", zone=zone, row='',
                          number=match['number'])
    elif seat['order_issue']:
        result['reason'], result['detail'] = 'order_ambiguous', seat['order_issue']
    else:
        sequence = seat['class_sequence']
        unnamed = [c for c in sequence if names.get(c) is None]
        if unnamed:
            result['reason'], result['detail'] = 'unnamed_class', ' '.join(sorted(set(unnamed)))
        else:
            label = ''.join(names[c] for c in sequence)
            match = GLYPH_LABEL.fullmatch(label)
            if not match:
                result['reason'], result['detail'] = 'label_pattern_mismatch', label
            else:
                result.update(status='composed', label=label, zone=MAIN_ZONE, row=match['row'],
                              number=match['number'])
    return result


# ---------------------------------------------------------------- check frames

def focal_point(seats):
    """Least-squares point closest to every seat's facing line (the point the seats face)."""
    a, b = np.zeros((2, 2)), np.zeros(2)
    for s in seats:
        if s['facing_deg'] is None:
            continue
        t = math.radians(s['facing_deg'])
        d = np.array([math.cos(t), -math.sin(t)])  # page y grows downward
        p = np.array(s['center_pt'])
        m = np.eye(2) - np.outer(d, d)
        a += m
        b += m @ p
    if np.linalg.matrix_rank(a) < 2:
        return None
    return np.linalg.solve(a, b)


def polar_frame(seats, focus):
    """(arc length along the row, distance from the focus) for each seat."""
    frame = {}
    for s in seats:
        dx, dy = s['center_pt'][0] - focus[0], s['center_pt'][1] - focus[1]
        r = math.hypot(dx, dy)
        frame[s['seat_id']] = (math.atan2(dx, dy) * r, r)
    return frame


def axis_frame(seats, vertical):
    """Coordinates along the group's principal axis (as y when vertical, else x) and across it."""
    pts = np.array([s['center_pt'] for s in seats], float)
    mean = pts.mean(0)
    _, _, vt = np.linalg.svd(pts - mean)
    along, across = (pts - mean) @ vt[0], (pts - mean) @ vt[1]
    if along[np.argmin(pts[:, 1] if vertical else pts[:, 0])] > 0:
        along = -along
    return {s['seat_id']: ((c, a) if vertical else (a, c)) for s, a, c in zip(seats, along, across)}


def seat_pitch(seats):
    """Median distance to the nearest other seat center."""
    pts = np.array([s['center_pt'] for s in seats], float)
    d = np.sqrt(((pts[:, None] - pts[None]) ** 2).sum(-1))
    np.fill_diagonal(d, np.inf)
    return float(np.median(d.min(1)))


def check_inputs(seats, labels):
    """(cells, readings, cell size, frame note) in check_seatmap's input format, rows straightened."""
    by_id = {s['seat_id']: s for s in seats}
    composed = {c['seat_id']: c for c in labels if c['status'] == 'composed'}
    main = [s for s in seats if s['label_source'] != 'text']
    focus = focal_point(main)
    frame = polar_frame(main, focus) if focus is not None else {s['seat_id']: tuple(s['center_pt']) for s in main}
    zones = defaultdict(list)
    for sid, c in composed.items():
        if c['zone'] != MAIN_ZONE:
            zones[c['zone']].append(by_id[sid])
    for zone, members in zones.items():
        if len(members) >= 2:
            frame.update(axis_frame(members, vertical=zone.startswith('BOX')))
        else:
            frame.update({s['seat_id']: tuple(s['center_pt']) for s in members})
    for s in seats:
        frame.setdefault(s['seat_id'], tuple(s['center_pt']))
    cells = [{'candidate_id': s['seat_id'], 'center_px': list(frame[s['seat_id']])} for s in seats]
    readings = {sid: norm({'zone': c['zone'], 'row': c['row'], 'number': c['number']}) for sid, c in composed.items()}
    cell = seat_pitch(seats)
    note = {'focus_pt': None if focus is None else [round(float(v), 1) for v in focus], 'cell_pt': round(cell, 2),
            'note': 'main seats: (arc length, distance) around focus_pt; text groups: own principal axis'}
    return cells, readings, cell, note


def structure_check(seats, labels, expect=None, inject=0, seed=20261208):
    """check_seatmap.check on the composed labels; with inject > 0 also check_seatmap.measure."""
    cells, readings, cell, note = check_inputs(seats, labels)
    result = check(cells, readings, cell, expect)
    result['frame'] = note
    if inject and readings:
        result['injection'] = measure(cells, readings, cell, inject, seed)
    return result


# ---------------------------------------------------------------- outputs

def render_label_overlay(pdf_path, seats, labels, flags, path, zoom=2.0):
    """Composed label under each seat's printed label (blue; flagged red), abstentions as red reason codes."""
    from extract_vector_seats import render_page  # PDF rendering lives with the extractor

    image = render_page(pdf_path, zoom)
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=13)
    by_id = {c['seat_id']: c for c in labels}
    for s in seats:
        c = by_id[s['seat_id']]
        x, y = s['center_pt'][0] * zoom, s['outline_bbox_pt'][3] * zoom - 4
        if c['status'] == 'composed':
            text, color = c['label'], (230, 0, 0) if s['seat_id'] in flags else (0, 60, 230)
        else:
            text, color = c['reason'], (230, 0, 0)
        draw.text((x, y), text, fill=color, font=font, anchor='md', stroke_width=2, stroke_fill='white')
    image.save(path)


def signals(seats, labels, expect):
    """What a reviewer would see: severe flags per seat, abstentions, and count mismatches."""
    cells, readings, cell, _ = check_inputs(seats, labels)
    result = check(cells, readings, cell, expect)
    severe = {(sid, f) for sid, fs in result['flags'].items() for f in fs if f in SEVERE}
    abstained = {(c['seat_id'], c['reason']) for c in labels if c['status'] == 'abstain'}
    mismatches = {(m['key'], m['actual']) for m in result['summary']['count_mismatches']}
    return severe | abstained | mismatches


def measure_misnaming(plans, names, zones, expect):
    """Rename one named class at a time to another symbol of its kind; count renamings that change what
    the reviewer sees (a new severe flag, abstention or count mismatch) on any plan.

    This is the error a human naming the classes can make; a single-seat planted error (--inject) is not.
    """
    def run_all(trial):
        return {stem: signals(seats, [compose(s, trial, zones, stem) for s in seats], expect.get(stem))
                for stem, seats in plans}

    base = run_all(names)
    used = {c for _, seats in plans for s in seats for c in s['class_sequence']}
    letters = sorted({n for n in names.values() if n and n.isalpha()})
    digits = [str(d) for d in range(10)]
    caught, by_kind, missed = 0, defaultdict(lambda: [0, 0]), []
    for cid, name in sorted(names.items()):
        if name is None or cid not in used:
            continue
        kind = 'digit' if name.isdigit() else 'letter'
        for alt in (digits if kind == 'digit' else letters):
            if alt == name:
                continue
            trial = run_all({**names, cid: alt})
            hit = any(trial[stem] - base[stem] for stem in trial)
            caught += hit
            by_kind[kind][0] += hit
            by_kind[kind][1] += 1
            if not hit:
                missed.append(f'{cid}:{name}->{alt}')
    total = sum(v[1] for v in by_kind.values())
    return {'misnamed': total, 'caught': caught,
            'by_kind': {k: {'caught': v[0], 'misnamed': v[1]} for k, v in by_kind.items()}, 'missed': missed}


LABEL_FIELDS = ['seat_id', 'center_x_pt', 'center_y_pt', 'status', 'reason', 'detail', 'label', 'zone', 'row',
                'number', 'flags']


def apply(extraction_dir: Path, names_path: Path, zones_path: Path | None, expect, stem_suffix, overlay=True,
          inject=0, seed=20261208, misname=False):
    classes = json.loads((extraction_dir / 'glyph-classes.json').read_text(encoding='utf-8'))
    names = read_glyph_names(names_path, [c['class_id'] for c in classes['classes']])
    zones = read_zone_names(zones_path)
    report = {'names_file': names_path.name, 'zone_file': zones_path.name if zones_path and zones_path.exists() else None,
              'named_classes': sum(v is not None for v in names.values()), 'classes': len(names), 'plans': {}}
    plans = []
    for pdf_name in classes['plans']:
        stem = Path(pdf_name).stem
        data = json.loads((extraction_dir / f'{stem}.vector-seats.json').read_text(encoding='utf-8'))
        seats = data['seats']
        labels = [compose(s, names, zones, stem) for s in seats]
        result = structure_check(seats, labels, expect.get(stem), inject, seed)
        flags = result['flags']
        by_reason = Counter(c['reason'] for c in labels if c['status'] == 'abstain')
        ids = Counter((c['zone'], c['row'], c['number']) for c in labels if c['status'] == 'composed')
        summary = {'seats': len(seats), 'composed': sum(c['status'] == 'composed' for c in labels),
                   'abstained': sum(by_reason.values()), 'abstained_by_reason': dict(by_reason),
                   'duplicate_ids': sum(1 for n in ids.values() if n > 1),
                   'check': result['summary']}
        if 'injection' in result:
            summary['injection'] = result['injection']
        out = {'source_filename': data['source_filename'], 'summary': summary, 'frame': result['frame'],
               'rows': result['rows'], 'flags': flags, 'labels': labels}
        base = extraction_dir / f'{stem}.{stem_suffix}'
        Path(f'{base}.json').write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        with Path(f'{base}.csv').open('w', encoding='utf-8-sig', newline='') as f:
            writer = csv.DictWriter(f, LABEL_FIELDS)
            writer.writeheader()
            for s, c in zip(seats, labels):
                writer.writerow({**{k: c[k] for k in LABEL_FIELDS if k in c}, 'center_x_pt': s['center_pt'][0],
                                 'center_y_pt': s['center_pt'][1], 'flags': ' '.join(flags.get(s['seat_id'], []))})
        source = Path(data.get('source_path') or '')
        if overlay and source.is_file():
            render_label_overlay(source, seats, labels, flags, Path(f'{base}.overlay.png'))
        report['plans'][stem] = summary
        plans.append((stem, seats))
    if misname:
        report['class_misnaming'] = measure_misnaming(plans, names, zones, expect)
    return report


def parse_expect(pairs):
    """PLAN:KEY=N (KEY is total or a zone, e.g. main) -> {plan: {key: n}}."""
    expect = defaultdict(dict)
    for pair in pairs or []:
        plan, rest = pair.split(':', 1)
        key, value = rest.split('=', 1)
        expect[plan][key] = int(value)
    return expect


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('extraction_dir', type=Path, help='Output folder of extract_vector_seats.py')
    parser.add_argument('--names', type=Path, help='Named glyph classes (default: <dir>/glyph-names.csv)')
    parser.add_argument('--zones', type=Path, help='Named text groups (default: <dir>/zone-names.csv if present)')
    parser.add_argument('--expect', action='append', metavar='PLAN:KEY=N',
                        help='Nominal count, e.g. dalorum-1f-350:total=350 or dalorum-2f-142:main=142')
    parser.add_argument('--name', default='labels', help='Output file infix: <plan>.<name>.json/.csv/.overlay.png')
    parser.add_argument('--no-overlay', action='store_true')
    parser.add_argument('--inject', type=int, default=0,
                        help='Plant this many single errors (check_seatmap.measure) to measure the checks')
    parser.add_argument('--seed', type=int, default=20261208)
    parser.add_argument('--misname', action='store_true',
                        help='Rename each named class to every other symbol of its kind and count what the checks catch')
    args = parser.parse_args()
    names = args.names or args.extraction_dir / 'glyph-names.csv'
    zones = args.zones or args.extraction_dir / 'zone-names.csv'
    try:
        report = apply(args.extraction_dir, names, zones, parse_expect(args.expect), args.name, not args.no_overlay,
                       args.inject, args.seed, args.misname)
    except (NamesFileError, FileNotFoundError) as error:
        print(json.dumps({'error': type(error).__name__, 'message': str(error)}, ensure_ascii=False))
        return 2
    print(json.dumps(report, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
