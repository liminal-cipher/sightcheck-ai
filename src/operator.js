import './tokens.css';
import './operator.css';
import './plan-view.css';
import * as Model from './model.js';
import { VenueViewer } from './scene.js';
import { seatTitle, photoMeta, hasFinalConsonant } from './widget-copy.js';
import { createPlanView, readPlanFile, editsChanged } from './plan-view.js';

// Operator studio (Figma page "03 운영자 스튜디오"): top bar with a show switcher,
// a step rail, the 3D view over a seat map, and an inspector whose one 저장
// button both applies the form to the model and saves it to the server.

const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = value => structuredClone(value);
const pathId = value => encodeURIComponent(value);
const uid = prefix => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
const MAX_PHOTO_BYTES = 1_500_000;
const NO_SESSION = '적용 회차 미지정';
const STEPS = [['space', '공간'], ['layout', '배치'], ['review', '대조'], ['publish', '게시']];
const VENUE_TYPES = [['theatre', '극장'], ['cinema', '영화관'], ['stadium', '경기장']];
const state = {
  auth: null, projects: [], project: null, event: null, step: 'space', loading: false, busy: false,
  drafts: new Map(), forms: new Map(), scopes: new Map(), photos: new Map(), hashes: new Map(), stats: new Map(),
  statsSequence: 0, loginToken: '', projectModel: null,
  selectedSeat: '', targetId: '', obstacleId: '', message: null, sequence: 0, controller: null,
  tab: { space: 'info', layout: 'obstacles' }, rowMode: false, menu: null, dialog: null, republish: false,
  mapViews: new Map(), planNotice: null, planUploading: false,
  view: { selected: 0, comparison: null, layout: 'theatre', eyeHeight: 1.2, mode: 'overview', overlay: false, targetId: '' },
};
let preview, previewKey = '', photoSequence = 0, toastTimer;

// ---- markup helpers ---------------------------------------------------------
const label = text => `<span class="label">${escape(text)}</span>`;
const field = (id, text, value = '', o = {}) => `<label class="field" for="${id}">${label(text)}${o.nudge ? '<span class="input stepper-box">' : ''}<input ${o.nudge ? nudgeAttrs(o) : 'class="input"'} id="${id}" type="${o.type || 'text'}" value="${escape(value)}" ${o.required ? 'required' : ''} ${o.max ? `maxlength="${o.max}"` : ''} ${o.type === 'number' ? 'step="any"' : ''} ${o.placeholder ? `placeholder="${escape(o.placeholder)}"` : ''} ${o.readonly ? 'readonly' : ''}>${o.nudge ? `${stepper(id, text, o.nudge)}</span>` : ''}${o.help ? `<small class="help">${escape(o.help)}</small>` : ''}</label>`;
const textarea = (id, text, value = '', o = {}) => `<label class="field" for="${id}">${label(text)}<textarea class="input${o.className ? ` ${o.className}` : ''}" id="${id}" rows="${o.rows || 3}" ${o.required ? 'required' : ''} ${o.max ? `maxlength="${o.max}"` : ''} ${o.placeholder ? `placeholder="${escape(o.placeholder)}"` : ''} ${o.readonly ? 'readonly' : ''}>${escape(value)}</textarea></label>`;
const selectField = (id, text, options, selected) => `<label class="field" for="${id}">${label(text)}<select class="input" id="${id}">${options.map(([v, t]) => `<option value="${escape(v)}" ${String(v) === String(selected) ? 'selected' : ''}>${escape(t)}</option>`).join('')}</select></label>`;
// 12 → "12.0", 0.25 → "0.25"; computed values can carry float noise, so cap at 6 decimals.
const metres = v => typeof v === 'number' && Number.isFinite(v) ? (Number.isInteger(v) ? v.toFixed(1) : String(Number(v.toFixed(6)))) : '';
// o.nudge (e.g. 0.1) adds up/down arrow buttons and makes the arrow keys step
// by the same amount; o.min (one value, or one per box) is the lowest value
// they reach, the model's own minimum (SIZE_LIMITS). The buttons skip the tab
// order because the keys already cover them.
const chevron = up => `<svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true"><path d="${up ? 'M0.5 4.5 4 1 7.5 4.5' : 'M0.5 0.5 4 4 7.5 0.5'}" fill="none" stroke="currentColor" stroke-width="1.25"/></svg>`;
const nudgeAttrs = o => `data-nudge="${o.nudge}"${o.min === undefined ? '' : ` min="${o.min}"`}`;
const stepper = (id, aria, step) => `<span class="stepper">${[[true, 1], [false, -1]].map(([up, sign]) => `<button type="button" tabindex="-1" data-nudge-for="${id}" data-delta="${sign * step}" aria-label="${escape(`${aria} ${step} ${up ? '올리기' : '내리기'}`)}">${chevron(up)}</button>`).join('')}</span>`;
const measureBox = (id, name, value, aria, o) => {
  const body = `<span>${escape(name)}</span><input id="${id}" type="number" step="any" required value="${metres(value)}" aria-label="${escape(aria)}"${o.nudge ? ` ${nudgeAttrs(o)}` : ''}>`;
  if (!o.nudge) return `<label class="input affix" for="${id}">${body}</label>`;
  return `<div class="input affix has-stepper"><label class="affix-body" for="${id}">${body}</label>${stepper(id, aria, o.nudge)}</div>`;
};
// Bounds that Model.validateModel (schema 3) applies. Out-of-range obstacle and
// target sizes are rejected there; stage values would be swapped for defaults
// without a word, so all are checked before saving.
const SIZE_LIMITS = { stage: [[2, 200], [1, 150], [0, 3]], obstacle: [.02, 200], target: [.1, 200] };
function checkSizes(values, names, what, limits) {
  values.forEach((v, i) => {
    const [min, max] = Array.isArray(limits[0]) ? limits[i] : limits;
    if (v < min || v > max) throw new Error(`${what} ${names[i]}${hasFinalConsonant(names[i]) ? '은' : '는'} ${min}~${max}m 사이로 적어 주세요.`);
  });
}
const measures = (prefix, text, values, names, help = '', o = {}) => `<fieldset class="field">${`<legend class="label">${escape(text)}</legend>`}<div class="measures">${names.map((name, i) => measureBox(`${prefix}-${i}`, name, values?.[i], `${text} ${name}`, { ...o, min: Array.isArray(o.min) ? o.min[i] : o.min })).join('')}</div>${help ? `<small class="help">${escape(help)}</small>` : ''}</fieldset>`;
// off: shown but fixed (disabled, kept so by applyBusy through data-off).
const check = (id, text, checked = false, required = false, off = false) => `<label class="check" for="${id}"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''} ${required ? 'required' : ''} ${off ? 'disabled data-off' : ''}><span>${escape(text)}</span></label>`;
const choices = (name, options, selected, className = '') => `<div class="choices ${className}">${options.map(([v, title, desc]) => `<label class="choice" for="${name}-${v}"><input type="radio" id="${name}-${v}" name="${name}" value="${v}" ${v === selected ? 'checked' : ''}><span class="choice-title">${escape(title)}</span>${desc ? `<span class="choice-desc">${escape(desc)}</span>` : ''}</label>`).join('')}</div>`;
const radioValue = name => document.querySelector(`input[name="${name}"]:checked`)?.value || '';
const button = (text, action, className = '', extra = '') => `<button type="button" class="button ${className}" data-action="${action}" ${extra}>${escape(text)}</button>`;
const submit = (text, className = 'primary', extra = '') => `<button type="submit" class="button ${className}" ${extra}>${escape(text)}</button>`;
const tabs = (group, items) => `<div class="tabs" role="tablist">${items.map(([id, text]) => `<button type="button" role="tab" class="tab" data-tab="${group}:${id}" aria-selected="${state.tab[group] === id}">${escape(text)}</button>`).join('')}</div>`;
// "2026-11-20" stays as written; full timestamps are shown in local time.
const shortDate = iso => {
  const day = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso || ''), date = new Date(iso);
  if (day) return `${Number(day[1])}월 ${Number(day[2])}일`;
  return Number.isNaN(date.getTime()) ? '' : `${date.getMonth() + 1}월 ${date.getDate()}일`;
};

// ---- state accessors ---------------------------------------------------------
const currentKey = () => state.event?.id || `project:${state.project?.id || 'none'}`;
const formKey = () => `${currentKey()}:${state.step}`;
const draft = () => state.event ? state.drafts.get(state.event.id) : null;
const seats = () => draft() ? Model.getSeats(draft().model) : [];
const currentSeat = () => seats().find(seat => seat.label === state.selectedSeat) || seats()[0];
const targets = model => model.targets?.length ? model.targets : [{ id: 'stage', name: '무대 전면', position: [model.stageOffset || 0, (model.stageHeight ?? .6) + .08 + (model.targetHeight ?? 2.4) / 2, -.25], size: [model.stageWidth, model.targetHeight ?? 2.4], rotation: [0, 0, 0] }];
const obstacles = model => model.schemaVersion >= 2 ? model.obstacles || [] : Model.getObstacles(model, 'theatre');
const ready = () => !!(state.auth?.authenticated && state.event && draft());
const livePublication = () => state.event?.publication && !state.event.publication.stale ? state.event.publication : null;
// Seats picked for a bulk floor-height change and seats picked for publishing are separate sets.
function selection(kind) {
  if (!state.scopes.has(currentKey())) state.scopes.set(currentKey(), { floor: new Set(), publish: new Set() });
  return state.scopes.get(currentKey())[kind];
}

