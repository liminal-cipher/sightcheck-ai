import './tokens.css';
import './public-viewer.css';
import {validateModel, getSeats, analyzeSightline} from './model.js';
import {VenueViewer} from './scene.js';
import {seatTitle, describeView, photoMeta, pickSeat, seatAfterCompare, resultAnnouncement, sceneLabel} from './widget-copy.js';

// Audience widget shown inside a booking site's seat-selection page. The
// booking site keeps its own seat map and sends `select-seat` messages; the
// widget shows only the selected seat (or two seats while comparing).
const EYE_HEIGHT = 1.2;
const LAYOUT = 'theatre';
const app = document.querySelector('#app');
const slug = new URLSearchParams(location.search).get('publication');
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

let publication, model, seats, viewer, targetId;
let selected = null, comparison = null, comparing = false, showPhoto = false, stopped = false;
// Set when the booking map picks a seat this publication does not include.
// While comparing it only changes the hint, so A (and B) stay on screen.
let missingSeat = false;
// The last seat the booking map picked that this publication includes.
let hostSeat = null;
const analyses = new Map();

const metric = kind => fetch(`/api/v1/publications/${encodeURIComponent(slug)}/metrics`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({kind})}).catch(() => {});
function announce(type, extra = {}) {
  if (window.parent === window) return;
  const message = {namespace: 'sightcheck', version: 1, type, publicationId: slug, ...extra};
  // When the first load failed there are no allowed origins to address, but
  // the host still needs to know the widget is off and how tall it is. Only
  // those two messages go out, and they carry nothing from a publication.
  if (!publication) { if (stopped && (type === 'unavailable' || type === 'resize')) window.parent.postMessage(message, '*'); return; }
  for (const origin of new Set([location.origin, ...publication.allowedOrigins])) window.parent.postMessage(message, origin);
}
const analysis = index => {
  if (!analyses.has(index)) analyses.set(index, analyzeSightline(model, seats[index], LAYOUT, EYE_HEIGHT, targetId));
  return analyses.get(index);
};
const photoFor = index => publication.evidence.find(e => e.seatLabel === seats[index].label && e.targetId === targetId && e.assetId);

// The widget's frame (header, view, details) is static markup in viewer.html.
const $ = id => document.getElementById(id);

const panel = (title, message, action = '') => `<div class="view-panel"><h2>${esc(title)}</h2>${message ? `<p>${esc(message)}</p>` : ''}${action}</div>`;
const footnote = text => `<p class="footnote">${esc(text)}</p>`;
const MODEL_NOTE = '도면 치수로 계산한 예상 시야예요. 앞사람과 연출 변경은 반영되지 않아요.';
const MISSING = '이 좌석은 시야 정보가 없어요.';
const HINT = {missing: `${MISSING} 다른 좌석을 눌러 주세요.`, pair: '좌석도에서 다른 좌석을 누르면 B가 바뀌어요.', waiting: '좌석도에서 비교할 좌석을 눌러 주세요.'};
const seatView = index => ({title: seatTitle(seats[index]), visible: analysis(index).visible, description: describeView(analysis(index))});
const shownViews = () => comparison !== null ? [seatView(selected), seatView(comparison)] : [seatView(selected)];

// The status line (role="status") is set only when its text changes, so a
// screen reader hears each new result once; drags and photo toggles say nothing.
let spoken = '';
function speak(text) {
  if (text === spoken) return;
  spoken = text;
  $('announcement').textContent = text;
}
function resultLine() {
  if (selected === null) return '';
  if (missingSeat) return comparing ? HINT.missing : MISSING;
  if (comparing && comparison === null) return HINT.waiting;
  return resultAnnouncement(shownViews());
}

