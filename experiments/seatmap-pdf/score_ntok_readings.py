"""Aggregate the NTOK raster-plan readings into the metrics fixed in api-experiment-plan-ntok.md.

No NTOK cell has a human label yet, so every figure from "all" is agreement
between two readers (model runs, or a model run and local OCR), never
accuracy. The "human" mode scores readers against the owner's blind labels
once they exist.

Only the number is compared. The reader prompt names the first venue's zones
(main, BOX-1, ...), which do not exist here, so zone and row answers are kept
in the run files but not scored.

A reading "reads" a cell when it says is_seat "yes" and gives exactly one
number of 1-3 digits; anything else (not a seat, unsure, no number, several
numbers, a failed request) counts as abstaining.

Modes:
  all     every metric of the plan for the runs that exist; writes <output-dir>/scores.json
  human   score runs and local OCR against a blind label file
"""
from collections import Counter
from pathlib import Path
import argparse
import json
import re

from check_seatmap import check
from compare_readings import load_model
from ntok_raster import OUT

# Run folder (under <output-dir>/<plan>/) for each run in the plan, and the run each is compared with.
RUNS = {
    'haeorum': {
        'n1-sonnet-high': None, 'n2-sonnet-high-r2': 'n1-sonnet-high',
        'n5-sonnet-high-h07': 'n1-sonnet-high', 'n5-sonnet-high-h10': 'n1-sonnet-high',
        'n5-sonnet-high-h14': 'n1-sonnet-high', 'n5-sonnet-high-h18': 'n1-sonnet-high',
        'n6-sonnet-high-p1': 'n1-sonnet-high', 'n6-sonnet-high-p2': 'n1-sonnet-high',
        'n7-haiku-high': 'n1-sonnet-high', 'n7-opus-high': 'n1-sonnet-high',
    },
    'haneul': {'n4-sonnet-high': None, 'n4-opus-high': 'n4-sonnet-high', 'n4-sonnet-high-r2': 'n4-sonnet-high'},
}


def number_of(reading):
    """The single 1-3 digit number a reading gives for a seat, else None (abstain)."""
    if not reading or reading.get('is_seat') != 'yes':
        return None
    groups = re.findall(r'\d+', str(reading.get('number') or ''))
    return groups[0] if len(groups) == 1 and len(groups[0]) <= 3 else None


def read_share(ids, readings):
    """How a run answered the listed cells."""
    numbers = {i: number_of(readings.get(i)) for i in ids}
    is_seat = Counter((readings.get(i) or {}).get('is_seat', 'missing') for i in ids)
    confidence = Counter((readings.get(i) or {}).get('confidence', 'missing') for i in ids
                         if numbers[i] is not None)
    return {'cells': len(ids), 'read': sum(v is not None for v in numbers.values()),
            'abstained': sum(v is None for v in numbers.values()),
            'missing_response': sum(i not in readings for i in ids),
            'is_seat': dict(is_seat), 'confidence_of_read': dict(confidence)}


def agreement(ids, a, b):
    """Cell-level comparison of two readers' numbers over the listed cells.

    same: both read the same number; both_abstained; differ: both read, different numbers;
    only_a / only_b: one read, the other abstained. a and b map id -> number or None.
    """
    out = Counter()
    for i in ids:
        x, y = a.get(i), b.get(i)
        if x is None and y is None:
            out['both_abstained'] += 1
        elif x is None:
            out['only_b'] += 1
        elif y is None:
            out['only_a'] += 1
        else:
            out['same' if x == y else 'differ'] += 1
    both = out['same'] + out['differ']
    return {'cells': len(ids), **{k: out[k] for k in ('same', 'differ', 'only_a', 'only_b', 'both_abstained')},
            'same_outcome': out['same'] + out['both_abstained'],
            'same_share_where_both_read': round(out['same']/both, 4) if both else None}


def segment_check(cells, numbers, pitch):
    """check_seatmap.check on Haeorum row segments: each segment is its own row, straightened.

    numbers maps cell_id -> number or None. Cells outside a segment are not checked.
    """
    seats, readings = [], {}
    for c in cells:
        if 'segment' not in c:
            continue
        # Straighten each segment: along = rank x pitch, every segment on its own line.
        seats.append({'candidate_id': c['cell_id'], 'center_px': [c['segment_rank']*pitch, c['segment']*10*pitch]})
        if numbers.get(c['cell_id']) is not None:
            readings[c['cell_id']] = {'is_seat': 'yes', 'zone': f"seg-{c['segment']:03d}", 'row': '',
                                      'number': numbers[c['cell_id']]}
    result = check(seats, readings, pitch)
    summary = result['summary']
    return {'checked_cells': len(seats), 'read_in_segments': len(readings),
            'flagged_cells': sum(1 for f in result['flags'].values() if set(f) - {'unread'}),
            'by_reason': {k: v for k, v in summary['by_reason'].items() if k != 'unread'},
            'segments_with_duplicate_numbers': len({readings[c]['zone'] for c, f in result['flags'].items()
                                                    if 'duplicate_id' in f}),
            'segments_with_missing_numbers': summary['rows_with_missing_numbers']}


def load_ocr(folder):
    path = folder/'ocr-readings.json'
    if not path.exists():
        return None
    return {r['cell_id']: r['number'] for r in json.loads(path.read_text(encoding='utf-8'))['readings']}


