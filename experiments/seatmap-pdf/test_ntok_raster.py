import math
import unittest

import numpy as np
from PIL import Image, ImageDraw

from ntok_raster import (HAEORUM, HANEUL, accepted_number, detect_haeorum, detect_haneul, haeorum_digits,
                         merge_boxes, row_segments, split_floors, surround_median, to_height, white_regions)


def outlined_square(draw, cx, cy, size, angle=0.0, digit=True):
    """A white cell with a gray outline and, optionally, a dark bar standing in for a digit."""
    h, t = size/2, math.radians(angle)
    corners = [(cx + x*math.cos(t) - y*math.sin(t), cy + x*math.sin(t) + y*math.cos(t))
               for x, y in ((-h, -h), (h, -h), (h, h), (-h, h))]
    draw.polygon(corners, fill='white', outline=(120, 120, 120), width=4)
    if digit:
        draw.rectangle([cx - 6, cy - 18, cx + 6, cy + 18], fill='black')


def synthetic_haeorum():
    """Three floors: two rows of six cells, a lone cell, and per floor one wheelchair icon in two blue pieces."""
    im = Image.new('RGB', (2000, 3000), 'white')
    draw = ImageDraw.Draw(im)
    for floor, top in enumerate((200, 1200, 2200)):
        for row in range(2):
            for k in range(6):
                outlined_square(draw, 150 + k*94, top + row*180, 80, angle=5)
        outlined_square(draw, 1000, top + 90, 80)
        draw.rectangle([150, top + 400, 190, top + 440], fill=(20, 40, 220))
        draw.rectangle([200, top + 400, 240, top + 440], fill=(20, 40, 220))
    outlined_square(draw, 900, 600, 80, digit=False)  # empty cell: no number, not counted
    return im


class WhiteCellTest(unittest.TestCase):
    def test_regions_report_size_and_fill(self):
        im = Image.new('L', (2000, 2000), 255)
        draw = ImageDraw.Draw(im)
        draw.rectangle([100, 100, 180, 180], outline=100, width=4)
        cell = [r for r in white_regions(np.asarray(im), 160) if 70 <= r['short'] <= 80]
        self.assertEqual(len(cell), 1)
        self.assertGreater(cell[0]['fill'], .95)
        self.assertAlmostEqual(cell[0]['center_px'][0], 140, delta=1.5)

    def test_haeorum_counts_cells_icons_floors_and_segments(self):
        result = detect_haeorum(synthetic_haeorum())
        counts = result['counts']
        self.assertEqual(counts['number_cells'], 3*13)
        self.assertEqual(counts['size_matched_without_ink'], 1)
        self.assertEqual((counts['wheelchair_icons'], counts['blue_pieces']), (3, 6))
        self.assertEqual(counts['per_floor'], {1: 13, 2: 13, 3: 13})
        self.assertEqual(counts['segments'], 6)
        self.assertEqual(counts['cells_in_segments'], 36)
        self.assertEqual(sorted({c['cell_id'][:2] for c in result['cells']}), ['f1', 'f2', 'f3'])
        self.assertTrue(all(i['floor'] in (1, 2, 3) for i in result['icons']))

    def test_haneul_abstains_on_boxes_in_gray_drawings(self):
        im = Image.new('L', (600, 600), 255)
        draw = ImageDraw.Draw(im)
        draw.rectangle([250, 40, 350, 160], fill=200)  # gray wheelchair drawing
        for x in (60, 120, 290):
            draw.rectangle([x, 90, x + 18, 108], fill=255, outline=80, width=2)
            draw.rectangle([x + 7, 95, x + 11, 103], fill=0)
        result = detect_haneul(im.convert('RGB'))
        self.assertEqual(result['counts']['number_boxes'], 2)
        self.assertEqual(result['counts']['doubtful_gray_surroundings'], 1)
        self.assertEqual([d['reason'] for d in result['doubtful']], ['gray_surroundings'])

    def test_surround_median_reads_the_ring_outside_the_box(self):
        gray = np.full((50, 50), 250, np.uint8)
        gray[10:40, 10:40] = 0
        self.assertEqual(surround_median(gray, [20, 20, 30, 30]), 0)
        self.assertEqual(surround_median(gray, [0, 0, 5, 5]), 250)


class GeometryTest(unittest.TestCase):
    def test_merge_boxes_joins_touching_pieces_only(self):
        merged = merge_boxes([[0, 0, 10, 10], [25, 0, 35, 10], [200, 0, 210, 10]], 20)
        self.assertEqual(merged, [[0, 0, 35, 10], [200, 0, 210, 10]])

    def test_split_floors_cuts_at_widest_gaps(self):
        floors, cuts = split_floors([10, 20, 30, 500, 510, 900], 3)
        self.assertEqual(floors, [1, 1, 1, 2, 2, 3])
        self.assertEqual(cuts, [265, 705])

    def test_row_segments_follow_tilted_rows_and_skip_lone_cells(self):
        t = math.radians(10)
        cells = [{'center_px': [100 + k*94*math.cos(t), 100 + k*94*math.sin(t)], 'angle_deg': 10} for k in range(5)]
        cells += [{'center_px': [100 + k*94, 300], 'angle_deg': 0} for k in range(3)]
        cells += [{'center_px': [900, 900], 'angle_deg': 45}]
        order = [4, 0, 2, 1, 3, 7, 6, 5, 8]
        shuffled = [cells[i] for i in order]
        segments = row_segments(shuffled, 94)
        self.assertEqual(len(segments), 2)
        self.assertEqual([[order[i] for i in s] for s in segments], [[0, 1, 2, 3, 4], [5, 6, 7]])

    def test_rows_one_cell_apart_vertically_stay_separate(self):
        cells = [{'center_px': [100 + k*94, y], 'angle_deg': 0} for y in (100, 220) for k in range(3)]
        self.assertEqual(sorted(len(s) for s in row_segments(cells, 94)), [3, 3])


class OcrInputTest(unittest.TestCase):
    def test_haeorum_digits_keep_inner_ink_and_drop_outline(self):
        im = Image.new('L', (120, 120), 255)
        draw = ImageDraw.Draw(im)
        draw.rectangle([10, 10, 109, 109], outline=120, width=4)
        draw.rectangle([55, 40, 62, 80], fill=0)
        digits = haeorum_digits(np.asarray(im), {'bbox_px': [0, 0, 120, 120]}, HAEORUM['ink_threshold'])
        ys, xs = np.nonzero(digits < 128)
        self.assertEqual((ys.min(), ys.max(), xs.min(), xs.max()), (40, 80, 55, 62))

    def test_to_height_resizes_ink_to_target(self):
        glyph = np.full((100, 60), 255, np.uint8)
        glyph[20:60, 10:30] = 0
        tile, height = to_height(glyph, 18)
        self.assertEqual((tile.shape[0], height), (18, 40))
        self.assertEqual(to_height(np.full((10, 10), 255, np.uint8), 18), (None, 0))

    def test_accepted_number_needs_one_confident_short_number(self):
        self.assertEqual(accepted_number({'text': '12', 'confidence': 91, 'word_count': 1}), '12')
        self.assertIsNone(accepted_number({'text': '12', 'confidence': 59, 'word_count': 1}))
        self.assertIsNone(accepted_number({'text': '1 2', 'confidence': 90, 'word_count': 2}))
        self.assertIsNone(accepted_number({'text': '1234', 'confidence': 90, 'word_count': 1}))
        self.assertIsNone(accepted_number(None))

    def test_haneul_thresholds_are_fixed(self):
        self.assertEqual(HANEUL['surround_min'], 235)


if __name__ == '__main__':
    unittest.main()
