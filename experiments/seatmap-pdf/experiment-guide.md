# Seat-map experiment: commands and tools

> Commands and tool behavior for the seat-map reading experiment.
>
> Experiment guide · in progress · [Document index](../../docs/README.md)

Results, reasons and limits are in
[the experiment report](experiment-report.md) (Korean).

- PDF (theatre 1): seven plans, 3,760 seat texts connected to blocks; the user
  checked every block in color overlays.
- JPEG (theatres 2 and 3): CV finds 506 and 244 gray seat cells (matching the
  legends). Claude Sonnet 5.5 read all 750 cells; the structure check found no
  contradictions. Accuracy evidence comes from 70 prediction-blind labels and is
  limited to that purposive sample.
- JPEG without a model: local OCR alone settles zone, row and number for all
  750 cells, all in agreement with the Sonnet reading. 55 take their row from
  the rows above and below and are marked as inferred. The 40 orchestra-pit
  cells take zone and row from the plan's tinted OP and row marks; that rule
  was built while looking at those 40 cells, so their agreement is a
  development-set result, not a held-out one.
- NTOK Dalorum vector PDFs (second venue, floors 1 and 2): seat labels are
  glyph outlines, not text. `extract_vector_seats.py` finds 350 and 162 seat
  shapes and sorts their 1,309 glyphs into 42 shape classes; a person names
  each class once and `apply_glyph_names.py` composes every label. No person
  has named the classes yet, so no identity on this venue is evaluated.
- NTOK image plans (Haeorum, Haneul) and the 2026-12-09 API runs:
  `ntok_raster.py` finds 1,209 Haeorum number cells (+ 12 wheelchair icons)
  and 494 Haneul boxes (the legend lists 621 seats). Claude read their numbers
  in 17 runs and the Dalorum labels in 3 runs; every reader gave the same
  numbers on almost every cell. With no human labels these are agreement
  figures, not accuracy. Blind sheets (60 and 40 cells) are ready for labeling.
- Not measured: CV detection recall, position error, and the accuracy of any
  identity outside ACC theatres 1-3.

## Run locally

Run from the repository root in PowerShell. Inputs and the saved
`output/acc-audit` baseline must already exist. The runner reads that baseline;
it does not repeat input preparation or run the original extractor.

```powershell
$seatmapPython = 'experiments/seatmap-pdf/.venv/Scripts/python.exe'
# Only needed when setting up the experiment environment:
& $seatmapPython -m pip install -r experiments/seatmap-pdf/cv-requirements.txt

& $seatmapPython experiments/seatmap-pdf/run_experiment.py
& $seatmapPython -m unittest discover -s experiments/seatmap-pdf -p 'test_*.py' -v

# Rebuild PDF comparison and review/report using existing image results:
& $seatmapPython experiments/seatmap-pdf/run_experiment.py --skip-images
```

Node.js and the repository's existing `tesseract.js` dependency are required.
For a fresh checkout, create the isolated environment with
`python -m venv experiments/seatmap-pdf/.venv`, install the requirements above,
and run `pnpm install --frozen-lockfile` (the root has no npm lockfile), followed
by `npm run prepare:ocr` to prepare the existing local
OCR dependencies. Dependency setup may download packages; recognition itself
uses only local resources.
The OCR worker, WASM core and English language file are read locally from
`node_modules` and `public/ocr/eng.traineddata.gz`. OCR makes no paid API calls
and does not download language data. Korean legend text is not recognized by
this English-only experiment. `local-ocr.mjs` does not import the product OCR
parser. Dependencies are isolated in the experiment's existing `.venv`; no
product dependency files were changed.

Private input files and cached audit results are intentionally absent from Git.
Local inputs are grouped by venue: `input/<venue>/<hall>/<file>`, where `acc`
holds ACC theatres 1-3 (`theatre-1`, `theatre-2`, `theatre-3`, the folders the
scripts read) and `ntok` holds National Theater of Korea plans: the two
`dalorum` vector PDFs are read by `extract_vector_seats.py`, and the
`haeorum` and `haneul` image PDFs by `ntok_raster.py`. The independent PDF/image commands below work with locally supplied inputs;
the comparison runner additionally requires the saved `output/acc-audit`
summary and per-PDF `seats.json` files. `audit_acc.py` and `write_acc_review.py`
preserve the earlier audit workflow, not the improved algorithm. If recreating
that earlier audit in a new local environment, its private `input/manifest.json`
must contain a `files` array with `source_path`, `copy_path`, `theatre`, `sha256`,
`source_mtime_ns`, and `expected_count_from_filename`; `copy_filename_seat_count`
is optional, and records whose `venue` is not `acc` are skipped. These values must describe the local files and verified metadata,
not guessed values. Run `audit_acc.py` and then `write_acc_review.py` only when
intentionally recreating that audit: they write to `output/acc-audit`.
Do not commit the manifest, source paths, cached audit, or generated images.

Individual runs:

```powershell
& $seatmapPython experiments/seatmap-pdf/extract_layout.py experiments/seatmap-pdf/input/acc/theatre-1/arena-944.pdf --output-dir experiments/seatmap-pdf/output/single-pdf
& $seatmapPython experiments/seatmap-pdf/image_baseline.py experiments/seatmap-pdf/input/acc/theatre-3/theatre-3-248.jpg --output-dir experiments/seatmap-pdf/output/single-image
```

