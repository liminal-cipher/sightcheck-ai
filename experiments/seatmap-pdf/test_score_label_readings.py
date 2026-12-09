"""Scoring of label readings from synthetic extractions and readings, never real venue data."""

from __future__ import annotations

import csv
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import score_label_readings as slr

BASE = Path(__file__).resolve().parent
CLASS_IDS = ['c01', 'c02', 'c03', 'c04', 'c05']
# Agent-style (unverified) names the pipeline labels are composed from: c01=A, c02=1, c03=2, c04=B, c05=C.
NAMES = {'c01': 'A', 'c02': '1', 'c03': '2', 'c04': 'B', 'c05': 'C'}
SEATS = [  # seat_id, class_sequence, text
    ('s0001', ['c01', 'c02'], None),         # A1
    ('s0002', ['c01', 'c03'], None),         # A2
    ('s0003', ['c04', 'c02'], None),         # B1
    ('s0004', ['c04', 'c02', 'c03'], None),  # B12
    ('s0005', ['c05', 'c02', 'c02'], None),  # C11
    ('s0006', ['c01', 'c03'], None),         # A2, request failed
    ('s0007', [], '3'),                      # box seat with a text number
]
READINGS = {  # sample_id suffix: (is_seat, zone, row, number, confidence, note)
    's0001': ('yes', 'main', 'A', '1', 'high', ''),           # row + number
    's0002': ('yes', 'main', '', 'A2', 'high', ''),           # whole label in number
    's0003': ('yes', 'main', 'B', '7', 'medium', 'faint'),    # c02 read as 7 here: c02 inconsistent
    's0004': ('yes', 'main', 'B', ' 12', 'high', ''),         # whitespace ignored
    's0005': ('yes', 'main', '', '11', 'low', 'no row seen'),  # 2 characters for 3 glyphs: unaligned
    's0007': ('yes', 'BOX-1', '', '3', 'high', ''),
}


def reading(sid, values):
    return dict(zip(['sample_id', 'is_seat', 'zone', 'row', 'number', 'confidence', 'note'], [sid, *values]))


class ModelStringTests(unittest.TestCase):
    def test_rules(self):
        cases = [
            (('A', '12'), ('A12', 'row_plus_number', False)),
            (('', 'A12'), ('A12', 'label_in_number', False)),
            (('A', 'A12'), ('A12', 'label_in_number', False)),
            (('B', 'A12'), ('A12', 'label_in_number', True)),
            (('', '12'), ('12', 'number_only', False)),
            ((' ', ''), ('', 'empty', False)),
            (('A ', '1 2'), ('A12', 'row_plus_number', False)),
        ]
        for (row, number), expected in cases:
            self.assertEqual(slr.model_string({'row': row, 'number': number}), expected, (row, number))
        self.assertEqual(slr.model_string(None), (None, 'failed', False))


class ScoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.extraction = root / 'extraction'
        self.extraction.mkdir()
        seats = [{'seat_id': sid, 'label_source': 'text' if text else 'glyphs', 'class_sequence': seq, 'text': text,
                  'text_group': 'T1' if text else None, 'order_issue': None} for sid, seq, text in SEATS]
        (self.extraction / 'plan.vector-seats.json').write_text(json.dumps({'seats': seats}), encoding='utf-8')
        (self.extraction / 'glyph-classes.json').write_text(json.dumps(
            {'plans': ['plan.pdf'], 'classes': [{'class_id': c} for c in CLASS_IDS]}), encoding='utf-8')
        self.write_csv(self.extraction / 'glyph-names.agent-unverified.csv', ['class_id', 'name'],
                       [{'class_id': c, 'name': n} for c, n in NAMES.items()])
        self.write_csv(self.extraction / 'zone-names.agent-unverified.csv', ['plan', 'group_id', 'name'],
                       [{'plan': 'plan', 'group_id': 'T1', 'name': 'BOX1'}])
        self.out = root / 'api'
        self.out.mkdir()
        items = [{'sample_id': f'plan--{sid}', 'context': 'c.png', 'crop': 'k.png', 'plan': 'plan', 'seat_id': sid,
                  'label_source': s['label_source'], 'class_sequence': seq, 'text': text, 'text_group': s['text_group']}
                 for (sid, seq, text), s in zip(SEATS, seats)]
        (self.out / 'label-items.json').write_text(json.dumps({'samples': items}), encoding='utf-8')
        self.run_dir = self.out / 'run'
        self.run_dir.mkdir()
        (self.run_dir / 'run.json').write_text(json.dumps({'model': 'claude-test'}), encoding='utf-8')
        (self.run_dir / 'result-01.json').write_text(json.dumps(
            [reading(f'plan--{sid}', v) for sid, v in READINGS.items()]), encoding='utf-8')
        responses = [{'sample_id': f'plan--{sid}', 'ok': True} for sid in READINGS]
        responses.append({'sample_id': 'plan--s0006', 'ok': False, 'error': 'stop_reason max_tokens'})
        (self.run_dir / 'responses.jsonl').write_text('\n'.join(json.dumps(r) for r in responses), encoding='utf-8')

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def write_csv(path, fields, rows):
        with path.open('w', encoding='utf-8-sig', newline='') as f:
            writer = csv.DictWriter(f, fields)
            writer.writeheader()
            writer.writerows(rows)

    def score(self, suggestions=None):
        return slr.score(self.out / 'label-items.json', self.run_dir, self.extraction,
                         self.extraction / 'glyph-names.agent-unverified.csv',
                         self.extraction / 'zone-names.agent-unverified.csv',
                         suggestions or self.out / 'glyph-names.model-suggested.csv')

    def test_class_purity(self):
        summary = self.score()
        totals = summary['class_purity']
        self.assertEqual((totals['labels_aligned'], totals['labels_unaligned'], totals['labels_without_reading'],
                          totals['text_labels_excluded']), (4, 1, 1, 1))
        self.assertEqual((totals['consistent'], totals['inconsistent'], totals['no_aligned_occurrences']), (3, 1, 1))
        report = json.loads((self.run_dir / 'label-scores.json').read_text(encoding='utf-8'))
        classes = {c['class_id']: c for c in report['class_purity']['classes']}
        self.assertEqual(classes['c01']['status'], 'consistent')
        self.assertEqual(classes['c01']['characters'], {'A': 2})
        self.assertEqual(classes['c01']['occurrences'], 3)  # also in the failed s0006
        self.assertEqual(classes['c02']['status'], 'inconsistent')
        self.assertEqual(classes['c02']['characters'], {'1': 2, '7': 1})
        self.assertEqual(classes['c02']['occurrences'], 5)  # two more in the unaligned s0005
        self.assertEqual(classes['c03']['characters'], {'2': 2})
        self.assertEqual(classes['c05']['status'], 'no_aligned_occurrences')
        self.assertEqual(report['class_purity']['unaligned'][0]['sample_id'], 'plan--s0005')

    def test_pipeline_agreement_is_not_accuracy(self):
        summary = self.score()
        agree = summary['pipeline_agreement']
        self.assertIn('not accuracy', agree['interpretation'])
        self.assertEqual(agree['by_label_source']['glyphs']['compared'], 5)
        self.assertEqual(agree['by_label_source']['glyphs']['agree'], 3)  # s0003 B7 vs B1, s0005 11 vs C11
        self.assertEqual(agree['by_label_source']['glyphs']['no_reading'], 1)
        self.assertEqual(agree['by_label_source']['text'], {'compared': 1, 'agree': 1, 'agree_rate': 1.0})
        self.assertEqual(agree['text_seat_zones_pipeline_vs_model'], {'BOX1 -> BOX-1': 1})
        report = json.loads((self.run_dir / 'label-scores.json').read_text(encoding='utf-8'))
        self.assertEqual(sorted((m['pipeline'], m['model']) for m in report['pipeline_agreement']['mismatches']),
                         [('B1', 'B7'), ('C11', '11')])

    def test_reader_fields(self):
        summary = self.score()
        glyphs = summary['reader_fields']['glyphs']
        self.assertEqual(glyphs['mapping'], {'row_plus_number': 3, 'label_in_number': 1, 'number_only': 1,
                                             'failed': 1})
        self.assertEqual(summary['reader_fields']['text']['mapping'], {'number_only': 1})
        self.assertEqual(summary['reader_fields']['text']['zone'], {'BOX-1': 1})
        self.assertEqual(summary['failed'], 1)
        self.assertEqual(summary['not_confident_seat'], 2)  # s0003 medium, s0005 low
        report = json.loads((self.run_dir / 'label-scores.json').read_text(encoding='utf-8'))
        self.assertEqual(report['reader_fields']['failed_requests'][0]['sample_id'], 'plan--s0006')
        with (self.run_dir / 'label-readings.csv').open(encoding='utf-8-sig') as f:
            rows = {r['seat_id']: r for r in csv.DictReader(f)}
        self.assertEqual((rows['s0002']['model_string'], rows['s0002']['agrees']), ('A2', 'True'))
        self.assertEqual((rows['s0005']['aligned'], rows['s0005']['agrees']), ('False', 'False'))
        self.assertEqual(rows['s0006']['mapping'], 'failed')

    def test_suggestions_are_marked_and_kept_apart(self):
        path = self.out / 'glyph-names.model-suggested.csv'
        self.score(path)
        with path.open(encoding='utf-8-sig') as f:
            rows = {r['class_id']: r for r in csv.DictReader(f)}
        self.assertNotIn('name', next(iter(rows.values())))
        self.assertEqual({c: r['model_suggested_unverified'] for c, r in rows.items()},
                         {'c01': 'A', 'c02': '', 'c03': '2', 'c04': 'B', 'c05': ''})
        self.assertTrue(all('unverified' in r['provenance'] and 'claude-test' in r['provenance']
                            for r in rows.values()))
        with self.assertRaises(ValueError):
            self.score(self.extraction / 'glyph-names.csv')
        self.assertFalse((self.extraction / 'glyph-names.csv').exists())
        # apply_glyph_names.py cannot take the suggestion file as a names file.
        from apply_glyph_names import NamesFileError, read_glyph_names
        with self.assertRaises(NamesFileError):
            read_glyph_names(path, CLASS_IDS)

    def test_stale_items_are_refused(self):
        items = json.loads((self.out / 'label-items.json').read_text(encoding='utf-8'))
        items['samples'][0]['class_sequence'] = ['c02', 'c01']
        (self.out / 'label-items.json').write_text(json.dumps(items), encoding='utf-8')
        with self.assertRaises(ValueError):
            self.score()

    def make_second_run(self):
        """A repeat run: s0002 read differently, s0005 failed, s0006 now read; the rest unchanged."""
        run2 = self.out / 'run2'
        run2.mkdir()
        (run2 / 'run.json').write_text(json.dumps({'model': 'claude-test'}), encoding='utf-8')
        values = {**READINGS, 's0002': ('yes', 'main', '', 'A3', 'high', ''), 's0006': ('yes', 'main', 'A', '2', 'high', '')}
        del values['s0005']
        (run2 / 'result-01.json').write_text(json.dumps(
            [reading(f'plan--{sid}', v) for sid, v in values.items()]), encoding='utf-8')
        return run2

    def test_compare_two_runs(self):
        run2 = self.make_second_run()
        summary = slr.score(self.out / 'label-items.json', self.run_dir, self.extraction,
                            self.extraction / 'glyph-names.agent-unverified.csv',
                            self.extraction / 'zone-names.agent-unverified.csv',
                            self.run_dir / 'glyph-names.model-suggested.csv', compare_dir=run2)
        compared = summary['compared_with']
        self.assertIn('not accuracy', compared['interpretation'])
        self.assertEqual((compared['same'], compared['different'], compared['only_this'], compared['only_other'],
                          compared['both_without_reading']), (4, 1, 1, 1, 0))
        self.assertEqual(compared['same_rate_where_both_read'], 0.8)
        self.assertEqual(compared['same_all_fields_where_both_read'], 4)
        self.assertEqual(compared['by_label_source']['text'], {'same': 1})
        # Run 1: c01 A, c03 2, c04 B consistent. Run 2: c03 read as 3 once, so only c01 and c04.
        self.assertEqual(compared['class_suggestions'], {
            'consistent_in_both_same_character': 2, 'consistent_in_both_different_character': 0,
            'consistent_in_this_only': 1, 'consistent_in_other_only': 0, 'consistent_in_neither': 2})
        detail = json.loads((self.run_dir / 'label-compare-run2.json').read_text(encoding='utf-8'))
        self.assertEqual(sorted((d['sample_id'], d['outcome']) for d in detail['differences']),
                         [('plan--s0002', 'different'), ('plan--s0005', 'only_this'), ('plan--s0006', 'only_other')])

    def test_suggestions_of_another_run_are_not_overwritten(self):
        shared = self.out / 'glyph-names.model-suggested.csv'
        self.score(shared)
        self.score(shared)  # the same run may rewrite its own file
        run2 = self.make_second_run()
        with self.assertRaises(ValueError):
            slr.score(self.out / 'label-items.json', run2, self.extraction,
                      self.extraction / 'glyph-names.agent-unverified.csv',
                      self.extraction / 'zone-names.agent-unverified.csv', shared)
        self.assertIn('run run;', shared.read_text(encoding='utf-8-sig'))
        slr.score(self.out / 'label-items.json', run2, self.extraction,
                  self.extraction / 'glyph-names.agent-unverified.csv',
                  self.extraction / 'zone-names.agent-unverified.csv', run2 / 'glyph-names.model-suggested.csv')

    def test_cli(self):
        run = subprocess.run([sys.executable, str(BASE / 'score_label_readings.py'), str(self.run_dir),
                              '--extraction-dir', str(self.extraction)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(json.loads(run.stdout)['class_purity']['consistent'], 3)
        self.assertTrue((self.out / 'glyph-names.model-suggested.csv').exists())


if __name__ == '__main__':
    unittest.main()
