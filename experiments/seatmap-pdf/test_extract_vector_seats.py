"""Self-contained tests from synthetic vector plans and glyph outlines, never source PDFs."""

from __future__ import annotations

import csv
import json
import math
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import fitz
import numpy as np

import extract_vector_seats as ev

BASE = Path(__file__).resolve().parent

# Made-up glyph outlines in a 6 x 10 box (y down); "d" is "P" turned 180 degrees, like 6 and 9.
SHAPES = {
    'L': [[(0, 0), (2, 0), (2, 8), (6, 8), (6, 10), (0, 10)]],
    'H': [[(0, 0), (2, 0), (2, 4), (4, 4), (4, 0), (6, 0), (6, 10), (4, 10), (4, 6), (2, 6), (2, 10), (0, 10)]],
    'P': [[(0, 0), (6, 0), (6, 5), (2, 5), (2, 10), (0, 10)]],
    'd': [[(6, 10), (0, 10), (0, 5), (4, 5), (4, 0), (6, 0)]],
    'O': [[(0, 0), (6, 0), (6, 10), (0, 10)], [(2, 2), (4, 2), (4, 8), (2, 8)]],
    'T': [[(0, 0), (6, 0), (6, 2), (4, 2), (4, 10), (2, 10), (2, 2), (0, 2)]],
    'E': [[(0, 0), (6, 0), (6, 2), (2, 2), (2, 4), (5, 4), (5, 6), (2, 6), (2, 8), (6, 8), (6, 10), (0, 10)]],
}
DIGIT_SHAPES = {'1': 'P', '2': 'd', '3': 'O', '4': 'T', '5': 'E'}
ROW_SHAPES = {'A': 'L', 'B': 'H'}
FOCUS = (300.0, -250.0)


def glyph_outline(shape, x, y, height, rng, noise):
    """Subpaths of one glyph with its top-left at (x, y), scaled to height, vertices jittered by +-noise."""
    s = height / 10
    return [[(x + px * s + rng.uniform(-noise, noise), y + py * s + rng.uniform(-noise, noise)) for px, py in sub]
            for sub in SHAPES[shape]]


def draw_glyph(page, subpaths):
    shape = page.new_shape()
    for sub in subpaths:
        shape.draw_polyline([fitz.Point(p) for p in sub + [sub[0]]])
    shape.finish(color=None, fill=(0, 0, 0), even_odd=True, closePath=True)
    shape.commit()


def draw_cushion(page, cx, cy, facing_deg, size=30):
    """A seat as separate CAD-style strokes: front and side lines and a curved rear edge."""
    t = math.radians(facing_deg)
    fwd = (math.cos(t), -math.sin(t))
    side = (-fwd[1], fwd[0])
    h = size / 2

    def p(a, b):
        return fitz.Point(cx + fwd[0] * a + side[0] * b, cy + fwd[1] * a + side[1] * b)

    shape = page.new_shape()
    for a, b in [(p(h, -h), p(h, h)), (p(h, h), p(-h, h)), (p(-h, -h), p(h, -h))]:
        shape.draw_line(a, b)
        shape.finish(color=(0, 0, 0), width=0.7, closePath=False)
    shape.draw_bezier(p(-h, h), p(-h - 3, h / 3), p(-h - 3, -h / 3), p(-h, -h))
    shape.finish(color=(0, 0, 0), width=0.7, closePath=False)
    shape.draw_line(p(-h - 6, h), p(-h - 6, -h))  # backrest: separate, open
    shape.finish(color=(0, 0, 0), width=0.7, closePath=False)
    shape.commit()


def draw_label(page, text, cx, cy, rng, noise=0.06, height=None):
    height = height or rng.uniform(9, 11)
    shapes = [ROW_SHAPES.get(ch) or DIGIT_SHAPES[ch] for ch in text]
    width = len(shapes) * 0.6 * height + (len(shapes) - 1) * 1.0
    x = cx - width / 2
    for shape in shapes:
        draw_glyph(page, glyph_outline(shape, x, cy - height / 2, height, rng, noise))
        x += 0.6 * height + 1.0


