"""Find the numbered seat cells of the two NTOK raster plans and read them with local OCR.

Haeorum (haeorum-1221.pdf) and Haneul (haneul-627.pdf) are PDFs that hold one
JPEG each. Their cells are white with a thin gray outline and dark digits,
the reverse of the gray cells image_baseline.detect_shapes looks for, so that
detector finds almost nothing here (12 and 1 shapes in the survey). This
module keeps the first venue's code untouched and adds a white-cell detector:

- ink is every pixel darker than a threshold; each white region enclosed by
  ink is a candidate; a candidate is a cell when its rotated rectangle has the
  plan's cell size, it fills that rectangle, and it holds ink (the number).
- Haeorum: 1,209 number cells and 12 blue wheelchair icons (each drawn as two
  blue pieces), 1,221 in all, the number in the file name. Icons are found and
  counted separately; they are not number cells and are not read.
- Haneul: only the small number boxes are kept. Square cells of the outer
  strip rows are mixed with wheelchair boxes and aisle steps, so they are
  recorded as doubtful and left out. Detection recall is unknown.

Positional row segments (Haeorum only): cells that touch along their own
row direction are chained. A segment is a run of seats between aisles, so its
printed numbers should step by one; check_seatmap.check can then flag
duplicates and order breaks without reading any Korean zone or row label.

Local OCR runs local-ocr.mjs unchanged on mosaics of the isolated digits,
resized so the median digit is 18 px tall (image_baseline.NUMBER_RETRY_HEIGHT).
Everything written goes to the Git-ignored output folder.
"""
from collections import Counter
from pathlib import Path
import argparse
import hashlib
import io
import json
import math
import re
import subprocess

import cv2
import numpy as np
from PIL import Image, ImageDraw

from image_baseline import NUMBER_RETRY_HEIGHT, read_mosaics

Image.MAX_IMAGE_PIXELS = None
BASE = Path(__file__).resolve().parent
OUT = BASE/'output/ntok-api'
PLANS = {
    'haeorum': {'pdf': 'input/ntok/haeorum/haeorum-1221.pdf', 'nominal_total': 1221, 'expected_icons': 12},
    # Legend printed on the plan: 621 seats + 6 wheelchair seats = 627.
    'haneul': {'pdf': 'input/ntok/haneul/haneul-627.pdf', 'nominal_total': 627, 'legend_seats': 621,
               'legend_wheelchair': 6},
}
# Thresholds found in the survey of each plan (output/ntok-survey/ntok-survey.md), not tuned on readings.
HAEORUM = {'ink_threshold': 160, 'short': (68, 96), 'long': (68, 100), 'fill_min': .75, 'ink_min': .02}
# surround_min: a number box sits on white paper. Two size-matched boxes at E are gaps inside the
# gray wheelchair drawings (median surrounding gray 221 against 254 for every other box); they abstain.
HANEUL = {'ink_threshold': 200, 'short': (10, 15.5), 'long': (14, 20.5), 'fill_min': .6, 'ink_min': .02,
          'square': (18, 24.5), 'square_fill_min': .8, 'surround_min': 235}
# Haneul digits are rotated with their row; "up" points away from this point near the stage
# center (pixels, measured by eye in the survey). Only the OCR input uses it.
HANEUL_STAGE_XY = (1010, 1375)
OCR_TILE, OCR_COLUMNS, OCR_CHUNK = 120, 10, 100


def embedded_jpeg(pdf):
    """Bytes of the single image drawn on the single page of a raster plan PDF."""
    import fitz
    with fitz.open(pdf) as doc:
        if doc.page_count != 1:
            raise ValueError(f'{pdf}: expected one page, found {doc.page_count}')
        images = doc[0].get_images(full=True)
        if len(images) != 1:
            raise ValueError(f'{pdf}: expected one image, found {len(images)}')
        info = doc.extract_image(images[0][0])
    if info['ext'] not in ('jpeg', 'jpg'):
        raise ValueError(f'{pdf}: embedded image is {info["ext"]}, not JPEG')
    return info['image']


