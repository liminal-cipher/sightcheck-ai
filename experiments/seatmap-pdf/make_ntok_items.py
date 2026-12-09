"""Build the reader images, item lists and blind label sheets for the NTOK raster plans.

Reads <output-dir>/<plan>/cells.json from ntok_raster.py and writes, in the
Git-ignored output folder, item lists in the format claude_preread.py --cells
reads ({"samples": [{sample_id, context, crop}]}, paths relative to
<output-dir>/<plan>/):

haeorum
  items-n1.json            every number cell, original resolution (N1, N2)
  sample-150.json          the fixed 150-cell sample (50 per floor, seed SAMPLE_SEED)
  items-sample150.json     N1 images of those 150 cells (N6, N7)
  items-n5-hNN.json        the same 150 cells from copies of the plan scaled so the
                           median digit is NN px tall (N5)
  blind-review.html        60 cells for prediction-blind human labels
haneul
  items-n4.json            every number box, enlarged to 18 px digits (N4)
  blind-review.html        40 boxes for prediction-blind human labels
  items-n10.json           (--n10, addendum) the N4 boxes with crops enlarged to
                           N10_DIGIT_HEIGHT px digits; same context images

Images are drawn the way the first venue's were (run_experiment.jpeg_context
and write_seat_crop), with three documented differences:

- Context: a page longer than the API's 2,576 px edge (Haeorum, 5689x22707)
  cannot be sent as is, so it is scaled down to the size the API would use
  (long edge 2,576 px and at most 4,784 visual tokens) before the corner
  marks are drawn. Haneul (2000x2074) is sent at its own size, as the first
  venue's pages were, and the API scales it.
- Crop margin: the first venue used 100 px around a 36 px cell whose
  neighbors are 39 px apart. The margin here is the same number of cell
  pitches (100/39), so a crop shows about as many neighboring cells.
- Enlargement: a plan whose median digit is under 18 px (Haneul, 7 px; the N5
  copies) has its crop enlarged so the digit is 18 px tall, the target
  height image_baseline uses for small glyphs. Larger digits stay as they are.
"""
from pathlib import Path
import argparse
import json
import math
import random

from PIL import Image

from claude_preread import image_tokens
from image_baseline import NUMBER_RETRY_HEIGHT
from make_blind_review import PAGE
from ntok_raster import OUT, load_plan
from run_experiment import SEAT_CROP_PADDING, jpeg_context, write_seat_crop

Image.MAX_IMAGE_PIXELS = None
API_LONG_EDGE, API_MAX_TOKENS = 2576, 4784
# First venue (theatre-2): median nearest-neighbor distance between cell centers, px.
FIRST_VENUE_PITCH_PX = 39
CROP_MARGIN_PITCHES = SEAT_CROP_PADDING['px']/FIRST_VENUE_PITCH_PX
N5_HEIGHTS = (7, 10, 14, 18)
# Addendum N10: Haneul crops enlarged to this digit height instead of 18 px.
N10_DIGIT_HEIGHT = 36
SAMPLE_SEED, SAMPLE_PER_FLOOR = 20261210, 50
BLIND_SEEDS = {'haeorum': 20261211, 'haneul': 20261212}
# Purposive quotas, by position only (never by a reading). See api-experiment-plan-ntok.md.
HAEORUM_BLIND_QUOTAS = {1: {'segment_end': 8, 'no_segment': 6, 'interior': 10},
                        2: {'segment_end': 6, 'no_segment': 4, 'interior': 8},
                        3: {'segment_end': 6, 'no_segment': 4, 'interior': 8}}
HANEUL_BLIND_QUOTAS = {'horizontal': 14, 'diagonal': 14, 'vertical': 12}


def context_scale(width, height):
    """1 when the API accepts the page edge; else the largest scale meeting the API's resize limits."""
    if max(width, height) <= API_LONG_EDGE:
        return 1.0
    scale = API_LONG_EDGE/max(width, height)
    while image_tokens(round(width*scale), round(height*scale)) > API_MAX_TOKENS \
            or max(round(width*scale), round(height*scale)) > API_LONG_EDGE:
        scale *= .995
    return scale


def context_page(rgb):
    """The page the context images are drawn on, and its scale from the plan."""
    scale = context_scale(*rgb.size)
    if scale == 1:
        return rgb, 1.0
    size = (round(rgb.width*scale), round(rgb.height*scale))
    return rgb.resize(size, Image.LANCZOS), size[0]/rgb.width


def enlargement(digit_height, target=NUMBER_RETRY_HEIGHT):
    """Factor that brings a digit under target px up to target; 1 for larger digits."""
    return max(1.0, target/digit_height)