The 2026-12-08 OCR-only result reads each plan into `output/ocr-zones/` and
checks it against the full Sonnet reading:

```powershell
& $seatmapPython experiments/seatmap-pdf/image_baseline.py experiments/seatmap-pdf/input/acc/theatre-2/theatre-2-512.jpg --output-dir experiments/seatmap-pdf/output/ocr-zones/theatre-2
& $seatmapPython experiments/seatmap-pdf/image_baseline.py experiments/seatmap-pdf/input/acc/theatre-3/theatre-3-248.jpg --output-dir experiments/seatmap-pdf/output/ocr-zones/theatre-3
& $seatmapPython experiments/seatmap-pdf/check_seatmap.py --output-dir experiments/seatmap-pdf/output/ocr-zones --source ocr --compare "$PWD/experiments/seatmap-pdf/output/phase-abc/api-sonnet-high-cells" --expect theatre-2:total=506 --expect theatre-2:OP=40 --expect theatre-3:total=244 --inject 300 --name structure-check-ocr
```

The original 2026-10-20 PDF baseline (`extract_seats.py`, kept unchanged)
writes a JSON and a review PNG per PDF and exits with code 2 when seats are
unmatched, duplicated or do not match the printed total:

```powershell
python -m pip install -r experiments/seatmap-pdf/requirements.txt
python experiments/seatmap-pdf/extract_seats.py "C:\path\to\프로시니엄형 - 608석(기본).pdf" --output-dir experiments/seatmap-pdf/output
```

## Results and interpretation

| PDF | Before matched / unmatched | After matched / unmatched |
| --- | ---: | ---: |
| arena-944 | 608 / 336 | 944 / 0 |
| thrust-832 | 608 / 224 | 832 / 0 |
| road-560 | 0 / 560 | 560 / 0 |
| proscenium-608 | 608 / 0 | 608 / 0 |
| split-large-384 | 384 / 0 | 384 / 0 |
| split-small-224 | 224 / 0 | 224 / 0 |
| split-small-208 | 208 / 0 | 208 / 0 |

All previous assignments retain their block/row/number IDs and rounded text
centers. Counts, identity uniqueness and agreement with the printed total are
automatic integrity checks. They do not prove that a token names the correct
physical seat. The original `extract_seats.py`, its tests and `acc-audit` output
remain unchanged. Use `extract_layout.py` for the improved baseline.

| Image | Gray shape candidates | Accepted number OCR | Assigned identity candidates | Unmatched shapes | Blue regions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Theatre 2 | 506 | 465 | 366 | 140 | 6 |
| Theatre 3 | 244 | 220 | 202 | 42 | 2 |

Both source JPEGs are CMYK, width 1754 px; heights are 2550 and 2480 px.
Derived RGB copies are saved alongside results. Theatre 2's printed legend
separates 466 regular, 40 orchestra-pit and 6 wheelchair seats. Gray shape
candidates include the orchestra-pit seats; they are not all regular-sale seats.
Theatre 3's legend separates 244 regular seats and 4 wheelchair spaces (248
total). Its two connected blue regions are **not** two wheelchair seats, nor
are they split into four objects using the legend count. Accessibility-region
seat counts remain unknown.

## Algorithms and observed failures

`extract_layout.connected_rules` groups touching thin PDF vector rules. A block
label's text direction determines whether to search an adjacent horizontal or
vertical boundary. The boundary's span clips its connected region. This allows
side labels on K–N and road blocks, and below-grid labels on arena O/P. It also
separates C/D in the 208-seat plan, where lower boundaries connect across an
intentional gap. The method does not depend on filenames, hardcoded venue
coordinates, block totals or expected number sequences. It leaves conflicting
regions, missing boundaries and duplicate identities unresolved.

The supported geometry is axis-aligned boundaries with horizontal or 90-degree
labels. Arbitrarily slanted text/grids, broken or overly connected vectors and
irregular shared borders need more work. A bounded border-only fallback retains
the old synthetic top-rule contract; it is weaker evidence than a closed grid
and is recorded separately. PDF positions describe text, not seat-shape centers.

`image_baseline.detect_shapes` thresholds neutral midtone pixels, extracts outer
OpenCV contours and estimates the modal square size. This suits these uniformly
gray cells and avoids OCR-dependent shape detection. It will need changes for
colored, circular, touching or low-contrast seats. Pale row markers and saturated
blue regions are detected separately. Thin stage outlines are rejected by region
size and fill ratio.

Numbers are cropped, contrast-inverted and enlarged in mosaics. Sparse OCR
handles many two-digit numbers, but skips some single characters; uncertain tiles
are retried with single-line or single-character segmentation. The number retry
reads each glyph resized to a fixed height (`NUMBER_RETRY_HEIGHT`, 18 px), not
the enlarged one: at three times its printed size (57 px) a single `6` or `9`
standing alone returned no text at all. A target height keeps this independent
of the plan's resolution. `--retry-height 0` retries numbers on the enlarged tile, as the first run did.