def white_regions(gray, ink_threshold, max_fraction=.05):
    """Rotated-rectangle description of every white region enclosed by ink.

    Returns dicts with center, short and long side, angle (degrees, OpenCV
    minAreaRect), the direction of the long side (degrees in [0, 180), image
    axes, y down), fill (contour area / rectangle area) and the axis-aligned
    bbox [x0, y0, x1, y1] (exclusive end).
    """
    white = (gray >= ink_threshold).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(white, connectivity=4)
    height, width = gray.shape
    regions = []
    for i in range(1, count):
        x, y, w, h, area = stats[i]
        if area < 20 or w > width*max_fraction or h > height*max_fraction:
            continue
        mask = (labels[y:y+h, x:x+w] == i).astype(np.uint8)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        contour = max(contours, key=cv2.contourArea)
        (cx, cy), (rw, rh), angle = cv2.minAreaRect(contour)
        short, long = sorted((rw, rh))
        if short < 3:
            continue
        regions.append({'center_px': [float(cx + x), float(cy + y)], 'short': float(short), 'long': float(long),
                        'angle_deg': float(angle), 'long_side_deg': float((angle if rw >= rh else angle + 90) % 180),
                        'fill': float(cv2.contourArea(contour)/(rw*rh)),
                        'bbox_px': [int(x), int(y), int(x + w), int(y + h)]})
    return regions


def ink_fraction(gray, bbox, inset=.2, dark=128):
    """Share of dark pixels in the middle of a box (the number), ignoring its outline."""
    x0, y0, x1, y1 = bbox
    dx, dy = int((x1 - x0)*inset), int((y1 - y0)*inset)
    inner = gray[y0+dy:y1-dy, x0+dx:x1-dx]
    return float((inner < dark).mean()) if inner.size else 0.0


def surround_median(gray, bbox, margin=4):
    """Median gray level of a ring margin px wide just outside a box."""
    x0, y0, x1, y1 = bbox
    window = gray[max(0, y0 - margin):y1 + margin, max(0, x0 - margin):x1 + margin]
    keep = np.ones(window.shape, bool)
    keep[min(margin, y0):min(margin, y0) + (y1 - y0), min(margin, x0):min(margin, x0) + (x1 - x0)] = False
    return float(np.median(window[keep])) if keep.any() else 255.0


def sized(regions, short, long, fill_min):
    return [r for r in regions if short[0] <= r['short'] <= short[1] and long[0] <= r['long'] <= long[1]
            and r['fill'] >= fill_min]


def blue_icons(rgb, min_area=300, join_px=20):
    """Wheelchair icons: blue pieces whose boxes, grown by join_px, touch are one icon."""
    a = np.asarray(rgb).astype(np.int16)
    blue = ((a[:, :, 2] > a[:, :, 0] + 60) & (a[:, :, 2] > a[:, :, 1] + 30)).astype(np.uint8)
    count, _, stats, _ = cv2.connectedComponentsWithStats(blue, connectivity=8)
    pieces = [[int(x), int(y), int(x + w), int(y + h)] for x, y, w, h, area in stats[1:] if area > min_area]
    return merge_boxes(pieces, join_px), len(pieces)


def merge_boxes(boxes, join_px):
    """Union of boxes that touch after growing each by join_px; returns merged [x0, y0, x1, y1] boxes."""
    groups = [[b] for b in boxes]
    merged = True
    while merged:
        merged = False
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                a, b = bounds(groups[i]), bounds(groups[j])
                if (a[0] - join_px <= b[2] and b[0] - join_px <= a[2]
                        and a[1] - join_px <= b[3] and b[1] - join_px <= a[3]):
                    groups[i] += groups.pop(j)
                    merged = True
                    break
            if merged:
                break
    return sorted((bounds(g) for g in groups), key=lambda b: (b[1], b[0]))


def bounds(boxes):
    return [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]