// Each render replaces the buttons, which drops keyboard focus to <body>.
// A focused action button hands focus to the same button again or, when it
// is gone, to the one that takes its place.
const FOCUS_NEXT = {compare: 'end-compare', 'end-compare': 'compare', photo: 'back-to-3d', 'back-to-3d': 'photo'};
function focusAction(...actions) {
  for (const action of actions) {
    const button = app.querySelector(`[data-action="${action}"]`);
    if (button) return button.focus({preventScroll: true});
  }
}

function render() {
  const focused = app.contains(document.activeElement) ? document.activeElement.dataset.action : undefined;
  draw();
  if (focused && !app.contains(document.activeElement)) focusAction(focused, FOCUS_NEXT[focused]);
  if (!stopped && !showPhoto) speak(resultLine());
}

function draw() {
  if (stopped) return;
  const missingPanel = missingSeat && !comparing;
  const sceneVisible = selected !== null && !missingPanel && !showPhoto && viewer && !viewer.unavailable;
  $('scene').hidden = !sceneVisible;
  $('labels').replaceChildren();
  if (selected === null) {
    $('title').textContent = '시야 미리보기';
    $('view-content').innerHTML = panel('좌석을 골라 주세요', '선택한 좌석의 시야를 미리 보여드려요.');
    $('details').innerHTML = '';
    return;
  }
  if (missingPanel) {
    $('title').textContent = '시야 미리보기';
    $('view-content').innerHTML = panel('이 좌석은 시야 정보가 없어요', '공연 측에서 아직 준비하지 않은 좌석이에요.\n좌석 선택과 예매는 그대로 할 수 있어요.');
    $('details').innerHTML = '';
    return;
  }
  const pair = comparison !== null;
  $('title').textContent = pair ? '시야 비교' : seatTitle(seats[selected]);
  if (showPhoto) return renderPhoto();
  viewer.setView({selected, comparison, layout: LAYOUT, mode: 'seat', eyeHeight: EYE_HEIGHT, targetId, overlay: false});
  // The canvas is a role="img"; its name carries what the picture shows.
  if (!viewer.unavailable) viewer.canvas.setAttribute('aria-label', sceneLabel(shownViews()));
  $('view-content').innerHTML = viewer.unavailable
    ? panel('이 브라우저에서는 3D를 볼 수 없어요', '아래 계산 결과는 그대로 볼 수 있어요.')
    : pair
      ? `<span class="divider"></span><span class="tag">A · ${esc(seatTitle(seats[selected]))}</span><span class="tag tag-b">B · ${esc(seatTitle(seats[comparison]))}</span>`
      : '<span class="tag">예상 시야</span><span class="drag-hint">드래그해서 둘러보기</span>';
  const actions = comparing
    ? `<button type="button" class="button-outline" data-action="end-compare">비교 끝내기</button><span class="hint">${missingSeat ? HINT.missing : pair ? HINT.pair : HINT.waiting}</span>`
    : `<button type="button" class="button-outline" data-action="compare">다른 좌석과 비교</button>${photoFor(selected) ? '<button type="button" class="button-text" data-action="photo">현장 사진 보기</button>' : ''}`;
  $('details').innerHTML = (pair ? compareResult() : singleResult()) + `<div class="actions">${actions}</div>` + footnote(MODEL_NOTE);
}

function singleResult() {
  const result = analysis(selected);
  return `<section class="result"><p class="score"><span class="score-value">${result.visible}%</span><span class="score-suffix">가 보여요</span></p>
    <div class="meter" role="meter" aria-label="보이는 비율" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${result.visible}"><span style="width:${result.visible}%"></span></div>
    <p class="description">${esc(describeView(result))}</p></section>`;
}

function compareResult() {
  const row = (letter, index) => {
    const result = analysis(index);
    return `<div class="compare-row"><div><h2>${letter} · ${esc(seatTitle(seats[index]))}</h2><p>${esc(describeView(result))}</p></div><span class="compare-value">${result.visible}%</span></div>`;
  };
  return `<section class="result result-compare">${row('A', selected)}${row('B', comparison)}</section>`;
}