def arc_seat(row_index, k, n):
    radius = 420 + 45 * row_index
    angle = (k - (n - 1) / 2) * 38 / radius
    cx, cy = FOCUS[0] + radius * math.sin(angle), FOCUS[1] + radius * math.cos(angle)
    facing = math.degrees(math.atan2(-(FOCUS[1] - cy), FOCUS[0] - cx))
    return cx, cy, facing


def make_plan(path: Path, seed=7, with_seats=True, unlabeled=True, text_seats=True, free_label=True):
    """Two arc rows (A1-A5, B1-B5) of glyph-labeled seats facing FOCUS, plus distractors."""
    rng = random.Random(seed)
    document = fitz.open()
    page = document.new_page(width=700, height=500)
    page.draw_rect(fitz.Rect(10, 10, 690, 490), color=(0, 0, 0), width=0.7)  # unique closed border
    for i in range(6):  # repeated closed shapes that enclose nothing
        page.draw_rect(fitz.Rect(30 + 20 * i, 450, 42 + 20 * i, 462), color=(0, 0, 0), width=0.7)
    page.draw_line((20, 30), (200, 60), color=(0, 0, 0), width=0.7)
    if with_seats:
        for row_index, row in enumerate('AB'):
            for k in range(5):
                cx, cy, facing = arc_seat(row_index, k, 5)
                draw_cushion(page, cx, cy, facing)
                draw_label(page, f'{row}{k + 1}', cx, cy, rng)
        if unlabeled:
            draw_cushion(page, 640, 300, 90)
        if text_seats:
            for k, number in enumerate('12'):
                draw_cushion(page, 60, 200 + 40 * k, 0)
                page.insert_text((55, 204 + 40 * k), number, fontsize=10)
    if free_label:
        draw_label(page, 'AB', 600, 60, rng)
    document.save(path)
    document.close()


class GlyphClusteringTests(unittest.TestCase):
    def test_noise_and_scale_do_not_split_shapes(self):
        rng = random.Random(1)
        glyphs, truth = [], []
        for shape in SHAPES:
            for _ in range(12):
                sub = glyph_outline(shape, rng.uniform(0, 500), rng.uniform(0, 500), rng.uniform(8, 20), rng, 0.08)
                glyphs.append({'subpaths': sub, 'bbox': ev.bbox([p for s in sub for p in s])})
                truth.append(shape)
        classes = ev.cluster_glyphs(glyphs, threshold=0.10)
        self.assertEqual(len(classes), len(SHAPES))
        for shape in SHAPES:
            self.assertEqual(len({g['class'] for g, t in zip(glyphs, truth) if t == shape}), 1, shape)
        self.assertEqual(sum(c['count'] for c in classes), len(glyphs))

    def test_rotated_twin_and_hole_stay_apart(self):
        rng = random.Random(2)
        raster = {k: ev.rasterize(glyph_outline(k, 0, 0, 10, rng, 0)) for k in ('P', 'd', 'O')}
        dist = ev.shape_distance_matrix(list(raster.values()), [0.6, 0.6, 0.6])
        self.assertGreater(dist[0, 1], 0.3)  # P vs P turned 180 degrees
        filled = ev.rasterize([SHAPES['O'][0]])
        self.assertGreater(1 - np.minimum(filled, raster['O']).sum() / np.maximum(filled, raster['O']).sum(), 0.15)

    def test_complete_linkage_does_not_chain(self):
        dist = np.array([[0, .08, .16], [.08, 0, .08], [.16, .08, 0]])
        clusters = sorted(sorted(c) for c in ev.complete_linkage(dist, 0.10))
        self.assertEqual(len(clusters), 2)
        self.assertNotIn([0, 1, 2], clusters)


