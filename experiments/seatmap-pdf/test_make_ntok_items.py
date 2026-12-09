import json
import math
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image

from claude_preread import image_tokens
from make_blind_review import PAGE
from make_ntok_items import (API_LONG_EDGE, API_MAX_TOKENS, CROP_MARGIN_PITCHES, N10_DIGIT_HEIGHT, ROW_HINT,
                             ZONE_HINT, context_scale, draw_quotas, draw_sample, enlarged_items, enlargement,
                             haeorum_stratum, haneul_stratum, write_crop, write_sheet)


def cell(cid, floor=1, **extra):
    return {'cell_id': cid, 'floor': floor, **extra}


class GeometryTest(unittest.TestCase):
    def test_first_venue_pages_are_not_rescaled(self):
        self.assertEqual(context_scale(1754, 2550), 1.0)
        self.assertEqual(context_scale(2000, 2074), 1.0)

    def test_long_page_is_fitted_to_api_limits(self):
        scale = context_scale(5689, 22707)
        width, height = round(5689*scale), round(22707*scale)
        self.assertLessEqual(max(width, height), API_LONG_EDGE)
        self.assertLessEqual(image_tokens(width, height), API_MAX_TOKENS)
        self.assertGreater(height, API_LONG_EDGE - 15)

    def test_small_digits_are_enlarged_to_18_px_only(self):
        self.assertAlmostEqual(enlargement(7), 18/7)
        self.assertEqual(enlargement(18), 1.0)
        self.assertEqual(enlargement(40), 1.0)

    def test_n10_crops_use_the_larger_target_and_n4_contexts(self):
        self.assertAlmostEqual(enlargement(7, N10_DIGIT_HEIGHT), 36/7)
        image = Image.new('RGB', (300, 300), 'white')
        cells = [{'cell_id': 'b-0001', 'bbox_px': [140, 140, 160, 155]}]
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            items = enlarged_items('haneul', folder, image, cells, 23, 7, 36, {'haneul--b-0001': 'contexts/c.png'})
            self.assertEqual(items, [{'sample_id': 'haneul--b-0001', 'context': 'contexts/c.png',
                                      'crop': 'crops-x36/haneul--b-0001.png'}])
            with Image.open(folder/items[0]['crop']) as crop:
                margin = CROP_MARGIN_PITCHES*23
                expected = round((math.ceil(160 + margin) - math.floor(140 - margin))*36/7)
                self.assertEqual(crop.width, expected)

    def test_margin_keeps_first_venue_pitch_count(self):
        self.assertAlmostEqual(CROP_MARGIN_PITCHES*39, 100)

    def test_crop_is_enlarged_and_outlined(self):
        image = Image.new('RGB', (400, 400), 'white')
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'crop.png'
            write_crop(image, [190, 190, 210, 210], 50, 2.0, path)
            with Image.open(path) as crop:
                self.assertEqual(crop.size, (240, 240))
                red = np.all(np.asarray(crop.convert('RGB')) == (255, 51, 0), axis=2)
                self.assertTrue(red.any())
                ys, xs = np.nonzero(red)
                self.assertEqual((xs.min(), xs.max()), (94, 146))


class SamplingTest(unittest.TestCase):
    def setUp(self):
        self.cells = [cell(f'f{f}-{k:04d}', f) for f in (1, 2, 3) for k in range(1, 81)]

    def test_sample_is_seeded_and_balanced(self):
        first, again = draw_sample(self.cells, 10, 7), draw_sample(self.cells, 10, 7)
        self.assertEqual([c['cell_id'] for c in first], [c['cell_id'] for c in again])
        self.assertEqual([sum(c['floor'] == f for c in first) for f in (1, 2, 3)], [10, 10, 10])
        self.assertNotEqual([c['cell_id'] for c in first], [c['cell_id'] for c in draw_sample(self.cells, 10, 8)])

    def test_quotas_are_exact_and_refuse_too_many(self):
        key = lambda c: 'even' if int(c['cell_id'][-1]) % 2 == 0 else 'odd'
        chosen = draw_quotas(self.cells, key, {'even': 5, 'odd': 3}, 1)
        self.assertEqual(sorted(key(c) for c in chosen), ['even']*5 + ['odd']*3)
        with self.assertRaises(ValueError):
            draw_quotas(self.cells[:4], key, {'even': 3}, 1)

    def test_haeorum_strata_use_segment_position(self):
        self.assertEqual(haeorum_stratum(cell('a')), 'no_segment')
        self.assertEqual(haeorum_stratum(cell('a', segment=1, segment_rank=0, segment_size=5)), 'segment_end')
        self.assertEqual(haeorum_stratum(cell('a', segment=1, segment_rank=4, segment_size=5)), 'segment_end')
        self.assertEqual(haeorum_stratum(cell('a', segment=1, segment_rank=2, segment_size=5)), 'interior')

    def test_haneul_strata_use_long_side_direction(self):
        self.assertEqual(haneul_stratum({'long_side_deg': 5}), 'horizontal')
        self.assertEqual(haneul_stratum({'long_side_deg': 170}), 'horizontal')
        self.assertEqual(haneul_stratum({'long_side_deg': 90}), 'vertical')
        self.assertEqual(haneul_stratum({'long_side_deg': 45}), 'diagonal')


class SheetTest(unittest.TestCase):
    def test_sheet_keeps_blind_format_with_plan_zones(self):
        self.assertIn(ZONE_HINT, PAGE)
        self.assertIn(ROW_HINT, PAGE)
        entries = [{'sample_id': 'haneul--b-0001', 'document': 'haneul', 'source_sha256': 'x',
                    'crop': 'crops/haneul--b-0001.png', 'context': 'contexts/haneul--b-0001.png'}]
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            write_sheet(folder, 'haneul', entries, 5, 'test')
            page = (folder/'blind-review.html').read_text(encoding='utf-8')
            data = json.loads((folder/'blind-review-samples.json').read_text(encoding='utf-8'))
        self.assertNotIn(ZONE_HINT, page)
        self.assertIn('<option value="G">G</option>', page)
        self.assertIn('haneul-blind-review-result.json', page)
        self.assertNotIn('__', page.split('<script>')[0])
        self.assertEqual(data['samples'], entries)
        self.assertEqual((data['seed'], data['schema_version']), (5, 1))


if __name__ == '__main__':
    unittest.main()