function renderPhoto() {
  const photo = photoFor(selected);
  $('view-content').innerHTML = `<img class="photo" src="/api/v1/publications/${encodeURIComponent(slug)}/assets/${encodeURIComponent(photo.assetId)}" alt="${esc(seatTitle(seats[selected]))}에서 찍은 현장 사진"><span class="tag">현장 사진</span>`;
  $('details').innerHTML = `<section class="result result-photo"><p class="description">이 좌석에서 직접 찍은 사진이에요.</p><p class="meta">${esc(photoMeta(photo))}</p></section>
    <div class="actions"><button type="button" class="button-outline" data-action="back-to-3d">3D 시야로 돌아가기</button></div>${footnote('담당자가 3D 시야와 비교한 사진이에요. 정확도를 보증하지는 않아요.')}`;
}

// Each blocking obstacle's name sits over the part of the target it hides,
// like the "2층 난간" label in the design. The anchor is the on-screen center
// of that obstacle's blocked samples: an obstacle's own center can fall
// outside the view (e.g. a rail just below a balcony seat's eye line).
// Re-placed after every 3D render because dragging moves the camera.
function placeLabels() {
  const layer = $('labels');
  layer.replaceChildren();
  if (selected === null || showPhoto || viewer.unavailable) return;
  const sides = [['A', selected], ...(comparison !== null ? [['B', comparison]] : [])];
  const height = $('view').clientHeight;
  for (const [side, index] of sides) {
    for (const name of Object.keys(analysis(index).causes)) {
      const points = analysis(index).samples.filter(s => s.cause === name).map(s => viewer.project([s.x, s.y, s.z], side)).filter(Boolean);
      if (!points.length) continue;
      const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
      const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
      if (y < 12 || y > height - 12) continue;
      // A long name wraps within its own half and is kept inside it; short
      // names keep the design's 48 px margin from the edges.
      const {left, width} = points[0];
      const label = document.createElement('span');
      label.className = 'obstacle-label';
      label.textContent = name;
      label.style.maxWidth = `${width - 16}px`;
      label.style.top = `${y}px`;
      layer.append(label);
      const margin = Math.max(48, label.offsetWidth / 2 + 8);
      label.style.left = `${Math.min(Math.max(x, left + margin), left + width - margin)}px`;
    }
  }
}

// Tells the host page which seats are A and B so its own seat map can mark
// both; {a: null, b: null} once comparing ends.
const announceCompare = () => announce('compare-changed', comparing
  ? {a: seats[selected].label, b: comparison === null ? null : seats[comparison].label}
  : {a: null, b: null});

app.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'compare') {comparing = true; comparison = null; announceCompare();}
  else if (action === 'end-compare') {selected = seatAfterCompare({selected, comparison}, hostSeat); comparison = null; comparing = false; missingSeat = false; announceCompare();}
  else if (action === 'photo') showPhoto = true;
  else if (action === 'back-to-3d') showPhoto = false;
  else if (action === 'retry') return location.reload();
  else return;
  render();
});

// Escape closes the field photo, as it would a dialog.
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !showPhoto || stopped) return;
  showPhoto = false;
  render();
  if (!app.contains(document.activeElement)) focusAction('photo');
});

function choose(index) {
  if (stopped || !seats[index]) return;
  showPhoto = false; missingSeat = false; hostSeat = index;
  const next = pickSeat({selected, comparison, comparing}, index);
  // Counts each new B once; picking the same B again is not a new comparison.
  if (next.comparison !== null && next.comparison !== comparison) metric('compare');
  ({selected, comparison} = next);
  render();
  announce('seat-changed', {seatLabel: seats[index].label});
  if (comparing) announceCompare();
}

