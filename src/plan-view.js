// Zoomable view of a show's original seat plan picture for the operator
// studio (Figma "01 공간 · 원본 도면 확대" 64:140 and the dialog 64:670).
// Framework-free; the page imports ./plan-view.css itself, so this module has
// no CSS import and its math and upload checks run in Node tests.

// Must match the server (server/repository.mjs setPlanImage).
export const PLAN_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const PLAN_IMAGE_MAX_BYTES = 6 * 1024 * 1024;
export const PLAN_IMAGE_MAX_SIDE = 20000;
export const PLAN_NAME_MAX = 120;

// 100% is the picture fitted to the view, not its pixel size.
export const ZOOM_STEPS = [1, 1.5, 2, 3, 4];
export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS.at(-1);
const EPSILON = 1e-3;

export const COPY = {
  loading: '원본 도면을 불러오는 중이에요',
  error: '원본 도면을 불러오지 못했어요. 새로 고침해 보세요.',
  panHint: '끌어서 옮길 수 있어요',
  keys: '+ 키로 확대, - 키로 축소, 0 키로 맞춤, 화살표 키로 옮길 수 있어요.',
  zoomGroup: '도면 확대',
  zoomOut: '축소',
  zoomIn: '확대',
  fit: '화면에 맞춤',
  viewSuffix: '확대 보기',
};

// ---- pure view math (box coordinates are CSS pixels inside the view) --------

export const clampZoom = zoom => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
export const isFitted = zoom => zoom <= MIN_ZOOM + EPSILON;
export const zoomLabel = zoom => `${Math.round(zoom * 100)}%`;

// The picture's size at 100%: as large as fits inside the box less `margin`
// on every side, aspect ratio kept (small pictures are enlarged too).
export function fitSize(natural, box, margin = 0) {
  const width = box.width - 2 * margin, height = box.height - 2 * margin;
  if (!(natural.width > 0 && natural.height > 0 && width > 0 && height > 0)) return {width: 0, height: 0, scale: 0};
  const scale = Math.min(width / natural.width, height / natural.height);
  return {width: natural.width * scale, height: natural.height * scale, scale};
}

// Where the picture's top-left corner may sit: centered on an axis where the
// picture is smaller than the box, otherwise covering the box edge to edge,
// so it can never be dragged out of view.
export function clampOffset(offset, size, box) {
  const axis = (value, length, room) => length <= room ? (room - length) / 2 : Math.min(0, Math.max(room - length, value));
  return {x: axis(offset.x, size.width, box.width), y: axis(offset.y, size.height, box.height)};
}

const scaled = (base, zoom) => ({width: base.width * zoom, height: base.height * zoom});

// Zooms to `zoom` (clamped) keeping the picture point under `point` in place.
export function zoomAt(view, zoom, point, base, box) {
  const next = clampZoom(zoom), ratio = next / view.zoom;
  const offset = {x: point.x - (point.x - view.offset.x) * ratio, y: point.y - (point.y - view.offset.y) * ratio};
  return {zoom: next, offset: clampOffset(offset, scaled(base, next), box)};
}

export const fitView = (base, box) => ({zoom: MIN_ZOOM, offset: clampOffset({x: 0, y: 0}, base, box)});

export function panBy(view, delta, base, box) {
  return {zoom: view.zoom, offset: clampOffset({x: view.offset.x + delta.x, y: view.offset.y + delta.y}, scaled(base, view.zoom), box)};
}

// The next button step up (direction > 0) or down from any zoom, so a wheel
// zoom of 170% steps to 200% or 150%.
export function stepZoom(zoom, direction) {
  if (direction > 0) return ZOOM_STEPS.find(step => step > zoom + EPSILON) ?? MAX_ZOOM;
  return ZOOM_STEPS.findLast(step => step < zoom - EPSILON) ?? MIN_ZOOM;
}

// Wheel zoom is continuous: one mouse notch (100 px) is about ×1.22.
export function wheelZoom(zoom, deltaY, deltaMode = 0) {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  const next = clampZoom(zoom * Math.exp(-pixels * 0.002));
  return isFitted(next) ? MIN_ZOOM : next;
}