def run_numbers(folder, plan):
    """{cell_id: number or None} and the raw readings of a run folder, keyed by cell_id."""
    raw = load_model(folder)
    prefix = f'{plan}--'
    readings = {k[len(prefix):]: v for k, v in raw.items() if k.startswith(prefix)}
    return {k: number_of(v) for k, v in readings.items()}, readings


def run_ids(folder, plan):
    """Cell IDs the run was asked to read, from the item list named in run.json."""
    run = json.loads((folder/'run.json').read_text(encoding='utf-8'))
    items = json.loads((folder.parent/run['ids']).read_text(encoding='utf-8'))['samples']
    return [s['sample_id'][len(plan) + 2:] for s in items]


def score_plan(plan, out=OUT):
    folder = out/plan
    meta = json.loads((folder/'cells.json').read_text(encoding='utf-8'))
    ocr = load_ocr(folder)
    report = {'plan': plan, 'detected': meta['counts'], 'runs': {}}
    if ocr is not None:
        all_ids = [c['cell_id'] for c in meta['cells']]
        report['local_ocr'] = {'accepted': sum(ocr.get(i) is not None for i in all_ids), 'cells': len(all_ids)}
        if plan == 'haeorum':
            report['local_ocr']['segment_check'] = segment_check(meta['cells'], ocr, meta['pitch_px'])
    numbers = {}
    for name, base in RUNS[plan].items():
        run_dir = folder/name
        if not (run_dir/'result-01.json').exists():
            continue
        ids = run_ids(run_dir, plan)
        numbers[name], readings = run_numbers(run_dir, plan)
        entry = {'items': len(ids), 'answers': read_share(ids, {i: readings.get(i) for i in ids if i in readings})}
        if base and base in numbers:
            entry['vs_' + base] = agreement(ids, numbers[name], numbers[base])
        if ocr is not None:
            accepted = [i for i in ids if ocr.get(i) is not None]
            entry['vs_local_ocr_where_accepted'] = agreement(accepted, numbers[name], ocr)
        if plan == 'haeorum' and len(ids) == len(meta['cells']):
            entry['segment_check'] = segment_check(meta['cells'], numbers[name], meta['pitch_px'])
        report['runs'][name] = entry
    sample = folder/'sample-150.json'
    if plan == 'haeorum' and sample.exists() and {'n1-sonnet-high', 'n2-sonnet-high-r2'} <= set(numbers):
        # Run-to-run baseline for N5-N7: the repeat read (N2) against N1 on the same 150 cells.
        ids = [s['sample_id'][len(plan) + 2:] for s in json.loads(sample.read_text(encoding='utf-8'))['samples']]
        report['n2_vs_n1_on_sample150'] = agreement(ids, numbers['n2-sonnet-high-r2'], numbers['n1-sonnet-high'])
    return report


def score_human(plan, labels_path, out=OUT):
    """Right / wrong / abstained per reader on the human-labeled cells (number and seat call only)."""
    folder = out/plan
    samples = json.loads(labels_path.read_text(encoding='utf-8'))['samples']
    truth = {s['sample_id'][len(plan) + 2:]: s['label'] for s in samples
             if s.get('label', {}).get('status') == 'reviewed' and s['label'].get('is_seat')}
    readers = {name: run_numbers(folder/name, plan)[0] for name in RUNS[plan]
               if (folder/name/'result-01.json').exists()}
    ocr = load_ocr(folder)
    if ocr is not None:
        readers['local_ocr'] = ocr
    report = {'labeled': len(truth), 'not_seat_by_label': sum(t['is_seat'] != 'yes' for t in truth.values()),
              'readers': {}}
    for name, found in readers.items():
        tally, errors = Counter(), []
        for cid, label in truth.items():
            if cid not in found:
                tally['not_in_run'] += 1
                continue
            given = found[cid]
            if label['is_seat'] != 'yes':
                outcome = 'right' if given is None else 'wrong'
            else:
                expected = number_of({'is_seat': 'yes', 'number': label.get('number', '')})
                outcome = 'abstained' if given is None else 'right' if given == expected else 'wrong'
            tally[outcome] += 1
            if outcome == 'wrong':
                errors.append({'cell_id': cid, 'label': label, 'reader': given})
        report['readers'][name] = {**{k: tally[k] for k in ('right', 'wrong', 'abstained', 'not_in_run')},
                                   'wrong_cells': errors}
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('mode', choices=['all', 'human'])
    parser.add_argument('--plan', choices=sorted(RUNS), action='append',
                        help='Default for "all": both plans; required for "human"')
    parser.add_argument('--labels', type=Path, help='Blind result JSON exported from blind-review.html')
    parser.add_argument('--output-dir', type=Path, default=OUT)
    args = parser.parse_args()
    if args.mode == 'all':
        report = {plan: score_plan(plan, args.output_dir) for plan in args.plan or sorted(RUNS)}
        (args.output_dir/'scores.json').write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')
    else:
        if not args.plan or len(args.plan) != 1 or not args.labels:
            raise SystemExit('"human" needs one --plan and --labels')
        report = score_human(args.plan[0], args.labels, args.output_dir)
        (args.output_dir/f'{args.plan[0]}-human-scores.json').write_text(
            json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