class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}
async function api(path, { method = 'GET', body, signal } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(`/api/v1${path}`, {
      method, credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let data;
    try { data = await response.json(); }
    catch { throw new ApiError('서버 응답을 읽지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.', response.status); }
    if (!response.ok) throw new ApiError(data.error || '요청을 처리하지 못했어요.', response.status, data.code);
    return data;
  } catch (error) {
    if (error.name === 'AbortError' && !signal?.aborted) throw new Error('응답이 늦어지고 있어요. 입력은 그대로 있어요. 잠시 뒤 다시 시도해 주세요.');
    if (error instanceof TypeError) throw new Error('서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요. 입력은 그대로 있어요.');
    throw error;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
}

// ---- form memory: typed values survive re-renders, per show and step ---------
// Only fields the operator changed are kept (a field showing its rendered value
// follows the model), and new captures merge into what is kept, so the two tabs
// of a step do not wipe each other. A form's fields are forgotten once it saves.
const formRoots = () => ['#editor', '#empty-state'].map(s => $(s)).filter(Boolean);
const isToggle = input => ['checkbox', 'radio'].includes(input.type);
const edited = input => isToggle(input) ? input.checked !== input.defaultChecked
  : input.tagName === 'SELECT' ? [...input.options].some(option => option.selected !== option.defaultSelected)
    : input.value !== input.defaultValue;
// The item a form edits, so typing for one obstacle or target never lands in another.
const formSubject = form => form === 'obstacle-form' ? state.obstacleId : form === 'target-form' ? state.targetId : '';
function captureForms() {
  const values = state.forms.get(formKey())?.values || new Map();
  for (const root of formRoots()) root.querySelectorAll('input[id],select[id],textarea[id]').forEach(input => {
    if (input.type === 'file' || input.type === 'password' || (input.readOnly && input.dataset.busyLock === undefined)) return;
    if (!edited(input)) { values.delete(input.id); return; }
    const form = input.form?.id || '';
    values.set(input.id, { form, subject: formSubject(form), ...(isToggle(input) ? { checked: input.checked } : { value: input.value }) });
  });
  state.forms.set(formKey(), { values });
  if (draft()) draft().selection = { selectedSeat: state.selectedSeat, targetId: state.targetId, obstacleId: state.obstacleId };
}
function restoreForms() {
  const remembered = state.forms.get(formKey());
  if (!remembered) return;
  const roots = formRoots();
  remembered.values.forEach((value, id) => {
    const input = document.getElementById(id);
    if (!input || !roots.some(root => root.contains(input))) return;
    if ((input.form?.id || '') !== value.form || formSubject(value.form) !== value.subject) return;
    if (value.checked !== undefined) input.checked = value.checked;
    else if (input.tagName !== 'SELECT' || [...input.options].some(option => option.value === value.value)) input.value = value.value;
  });
}
function forgetFields(prefix) {
  const remembered = state.forms.get(formKey());
  if (remembered) for (const id of remembered.values.keys()) if (id.startsWith(prefix)) remembered.values.delete(id);
}
// After the model is replaced (import, loading the server version) nothing typed applies.
function forgetShow(id, steps = STEPS.map(([step]) => step)) { for (const step of steps) state.forms.delete(`${id}:${step}`); }
function forgetForm(form) {
  const remembered = state.forms.get(formKey());
  if (remembered) for (const [id, value] of remembered.values) if (value.form === form) remembered.values.delete(id);
}
function toast(message) {
  // Over the plan picture dialog the toast must sit in the dialog (the top
  // layer) to be seen; planDialogClosed puts it back.
  const host = $('#plan-dialog').open ? $('#plan-dialog') : $('#operator-app');
  if ($('#toast').parentElement !== host) host.append($('#toast'));
  $('#toast').textContent = message; $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 4500);
}
function notify(message, tone = 'error', title = '') {
  // The confirm dialog can open over the plan picture dialog, so it is checked first.
  const open = [$('#dialog'), $('#plan-dialog')].find(d => d.open);
  if (open) { dialogAlert(message, tone, title, open); return; }
  state.message = { message, tone, title }; renderMessage();
}
// The page banner sits behind an open dialog's backdrop, so a dialog's own
// errors are shown inside it, just above its buttons.
function dialogAlert(message, tone, title = '', dialog = $('#dialog')) {
  let box = dialog.querySelector('.dialog-message');
  if (!box) {
    box = document.createElement('div'); box.setAttribute('role', 'alert');
    const actions = dialog.querySelector('.dialog-actions');
    if (actions) actions.before(box); else dialog.append(box);
  }
  box.className = `message dialog-message ${tone}`;
  box.innerHTML = `<p>${title ? `<strong>${escape(title)}</strong>` : ''}${escape(message)}</p>`;
}
function renderMessage() {
  const banner = $('#message');
  banner.hidden = !state.message;
  banner.className = `message ${state.message?.tone || ''}`;
  banner.setAttribute('role', state.message?.tone === 'error' ? 'alert' : 'status');
  if (state.message) banner.innerHTML = `<p>${state.message.title ? `<strong>${escape(state.message.title)}</strong>` : ''}${escape(state.message.message)}</p><span class="message-actions">${state.message.action ? button(state.message.action[0], state.message.action[1], 'text') : ''}${button('닫기', 'dismiss', 'text muted')}</span>`;
}

// ---- shell --------------------------------------------------------------------
function mount() {
  $('#operator-app').innerHTML = `<div class="studio is-bare" id="studio">
    <header class="topbar">
      <a class="brand" href="/operator.html">시야체크.</a>
      <div class="crumb-wrap"><button type="button" class="crumb" id="crumb" data-action="toggle-menu" aria-haspopup="true" aria-expanded="false" hidden></button><div class="menu" id="menu" hidden></div></div>
      <span class="save-status" id="save-status" role="status"></span>
    </header>
    <div class="studio-body">
      <nav class="steps" id="steps" aria-label="운영 단계">${STEPS.map(([id, name], i) => `<button type="button" class="step" data-step="${id}"><span class="step-no">0${i + 1}</span><span class="step-name">${name}</span></button>`).join('')}</nav>
      <main class="workspace" id="workspace">
        <div id="message" hidden></div>
        <div class="views" id="views">
          <div class="view photo-view" id="photo-view" hidden></div>
          <div class="view scene-view" id="scene-view"><div class="scene" id="scene"></div><div class="scene-labels" id="scene-labels" aria-hidden="true"></div><span class="tag" id="scene-tag"></span><div class="view-toggle" id="view-toggle" role="group" aria-label="3D 시점"><button type="button" data-view="seat">좌석 시점</button><button type="button" data-view="overview">공간 전체</button></div><span class="result-chip" id="result-chip" hidden></span></div>
        </div>
        <section class="seat-map" id="seat-map" aria-label="좌석도"><div class="seat-map-toolbar" id="seat-map-toolbar"></div><div class="seat-map-body" id="seat-map-body"></div><div class="plan-panel" id="plan-panel" hidden><div class="plan-host" id="plan-host"></div>${planEmptyView()}</div></section>
        <section class="empty-state" id="empty-state" hidden></section>
      </main>
      <aside class="inspector" id="editor" aria-label="편집"></aside>
    </div>
  </div><dialog class="dialog" id="dialog"></dialog><dialog class="plan-dialog" id="plan-dialog" aria-labelledby="plan-dialog-name"></dialog><div id="toast" class="toast" role="status" aria-live="polite" hidden></div>`;
  const app = $('#operator-app');
  app.addEventListener('click', handleClick);
  app.addEventListener('submit', handleSubmit);
  app.addEventListener('change', handleChange);
  app.addEventListener('input', handleInput);
  app.addEventListener('keydown', handleKeydown);
  $('#dialog').addEventListener('close', () => { state.dialog = null; });
  $('#plan-dialog').addEventListener('close', planDialogClosed);
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && state.menu) { state.menu = null; renderMenu(); $('#crumb').focus(); } });
  window.addEventListener('beforeunload', event => {
    if ([...state.drafts.values()].some(d => d.dirty || d.pending.size) || [...state.photos.values()].some(p => p.dataUrl)) { event.preventDefault(); event.returnValue = ''; }
  });
  // Keep the 3D view when the page goes into the back/forward cache.
  window.addEventListener('pagehide', event => { if (!event.persisted) preview?.destroy?.(); });
}

function saveStatus() {
  const d = draft();
  if (state.busy) return '저장 중…';
  if (d?.conflict) return '다른 운영자가 바꾼 내용이 있어요';
  if (d && (d.dirty || d.pending.size)) return '저장하지 않은 변경이 있어요';
  const live = livePublication();
  if (state.step === 'publish' && live) return live.seatLabels ? `게시 중 · ${live.seatLabels.length}개 좌석` : '게시 중';
  return state.event ? '모든 변경 저장됨' : '';
}
function renderChrome() {
  const authenticated = !!state.auth?.authenticated, d = draft();
  const crumb = $('#crumb');
  crumb.hidden = !authenticated || !state.project;
  crumb.innerHTML = state.project ? `${escape(state.project.name)}${state.event ? `<span class="crumb-sep" aria-hidden="true">/</span>${escape(d?.name || state.event.name)}` : ''}<span class="caret" aria-hidden="true">▾</span>` : '';
  crumb.setAttribute('aria-label', `${state.project?.name || ''} ${state.event?.name || ''} · 공연 바꾸기`);
  crumb.setAttribute('aria-expanded', String(!!state.menu));
  $('#save-status').textContent = saveStatus();
  $('#studio').className = `studio step-${state.step}${ready() ? '' : ' is-bare'}`;
  $('#steps').querySelectorAll('[data-step]').forEach(el => el.setAttribute('aria-current', el.dataset.step === state.step ? 'step' : 'false'));
  $('#workspace').setAttribute('aria-busy', String(state.busy || state.loading));
  applyBusy();
}
// While a save or load runs, nothing can be changed: the page re-renders when it
// ends, so typing during it would be lost. Text fields turn read-only (they keep
// focus and look) and are marked so the lock is lifted again afterwards.
function applyBusy() {
  const blocked = state.busy || state.loading;
  $('#operator-app').querySelectorAll('button, select, input[type="file"], input[type="checkbox"], input[type="radio"]').forEach(el => {
    // The plan picture's zoom buttons only change the view and keep their own disabled state.
    if (['dismiss', 'close-dialog', 'close-plan'].includes(el.dataset.action) || el.closest('.plan-view')) return;
    el.disabled = blocked || el.hasAttribute('data-off');
  });
  $('#operator-app').querySelectorAll('input:not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea').forEach(el => {
    if (blocked && !el.readOnly) { el.readOnly = true; el.dataset.busyLock = ''; }
    else if (!blocked && el.dataset.busyLock !== undefined) { el.readOnly = false; delete el.dataset.busyLock; }
  });
}

function eventStatus(event) {
  if (event.publication?.stale) return '게시 멈춤 · 다시 게시해야 해요';
  if (event.publication) return `게시 중${event.sessionLabel && event.sessionLabel !== NO_SESSION ? ` · ${event.sessionLabel}` : ''}`;
  return '준비 중 · 아직 게시 전';
}
function renderMenu() {
  const menu = $('#menu');
  menu.hidden = !state.menu;
  $('#crumb').setAttribute('aria-expanded', String(!!state.menu));
  if (!state.menu) { menu.innerHTML = ''; return; }
  const item = (attr, id, title, sub, current) => `<button type="button" class="menu-item" ${attr}="${escape(id)}" ${current ? 'aria-current="true"' : ''}><span class="menu-text"><span>${escape(title)}</span><small>${escape(sub)}</small></span>${current ? '<span class="menu-badge">편집 중</span>' : ''}</button>`;
  if (state.menu === 'events') {
    const events = state.project?.events || [];
    menu.innerHTML = `<p class="menu-label">${escape(state.project?.name || '')}의 공연</p>${events.map(e => item('data-event-id', e.id, e.name, eventStatus(e), e.id === state.event?.id)).join('')}<hr class="rule">${button('+ 새 공연 만들기', 'new-event', 'menu-action')}${button('다른 공연장 고르기', 'menu-projects', 'menu-action muted')}`;
  } else {
    menu.innerHTML = `<p class="menu-label">공연장</p>${state.projects.map(p => item('data-project-id', p.id, p.name, `공연 ${p.eventCount ?? 0}개`, p.id === state.project?.id)).join('')}<hr class="rule">${button('+ 새 공연장 만들기', 'new-project', 'menu-action')}${button('← 공연 목록으로', 'menu-events', 'menu-action muted')}<a class="menu-action muted" href="/index.html" target="_blank" rel="noopener">도면 변환 도구 열기 ↗</a>${state.auth?.mode === 'token' ? button('로그아웃', 'logout', 'menu-action muted') : ''}`;
  }
  applyBusy();
}

function renderEditor({ capture = true } = {}) {
  if (capture) captureForms();
  let empty = '';
  if (state.loading && !state.event) empty = '<div class="empty-card"><p class="muted">운영 자료를 불러오고 있어요.</p></div>';
  else if (!state.auth) empty = `<div class="empty-card"><h1 class="empty-title">운영 서버에 연결하지 못했어요</h1><p class="muted">운영 서버를 켠 뒤 같은 주소에서 이 페이지를 다시 열어 주세요.</p><div>${button('다시 연결', 'refresh', 'primary')}</div></div>`;
  else if (!state.auth.authenticated) empty = loginView();
  else if (!state.project) empty = `<div class="empty-card"><h1 class="empty-title">첫 공연장을 만들어 주세요</h1>${projectForm()}</div>`;
  else if (!state.event) empty = `<div class="empty-card"><h1 class="empty-title">${escape(state.project.name)}의 첫 공연을 만들어 주세요</h1>${eventForm()}</div>`;
  $('#empty-state').hidden = !empty;
  $('#empty-state').innerHTML = empty;
  $('#editor').innerHTML = empty ? '' : inspectorView();
  renderSeatMap();
  restoreForms(); renderChrome(); renderMenu(); renderMessage(); renderViews(); applyBusy();
}
function loginView() {
  if (state.auth.mode === 'local') return `<div class="empty-card"><h1 class="empty-title">이 컴퓨터에서만 열 수 있어요</h1><p class="muted">로컬 운영 모드에서는 서버가 알려 준 localhost 주소로 열어 주세요.</p><div>${button('다시 확인', 'refresh', 'primary')}</div></div>`;
  return `<div class="empty-card"><h1 class="empty-title">운영자 로그인</h1><p class="muted">서버 운영자에게 받은 접속 토큰을 넣어 주세요. 공연 배치와 현장 사진은 로그인한 운영자만 바꿀 수 있어요.</p><form id="login-form" class="stack">${field('auth-token', '접속 토큰', state.loginToken, { type: 'password', required: true })}<div>${submit('로그인')}</div></form></div>`;
}
function projectForm({ dialog = false } = {}) {
  const model = state.projectModel;
  return `<form id="project-form" class="stack">${dialog ? '<h2 class="dialog-title">새 공연장 만들기</h2>' : ''}<p class="muted">공연장마다 좌석 도면을 하나 두고, 그 안에 공연을 여러 개 만들어요.</p>${field('project-create-name', '공연장 이름', '', { required: true, max: 40, placeholder: '예: 오름 아트홀' })}<div class="stack tight">${label('도면')}${model ? `<p>${escape(model.name)} · ${Model.getSeats(model).length}석</p>${button('예시 공간으로 시작하기', 'clear-project-model', 'text')}` : `<p class="muted small">도면 없이 만들면 예시 공간으로 시작해요.</p>${button('이 브라우저에서 변환한 도면 쓰기', 'use-browser-model', 'text')}`}</div><p class="muted small">도면을 쓰고 공개할 권한이 있는지 확인해 주세요. 좌석 위치와 설치물 치수는 현장에서 다시 확인해야 해요.</p><div class="dialog-actions">${dialog ? button('취소', 'close-dialog', 'text muted') : ''}${submit('만들기')}</div></form>`;
}
function eventForm({ dialog = false } = {}) {
  const events = state.project?.events || [];
  return `<form id="event-form" class="stack">${dialog ? '<h2 class="dialog-title">새 공연 만들기</h2>' : ''}<p class="muted">같은 공연장이라도 공연마다 설치물과 회차가 다르면 따로 만들어요.</p>${field('event-create-name', '공연 이름', '', { required: true, max: 80, placeholder: '예: THE OTHER SIDE · 가을 공연' })}${events.length ? selectField('event-clone-source', '시작할 배치', [['', '공연장 기본 배치'], ...events.map(e => [e.id, `${e.name} 배치 복사`])], '') : ''}<p class="muted small">현장 사진과 대조 기록은 새 공연에서 다시 해야 해요.</p><div class="dialog-actions">${dialog ? button('취소', 'close-dialog', 'text muted') : ''}${submit('만들기')}</div></form>`;
}

