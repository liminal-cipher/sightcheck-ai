"""Names-file rules, abstentions and structure flags on synthetic seats, never source data."""

from __future__ import annotations

import csv
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

import apply_glyph_names as ag
import extract_vector_seats as ev
from test_extract_vector_seats import SHAPES, DIGIT_SHAPES, ROW_SHAPES, arc_seat, make_plan

# Class ids stand for glyph shapes; the human names them.
NAMES = {'cA': 'A', 'cB': 'B', **{f'c{d}': d for d in '0123456789'}}


def seat(sid, labels, x=0.0, y=0.0, facing=90.0, source='glyphs', order_issue=None, text=None, group=None):
    return {'seat_id': sid, 'center_pt': [x, y], 'facing_deg': facing, 'outline_bbox_pt': [x - 15, y - 15, x + 15, y + 15],
            'label_source': source, 'class_sequence': [f'c{ch}' for ch in labels], 'order_issue': order_issue,
            'text': text, 'text_group': group}


def arc_rows(rows=('A', 'B'), n=8):
    seats = []
    for r, row in enumerate(rows):
        for k in range(n):
            x, y, facing = arc_seat(r, k, n)
            seats.append(seat(f'{row}{k + 1}', f'{row}{k + 1}', x, y, facing))
    return seats


def write_names(path, names, extra=None, encoding='utf-8-sig'):
    with path.open('w', encoding=encoding, newline='') as f:
        writer = csv.DictWriter(f, ['class_id', 'count', 'name', 'suggested', 'agent_guess_unverified'])
        writer.writeheader()
        for cid, name in names.items():
            writer.writerow({'class_id': cid, 'count': 1, 'name': name or '', **(extra or {})})


class ComposeTests(unittest.TestCase):
    def test_named_sequence_composes_row_and_number(self):
        c = ag.compose(seat('s1', 'B12'), NAMES, {}, 'plan')
        self.assertEqual((c['status'], c['label'], c['zone'], c['row'], c['number']), ('composed', 'B12', 'main', 'B', '12'))

    def test_unnamed_class_abstains(self):
        c = ag.compose(seat('s1', 'A7'), {**NAMES, 'c7': None}, {}, 'plan')
        self.assertEqual((c['status'], c['reason'], c['detail']), ('abstain', 'unnamed_class', 'c7'))

    def test_order_issue_abstains(self):
        c = ag.compose(seat('s1', 'A1', order_issue='not_one_line'), NAMES, {}, 'plan')
        self.assertEqual(c['reason'], 'order_ambiguous')

    def test_pattern_mismatch_abstains(self):
        for labels in ('1A', 'A', 'A01', 'AB'):
            self.assertEqual(ag.compose(seat('s1', labels), NAMES, {}, 'plan')['reason'], 'label_pattern_mismatch', labels)

    def test_no_label_and_mixed_abstain(self):
        self.assertEqual(ag.compose(seat('s1', '', source='none'), NAMES, {}, 'p')['reason'], 'no_label')
        self.assertEqual(ag.compose(seat('s1', 'A1', source='mixed'), NAMES, {}, 'p')['reason'], 'mixed_label_sources')

    def test_text_seat_needs_a_named_zone(self):
        s = seat('s1', '', source='text', text='7', group='T1')
        self.assertEqual(ag.compose(s, NAMES, {}, 'plan')['reason'], 'zone_unnamed')
        c = ag.compose(s, NAMES, {('plan', 'T1'): 'BOX1'}, 'plan')
        self.assertEqual((c['label'], c['zone'], c['row'], c['number']), ('BOX1 7', 'BOX1', '', '7'))
        bad = seat('s1', '', source='text', text='7a', group='T1')
        self.assertEqual(ag.compose(bad, NAMES, {('plan', 'T1'): 'BOX1'}, 'plan')['reason'], 'label_pattern_mismatch')


