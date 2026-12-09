"""Build reader items for the seat labels of vector seat plans (experiment N3).

Reads the output folder of extract_vector_seats.py and draws, for every seat
with a label (glyph outlines or text), the two images that
prompts/seat-reader-api.md describes, in the form the first venue's cells had:

- context: the whole plan page with red exterior corner brackets around the
  seat (run_experiment.jpeg_context, unchanged). The page is rendered at the
  largest zoom whose image the API does not shrink further (long edge 2576 px,
  4784 visual tokens; see claude_preread.image_tokens), so the model sees what
  is sent.
- crop: the page rendered at --crop-zoom, cut 100 px around the seat's box
  with a red rectangle around it (run_experiment.seat_crop_bounds and
  write_seat_crop, unchanged, as for the first venue's 36-px cells).

The vector source can be rendered at any scale. One crop zoom is used for
every plan so both floors keep their printed size ratio; the default 1.25
makes the smallest label glyphs (1F, 15.0 pt) about 19 px tall, just above
the 18-px glyph height the OCR work found reliable and close to the first
venue's digits (about 18-20 px in 36-px cells). The script refuses a zoom
that renders any label below --min-glyph-px.

Writes <output-dir>/label-items.json ({"format": ..., "samples": [{sample_id,
context, crop, plan, seat_id, label_source, class_sequence, text,
text_group}]}, image paths relative to the output folder) for
claude_preread.py --cells. sample_id is "<plan stem>--<seat id>". Images go to
label-contexts/ and label-crops/ in the Git-ignored output folder.
"""
from __future__ import annotations

import argparse
import json
import math
import statistics
from pathlib import Path

import numpy as np

from extract_vector_seats import bbox_union, render_page
from run_experiment import SEAT_CROP_PADDING, SEAT_HIGHLIGHT_PADDING, jpeg_context, seat_crop_bounds, write_seat_crop

BASE = Path(__file__).resolve().parent
CROP_ZOOM = 1.25
MIN_GLYPH_PX = 18
# claude_preread.image_tokens: the API shrinks an image above either limit.
CONTEXT_LONG_EDGE = 2576
CONTEXT_MAX_TOKENS = 4784
PATCH_PX = 28


def context_zoom(page_size_pt, long_edge=CONTEXT_LONG_EDGE, max_tokens=CONTEXT_MAX_TOKENS, step=0.005):
    """Largest zoom (a multiple of step) at which the whole page fits both API image limits unshrunk."""
    width, height = page_size_pt
    k = math.floor(min(long_edge / max(width, height), 4.0) / step)
    while k > 0:
        zoom = k * step
        w, h = math.ceil(width * zoom), math.ceil(height * zoom)
        if max(w, h) <= long_edge and math.ceil(w / PATCH_PX) * math.ceil(h / PATCH_PX) <= max_tokens:
            return round(zoom, 6)
        k -= 1
    raise ValueError(f'page {page_size_pt} cannot fit the context limits')


def label_box(seat):
    """Box of the printed label in PDF points: the glyph outlines, else the text span."""
    if seat['glyphs']:
        return bbox_union([g['bbox_pt'] for g in seat['glyphs']])
    return seat['text_bbox_pt']


def ink_height_px(image, box_px, dark=128):
    """Height of the dark pixels inside a box of a rendered page (text labels have no glyph boxes)."""
    x0, y0 = max(0, math.floor(box_px[0])), max(0, math.floor(box_px[1]))
    x1, y1 = min(image.width, math.ceil(box_px[2])), min(image.height, math.ceil(box_px[3]))
    region = np.asarray(image.crop((x0, y0, x1, y1)).convert('L')) < dark
    rows = np.flatnonzero(region.any(axis=1))
    return int(rows[-1] - rows[0] + 1) if len(rows) else 0


def glyph_height_px(seat, image, zoom):
    """Rendered height of the label's tallest glyph: exact from the outlines, measured from ink for text."""
    if seat['glyphs']:
        return max(g['bbox_pt'][3] - g['bbox_pt'][1] for g in seat['glyphs']) * zoom
    return ink_height_px(image, [v * zoom for v in seat['text_bbox_pt']])


def foreign_labels_in_highlight(seats, zoom):
    """Seat ids whose crop rectangle (seat box plus padding) overlaps another seat's label box."""
    pad = SEAT_HIGHLIGHT_PADDING['px'] / zoom
    boxes = {s['seat_id']: label_box(s) for s in seats if label_box(s)}
    hits = []
    for s in seats:
        b = s['outline_bbox_pt']
        rect = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]
        for other, lb in boxes.items():
            if other != s['seat_id'] and lb[0] < rect[2] and lb[2] > rect[0] and lb[1] < rect[3] and lb[3] > rect[1]:
                hits.append(s['seat_id'])
                break
    return hits