// ---- inspector ------------------------------------------------------------------
function inspectorView() {
  if (state.step === 'space') return state.tab.space === 'floor' ? floorPanel() : spacePanel();
  if (state.step === 'layout') return state.tab.layout === 'targets' ? targetPanel() : obstaclePanel();
  if (state.step === 'review') return reviewPanel();
  return publishPanel();
}
const spaceTabs = () => tabs('space', [['info', '공간 정보'], ['floor', '좌석 높이']]);
function spacePanel() {
  const d = draft(), m = d.model;
  return `<form class="panel" id="space-form"><div class="panel-body">${spaceTabs()}
    ${field('event-name', '공연 이름', d.name, { required: true, max: 80 })}
    ${field('event-session', '적용 회차', d.sessionLabel === NO_SESSION ? '' : d.sessionLabel, { required: true, max: 120, placeholder: '예: 10월 8일 저녁 회차' })}
    <div class="field">${label('공간 종류')}${choices('venue-type', VENUE_TYPES, m.venueType || 'theatre', 'segmented')}</div>
    ${measures('stage-size', '무대 크기 (m)', [m.stageWidth, m.stageDepth, m.stageHeight ?? .6], ['폭', '깊이', '바닥'], '', { nudge: .1, min: SIZE_LIMITS.stage.map(([min]) => min) })}
    <hr class="rule">
    <div class="stack tight">${label('도면')}<p>${escape(m.name)} · ${seats().length}석</p><div>${button('다른 도면 불러오기', 'open-import', 'outline compact')}</div></div>
  </div><div class="panel-actions">${submit('저장', 'primary grow')}</div></form>`;
}
function floorPanel() {
  const picked = seats().filter(seat => selection('floor').has(seat.label));
  const floors = [...new Set(picked.map(seat => seat.floor))];
  const groups = [...new Set(picked.map(seat => `${seat.section}\u0000${seat.row}`))];
  const sections = [...new Set(picked.map(seat => seat.section))];
  const where = sections.length === 1 ? `${sections[0]} ${groups.length}줄` : `${groups.length}줄`;
  const summary = !picked.length ? '아래 좌석도에서 높이를 바꿀 좌석을 눌러 주세요.' : `${where} · ${floors.length === 1 ? `지금 바닥 높이 ${metres(floors[0])}m` : '바닥 높이가 서로 달라요'}`;
  return `<form class="panel" id="floor-form"><div class="panel-body">${spaceTabs()}
    <h2 class="panel-title">${picked.length ? `선택한 좌석 ${picked.length}석` : '좌석을 골라 주세요'}</h2>
    <p class="muted small">${escape(summary)}</p>
    ${field('seat-floor', '바닥 높이 (m)', floors.length === 1 ? metres(floors[0]) : '', { type: 'number', required: true, nudge: .1 })}
    <small class="help">눈높이가 아니라 좌석이 놓인 바닥의 높이예요.</small>
  </div><div class="panel-actions">${submit(picked.length ? `${picked.length}석에 적용` : '적용', 'primary grow', picked.length ? '' : 'data-off')}</div></form>`;
}
function layoutTabs(m) { return tabs('layout', [['obstacles', `설치물 ${obstacles(m).length}`], ['targets', `관람대상 ${targets(m).length}`]]); }
function obstaclePanel() {
  const m = draft().model, items = obstacles(m);
  const obstacle = items.find(item => item.id === state.obstacleId) || items[0];
  if (state.obstacleId && obstacle?.id !== state.obstacleId) draft().pending.delete('obstacle-form');
  state.obstacleId = obstacle?.id || '';
  const list = `<div class="list">${items.map(item => `<button type="button" class="list-row" data-obstacle="${escape(item.id)}" aria-pressed="${item.id === state.obstacleId}">${escape(item.name)}</button>`).join('')}</div><div>${button('+ 설치물 추가', 'add-obstacle', 'text')}</div>`;
  if (!obstacle) return `<div class="panel"><div class="panel-body">${layoutTabs(m)}<p class="muted">아직 설치물이 없어요. 난간·카메라·스피커처럼 시야를 가릴 수 있는 것을 더해 주세요.</p>${list}</div></div>`;
  return `<form class="panel" id="obstacle-form"><div class="panel-body">${layoutTabs(m)}${list}<hr class="rule">
    ${field('obstacle-name', '이름', obstacle.name, { required: true, max: 40 })}
    ${measures('obstacle-size', '크기 (m)', obstacle.size, ['폭', '높이', '깊이'], '', { nudge: .1, min: SIZE_LIMITS.obstacle[0] })}
    ${measures('obstacle-position', '위치 (m)', obstacle.position, ['좌우', '높이', '앞뒤'], '물체의 가운데를 기준으로 적어 주세요.', { nudge: .1 })}
  </div><div class="panel-actions">${button('삭제', 'delete-obstacle', 'text muted')}${submit('저장', 'primary grow')}</div></form>`;
}
function targetPanel() {
  const m = draft().model, items = targets(m);
  const target = items.find(item => item.id === state.targetId) || items[0];
  if (state.targetId && target.id !== state.targetId) draft().pending.delete('target-form');
  state.targetId = target.id;
  const isDefault = m.activeTargetId === target.id || !m.activeTargetId;
  return `<form class="panel" id="target-form"><div class="panel-body">${layoutTabs(m)}
    <div class="list">${items.map(item => `<button type="button" class="list-row" data-target="${escape(item.id)}" aria-pressed="${item.id === state.targetId}">${escape(item.name)}${(m.activeTargetId || items[0].id) === item.id ? '<small>처음 보여 줌</small>' : ''}</button>`).join('')}</div><div>${button('+ 관람대상 추가', 'add-target', 'text')}</div><hr class="rule">
    ${field('target-name', '이름', target.name, { required: true, max: 80 })}
    ${measures('target-size', '크기 (m)', target.size, ['폭', '높이'], '', { nudge: .1, min: SIZE_LIMITS.target[0] })}
    ${measures('target-position', '위치 (m)', target.position, ['좌우', '높이', '앞뒤'], '영역의 가운데를 기준으로 적어 주세요.', { nudge: .1 })}
    ${check('target-default', '관객 화면에 처음 보여 줄 대상', isDefault, false, isDefault)}
  </div><div class="panel-actions">${items.length > 1 ? button('삭제', 'delete-target', 'text muted') : ''}${submit('저장', 'primary grow')}</div></form>`;
}

// A chosen photo belongs to one show, seat and target: one picked for seat A and
// then cancelled is never offered (or uploaded) for seat B.
const photoKey = () => state.event ? [state.event.id, currentSeat()?.label, state.targetId].join('\u0000') : '';
function photoDraft() { return state.photos.get(photoKey()); }
function currentModelHash() {
  const event = state.event;
  return event?.modelHash || state.hashes.get(event?.id) || (!event?.publication?.stale ? event?.publication?.modelHash : null) || null;
}
function evidenceState(evidence) {
  const hash = currentModelHash();
  const review = (state.event.reviews || []).filter(r => r.evidenceId === evidence.id).at(-1);
  const stale = evidence.stale === true || review?.stale === true || (!!hash && evidence.modelHash !== hash) || (!!review?.modelHash && review.modelHash !== evidence.modelHash);
  return { review, stale };
}
function seatReviewStatus(label, targetId = state.step === 'review' ? state.targetId : state.event?.model.activeTargetId) {
  const hash = currentModelHash();
  const review = (state.event?.reviews || []).filter(r => r.seatLabel === label && (!hash || r.modelHash === hash) && (r.targetId || state.event.model.activeTargetId) === targetId).at(-1);
  const photo = (state.event?.evidence || []).find(p => p.id === review?.evidenceId && (!hash || p.modelHash === hash));
  if (review?.stale || photo?.stale || !photo) return 'pending';
  if (review.status === 'matched' && Math.abs((photo.eyeHeightM ?? 0) - 1.2) <= .001) return 'matched';
  if (review.status === 'mismatch') return 'mismatch';
  return 'pending';
}
function currentEvidence() {
  const e = state.event, label = currentSeat()?.label;
  return (e.evidence || []).filter(item => item.seatLabel === label && (item.targetId || e.model.activeTargetId) === state.targetId).at(-1);
}
function reviewPanel() {
  const seat = currentSeat(), evidence = currentEvidence(), m = draft().model;
  const picker = targets(m).length > 1 ? selectField('preview-target', '관람대상', targets(m).map(t => [t.id, t.name]), state.targetId) : '';
  const title = `<h2 class="panel-title">${escape(seatTitle(seat))}</h2>`;
  if (!evidence) return `<div class="panel"><div class="panel-body">${title}<p class="muted small">이 좌석은 아직 현장 사진이 없어요. 3D 미리보기와 같은 방향으로 찍은 사진을 올려 주세요.</p>${picker}</div><div class="panel-actions">${button('사진 올리기', 'open-photo', 'primary grow')}</div></div>`;
  const { review, stale } = evidenceState(evidence);
  const head = `${title}<p class="muted small">${escape(photoMeta({ ...evidence, eyeHeightM: evidence.eyeHeightM ?? 1.2 }, { year: false }))}</p><div>${button('다른 사진 올리기', 'open-photo', 'text')}</div>${picker}<hr class="rule">`;
  if (stale) return `<div class="panel"><div class="panel-body">${head}<p class="note warn">배치가 바뀌어서 이 사진으로는 대조할 수 없어요. 지금 배치에서 다시 찍어 올려 주세요.</p></div><div class="panel-actions">${button('사진 올리기', 'open-photo', 'primary grow')}</div></div>`;
  const id = escape(evidence.id);
  // Whether a photo is shown to the audience is fixed when it is uploaded (the API has no
  // way to change it later), so the Figma checkbox here is a read-only line instead.
  return `<form class="panel" id="review-form-${id}"><div class="panel-body">${head}
    ${textarea(`review-note-${id}`, '판단 메모', review?.note || '', { required: true, max: 800, rows: 4, className: 'memo tall', placeholder: '예: 난간 위치와 높이가 사진과 같아요.' })}
    <p class="muted small">${evidence.sharePhoto ? '관객 화면에도 보여 주는 사진이에요.' : '운영자만 보는 사진이에요.'}${review ? ` 마지막 판단은 ‘${review.status === 'matched' ? '사진과 일치' : '차이 있음'}’이에요.` : ''}</p>
  </div><div class="panel-actions"><button type="submit" name="status" value="mismatch" class="button outline">차이 있음</button><button type="submit" name="status" value="matched" class="button primary grow">사진과 일치</button></div></form>`;
}

