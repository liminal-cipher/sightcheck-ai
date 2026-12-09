"""Score a model's readings of vector-plan seat labels (experiment N3). No reading here is ground truth.

Reads the items from make_label_items.py, the readings claude_preread.py
collected (result-01.json and responses.jsonl in the run folder) and the
extraction of extract_vector_seats.py. The reader prompt was written for
another venue's cells, so its fields are first turned into one label string
per seat (model_string): whitespace is removed from row and number; when the
number holds any non-digit it is taken as the whole label (e.g. number "C12"),
otherwise the label is row + number (row "C", number "12" -> "C12").

1. Class purity, with no human or agent names: a glyph label is aligned when
   its model string has one character per glyph; the character at a glyph's
   position is what the model read for that glyph's shape class. A class is
   consistent when all its aligned occurrences got the same character.
   Unaligned labels are excluded and counted; text-numbered seats have no
   glyph classes and are not part of this metric.
2. Agreement with the pipeline labels composed by apply_glyph_names.compose
   from an unverified names file (default glyph-names.agent-unverified.csv):
   glyph seats compare the model string with the composed label, text seats
   compare the number. This is agreement between two unverified readings,
   never accuracy.
3. What the reader's fields hold: is_seat, zone, confidence, how row and
   number carry the label, and every item that is not a confident seat.
4. glyph-names.model-suggested.csv: for each consistent class the character
   the model read. It is model-derived and unverified, has no `name` column
   (apply_glyph_names.py refuses it as a names file) and is never written over
   the owner's glyph-names.csv.

Writes <run-dir>/label-scores.json and <run-dir>/label-readings.csv, and the
suggestion file (default: next to the run folder), all in the Git-ignored
output folder. Prints the summary.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

from apply_glyph_names import compose, read_glyph_names, read_zone_names

BASE = Path(__file__).resolve().parent
NOT_ACCURACY = 'agreement between two unverified readings (model vs agent-named classes); not accuracy'
SUGGESTION_FIELDS = ['class_id', 'model_suggested_unverified', 'status', 'aligned_occurrences', 'occurrences',
                     'characters_seen', 'provenance']
READING_FIELDS = ['sample_id', 'plan', 'seat_id', 'label_source', 'class_sequence', 'text', 'is_seat', 'zone',
                  'row', 'number', 'confidence', 'note', 'model_string', 'mapping', 'row_conflict', 'aligned',
                  'pipeline_label', 'pipeline_compared', 'agrees']


# ---------------------------------------------------------------- inputs

def load_items(path: Path):
    samples = json.loads(path.read_text(encoding='utf-8'))['samples']
    ids = [s['sample_id'] for s in samples]
    if len(set(ids)) != len(ids):
        raise ValueError('Duplicate sample IDs in the item list')
    return samples


def load_readings(run_dir: Path):
    """({sample_id: reading} from result-01.json, {sample_id: error} for items whose latest answer failed)."""
    readings = {r['sample_id']: r for r in json.loads((run_dir / 'result-01.json').read_text(encoding='utf-8'))}
    latest = {}
    path = run_dir / 'responses.jsonl'
    if path.exists():
        for line in path.read_text(encoding='utf-8').splitlines():
            if line.strip():
                entry = json.loads(line)
                latest[entry['sample_id']] = entry
    failed = {sid: e.get('error', '') for sid, e in latest.items() if not e.get('ok') and sid not in readings}
    return readings, failed


def check_items_match(items, extraction_dir: Path):
    """Seats of the extraction by (plan, seat_id); refuse items drawn from another extraction."""
    seats = {}
    for plan in sorted({it['plan'] for it in items}):
        data = json.loads((extraction_dir / f'{plan}.vector-seats.json').read_text(encoding='utf-8'))
        seats.update({(plan, s['seat_id']): s for s in data['seats']})
    for it in items:
        seat = seats.get((it['plan'], it['seat_id']))
        if seat is None or seat['class_sequence'] != it['class_sequence'] or seat['text'] != it['text']:
            raise ValueError(f"{it['sample_id']} does not match {extraction_dir}; rebuild the items")
    return seats


# ---------------------------------------------------------------- reading -> label

def model_string(reading):
    """(label string, mapping, row_conflict) for one reading; see the module docstring for the rule."""
    if reading is None:
        return None, 'failed', False
    row = re.sub(r'\s', '', reading.get('row') or '')
    number = re.sub(r'\s', '', reading.get('number') or '')
    if not row and not number:
        return '', 'empty', False
    if number and not number.isdigit():
        return number, 'label_in_number', bool(row) and not number.startswith(row)
    if row:
        return row + number, 'row_plus_number', False
    return number, 'number_only', False


# ---------------------------------------------------------------- metric 1

def class_purity(items, readings, class_ids):
    """Per class: occurrences, aligned occurrences, characters read, and consistent/inconsistent status."""
    occurrences = Counter()
    chars = defaultdict(Counter)
    labels = Counter()
    unaligned = []
    for it in items:
        sequence = it['class_sequence']
        if not sequence:
            labels['text_labels_excluded'] += 1
            continue
        occurrences.update(sequence)
        string, mapping, _ = model_string(readings.get(it['sample_id']))
        if string is None:
            labels['no_reading'] += 1
            continue
        if len(string) != len(sequence):
            labels['unaligned'] += 1
            unaligned.append({'sample_id': it['sample_id'], 'glyphs': len(sequence), 'model_string': string,
                              'mapping': mapping})
            continue
        labels['aligned'] += 1
        for cid, ch in zip(sequence, string):
            chars[cid][ch] += 1
    classes = []
    for cid in class_ids:
        seen = chars[cid]
        aligned = sum(seen.values())
        status = ('no_aligned_occurrences' if not aligned else 'consistent' if len(seen) == 1 else 'inconsistent')
        top = seen.most_common(1)[0] if seen else None
        classes.append({'class_id': cid, 'occurrences': occurrences[cid], 'aligned_occurrences': aligned,
                        'characters': dict(seen.most_common()), 'status': status,
                        'majority': top[0] if top else None,
                        'majority_share': round(top[1] / aligned, 4) if top else None})
    status_counts = Counter(c['status'] for c in classes)
    aligned_total = sum(c['aligned_occurrences'] for c in classes)
    totals = {'classes': len(classes), **{k: status_counts.get(k, 0) for k in
                                          ('consistent', 'inconsistent', 'no_aligned_occurrences')},
              'glyph_labels': sum(1 for it in items if it['class_sequence']),
              'labels_aligned': labels['aligned'], 'labels_unaligned': labels['unaligned'],
              'labels_without_reading': labels['no_reading'], 'text_labels_excluded': labels['text_labels_excluded'],
              'aligned_glyph_occurrences': aligned_total,
              'aligned_occurrences_in_consistent_classes': sum(c['aligned_occurrences'] for c in classes
                                                               if c['status'] == 'consistent'),
              'consistent_classes_with_one_occurrence': sum(1 for c in classes if c['status'] == 'consistent'
                                                            and c['aligned_occurrences'] == 1)}
    return {'totals': totals, 'classes': classes, 'unaligned': unaligned}


# ---------------------------------------------------------------- metric 2

def pipeline_labels(items, seats, names, zones):
    """{sample_id: compose() result} for the unverified names given."""
    return {it['sample_id']: compose(seats[(it['plan'], it['seat_id'])], names, zones, it['plan']) for it in items}


def agreement(items, readings, pipeline):
    """Exact agreement of model strings (glyph seats) and numbers (text seats) with the composed labels."""
    counts = defaultdict(Counter)
    mismatches = []
    zone_pairs = Counter()
    for it in items:
        reading = readings.get(it['sample_id'])
        composed = pipeline[it['sample_id']]
        kind = 'text' if it['label_source'] == 'text' else 'glyphs'
        if reading is None:
            counts[kind]['no_reading'] += 1
            continue
        if composed['status'] != 'composed':
            counts[kind]['pipeline_abstained'] += 1
            continue
        if kind == 'text':
            expected = composed['number']
            got = re.sub(r'\s', '', reading.get('number') or '')
            zone_pairs[(composed['zone'], reading.get('zone', ''))] += 1
        else:
            expected = composed['label']
            got = model_string(reading)[0]
        counts[kind]['compared'] += 1
        if got == expected:
            counts[kind]['agree'] += 1
        else:
            mismatches.append({'sample_id': it['sample_id'], 'label_source': it['label_source'],
                               'pipeline': expected, 'model': got,
                               **{k: reading.get(k, '') for k in ('is_seat', 'zone', 'row', 'number', 'confidence',
                                                                  'note')}})
    by_kind = {}
    for kind, c in sorted(counts.items()):
        by_kind[kind] = {**dict(c), 'agree_rate': round(c['agree'] / c['compared'], 4) if c['compared'] else None}
    compared = sum(c['compared'] for c in counts.values())
    agree = sum(c['agree'] for c in counts.values())
    return {'interpretation': NOT_ACCURACY, 'compared': compared, 'agree': agree,
            'agree_rate': round(agree / compared, 4) if compared else None, 'by_label_source': by_kind,
            'text_seat_zones_pipeline_vs_model': {f'{a} -> {b}': n for (a, b), n in sorted(zone_pairs.items())},
            'mismatches': mismatches}


# ---------------------------------------------------------------- metric 3

def reader_fields(items, readings, failed):
    """How the reader's fields carry these labels, and the items it did not read as a confident seat."""
    fields = defaultdict(lambda: defaultdict(Counter))
    flagged = []
    for it in items:
        kind = 'text' if it['label_source'] == 'text' else 'glyphs'
        reading = readings.get(it['sample_id'])
        string, mapping, conflict = model_string(reading)
        fields[kind]['mapping'][mapping] += 1
        fields[kind]['row_conflict'][str(conflict).lower()] += 1
        if reading is None:
            continue
        for key in ('is_seat', 'zone', 'confidence'):
            fields[kind][key][reading.get(key, '')] += 1
        if reading.get('is_seat') != 'yes' or reading.get('confidence') != 'high' or not string:
            flagged.append({'sample_id': it['sample_id'], 'label_source': it['label_source'], 'model_string': string,
                            **{k: reading.get(k, '') for k in ('is_seat', 'zone', 'row', 'number', 'confidence',
                                                               'note')}})
    return {'by_label_source': {k: {f: dict(c.most_common()) for f, c in v.items()} for k, v in sorted(fields.items())},
            'failed_requests': [{'sample_id': sid, 'error': err} for sid, err in sorted(failed.items())],
            'not_confident_seat': flagged}


