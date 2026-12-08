from pathlib import Path
import tempfile
import unittest
from PIL import Image, ImageDraw
from image_baseline import (MIN_NUMBER_GLYPH_HEIGHT, assign_identity, bound_box_zones, detect_shapes,
                            detect_tinted_marks, gap_candidates, glyph_warnings, guard_row_order,
                            infer_rows_between, make_mosaics, read_mark, unsure_order, zone_identities,
                            zone_mark_rows)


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

    def test_row_letter_mosaic_without_retry_height_has_no_retry_image(self):
        with tempfile.TemporaryDirectory() as folder:
            jobs,_ = make_mosaics(self.image,self.boxes,'letters',Path(folder))
            self.assertNotIn('retry_image',jobs[0])
            self.assertNotIn('retry_order',jobs[0])

    def test_retry_order_is_passed_to_the_ocr_job(self):
        with tempfile.TemporaryDirectory() as folder:
            numbers,_ = make_mosaics(self.image,self.boxes,'numbers',Path(folder),20)
            letters,_ = make_mosaics(self.image,self.boxes,'letters',Path(folder),20,('enlarged','resized'))
            self.assertEqual(numbers[0]['retry_order'],['resized'])
            self.assertEqual(letters[0]['retry_order'],['enlarged','resized'])


def markers(*lines):
    """Two markers per line: (y, text, confidence) -> row-marker records at x 10 and 400."""
    return [{'text':text,'confidence':confidence,'center_px':[x,y]} for y,text,confidence in lines for x in (10,400)]


class RowInferenceTests(unittest.TestCase):
    def inferred(self, rows):
        return [row.get('inferred_text') for row in infer_rows_between(rows,30)]

    def test_unread_line_between_two_read_lines_is_named(self):
        rows = markers((100,'H',92),(140,'',0),(180,'J',96))
        self.assertEqual(self.inferred(rows),[None,None,'I','I',None,None])
        self.assertEqual(rows[2]['text'],'')
        seat = assign_identity([200,125,30,30],7,rows,[],30)
        self.assertEqual((seat['seat_id'],seat['row_source']),('main:I-7','inferred_between_rows'))
        read = assign_identity([200,85,30,30],7,rows,[],30)
        self.assertEqual((read['seat_id'],read['row_source']),('main:H-7','ocr'))

    def test_low_confidence_text_does_not_override_the_order(self):
        rows = markers((100,'N',91),(140,'GC',35),(180,'P',71))
        self.assertEqual(self.inferred(rows)[2:4],['O','O'])

    def test_descending_rows_are_named_too(self):
        self.assertEqual(self.inferred(markers((100,'J',96),(140,'',0),(180,'H',92)))[2:4],['I','I'])

    def test_last_row_stays_unread(self):
        rows = markers((100,'P',71),(140,'Q',93),(180,'',0))
        self.assertEqual(set(self.inferred(rows)),{None})
        self.assertIsNone(assign_identity([200,165,30,30],7,rows,[],30)['seat_id'])

    def test_two_unread_rows_in_a_run_stay_unread(self):
        self.assertEqual(set(self.inferred(markers((100,'H',92),(140,'',0),(180,'',0),(220,'K',91)))),{None})

    def test_neighbors_must_be_two_letters_apart(self):
        self.assertEqual(set(self.inferred(markers((100,'H',92),(140,'',0),(180,'K',91)))),{None})

    def test_line_across_a_section_gap_stays_unread(self):
        self.assertEqual(set(self.inferred(markers((100,'H',92),(140,'',0),(400,'J',96)))),{None})

    def test_neighbor_read_on_one_side_only_does_not_count(self):
        rows = markers((100,'H',92),(140,'',0),(180,'J',96))
        rows[5]['confidence'] = 40
        self.assertEqual(set(self.inferred(rows)),{None})

    def test_confident_different_letter_blocks_the_inference(self):
        rows = markers((100,'H',92),(140,'',0),(180,'J',96))
        rows[2].update(text='T',confidence=80)
        self.assertEqual(set(self.inferred(rows)),{None})


