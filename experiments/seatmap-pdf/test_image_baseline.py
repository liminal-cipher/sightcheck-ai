from pathlib import Path
import tempfile
import unittest
from PIL import Image, ImageDraw
from image_baseline import (MIN_NUMBER_GLYPH_HEIGHT, assign_identity, bound_box_zones, detect_shapes,
                            gap_candidates, glyph_warnings, make_mosaics)


def ink_size(image, tile):
    """Width and height of the dark glyph inside one mosaic tile."""
    x0,y0,x1,y1 = image.crop(tile).point(lambda v: 255 if v<128 else 0).getbbox()
    return x1-x0, y1-y0


def plan(factor):
    """Two gray cells with a white bar 20*factor px tall, as a plan scanned at another resolution."""
    image = Image.new('RGB',(120*factor,60*factor),(130,130,130)); draw = ImageDraw.Draw(image)
    boxes = [(10*factor,10*factor,36*factor,36*factor),(60*factor,10*factor,36*factor,36*factor)]
    for x,y,w,h in boxes:
        draw.rectangle((x+12*factor,y+8*factor,x+22*factor-1,y+28*factor-1),fill='white')
    return image,boxes


class MosaicTests(unittest.TestCase):
    def setUp(self):
        self.image,self.boxes = plan(1)

    def test_number_retry_glyph_has_target_height_at_any_plan_resolution(self):
        for factor in (1,2,3):
            image,boxes = plan(factor)
            with tempfile.TemporaryDirectory() as folder:
                job = make_mosaics(image,boxes,'numbers',Path(folder),20)[0][0]
                self.assertAlmostEqual(job['retry_scale'],1/factor,places=3)
                with Image.open(job['retry_image']) as retry:
                    side = job['tiles'][0]['retry_tile'][2]
                    self.assertEqual(retry.size,(10*side,side))
                    for entry in job['tiles']:
                        width,height = ink_size(retry,entry['retry_tile'])
                        self.assertAlmostEqual(height,20,delta=1)
                        self.assertAlmostEqual(width,10,delta=1)

    def test_first_mosaic_still_enlarges_three_times(self):
        with tempfile.TemporaryDirectory() as folder:
            job = make_mosaics(self.image,self.boxes,'numbers',Path(folder),20)[0][0]
            with Image.open(job['image']) as main:
                self.assertEqual(main.size,(1600,160))
                width,height = ink_size(main,job['tiles'][1]['tile'])
                self.assertAlmostEqual(width,30,delta=2)
                self.assertAlmostEqual(height,60,delta=2)

    def test_without_retry_height_only_the_first_mosaic_is_written(self):
        with tempfile.TemporaryDirectory() as plain, tempfile.TemporaryDirectory() as retried:
            first,_ = make_mosaics(self.image,self.boxes,'numbers',Path(plain),0)
            second,_ = make_mosaics(self.image,self.boxes,'numbers',Path(retried),20)
            self.assertNotIn('retry_image',first[0])
            self.assertNotIn('retry_tile',first[0]['tiles'][0])
            self.assertEqual(Path(first[0]['image']).read_bytes(),Path(second[0]['image']).read_bytes())

    def test_job_records_the_plan_glyph_height_with_or_without_a_retry(self):
        for factor in (1,2):
            image,boxes = plan(factor)
            for retry_height in (0,20):
                with tempfile.TemporaryDirectory() as folder:
                    job = make_mosaics(image,boxes,'numbers',Path(folder),retry_height)[0][0]
                    self.assertAlmostEqual(job['glyph_height_px'],20*factor,delta=1)

    def test_small_digits_get_a_warning_and_verified_sizes_do_not(self):
        self.assertEqual(glyph_warnings(MIN_NUMBER_GLYPH_HEIGHT),[])
        self.assertEqual(glyph_warnings(57.0),[])
        self.assertEqual(glyph_warnings(None),[])
        warning, = glyph_warnings(MIN_NUMBER_GLYPH_HEIGHT-1)
        self.assertEqual(warning['code'],'number_glyphs_below_verified_height')
        self.assertEqual(warning['plan_glyph_height_px'],MIN_NUMBER_GLYPH_HEIGHT-1)

    def test_row_letter_mosaic_has_no_retry_image(self):
        with tempfile.TemporaryDirectory() as folder:
            jobs,_ = make_mosaics(self.image,self.boxes,'letters',Path(folder))
            self.assertNotIn('retry_image',jobs[0])


class ImageTests(unittest.TestCase):
    def test_gray_cells_not_blue_accessibility_or_stage(self):
        image = Image.new('RGB',(600,400),'white'); draw = ImageDraw.Draw(image)
        for x in [20,60,100,140]:
            draw.rectangle((x,100,x+29,129),fill=(130,130,130))
        draw.rectangle((200,100,259,129),fill=(70,140,235))
        draw.rectangle((20,200,550,380),outline=(70,140,235),width=5)
        seats,rows,blue,_ = detect_shapes(image)
        self.assertEqual(len(seats),4)
        self.assertEqual(len(blue),1)

    def test_conflicting_and_single_row_marker_abstain(self):
        rows = [{'text':'A','confidence':95,'center_px':[10,100]},
                {'text':'B','confidence':95,'center_px':[200,100]}]
        self.assertIsNone(assign_identity([80,85,30,30],1,rows,[],30)['seat_id'])
        self.assertIsNone(assign_identity([80,85,30,30],1,rows[:1],[],30)['seat_id'])

    def test_box_does_not_reach_next_floor(self):
        zones = [{'text':'BOX-1','bbox':{'x0':10,'x1':50,'y0':10,'y1':30}}]
        boxes = [[15,45,30,30],[15,85,30,30],[15,300,30,30]]
        bound_box_zones(zones,boxes,30)
        self.assertEqual(assign_identity(boxes[0],1,[],zones,30)['seat_id'],'BOX-1:1')
        self.assertIsNone(assign_identity(boxes[2],1,[],zones,30)['seat_id'])

    def test_gap_is_not_promoted_to_a_seat(self):
        gaps = gap_candidates([{'center_px':[20,50]},{'center_px':[80,50]}],30)
        self.assertEqual(len(gaps),1)
        self.assertFalse(gaps[0]['is_seat'])


if __name__ == '__main__':
    unittest.main()