// After the view is resized, keeps the picture point at the view's center
// there (at 100% this simply fits again).
export function resizeView(view, oldBase, oldBox, base, box) {
  if (!(oldBase.width > 0 && oldBase.height > 0) || isFitted(view.zoom)) return {zoom: isFitted(view.zoom) ? MIN_ZOOM : view.zoom, offset: clampOffset({x: 0, y: 0}, scaled(base, view.zoom), box)};
  const fx = (oldBox.width / 2 - view.offset.x) / (oldBase.width * view.zoom), fy = (oldBox.height / 2 - view.offset.y) / (oldBase.height * view.zoom);
  const size = scaled(base, view.zoom);
  return {zoom: view.zoom, offset: clampOffset({x: box.width / 2 - fx * size.width, y: box.height / 2 - fy * size.height}, size, box)};
}

// ---- revisions --------------------------------------------------------------

// Whether a server version of a show changes what the operator edits (model,
// name, session) compared with the version the draft started from. Revisions
// that only add photos, reviews or publications, or set or remove the seat
// plan picture, change none of these and are never edit conflicts.
// `base` holds the draft's starting point: {model: JSON string, name, session}.
export function editsChanged(event, base) {
  return JSON.stringify(event.model) !== base.model || event.name !== base.name || (event.sessionLabel || '') !== base.session;
}

// ---- upload payload ---------------------------------------------------------

// The picture type from its first bytes (the file name and its type can lie).
export function imageKind(bytes) {
  const b = bytes, ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b.length < 16) return null;
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG' && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const megabytes = bytes => `${Math.ceil(bytes / 1024 / 1024 * 10) / 10}MB`;

// A display name the server accepts: no control characters, at most
// PLAN_NAME_MAX characters, keeping the extension when it has to be cut.
export function planName(name) {
  const clean = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim() || '원본 도면';
  if (clean.length <= PLAN_NAME_MAX) return clean;
  const extension = /\.[A-Za-z0-9]{1,5}$/.exec(clean)?.[0] ?? '';
  return clean.slice(0, PLAN_NAME_MAX - extension.length).trimEnd() + extension;
}

function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

async function measureImage(file) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    try { return {width: bitmap.width, height: bitmap.height}; } finally { bitmap.close(); }
  }
  const url = URL.createObjectURL(file);
  try { const image = new Image(); image.src = url; await image.decode(); return {width: image.naturalWidth, height: image.naturalHeight}; } finally { URL.revokeObjectURL(url); }
}

