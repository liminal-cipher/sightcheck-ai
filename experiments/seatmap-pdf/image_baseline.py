"""Local shape detection + English Tesseract OCR, with explicit abstention."""
import argparse
from collections import Counter
import csv
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw

BASE = Path(__file__).resolve().parent
MOSAIC_SCALE = 3
# Glyph height in pixels for the number retry. Theatres 2 and 3 print digits 19 px tall, so the
# first pass shows them at 57 px, where a lone 6 or 9 returned no text. The retry read all 750
# numbers at 12 to 22 px, lost every lone 4 from 24 px, and misread one number at 10 px. On copies
# of the plans resized 1.5 and 2 times, 16 and 20 px read all 750 and 12 px misread some.
NUMBER_RETRY_HEIGHT = 18
# Smallest printed digit height, in pixels, at which the numbers were read without error. Copies of
# the Theatre 2 and 3 plans resized to 0.95-3 times (digits 18-57 px) read all 750 numbers. Of
# seven copies resized to 0.5-0.9 times (10-17 px), five returned wrong numbers at an accepted
# confidence (1 to 20 cells each), so a smaller plan gets a warning, not a silent result.
MIN_NUMBER_GLYPH_HEIGHT = 18
# Glyph height in pixels for the second row-letter retry. Row letters are printed 16 px tall. The
# retry on the enlarged tile (48 px) returned nothing for R; resized to 10-22 px, R read at
# confidence 88-91 and returned nothing from 24 px. The enlarged tile is still tried first: resized
# alone, C, F, M and P fell below the accepted confidence at some heights.
LETTER_RETRY_HEIGHT = 18
LETTER_RETRY_ORDER = ('enlarged','resized')
# Glyph height in pixels for the second, checking read of a tinted zone or row mark (see read_mark).
MARK_CHECK_HEIGHT = 18


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2), encoding='utf-8')


