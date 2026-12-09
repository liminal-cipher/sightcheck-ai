import json
from pathlib import Path
import tempfile
import unittest

from score_ntok_readings import (agreement, bases_of, disagreement_flags, flagged_cells, number_of, read_share,
                                 score_human, score_plan, segment_check)


def reading(number, is_seat='yes', confidence='high'):
    return {'is_seat': is_seat, 'zone': 'unknown', 'row': '', 'number': number, 'confidence': confidence}


class NumberTest(unittest.TestCase):
    def test_only_one_short_number_on_a_seat_counts_as_read(self):
        self.assertEqual(number_of(reading('12')), '12')
        self.assertEqual(number_of(reading(' 7 ')), '7')
        self.assertIsNone(number_of(reading('12', is_seat='unsure')))
        self.assertIsNone(number_of(reading('')))
        self.assertIsNone(number_of(reading('1-2')))
        self.assertIsNone(number_of(reading('1234')))
        self.assertIsNone(number_of(None))

    def test_read_share_counts_missing_and_confidence(self):
        share = read_share(['a', 'b', 'c'], {'a': reading('1'), 'b': reading('', is_seat='no')})
        self.assertEqual((share['read'], share['abstained'], share['missing_response']), (1, 2, 1))
        self.assertEqual(share['confidence_of_read'], {'high': 1})
        self.assertEqual(share['is_seat'], {'yes': 1, 'no': 1, 'missing': 1})

    def test_agreement_separates_outcomes(self):
        a = {'1': '5', '2': '6', '3': None, '4': '8', '5': None}
        b = {'1': '5', '2': '9', '3': None, '4': None, '5': '7'}
        out = agreement(['1', '2', '3', '4', '5'], a, b)
        self.assertEqual((out['same'], out['differ'], out['both_abstained'], out['only_a'], out['only_b']),
                         (1, 1, 1, 1, 1))
        self.assertEqual(out['same_outcome'], 2)
        self.assertEqual(out['same_share_where_both_read'], .5)


class SegmentTest(unittest.TestCase):
    def setUp(self):
        self.cells = [{'cell_id': f'c{k}', 'segment': 0, 'segment_rank': k, 'segment_size': 5} for k in range(5)]
        self.cells.append({'cell_id': 'lone'})

    def test_clean_segment_raises_no_flag(self):
        out = segment_check(self.cells, {f'c{k}': str(k + 1) for k in range(5)}, 94)
        self.assertEqual((out['checked_cells'], out['flagged_cells']), (5, 0))

    def test_repeated_number_is_a_duplicate(self):
        numbers = {'c0': '9', 'c1': '10', 'c2': '10', 'c3': '12', 'c4': '13'}
        out = segment_check(self.cells, numbers, 94)
        self.assertEqual(out['segments_with_duplicate_numbers'], 1)
        self.assertIn('duplicate_id', out['by_reason'])

    def test_unread_cells_are_not_flags(self):
        out = segment_check(self.cells, {'c0': '1', 'c1': '2', 'c2': None, 'c3': '4', 'c4': '5'}, 94)
        self.assertEqual((out['read_in_segments'], out['flagged_cells']), (4, 0))

    def test_disagreement_flags_show_which_reader_the_structure_points_at(self):
        good = {f'c{k}': str(k + 1) for k in range(5)}
        bad = {**good, 'c2': '2'}  # duplicate of c1
        flags_good, flags_bad = flagged_cells(self.cells, good, 94), flagged_cells(self.cells, bad, 94)
        self.assertEqual(flags_good, set())
        self.assertIn('c2', flags_bad)
        out = disagreement_flags(list(good), bad, good, flags_bad, flags_good)
        self.assertEqual((out['differ'], out['only_a_flagged'], out['only_b_flagged']), (1, 1, 0))
        self.assertEqual(disagreement_flags(list(good), good, good, set(), set())['differ'], 0)

    def test_bases_accept_none_one_or_several_runs(self):
        self.assertEqual(bases_of(None), ())
        self.assertEqual(bases_of('n1'), ('n1',))
        self.assertEqual(bases_of(('n1', 'n8')), ('n1', 'n8'))