The plan's digit height is measured and saved as
`parameters.number_retry.plan_glyph_height_px`. Copies of the two plans resized
to 0.95-3 times (digits 18-57 px) read all 750 numbers. Of seven copies resized
to 0.5-0.9 times (10-17 px), five returned wrong numbers at an accepted
confidence, in 1 to 20 cells each. A plan with digits under
`MIN_NUMBER_GLYPH_HEIGHT` (18 px) therefore gets a
`number_glyphs_below_verified_height` entry in `summary.warnings` and a line on
stderr; its numbers are still written and need a full check. Resized copies are
not real scans, so the limit is a lower bound on caution, not a guarantee above
it.

Row letters (16 px on these plans) are retried twice: on the enlarged tile, then
at `LETTER_RETRY_HEIGHT` (18 px). The second retry reads Theatre 2's last row
`R`, which returned nothing enlarged; it comes second because `C`, `F`, `M` and
`P` lost confidence when read only at the smaller size. `--letter-retry-height
0` turns it off. OCR still returns nothing for `I` and no single letter for
`O`. Full-page OCR merges neighboring digits into long strings. Its valid BOX
labels can still locate the two side columns; it cannot read Theatre 2's `OP`
label, which it merges with the pit's row numbers.

Row assignment requires two agreeing row markers. A marker line that OCR did not
read is named only when the lines directly above and below it were read on both
sides, are two letters apart (`H ? J`), and sit within one row pitch: the middle
letter is then the only one that fits. A first or last row, two unread rows in a
run, and a row across a section gap stay unread. Such seats carry
`row_source: inferred_between_rows` (`ocr` otherwise), the marker keeps its OCR
text beside `inferred_text`, the overlay draws them in teal, and the summary
counts them as `identities_with_inferred_row`. `--no-row-inference` turns the
rule off; with both row options off the output matches the earlier runs. On the
two plans the rule names rows `I` and `O` (55 seats), all in agreement with the
full model reading. It is not checked on a plan that skips letters or restarts
them in another section.

Before the inference, `guard_row_order` checks the row letters read on both
sides of a line. Within a section (marker lines no more than 1.8 cell widths
apart; a larger gap, such as the step to another floor, starts a new section)
the letters must run alphabetically down the page, in either direction.
Skipped letters keep the order. A letter that is not certainly in place on the
longest ordered run is rejected: one out of place, or both of two letters that
could swap. A rejected marker keeps its OCR text and gets `order_rejected`; its
seats abstain with reason `row_letter_out_of_order` unless the inference names
the line from its neighbors, in which case they carry `row_source:
inferred_between_rows`. The summary lists the rejected letters in
`row_letters_rejected_by_order`. `--no-row-order-guard` turns it off. The guard
sees only order: a misread that still fits, such as the last row read as a
later letter, passes, as does a misread in a one-line section.

Theatre 2's orchestra pit is marked in mint, not pale blue: a large disc reads
`OP`, and two row discs on the left of the rows only read `1` and `2`.
`detect_tinted_marks` finds light tinted discs that the pale-blue row-marker
mask misses (row size or 1.3-2.5 cell widths), and their text is read as kind
`labels` (letters, digits and `-`) twice: enlarged, and from the same glyphs
resized to `MARK_CHECK_HEIGHT` (18 px). A mark counts only when the enlarged
read reaches confidence 60 and the resized read spells the same text; the
resized `OP` scores below 60 but spells it right. `zone_mark_rows` gives the
zone disc the row discs of the same tint right beside it; all of them must be
read and run in order, or the zone abstains. Each row disc names the run of
touching cells on its line that leads away from the zone disc and stops at the
first gap. `zone_identities` then requires the numbers along each run to be
strictly ordered (`zone_row_sequence_broken` otherwise) and refuses a cell
that a row letter or BOX column also claims (`conflicting_zone_and_row`). Such
seats carry `row_source: zone_mark` and `seat_id` `OP:1-5`; the summary counts
them as `identities_from_zone_marks`. `--no-zone-marks` turns this off. With
`--no-zone-marks --no-row-order-guard` both plans give the same seat IDs as
the 2026-11-27 run. The rule was built from this one pit and has not been
checked on another plan.

BOX assignment follows a
contiguous vertical column and stops at a large gap: an early prototype incorrectly
extended BOX columns into the second floor; a regression test now covers this.
Low-confidence OCR, conflicting rows and duplicate identities abstain. A gap is only a review hint: aisles and
deliberately removed seats can look like missing detections. No gap candidates
were found with the current conservative one-cell-gap thresholds; that is not
evidence of perfect detection recall.

## PDF block overlays

For a whole-layout check of PDF block assignment, render one image per layout
from the saved `theatre-1/<layout>/seats.json` results. The original PDFs are
opened read-only; images go to `output/phase-abc/block-overlays/`:

```powershell
& $seatmapPython experiments/seatmap-pdf/render_block_overlay.py
```

Each seat text box is filled with its assigned block's color and each block
region is outlined in the same color; unmatched seats get a thick red outline.
A reviewer checks that no box contains a seat of another color. This covers
block assignment only, not seat text reading or physical seat positions.