function statValue(stats, key) { return typeof stats[key] === 'number' && Number.isFinite(stats[key]) ? stats[key].toLocaleString('ko-KR') : '—'; }
function publicUrl(value, fallback) {
  try {
    const url = new URL(value || fallback, window.location.origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin !== window.location.origin) return new URL(fallback, window.location.origin).href;
    return url.href;
  } catch { return new URL(fallback, window.location.origin).href; }
}
function publishPanel() {
  const publication = state.event.publication, live = livePublication();
  if (live && !state.republish) return publishedPanel(live);
  const count = selection('publish').size;
  return `<form class="panel" id="publish-form"><div class="panel-body"><h2 class="panel-title">게시</h2>
    ${publication?.stale ? '<p class="note warn">배치나 회차가 바뀌어서 게시가 멈췄어요. 다시 게시하면 새 링크가 나와요.</p>' : ''}
    ${live ? '<p class="muted small">다시 게시하면 지금 링크는 더 쓸 수 없고 새 링크가 나와요.</p>' : ''}
    <div class="field choice-field">${label('공개 방식')}${choices('publication-mode', [['reviewed', '사진 확인 마친 좌석으로 공개', '고른 좌석 모두 ‘대조’에서 사진과 일치해야 게시돼요.'], ['demo', '검수 전 시연으로 공개', '사진 대조 없이 게시돼요. 흐름을 보여 줄 때 써요.']], 'reviewed')}</div>
    ${field('publication-reviewer', '게시 책임자', '', { required: true, max: 80, placeholder: '이름을 적어 주세요' })}
    ${field('publication-origins', '위젯을 넣을 예매 사이트', '', { placeholder: 'https://tickets.example.com', help: '여러 곳이면 쉼표로 나눠 적어 주세요.' })}
    <hr class="rule">
    ${check('publication-rights', '도면과 사진을 게시할 권한을 확인했어요', false, true)}
  </div><div class="panel-actions">${live ? button('취소', 'cancel-republish', 'text muted') : ''}${submit(`${count}개 좌석 게시하기`, 'primary grow', count ? '' : 'data-off')}</div></form>`;
}
function publishedPanel(publication) {
  const query = `publication=${pathId(publication.slug)}`;
  const viewerUrl = publicUrl(publication.viewerUrl, `/viewer.html?${query}`);
  const integrationUrl = new URL(`/integration.html?${query}`, location.origin).href;
  // The embed script turns the element into the widget's iframe and sizes it
  // from the widget's `resize` messages, so no fixed height can be too short
  // (a phone needs more than a desktop). The booking page's seat map calls
  // `element.sightcheck.selectSeat(label)`. Older pasted iframes still work.
  const embedCode = `<div data-sightcheck-publication="${escape(publication.slug)}" style="max-width:460px"></div>\n<script src="${escape(new URL('/sightcheck-embed.js', location.origin).href)}"></script>`;
  const stats = state.stats.get(state.event.id) || state.event.stats || {};
  return `<div class="panel"><div class="panel-body"><h2 class="panel-title">게시했어요</h2>
    <p class="muted small">${escape(shortDate(publication.publishedAt))} 게시 · ${publication.mode === 'demo' ? '검수 전 시연' : '사진 확인 마친 좌석'}</p>
    <div class="field">${label('관객용 링크')}<div class="copy-row"><input class="input" id="viewer-url" readonly value="${escape(viewerUrl)}" aria-label="관객용 링크">${button('복사', 'copy-viewer', 'outline compact')}</div></div>
    <div class="field code-field">${label('예매 사이트에 넣을 코드')}<textarea class="input code" id="embed-code" readonly rows="${Math.max(3, Math.ceil(embedCode.length / 40))}" aria-label="예매 사이트에 넣을 코드">${escape(embedCode)}</textarea><div>${button('코드 복사', 'copy-embed', 'outline compact')}</div></div>
    <hr class="rule">
    <a class="link" href="${escape(viewerUrl)}" target="_blank" rel="noopener">관객 화면 열어 보기 ↗</a>
    <a class="link" href="${escape(integrationUrl)}" target="_blank" rel="noopener">예매 화면 예시 열어 보기 ↗</a>
    <p class="muted small">조회 ${statValue(stats, 'view')}회 · 좌석 비교 ${statValue(stats, 'compare')}회 ${button('새로 보기', 'refresh-stats', 'text inline')}</p>
    <div>${button('좌석 바꿔서 다시 게시하기', 'republish', 'text')}</div>
  </div><div class="panel-actions column"><p class="muted small">배치나 회차를 바꾸면 게시가 자동으로 멈춰요. 다시 게시하면 새 링크가 나와요.</p>${button('게시 중지', 'unpublish', 'outline')}</div></div>`;
}

// ---- seat map ----------------------------------------------------------------------
function seatRows() {
  const order = [], groups = new Map();
  for (const seat of seats()) {
    const key = `${seat.section}\u0000${seat.row}`;
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key).push(seat);
  }
  const sections = [...new Set(seats().map(seat => seat.section))];
  order.sort((a, b) => { const [sa, ra] = a.split('\u0000'), [sb, rb] = b.split('\u0000'); return sections.indexOf(sa) - sections.indexOf(sb) || Number(ra) - Number(rb); });
  return order.map(key => groups.get(key).sort((a, b) => a.x - b.x));
}
const legend = extra => `<div class="legend"><span><i class="matched"></i>일치</span><span><i class="mismatch"></i>차이 있음</span><span><i></i>대조 전</span>${extra ? `<span><i class="marked"></i>${escape(extra)}</span>` : ''}</div>`;
function seatMapParts() {
  const step = state.step, published = step === 'publish' && livePublication() && !state.republish;
  let caption, tools = '', key = '', mode;
  if (step === 'space' && state.tab.space === 'floor') {
    mode = 'floor'; caption = '높이를 바꿀 좌석을 골라 주세요';
    tools = `${button('줄 단위로 고르기', 'row-mode', 'text toggle', `aria-pressed="${state.rowMode}"`)}${button('선택 해제', 'floor-clear', 'text muted')}`;
  } else if (step === 'space') { mode = 'preview'; caption = `도면에서 불러온 좌석 ${seats().length}석`; }
  else if (step === 'layout') { mode = 'preview'; caption = '좌석을 누르면 그 자리 시점으로 바뀌어요'; }
  else if (step === 'review') { mode = 'review'; caption = '대조할 좌석을 눌러 주세요'; key = legend(); }
  else if (published) { mode = 'published'; caption = '관객에게 공개 중인 좌석'; key = legend('공개 중'); }
  else {
    mode = 'publish'; caption = '공개할 좌석을 골라 주세요'; key = legend('공개할 좌석');
    tools = `${button('일치한 좌석 모두 고르기', 'scope-matched', 'text')}${button('선택 해제', 'scope-clear', 'text muted')}`;
  }
  const marked = mode === 'floor' ? selection('floor') : mode === 'publish' ? selection('publish') : mode === 'published' ? new Set(livePublication().seatLabels || []) : new Set();
  const withStatus = ['review', 'publish', 'published'].includes(mode);
  // The 공간 overview shows the whole venue, so no seat is marked as the
  // current one until the operator picks a seat (which leaves the overview).
  const showCurrent = mode === 'review' || (mode === 'preview' && !(step === 'space' && state.view.mode === 'overview'));
  const list = seatRows();
  const starts = list.map((row, i) => i > 0 && row[0].section !== list[i - 1][0].section);
  // Floor picks covering whole rows are boxed per row instead of per seat;
  // a box joins the one above when that row is boxed too and as wide.
  const whole = list.map(row => mode === 'floor' && row.every(seat => marked.has(seat.label)));
  const joinsUp = list.map((row, i) => whole[i] && i > 0 && whole[i - 1] && !starts[i] && list[i - 1].length === row.length);
  const band = i => !whole[i] ? '' : joinsUp[i] && joinsUp[i + 1] ? 'mid' : joinsUp[i] ? 'end' : joinsUp[i + 1] ? 'start' : 'single';
  const rows = list.map((row, i) => `<div class="seat-row${starts[i] ? ' section-start' : ''}"${whole[i] ? ` data-band="${band(i)}"` : ''}>${row.map(seat => {
    const title = seatTitle(seat), current = showCurrent && seat.label === state.selectedSeat, isMarked = marked.has(seat.label);
    return `<button type="button" class="seat ${withStatus ? seatReviewStatus(seat.label) : ''}" data-seat="${escape(seat.label)}" data-seat-mode="${mode}" ${current ? 'data-current' : ''} ${isMarked && !whole[i] ? 'data-marked' : ''} aria-pressed="${current || isMarked}" data-tip="${escape(title)}" aria-label="${escape(title)}"></button>`;
  }).join('')}</div>`).join('');
  return { caption, body: `<div class="seat-map-inner">${tools ? `<div class="seat-tools">${tools}</div>` : ''}<div class="seat-area"><div class="stage-bar">STAGE</div><div class="seat-rows">${rows}</div></div>${key}</div>` };
}