class RunFolderTest(unittest.TestCase):
    def make_plan(self, root):
        folder = root/'haneul'
        folder.mkdir()
        cells = [{'cell_id': f'b-000{k}'} for k in (1, 2, 3)]
        (folder/'cells.json').write_text(json.dumps({'cells': cells, 'counts': {'number_boxes': 3},
                                                     'pitch_px': 23}), encoding='utf-8')
        (folder/'ocr-readings.json').write_text(json.dumps({'readings': [
            {'cell_id': 'b-0001', 'number': '1'}, {'cell_id': 'b-0002', 'number': None},
            {'cell_id': 'b-0003', 'number': '8'}]}), encoding='utf-8')
        items = {'samples': [{'sample_id': f'haneul--b-000{k}', 'context': 'x', 'crop': 'y'} for k in (1, 2, 3)]}
        (folder/'items-n4.json').write_text(json.dumps(items), encoding='utf-8')
        for name, answers in (('n4-sonnet-high', ['1', '2', '3']), ('n4-opus-high', ['1', '', '9'])):
            run = folder/name
            run.mkdir()
            (run/'run.json').write_text(json.dumps({'ids': 'items-n4.json'}), encoding='utf-8')
            (run/'result-01.json').write_text(json.dumps(
                [{'sample_id': f'haneul--b-000{k}', **reading(a)} for k, a in zip((1, 2, 3), answers)]),
                encoding='utf-8')
        return folder

    def test_score_plan_compares_runs_and_ocr(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_plan(Path(tmp))
            report = score_plan('haneul', Path(tmp))
        runs = report['runs']
        self.assertEqual(runs['n4-sonnet-high']['answers']['read'], 3)
        self.assertEqual(runs['n4-opus-high']['answers']['read'], 2)
        vs = runs['n4-opus-high']['vs_n4-sonnet-high']
        self.assertEqual((vs['same'], vs['differ'], vs['only_b']), (1, 1, 1))
        ocr = runs['n4-sonnet-high']['vs_local_ocr_where_accepted']
        self.assertEqual((ocr['cells'], ocr['same'], ocr['differ']), (2, 1, 1))
        self.assertEqual(report['local_ocr'], {'accepted': 2, 'cells': 3})

    def test_addendum_run_is_compared_with_several_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = self.make_plan(Path(tmp))
            run = folder/'n9-haiku-high'
            run.mkdir()
            (run/'run.json').write_text(json.dumps({'ids': 'items-n4.json'}), encoding='utf-8')
            (run/'result-01.json').write_text(json.dumps(
                [{'sample_id': f'haneul--b-000{k}', **reading(a)} for k, a in zip((1, 2, 3), ['1', '2', '9'])]),
                encoding='utf-8')
            entry = score_plan('haneul', Path(tmp))['runs']['n9-haiku-high']
        self.assertEqual(entry['vs_n4-sonnet-high']['same'], 2)
        self.assertEqual(entry['vs_n4-opus-high']['same'], 2)
        self.assertEqual(entry['vs_n4-opus-high']['only_a'], 1)

    def test_haeorum_reports_repeat_baseline_on_the_sample(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)/'haeorum'
            folder.mkdir()
            cells = [{'cell_id': f'f1-000{k}'} for k in (1, 2, 3)]
            (folder/'cells.json').write_text(json.dumps({'cells': cells, 'counts': {}, 'pitch_px': 94}),
                                             encoding='utf-8')
            items = {'samples': [{'sample_id': f'haeorum--f1-000{k}'} for k in (1, 2, 3)]}
            (folder/'items-n1.json').write_text(json.dumps(items), encoding='utf-8')
            (folder/'sample-150.json').write_text(json.dumps({'samples': items['samples'][:2]}), encoding='utf-8')
            for name, answers in (('n1-sonnet-high', ['1', '2', '3']), ('n2-sonnet-high-r2', ['1', '5', '3'])):
                (folder/name).mkdir()
                (folder/name/'run.json').write_text(json.dumps({'ids': 'items-n1.json'}), encoding='utf-8')
                (folder/name/'result-01.json').write_text(json.dumps(
                    [{'sample_id': f'haeorum--f1-000{k}', **reading(a)} for k, a in zip((1, 2, 3), answers)]),
                    encoding='utf-8')
            report = score_plan('haeorum', Path(tmp))
        baseline = report['n2_vs_n1_on_sample150']
        self.assertEqual((baseline['cells'], baseline['same'], baseline['differ']), (2, 1, 1))
        self.assertEqual(report['runs']['n2-sonnet-high-r2']['vs_n1-sonnet-high']['differ'], 1)

    def test_human_scores_number_and_seat_call(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_plan(Path(tmp))
            labels = Path(tmp)/'labels.json'
            labels.write_text(json.dumps({'samples': [
                {'sample_id': 'haneul--b-0001', 'label': {'status': 'reviewed', 'is_seat': 'yes', 'number': '1'}},
                {'sample_id': 'haneul--b-0002', 'label': {'status': 'reviewed', 'is_seat': 'yes', 'number': '2'}},
                {'sample_id': 'haneul--b-0003', 'label': {'status': 'reviewed', 'is_seat': 'no'}},
                {'sample_id': 'haneul--b-0004', 'label': {'status': 'pending'}}]}), encoding='utf-8')
            report = score_human('haneul', labels, Path(tmp))
        self.assertEqual(report['labeled'], 3)
        sonnet, opus, ocr = (report['readers'][k] for k in ('n4-sonnet-high', 'n4-opus-high', 'local_ocr'))
        self.assertEqual((sonnet['right'], sonnet['wrong'], sonnet['abstained']), (2, 1, 0))
        self.assertEqual((opus['right'], opus['wrong'], opus['abstained']), (1, 1, 1))
        self.assertEqual((ocr['right'], ocr['wrong'], ocr['abstained']), (1, 1, 1))


if __name__ == '__main__':
    unittest.main()