def crop_bounds(bbox, margin, size):
    return [max(0, math.floor(bbox[0] - margin)), max(0, math.floor(bbox[1] - margin)),
            min(size[0], math.ceil(bbox[2] + margin)), min(size[1], math.ceil(bbox[3] + margin))]


def write_crop(image, bbox, margin, factor, destination):
    """Crop around bbox (image pixels), enlarge by factor, outline the cell like the first venue."""
    bounds = crop_bounds(bbox, margin, image.size)
    region = image.crop(bounds)
    if factor != 1:
        region = region.resize((round(region.width*factor), round(region.height*factor)), Image.LANCZOS)
    local = [bbox[0] - bounds[0], bbox[1] - bounds[1], bbox[2] - bounds[0], bbox[3] - bounds[1]]
    write_seat_crop(region, local, factor, [0, 0, region.width, region.height], 'px', destination)


def write_context(page, scale, bbox, destination):
    jpeg_context(page, [v*scale for v in bbox]).save(destination)


def sample_id(plan, cell):
    return f"{plan}--{cell['cell_id']}"


def draw_items(plan, folder, rgb, cells, pitch, digit_height, contexts=True):
    """Context and original-scale crop of every cell; returns the item list."""
    (folder/'contexts').mkdir(exist_ok=True)
    (folder/'crops').mkdir(exist_ok=True)
    page, scale = context_page(rgb) if contexts else (None, None)
    margin, factor = CROP_MARGIN_PITCHES*pitch, enlargement(digit_height)
    items = []
    for cell in cells:
        sid = sample_id(plan, cell)
        context, crop = f'contexts/{sid}.png', f'crops/{sid}.png'
        if contexts and not (folder/context).exists():
            write_context(page, scale, cell['bbox_px'], folder/context)
        if not (folder/crop).exists():
            write_crop(rgb, cell['bbox_px'], margin, factor, folder/crop)
        items.append({'sample_id': sid, 'context': context, 'crop': crop})
    return items


def scaled_items(plan, folder, rgb, cells, pitch, digit_height, height, context_of):
    """Crops of cells from a copy of the plan scaled so the median digit is `height` px."""
    s = height/digit_height
    copy = rgb.resize((round(rgb.width*s), round(rgb.height*s)), Image.LANCZOS)
    sub = folder/f'crops-h{height:02d}'
    sub.mkdir(exist_ok=True)
    items = []
    for cell in cells:
        sid = sample_id(plan, cell)
        crop = f'crops-h{height:02d}/{sid}.png'
        write_crop(copy, [v*s for v in cell['bbox_px']], CROP_MARGIN_PITCHES*pitch*s, enlargement(height), folder/crop)
        items.append({'sample_id': sid, 'context': context_of[sid], 'crop': crop})
    return items


def enlarged_items(plan, folder, rgb, cells, pitch, digit_height, target, context_of):
    """Crops enlarged so the median digit is `target` px tall instead of 18 px (N10); contexts reused."""
    sub = folder/f'crops-x{target:02d}'
    sub.mkdir(exist_ok=True)
    margin, factor = CROP_MARGIN_PITCHES*pitch, enlargement(digit_height, target)
    items = []
    for cell in cells:
        sid = sample_id(plan, cell)
        crop = f'crops-x{target:02d}/{sid}.png'
        if not (folder/crop).exists():
            write_crop(rgb, cell['bbox_px'], margin, factor, folder/crop)
        items.append({'sample_id': sid, 'context': context_of[sid], 'crop': crop})
    return items


def build_n10(out=OUT, target=N10_DIGIT_HEIGHT):
    """Addendum N10: Haneul items with crops enlarged to `target` px digits, same contexts as N4."""
    folder = out/'haneul'
    meta = json.loads((folder/'cells.json').read_text(encoding='utf-8'))
    rgb, sha = load_plan('haneul', out)
    if sha != meta['source_sha256']:
        raise ValueError('plan.jpg differs from the one cells.json was built from')
    n4 = json.loads((folder/'items-n4.json').read_text(encoding='utf-8'))['samples']
    context_of = {it['sample_id']: it['context'] for it in n4}
    items = enlarged_items('haneul', folder, rgb, meta['cells'], meta['pitch_px'], meta['digit_height_px'],
                           target, context_of)
    if [it['sample_id'] for it in items] != [it['sample_id'] for it in n4]:
        raise ValueError('N10 items differ from N4 items')
    (folder/f'items-n10.json').write_text(json.dumps({'samples': items}, indent=1), encoding='utf-8')
    return {'plan': 'haneul', 'items': len(items), 'digit_height_px': meta['digit_height_px'],
            'target_digit_px': target, 'crop_enlargement': enlargement(meta['digit_height_px'], target)}