// ---- original seat plan picture ---------------------------------------------------------
// The venue's own seat plan picture (Figma 64:2 … 64:670), for operators only.
// The seat-map panel switches between the schematic seats (좌석) and the
// picture (원본 도면) in every step. The choice is kept per show for this
// session and starts at 좌석; in the picture view the step's seat tools and
// legend are hidden, as the picture is view-only.
const PLAN_TYPES = 'image/png,image/jpeg,image/webp';
const planPicture = () => state.event?.planImage || null;
const mapView = () => (state.event && state.mapViews.get(state.event.id)) || 'seats';
// The asset route is no-store, so a picture is fetched once and the panel and
// the dialog share its blob: URL, revoked when the picture or the show changes.
const plan = { assetId: '', url: '', promise: null, sequence: 0 };
let panelPlan = null, dialogPlan = null, planOpener = null;
function releasePlan() {
  plan.sequence++;
  if (plan.url) URL.revokeObjectURL(plan.url);
  Object.assign(plan, { assetId: '', url: '', promise: null });
}
function planSource(picture) {
  if (plan.assetId !== picture.assetId) {
    releasePlan();
    const sequence = plan.sequence;
    plan.assetId = picture.assetId;
    plan.promise = fetch(`/api/v1/assets/${pathId(picture.assetId)}`, { credentials: 'same-origin', cache: 'no-store' })
      .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.blob(); })
      .then(blob => { if (sequence !== plan.sequence) throw new Error('replaced'); plan.url = URL.createObjectURL(blob); return plan.url; });
    // Each view shows its own error state; this only keeps the rejection handled.
    plan.promise.catch(() => {});
  }
  return plan.promise;
}
// Points a view at the current picture, or at nothing; the view keeps its zoom
// while the picture stays the same.
function showPicture(holder, picture) {
  if (!holder || holder.assetId === (picture?.assetId || '')) return;
  holder.assetId = picture?.assetId || '';
  holder.view.setSource(picture ? planSource(picture) : null, picture?.name);
}
function syncPlanViews() {
  const picture = planPicture();
  if (plan.assetId && plan.assetId !== picture?.assetId) releasePlan();
  if (!ready()) { panelPlan?.view.destroy(); panelPlan = null; closePlanDialog(); return; }
  const visible = mapView() === 'plan' && !!picture;
  if (visible && !panelPlan) panelPlan = { view: createPlanView($('#plan-host')), assetId: '' };
  // A hidden view lets go of its picture only when the picture changed.
  if (visible || panelPlan?.assetId !== picture?.assetId) showPicture(panelPlan, visible ? picture : null);
  if (!$('#plan-dialog').open) return;
  if (!picture) { closePlanDialog(); return; }
  $('#plan-dialog-name').textContent = picture.name;
  $('#plan-dialog-name').title = picture.name;
  showPicture(dialogPlan, picture);
  setUploadLabel($('#plan-dialog label[for="plan-file-replace"]'), '다른 그림으로 바꾸기');
}
const setUploadLabel = (label, text) => { if (label) label.textContent = state.planUploading ? '올리는 중이에요…' : text; };
function planEmptyView() {
  return `<div class="plan-empty" id="plan-empty" hidden><div class="plan-empty-inner">
    <div class="plan-empty-text"><p>원본 도면이 아직 없어요</p><p class="small">공연장이 공개한 좌석 배치도 그림을 올리면 여기서 확대해 볼 수 있어요.</p></div>
    <div><input id="plan-file" class="visually-hidden" type="file" accept="${PLAN_TYPES}"><label class="button outline compact" for="plan-file">원본 도면 올리기</label></div>
    <p class="plan-notice" id="plan-notice" role="alert" hidden></p>
    <p class="small">PNG, JPG, WebP 그림을 올릴 수 있어요. 운영자에게만 보이고, 관객 화면에는 나오지 않아요.</p>
  </div></div>`;
}
function mapToolbar(caption) {
  const view = mapView(), picture = planPicture(), text = view === 'plan' ? picture?.name || '' : caption;
  const option = (id, name) => `<button type="button" class="map-switch-option" data-map-view="${id}" aria-pressed="${view === id}">${name}</button>`;
  return `<div class="map-switch" role="group" aria-label="좌석도 보기">${option('seats', '좌석')}${option('plan', '원본 도면')}</div><p class="seat-map-caption" title="${escape(text)}">${escape(text)}</p>${view === 'plan' && picture ? button('크게 보기', 'open-plan', 'text') : ''}`;
}
// Only the toolbar and the schematic are drawn anew; the picture view and the
// empty state (with its file input) stay, so zoom and focus survive re-renders.
function renderSeatMap() {
  if (!ready()) { $('#seat-map-toolbar').innerHTML = ''; $('#seat-map-body').innerHTML = ''; $('#plan-panel').hidden = true; syncPlanViews(); return; }
  const inPlan = mapView() === 'plan', picture = planPicture(), parts = seatMapParts();
  $('#seat-map').classList.toggle('is-plan', inPlan);
  $('#seat-map-toolbar').innerHTML = mapToolbar(parts.caption);
  $('#seat-map-body').hidden = inPlan;
  $('#seat-map-body').innerHTML = inPlan ? '' : parts.body;
  $('#plan-panel').hidden = !inPlan;
  $('#plan-host').hidden = !picture;
  $('#plan-empty').hidden = !!picture;
  if (state.planNotice && state.planNotice.eventId !== state.event.id) state.planNotice = null;
  $('#plan-notice').hidden = !state.planNotice;
  $('#plan-notice').innerHTML = state.planNotice ? `<strong>${escape(state.planNotice.title)}</strong> ${escape(state.planNotice.message)}` : '';
  setUploadLabel($('#plan-empty label[for="plan-file"]'), '원본 도면 올리기');
  syncPlanViews();
}
// Upload errors from the panel are shown in the panel's empty state, next to the
// button the operator just used; with a dialog open they go into the dialog.
function panelNotice(message, tone = 'error', title = '') {
  if ($('#dialog').open || $('#plan-dialog').open || !state.event) { notify(message, tone, title); return; }
  state.planNotice = { eventId: state.event.id, message, title: title || '원본 도면을 올리지 못했어요' };
  renderSeatMap();
}
// Sets or removes the picture. It is not part of the layout, so a newer revision
// (another operator saved meanwhile) is no reason to refuse it: the latest
// version is loaded the usual way (a real edit conflict is still reported) and
// the request is sent once more. Unsaved typing and model changes stay unsaved.
async function planRequest(method, payload = {}) {
  const id = state.event.id;
  const send = () => api(`/events/${pathId(id)}/plan-image`, { method, body: { ...payload, expectedRevision: state.event.revision } });
  let result;
  try { result = await send(); }
  catch (error) {
    if (error.status !== 409) throw error;
    await recoverConflict(id);
    if (state.event?.id !== id || (method === 'DELETE' && !planPicture())) return;
    result = await send();
  }
  await acceptEvent(result.event);
}
async function uploadPlan(input, where) {
  const file = input.files[0];
  input.value = '';
  if (!file || !ready() || state.busy || state.loading) return;
  const report = where === 'dialog' ? notify : panelNotice, replacing = !!planPicture(), eventId = state.event.id;
  state.planNotice = null;
  let payload;
  try { payload = await readPlanFile(file); }
  catch (error) { if (state.event?.id === eventId) report(error.message, 'error', '원본 도면을 올리지 못했어요'); return; }
  // Reading a large picture takes a moment; a show picked meanwhile must not get this picture.
  if (state.event?.id !== eventId) { toast('공연을 바꿔서 원본 도면은 올리지 않았어요.'); return; }
  state.planUploading = true; renderSeatMap();
  try { await mutation(() => planRequest('PUT', payload), replacing ? '원본 도면을 바꿨어요.' : '원본 도면을 올렸어요.', report); }
  finally { state.planUploading = false; renderSeatMap(); applyBusy(); }
}
function openPlanDialog(opener) {
  if (!planPicture()) return;
  planOpener = opener;
  const dialog = $('#plan-dialog');
  dialog.innerHTML = `<div class="plan-dialog-head"><div class="plan-dialog-title">${label('원본 도면')}<h2 class="plan-dialog-name" id="plan-dialog-name"></h2></div>${button('닫기', 'close-plan', 'text')}</div>
    <div class="plan-dialog-view" id="plan-dialog-host"></div>
    <div class="dialog-actions plan-dialog-actions"><p class="plan-dialog-note">운영자에게만 보이고, 관객 화면에는 나오지 않아요.</p>${button('지우기', 'delete-plan', 'text muted')}<span class="plan-file"><input id="plan-file-replace" class="visually-hidden" type="file" accept="${PLAN_TYPES}"><label class="button outline compact" for="plan-file-replace">다른 그림으로 바꾸기</label></span></div>`;
  dialog.showModal();
  dialogPlan = { view: createPlanView($('#plan-dialog-host'), { inset: 16 }), assetId: '' };
  syncPlanViews(); applyBusy();
  // Keyboard zoom works at once; Tab reaches 닫기 and the actions.
  dialog.querySelector('.plan-view__viewport').focus();
}
function closePlanDialog() { if ($('#plan-dialog').open) $('#plan-dialog').close(); }
function planDialogClosed() {
  dialogPlan?.view.destroy(); dialogPlan = null;
  $('#operator-app').append($('#toast'));
  $('#plan-dialog').replaceChildren();
  // Back to the button that opened it, or to the upload button once the picture is gone.
  const target = planOpener?.isConnected ? planOpener : $(planPicture() ? '[data-action="open-plan"]' : '#plan-file');
  planOpener = null;
  if (target && !target.closest('[hidden]')) target.focus();
}