# ---------------------------------------------------------------- metric 4

def suggestion_rows(purity, model):
    provenance = f'{model} reading via class purity; model-derived, unverified, not a human name'
    rows = []
    for c in purity['classes']:
        rows.append({'class_id': c['class_id'],
                     'model_suggested_unverified': c['majority'] if c['status'] == 'consistent' else '',
                     'status': c['status'], 'aligned_occurrences': c['aligned_occurrences'],
                     'occurrences': c['occurrences'],
                     'characters_seen': ' '.join(f'{ch}:{n}' for ch, n in c['characters'].items()),
                     'provenance': provenance})
    return rows


def write_suggestions(path: Path, rows):
    if path.name == 'glyph-names.csv':
        raise ValueError('Refusing to write model suggestions into the owner\'s glyph-names.csv')
    with path.open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, SUGGESTION_FIELDS)
        writer.writeheader()
        writer.writerows(rows)


# ---------------------------------------------------------------- run

def score(items_path: Path, run_dir: Path, extraction_dir: Path, names_path: Path, zones_path: Path | None,
          suggestions_path: Path):
    items = load_items(items_path)
    readings, failed = load_readings(run_dir)
    unknown = sorted(set(readings) - {it['sample_id'] for it in items})
    if unknown:
        raise ValueError(f'Readings for IDs not in the item list: {unknown[:5]}')
    seats = check_items_match(items, extraction_dir)
    class_ids = [c['class_id'] for c in
                 json.loads((extraction_dir / 'glyph-classes.json').read_text(encoding='utf-8'))['classes']]
    model = json.loads((run_dir / 'run.json').read_text(encoding='utf-8')).get('model', 'model')

    purity = class_purity(items, readings, class_ids)
    names = read_glyph_names(names_path, class_ids)
    pipeline = pipeline_labels(items, seats, names, read_zone_names(zones_path))
    agree = agreement(items, readings, pipeline)
    fields = reader_fields(items, readings, failed)
    write_suggestions(suggestions_path, suggestion_rows(purity, model))

    with (run_dir / 'label-readings.csv').open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, READING_FIELDS)
        writer.writeheader()
        for it in items:
            reading = readings.get(it['sample_id']) or {}
            string, mapping, conflict = model_string(readings.get(it['sample_id']))
            composed = pipeline[it['sample_id']]
            compared = composed['number'] if it['label_source'] == 'text' else composed['label']
            got = re.sub(r'\s', '', reading.get('number') or '') if it['label_source'] == 'text' else string
            writer.writerow({'sample_id': it['sample_id'], 'plan': it['plan'], 'seat_id': it['seat_id'],
                             'label_source': it['label_source'], 'class_sequence': ' '.join(it['class_sequence']),
                             'text': it['text'] or '', **{k: reading.get(k, '') for k in
                                                          ('is_seat', 'zone', 'row', 'number', 'confidence', 'note')},
                             'model_string': '' if string is None else string, 'mapping': mapping,
                             'row_conflict': conflict,
                             'aligned': bool(it['class_sequence']) and string is not None
                             and len(string) == len(it['class_sequence']),
                             'pipeline_label': composed['label'] or '', 'pipeline_compared': compared or '',
                             'agrees': bool(reading) and composed['status'] == 'composed' and got == compared})

    summary = {
        'items': len(items), 'readings': len(readings), 'failed': len(failed),
        'no_answer': len(items) - len(readings) - len(failed), 'model': model,
        'note': 'No value here is ground truth; only human labels are.',
        'class_purity': purity['totals'],
        'pipeline_agreement': {k: v for k, v in agree.items() if k != 'mismatches'} | {
            'mismatches': len(agree['mismatches']), 'names_file': names_path.name},
        'reader_fields': fields['by_label_source'],
        'not_confident_seat': len(fields['not_confident_seat']),
        'suggestions_file': str(suggestions_path),
        'suggested_classes': sum(1 for c in purity['classes'] if c['status'] == 'consistent'),
    }
    report = {'summary': summary, 'class_purity': purity, 'pipeline_agreement': agree, 'reader_fields': fields}
    (run_dir / 'label-scores.json').write_text(json.dumps(report, ensure_ascii=False, indent=1) + '\n',
                                               encoding='utf-8')
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('run_dir', type=Path, help='Run folder of claude_preread.py with result-01.json')
    parser.add_argument('--items', type=Path, help='Item list from make_label_items.py '
                                                   '(default: <run-dir>/../label-items.json)')
    parser.add_argument('--extraction-dir', type=Path, default=BASE / 'output/ntok-vector/dalorum')
    parser.add_argument('--pipeline-names', type=Path,
                        help='Names file the compared labels are composed from '
                             '(default: <extraction-dir>/glyph-names.agent-unverified.csv)')
    parser.add_argument('--pipeline-zones', type=Path,
                        help='Zone names (default: <extraction-dir>/zone-names.agent-unverified.csv)')
    parser.add_argument('--suggestions', type=Path,
                        help='Output (default: <run-dir>/../glyph-names.model-suggested.csv)')
    args = parser.parse_args()
    run_dir = args.run_dir
    summary = score(args.items or run_dir.parent / 'label-items.json', run_dir, args.extraction_dir,
                    args.pipeline_names or args.extraction_dir / 'glyph-names.agent-unverified.csv',
                    args.pipeline_zones or args.extraction_dir / 'zone-names.agent-unverified.csv',
                    args.suggestions or run_dir.parent / 'glyph-names.model-suggested.csv')
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