class NamesFileTests(unittest.TestCase):
    def test_only_the_name_column_is_read(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'names.csv'
            write_names(path, {'cA': None, 'c1': '?'}, extra={'suggested': 'A', 'agent_guess_unverified': '1'})
            names = ag.read_glyph_names(path, ['cA', 'c1'])
            self.assertEqual(names, {'cA': None, 'c1': None})
            c = ag.compose(seat('s1', 'A1'), names, {}, 'plan')
            self.assertEqual(c['reason'], 'unnamed_class')

    def test_names_from_another_extraction_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'names.csv'
            write_names(path, {'cA': 'A', 'c9': '9'})
            with self.assertRaisesRegex(ag.NamesFileError, 'does not match'):
                ag.read_glyph_names(path, ['cA', 'c1'])

    def test_whitespace_in_name_is_rejected_and_excel_cp949_is_read(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'names.csv'
            write_names(path, {'cA': 'A B'})
            with self.assertRaisesRegex(ag.NamesFileError, 'whitespace'):
                ag.read_glyph_names(path, ['cA'])
            write_names(path, {'cA': 'A'}, extra={'agent_guess_unverified': '에이'}, encoding='cp949')
            self.assertEqual(ag.read_glyph_names(path, ['cA']), {'cA': 'A'})


class StructureTests(unittest.TestCase):
    def labels(self, seats, names=NAMES):
        return [ag.compose(s, names, {}, 'plan') for s in seats]

    def test_focus_is_recovered_and_clean_arcs_raise_no_flags(self):
        seats = arc_rows()
        focus = ag.focal_point(seats)
        self.assertLess(np.hypot(*(focus - np.array([300.0, -250.0]))), 1.0)
        result = ag.structure_check(seats, self.labels(seats), {'total': 16})
        self.assertEqual(result['flags'], {})
        self.assertEqual(result['summary']['count_mismatches'], [])

    def test_wrong_number_duplicate_and_count_are_flagged(self):
        seats = arc_rows()
        seats[3]['class_sequence'] = ['cA', 'c7']  # A4 read as A7: out of order and a duplicate of A7
        result = ag.structure_check(seats, self.labels(seats), {'total': 17})
        self.assertIn('duplicate_id', result['flags']['A4'])
        self.assertTrue({'out_of_order', 'adjacent_jump'} & set(result['flags']['A4']))
        self.assertEqual(result['summary']['count_mismatches'], [{'key': 'total', 'expected': 17, 'actual': 16}])

    def test_wrong_row_letter_is_flagged(self):
        seats = arc_rows(rows=('A', 'B'))
        seats[10]['class_sequence'] = ['cA', 'c3']  # B3 read as A3
        flags = ag.structure_check(seats, self.labels(seats))['flags']
        self.assertTrue(flags.get('B3'))

    def test_abstained_seats_are_unread_not_guessed(self):
        seats = arc_rows()
        result = ag.structure_check(seats, self.labels(seats, {**NAMES, 'c5': None}))
        self.assertEqual(result['flags']['A5'], ['unread'])
        self.assertEqual(result['summary']['read_as_seat'], 14)

    def test_box_column_uses_its_own_axis(self):
        seats = arc_rows(n=4)
        seats += [seat(f'x{k}', '', 40 + 3 * k, 100 + 40 * k, 0, source='text', text=str(k + 1), group='T1')
                  for k in range(5)]
        labels = [ag.compose(s, NAMES, {('plan', 'T1'): 'BOX1'}, 'plan') for s in seats]
        result = ag.structure_check(seats, labels)
        self.assertEqual(result['flags'], {})
        box = next(r for r in result['rows'] if r['zone'] == 'BOX1')
        self.assertEqual(box['numbers'], [1, 2, 3, 4, 5])

    def test_every_single_class_misnaming_is_visible(self):
        seats = arc_rows()
        report = ag.measure_misnaming([('plan', seats)], NAMES, {}, {'plan': {'total': 16}})
        self.assertEqual(report['caught'], report['misnamed'])
        self.assertGreater(report['misnamed'], 0)


class EndToEndTests(unittest.TestCase):
    def test_synthetic_plan_through_both_steps(self):
        with tempfile.TemporaryDirectory() as temp:
            pdf, out = Path(temp) / 'plan.pdf', Path(temp) / 'out'
            make_plan(pdf)
            ev.run([pdf], out, threshold=0.10)
            empty = ag.apply(out, out / 'glyph-names.csv', out / 'zone-names.csv', {}, 'labels', overlay=False)
            self.assertEqual(empty['plans']['plan']['composed'], 0)
            self.assertEqual(empty['plans']['plan']['abstained_by_reason'],
                             {'unnamed_class': 10, 'zone_unnamed': 2, 'no_label': 1})
            # Test truth: name each class by the synthetic shape its glyphs were drawn from.
            shape_name = {v: k for k, v in {**DIGIT_SHAPES, **ROW_SHAPES}.items()}
            references = {k: ev.rasterize([[(x, y) for x, y in sub] for sub in SHAPES[k]]) for k in shape_name}
            data = json.loads((out / 'plan.vector-seats.json').read_text(encoding='utf-8'))
            with (out / 'glyph-names.csv').open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            plan = ev.extract_plan(pdf)
            ev.cluster_glyphs(plan['glyphs'], 0.10)
            names = {}
            for g in plan['glyphs']:
                nearest = min(references, key=lambda k: np.abs(references[k] - g['raster']).sum())
                names[g['class']] = shape_name[nearest]
            for r in rows:
                r['name'] = names[r['class_id']]
            with (out / 'glyph-names.csv').open('w', encoding='utf-8-sig', newline='') as f:
                writer = csv.DictWriter(f, list(rows[0]))
                writer.writeheader()
                writer.writerows(rows)
            with (out / 'zone-names.csv').open(encoding='utf-8-sig') as f:
                zones = list(csv.DictReader(f))
            zones[0]['name'] = 'BOX1'
            with (out / 'zone-names.csv').open('w', encoding='utf-8-sig', newline='') as f:
                writer = csv.DictWriter(f, list(zones[0]))
                writer.writeheader()
                writer.writerows(zones)
            report = ag.apply(out, out / 'glyph-names.csv', out / 'zone-names.csv', {'plan': {'main': 10}}, 'labels',
                              overlay=True)
            summary = report['plans']['plan']
            self.assertEqual((summary['composed'], summary['abstained_by_reason']), (12, {'no_label': 1}))
            self.assertEqual(summary['check']['severe_cells'], 0)
            result = json.loads((out / 'plan.labels.json').read_text(encoding='utf-8'))
            labels = sorted(c['label'] for c in result['labels'] if c['label'])
            self.assertEqual(labels, sorted([f'{r}{k}' for r in 'AB' for k in range(1, 6)] + ['BOX1 1', 'BOX1 2']))
            self.assertTrue((out / 'plan.labels.overlay.png').exists())
            self.assertEqual(len(data['seats']), 13)


if __name__ == '__main__':
    unittest.main()