// ---- 3D and photo views -------------------------------------------------------------
function photoView() {
  const evidence = currentEvidence();
  if (evidence?.assetId) return `<img src="/api/v1/assets/${pathId(evidence.assetId)}" alt="${escape(`${seatTitle(currentSeat())} 현장 사진`)}"><span class="tag">현장 사진 · ${escape(shortDate(evidence.capturedAt))}</span>`;
  return `<div class="photo-empty"><p>사진을 올리면 3D와 나란히 비교할 수 있어요.</p>${button('사진 올리기', 'open-photo', 'outline compact')}</div><span class="tag">현장 사진</span>`;
}
function renderViews() {
  if (!ready()) { preview?.destroy?.(); preview = null; previewKey = ''; $('#scene').replaceChildren(); $('#scene-labels').innerHTML = ''; return; }
  const d = draft(), allSeats = seats(), allTargets = targets(d.model), step = state.step;
  if (!allSeats.some(seat => seat.label === state.selectedSeat)) state.selectedSeat = allSeats[0]?.label || '';
  if (!allTargets.some(target => target.id === state.targetId)) state.targetId = d.model.activeTargetId || allTargets[0]?.id || '';
  if (step === 'review') state.view.mode = 'seat';
  $('#views').hidden = step === 'publish';
  $('#photo-view').hidden = step !== 'review';
  if (step === 'review') $('#photo-view').innerHTML = photoView();
  $('#view-toggle').hidden = step === 'review';
  document.querySelectorAll('[data-view]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.view === state.view.mode)));
  const index = Math.max(0, allSeats.findIndex(seat => seat.label === state.selectedSeat));
  state.view.selected = index; state.view.targetId = state.targetId;
  const seat = allSeats[index];
  $('#scene-tag').textContent = step === 'review' ? '3D 예상 시야' : state.view.mode === 'overview' ? '공간 전체' : `${seatTitle(seat)} 시점`;
  try {
    const key = `${state.event.id}:${JSON.stringify(d.model)}`;
    if (!preview) {
      $('#scene').replaceChildren();
      preview = new VenueViewer($('#scene'), () => {});
      preview.onRender = placeLabels;
    }
    if (key !== previewKey) { preview.rebuild(d.model, 'theatre'); previewKey = key; }
    preview.setView({ ...state.view, highlightObstacle: step === 'layout' && state.tab.layout === 'obstacles' ? state.obstacleId : '' });
    const result = Model.analyzeSightline(d.model, seat, 'theatre', 1.2, state.targetId);
    $('#result-chip').hidden = state.view.mode !== 'seat' || preview.unavailable;
    $('#result-chip').textContent = `${result.visible}%가 보여요`;
  } catch (error) {
    $('#result-chip').hidden = false;
    $('#result-chip').textContent = '미리보기를 그리지 못했어요';
    console.error(error);
  }
}
// Names over the obstacles, and the stage width in the 공간 overview. Runs after each frame.
function placeLabels() {
  const layer = $('#scene-labels'), d = draft();
  if (!layer || !preview || !d || preview.unavailable) return;
  const box = $('#scene').getBoundingClientRect(), inside = p => p && p.x > 12 && p.x < box.width - 12 && p.y > 12 && p.y < box.height - 12;
  let html = '';
  for (const item of obstacles(d.model)) {
    const p = preview.project([item.position[0], item.position[1] + item.size[1] / 2, item.position[2]]);
    if (inside(p)) html += `<span class="obstacle-label" style="left:${p.x}px;top:${p.y}px">${escape(item.name)}</span>`;
  }
  if (state.step === 'space' && state.view.mode === 'overview') {
    const m = d.model, h = m.stageHeight ?? .6, a = preview.project([-m.stageWidth / 2, h, .4]), b = preview.project([m.stageWidth / 2, h, .4]);
    if (inside(a) && inside(b)) html += `<span class="dimension" style="left:${a.x}px;top:${a.y - 8}px;width:${b.x - a.x}px"></span><span class="dimension-label" style="left:${(a.x + b.x) / 2}px;top:${a.y - 14}px">무대 폭 ${metres(m.stageWidth)}m</span>`;
  }
  layer.innerHTML = html;
}

// ---- dialogs ------------------------------------------------------------------------
function photoPicker(photo) {
  const pick = (text, style = 'outline compact') => `<label class="button ${style}" for="photo-file">${text}</label>`;
  if (photo?.processing) return '<p class="muted small">사진을 JPEG로 바꾸고 있어요…</p>';
  if (photo?.dataUrl) return `<img class="thumb" src="${escape(photo.dataUrl)}" alt=""><span class="file-info"><span>${escape(photo.name)}</span><small>JPEG · ${(photo.bytes / 1_000_000).toFixed(1)}MB</small></span>${pick('다시 고르기', 'text')}`;
  return `<span class="file-info"><span>${photo?.error ? escape(photo.error) : '사진을 골라 주세요'}</span><small>JPEG·PNG·WebP · 올릴 때 1.5MB 이하 JPEG로 바뀌어요</small></span>${pick('사진 고르기')}`;
}
// Deleting and stopping a publication act at once, so each asks first.
function confirmView(kind) {
  const m = draft().model, stops = livePublication() ? ' 게시 중인 위젯은 배치가 바뀌어서 멈춰요.' : '';
  const object = name => `‘${name}’${hasFinalConsonant(name) ? '을' : '를'}`;
  const [title, message, action, text] = kind === 'delete-obstacle'
    ? [`${object(obstacles(m).find(o => o.id === state.obstacleId)?.name || '이 설치물')} 지울까요?`, `지우면 바로 저장돼요.${stops}`, 'confirm-delete-obstacle', '삭제']
    : kind === 'delete-target'
      ? [`${object(targets(m).find(t => t.id === state.targetId)?.name || '이 관람대상')} 지울까요?`, `지우면 바로 저장돼요.${stops}`, 'confirm-delete-target', '삭제']
      : kind === 'delete-plan'
        ? ['원본 도면을 지울까요?', `‘${planPicture()?.name || '원본 도면'}’ 그림을 이 공연에서 지워요. 좌석과 게시에는 영향이 없어요.`, 'confirm-delete-plan', '지우기']
        : kind === 'conflict'
          ? ['최신 내용을 불러올까요?', `${CONFLICT_TITLE}. 불러오면 저장하지 않은 내 변경은 사라져요.`, 'confirm-reload', '불러오기']
          : ['게시를 멈출까요?', '관객 위젯에는 시야 안내를 멈췄다는 말만 나와요. 다시 게시하면 새 링크가 나와요.', 'confirm-unpublish', '게시 중지'];
  return `<div class="stack"><h2 class="dialog-title">${escape(title)}</h2><p class="muted">${escape(message)}</p>
    <div class="dialog-actions">${button('취소', 'close-dialog', 'text muted')}${button(text, action, 'primary')}</div></div>`;
}
function dialogView(kind) {
  if (['delete-obstacle', 'delete-target', 'unpublish', 'conflict', 'delete-plan'].includes(kind)) return confirmView(kind);
  if (kind === 'project') return projectForm({ dialog: true });
  if (kind === 'event') return eventForm({ dialog: true });
  if (kind === 'import') return `<form id="import-form" class="stack"><h2 class="dialog-title">다른 도면 불러오기</h2><p class="muted small">도면 변환 도구에서 내려받은 모델 파일을 고르거나, 내용을 붙여 넣어 주세요.</p><label class="field" for="model-file">${label('모델 파일')}<input class="input" id="model-file" type="file" accept=".json,application/json"></label>${textarea('model-json', '또는 모델 내용 붙여 넣기', '', { rows: 4 })}<p class="note warn">불러오면 이 공연의 좌석과 설치물이 바뀌어요. 바뀐 좌석은 현장 대조를 다시 해야 해요.</p><a class="link" href="/index.html" target="_blank" rel="noopener">도면 변환 도구 열기 ↗</a><div class="dialog-actions">${button('취소', 'close-dialog', 'text muted')}${submit('불러와서 저장')}</div></form>`;
  const d = draft();
  return `<form id="evidence-form" class="stack"><h2 class="dialog-title">${escape(seatTitle(currentSeat()))} 사진 올리기</h2><p class="muted small">3D 미리보기와 같은 방향으로, 앉은 눈높이(1.2m)에서 찍어 주세요.</p>
    ${d.dirty || d.pending.size ? '<p class="note warn">저장하지 않은 변경이 있어요. 먼저 저장해야 사진을 올릴 수 있어요.</p>' : ''}
    <input id="photo-file" class="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp"><div class="file-box" id="photo-preview">${photoPicker(photoDraft())}</div>
    <div class="row-2">${field('photo-captured-at', '찍은 날', localDate(), { type: 'date', required: true })}${field('photo-lens', '렌즈·카메라', '', { required: true, max: 100, placeholder: '예: 휴대폰 기본 1배' })}</div>
    ${textarea('photo-note', '찍을 때 상황', '', { required: true, max: 500, className: 'memo', placeholder: '예: 가을 공연 세트를 설치한 뒤, 무대 가운데를 보고 찍었어요.' })}
    ${check('photo-share', '관객 화면에도 이 사진 보여 주기 (찍힌 사람의 동의를 받았어요)')}
    <p class="muted small">위치 같은 사진 정보는 올릴 때 지워져요. 사진 속 얼굴과 글자는 그대로 남아요.</p>
    <div class="dialog-actions">${button('취소', 'close-dialog', 'text muted')}${submit('사진 올리기')}</div></form>`;
}
function openDialog(kind) {
  state.menu = null; renderMenu();
  state.dialog = kind;
  const dialog = $('#dialog');
  dialog.innerHTML = dialogView(kind);
  if (!dialog.open) dialog.showModal();
  applyBusy();
  dialog.querySelector('input:not([type="file"]):not(.visually-hidden), textarea')?.focus();
}
function closeDialog() { const dialog = $('#dialog'); if (dialog.open) dialog.close(); state.dialog = null; }

// ---- model and server ----------------------------------------------------------------
function model3(model) { return clone(Model.toVenueModel(model)); }
function applyModel(candidate, formId) {
  const validated = Model.validateModel(candidate);
  draft().model = validated; draft().dirty = true;
  if (formId) draft().pending.delete(formId);
  return validated;
}
function value(id) { return document.getElementById(id)?.value ?? ''; }
function number(id) {
  if (!value(id).trim()) throw new Error('빈 칸이 있어요. 숫자를 모두 적어 주세요.');
  const n = Number(value(id)); if (!Number.isFinite(n)) throw new Error('숫자로 적어 주세요.'); return n;
}
function readVector(prefix, length = 3) { return Array.from({ length }, (_, i) => number(`${prefix}-${i}`)); }
function ensureSaved() {
  if (draft()?.conflict) throw new Error(`${CONFLICT_TITLE}. 최신 내용을 불러온 뒤 다시 해 주세요.`);
  if (draft()?.dirty || draft()?.pending.size) throw new Error('저장하지 않은 변경이 있어요. 공간·배치에서 먼저 저장해 주세요. 대조와 게시는 저장된 배치를 기준으로 해요.');
}
function initializeDraft(event) {
  state.drafts.set(event.id, { model: clone(event.model), name: event.name, sessionLabel: event.sessionLabel || '', baseModel: JSON.stringify(event.model), baseName: event.name, baseSession: event.sessionLabel || '', dirty: false, pending: new Set(), conflict: false, baseRevision: event.revision });
}
async function acceptEvent(event, { replaceDraft = false } = {}) {
  if (!event?.id || !event.model) throw new Error('서버가 공연 모델을 보내지 않았어요.');
  try {
    // This serialization is shared with Repository.geometryHash; no browser-only geometry is used.
    const { seats, targets, activeTargetId, obstacles, venueType } = Model.toVenueModel(event.model);
    const bytes = new TextEncoder().encode(JSON.stringify({ seats, targets, activeTargetId, obstacles, venueType }));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    state.hashes.set(event.id, [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join(''));
  } catch { state.hashes.delete(event.id); }
  state.event = event;
  if (state.project?.id === event.projectId) {
    const events = state.project.events || [];
    const index = events.findIndex(item => item.id === event.id);
    if (index < 0) events.push(event); else events[index] = event;
    state.project.events = events;
    const summary = state.projects.find(p => p.id === event.projectId);
    if (summary) { summary.eventCount = events.length; summary.updatedAt = event.updatedAt; }
  }
  if (replaceDraft || !state.drafts.has(event.id)) initializeDraft(event);
  else {
    // Without local model changes the server version is taken as is; typed but
    // unsaved field values live in form memory and stay on screen. With local
    // changes and a server version that changed too, the local draft stays on
    // screen and saving is refused until the operator loads the latest
    // version (see conflictNotice). Revisions that only add photos, reviews,
    // publications or a seat plan picture do not change the model and are not
    // conflicts (editsChanged).
    const d = draft();
    const local = d.dirty || d.name !== d.baseName || d.sessionLabel !== d.baseSession;
    const moved = editsChanged(event, { model: d.baseModel, name: d.baseName, session: d.baseSession });
    if (!local) {
      d.model = clone(event.model); d.name = event.name; d.sessionLabel = event.sessionLabel || '';
      d.baseModel = JSON.stringify(event.model); d.baseName = event.name; d.baseSession = event.sessionLabel || '';
    } else if (moved) d.conflict = true;
    d.baseRevision = event.revision;
  }
  const labels = new Set(seats().map(seat => seat.label));
  for (const kind of ['floor', 'publish']) for (const label of [...selection(kind)]) if (!labels.has(label)) selection(kind).delete(label);
}

async function loadProject(id, eventId, { preserve = true } = {}) {
  if (preserve) captureForms();
  state.controller?.abort();
  const controller = state.controller = new AbortController(), sequence = ++state.sequence;
  state.loading = true; state.menu = null; state.republish = false; renderChrome(); renderMenu();
  try {
    const data = await api(`/projects/${pathId(id)}`, { signal: controller.signal });
    if (sequence !== state.sequence) return;
    if (!data.project || !Array.isArray(data.project.events)) throw new Error('공연장 응답에 공연 목록이 없어요.');
    state.project = data.project;
    const events = data.project.events;
    const wanted = events.find(e => e.id === eventId) || events[0];
    state.event = null;
    // GET /projects/:id returns each show whole, model included.
    if (wanted) await acceptEvent(wanted);
    state.selectedSeat = draft()?.selection?.selectedSeat || seats()[0]?.label || '';
    state.targetId = draft()?.selection?.targetId || draft()?.model.activeTargetId || '';
    state.obstacleId = draft()?.selection?.obstacleId || '';
    state.message = null;
    if (draft()?.conflict) conflictNotice();
  } catch (error) {
    if (sequence === state.sequence && error.name !== 'AbortError') notify(error.message);
  } finally {
    if (sequence === state.sequence) { state.loading = false; renderEditor({ capture: false }); if (state.step === 'publish' && state.event) await Promise.all([loadStats(), loadPublishedSeats()]); }
  }
}
async function boot() {
  captureForms(); state.loading = true; renderEditor({ capture: false });
  const sequence = ++state.sequence;
  try {
    const auth = await api('/auth');
    if (sequence !== state.sequence) return;
    state.auth = auth;
    if (auth.authenticated) {
      const result = await api('/projects');
      if (sequence !== state.sequence) return;
      if (!Array.isArray(result.projects)) throw new Error('공연장 목록 응답을 확인할 수 없어요.');
      state.projects = result.projects;
      const selected = result.projects.find(p => p.id === state.project?.id) || result.projects[0];
      state.loading = false;
      if (selected) { await loadProject(selected.id, state.event?.id, { preserve: false }); return; }
      state.project = null; state.event = null;
    }
    state.message = null;
  } catch (error) { notify(error.message); }
  finally { if (sequence === state.sequence) { state.loading = false; renderEditor({ capture: false }); } }
}
// The server's current version of a show, or null when the operator moved on meanwhile.
async function latestEvent(id) {
  const projectId = state.project?.id;
  const data = await api(`/projects/${pathId(projectId)}`);
  if (state.event?.id !== id || state.project?.id !== projectId) return null;
  return data.project?.events?.find(event => event.id === id) || null;
}
async function recoverConflict(id) {
  const event = await latestEvent(id);
  if (event) await acceptEvent(event);
}
const CONFLICT_TITLE = '다른 운영자가 이 공연을 바꿨어요';
function conflictNotice() {
  state.message = { tone: 'warn', title: CONFLICT_TITLE, message: '내 변경은 아직 저장되지 않았어요. 최신 내용을 불러와야 다시 저장할 수 있어요.', action: ['최신 내용 불러오기', 'open-conflict'] };
  renderMessage();
  if ($('#dialog').open) dialogAlert(state.message.message, 'warn', CONFLICT_TITLE);
}
// Saving over another operator's change is never offered: the only way on is
// to load the latest version, which drops the local changes.
function blockedByConflict() {
  if (!draft()?.conflict) return false;
  conflictNotice(); openDialog('conflict'); return true;
}
// Runs a server change; returns true when it succeeded. `report` shows its
// errors: the page banner or the open dialog by default (notify).
async function mutation(run, success = '', report = notify) {
  if (state.busy || state.loading) return false;
  captureForms(); const eventId = state.event?.id;
  state.busy = true; renderChrome();
  let ok = false;
  try {
    await run();
    ok = true; state.message = null;
    if (success) toast(success);
    // A change that is not a save (a plan picture) can succeed while the draft is in conflict.
    if (draft()?.conflict) conflictNotice();
  } catch (error) {
    if (error.status === 409 && eventId) {
      try { await recoverConflict(eventId); }
      catch (refreshError) { report(`${error.message} 최신 자료를 불러오지 못했어요: ${refreshError.message}`, 'error', '동시에 고친 내용이 있어요'); return false; }
      if (draft()?.conflict) conflictNotice();
      else report(`${error.message} 서버의 최신 자료를 불러왔고, 입력은 그대로 두었어요. 확인한 뒤 다시 저장해 주세요.`, 'warn', error.code === 'STALE_EVIDENCE' ? '지금 배치로 다시 찍어야 해요' : '다른 운영자가 바꾼 내용이 있어요');
    } else {
      if (error.status === 401) state.auth = { ...state.auth, authenticated: false };
      report(error.message, 'error', error.code ? `처리하지 못했어요 · ${error.code}` : '입력은 그대로 있어요');
    }
  } finally { state.busy = false; renderEditor({ capture: false }); }
  return ok;
}
// Saves the draft, or another model in its place (an import), which then
// becomes the draft only once the server has accepted it.
// A form save sends its candidate model (and name and session) without
// putting it in the draft first, so a failed save, a 409 included, leaves the
// draft as it was and the typing in form memory: saving again then applies
// the typing to whatever the server holds by then.
async function saveDraft(model = draft().model, { name = draft().name, sessionLabel = draft().sessionLabel, form = '' } = {}) {
  const d = draft();
  if (d.conflict) throw new Error(`${CONFLICT_TITLE}. 최신 내용을 불러온 뒤 다시 저장해 주세요.`);
  // Typed-but-unsaved values in other forms stay marked as unsaved after this save.
  const pending = new Set(d.pending); pending.delete(form);
  const result = await api(`/events/${pathId(state.event.id)}`, { method: 'PATCH', body: { expectedRevision: state.event.revision, model: Model.validateModel(model), name, sessionLabel } });
  await acceptEvent(result.event, { replaceDraft: true });
  draft().pending = pending;
}
const saveForm = (form, model, success, meta = {}) => mutation(async () => { await saveDraft(model, { ...meta, form }); forgetForm(form); }, success);
// Publications made before the summary listed its seats: read them from the public snapshot.
async function loadPublishedSeats() {
  const live = livePublication(), id = state.event?.id;
  if (!live || live.seatLabels) return;
  try {
    const data = await api(`/publications/${pathId(live.slug)}`);
    live.seatLabels = data.publication.model.seats.map(seat => seat.label);
    if (state.event?.id === id && state.step === 'publish') renderEditor();
  } catch { /* the map then marks no seats as live */ }
}
async function loadStats() {
  const id = state.event?.id, sequence = ++state.statsSequence;
  if (!id) return;
  try {
    const result = await api(`/events/${pathId(id)}/stats`);
    if (sequence !== state.statsSequence) return;
    state.stats.set(id, result.stats || {});
    if (state.event?.id === id && state.step === 'publish') renderEditor();
  } catch (error) { if (state.event?.id === id && sequence === state.statsSequence) notify(error.message, 'error', '이용 기록을 불러오지 못했어요'); }
}

function localDate() {
  const date = new Date(); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
async function encodePhoto(file) {
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('JPEG·PNG·WebP 사진을 골라 주세요.');
  if (file.size > 30_000_000) throw new Error('원본 사진은 30MB 이하로 골라 주세요.');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = objectUrl; await image.decode();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 100_000_000) throw new Error('사진이 너무 크거나 손상됐어요. 다른 사진을 골라 주세요.');
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
    let blob;
    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('이 브라우저에서는 사진을 바꿀 수 없어요. 다른 브라우저에서 다시 해 주세요.');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', Math.max(.5, .88 - attempt * .06)));
      if (!blob) throw new Error('JPEG 사진을 만들지 못했어요.');
      // The limit also covers the base64 data URL sent in the JSON request.
      if (blob.size <= MAX_PHOTO_BYTES && 4 * Math.ceil(blob.size / 3) + 23 <= MAX_PHOTO_BYTES) break;
      scale *= .82;
    }
    if (!blob || blob.size > MAX_PHOTO_BYTES || 4 * Math.ceil(blob.size / 3) + 23 > MAX_PHOTO_BYTES) throw new Error('사진을 1.5MB 이하로 줄이지 못했어요. 더 작은 사진을 골라 주세요.');
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('바꾼 사진을 읽지 못했어요.')); reader.readAsDataURL(blob);
    });
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('사진을 JPEG로 바꾸지 못했어요.');
    return { dataUrl, bytes: blob.size, name: file.name };
  } finally { URL.revokeObjectURL(objectUrl); }
}
async function choosePhoto(file) {
  const key = photoKey(), sequence = ++photoSequence;
  if (!key || !file) return;
  const previous = state.photos.get(key);
  const show = () => { if (photoKey() === key && $('#photo-preview')) $('#photo-preview').innerHTML = photoPicker(state.photos.get(key)); };
  state.photos.set(key, { ...previous, processing: true }); show();
  try {
    const encoded = await encodePhoto(file);
    if (sequence !== photoSequence) return;
    state.photos.set(key, { ...encoded, processing: false });
  } catch (error) {
    if (sequence !== photoSequence) return;
    state.photos.set(key, { processing: false, error: error.message });
  } finally { if (sequence === photoSequence) show(); }
}