## Vector plans with glyph-outline labels (NTOK Dalorum)

The NTOK Dalorum PDFs are AutoCAD exports. Each seat is a chair drawn with
separate stroked lines and curves, and its label (row letter + number, such as
`C12`) is drawn as filled glyph outlines, not text. Only the 20 box seat
numbers on floor 2 are real text. Local OCR on rendered labels gave
high-confidence wrong answers in the survey, so this route reads no characters:
a person names each glyph shape once, and every label is composed from those
names.

Step 1 extracts seats and glyph classes from one or more plans. Glyphs of all
plans given in one run are clustered together, so one naming covers the venue:

```powershell
& $seatmapPython experiments/seatmap-pdf/extract_vector_seats.py experiments/seatmap-pdf/input/ntok/dalorum/dalorum-1f-350.pdf experiments/seatmap-pdf/input/ntok/dalorum/dalorum-2f-142.pdf --output-dir experiments/seatmap-pdf/output/ntok-vector/dalorum
```

- Seats: stroked paths whose endpoints touch (0.5 pt) are joined into
  components. Closed components are grouped by their sorted segment lengths
  (rotation invariant, 1 pt tolerance). A group with at least five copies, at
  least half of which enclose a glyph or text label, is a seat shape; all its
  copies become seats, including any without a label. The seat center is the
  outline's area centroid. `facing_deg` points away from the cushion's longest
  curve, its rear edge in these chair blocks (counter-clockwise from page
  right, page up = 90).
- Labels: a filled glyph or text span belongs to the smallest seat outline
  that contains its center. Glyphs are read left to right; the order is
  marked ambiguous (`not_one_line`, `horizontal_overlap`) when glyphs do not
  share a line or overlap by more than 30% of the narrower one. Glyphs outside
  every seat form free label groups, and text-numbered seats are grouped by
  proximity into `T1`, `T2`, ... (left to right).
- Glyph classes: each glyph is rasterized with its box scaled to fill 30 of 32
  px on the longer side (even-odd fill, 4x supersampled). The distance between
  two glyphs is 1 − soft IoU of the rasters, and 1 when their width/height
  ratios differ by more than a factor of 1.16 (0.15 in log). Complete-linkage clustering joins glyphs only while
  every pair in a class stays within `--threshold` (default 0.10), so a class
  never grows by chaining. Rotation is not normalized: 6/9 and M/W must stay
  apart. Splitting one character into several classes only costs extra names;
  merging two characters would make every member wrong, so the default
  favors splitting.
- No repeated seat shape enclosing labels: the script prints a JSON error and
  exits with code 2 before writing anything. The Haeorum and Haneul image PDFs
  and the seven ACC theatre-1 PDFs all stop here.

Outputs in the output folder:

| File | Content |
| --- | --- |
| `<plan>.vector-seats.json`, `.csv` | Seats with center, outline, facing, label source, glyph class sequence, order issue, text and text group; free label groups and free text |
| `<plan>.overlay.png` | Seat outlines (green; orange text-numbered; red unlabeled), label boxes (blue; magenta ambiguous order), free label groups (purple), text groups (orange) |
| `glyph-sheet.png` | One row per class: id, count, eight spread-out members and two members in context with the glyph boxed |
| `glyph-members.png` | Every member of every class, to confirm that no class mixes two characters |
| `glyph-classes.json` | Class sizes, the largest distance inside each class and the nearest member of another class (1 means no other class within the aspect gate) |
| `glyph-names.csv` | Template: `class_id`, `count`, `distinct_shapes`, `plans`, `example`, the two distances, and empty `name`, `suggested`, `agent_guess_unverified` |
| `zone-names.csv` | Template for text-numbered groups (`T1`, `T2`) with an empty `name` |

Re-running never overwrites an existing `glyph-names.csv` or
`zone-names.csv`. `suggested` stays empty: no reference font for this CAD font
is available locally, and a common font would suggest wrong names for its
unusual glyphs (`I` is a solid bar). `agent_guess_unverified` is for a reading
by an agent looking at the sheet. Step 2 reads neither column.

**What the person does.** Open `glyph-sheet.png` and `glyph-members.png`,
check that each class holds one character, and write it in `name` (blank or
`?` when unsure; a class that mixes characters is left unnamed and reported,
then re-extracted with a lower `--threshold`). Name the two box groups in
`zone-names.csv` from the overlay. Name the classes before opening any
agent reading, so the names stay independent.

Step 2 composes labels and runs the structure check:

```powershell
& $seatmapPython experiments/seatmap-pdf/apply_glyph_names.py experiments/seatmap-pdf/output/ntok-vector/dalorum --expect dalorum-1f-350:total=350 --expect dalorum-2f-142:main=142
```

- A seat abstains with a reason code instead of guessing: `no_label`,
  `mixed_label_sources`, `order_ambiguous`, `unnamed_class`,
  `label_pattern_mismatch` (glyph labels must be row letters + a number without
  a leading zero; text labels a bare number) or `zone_unnamed`.
- Glyph labels print row and number but no zone; numbers run on across the
  blocks of a row. Their zone is recorded as `main`, the placeholder
  `check_seatmap.py` uses for lettered rows. Text-numbered seats take their
  group's zone name and no row.
