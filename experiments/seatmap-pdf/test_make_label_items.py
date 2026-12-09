"""Label items from a synthetic vector plan, never source PDFs."""

from __future__ import annotations

import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

import claude_preread
import extract_vector_seats as ev
import make_label_items as mli
from test_extract_vector_seats import make_plan


class ContextZoomTests(unittest.TestCase):
    def test_largest_zoom_within_api_limits(self):
        for page in ((2384.0, 1684.0), (700.0, 500.0), (595.0, 842.0)):
            zoom = mli.context_zoom(page)
            w, h = math.ceil(page[0] * zoom), math.ceil(page[1] * zoom)
            self.assertLessEqual(max(w, h), mli.CONTEXT_LONG_EDGE)
            self.assertLessEqual(math.ceil(w / 28) * math.ceil(h / 28), mli.CONTEXT_MAX_TOKENS)
            self.assertEqual(claude_preread.image_tokens(w, h), math.ceil(w / 28) * math.ceil(h / 28))  # not shrunk
            bigger = zoom + 0.005
            w2, h2 = math.ceil(page[0] * bigger), math.ceil(page[1] * bigger)
            self.assertTrue(max(w2, h2) > mli.CONTEXT_LONG_EDGE
                            or math.ceil(w2 / 28) * math.ceil(h2 / 28) > mli.CONTEXT_MAX_TOKENS)


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        pdf = root / 'plan.pdf'
        make_plan(pdf)
        cls.extraction = root / 'extraction'
        ev.run([pdf], cls.extraction, threshold=0.10)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_items_and_images(self):
        out = Path(self.temp.name) / 'items'
        items, summary = mli.build(self.extraction, out, crop_zoom=2.5, min_glyph_px=18)
        plan = summary['plans']['plan']
        self.assertEqual((len(items), plan['skipped_unlabeled']), (12, 1))  # 10 glyph + 2 text labels; 1 unlabeled
        self.assertEqual(sorted({it['label_source'] for it in items}), ['glyphs', 'text'])
        self.assertTrue(all(it['sample_id'] == f"plan--{it['seat_id']}" for it in items))
        self.assertTrue(all(len(it['class_sequence']) == 2 for it in items if it['label_source'] == 'glyphs'))
        self.assertEqual(sorted(it['text'] for it in items if it['label_source'] == 'text'), ['1', '2'])
        self.assertGreaterEqual(plan['glyph_height_px']['glyphs']['min'], 18)
        self.assertGreaterEqual(plan['glyph_height_px']['text']['min'], 18)
        self.assertEqual(plan['rectangles_touching_another_label'], [])

        path = mli.write_items(out, items, summary)
        loaded = claude_preread.cell_items(out, path)  # the format claude_preread.py --cells accepts
        self.assertEqual([it['sample_id'] for it in loaded], [it['sample_id'] for it in items])

        crop = np.asarray(Image.open(out / items[0]['crop']).convert('RGB')).astype(int)
        red = (np.abs(crop - [255, 51, 0]).sum(axis=2) < 30)
        self.assertGreater(red.sum(), 50)  # highlight rectangle
        self.assertTrue((crop.sum(axis=2) < 200).any())  # label ink
        context = Image.open(out / items[0]['context'])
        self.assertEqual(list(context.size), plan['context_px'])
        ctx = np.asarray(context.convert('RGB')).astype(int)
        self.assertTrue((np.abs(ctx - [255, 51, 0]).sum(axis=2) < 30).any())  # corner brackets

    def test_refuses_glyphs_below_minimum(self):
        out = Path(self.temp.name) / 'small'
        with self.assertRaises(SystemExit) as raised:
            mli.build(self.extraction, out, crop_zoom=1.0, min_glyph_px=18)
        self.assertIn('below 18 px', str(raised.exception))


if __name__ == '__main__':
    unittest.main()