// ---- events ----------------------------------------------------------------------------
async function handleSubmit(event) {
  const el = event.target.closest('form');
  if (!el) return;
  event.preventDefault();
  if (state.busy || state.loading) return;
  const id = el.id;
  try {
    if (id === 'login-form') {
      const token = value('auth-token');
      state.loginToken = token;
      await mutation(async () => { await api('/auth', { method: 'POST', body: { token } }); state.auth = { mode: 'token', authenticated: true }; state.loginToken = ''; }, '로그인했어요.');
      if (state.auth?.authenticated) await boot();
    } else if (id === 'project-form') {
      const name = value('project-create-name').trim();
      const ok = await mutation(async () => {
        const result = await api('/projects', { method: 'POST', body: { name, ...(state.projectModel ? { model: state.projectModel } : {}) } });
        state.project = result.project; state.event = null;
        state.projects.push({ id: result.project.id, name: result.project.name, updatedAt: result.project.updatedAt, eventCount: 0 });
        state.forms.delete(formKey()); state.projectModel = null;
      }, '공연장을 만들었어요. 첫 공연을 만들어 주세요.');
      if (ok) closeDialog();
    } else if (id === 'event-form') {
      const name = value('event-create-name').trim(), cloneEventId = value('event-clone-source');
      const ok = await mutation(async () => {
        const result = await api(`/projects/${pathId(state.project.id)}/events`, { method: 'POST', body: { name, ...(cloneEventId ? { cloneEventId } : {}) } });
        await acceptEvent(result.event, { replaceDraft: true });
        state.selectedSeat = seats()[0]?.label || ''; state.targetId = draft().model.activeTargetId || ''; state.obstacleId = '';
        state.step = 'space'; state.view.mode = 'overview'; state.forms.delete(formKey());
      }, '공연을 만들었어요. 적용 회차를 적고 저장해 주세요.');
      if (ok) closeDialog();
    } else if (id === 'space-form') {
      if (blockedByConflict()) return;
      const m = model3(draft().model), [width, depth, floor] = readVector('stage-size');
      checkSizes([width, depth, floor], ['폭', '깊이', '바닥'], '무대', SIZE_LIMITS.stage);
      m.venueType = radioValue('venue-type') || m.venueType; m.stageWidth = width; m.stageDepth = depth; m.stageHeight = floor;
      await saveForm(id, m, '공간 정보를 저장했어요.', { name: value('event-name').trim(), sessionLabel: value('event-session').trim() });
    } else if (id === 'floor-form') {
      if (blockedByConflict()) return;
      const labels = selection('floor');
      if (!labels.size) throw new Error('바닥 높이를 바꿀 좌석을 먼저 골라 주세요.');
      const height = number('seat-floor'), m = model3(draft().model);
      m.seats = m.seats.map(seat => labels.has(seat.label) ? { ...seat, floor: height } : seat);
      await saveForm(id, m, `${labels.size}석의 바닥 높이를 저장했어요.`);
    } else if (id === 'obstacle-form') {
      if (blockedByConflict()) return;
      const m = model3(draft().model), previous = m.obstacles.find(o => o.id === state.obstacleId);
      if (!previous) throw new Error('고친 설치물을 찾지 못했어요. 다시 골라 주세요.');
      const item = { ...previous, name: value('obstacle-name').trim(), size: readVector('obstacle-size'), position: readVector('obstacle-position') };
      checkSizes(item.size, ['폭', '높이', '깊이'], '설치물', SIZE_LIMITS.obstacle);
      m.obstacles = m.obstacles.map(o => o.id === previous.id ? item : o);
      await saveForm(id, m, '설치물을 저장했어요.');
    } else if (id === 'target-form') {
      if (blockedByConflict()) return;
      const m = model3(draft().model), previous = m.targets.find(t => t.id === state.targetId);
      if (!previous) throw new Error('고친 관람대상을 찾지 못했어요. 다시 골라 주세요.');
      const item = { ...previous, name: value('target-name').trim(), size: readVector('target-size', 2), position: readVector('target-position') };
      checkSizes(item.size, ['폭', '높이'], '관람대상', SIZE_LIMITS.target);
      m.targets = m.targets.map(t => t.id === previous.id ? item : t);
      if ($('#target-default').checked) m.activeTargetId = item.id;
      await saveForm(id, m, '관람대상을 저장했어요.');
    } else if (id === 'import-form') {
      if (blockedByConflict()) return;
      const file = $('#model-file').files[0], text = value('model-json').trim();
      if (!file && !text) throw new Error('모델 파일을 고르거나 내용을 붙여 넣어 주세요.');
      if (file && text) throw new Error('모델 파일과 붙여 넣기 중 하나만 써 주세요.');
      if (file?.size > 5_000_000) throw new Error('모델 파일은 5MB 이하로 골라 주세요.');
      const source = file ? await file.text() : text;
      let model; try { model = JSON.parse(source); } catch { throw new Error('모델 내용을 읽지 못했어요. 쉼표와 괄호를 확인해 주세요.'); }
      // The draft keeps its model and picks until the save succeeds, so a failed
      // import leaves nothing half-applied.
      const imported = Model.validateModel(model);
      const ok = await mutation(async () => {
        await saveDraft(imported);
        // Typing and unsaved flags for the old seats and obstacles no longer apply.
        forgetShow(state.event.id, ['space', 'layout']); draft().pending.clear();
        state.targetId = draft().model.activeTargetId || ''; state.obstacleId = ''; state.selectedSeat = seats()[0]?.label || '';
      }, '도면을 불러와 저장했어요. 3D로 확인해 주세요.');
      if (ok) closeDialog();
    } else if (id === 'evidence-form') {
      ensureSaved();
      const photo = photoDraft(), key = photoKey();
      if (photo?.processing) throw new Error('사진을 바꾸는 중이에요. 끝난 뒤 올려 주세요.');
      if (!photo?.dataUrl) throw new Error('올릴 사진을 골라 주세요.');
      if (Number.isNaN(new Date(value('photo-captured-at')).getTime())) throw new Error('찍은 날을 확인해 주세요.');
      const seatLabel = currentSeat().label;
      const body = { expectedRevision: state.event.revision, seatLabel, targetId: state.targetId || state.event.model.activeTargetId, photoDataUrl: photo.dataUrl, capturedAt: value('photo-captured-at'), eyeHeightM: 1.2, lens: value('photo-lens').trim(), note: value('photo-note').trim(), sharePhoto: $('#photo-share').checked };
      const ok = await mutation(async () => {
        const result = await api(`/events/${pathId(state.event.id)}/evidence`, { method: 'POST', body });
        await acceptEvent(result.event); state.photos.delete(key); state.selectedSeat = seatLabel;
      }, '사진을 올렸어요. 3D와 비교해 판단해 주세요.');
      if (ok) closeDialog();
    } else if (id.startsWith('review-form-')) {
      ensureSaved();
      const evidenceId = id.slice('review-form-'.length), status = event.submitter?.value;
      if (!['matched', 'mismatch'].includes(status)) throw new Error('‘사진과 일치’나 ‘차이 있음’ 중 하나를 눌러 주세요.');
      const body = { expectedRevision: state.event.revision, evidenceId, status, note: value(`review-note-${evidenceId}`).trim() };
      await mutation(async () => { const result = await api(`/events/${pathId(state.event.id)}/reviews`, { method: 'POST', body }); await acceptEvent(result.event); forgetForm(id); }, status === 'matched' ? '일치로 기록했어요.' : '차이를 기록했어요. 배치를 고친 뒤 다시 대조해 주세요.');
    } else if (id === 'publish-form') {
      ensureSaved();
      if (!state.event.sessionLabel?.trim() || state.event.sessionLabel === NO_SESSION) throw new Error('공간 단계에서 적용 회차를 먼저 적고 저장해 주세요.');
      const seatLabels = seats().map(seat => seat.label).filter(label => selection('publish').has(label));
      if (!seatLabels.length) throw new Error('게시할 좌석을 하나 이상 골라 주세요.');
      const mode = radioValue('publication-mode'), reviewer = value('publication-reviewer').trim();
      const allowedOrigins = [...new Set(value('publication-origins').split(/[\s,]+/).filter(Boolean).map(line => {
        let url; try { url = new URL(line); } catch { throw new Error(`사이트 주소를 확인해 주세요: ${line}`); }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(`사이트 주소는 https://tickets.example.com처럼 경로 없이 적어 주세요: ${line}`);
        return url.origin;
      }))];
      if (!$('#publication-rights').checked || !reviewer) throw new Error('게시 책임자 이름과 게시 권한 확인이 필요해요.');
      await mutation(async () => {
        const result = await api(`/events/${pathId(state.event.id)}/publish`, { method: 'POST', body: { expectedRevision: state.event.revision, mode, seatLabels, rightsConfirmed: true, reviewer, allowedOrigins } });
        const publication = { ...(result.publication || result.event.publication) };
        publication.seatLabels ??= seatLabels;
        await acceptEvent({ ...result.event, publication });
        // The rights box is a fresh confirmation for every publication.
        state.republish = false; forgetFields('publication-rights');
      }, mode === 'demo' ? '검수 전 시연으로 게시했어요.' : '대조한 좌석을 게시했어요.');
    }
  } catch (error) { captureForms(); notify(error.message, 'error', '입력은 그대로 있어요'); renderChrome(); }
}

