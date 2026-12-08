"""Check how the image baseline holds up when a plan has another resolution.

No plan of these theatres exists at another resolution, so each plan is resized
by every factor (LANCZOS) and read by image_baseline.run. The result is scored
against a reference reading of the original plan: every reference cell is
matched to the nearest detected shape in the resized plan, and its number and
its full identity (zone, row, number) count as right, wrong or abstained.

The reference is a model reading (by default the full Sonnet reading), not
ground truth, and a resized copy is not a real scan at that resolution. Use
the output to see where readings start to fail, not as an accuracy figure.
Resized plans and all results stay in the ignored output folder.
"""
import argparse
from collections import Counter
import json
from pathlib import Path

from PIL import Image

from check_seatmap import norm
from compare_readings import load_model
from image_baseline import LETTER_RETRY_HEIGHT, NUMBER_RETRY_HEIGHT, run

BASE = Path(__file__).resolve().parent
FACTORS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.1, 1.25, 1.5, 2, 3]
THEATRES = ['theatre-2', 'theatre-3']
OUTCOMES = ('right', 'wrong', 'abstain')


def load_reference(reference_dir, readings, theatre):
    """Cells of the original plan that the reference reads as a numbered seat: center and reading."""
    seats = json.loads((reference_dir/theatre/'seats.json').read_text(encoding='utf-8'))['seats']
    found = load_model(reference_dir/readings)
    cells = []
    for seat in seats:
        reading = norm(found.get(f"{theatre}--{seat['candidate_id']}"))
        if reading and reading['is_seat'] == 'yes' and reading['number']:
            cells.append({'candidate_id': seat['candidate_id'], 'center_px': seat['center_px'], 'reading': reading})
    return cells


def score(seats, reference, factor, tolerance):
    """Count number and identity outcomes for reference cells against a run on a plan resized by factor.

    A reference cell with no detected shape within tolerance (original-plan
    pixels, per axis) counts as abstained for both and is listed in 'undetected'.
    """
    numbers, identities, undetected = Counter(), Counter(), 0
    for cell in reference:
        cx, cy = cell['center_px']
        seat = min(seats, key=lambda s: (s['center_px'][0]/factor-cx)**2 + (s['center_px'][1]/factor-cy)**2,
                   default=None)
        if seat is None or abs(seat['center_px'][0]/factor-cx) > tolerance or abs(seat['center_px'][1]/factor-cy) > tolerance:
            numbers['abstain'] += 1
            identities['abstain'] += 1
            undetected += 1
            continue
        truth = cell['reading']
        number = None if seat['number'] is None else str(seat['number'])
        numbers['abstain' if number is None else 'right' if number == truth['number'] else 'wrong'] += 1
        identity = (seat['block'], (seat['row'] or '').upper(), number) if seat['seat_id'] else None
        expected = (truth['zone'], truth['row'], truth['number'])
        identities['abstain' if identity is None else 'right' if identity == expected else 'wrong'] += 1
    return {'cells': len(reference), 'undetected': undetected,
            'numbers': {key: numbers[key] for key in OUTCOMES},
            'identities': {key: identities[key] for key in OUTCOMES}}


def resized_plan(source, factor, destination):
    """The plan itself at factor 1, else an RGB copy resized by factor."""
    if factor == 1:
        return source
    destination.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as image:
        size = (round(image.width*factor), round(image.height*factor))
        image.convert('RGB').resize(size, Image.LANCZOS).save(destination)
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--factor', type=float, action='append', help=f'Resize factor; repeatable (default: {FACTORS})')
    parser.add_argument('--theatre', action='append', help=f'Theatre folder under input/acc/; repeatable (default: {THEATRES})')
    parser.add_argument('--output-dir', type=Path, default=BASE/'output/resolution-sweep')
    parser.add_argument('--reference-dir', type=Path, default=BASE/'output/phase-abc',
                        help='Folder with <theatre>/seats.json of the original plan and the reading folder')
    parser.add_argument('--readings', default='api-sonnet-high-cells', help='Reading folder inside --reference-dir')
    parser.add_argument('--retry-height', type=float, default=NUMBER_RETRY_HEIGHT)
    parser.add_argument('--letter-retry-height', type=float, default=LETTER_RETRY_HEIGHT)
    parser.add_argument('--no-row-inference', action='store_true')
    parser.add_argument('--no-zone-marks', action='store_true')
    parser.add_argument('--no-row-order-guard', action='store_true')
    args = parser.parse_args()
    rows = []
    for theatre in args.theatre or THEATRES:
        source, = (BASE/'input'/'acc'/theatre).glob('*.jpg')
        reference = load_reference(args.reference_dir, args.readings, theatre)
        for factor in args.factor or FACTORS:
            destination = args.output_dir/f'x{factor:g}'/theatre
            result = run(resized_plan(source, factor, destination/'plan.png'), destination, args.retry_height,
                         args.letter_retry_height, not args.no_row_inference, not args.no_zone_marks,
                         not args.no_row_order_guard)
            cell_size = result['parameters'].get('modal_cell_size_px', 0)/factor
            rows.append({'theatre': theatre, 'factor': factor,
                         'digit_height_px': result['parameters']['number_retry']['plan_glyph_height_px'],
                         'warnings': [warning['code'] for warning in result['summary']['warnings']],
                         'shapes': result['summary']['shape_candidates'],
                         **score(result['seats'], reference, factor, max(4, cell_size*.25))})
    totals = []
    for factor in args.factor or FACTORS:
        group = [row for row in rows if row['factor'] == factor]
        totals.append({'factor': factor, 'digit_height_px': sorted({row['digit_height_px'] for row in group}),
                       'warned': any(row['warnings'] for row in group), 'cells': sum(row['cells'] for row in group),
                       **{kind: {key: sum(row[kind][key] for row in group) for key in OUTCOMES}
                          for kind in ('numbers', 'identities')}})
    args.output_dir.mkdir(parents=True, exist_ok=True)
    summary = {'reference': args.readings, 'retry_height': args.retry_height,
               'letter_retry_height': args.letter_retry_height, 'row_inference': not args.no_row_inference,
               'zone_marks': not args.no_zone_marks, 'row_order_guard': not args.no_row_order_guard,
               'totals': totals, 'runs': rows}
    (args.output_dir/'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    print(f"{'factor':>7}{'digit px':>12}{'warned':>8}{'numbers r/w/a':>16}{'identities r/w/a':>19}")
    for total in totals:
        cell = lambda kind: '/'.join(str(total[kind][key]) for key in OUTCOMES)
        heights = ','.join(f'{height:g}' for height in total['digit_height_px'])
        print(f"{total['factor']:>7g}{heights:>12}{'yes' if total['warned'] else 'no':>8}"
              f"{cell('numbers'):>16}{cell('identities'):>19}")


if __name__ == '__main__':
    main()