def draw_sample(cells, per_floor=SAMPLE_PER_FLOOR, seed=SAMPLE_SEED):
    """Seeded random draw of per_floor cells from each floor, in cell order."""
    rng = random.Random(seed)
    chosen = []
    for floor in sorted({c['floor'] for c in cells}):
        pool = sorted((c for c in cells if c['floor'] == floor), key=lambda c: c['cell_id'])
        chosen += rng.sample(pool, per_floor)
    return sorted(chosen, key=lambda c: c['cell_id'])


def haeorum_stratum(cell):
    """Position class of a Haeorum cell: end of a row segment, inside one, or in none (BOX, lone seats)."""
    if 'segment' not in cell:
        return 'no_segment'
    return 'segment_end' if cell['segment_rank'] in (0, cell['segment_size'] - 1) else 'interior'


def haneul_stratum(cell):
    """Orientation class of a Haneul box from the direction of its long side."""
    tilt = min(cell['long_side_deg'], 180 - cell['long_side_deg'])
    return 'horizontal' if tilt <= 20 else 'vertical' if tilt >= 70 else 'diagonal'


def draw_quotas(cells, key, quotas, seed):
    """Seeded purposive draw: quotas {stratum: n} over key(cell); shuffled so strata are mixed on the page."""
    rng = random.Random(seed)
    chosen = []
    for name, n in quotas.items():
        pool = sorted((c for c in cells if key(c) == name), key=lambda c: c['cell_id'])
        if n > len(pool):
            raise ValueError(f'Quota {name}={n} but only {len(pool)} cells')
        chosen += rng.sample(pool, n)
    rng.shuffle(chosen)
    return chosen


ZONE_HINT = '<span>main = BOX·OP가 아닌 일반 객석(1층·2층 모두)</span>'
ROW_HINT = '<span>예: A, Q. OP석은 왼쪽 원 번호(1, 2). BOX석처럼 행이 없으면 비워 두세요.</span>'
SHEET_TEXT = {
    'haeorum': {'zones': ['OP구역', 'A구역', 'B구역', 'C구역', 'BOX 1구역', 'BOX 2구역', 'BOX 3구역', 'BOX 4구역',
                          'other'],
                'zone_hint': '<span>도면에 적힌 구역 이름. 층은 항목 ID 앞부분(f1~f3)이고, 왼쪽 그림이 그 층입니다.</span>',
                'row_hint': '<span>통로에 적힌 열 번호의 숫자만(예: 3열이면 3). BOX석처럼 열이 없으면 비워 두세요.</span>'},
    'haneul': {'zones': ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'other'],
               'zone_hint': '<span>무대 둘레에 적힌 구역 글자(A~G).</span>',
               'row_hint': '<span>이 도면에는 행 표시가 없습니다. 비워 두세요.</span>'},
}


def write_sheet(folder, plan, entries, seed, sampling):
    """Blind page and samples file in make_blind_review's format, with this plan's zone names and hints."""
    text = SHEET_TEXT[plan]
    for marker in (ZONE_HINT, ROW_HINT):
        if marker not in PAGE:
            raise ValueError('make_blind_review.PAGE changed; update the hint markers')
    data = {'schema_version': 1, 'seed': seed, 'zones': text['zones'], 'sampling': sampling, 'samples': entries}
    options = ''.join(f'<option value="{z}">{z}</option>' for z in text['zones'])
    payload = json.dumps(data, ensure_ascii=False).replace('<', '\\u003c')
    page = (PAGE.replace(ZONE_HINT, text['zone_hint']).replace(ROW_HINT, text['row_hint'])
            .replace('__ZONES__', options).replace('__NAME__', f'{plan}-blind').replace('__DATA__', payload))
    (folder/'blind-review.html').write_text(page, encoding='utf-8')
    (folder/'blind-review-samples.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')


def floor_context(rgb, cell, cuts, destination, width=1600):
    """Human context for Haeorum: the cell's floor only, readable at screen width, with the same corner marks."""
    y0 = 0 if cell['floor'] == 1 else int(cuts[cell['floor'] - 2])
    y1 = rgb.height if cell['floor'] == len(cuts) + 1 else int(cuts[cell['floor'] - 1])
    region = rgb.crop((0, y0, rgb.width, y1))
    s = width/region.width
    region = region.resize((width, round(region.height*s)), Image.LANCZOS)
    b = cell['bbox_px']
    jpeg_context(region, [b[0]*s, (b[1] - y0)*s, b[2]*s, (b[3] - y0)*s]).save(destination)