// Turns a chosen File into the PUT /api/v1/events/:id/plan-image body
// (expectedRevision is added by the caller). The bytes are sent unchanged:
// re-encoding would blur the small seat numbers. Throws an Error whose
// message is shown to the operator.
export async function readPlanFile(file, {measure = measureImage} = {}) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new Error('올릴 그림 파일을 골라 주세요.');
  if (file.size > PLAN_IMAGE_MAX_BYTES) throw new Error(`원본 도면은 ${megabytes(PLAN_IMAGE_MAX_BYTES)}까지 올릴 수 있어요. 고른 그림은 ${megabytes(file.size)}예요.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = imageKind(bytes);
  if (!mime) throw new Error('PNG, JPG, WebP 그림만 올릴 수 있어요.');
  let size;
  try { size = await measure(file); } catch { throw new Error('그림을 열지 못했어요. 파일이 손상되지 않았는지 확인해 주세요.'); }
  const {width, height} = size ?? {};
  if (!(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0)) throw new Error('그림을 열지 못했어요. 파일이 손상되지 않았는지 확인해 주세요.');
  if (width > PLAN_IMAGE_MAX_SIDE || height > PLAN_IMAGE_MAX_SIDE) throw new Error(`가로세로 ${PLAN_IMAGE_MAX_SIDE}픽셀 이하 그림만 올릴 수 있어요.`);
  return {dataUrl: `data:${mime};base64,${base64(bytes)}`, name: planName(file.name), width, height};
}

// ---- view component ---------------------------------------------------------

let instances = 0;

// Mounts the view into `container`, filling it (give the container a size).
// `src` may be null and set later; `inset` is the controls' distance from the
// edges (12 in the seat-map panel, 16 in the dialog); `margin` keeps space
// around the fitted picture.
export function createPlanView(container, {src = null, alt = '원본 도면', margin = 0, inset} = {}) {
  const doc = container.ownerDocument, id = `plan-view-${++instances}`;
  const root = doc.createElement('div');
  root.className = 'plan-view';
  root.dataset.state = 'empty';
  if (inset !== undefined) root.style.setProperty('--plan-view-inset', `${inset}px`);
  root.innerHTML = `
    <div class="plan-view__viewport" tabindex="0" role="group" aria-describedby="${id}-keys">
      <p class="plan-view__status" role="status" hidden></p>
    </div>
    <span class="plan-view__sr" id="${id}-keys"></span>
    <p class="plan-view__hint" aria-hidden="true" hidden></p>
    <div class="plan-view__controls" role="group" hidden>
      <button type="button" class="plan-view__button" data-action="out">−</button>
      <span class="plan-view__level" aria-live="polite">100%</span>
      <button type="button" class="plan-view__button" data-action="in">+</button>
      <button type="button" class="plan-view__button" data-action="fit">맞춤</button>
    </div>`;
  const $ = selector => root.querySelector(selector);
  const viewport = $('.plan-view__viewport'), status = $('.plan-view__status'), hint = $('.plan-view__hint'), controls = $('.plan-view__controls'), level = $('.plan-view__level');
  const buttons = {out: $('[data-action="out"]'), in: $('[data-action="in"]'), fit: $('[data-action="fit"]')};
  $('.plan-view__sr').textContent = COPY.keys;
  hint.textContent = COPY.panHint;
  controls.setAttribute('aria-label', COPY.zoomGroup);
  buttons.out.setAttribute('aria-label', COPY.zoomOut);
  buttons.in.setAttribute('aria-label', COPY.zoomIn);
  buttons.fit.setAttribute('aria-label', COPY.fit);
  container.append(root);

  let image = null, natural = null, label = alt, token = 0, loadingTimer = 0, drag = null;
  let box = {width: 0, height: 0}, base = {width: 0, height: 0}, view = {zoom: MIN_ZOOM, offset: {x: 0, y: 0}};
  const loaded = () => root.dataset.state === 'ready';

  function measure() {
    const next = {width: viewport.clientWidth, height: viewport.clientHeight};
    const nextBase = natural ? fitSize(natural, next, margin) : {width: 0, height: 0};
    view = resizeView(view, base, box, nextBase, next);
    box = next; base = nextBase;
  }
  function render() {
    const ready = loaded() && base.width > 0;
    if (image && ready) {
      image.style.width = `${Math.round(base.width * view.zoom)}px`;
      image.style.height = `${Math.round(base.height * view.zoom)}px`;
      image.style.transform = `translate(${Math.round(view.offset.x)}px, ${Math.round(view.offset.y)}px)`;
    }
    const fitted = isFitted(view.zoom);
    level.textContent = zoomLabel(view.zoom);
    buttons.out.disabled = buttons.fit.disabled = !ready || fitted;
    buttons.in.disabled = !ready || view.zoom >= MAX_ZOOM - EPSILON;
    controls.hidden = !loaded();
    hint.hidden = !ready || fitted;
    root.toggleAttribute('data-zoomed', ready && !fitted);
    // A button that just became disabled would drop keyboard focus to the page.
    if (Object.values(buttons).includes(doc.activeElement) && doc.activeElement.disabled) viewport.focus({preventScroll: true});
  }
  const center = () => ({x: box.width / 2, y: box.height / 2});
  const zoomTo = (zoom, point = center()) => { if (!loaded() || !base.width) return; view = zoomAt(view, zoom, point, base, box); render(); };

  function setSource(next, nextAlt) {
    const mine = ++token;
    clearTimeout(loadingTimer);
    image?.remove(); image = null; natural = null; drag = null;
    root.removeAttribute('data-dragging');
    if (nextAlt) label = nextAlt;
    viewport.setAttribute('aria-label', `${label} ${COPY.viewSuffix}`);
    view = {zoom: MIN_ZOOM, offset: {x: 0, y: 0}}; base = {width: 0, height: 0};
    status.hidden = true; status.textContent = '';
    root.dataset.state = next ? 'loading' : 'empty';
    render();
    if (!next) return;
    // Cached pictures appear at once; the loading text shows only for slow ones.
    loadingTimer = setTimeout(() => { if (mine === token && root.dataset.state === 'loading') { status.textContent = COPY.loading; status.hidden = false; } }, 200);
    const candidate = doc.createElement('img');
    candidate.className = 'plan-view__image';
    candidate.alt = label;
    candidate.draggable = false;
    candidate.decoding = 'async';
    // A promise stands for a URL still being fetched (e.g. a blob: URL shared by two views).
    Promise.resolve(next).then(url => {
      if (mine !== token) return;
      candidate.src = url;
      return candidate.decode();
    }).then(() => {
      if (mine !== token) return;
      clearTimeout(loadingTimer);
      image = candidate; natural = {width: candidate.naturalWidth, height: candidate.naturalHeight};
      status.hidden = true; status.textContent = '';
      viewport.prepend(candidate);
      root.dataset.state = 'ready';
      measure(); view = fitView(base, box); render();
    }, () => {
      if (mine !== token) return;
      clearTimeout(loadingTimer);
      root.dataset.state = 'error';
      status.textContent = COPY.error; status.hidden = false;
      render();
    });
  }

  const point = event => { const rect = viewport.getBoundingClientRect(); return {x: event.clientX - rect.left, y: event.clientY - rect.top}; };
  const listeners = [
    [controls, 'click', event => {
      const action = event.target.closest('button')?.dataset.action;
      if (action === 'in') zoomTo(stepZoom(view.zoom, 1));
      else if (action === 'out') zoomTo(stepZoom(view.zoom, -1));
      else if (action === 'fit') zoomTo(MIN_ZOOM);
    }],
    [viewport, 'wheel', event => {
      if (!loaded()) return;
      event.preventDefault();
      zoomTo(wheelZoom(view.zoom, event.deltaY, event.deltaMode), point(event));
    }, {passive: false}],
    [viewport, 'dblclick', event => { event.preventDefault(); zoomTo(stepZoom(view.zoom, 1), point(event)); }],
    [viewport, 'pointerdown', event => {
      viewport.focus({preventScroll: true});
      if (event.button !== 0 || !loaded() || isFitted(view.zoom)) return;
      event.preventDefault();
      drag = {id: event.pointerId, x: event.clientX, y: event.clientY, offset: view.offset};
      viewport.setPointerCapture(event.pointerId);
      root.setAttribute('data-dragging', '');
    }],
    [viewport, 'pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      view = panBy({zoom: view.zoom, offset: drag.offset}, {x: event.clientX - drag.x, y: event.clientY - drag.y}, base, box);
      render();
    }],
    ...['pointerup', 'pointercancel', 'lostpointercapture'].map(type => [viewport, type, event => {
      if (drag?.id !== event.pointerId) return;
      drag = null; root.removeAttribute('data-dragging');
      if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    }]),
    [viewport, 'keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || !loaded()) return;
      const step = {x: Math.max(24, Math.round(box.width / 10)), y: Math.max(24, Math.round(box.height / 10))};
      const pans = {ArrowLeft: {x: step.x, y: 0}, ArrowRight: {x: -step.x, y: 0}, ArrowUp: {x: 0, y: step.y}, ArrowDown: {x: 0, y: -step.y}};
      if (event.key === '+' || event.key === '=') zoomTo(stepZoom(view.zoom, 1));
      else if (event.key === '-' || event.key === '_') zoomTo(stepZoom(view.zoom, -1));
      else if (event.key === '0') zoomTo(MIN_ZOOM);
      else if (pans[event.key]) { view = panBy(view, pans[event.key], base, box); render(); }
      else return;
      event.preventDefault();
    }],
  ];
  for (const [target, type, listener, options] of listeners) target.addEventListener(type, listener, options);
  const observer = new ResizeObserver(() => { measure(); render(); });
  observer.observe(viewport);

  setSource(src);
  return {
    element: root,
    setSource,
    zoomIn: () => zoomTo(stepZoom(view.zoom, 1)),
    zoomOut: () => zoomTo(stepZoom(view.zoom, -1)),
    fit: () => zoomTo(MIN_ZOOM),
    get zoom() { return view.zoom; },
    destroy() {
      token++; clearTimeout(loadingTimer); observer.disconnect();
      for (const [target, type, listener, options] of listeners) target.removeEventListener(type, listener, options);
      root.remove();
    },
  };
}