class RowOrderGuardTests(unittest.TestCase):
    def test_unsure_order_keeps_only_values_with_one_possible_place(self):
        self.assertEqual(unsure_order([]),set())
        self.assertEqual(unsure_order([5]),set())
        self.assertEqual(unsure_order([1,2,3,4,6]),set())
        self.assertEqual(unsure_order([9,7,4,1]),set())
        self.assertEqual(unsure_order([1,2,9,4,5]),{2})
        self.assertEqual(unsure_order([1,2,4,3,5]),{2,3})
        self.assertEqual(unsure_order([1,2,2,3]),{1,2})
        self.assertEqual(unsure_order([2,3,1]),{0,1,2})

    def test_without_the_guard_a_misread_row_is_a_silent_wrong_answer(self):
        rows = markers((100,'N',91),(140,'O',90),(180,'D',88),(220,'Q',93),(260,'R',92))
        self.assertEqual(assign_identity([200,165,30,30],7,rows,[],30)['seat_id'],'main:D-7')

    def test_misread_between_read_rows_is_inferred_and_marked(self):
        rows = markers((100,'N',91),(140,'O',90),(180,'D',88),(220,'Q',93),(260,'R',92))
        self.assertEqual(guard_row_order(rows,30),['D'])
        infer_rows_between(rows,30)
        seat = assign_identity([200,165,30,30],7,rows,[],30)
        self.assertEqual((seat['seat_id'],seat['row_source']),('main:P-7','inferred_between_rows'))
        self.assertEqual(rows[4]['text'],'D')
        self.assertEqual(assign_identity([200,125,30,30],7,rows,[],30)['seat_id'],'main:O-7')

    def test_misread_without_two_read_neighbors_abstains(self):
        rows = markers((100,'A',91),(140,'B',90),(180,'C',88),(220,'B',93))
        self.assertEqual(guard_row_order(rows,30),['B'])
        infer_rows_between(rows,30)
        seat = assign_identity([200,205,30,30],7,rows,[],30)
        self.assertEqual((seat['seat_id'],seat['reason']),(None,'row_letter_out_of_order'))
        self.assertEqual(assign_identity([200,125,30,30],7,rows,[],30)['seat_id'],'main:B-7')

    def test_two_rows_that_could_swap_both_abstain(self):
        rows = markers((100,'A',91),(140,'B',90),(180,'D',88),(220,'C',93),(260,'E',92))
        self.assertEqual(sorted(guard_row_order(rows,30)),['C','D'])
        self.assertIsNone(assign_identity([200,165,30,30],7,rows,[],30)['seat_id'])
        self.assertIsNone(assign_identity([200,205,30,30],7,rows,[],30)['seat_id'])

    def test_skipped_letters_descending_rows_and_a_restart_after_a_gap_pass(self):
        skipped = markers(*[(100+40*i,letter,90) for i,letter in enumerate('ABCDEFGHJK')])
        descending = markers((100,'E',90),(140,'D',90),(180,'B',90),(220,'A',90))
        restart = markers((100,'A',90),(140,'B',90),(180,'C',90),(400,'A',90),(440,'B',90))
        for rows in (skipped,descending,restart):
            self.assertEqual(guard_row_order(rows,30),[])
            self.assertFalse(any(row.get('order_rejected') for row in rows))

    def test_unread_row_does_not_split_a_section(self):
        rows = markers((100,'A',90),(140,'B',90),(180,'',0),(220,'Z',90),(260,'D',90),(300,'E',90))
        self.assertEqual(guard_row_order(rows,30),['Z'])


def disc_plan():
    """Gray cells, a pale-blue row marker and mint marks: a zone disc, a row disc, a frame and a swatch."""
    image = Image.new('RGB',(400,200),'white'); draw = ImageDraw.Draw(image)
    mint = (191,232,218)
    for x in (150,183,216):
        draw.rectangle((x,40,x+29,69),fill=(128,128,128))
    draw.ellipse((300,40,327,67),fill=(224,231,250))
    draw.ellipse((10,30,59,79),fill=mint); draw.rectangle((25,48,44,60),fill=(40,70,90))
    draw.ellipse((70,40,97,67),fill=mint); draw.rectangle((80,46,86,61),fill=(40,70,90))
    draw.rectangle((140,30,260,80),outline=mint,width=3)
    draw.rectangle((20,150,37,167),fill=mint)
    return image


def mark(role, x, y, w, text, confidence=95, tint=(191,232,218), check=None):
    """A read tinted mark; check is the resized read's text, the same as text by default."""
    return {'role':role,'bbox_xywh_px':[x,y,w,w],'tint':list(tint),'text':text,'confidence':confidence,
            'check_text':text if check is None else check}


def pit(*names, cells=5):
    """A zone disc 'OP' at x 0-50 and one row mark per name, each followed by a run of touching cells."""
    marks = [mark('zone',0,40,50,'OP')]
    boxes = []
    for k,name in enumerate(names):
        y = 37+30*k
        marks.append(name if isinstance(name,dict) else mark('row',60,y,28,name))
        boxes += [[100+33*i,y-1,30,30] for i in range(cells)]
    return marks,boxes