def build(plan, out=OUT):
    folder = out/plan
    meta = json.loads((folder/'cells.json').read_text(encoding='utf-8'))
    rgb, sha = load_plan(plan, out)
    if sha != meta['source_sha256']:
        raise ValueError('plan.jpg differs from the one cells.json was built from')
    cells, pitch, digit = meta['cells'], meta['pitch_px'], meta['digit_height_px']
    report = {'plan': plan, 'cells': len(cells), 'pitch_px': pitch, 'digit_height_px': digit,
              'crop_margin_px': CROP_MARGIN_PITCHES*pitch, 'crop_enlargement': enlargement(digit),
              'context_scale': context_page(rgb)[1] if max(rgb.size) > API_LONG_EDGE else 1.0}
    items = draw_items(plan, folder, rgb, cells, pitch, digit)
    write = lambda name, value: (folder/name).write_text(json.dumps(value, indent=1), encoding='utf-8')
    by_id = {it['sample_id']: it for it in items}
    if plan == 'haeorum':
        write('items-n1.json', {'samples': items})
        sample = draw_sample(cells)
        ids = [sample_id(plan, c) for c in sample]
        write('sample-150.json', {'seed': SAMPLE_SEED, 'rule': f'{SAMPLE_PER_FLOOR} cells per floor, '
                                  'random.Random(seed).sample over each floor\'s cells sorted by cell_id',
                                  'samples': [{'sample_id': i} for i in ids]})
        write('items-sample150.json', {'samples': [by_id[i] for i in ids]})
        context_of = {i: by_id[i]['context'] for i in ids}
        for h in N5_HEIGHTS:
            write(f'items-n5-h{h:02d}.json',
                  {'samples': scaled_items(plan, folder, rgb, sample, pitch, digit, h, context_of)})
        chosen = []
        for floor, quotas in HAEORUM_BLIND_QUOTAS.items():
            chosen += draw_quotas([c for c in cells if c['floor'] == floor], haeorum_stratum, quotas,
                                  BLIND_SEEDS[plan] + floor)
        random.Random(BLIND_SEEDS[plan]).shuffle(chosen)
        (folder/'human-contexts').mkdir(exist_ok=True)
        for c in chosen:
            floor_context(rgb, c, meta['floor_cuts_y_px'], folder/f'human-contexts/{sample_id(plan, c)}.png')
        entries = [{'sample_id': sample_id(plan, c), 'document': plan, 'source_sha256': sha,
                    'crop': by_id[sample_id(plan, c)]['crop'],
                    'context': f'human-contexts/{sample_id(plan, c)}.png'} for c in chosen]
        sampling = (f'Purposive: per floor, quotas by row-segment position {HAEORUM_BLIND_QUOTAS} '
                    f'(seed {BLIND_SEEDS[plan]} + floor), drawn from detected cells only; predictions hidden.')
        report.update(sample=len(ids), n5_heights=list(N5_HEIGHTS))
    else:
        write('items-n4.json', {'samples': items})
        chosen = draw_quotas(cells, haneul_stratum, HANEUL_BLIND_QUOTAS, BLIND_SEEDS[plan])
        entries = [{'sample_id': sample_id(plan, c), 'document': plan, 'source_sha256': sha,
                    'crop': by_id[sample_id(plan, c)]['crop'], 'context': by_id[sample_id(plan, c)]['context']}
                   for c in chosen]
        sampling = (f'Purposive: quotas by box orientation {HANEUL_BLIND_QUOTAS} (seed {BLIND_SEEDS[plan]}), '
                    'drawn from detected boxes only, so undetected seats cannot appear; predictions hidden.')
    write_sheet(folder, plan, entries, BLIND_SEEDS[plan], sampling)
    report['blind'] = len(entries)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('plan', choices=['haeorum', 'haneul'])
    parser.add_argument('--output-dir', type=Path, default=OUT)
    parser.add_argument('--n10', action='store_true',
                        help=f'Haneul only: write items-n10.json with {N10_DIGIT_HEIGHT} px digit crops '
                             '(needs items-n4.json)')
    args = parser.parse_args()
    if args.n10:
        if args.plan != 'haneul':
            raise SystemExit('--n10 is for haneul')
        print(json.dumps(build_n10(args.output_dir), indent=1))
        return
    print(json.dumps(build(args.plan, args.output_dir), indent=1))


if __name__ == '__main__':
    main()