- The structure check is `check_seatmap.check`, unchanged. It assumes straight
  rows, so each seat gets coordinates in which its row is straight: main seats
  use polar coordinates around the least-squares point that all seats face
  (arc length along, distance across); a text group uses its own principal
  axis (vertical for zones named `BOX*`, as `check_seatmap.py` expects).
  Abstained seats count as unread.
- The file-name numbers are nominal counts: 350 for floor 1, and 142 for the
  lettered seats of floor 2 (the 20 box seats are not in it), hence `main=142`.
- `--inject N` plants N single-seat errors with `check_seatmap.measure`.
  `--misname` renames each named class, one at a time, to every other letter
  (or digit) and counts the renamings that add a severe flag, an abstention or
  a count mismatch: the error a person naming classes could make.
- Outputs: `<plan>.labels.json` and `.csv` (label or abstention, zone, row,
  number and flags per seat; rows; summary) and `<plan>.labels.overlay.png`,
  which writes each composed label under the printed one (blue; red when
  flagged) or the abstention code in red. Comparing the two on every seat is
  the full visual check; it is done while seeing the output, so a fair
  accuracy figure still needs a separate blind sample.
- `--names`, `--zones` and `--name` select other names files and the output
  infix, e.g. for an exercise run with an agent's unverified reading.

## NTOK API runs (Haeorum, Haneul numbers; Dalorum labels)

The preregistered plan, budget and every run's arguments are in
[`api-experiment-plan-ntok.md`](api-experiment-plan-ntok.md); results are in
the report's 2026-12-09 sections. All runs use `claude_preread.py` with
`--cells` (see "Claude API runs" below) and write to the ignored
`output/ntok-api/<plan>/<run>/`. The NTOK plans have no human labels yet, so
the scorers report agreement between readers, never accuracy, until the
blind sheets below are labeled.

| Script | Purpose |
| --- | --- |
| `ntok_raster.py` | Extracts the JPEG inside the Haeorum or Haneul PDF, finds the white number cells (Haeorum also its blue wheelchair icons and row segments by position), and with `--ocr` reads every cell with the unchanged `local-ocr.mjs`. Writes `cells.json`, overlays and `ocr-readings.json` |
| `make_ntok_items.py` | Draws the reader images (whole page with corner marks, crop with a red rectangle) and writes the item lists (`items-n1.json`, `items-n4.json`, the 150-cell sample, the N5 scaled copies; `--n10` the 36-px Haneul crops) and the blind sheets |
| `score_ntok_readings.py` | `all`: number agreement between runs and with local OCR, the row-segment structure check, and which side the check flags where two readers differ; writes `output/ntok-api/scores.json`. `human`: right / wrong / abstained per reader against a blind result file |
| `make_label_items.py` | Draws one item per Dalorum seat label (page and crop rendered from the vector PDF) into `output/ntok-api/dalorum/label-items.json` |
| `score_label_readings.py` | Turns each Dalorum reading into one label string and measures glyph-class consistency, agreement with an unverified names file, the fields the label was carried in, and with `--compare-with` agreement with another run. Writes model-suggested names to `glyph-names.model-suggested.csv`, never to the owner's `glyph-names.csv` |

```powershell
& $seatmapPython experiments/seatmap-pdf/ntok_raster.py haeorum --ocr
& $seatmapPython experiments/seatmap-pdf/ntok_raster.py haneul --ocr
& $seatmapPython experiments/seatmap-pdf/make_ntok_items.py haeorum
& $seatmapPython experiments/seatmap-pdf/make_ntok_items.py haneul
& $seatmapPython experiments/seatmap-pdf/make_label_items.py
# plan / submit / collect per run: see api-experiment-plan-ntok.md
& $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py all
```

`--max-cost` compares the limit with the `plan` upper estimate only (output
tokens assumed with `--assume-output-tokens`). In the 2026-12-09 runs output
was 1.0-6.9 times the 150 tokens per item the budget assumed, and four runs
cost more than their `--max-cost`. Check actual cost at each `collect`.

**Labeling the blind sheets.** Open `output/ntok-api/haeorum/blind-review.html`
(60 cells) or `output/ntok-api/haneul/blind-review.html` (40 cells) in a
browser. The page shows the cell's crop and plan context, never a model or OCR
answer. Record seat or not, zone, row and number, then use "결과 저장" to
download `<plan>-blind-review-result.json` and put it in the same folder.
Score every run and local OCR against it (number and seat call only):

```powershell
& $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py human --plan haeorum --labels experiments/seatmap-pdf/output/ntok-api/haeorum/haeorum-blind-review-result.json
& $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py human --plan haneul --labels experiments/seatmap-pdf/output/ntok-api/haneul/haneul-blind-review-result.json
```

For Dalorum, name the glyph classes first (see the vector-plan section above)
without opening any `glyph-names.model-suggested.csv`, compare afterwards, then
run `apply_glyph_names.py`. A Dalorum blind sample has not been built yet.

## JPEG reading comparison

Blind labels come first so they can score both readers. This page draws a
seeded random subset of the JPEG review samples and hides every prediction:

```powershell
& $seatmapPython experiments/seatmap-pdf/make_blind_review.py --count 30
```

Save the page's JSON as `output/phase-abc/blind-review-result.json`. To split
the samples for model readers and render one prompt per part from
`prompts/seat-reader.md` (seed 7, ten parts, as in the 2026-11-14 run):

```powershell
& $seatmapPython experiments/seatmap-pdf/make_preread_manifests.py
```

Model readings go in `output/phase-abc/subagent-preread/result-*.json`, one array per
file with `sample_id`, `is_seat`, `zone`, `row`, `number`, `confidence` and
`note`. Then score both readers on the blind labels and build the queue:

```powershell
& $seatmapPython experiments/seatmap-pdf/compare_readings.py
& $seatmapPython experiments/seatmap-pdf/make_queue_review.py --model-only 20
```

To compare other readers on only the human-confirmed items, list their sample
IDs in a text file, pass it with `--only` and a separate `--dest` per reader,
then score each reader folder:

```powershell
& $seatmapPython experiments/seatmap-pdf/make_preread_manifests.py --only experiments/seatmap-pdf/output/phase-abc/labelled-ids.txt --parts 4 --dest experiments/seatmap-pdf/output/phase-abc/subagent-sonnet
& $seatmapPython experiments/seatmap-pdf/score_readers.py opus=subagent-preread sonnet=subagent-sonnet
```

`score_readers.py` reports blind labels as the primary score and queue
verdicts separately, because queue verdicts were given with a model reading
visible. It rewrites `reader-scores.json` with only the readers passed, so pass
every reader you want to keep in that file.

`compare_readings.py` scores only blind-labeled items. Other items are routed
to the queue when the OCR and model readings differ, plus seeded spot checks of
agreements. The queue page shows both readings, so its verdicts confirm data
but are not accuracy measurements.

A second blind set skips the items already labeled and fixes how many items
come from each OCR sampling category, so rare cells such as BOX seats are
represented. The categories come from the OCR stratum, never from a reader's
answer. Use a new `--name` so the first set's files stay untouched:

```powershell
& $seatmapPython experiments/seatmap-pdf/make_blind_review.py --name blind2 --seed 20261115 --exclude experiments/seatmap-pdf/output/phase-abc/labelled-ids.txt --quota BOX-1=7 --quota BOX-2=7 --quota blue-region=1 --quota row_or_zone_unresolved=7 --quota number_ocr_uncertain=9 --quota main=9
& $seatmapPython experiments/seatmap-pdf/score_readers.py --blind blind-review-result.json --blind blind2-review-result.json opus=subagent-preread
```

Save that page's JSON as `output/phase-abc/blind2-review-result.json`. Each
blind set is scored separately because the sets were drawn differently.

### Claude API runs

`claude_preread.py` sends one request per item with
`prompts/seat-reader-api.md`, an explicit model and effort, adaptive thinking
and a JSON schema for the answer. It writes `result-01.json` into the run
folder, so `score_readers.py` can score it like a subagent folder. `plan`
needs no API key and sends nothing; it prints an upper cost estimate and saves
`request-preview.json`. A run folder is tied to its settings in `run.json`, so
another model or effort needs another `--name`.

```powershell
& $seatmapPython -m pip install -r experiments/seatmap-pdf/api-requirements.txt
& $seatmapPython experiments/seatmap-pdf/claude_preread.py plan --name api-opus-high --model opus --effort high --ids experiments/seatmap-pdf/output/phase-abc/blind2-review-samples.json
# With ANTHROPIC_API_KEY set: half price, usually finished within an hour.
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name api-opus-high --model opus --effort high --ids experiments/seatmap-pdf/output/phase-abc/blind2-review-samples.json
& $seatmapPython experiments/seatmap-pdf/claude_preread.py collect --name api-opus-high
& $seatmapPython experiments/seatmap-pdf/score_readers.py --blind blind-review-result.json --blind blind2-review-result.json opus-api=api-opus-high
```

`--ids` can be repeated to join several ID lists, and `--prompt` selects
another prompt file, such as the paraphrases used for the stability check.
The planned runs, the decision rule and the budget are fixed in
[`api-experiment-plan.md`](api-experiment-plan.md).

`run` sends the same requests directly instead of as a batch, skipping items
that already have an answer. `submit` and `run` refuse to send when the upper
estimate is above `--max-cost` (USD 10 by default). The estimate counts image
tokens with the documented 28×28-pixel patch rule and high-resolution limits,
and assumes a generous output length (`--assume-output-tokens`), so real costs
are usually lower; `collect` and `run` print the measured token usage. In the
2026-11 runs the input estimate came out about 9% low, while output averaged
about 40-120 tokens per item, far below the default assumption of 4,000.

### Full-map reading

`make_cell_items.py` prepares the same two images for every gray seat cell of
theatres 2 and 3 (750 cells), not only for the review samples. It draws them
with the review-sample code, reuses the saved images of cells that are already
samples, and writes `cell-items.json`. `--verify` redraws the reused cells and
fails unless every pixel matches. New images go to `output/phase-abc/
cell-contexts/` (about 1 MB each) and `cell-crops/`; delete `cell-contexts/`
after the run and rebuild it when needed.