def components(mask):
    contours, _ = cv2.findContours(mask.astype('uint8')*255, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    return [(cv2.boundingRect(c), cv2.contourArea(c)) for c in contours]


def detect_shapes(rgb):
    """Estimate the modal neutral square size, then reject inconsistent shapes."""
    a = np.asarray(rgb).astype('int16')
    gray = cv2.cvtColor(a.astype('uint8'), cv2.COLOR_RGB2GRAY)
    neutral = (a.max(2)-a.min(2)<20) & (gray>70) & (gray<180)
    candidates = [(b,area) for b,area in components(neutral)
                  if 8 <= b[2] <= rgb.width*.05 and .7 <= b[2]/b[3] <= 1.35 and area/(b[2]*b[3])>.7]
    if not candidates:
        return [], [], [], {'status':'no_square_mode'}
    bins = Counter(round((b[2]+b[3])/4) for b,area in candidates)
    modal_size = bins.most_common(1)[0][0]*2
    size = float(np.median([b[2] for b,area in candidates if abs(b[2]-modal_size)<=4]))
    seats = [b for b,area in candidates if .8*size <= b[2] <= 1.2*size and .8*size <= b[3] <= 1.2*size]
    pale = (a[:,:,2]>a[:,:,0]+10) & (a[:,:,2]>a[:,:,1]+2) & (a[:,:,0]>150) & (a[:,:,2]>200)
    rows = [b for b,area in components(pale) if .7*size<b[2]<1.3*size and .7*size<b[3]<1.3*size and area/(b[2]*b[3])>.55]
    blue = (a[:,:,2]>a[:,:,0]+45) & (a[:,:,2]>a[:,:,1]+15) & (a[:,:,0]>30)
    special = [b for b,area in components(blue) if size*.65<b[2]<size*10
               and size*.65<b[3]<size*1.5 and area/(b[2]*b[3])>.5]
    seats.sort(key=lambda b:(b[1],b[0])); rows.sort(key=lambda b:(b[1],b[0]))
    return seats, rows, special, {'status':'ok','modal_cell_size_px':size,
                                'neutral_mask_threshold':[70,180],'channel_spread_max':20}


def detect_tinted_marks(rgb, size):
    """Find light tinted discs other than the pale-blue row markers.

    Theatre 2 labels its orchestra pit with a mint disc reading OP and two
    mint row markers (1, 2) on the left of the rows only; the pale-blue mask
    in detect_shapes never sees them. A disc of row-marker size is a 'row'
    mark, a larger one a 'zone' mark. Thin frames and legend swatches fail the
    fill or size tests. Each mark keeps its median tint for matching.
    """
    a = np.asarray(rgb).astype('int16')
    pale = (a[:,:,2]>a[:,:,0]+10) & (a[:,:,2]>a[:,:,1]+2) & (a[:,:,0]>150) & (a[:,:,2]>200)
    tinted = (a.max(2)-a.min(2)>=15) & (a.min(2)>140) & ~pale
    marks = []
    for (x,y,w,h),area in components(tinted):
        if not (.8<=w/h<=1.25 and area/(w*h)>.6):
            continue
        role = 'row' if .7*size<w<1.3*size else 'zone' if 1.3*size<=w<=2.5*size else None
        if role:
            tint = np.median(a[y:y+h,x:x+w][tinted[y:y+h,x:x+w]],axis=0)
            marks.append({'bbox_xywh_px':[x,y,w,h],'role':role,'tint':[int(v) for v in tint]})
    marks.sort(key=lambda m:(m['bbox_xywh_px'][1],m['bbox_xywh_px'][0]))
    return marks


def ink_height(crop):
    """Height in pixels of the dark glyph in a binarized crop; 0 when it is blank."""
    rows = np.flatnonzero((np.asarray(crop)<128).any(axis=1))
    return int(rows[-1]-rows[0]+1) if rows.size else 0


def make_mosaics(rgb, boxes, kind, destination, retry_height=None, retry_order=('resized',)):
    """Isolate white-on-gray digits from boxes; preserve row-letter polarity.

    The first OCR pass reads every glyph enlarged MOSAIC_SCALE times. With
    retry_height set, a second mosaic holds the same glyphs resized so that the
    plan's median glyph is retry_height pixels tall, for the per-tile retry: the
    LSTM engine returns nothing for a large glyph that stands alone, most often
    6 and 9. A target height, not a fixed factor, keeps the retry independent of
    the plan's resolution. retry_order lists the tiles the retry reads in turn,
    'enlarged' or 'resized', until one is accepted.
    """
    jobs, mappings = [], []
    tile, columns, chunk = 160, 10, 100
    crops = []
    for x,y,w,h in boxes:
        inset = max(2,round(min(w,h)*.07))
        crop = np.array(rgb.crop((x+inset,y+inset,x+w-inset,y+h-inset)).convert('L'))
        if kind == 'numbers':
            crop = np.where(crop>195,0,255).astype('uint8')
        else:
            crop = np.where(crop<160,0,255).astype('uint8')
        crop = Image.fromarray(crop)
        crop.thumbnail((tile-40,tile-40))
        crops.append(crop)
    heights = [height for height in map(ink_height,crops) if height]
    glyph_height = float(np.median(heights)) if heights else None
    retry_scale = retry_height/glyph_height if retry_height and heights else None
    if retry_scale:
        margin = max(8,round(retry_height*.6))
        retry_tile = math.ceil(max(max(crop.size) for crop in crops)*retry_scale)+2*margin
    for start in range(0,len(boxes),chunk):
        subset = crops[start:start+chunk]
        grid_rows = (len(subset)+columns-1)//columns
        canvas = Image.new('L',(columns*tile, grid_rows*tile),255)
        retry = Image.new('L',(columns*retry_tile, grid_rows*retry_tile),255) if retry_scale else None
        mapping = []
        for offset,crop in enumerate(subset):
            large = crop.resize((min(tile-40,crop.width*MOSAIC_SCALE),min(tile-40,crop.height*MOSAIC_SCALE)))
            tx,ty = (offset%columns)*tile,(offset//columns)*tile
            canvas.paste(large,(tx+(tile-large.width)//2,ty+(tile-large.height)//2))
            entry = {'index':start+offset,'tile':[tx,ty,tx+tile,ty+tile]}
            if retry is not None:
                small = crop.resize((max(1,round(crop.width*retry_scale)),max(1,round(crop.height*retry_scale))))
                rx,ry = (offset%columns)*retry_tile,(offset//columns)*retry_tile
                retry.paste(small,(rx+(retry_tile-small.width)//2,ry+(retry_tile-small.height)//2))
                entry['retry_tile'] = [rx,ry,rx+retry_tile,ry+retry_tile]
            mapping.append(entry)
        image_path = destination/f'{kind}-{start:04}.png'
        output_path = destination/f'{kind}-{start:04}.json'
        canvas.save(image_path)
        job = {'image':str(image_path),'output':str(output_path),'kind':kind,'tiles':mapping,
               'glyph_height_px':glyph_height}
        if retry is not None:
            retry_path = destination/f'{kind}-{start:04}-retry.png'
            retry.save(retry_path)
            job.update(retry_image=str(retry_path),retry_scale=round(retry_scale,4),retry_order=list(retry_order))
        jobs.append(job)
        mappings.append((output_path,mapping))
    return jobs,mappings


def glyph_warnings(glyph_height):
    """Warn when the plan's digits are smaller than any size at which the numbers were verified."""
    if glyph_height is not None and glyph_height < MIN_NUMBER_GLYPH_HEIGHT:
        return [{'code':'number_glyphs_below_verified_height','plan_glyph_height_px':glyph_height,
                 'verified_min_px':MIN_NUMBER_GLYPH_HEIGHT,
                 'message':f'Digits are {glyph_height:g} px tall; below {MIN_NUMBER_GLYPH_HEIGHT} px, '
                           'accepted numbers were wrong in resized test plans. Check every number.'}]
    return []


def read_mosaics(mappings):
    found = {}
    for path,mapping in mappings:
        words = json.loads(path.read_text())['words']
        for entry in mapping:
            x0,y0,x1,y1 = entry['tile']
            hits = [w for w in words if x0 <= (w['bbox']['x0']+w['bbox']['x1'])/2 < x1
                    and y0 <= (w['bbox']['y0']+w['bbox']['y1'])/2 < y1]
            found[entry['index']] = {'text':' '.join(w['text'] for w in hits),
                                    'confidence':min((w['confidence'] for w in hits),default=0),
                                    'word_count':len(hits)}
    return found


def read_letter(marker):
    """The row letter OCR returned for a marker at the accepted confidence, else None."""
    return marker['text'] if marker['confidence']>=60 and re.fullmatch('[A-Z]',marker['text']) else None


def accepted_letter(marker):
    """read_letter, unless guard_row_order rejected the letter."""
    return None if marker.get('order_rejected') else read_letter(marker)


def marker_lines(rows, size):
    """Group row markers that share a horizontal line, top to bottom."""
    lines = []
    for marker in sorted(rows,key=lambda r:r['center_px'][1]):
        if lines and abs(lines[-1][0]['center_px'][1]-marker['center_px'][1])<size*.4:
            lines[-1].append(marker)
        else:
            lines.append([marker])
    return lines


def infer_rows_between(rows, size):
    """Name an unread marker line only when the lines directly above and below it were read.

    The line must have a marker on two sides, sit within one row pitch of both
    neighbors, and those neighbors must be two letters apart (H ? J). A first or
    last row, two unread rows in a run, and a line across a section gap stay
    unread. The inferred letter is stored apart from the OCR text. A letter
    rejected by guard_row_order counts as unread here.
    """
    def line_letter(line):
        letters = [accepted_letter(marker) for marker in line]
        return letters[0] if len(line)>=2 and None not in letters and len(set(letters))==1 else None
    def height(line):
        return sum(marker['center_px'][1] for marker in line)/len(line)
    lines = marker_lines(rows,size)
    for above,line,below in zip(lines,lines[1:],lines[2:]):
        first,last = line_letter(above),line_letter(below)
        if not first or not last or abs(ord(last)-ord(first))!=2 or len(line)<2:
            continue
        if height(line)-height(above)>size*1.8 or height(below)-height(line)>size*1.8:
            continue
        letter = chr((ord(first)+ord(last))//2)
        if all(accepted_letter(marker) in (None,letter) for marker in line):
            for marker in line:
                if accepted_letter(marker) is None:
                    marker['inferred_text'] = letter
    return rows


def unsure_order(values):
    """Indices that are not placed for certain in the longest strictly monotonic run of values.

    A value is kept only when it lies on every longest run, increasing or
    decreasing, whichever is longer. When two values could swap places (A B D
    C E) both are returned, and when both directions are equally long every
    index is returned: the order alone cannot say which value is wrong.
    """
    n = len(values)
    if n < 2:
        return set()
    best = []
    for sign in (1,-1):
        v = [sign*value for value in values]
        ending = [1]*n
        for i in range(n):
            ending[i] = 1+max((ending[j] for j in range(i) if v[j]<v[i]),default=0)
        starting = [1]*n
        for i in reversed(range(n)):
            starting[i] = 1+max((starting[j] for j in range(i+1,n) if v[j]>v[i]),default=0)
        length = max(ending)
        on_run = [i for i in range(n) if ending[i]+starting[i]-1==length]
        places = Counter(ending[i] for i in on_run)
        best.append((length,{i for i in on_run if places[ending[i]]==1}))
    (up,kept_up),(down,kept_down) = best
    kept = kept_up if up>down else kept_down if down>up else set()
    return set(range(n))-kept


def guard_row_order(rows, size):
    """Reject row letters that break the order of the rows around them.

    Marker lines read as one letter on both sides should run alphabetically
    down the page, in either direction; skipped letters (no I or O) keep the
    order. The check runs within each section, split where marker lines are
    more than 1.8 cell widths apart, so a plan that restarts its letters on
    another floor is not rejected. A rejected marker keeps its OCR text, gets
    order_rejected, and its seats abstain unless infer_rows_between names the
    line from its neighbors.
    """
    def line_letter(line):
        letters = [read_letter(marker) for marker in line]
        return letters[0] if len(line)>=2 and None not in letters and len(set(letters))==1 else None
    sections, previous = [], None
    for line in marker_lines(rows,size):
        y = sum(marker['center_px'][1] for marker in line)/len(line)
        if previous is None or y-previous>size*1.8:
            sections.append([])
        sections[-1].append(line)
        previous = y
    rejected = []
    for section in sections:
        lettered = [line for line in section if line_letter(line)]
        for i in unsure_order([ord(line_letter(line)) for line in lettered]):
            rejected.append(line_letter(lettered[i]))
            for marker in lettered[i]:
                marker['order_rejected'] = True
    return rejected


def assign_identity(box, number, rows, zones, size):
    """Take a row name from two agreeing markers; never from row order alone.

    A marker counts when OCR read its letter or infer_rows_between named it; the
    second case is reported as row_source 'inferred_between_rows'. A letter that
    guard_row_order rejected and inference did not replace makes the seat
    abstain with reason 'row_letter_out_of_order'.
    """
    x,y,w,h = box
    cx,cy = x+w/2,y+h/2
    box_zones = [z for z in zones if z['text'].startswith('BOX') and z.get('region_px') and
                 z['region_px'][0]<=cx<=z['region_px'][2] and z['region_px'][1]<=cy<=z['region_px'][3]]
    if len(box_zones)==1:
        return {'block':box_zones[0]['text'],'row':None,'number':number,
                'seat_id':f"{box_zones[0]['text']}:{number}", 'reason':None,'row_source':None}
    close = [r for r in rows if abs(cy-r['center_px'][1])<size*.55]
    if any(r.get('order_rejected') and not r.get('inferred_text') for r in close):
        return {'block':None,'row':None,'number':number,'seat_id':None,'row_source':None,
                'reason':'row_letter_out_of_order'}
    near = [(accepted_letter(r),r.get('inferred_text')) for r in close]
    near = [(read or inferred,read is None) for read,inferred in near if read or inferred]
    letters = {letter for letter,_ in near}
    # A single row marker could label a nearby unrelated zone: require two sides.
    if len(letters)==1 and len(near)>=2:
        letter = next(iter(letters))
        return {'block':'main','row':letter,'number':number,'seat_id':f'main:{letter}-{number}','reason':None,
                'row_source':'inferred_between_rows' if any(inferred for _,inferred in near) else 'ocr'}
    return {'block':None,'row':None,'number':number,'seat_id':None,'row_source':None,
            'reason':'conflicting_row_labels' if len(letters)>1 else 'row_or_zone_unresolved'}


def bound_box_zones(zones, boxes, size):
    """Stop a BOX column at the first large vertical gap, before another floor."""
    for zone in zones:
        if not zone['text'].startswith('BOX'):
            continue
        center = (zone['bbox']['x0']+zone['bbox']['x1'])/2
        column = sorted((b for b in boxes if abs(b[0]+b[2]/2-center)<size*.6
                         and b[1]>zone['bbox']['y1']),key=lambda b:b[1])
        run = []
        previous = zone['bbox']['y1']
        for box in column:
            if box[1]-previous>size*1.8:
                break
            run.append(box)
            previous = box[1]+box[3]
        if run:
            zone['region_px'] = [min(b[0] for b in run),run[0][1],
                                 max(b[0]+b[2] for b in run),previous]
    return zones


def read_mark(mark):
    """A tinted mark's text when the enlarged read is accepted and the resized read agrees, else None.

    One mark names a whole zone or row, so a single misread mislabels every
    cell of it; row letters get a second, independent read from the marker on
    the other side, a mark gets one from the same glyph at MARK_CHECK_HEIGHT.
    The resized read of OP often scores below 60 while spelling it right, so
    only its text has to match. On a copy of Theatre 2 resized 0.9 times, OP
    was read CP at confidence 63 enlarged and OP resized: without the check,
    40 seats got a wrong zone.
    """
    pattern = r'\d{1,2}|[A-Z]' if mark['role']=='row' else r'[A-Z][A-Z0-9-]{0,5}'
    if mark['confidence']>=60 and re.fullmatch(pattern,mark['text']) and mark.get('check_text')==mark['text']:
        return mark['text']
    return None


def zone_mark_rows(marks, boxes, size):
    """Map cells to (zone, row) through a zone mark and the row marks in its tint.

    A zone mark collects the row marks of the same tint that sit right beside
    it (within two cell widths) and within its height. Every collected mark
    must be read, and their names must run in order down the page; otherwise
    the whole zone abstains. Each row mark then labels the cells on its line
    that run away from the zone mark: the first cell within two cell widths of
    the mark, the rest touching (centers within 1.5 cell widths). The run stops
    at the first gap. Returns {box index: {'zone', 'row'}} and the zone notes.
    """
    centers = [(x+w/2,y+h/2) for x,y,w,h in boxes]
    cells, notes = {}, []
    for zone in (m for m in marks if m['role']=='zone'):
        zx,zy,zw,zh = zone['bbox_xywh_px']
        name = read_mark(zone)
        column = []
        for mark in (m for m in marks if m['role']=='row'):
            mx,my,mw,mh = mark['bbox_xywh_px']
            cx,cy = mx+mw/2,my+mh/2
            beside = 0<cx-(zx+zw)<2*size or 0<zx-cx<2*size
            if (beside and zy-size*.75<=cy<=zy+zh+size*.75
                    and max(abs(a-b) for a,b in zip(mark['tint'],zone['tint']))<=24):
                column.append((cy,cx,mark))
        column.sort(key=lambda entry:entry[0])
        rows = [read_mark(mark) for _,_,mark in column]
        note = {'zone':name,'row_marks':len(column),'rows':rows,'cells':0,'status':'ok'}
        notes.append(note)
        if not name or not column or None in rows:
            note['status'] = 'unread_mark' if column else 'no_row_marks'
            continue
        if len({row.isdigit() for row in rows})>1 or unsure_order([int(row) if row.isdigit() else ord(row)
                                                                   for row in rows]):
            note['status'] = 'row_marks_out_of_order'
            continue
        for (cy,cx,mark),row in zip(column,rows):
            away = 1 if cx>zx+zw/2 else -1
            line = sorted((i for i,(x,y) in enumerate(centers) if abs(y-cy)<size*.55 and (x-cx)*away>0),
                          key=lambda i:(centers[i][0]-cx)*away)
            previous, position = cx, 0
            for i in line:
                if abs(centers[i][0]-previous)>(2 if position==0 else 1.5)*size:
                    break
                cells[i] = {'zone':name,'row':row,'position':position}
                previous, position = centers[i][0], position+1
            note['cells'] += position
    return cells, notes


def zone_identities(seats, zone_cells, rows, size):
    """Give unresolved seats the zone and row of a zone mark, checking each run's numbers.

    The numbers read along one run must be strictly monotonic, or every seat of
    the run abstains ('zone_row_sequence_broken'). A seat that a row-letter
    marker or a BOX column also claims abstains ('conflicting_zone_and_row').
    """
    runs = {}
    for i,cell in zone_cells.items():
        runs.setdefault((cell['zone'],cell['row']),[]).append(i)
    for (zone,row),members in runs.items():
        members.sort(key=lambda i:zone_cells[i]['position'])
        numbers = [seats[i]['number'] for i in members if seats[i]['number'] is not None]
        broken = bool(unsure_order(numbers))
        for i in members:
            seat = seats[i]
            if seat['number'] is None:
                continue
            claimed = seat['seat_id'] is not None or any(
                abs(seat['center_px'][1]-r['center_px'][1])<size*.55 and (read_letter(r) or r.get('inferred_text'))
                for r in rows)
            reason = 'conflicting_zone_and_row' if claimed else 'zone_row_sequence_broken' if broken else None
            if reason:
                seat.update(block=None,row=None,seat_id=None,row_source=None,reason=reason)
            else:
                seat.update(block=zone,row=row,seat_id=f'{zone}:{row}-{seat["number"]}',row_source='zone_mark',
                            reason=None)
    return seats


def gap_candidates(seats, size):
    """Flag one-cell holes only; holes may be deliberate and are never seats."""
    groups = []
    for seat in sorted(seats,key=lambda s:s['center_px'][1]):
        group = next((g for g in groups if abs(g[0]['center_px'][1]-seat['center_px'][1])<size*.4),None)
        if group is None:
            groups.append([seat])
        else:
            group.append(seat)
    gaps = []
    for group in groups:
        ordered = sorted(group,key=lambda s:s['center_px'][0])
        for a,b in zip(ordered,ordered[1:]):
            dx = b['center_px'][0]-a['center_px'][0]
            if 1.7*size < dx < 2.5*size:
                gaps.append({'center_px':[(a['center_px'][0]+b['center_px'][0])/2,
                                          (a['center_px'][1]+b['center_px'][1])/2],
                             'reason':'possible_missing_shape_or_intentional_gap','is_seat':False})
    return gaps


def run(source, destination, retry_height=NUMBER_RETRY_HEIGHT, letter_retry_height=LETTER_RETRY_HEIGHT,
        infer_rows=True, zone_marks=True, row_order_guard=True):
    destination = destination.resolve(); destination.mkdir(parents=True,exist_ok=True)
    with Image.open(source) as image:
        metadata = {'format':image.format,'source_mode':image.mode,'size_px':list(image.size),
                    'source_sha256':hashlib.sha256(source.read_bytes()).hexdigest()}
        rgb = image.convert('RGB')
    rgb.save(destination/'rgb.png')
    boxes,row_boxes,special,parameters = detect_shapes(rgb)
    marks = detect_tinted_marks(rgb,parameters['modal_cell_size_px']) if zone_marks and boxes else []
    write_json(destination/'shape-detection.json',{'boxes_xywh_px':boxes,'row_marker_boxes_xywh_px':row_boxes,
                                                  'blue_region_boxes_xywh_px':special,
                                                  'tinted_marks':marks,'parameters':parameters})
    jobs,number_maps = make_mosaics(rgb,boxes,'numbers',destination,retry_height)
    retry_scale = jobs[0].get('retry_scale') if jobs else None
    glyph_height = jobs[0]['glyph_height_px'] if jobs else None
    warnings = glyph_warnings(glyph_height)
    parameters['number_retry'] = {'target_glyph_height_px':retry_height or None,'scale':retry_scale,
                                  'plan_glyph_height_px':glyph_height}
    row_jobs,row_maps = make_mosaics(rgb,row_boxes,'letters',destination,letter_retry_height,LETTER_RETRY_ORDER)
    parameters['row_letters'] = {'retry_target_glyph_height_px':letter_retry_height or None,
                                 'retry_order':list(LETTER_RETRY_ORDER) if letter_retry_height else ['enlarged'],
                                 'plan_glyph_height_px':row_jobs[0]['glyph_height_px'] if row_jobs else None,
                                 'infer_between_read_rows':bool(infer_rows)}
    jobs.extend(row_jobs)
    # Tinted marks are read like row letters but may hold digits or a zone name (kind 'labels'), once
    # enlarged and once more, as a separate job, from the mosaic resized to MARK_CHECK_HEIGHT.
    mark_jobs,mark_maps = make_mosaics(rgb,[m['bbox_xywh_px'] for m in marks],'labels',destination,
                                       MARK_CHECK_HEIGHT,('enlarged',))
    check_maps = []
    for job in [job for job in mark_jobs if 'retry_image' in job]:
        tiles = [{'index':entry['index'],'tile':entry['retry_tile']} for entry in job['tiles']]
        output = Path(job['output']).with_name(Path(job['output']).stem+'-check.json')
        mark_jobs.append({'image':job['retry_image'],'output':str(output),'kind':'labels','tiles':tiles})
        check_maps.append((output,tiles))
    jobs.extend(mark_jobs)
    jobs.append({'image':str(destination/'rgb.png'),'output':str(destination/'page-ocr.json'),'kind':'page'})
    write_json(destination/'ocr-jobs.json',jobs)
    subprocess.run(['node',str(BASE/'local-ocr.mjs'),str(destination/'ocr-jobs.json')],check=True,cwd=BASE.parent.parent)
    numbers, row_text, mark_text = read_mosaics(number_maps), read_mosaics(row_maps), read_mosaics(mark_maps)
    rows = [{'bbox_px':[x,y,x+w,y+h],'center_px':[x+w/2,y+h/2],**row_text[i]}
            for i,(x,y,w,h) in enumerate(row_boxes)]
    mark_check = read_mosaics(check_maps)
    marks = [{**mark,**mark_text[i],'check_text':mark_check[i]['text'],'check_confidence':mark_check[i]['confidence']}
             for i,mark in enumerate(marks)]
    page_words = json.loads((destination/'page-ocr.json').read_text())['words']
    zones = [{**w,'text':w['text'].replace('BOX','BOX-').replace('--','-')}
             for w in page_words if re.fullmatch(r'BOX-?\d+|OP',w['text']) and w['confidence']>=60]
    seats = []
    size = parameters.get('modal_cell_size_px',1)
    rejected_rows = guard_row_order(rows,size) if row_order_guard else []
    if infer_rows:
        infer_rows_between(rows,size)
    parameters['row_letters'].update(order_guard=bool(row_order_guard))
    bound_box_zones(zones,boxes,size)
    for i,box in enumerate(boxes):
        x,y,w,h = box; ocr = numbers[i]
        valid = re.fullmatch(r'\d{1,3}',ocr['text']) and ocr['confidence']>=60 and ocr['word_count']==1
        identity = assign_identity(box,int(ocr['text']),rows,zones,size) if valid else {
            'block':None,'row':None,'number':None,'seat_id':None,'reason':'number_ocr_uncertain','row_source':None}
        seats.append({'candidate_id':f'shape-{i:04}', 'kind':'regular_seat_shape_candidate',
                      'bbox_px':[x,y,x+w,y+h],'center_px':[x+w/2,y+h/2], 'ocr':ocr,
                      **identity,'review_status':'unreviewed'})
    zone_cells, zone_notes = zone_mark_rows(marks,boxes,size)
    zone_identities(seats,zone_cells,rows,size)
    parameters['zone_marks'] = {'enabled':bool(zone_marks),'zones':zone_notes}
    duplicates = {k for k,v in Counter(s['seat_id'] for s in seats if s['seat_id']).items() if v>1}
    for seat in seats:
        if seat['seat_id'] in duplicates:
            seat['proposed_duplicate_id'] = seat['seat_id']
            seat['seat_id'] = None
            seat['reason'] = 'duplicate_identity'
    accessibility = [{'candidate_id':f'blue-region-{i:03}','kind':'accessibility_or_blue_region',
                      'bbox_px':[x,y,x+w,y+h], 'center_px':[x+w/2,y+h/2],
                      'seat_count':None,'review_status':'unreviewed',
                      'reason':'region_not_individual_wheelchair_seat',
                      'ocr_words':[word for word in page_words if x<=(word['bbox']['x0']+word['bbox']['x1'])/2<=x+w
                                   and y<=(word['bbox']['y0']+word['bbox']['y1'])/2<=y+h]}
                     for i,(x,y,w,h) in enumerate(special)]
    gaps = gap_candidates(seats,size)
    overlay = rgb.copy(); draw = ImageDraw.Draw(overlay)
    for seat in seats:
        color = ('#d500f9' if seat['reason']=='duplicate_identity' else '#e33b00' if not seat['seat_id'] else
                 '#00a3a3' if seat['row_source']=='inferred_between_rows' else '#00aa44')
        draw.rectangle(seat['bbox_px'],outline=color,width=2)
    for region in accessibility:
        draw.rectangle(region['bbox_px'],outline='#0077ff',width=4)
    for gap in gaps:
        x,y = gap['center_px']; draw.ellipse((x-12,y-12,x+12,y+12),outline='#ff9900',width=3)
    overlay.save(destination/'overlay.png')
    with (destination/'seats.csv').open('w',newline='',encoding='utf-8') as stream:
        writer = csv.DictWriter(stream,fieldnames=['candidate_id','seat_id','block','row','number','x_px','y_px','ocr_text','confidence','reason','row_source'])
        writer.writeheader()
        for s in seats:
            writer.writerow({**{k:s[k] for k in ['candidate_id','seat_id','block','row','number','reason','row_source']},
                             'x_px':s['center_px'][0],'y_px':s['center_px'][1],
                             'ocr_text':s['ocr']['text'],'confidence':s['ocr']['confidence']})
    result = {'source_filename':source.name,**metadata,'parameters':parameters,
              'coordinate_system':'image pixels, top-left origin; no physical scale',
              'seats':seats,'row_markers':rows,'zone_labels':zones,'tinted_marks':marks,
              'accessibility_regions':accessibility,
              'gap_candidates':gaps,'summary':{'shape_candidates':len(seats),
              'number_ocr_accepted':sum(s['number'] is not None for s in seats),
              'identity_candidates':sum(s['seat_id'] is not None for s in seats),
              'identities_with_inferred_row':sum(s['seat_id'] is not None and s['row_source']=='inferred_between_rows'
                                                 for s in seats),
              'identities_from_zone_marks':sum(s['seat_id'] is not None and s['row_source']=='zone_mark'
                                               for s in seats),
              'row_letters_rejected_by_order':rejected_rows,
              'unmatched':sum(s['seat_id'] is None for s in seats),'duplicate_ids':sorted(duplicates),
              'blue_regions':len(accessibility),'gap_candidates':len(gaps),
              'reasons':dict(Counter(s['reason'] for s in seats if s['reason'])),'warnings':warnings,
              'recognition_accuracy':None,'detection_recall':None,'needs_review':True}}
    write_json(destination/'seats.json',result)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image',type=Path); parser.add_argument('--output-dir',type=Path,required=True)
    parser.add_argument('--retry-height',type=float,default=NUMBER_RETRY_HEIGHT,
                        help='Glyph height in pixels for the per-tile number retry; 0 retries on the enlarged '
                             'mosaic, as the first run did')
    parser.add_argument('--letter-retry-height',type=float,default=LETTER_RETRY_HEIGHT,
                        help='Glyph height in pixels for the second row-letter retry; 0 retries only on the '
                             'enlarged mosaic')
    parser.add_argument('--no-row-inference',action='store_true',
                        help='Leave a row unread even when the rows directly above and below it were read')
    parser.add_argument('--no-zone-marks',action='store_true',
                        help='Ignore tinted zone and row marks (such as the orchestra-pit OP, 1, 2)')
    parser.add_argument('--no-row-order-guard',action='store_true',
                        help='Keep row letters that break the alphabetical order of their section')
    args = parser.parse_args()
    summary = run(args.image,args.output_dir,args.retry_height,args.letter_retry_height,
                  not args.no_row_inference,not args.no_zone_marks,not args.no_row_order_guard)['summary']
    for warning in summary['warnings']:
        print(f"WARNING: {warning['message']}",file=sys.stderr)
    print(json.dumps(summary))