def split_floors(values, floors):
    """Assign each y value to one of `floors` bands, cut at the floors-1 widest gaps."""
    order = sorted(values)
    gaps = sorted(range(1, len(order)), key=lambda i: order[i] - order[i - 1], reverse=True)[:floors - 1]
    cuts = sorted((order[i - 1] + order[i])/2 for i in gaps)
    return [1 + sum(v > c for c in cuts) for v in values], cuts


def nearest_pitch(cells):
    """Median distance from each cell center to its nearest neighbor."""
    p = np.array([c['center_px'] for c in cells], dtype=float)
    d = np.sqrt(((p[:, None, :] - p[None, :, :])**2).sum(-1))
    np.fill_diagonal(d, np.inf)
    return float(np.median(d.min(1))), d


def row_axis(angle_deg):
    """Unit vector of the rectangle side closest to horizontal (cells are squares, rows run sideways)."""
    t = math.radians(angle_deg) % (math.pi/2)
    if t > math.pi/4:
        t -= math.pi/2
    return math.cos(t), math.sin(t)


def row_segments(cells, pitch, along=(.6, 1.45), across=.35):
    """Chain cells that touch along their row; returns lists of indices ordered left to right.

    Two cells are linked when the step between their centers runs along the
    row axis of the first cell (0.6-1.45 pitch) and barely across it (at most
    0.35 pitch). Rows are curved, so linking is local. Single cells (BOX
    columns, lone seats) form no segment.
    """
    parent = list(range(len(cells)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    p = np.array([c['center_px'] for c in cells], dtype=float)
    for i, cell in enumerate(cells):
        ux, uy = row_axis(cell['angle_deg'])
        for j in range(len(cells)):
            if j == i:
                continue
            vx, vy = p[j] - p[i]
            a, c = abs(vx*ux + vy*uy), abs(-vx*uy + vy*ux)
            if along[0]*pitch <= a <= along[1]*pitch and c <= across*pitch:
                parent[root(j)] = root(i)
    groups = {}
    for i in range(len(cells)):
        groups.setdefault(root(i), []).append(i)
    segments = []
    for members in groups.values():
        if len(members) < 2:
            continue
        pts = p[members]
        axis = np.linalg.svd(pts - pts.mean(0))[2][0]
        if axis[0] < 0:
            axis = -axis
        segments.append([members[k] for k in np.argsort((pts - pts.mean(0)) @ axis)])
    return sorted(segments, key=lambda s: (p[s[0]][1], p[s[0]][0]))


def detect_haeorum(rgb, params=HAEORUM, floors=3):
    gray = np.asarray(rgb.convert('L'))
    regions = sized(white_regions(gray, params['ink_threshold']), params['short'], params['long'],
                    params['fill_min'])
    for r in regions:
        r['ink'] = ink_fraction(gray, r['bbox_px'])
    cells = [r for r in regions if r['ink'] > params['ink_min']]
    icons, pieces = blue_icons(rgb)
    inside_icon = [c for c in cells if any(b[0] <= c['center_px'][0] <= b[2] and b[1] <= c['center_px'][1] <= b[3]
                                           for b in icons)]
    if inside_icon:
        raise ValueError(f'{len(inside_icon)} number cells lie on a wheelchair icon; check the thresholds')
    floor_of, cuts = split_floors([c['center_px'][1] for c in cells], floors)
    for c, f in zip(cells, floor_of):
        c['floor'] = f
    cells.sort(key=lambda c: (c['floor'], c['center_px'][1], c['center_px'][0]))
    per_floor = Counter()
    for c in cells:
        per_floor[c['floor']] += 1
        c['cell_id'] = f"f{c['floor']}-{per_floor[c['floor']]:04d}"
    pitch, _ = nearest_pitch(cells)
    segments = row_segments(cells, pitch)
    seg_of = {}
    for k, seg in enumerate(segments):
        for rank, i in enumerate(seg):
            seg_of[i] = (k, rank)
    for i, c in enumerate(cells):
        if i in seg_of:
            c['segment'], c['segment_rank'] = seg_of[i]
            c['segment_size'] = len(segments[seg_of[i][0]])
    icon_floor = split_floors([c['center_px'][1] for c in cells] + [(b[1]+b[3])/2 for b in icons], floors)[0][len(cells):]
    return {'cells': cells, 'icons': [{'bbox_px': b, 'floor': f} for b, f in zip(icons, icon_floor)],
            'counts': {'number_cells': len(cells), 'size_matched_without_ink': len(regions) - len(cells),
                       'wheelchair_icons': len(icons), 'blue_pieces': pieces,
                       'cells_plus_icons': len(cells) + len(icons), 'per_floor': dict(sorted(per_floor.items())),
                       'segments': len(segments), 'cells_in_segments': len(seg_of)},
            'floor_cuts_y_px': cuts, 'pitch_px': pitch, 'parameters': params}


def detect_haneul(rgb, params=HANEUL):
    gray = np.asarray(rgb.convert('L'))
    regions = white_regions(gray, params['ink_threshold'])
    boxes = sized(regions, params['short'], params['long'], params['fill_min'])
    squares = sized(regions, params['square'], params['square'], params['square_fill_min'])
    for r in boxes + squares:
        r['ink'] = ink_fraction(gray, r['bbox_px'], inset=.22)
        r['surround'] = surround_median(gray, r['bbox_px'])
    inked = [r for r in boxes if r['ink'] > params['ink_min']]
    cells = [r for r in inked if r['surround'] >= params['surround_min']]
    cells.sort(key=lambda c: (c['center_px'][1], c['center_px'][0]))
    for k, c in enumerate(cells, 1):
        c['cell_id'] = f'b-{k:04d}'
    doubtful = ([{**r, 'reason': 'square_strip_cell'} for r in squares]
                + [{**r, 'reason': 'gray_surroundings'} for r in inked if r['surround'] < params['surround_min']])
    pitch, _ = nearest_pitch(cells)
    return {'cells': cells, 'doubtful': doubtful,
            'counts': {'number_boxes': len(cells), 'size_matched_without_ink': len(boxes) - len(inked),
                       'doubtful_gray_surroundings': len(inked) - len(cells),
                       'doubtful_square_cells': len(squares),
                       'doubtful_square_cells_with_ink': sum(r['ink'] > params['ink_min'] for r in squares),
                       'legend_seats': PLANS['haneul']['legend_seats'],
                       'legend_wheelchair': PLANS['haneul']['legend_wheelchair']},
            'pitch_px': pitch, 'parameters': params}


# ---------- local OCR ----------

def ink_box(mask):
    rows, cols = np.flatnonzero(mask.any(1)), np.flatnonzero(mask.any(0))
    return (rows[0], rows[-1] + 1, cols[0], cols[-1] + 1) if rows.size else None


def to_height(glyphs, target):
    """Crop a white-background glyph image to its ink, resize to target px tall, binarize; (image, ink height)."""
    box = ink_box(glyphs < 128)
    if box is None:
        return None, 0
    a = glyphs[box[0]:box[1], box[2]:box[3]]
    scale = target/a.shape[0]
    im = Image.fromarray(a).resize((max(1, round(a.shape[1]*scale)), target), Image.LANCZOS)
    return np.where(np.asarray(im) < 150, 0, 255).astype(np.uint8), int(a.shape[0])


def haeorum_digits(gray, cell, ink_threshold=HAEORUM['ink_threshold']):
    """Digits of one upright-printed cell: dark pixels enclosed by the cell's white interior."""
    x0, y0, x1, y1 = cell['bbox_px']
    win = gray[y0:y1, x0:x1]
    white = (win >= ink_threshold).astype(np.uint8)
    _, labels = cv2.connectedComponents(white, connectivity=4)
    if not white.any():
        return np.full(win.shape, 255, np.uint8)
    interior = (labels == np.bincount(labels[white > 0]).argmax()).astype(np.uint8)
    contours, _ = cv2.findContours(interior, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    filled = np.zeros_like(interior)
    cv2.drawContours(filled, contours, -1, 1, thickness=-1)
    return np.where((filled > 0) & (white == 0), 0, 255).astype(np.uint8)


def haneul_digits(gray, cell, stage=HANEUL_STAGE_XY):
    """Inside of one box, rotated so that the side facing away from the stage is up."""
    cx, cy = cell['center_px']
    degrees = math.degrees(math.atan2(cx - stage[0], -(cy - stage[1])))
    half_w, half_h = cell['long']/2 - 2.5, cell['short']/2 - 2.5
    m = cv2.getRotationMatrix2D((float(cx), float(cy)), degrees, 1.0)
    m[0, 2] += half_w - cx
    m[1, 2] += half_h - cy
    return cv2.warpAffine(gray, m, (int(2*half_w), int(2*half_h)), flags=cv2.INTER_CUBIC, borderValue=255)


def ocr_mosaics(glyph_images, destination, target=NUMBER_RETRY_HEIGHT):
    """Write local-ocr.mjs jobs: tiles of glyphs resized to target px; returns (jobs, mappings, ink heights)."""
    destination.mkdir(parents=True, exist_ok=True)
    tiles, heights = [], []
    for glyphs in glyph_images:
        tile, height = to_height(glyphs, target)
        tiles.append(tile)
        heights.append(height)
    jobs, mappings = [], []
    for start in range(0, len(tiles), OCR_CHUNK):
        subset = tiles[start:start + OCR_CHUNK]
        rows = (len(subset) + OCR_COLUMNS - 1)//OCR_COLUMNS
        canvas = Image.new('L', (OCR_COLUMNS*OCR_TILE, rows*OCR_TILE), 255)
        mapping = []
        for offset, tile in enumerate(subset):
            tx, ty = (offset % OCR_COLUMNS)*OCR_TILE, (offset//OCR_COLUMNS)*OCR_TILE
            if tile is not None:
                im = Image.fromarray(tile)
                if im.width > OCR_TILE - 8:
                    im = im.resize((OCR_TILE - 8, im.height))
                canvas.paste(im, (tx + (OCR_TILE - im.width)//2, ty + (OCR_TILE - im.height)//2))
            mapping.append({'index': start + offset, 'tile': [tx, ty, tx + OCR_TILE, ty + OCR_TILE]})
        image_path, output_path = destination/f'numbers-{start:04}.png', destination/f'numbers-{start:04}.json'
        canvas.save(image_path)
        jobs.append({'image': str(image_path), 'output': str(output_path), 'kind': 'numbers', 'tiles': mapping,
                     'glyph_height_px': target})
        mappings.append((output_path, mapping))
    return jobs, mappings, heights


def accepted_number(found):
    """The OCR number when it is one word of 1-3 digits at confidence 60 or more, else None."""
    if found and found['word_count'] == 1 and found['confidence'] >= 60 and re.fullmatch(r'\d{1,3}', found['text']):
        return found['text']
    return None


def run_ocr(plan, rgb, cells, destination):
    gray = np.asarray(rgb.convert('L'))
    digits = haeorum_digits if plan == 'haeorum' else haneul_digits
    jobs, mappings, heights = ocr_mosaics([digits(gray, c) for c in cells], destination)
    jobs_path = destination/'ocr-jobs.json'
    jobs_path.write_text(json.dumps(jobs, indent=1), encoding='utf-8')
    subprocess.run(['node', str(BASE/'local-ocr.mjs'), str(jobs_path)], check=True, cwd=BASE.parent.parent)
    found = read_mosaics(mappings)
    readings = []
    for i, c in enumerate(cells):
        number = accepted_number(found.get(i))
        readings.append({'cell_id': c['cell_id'], 'ink_height_px': heights[i], 'ocr': found.get(i),
                         'number': number})
    return readings, heights


# ---------- files ----------

def load_plan(plan, out=OUT):
    """Extract (once) and open the plan JPEG; returns (RGB image, sha256 of the JPEG bytes)."""
    folder = out/plan
    folder.mkdir(parents=True, exist_ok=True)
    path = folder/'plan.jpg'
    if not path.exists():
        path.write_bytes(embedded_jpeg(BASE/PLANS[plan]['pdf']))
    data = path.read_bytes()
    return Image.open(io.BytesIO(data)).convert('RGB'), hashlib.sha256(data).hexdigest()


def draw_overlay(rgb, result, path, width):
    im = rgb.copy()
    draw = ImageDraw.Draw(im)
    line = max(2, round(im.width/width*2))
    for c in result['cells']:
        x0, y0, x1, y1 = c['bbox_px']
        draw.rectangle([x0 - 2, y0 - 2, x1 + 2, y1 + 2], outline=(0, 170, 0) if 'segment' in c or 'icons' not in result
                       else (230, 120, 0), width=line)
    for icon in result.get('icons', []):
        draw.rectangle(icon['bbox_px'], outline=(255, 0, 255), width=line)
    for r in result.get('doubtful', []):
        x0, y0, x1, y1 = r['bbox_px']
        draw.rectangle([x0 - 1, y0 - 1, x1 + 1, y1 + 1], outline=(0, 90, 255), width=line)
    scale = width/im.width
    im.resize((width, round(im.height*scale)), Image.LANCZOS).save(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('plan', choices=sorted(PLANS))
    parser.add_argument('--output-dir', type=Path, default=OUT)
    parser.add_argument('--ocr', action='store_true', help='Also read every cell with local-ocr.mjs (no network)')
    args = parser.parse_args()
    folder = args.output_dir/args.plan
    rgb, sha = load_plan(args.plan, args.output_dir)
    result = detect_haeorum(rgb) if args.plan == 'haeorum' else detect_haneul(rgb)
    result = {'plan': args.plan, 'source_pdf': PLANS[args.plan]['pdf'], 'source_sha256': sha,
              'image_size_px': list(rgb.size), 'nominal_total': PLANS[args.plan]['nominal_total'], **result}
    if args.plan == 'haeorum':
        result['counts']['matches_nominal'] = result['counts']['cells_plus_icons'] == PLANS['haeorum']['nominal_total']
        for floor in (1, 2, 3):
            y0 = 0 if floor == 1 else result['floor_cuts_y_px'][floor - 2]
            y1 = rgb.height if floor == 3 else result['floor_cuts_y_px'][floor - 1]
            sub = {**result, 'cells': [c for c in result['cells'] if c['floor'] == floor],
                   'icons': [i for i in result['icons'] if i['floor'] == floor]}
            draw_overlay(rgb.crop((0, int(y0), rgb.width, int(y1))),
                         {**sub, 'cells': [{**c, 'bbox_px': [c['bbox_px'][0], c['bbox_px'][1] - int(y0),
                                                              c['bbox_px'][2], c['bbox_px'][3] - int(y0)]}
                                           for c in sub['cells']],
                          'icons': [{**i, 'bbox_px': [i['bbox_px'][0], i['bbox_px'][1] - int(y0),
                                                      i['bbox_px'][2], i['bbox_px'][3] - int(y0)]}
                                    for i in sub['icons']]},
                         folder/f'cells-overlay-f{floor}.png', 2000)
    else:
        draw_overlay(rgb, result, folder/'cells-overlay.png', 2000)
    if args.ocr:
        readings, heights = run_ocr(args.plan, rgb, result['cells'], folder/'ocr')
        nonzero = [h for h in heights if h]
        result['digit_height_px'] = float(np.median(nonzero)) if nonzero else None
        (folder/'ocr-readings.json').write_text(json.dumps({'plan': args.plan, 'readings': readings}, indent=1),
                                               encoding='utf-8')
        accepted = sum(r['number'] is not None for r in readings)
        print(f'OCR: {accepted} of {len(readings)} cells accepted; median digit height {result["digit_height_px"]} px')
    (folder/'cells.json').write_text(json.dumps(result, indent=1), encoding='utf-8')
    print(json.dumps(result['counts'], indent=1))


if __name__ == '__main__':
    main()