`claude_preread.py --cells` reads that list instead of `--ids`. `submit`
splits a large list into several batches under the request-size limit and
`collect` waits until all of them have ended. The run folder plugs straight
into `score_readers.py` and `check_seatmap.py`:

```powershell
& $seatmapPython experiments/seatmap-pdf/make_cell_items.py --verify
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name api-sonnet-high-cells --model sonnet --effort high --cells experiments/seatmap-pdf/output/phase-abc/cell-items.json --assume-output-tokens 300 --max-cost 8
& $seatmapPython experiments/seatmap-pdf/claude_preread.py collect --name api-sonnet-high-cells
& $seatmapPython experiments/seatmap-pdf/check_seatmap.py --source api-sonnet-high-cells --source ocr --compare ocr --expect theatre-2:total=506 --expect theatre-2:OP=40 --expect theatre-3:total=244
```

### Structure check

`check_seatmap.py` flags readings that contradict the plan itself, so a
reviewer only needs to open the flagged cells of a full-map reading. It needs
no ground truth. Cell positions come from the CV shape detection in
`<theatre>/seats.json`; only gray seat cells are checked, not blue wheelchair
regions. Readings come from sources in priority order (a reading folder,
`ocr`, `labels`), and the checks are:

- no ID appears twice;
- numbers run in order along each row (or down each BOX column);
- touching cells differ by the row's usual step;
- each cell sits on its row's line;
- row letters run down the page;
- the seat count matches the legend, when `--expect` gives it;
- with `--compare ocr`, the OCR reading agrees wherever both readers answered.

For an unseen plan the primary source is a full model reading. `labels` holds
the experiment's human labels; in a review workflow the reviewer's corrections
take that place and are re-checked against the rest of the map. Leave it out
when measuring the checker, because labeled cells cannot raise flags.

`--inject N` plants N realistic single errors (look-alike digits, neighboring
numbers, neighboring row letters), one at a time, and reports how many raise a
structural flag on the planted cell:

```powershell
& $seatmapPython experiments/seatmap-pdf/check_seatmap.py --source api-sonnet-high-cells --expect theatre-2:total=506 --expect theatre-2:OP=40 --expect theatre-3:total=244 --inject 300
```

Before the full reading, the same measurement used the partial
`subagent-preread` reading filled in with `ocr`.

The legend counts are gray seat cells only: theatre 2 lists 466 regular and 40
OP seats, theatre 3 lists 244 regular seats; wheelchair seats are blue regions
and are not counted here. The report goes to
`output/phase-abc/structure-check.json` (`--name` changes the file stem).

### Resolution sweep

`resolution_sweep.py` resizes both plans by a list of factors, reads each copy
with the image baseline, and scores numbers and full identities against a
reference reading of the original plan, matched by cell position:

```powershell
& $seatmapPython experiments/seatmap-pdf/resolution_sweep.py
```

It prints one line per factor (digit height, warning, right/wrong/abstained)
and writes `output/resolution-sweep/summary.json`. The reference defaults to the
full Sonnet reading in `output/phase-abc/api-sonnet-high-cells`, which is not
ground truth, and a resized copy is not a real scan. `--factor` and `--theatre`
narrow the run; `--retry-height`, `--letter-retry-height`,
`--no-row-inference`, `--no-zone-marks` and `--no-row-order-guard` are passed
to the baseline. The 14 default factors took about five minutes on 2026-12-08.
That run went to `--output-dir experiments/seatmap-pdf/output/resolution-sweep-zones`,
leaving the 2026-11-27 summary in `output/resolution-sweep/`.

### Whole-map review page

`make_map_review.py` draws every detected cell on each plan, colored by the
same checks: red for flagged cells, amber dashed for unread cells, green for
reviewed cells and dark blue dashed for wheelchair regions. Clean cells are
left unmarked. The default list, “확인할 칸”, holds the flagged and unread cells
not yet reviewed, and the page opens the first flagged cell (or the first cell
in the list). A cell shows a zoomed view, its reading, its OCR reading and the
flag reasons. The form starts with the current reading, so “저장하고 다음 칸”
(or Enter) confirms it as is or saves a correction. `n` and `p` step through
the current list, top to bottom and left to right, and wrap around at the
ends. They are ignored while typing in a form field.

```powershell
& $seatmapPython experiments/seatmap-pdf/make_map_review.py --source api-sonnet-high-cells --source ocr --compare ocr --expect theatre-2:total=506 --expect theatre-2:OP=40 --expect theatre-3:total=244
```

Open `output/phase-abc/map-review.html`. The page keeps reviews in browser
storage and saves them with “결과 파일로 저장” as `map-review-result.json`. Place the
file in `output/phase-abc/` and pass it first to re-check the corrected map:

```powershell
& $seatmapPython experiments/seatmap-pdf/check_seatmap.py --source map-review-result.json --source api-sonnet-high-cells --source ocr --compare ocr
```

The page does not re-run the checks itself.

## Manual review

To refresh only the review screen and PDF/JPEG context images from existing results
and the original local PDFs (read-only),
without rewriting review JSON, evaluations or seat crops:

```powershell
& $seatmapPython experiments/seatmap-pdf/run_experiment.py --review-only
```

The seat enlargement's red rectangle extends beyond the candidate bbox by
`SEAT_HIGHLIGHT_PADDING` in `run_experiment.py`: 1.5 PDF points (3 rendered pixels
at scale 2) or 3 JPEG pixels on each side. Crop size, origin and position mapping
are unchanged. To update existing seat crops alone, preserving context images
and all review/evaluation JSON:

```powershell
& $seatmapPython experiments/seatmap-pdf/run_experiment.py --crops-only
```

PDF samples retain the seat enlargement and add a block context image. Its bounds
include the predicted region's `bbox_pt`, the complete `label_bbox_pt` and the
selected seat, with proportional space for nearby boundaries. This includes side
and rear labels regardless of text direction. Blue outlines show predicted block
extents; thin orange corners outside the source vector cell locate the selected seat
candidate without covering source ink. If no enclosing cell is found, the marker
is omitted with a notice. Neither mark
confirms correctness. Open the image at full size to inspect it; position clicks
still belong to the original seat crop. Missing predicted regions use the full
page. JPEG samples add a full-plan image from the saved RGB copy, preserving
row labels, BOX columns and floor divisions. Orange exterior corners locate the
selected candidate without covering source ink. Open at full size to read labels.
Predicted zones and rows are explicitly unverified; no inferred zone boundary or
floor assignment is added. Blue regions remain region candidates, not individual
seats. Seat crops, position annotation and the exported JSON schema are unchanged.

Open `output/phase-abc/report.html` for comparison tables and full overlays, then
`output/phase-abc/review.html` for annotated crops. JSON, CSV, raw OCR and RGB
working images live in the respective output subfolders. Overlay colors:
green assigned candidate; red unresolved; magenta duplicate identity; blue
accessibility region; orange possible missing shape. Green is not ground truth.

The 550 deterministic samples (341 PDF, 209 JPEG) include each PDF block's
extrema, corners and center; image row-band extrema, unresolved OCR strata, BOX
columns and every blue region. These are purposefully selected, not an unbiased
random sample. Review the full image too: candidate-only crops cannot reveal all
missed seats. This shape/position review was never completed: the PDF samples
were replaced by the full block overlays, and 106 JPEG samples were labeled
through the blind and queue pages instead.

For each sample, mark shape correctness (JPEG square candidates only), text
correctness and block/row/number correctness separately. Click the intended
center to record position error; PDF text anchors use page points and JPEG shape
anchors use pixels. Enter corrected block/row/number/text or notes when needed.
Use `uncertain` when the source is insufficient. Export the review JSON and keep
it inside ignored `output/`; the page does not autosave. Import an exported file
to resume. Regenerating reports resets the template, never the separately exported
review file.

```powershell
& $seatmapPython experiments/seatmap-pdf/evaluate_review.py experiments/seatmap-pdf/output/phase-abc/review-completed.json --output experiments/seatmap-pdf/output/phase-abc/review-evaluation.json
```

Evaluation reports applicable reviewed denominators, wrong automatic matches,
unmatched samples, correction IDs and position errors separately by document
and unit. Pending and uncertain samples do not become failures or successes.
Record independently observed missed objects with document, kind, center, unit
and notes in the review page. Full recall still needs a complete independent
inventory of a defined region; this tool does not estimate it from printed totals.

## Small learning exercises

1. Change the relative thresholds in `image_baseline.gap_candidates`. Add a test
   with a deliberate aisle and a one-seat hole. Explain why increasing sensitivity
   also raises false missing-seat alarms; keep `is_seat` false.
2. Extend `test_layout.GeometryTests.test_conflicting_labels_abstain` with a rotated
   competing label. Inspect how boundary contact and label direction interact.
   A safe test should accept abstention instead of rewarding a guessed block.

## Scope and validation

The original recorded run passed 24 synthetic/contract/evaluation tests.
On 2026-10-26, all 33 local tests passed, including the nine additional
review-context tests. On 2026-11-20, all 69 Python tests passed; on
2026-12-08, all 104, and all 129 after adding the vector-plan scripts. On
2026-12-09, all 176 passed after adding the NTOK API scripts (`ntok_raster.py`,
`make_ntok_items.py`, `score_ntok_readings.py`, `make_label_items.py`,
`score_label_readings.py`); their tests use synthetic fixtures only. Actual
seven-plan comparison checks
that all previous IDs and text centers survive. Image overlays were inspected
for unresolved glyphs, BOX/floor separation and blue-region handling; this is
qualitative diagnosis, not completed ground-truth annotation.
The local review page also passed a headless browser smoke test covering sample
loading, applicable fields, navigation persistence, JSON export/import and crop
loading. Synthetic smoke-test edits were isolated from the pending review data.

The experiment code and sanitized reports are integrated into `main` under
`experiments/seatmap-pdf`, preserving the original experiment commits. Run the
commands above from the main repository folder; a separate worktree is not
required. Source PDF/JPEG files and prior outputs remain local and ignored.
See [the experiment report](experiment-report.md) for the original baseline
and follow-up results.
No pixel-to-meter conversion or physical venue scale is inferred.