class GlyphOrderTests(unittest.TestCase):
    @staticmethod
    def glyph(x0, y0, x1, y1):
        return {'bbox': [x0, y0, x1, y1]}

    def test_left_to_right(self):
        a, b, c = self.glyph(0, 0, 5, 10), self.glyph(6, 2, 10, 10), self.glyph(11, 2, 15, 10)
        ordered, issue = ev.order_glyphs([c, a, b])
        self.assertEqual(ordered, [a, b, c])
        self.assertIsNone(issue)

    def test_stacked_glyphs_are_ambiguous(self):
        _, issue = ev.order_glyphs([self.glyph(0, 0, 5, 10), self.glyph(1, 12, 6, 22)])
        self.assertEqual(issue, 'not_one_line')

    def test_overlapping_glyphs_are_ambiguous(self):
        _, issue = ev.order_glyphs([self.glyph(0, 0, 6, 10), self.glyph(2, 1, 8, 10)])
        self.assertEqual(issue, 'horizontal_overlap')


class PlanExtractionTests(unittest.TestCase):
    def test_seats_found_among_distractors(self):
        with tempfile.TemporaryDirectory() as temp:
            pdf = Path(temp) / 'plan.pdf'
            make_plan(pdf)
            plan = ev.extract_plan(pdf)
            seats = plan['seats']
            self.assertEqual(len(seats), 13)
            sources = [s['label_source'] for s in seats]
            self.assertEqual((sources.count('glyphs'), sources.count('text'), sources.count('none')), (10, 2, 1))
            self.assertTrue(all(len(s['glyphs']) == 2 and s['order_issue'] is None
                                for s in seats if s['label_source'] == 'glyphs'))
            self.assertEqual(sorted(s['text'] for s in seats if s['text']), ['1', '2'])
            self.assertEqual([g['group_id'] for g in plan['text_groups']], ['T1'])
            self.assertEqual(len(plan['free_groups']), 1)
            self.assertEqual(len(plan['free_groups'][0]['glyphs']), 2)
            for s in seats:
                if s['label_source'] == 'glyphs':
                    expected = math.degrees(math.atan2(-(FOCUS[1] - s['center_pt'][1]), FOCUS[0] - s['center_pt'][0]))
                    self.assertLess(abs((s['facing_deg'] - expected + 180) % 360 - 180), 3)

    def test_plan_without_seat_shapes_fails_loudly(self):
        with tempfile.TemporaryDirectory() as temp:
            pdf = Path(temp) / 'plan.pdf'
            make_plan(pdf, with_seats=False)
            with self.assertRaises(ev.NoSeatShapeError):
                ev.extract_plan(pdf)
            out = Path(temp) / 'out'
            run = subprocess.run([sys.executable, str(BASE / 'extract_vector_seats.py'), str(pdf),
                                  '--output-dir', str(out)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 2)
            self.assertIn('no_seat_shape', run.stdout)
            self.assertFalse(out.exists())

    def test_run_writes_outputs_and_empty_template(self):
        with tempfile.TemporaryDirectory() as temp:
            pdf = Path(temp) / 'plan.pdf'
            make_plan(pdf)
            out = Path(temp) / 'out'
            summary = ev.run([pdf], out, threshold=0.10)
            self.assertEqual(summary['glyph_classes'], 7)
            for name in ('plan.vector-seats.json', 'plan.vector-seats.csv', 'plan.overlay.png', 'glyph-sheet.png',
                         'glyph-members.png', 'glyph-classes.json', 'glyph-names.csv', 'zone-names.csv'):
                self.assertTrue((out / name).exists(), name)
            with (out / 'glyph-names.csv').open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(len(rows), 7)
            self.assertTrue(all(r['name'] == '' and r['suggested'] == '' and r['agent_guess_unverified'] == ''
                                for r in rows))
            data = json.loads((out / 'plan.vector-seats.json').read_text(encoding='utf-8'))
            self.assertEqual(data['summary']['seats'], 13)
            # A filled-in names file is never overwritten by a re-run.
            (out / 'glyph-names.csv').write_text('kept', encoding='utf-8')
            ev.run([pdf], out, threshold=0.10)
            self.assertEqual((out / 'glyph-names.csv').read_text(encoding='utf-8'), 'kept')


if __name__ == '__main__':
    unittest.main()