function stop(message) {
  const hadFocus = app.contains(document.activeElement);
  stopped = true;
  // The booking map drops its A/B marks before it hears the widget is off.
  if (comparing) {comparing = false; comparison = null; announceCompare();}
  viewer?.destroy();
  $('title').textContent = '시야 미리보기';
  $('scene').hidden = true;
  $('labels').replaceChildren();
  $('view-content').innerHTML = panel('지금은 시야를 볼 수 없어요', message, '<button type="button" class="button-outline" data-action="retry">다시 확인</button>');
  $('details').innerHTML = '';
  if (hadFocus && !app.contains(document.activeElement)) focusAction('retry');
  speak(`지금은 시야를 볼 수 없어요. ${message}`);
  announce('unavailable');
  reportHeight();
}

async function load() {
  if (!slug) return stop('공연 측에서 받은 시야 안내 주소로 열어 주세요.');
  $('view-content').innerHTML = panel('시야를 불러오고 있어요', '');
  try {
    const response = await fetch(`/api/v1/publications/${encodeURIComponent(slug)}`);
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error);
      error.status = response.status;
      throw error;
    }
    publication = data.publication;
    model = validateModel(publication.model);
    seats = getSeats(model);
    targetId = model.activeTargetId;
    viewer = new VenueViewer($('scene'), () => {});
    if (viewer.unavailable) $('scene').replaceChildren();
    else {
      viewer.onRender = placeLabels; viewer.rebuild(model, LAYOUT);
      viewer.canvas.addEventListener('focus', () => $('view').classList.toggle('scene-focused', viewer.canvas.matches(':focus-visible')));
      viewer.canvas.addEventListener('blur', () => $('view').classList.remove('scene-focused'));
    }
    const preset = new URLSearchParams(location.search).get('seat');
    const index = preset ? seats.findIndex(s => s.label === preset) : -1;
    if (index >= 0) selected = index;
    render();
    metric('view');
    announce('ready', {seatLabels: seats.map(s => s.label)});
    reportHeight();
  } catch (error) {
    stop(error.status === 404 || error.status === 410 ? '공연 측에서 시야 안내를 잠시 멈췄어요.\n좌석 선택과 예매는 그대로 할 수 있어요.' : '시야 정보를 불러오지 못했어요. 잠시 후 다시 확인해 주세요.');
  }
}

window.addEventListener('message', event => {
  if (!publication || stopped || event.source !== window.parent || ![location.origin, ...publication.allowedOrigins].includes(event.origin)) return;
  const data = event.data;
  if (!data || data.namespace !== 'sightcheck' || data.version !== 1 || data.publicationId !== slug || data.type !== 'select-seat') return;
  const label = data.seatLabel || publication.seatMapping.find(m => m.externalId === data.externalId)?.seatLabel;
  const index = seats.findIndex(s => s.label === label);
  if (index >= 0) return choose(index);
  missingSeat = true; showPhoto = false;
  render();
  announce('selection-unavailable');
});

// The host page sizes the iframe from this message, so the widget never
// shows an inner scrollbar when its state changes height.
function reportHeight() { announce('resize', {height: Math.ceil(document.querySelector('.widget').getBoundingClientRect().height)}); }
new ResizeObserver(reportHeight).observe(document.querySelector('.widget'));

async function checkPublication() {
  if (stopped || !publication || document.hidden) return;
  try {
    const response = await fetch(`/api/v1/publications/${encodeURIComponent(slug)}`);
    if (response.status === 410 || response.status === 404) stop('공연 측에서 시야 안내를 잠시 멈췄어요.\n좌석 선택과 예매는 그대로 할 수 있어요.');
  } catch {}
}
const timer = setInterval(checkPublication, 15000);
document.addEventListener('visibilitychange', () => {if (!document.hidden) checkPublication();});
// A page kept in the back/forward cache comes back as it was, so only a real
// unload frees the 3D view; on return the publication is checked again.
window.addEventListener('pagehide', event => {if (event.persisted) return; clearInterval(timer); viewer?.destroy();});
window.addEventListener('pageshow', event => {if (event.persisted) checkPublication();});
load();