class ZoneMarkTests(unittest.TestCase):
    def test_tinted_discs_are_marks_but_pale_markers_frames_and_swatches_are_not(self):
        marks = detect_tinted_marks(disc_plan(),30)
        self.assertEqual([(m['role'],m['bbox_xywh_px'][0]) for m in marks],[('zone',10),('row',70)])
        for found in marks:
            self.assertTrue(all(abs(a-b)<=3 for a,b in zip(found['tint'],(191,232,218))))

    def test_label_mosaic_keeps_dark_text_on_a_light_mark(self):
        with tempfile.TemporaryDirectory() as folder:
            job = make_mosaics(disc_plan(),[[70,40,28,28]],'labels',Path(folder),18,('enlarged','resized'))[0][0]
            with Image.open(job['image']) as main:
                self.assertAlmostEqual(ink_size(main,job['tiles'][0]['tile'])[1],48,delta=3)

    def test_each_row_mark_names_the_run_of_cells_beside_it(self):
        marks,boxes = pit('1','2')
        boxes.append([100+33*7,36,30,30])
        cells,notes = zone_mark_rows(marks,boxes,30)
        self.assertEqual(sorted((c['zone'],c['row']) for c in cells.values()),[('OP','1')]*5+[('OP','2')]*5)
        self.assertNotIn(10,cells)
        self.assertEqual(notes,[{'zone':'OP','row_marks':2,'rows':['1','2'],'cells':10,'status':'ok'}])

    def test_unread_or_unordered_row_marks_leave_the_zone_unresolved(self):
        for names,status in ((('1','?'),'unread_mark'),(('1','3','2'),'row_marks_out_of_order'),
                             (('1','1'),'row_marks_out_of_order'),(('1','B'),'row_marks_out_of_order')):
            marks,boxes = pit(*names)
            cells,notes = zone_mark_rows(marks,boxes,30)
            self.assertEqual((cells,notes[0]['status']),({},status))

    def test_zone_name_needs_an_accepted_read_and_an_agreeing_resized_read(self):
        self.assertEqual(read_mark(mark('zone',0,0,50,'OP',confidence=63,check='OP')),'OP')
        self.assertIsNone(read_mark(mark('zone',0,0,50,'CP',confidence=63,check='OP')))
        self.assertIsNone(read_mark(mark('zone',0,0,50,'OP',confidence=40,check='OP')))
        self.assertIsNone(read_mark(mark('row',0,0,28,'12A')))

    def test_unread_zone_name_or_another_tint_assigns_nothing(self):
        marks,boxes = pit('1','2')
        marks[0]['check_text'] = 'CP'
        self.assertEqual(zone_mark_rows(marks,boxes,30)[0],{})
        marks,boxes = pit('1',mark('row',60,67,28,'2',tint=(224,231,250)))
        cells,_ = zone_mark_rows(marks,boxes,30)
        self.assertEqual({c['row'] for c in cells.values()},{'1'})

    def seats(self, boxes, numbers):
        return [{'center_px':[x+w/2,y+h/2],'number':n,'seat_id':None,'block':None,'row':None,
                 'row_source':None,'reason':'row_or_zone_unresolved'} for (x,y,w,h),n in zip(boxes,numbers)]

    def test_zone_seats_get_ids_only_when_the_run_numbers_are_in_order(self):
        marks,boxes = pit('1','2',cells=4)
        cells,_ = zone_mark_rows(marks,boxes,30)
        seats = zone_identities(self.seats(boxes,[1,2,3,4,1,2,4,3]),cells,[],30)
        self.assertEqual([s['seat_id'] for s in seats[:4]],['OP:1-1','OP:1-2','OP:1-3','OP:1-4'])
        self.assertEqual({s['row_source'] for s in seats[:4]},{'zone_mark'})
        self.assertEqual({(s['seat_id'],s['reason']) for s in seats[4:]},{(None,'zone_row_sequence_broken')})

    def test_zone_seat_also_claimed_by_a_row_letter_abstains(self):
        marks,boxes = pit('1',cells=3)
        cells,_ = zone_mark_rows(marks,boxes,30)
        rows = [{'text':'A','confidence':95,'center_px':[400,51]}]
        seats = zone_identities(self.seats(boxes,[1,2,3]),cells,rows,30)
        self.assertEqual({(s['seat_id'],s['reason']) for s in seats},{(None,'conflicting_zone_and_row')})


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