function toggleSeats(set, labels) {
  const all = labels.every(label => set.has(label));
  for (const label of labels) if (all) set.delete(label); else set.add(label);
}
async function handleClick(event) {
  if (state.menu && !event.target.closest('#menu, #crumb')) { state.menu = null; renderMenu(); }
  const el = event.target.closest('button');
  if (!el || el.type === 'submit' || state.busy || state.loading) return;
  try {
    if (el.dataset.nudgeFor) { nudge($(`#${el.dataset.nudgeFor}`), Number(el.dataset.delta)); return; }
    if (el.dataset.step) {
      captureForms(); state.step = el.dataset.step; state.view.mode = state.step === 'space' ? 'overview' : 'seat';
      renderEditor({ capture: false }); if (state.step === 'publish') await Promise.all([loadStats(), loadPublishedSeats()]); return;
    }
    if (el.dataset.tab) {
      // Typing in the other tab stays remembered (and unsaved), like a step switch.
      const [group, id] = el.dataset.tab.split(':');
      if (state.tab[group] !== id) { captureForms(); state.tab[group] = id; renderEditor({ capture: false }); }
      return;
    }
    if (el.dataset.view) {
      state.view.mode = el.dataset.view;
      // In 01 공간 the map marks the current seat only outside the overview.
      if (state.step === 'space') renderSeatMap();
      renderViews(); return;
    }
    if (el.dataset.mapView) {
      if (state.event && mapView() !== el.dataset.mapView) { state.mapViews.set(state.event.id, el.dataset.mapView); state.planNotice = null; renderSeatMap(); }
      document.querySelector(`[data-map-view="${el.dataset.mapView}"]`)?.focus();
      return;
    }
    if (el.dataset.eventId) { if (el.dataset.eventId !== state.event?.id) await loadProject(state.project.id, el.dataset.eventId); else { state.menu = null; renderMenu(); } return; }
    // The venue being edited keeps its current show; the menu just lists its shows.
    if (el.dataset.projectId) { if (el.dataset.projectId === state.project?.id) { state.menu = 'events'; renderMenu(); } else await loadProject(el.dataset.projectId); return; }
    if (el.dataset.seat) {
      const mode = el.dataset.seatMode, label = el.dataset.seat, focused = document.activeElement === el;
      if (mode === 'preview' || mode === 'review') {
        captureForms(); state.selectedSeat = label;
        // A seat pick means "show me this seat", so leave the overview camera.
        state.view.mode = 'seat';
        if (mode === 'review') renderEditor({ capture: false });
        else { renderSeatMap(); renderViews(); applyBusy(); }
      } else if (mode === 'floor') {
        const seat = seats().find(s => s.label === label);
        toggleSeats(selection('floor'), state.rowMode ? seats().filter(s => s.section === seat.section && s.row === seat.row).map(s => s.label) : [label]);
        captureForms(); if (!draft().pending.has('floor-form') || !selection('floor').size) { draft().pending.delete('floor-form'); forgetFields('seat-floor'); }
        renderEditor({ capture: false });
      } else if (mode === 'publish') { toggleSeats(selection('publish'), [label]); renderEditor(); }
      // The map is drawn anew, so keyboard focus moves to the same seat's new button.
      if (focused) document.querySelector(`#seat-map [data-seat="${CSS.escape(label)}"]`)?.focus();
      return;
    }
    if (el.dataset.obstacle || el.dataset.target) {
      captureForms();
      const form = el.dataset.obstacle ? 'obstacle-form' : 'target-form';
      // Picking another item drops what was typed into the previous one but never saved.
      if (draft().pending.delete(form)) toast('저장하지 않은 입력은 지웠어요.');
      if (el.dataset.obstacle) { state.obstacleId = el.dataset.obstacle; forgetFields('obstacle-'); }
      else { state.targetId = el.dataset.target; forgetFields('target-'); }
      renderEditor({ capture: false }); return;
    }
    const action = el.dataset.action;
    if (action === 'dismiss') { state.message = null; renderMessage(); }
    else if (action === 'toggle-menu') { state.menu = state.menu ? null : 'events'; renderMenu(); }
    else if (action === 'menu-projects' || action === 'menu-events') { state.menu = action === 'menu-projects' ? 'projects' : 'events'; renderMenu(); }
    else if (action === 'new-event') openDialog('event');
    else if (action === 'new-project') openDialog('project');
    else if (action === 'open-import') openDialog('import');
    else if (action === 'open-photo') openDialog('photo');
    else if (action === 'close-dialog') closeDialog();
    else if (action === 'refresh') await boot();
    else if (action === 'refresh-stats') await loadStats();
    else if (action === 'use-browser-model' || action === 'clear-project-model') {
      if (action === 'use-browser-model') {
        const stored = localStorage.getItem('sightcheck:model:v1');
        if (!stored) throw new Error('이 브라우저에 저장된 도면 변환 결과가 없어요. 도면 변환 도구에서 결과를 적용한 뒤 다시 눌러 주세요.');
        let model; try { model = JSON.parse(stored); } catch { throw new Error('저장된 변환 결과를 읽지 못했어요. 도면 변환 도구에서 다시 저장해 주세요.'); }
        state.projectModel = Model.validateModel(model);
      } else state.projectModel = null;
      const name = value('project-create-name');
      if (state.dialog === 'project') openDialog('project'); else renderEditor();
      $('#project-create-name').value = name || (state.projectModel?.name ?? '');
    } else if (action === 'row-mode') { state.rowMode = !state.rowMode; renderEditor(); }
    else if (action === 'floor-clear') { selection('floor').clear(); captureForms(); forgetFields('seat-floor'); draft().pending.delete('floor-form'); renderEditor({ capture: false }); }
    else if (action === 'scope-matched') { seats().filter(seat => seatReviewStatus(seat.label) === 'matched').forEach(seat => selection('publish').add(seat.label)); renderEditor(); }
    else if (action === 'scope-clear') { selection('publish').clear(); renderEditor(); }
    else if ((action === 'add-obstacle' || action === 'add-target' || action === 'delete-obstacle' || action === 'delete-target') && blockedByConflict()) return;
    else if (action === 'add-obstacle' || action === 'add-target') {
      captureForms(); const m = model3(draft().model);
      if (action === 'add-obstacle') {
        const item = { id: uid('object'), name: '새 설치물', position: [0, .5, 2], size: [1, 1, .2], rotation: [0, 0, 0], layout: 'all' };
        m.obstacles.push(item); state.obstacleId = item.id; draft().pending.delete('obstacle-form'); forgetFields('obstacle-');
      } else {
        const item = { id: uid('target'), name: '새 관람대상', position: [0, 2, -.25], size: [4, 2.4], rotation: [0, 0, 0] };
        m.targets.push(item); state.targetId = item.id; draft().pending.delete('target-form'); forgetFields('target-');
      }
      applyModel(m); renderEditor({ capture: false }); toast('추가했어요. 이름과 크기를 적고 저장해 주세요.');
    } else if (['delete-obstacle', 'delete-target', 'unpublish'].includes(action)) openDialog(action);
    else if (action === 'confirm-delete-obstacle' || action === 'confirm-delete-target') {
      closeDialog(); captureForms(); const m = model3(draft().model);
      if (action === 'confirm-delete-obstacle') { m.obstacles = m.obstacles.filter(o => o.id !== state.obstacleId); state.obstacleId = ''; draft().pending.delete('obstacle-form'); forgetFields('obstacle-'); }
      else {
        if (m.targets.length < 2) throw new Error('관람대상은 하나 이상 있어야 해요.');
        m.targets = m.targets.filter(t => t.id !== state.targetId);
        if (m.activeTargetId === state.targetId) m.activeTargetId = m.targets[0].id;
        state.targetId = m.targets[0].id; draft().pending.delete('target-form'); forgetFields('target-');
      }
      await mutation(() => saveDraft(m), '지우고 저장했어요.');
    } else if (action === 'republish') {
      state.republish = true; forgetFields('publication-rights');
      if (!selection('publish').size) for (const label of livePublication()?.seatLabels || []) selection('publish').add(label);
      renderEditor();
    } else if (action === 'cancel-republish') { state.republish = false; renderEditor(); }
    else if (action === 'open-conflict') openDialog('conflict');
    else if (action === 'open-plan') openPlanDialog(el);
    else if (action === 'close-plan') closePlanDialog();
    else if (action === 'delete-plan') openDialog('delete-plan');
    else if (action === 'confirm-delete-plan') {
      closeDialog();
      const ok = await mutation(() => planRequest('DELETE'), '원본 도면을 지웠어요.');
      if (ok) closePlanDialog();
    }
    else if (action === 'confirm-reload') await mutation(async () => {
      closeDialog();
      const id = state.event.id, event = await latestEvent(id);
      if (!event) return;
      await acceptEvent(event, { replaceDraft: true }); forgetShow(id);
    }, '최신 내용을 불러왔어요.');
    else if (action?.startsWith('copy-')) {
      const input = document.getElementById(action === 'copy-viewer' ? 'viewer-url' : 'embed-code');
      try { await navigator.clipboard.writeText(input.value); toast('복사했어요.'); }
      catch { input.focus(); input.select(); toast('자동 복사가 안 돼요. 선택된 내용을 직접 복사해 주세요.'); }
    } else if (action === 'confirm-unpublish') await mutation(async () => {
      closeDialog();
      const result = await api(`/events/${pathId(state.event.id)}/unpublish`, { method: 'POST', body: { expectedRevision: state.event.revision } }); await acceptEvent(result.event);
      forgetFields('publication-rights');
    }, '게시를 멈췄어요.');
    else if (action === 'logout') await mutation(async () => {
      await api('/auth', { method: 'DELETE' });
      state.auth = { mode: 'token', authenticated: false }; state.projects = []; state.project = null; state.event = null; state.menu = null;
      state.drafts.clear(); state.forms.clear(); state.photos.clear(); state.scopes.clear(); state.stats.clear(); state.hashes.clear(); state.loginToken = ''; state.projectModel = null; ++photoSequence; ++state.statsSequence;
      state.mapViews.clear(); state.planNotice = null;
    }, '로그아웃했어요.');
  } catch (error) { notify(error.message, 'error', '입력은 그대로 있어요'); }
}
async function handleChange(event) {
  if (state.busy || state.loading) return;
  const el = event.target;
  try {
    if (el.id === 'preview-target') { captureForms(); state.targetId = el.value; renderEditor({ capture: false }); }
    else if (el.id === 'photo-file') await choosePhoto(el.files[0]);
    else if (el.id === 'model-file' && el.files[0]?.size > 5_000_000) throw new Error('모델 파일은 5MB 이하로 골라 주세요.');
    else if (el.id === 'plan-file' || el.id === 'plan-file-replace') await uploadPlan(el, el.id === 'plan-file' ? 'panel' : 'dialog');
  } catch (error) { notify(error.message); }
}
// Steps from the typed value (an empty box counts as 0), never below the box's
// min; firing "input" lets the form count as changed like typing does.
function nudge(input, delta) {
  if (!input) return;
  const now = Number(input.value), base = input.value.trim() && Number.isFinite(now) ? now : 0;
  const next = Number((base + delta).toFixed(6));
  input.value = metres(input.min === '' ? next : Math.max(Number(input.min), next));
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
function handleKeydown(event) {
  const input = event.target;
  if (!input.dataset?.nudge || !['ArrowUp', 'ArrowDown'].includes(event.key) || state.busy || state.loading) return;
  event.preventDefault(); nudge(input, (event.key === 'ArrowUp' ? 1 : -1) * Number(input.dataset.nudge));
}
// A form counts as unsaved while any of its fields differs from what was
// rendered; typing a value back, or clearing the seat floor, undoes that.
// The floor form has nothing to save without picked seats.
function updatePending(form) {
  if (!draft() || !['space-form', 'obstacle-form', 'target-form', 'floor-form'].includes(form?.id)) return;
  const changed = [...form.elements].some(el => el.matches('input, select, textarea') && el.type !== 'file' && edited(el));
  const floorSet = form.id !== 'floor-form' || (selection('floor').size && value('seat-floor').trim());
  if (changed && floorSet) draft().pending.add(form.id); else draft().pending.delete(form.id);
  $('#save-status').textContent = saveStatus();
}
function handleInput(event) { updatePending(event.target.closest('form')); }

mount();
await boot();