def load_plans(extraction_dir: Path):
    """[(stem, plan json, source PDF path)] in the order extract_vector_seats.py clustered them."""
    classes = json.loads((extraction_dir / 'glyph-classes.json').read_text(encoding='utf-8'))
    plans = []
    for pdf_name in classes['plans']:
        stem = Path(pdf_name).stem
        data = json.loads((extraction_dir / f'{stem}.vector-seats.json').read_text(encoding='utf-8'))
        source = Path(data['source_path'])
        if not source.is_file():
            raise FileNotFoundError(f'source PDF of {stem} not found: {source}')
        plans.append((stem, data, source))
    return plans


def stats(values):
    return {'min': round(min(values), 1), 'median': round(statistics.median(values), 1),
            'max': round(max(values), 1)} if values else None


def build(extraction_dir: Path, out: Path, crop_zoom=CROP_ZOOM, min_glyph_px=MIN_GLYPH_PX):
    """Draw every labeled seat's context and crop; return (items, format summary)."""
    plans = load_plans(extraction_dir)
    (out / 'label-contexts').mkdir(parents=True, exist_ok=True)
    (out / 'label-crops').mkdir(parents=True, exist_ok=True)
    items, summary = [], {'crop_zoom': crop_zoom, 'crop_margin_px': SEAT_CROP_PADDING['px'],
                          'min_glyph_px': min_glyph_px, 'plans': {}}
    for stem, data, source in plans:
        seats = data['seats']
        labeled = [s for s in seats if s['label_source'] != 'none']
        page = render_page(source, crop_zoom)
        heights = {s['seat_id']: glyph_height_px(s, page, crop_zoom) for s in labeled}
        too_small = sorted(sid for sid, h in heights.items() if h < min_glyph_px)
        if too_small:
            raise SystemExit(f'{stem}: {len(too_small)} labels render below {min_glyph_px} px at zoom {crop_zoom} '
                             f'(e.g. {too_small[:3]}); raise --crop-zoom')
        czoom = context_zoom(data['page_size_pt'])
        context_page = render_page(source, czoom)
        crop_sizes = []
        for s in labeled:
            sid = f"{stem}--{s['seat_id']}"
            context, crop = f'label-contexts/{sid}.png', f'label-crops/{sid}.png'
            box_ctx = [v * czoom for v in s['outline_bbox_pt']]
            jpeg_context(context_page, box_ctx).save(out / context)
            box = [v * crop_zoom for v in s['outline_bbox_pt']]
            bounds = seat_crop_bounds(box, 1, page.size, 'px')
            write_seat_crop(page, box, 1, bounds, 'px', out / crop)
            crop_sizes.append((bounds[2] - bounds[0], bounds[3] - bounds[1]))
            items.append({'sample_id': sid, 'context': context, 'crop': crop, 'plan': stem,
                          'seat_id': s['seat_id'], 'label_source': s['label_source'],
                          'class_sequence': s['class_sequence'], 'text': s['text'], 'text_group': s['text_group']})
        by_source = {}
        for s in labeled:
            by_source.setdefault(s['label_source'], []).append(heights[s['seat_id']])
        summary['plans'][stem] = {
            'seats': len(seats), 'items': len(labeled), 'skipped_unlabeled': len(seats) - len(labeled),
            'context_zoom': czoom, 'context_px': list(context_page.size),
            'crop_page_px': list(page.size),
            'crop_px': {'width': stats([w for w, _ in crop_sizes]), 'height': stats([h for _, h in crop_sizes])},
            'seat_box_px': stats([max(s['outline_bbox_pt'][2] - s['outline_bbox_pt'][0],
                                      s['outline_bbox_pt'][3] - s['outline_bbox_pt'][1]) * crop_zoom
                                  for s in labeled]),
            'glyph_height_px': {k: stats(v) for k, v in sorted(by_source.items())},
            'rectangles_touching_another_label': foreign_labels_in_highlight(labeled, crop_zoom),
        }
    summary['items'] = len(items)
    summary['bytes'] = sum((out / it[k]).stat().st_size for it in items for k in ('context', 'crop'))
    return items, summary


def write_items(out: Path, items, summary):
    path = out / 'label-items.json'
    path.write_text(json.dumps({'format': summary, 'samples': items}, ensure_ascii=False, indent=1) + '\n',
                    encoding='utf-8')
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--extraction-dir', type=Path, default=BASE / 'output/ntok-vector/dalorum',
                        help='Output folder of extract_vector_seats.py')
    parser.add_argument('--output-dir', type=Path, default=BASE / 'output/ntok-api/dalorum',
                        help='Git-ignored folder for the images and label-items.json')
    parser.add_argument('--crop-zoom', type=float, default=CROP_ZOOM, help='Pixels per PDF point in the crops')
    parser.add_argument('--min-glyph-px', type=float, default=MIN_GLYPH_PX,
                        help='Refuse a crop zoom that renders any label glyph shorter than this')
    args = parser.parse_args()
    items, summary = build(args.extraction_dir, args.output_dir, args.crop_zoom, args.min_glyph_px)
    path = write_items(args.output_dir, items, summary)
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    print(f'Wrote {len(items)} items to {path}')


if __name__ == '__main__':
    main()
