from pathlib import Path
import tempfile
import unittest

from PIL import Image

from check_seatmap import norm
from resolution_sweep import resized_plan, score


def cell(cid, x, y, row, number):
    return {'candidate_id': cid, 'center_px': [x, y], 'reading': norm({'zone': 'main', 'row': row, 'number': number})}


def seat(x, y, row, number, identified=True):
    return {'center_px': [x, y], 'number': number, 'block': 'main' if identified else None,
            'row': row if identified else None, 'seat_id': f'main:{row}-{number}' if identified else None}


class ScoreTests(unittest.TestCase):
    reference = [cell('a', 100, 100, 'A', '6'), cell('b', 140, 100, 'A', '7'), cell('c', 180, 100, 'A', '8'),
                 cell('d', 220, 100, 'A', '9')]

    def test_outcomes_are_matched_by_position_on_a_resized_plan(self):
        seats = [seat(200, 200, 'A', 6), seat(280, 200, 'B', 7), seat(360, 200, 'A', 3),
                 seat(440, 200, None, None, identified=False)]
        result = score(seats, self.reference, 2, 9)
        self.assertEqual(result['numbers'], {'right': 2, 'wrong': 1, 'abstain': 1})
        self.assertEqual(result['identities'], {'right': 1, 'wrong': 2, 'abstain': 1})
        self.assertEqual(result['undetected'], 0)

    def test_number_without_identity_abstains_on_identity_only(self):
        result = score([seat(100, 100, None, 6, identified=False)], self.reference[:1], 1, 9)
        self.assertEqual(result['numbers']['right'], 1)
        self.assertEqual(result['identities']['abstain'], 1)

    def test_cell_without_a_nearby_shape_abstains(self):
        result = score([seat(100, 100, 'A', 6)], self.reference[:2], 1, 9)
        self.assertEqual(result['undetected'], 1)
        self.assertEqual(result['numbers'], {'right': 1, 'wrong': 0, 'abstain': 1})
        self.assertEqual(score([], self.reference, 1, 9)['undetected'], 4)


class ResizeTests(unittest.TestCase):
    def test_factor_one_keeps_the_source_and_others_write_a_resized_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder)/'plan.jpg'
            Image.new('RGB', (40, 20), 'white').save(source)
            self.assertEqual(resized_plan(source, 1, Path(folder)/'x1'/'plan.png'), source)
            copy = resized_plan(source, 1.5, Path(folder)/'x1.5'/'plan.png')
            with Image.open(copy) as image:
                self.assertEqual(image.size, (60, 30))


if __name__ == '__main__':
    unittest.main()
