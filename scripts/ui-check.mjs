// Headless browser check of the built app: the audience widget (through the
// booking page example), its error states, and the operator studio.
//
//   npm run test:ui -- [--only <group>[,<group>]] [--shots <dir>] [--headed] [--keep]
//
// Each run seeds the demo into a new temporary data directory, starts
// scripts/serve.mjs on a free port with it, and removes both at the end.
// Exit codes: 0 all passed, 1 a check failed, 2 setup problem (no build, old
// Node, bad option, server did not start), 3 no browser found, 130 interrupted.
import { spawn } from 'node:child_process';
import { existsSync, statSync, readdirSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { findBrowser, launchBrowser, BrowserNotFoundError } from './cdp-browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO_PROJECT = '가상 도입 시연 공간';
const DEMO_EVENT = '뮤지컬 · 가상 배치';
const GROUPS = [
  ['widget', '관객 위젯 (예매 화면 예시 /integration.html)'],
  ['no-webgl', 'WebGL이 없는 브라우저의 위젯'],
  ['phone', '휴대폰 360×800 (터치, 배율 3)의 예매 화면 예시와 위젯'],
  ['embed', '삽입 스크립트: 위젯 두 개, 다른 출처'],
  ['operator-1280', '운영 스튜디오 1280×720'],
  ['operator-1440', '운영 스튜디오 1440×900'],
  // Last: it stops the demo publication.
  ['errors', '위젯 오류 안내 (/viewer.html)'],
];
const EXIT = { failed: 1, setup: 2, noBrowser: 3, interrupted: 130 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class SetupError extends Error {
  constructor(message, code = EXIT.setup) { super(message); this.code = code; }
}

// ---- options -----------------------------------------------------------------
function usage() {
  return `사용법: npm run test:ui -- [옵션]
  --only <이름>   일부만 실행 (쉼표로 여러 개): ${GROUPS.map(([name]) => name).join(', ')}, operator
  --shots <폴더>  단계마다 PNG 화면을 저장
  --headed        브라우저 창을 띄워서 실행
  --keep          임시 데이터 폴더를 지우지 않고 경로를 알려 줌
브라우저 경로는 SIGHTCHECK_CHROME 환경 변수로 정할 수 있어요.`;
}
function parseArgs(argv) {
  const options = { only: [], shots: null, headed: false, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const valueOf = () => { const value = argv[++i]; if (!value || value.startsWith('--')) throw new SetupError(`${arg} 뒤에 값이 필요해요.\n${usage()}`); return value; };
    if (arg === '--only') options.only.push(...valueOf().split(',').map(s => s.trim()).filter(Boolean));
    else if (arg === '--shots') options.shots = path.resolve(valueOf());
    else if (arg === '--headed') options.headed = true;
    else if (arg === '--keep') options.keep = true;
    else if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    else throw new SetupError(`모르는 옵션이에요: ${arg}\n${usage()}`);
  }
  const names = GROUPS.map(([name]) => name);
  for (const token of options.only) {
    if (!names.some(name => name === token || name.startsWith(`${token}-`))) throw new SetupError(`--only에 없는 이름이에요: ${token}\n${usage()}`);
  }
  options.groups = options.only.length ? names.filter(name => options.only.some(token => name === token || name.startsWith(`${token}-`))) : names;
  return options;
}

// ---- processes and temporary files --------------------------------------------
const resources = { browsers: [], server: null, hostServer: null, tempDir: null, profiles: [] };
let cleaning = null, interrupted = false;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
function childEnv(dataDir, port) {
  const env = { ...process.env, SIGHTCHECK_DATA_DIR: dataDir, SIGHTCHECK_HOST: '127.0.0.1', SIGHTCHECK_PORT: String(port) };
  // Token mode would need a login; the checks use local mode.
  delete env.SIGHTCHECK_ADMIN_TOKEN;
  return env;
}
function runNode(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve(output) : reject(new SetupError(`${script} 실패 (코드 ${code}):\n${output.trim()}`)));
  });
}
async function startServer(env, base) {
  const child = spawn(process.execPath, ['scripts/serve.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const exited = new Promise(resolve => child.once('exit', resolve));
  resources.server = { child, exited };
  let output = '';
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-4000); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-4000); });
  for (const start = Date.now(); Date.now() - start < 15000;) {
    if (child.exitCode !== null) throw new SetupError(`앱 서버가 바로 종료됐어요:\n${output.trim()}`);
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {}
    await sleep(150);
  }
  throw new SetupError(`앱 서버가 15초 안에 응답하지 않았어요:\n${output.trim()}`);
}
// A blank booking page on another origin (localhost, its own port) that
// serves whatever HTML a check gives it: the embed code goes in verbatim.
async function startHostPage() {
  let page = '';
  const server = resources.hostServer = http.createServer((req, res) => {
    // Nothing else (the browser's favicon request gets an empty answer).
    if (req.url !== '/') { res.writeHead(204); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(page);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://localhost:${server.address().port}`;
  return { origin, serve(html) { page = html; return `${origin}/`; } };
}
async function removeDir(dir) {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(error => console.error(`임시 폴더를 지우지 못했어요: ${dir} (${error.message})`));
}
function cleanup(keep) {
  cleaning ??= (async () => {
    await Promise.all(resources.browsers.map(browser => browser.close().catch(() => {})));
    resources.hostServer?.closeAllConnections();
    resources.hostServer?.close();
    const server = resources.server;
    if (server && server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill();
      await Promise.race([server.exited, sleep(5000)]);
    }
    for (const profile of resources.profiles) await removeDir(profile);
    if (resources.tempDir) {
      if (keep) console.log(`임시 데이터 폴더를 남겼어요: ${path.join(resources.tempDir, 'data')}`);
      else await removeDir(resources.tempDir);
    }
  })();
  return cleaning;
}

// ---- server API (node side) -----------------------------------------------------
function apiClient(base) {
  return async function api(pathname, { method = 'GET', body, allow = [] } = {}) {
    const response = await fetch(`${base}/api/v1${pathname}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok && !allow.includes(response.status)) throw new Error(`${method} /api/v1${pathname} → ${response.status} ${data.error || ''}`);
    return { status: response.status, ...data };
  };
}
async function demoEvent(api) {
  const project = (await api('/projects')).projects.find(p => p.name === DEMO_PROJECT);
  if (!project) throw new Error(`데모 공연장 "${DEMO_PROJECT}"이 없어요.`);
  const event = (await api(`/projects/${project.id}`)).project.events.find(e => e.name === DEMO_EVENT);
  if (!event) throw new Error(`데모 공연 "${DEMO_EVENT}"이 없어요.`);
  return event;
}
// The demo publication, published again (all seats, demo mode) if an earlier
// group stopped it or changed the layout.
async function livePublication(api) {
  let event = await demoEvent(api);
  if (!event.publication || event.publication.stale) {
    event = (await api(`/events/${event.id}/publish`, { method: 'POST', body: { expectedRevision: event.revision, mode: 'demo', seatLabels: event.model.seats.map(s => s.label), rightsConfirmed: true, reviewer: 'UI 점검', allowedOrigins: [] } })).event;
  }
  const { publication } = await api(`/publications/${event.publication.slug}`);
  return { event, slug: event.publication.slug, publication };
}

// Adds a photo (shared with the audience) for `label`, records it as matching,
// and publishes again: only a new publication carries it.
async function publishPhoto(api, label) {
  let { event } = await livePublication(api);
  const added = await api(`/events/${event.id}/evidence`, { method: 'POST', body: { expectedRevision: event.revision, seatLabel: label, photoDataUrl: `data:image/png;base64,${testPng().toString('base64')}`, capturedAt: '2026-11-20', eyeHeightM: 1.2, lens: 'UI 점검 합성 그림', note: 'UI 점검용으로 만든 그림이에요.', sharePhoto: true } });
  event = (await api(`/events/${event.id}/reviews`, { method: 'POST', body: { expectedRevision: added.event.revision, evidenceId: added.evidence.id, status: 'matched', note: 'UI 점검' } })).event;
  event = (await api(`/events/${event.id}/publish`, { method: 'POST', body: { expectedRevision: event.revision, mode: 'demo', seatLabels: event.model.seats.map(s => s.label), rightsConfirmed: true, reviewer: 'UI 점검', allowedOrigins: [] } })).event;
  const { publication } = await api(`/publications/${event.publication.slug}`);
  if (!publication.evidence.some(e => e.seatLabel === label && e.assetId)) throw new Error(`다시 게시한 공연에 ${label}의 관객 공개 사진이 없어요.`);
  return { slug: event.publication.slug, publication };
}

// A small RGB gradient PNG made here, so the check needs no image file.
// `pixel(x, y)` gives other pictures (the seat plan below).
function testPng(width = 64, height = 40, pixel = (x, y) => [40 + x * 3, 60 + y * 3, 120]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = bytes => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const head = Buffer.alloc(8), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length); head.write(type, 4, 'ascii');
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2; // 8-bit RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
// A seat plan picture: a stage bar over blocks of seats on a 40 px grid, framed
// so panning to an edge is visible in screenshots.
function planPng(width, height, tint) {
  return testPng(width, height, (x, y) => {
    if (x < 4 || y < 4 || x >= width - 4 || y >= height - 4) return tint;
    if (y > 40 && y < 90 && x > width * .3 && x < width * .7) return [140, 140, 140];
    const cx = x % 40, cy = y % 40;
    if (y > 140 && y < height - 40 && x > 40 && x < width - 40 && cx > 8 && cx < 32 && cy > 10 && cy < 30) return (Math.floor(x / 40) + Math.floor(y / 40)) % 7 ? [190, 190, 190] : tint;
    return cx === 0 || cy === 0 ? [228, 228, 228] : [255, 255, 255];
  });
}

// What the widget should show for a seat, from the same code the widget runs.
let widgetMath;
async function expectedSeat(publication, label) {
  widgetMath ??= await Promise.all([import('../src/model.js'), import('../src/widget-copy.js')]);
  const [{ validateModel, getSeats, analyzeSightline }, { seatTitle, describeView, resultAnnouncement }] = widgetMath;
  const model = validateModel(publication.model), seat = getSeats(model).find(s => s.label === label);
  if (!seat) throw new Error(`게시된 좌석에 ${label}이 없어요.`);
  const result = analyzeSightline(model, seat, 'theatre', 1.2, model.activeTargetId);
  const view = { title: seatTitle(seat), visible: result.visible, description: describeView(result) };
  return { label, title: view.title, score: `${result.visible}%`, description: view.description, view, announcement: resultAnnouncement([view]) };
}
// The status line a screen reader hears for two compared seats.
const compareAnnouncement = (a, b) => widgetMath[1].resultAnnouncement([a.view, b.view]);

// ---- page snapshots (run inside the browser; must be self-contained) ----------
function widgetSnapshot(frameSelector) {
  const frame = frameSelector ? document.querySelector(frameSelector) : null;
  const d = frameSelector ? frame?.contentDocument : document;
  const widget = d?.querySelector('.widget');
  if (!widget) return null;
  const text = selector => d.querySelector(selector)?.textContent.trim() ?? null;
  const state = {
    title: text('#title'), panel: text('.view-panel h2'), panelText: text('.view-panel p'),
    score: text('.score-value'), suffix: text('.score-suffix'), description: text('.result .description'),
    dragHint: text('.drag-hint'), hint: text('.hint'), meta: text('.result-photo .meta'), sceneHidden: d.querySelector('#scene').hidden,
    tags: [...d.querySelectorAll('#view-content .tag')].map(t => t.textContent.trim()),
    compare: [...d.querySelectorAll('.compare-row')].map(r => `${r.querySelector('h2').textContent.trim()} = ${r.querySelector('.compare-value').textContent.trim()}`),
    actions: [...d.querySelectorAll('[data-action]')].map(b => b.dataset.action),
    photoLoaded: !!d.querySelector('img.photo')?.complete && d.querySelector('img.photo').naturalWidth > 0,
    announcement: text('#announcement'),
    sceneLabel: d.querySelector('#scene canvas')?.getAttribute('aria-label') ?? null,
    // The focused widget control (data-action, or the tag name), or null.
    focus: (() => { const a = d.activeElement; return a && a !== d.body ? a.dataset.action || a.tagName.toLowerCase() : null; })(),
  };
  if (frame) Object.assign(state, {
    frameHeight: frame.style.height,
    widgetHeight: Math.ceil(widget.getBoundingClientRect().height),
    innerScroll: d.documentElement.scrollHeight - frame.clientHeight,
    pressed: [...document.querySelectorAll('#seats .seat[aria-pressed="true"]')].map(b => b.dataset.label),
    marks: [...document.querySelectorAll('#seats .seat[data-compare]')].map(b => `${b.dataset.label}=${b.dataset.compare}/${b.textContent}`),
    selection: document.querySelector('#selection').textContent.trim(),
  });
  return state;
}
function operatorSnapshot() {
  const text = selector => document.querySelector(selector)?.textContent.trim() ?? null;
  const studio = document.querySelector('#studio'), dialog = document.querySelector('#dialog'), scroller = document.scrollingElement;
  if (!studio) return null;
  return {
    message: document.querySelector('#message').hidden ? null : text('#message p'),
    bare: studio.classList.contains('is-bare'),
    step: document.querySelector('[data-step][aria-current="step"]')?.dataset.step ?? null,
    studioStep: [...studio.classList].find(c => c.startsWith('step-')) ?? null,
    crumb: text('#crumb'), status: text('#save-status'),
    toast: document.querySelector('#toast').hidden ? null : text('#toast'),
    panelTitle: text('#editor .panel-title'),
    forms: [...document.querySelectorAll('#editor form')].map(f => f.id),
    viewsHidden: document.querySelector('#views').hidden, photoViewHidden: document.querySelector('#photo-view').hidden,
    obstacles: [...document.querySelectorAll('#editor [data-obstacle]')].map(b => b.textContent.trim()),
    viewMode: document.querySelector('[data-view][aria-pressed="true"]')?.dataset.view ?? null, sceneTag: text('#scene-tag'),
    currentSeats: [...document.querySelectorAll('#seat-map .seat[data-current]')].map(b => b.dataset.seat),
    selectedObstacle: text('#editor [data-obstacle][aria-pressed="true"]'),
    dialog: dialog.open ? text('#dialog .dialog-title') : null,
    submit: text('#editor button[type="submit"]'),
    overflow: { x: scroller.scrollWidth - innerWidth, y: scroller.scrollHeight - innerHeight },
    mapView: document.querySelector('[data-map-view][aria-pressed="true"]')?.dataset.mapView ?? null,
    mapCaption: text('#seat-map .seat-map-caption'),
  };
}
// The seat-map panel's picture view and the 크게 보기 dialog.
function planSnapshot() {
  const q = selector => document.querySelector(selector);
  const shown = el => !!el && !el.closest('[hidden]') && el.getClientRects().length > 0;
  const view = root => !root ? {} : {
    state: root.dataset.state, level: root.querySelector('.plan-view__level').textContent,
    out: root.querySelector('[data-action="out"]').disabled, in: root.querySelector('[data-action="in"]').disabled, fit: root.querySelector('[data-action="fit"]').disabled,
    hint: shown(root.querySelector('.plan-view__hint')),
    // Fitted: the whole picture shows and fills the panel in one direction.
    fitted: (() => { const img = root.querySelector('.plan-view__image')?.getBoundingClientRect(), box = root.getBoundingClientRect(); return !!img && img.width <= box.width + 1 && img.height <= box.height + 1 && (Math.abs(img.width - box.width) <= 1.5 || Math.abs(img.height - box.height) <= 1.5); })(),
  };
  const panel = view(shown(q('#plan-host')) ? q('#plan-host .plan-view') : null), dialog = view(q('#plan-dialog[open] .plan-view'));
  const body = q('#seat-map-body'), empty = q('#plan-empty');
  const active = document.activeElement;
  return {
    mapView: q('[data-map-view][aria-pressed="true"]')?.dataset.mapView ?? null, caption: q('#seat-map .seat-map-caption')?.textContent ?? null,
    enlarge: shown(q('[data-action="open-plan"]')), tools: shown(q('#seat-map .seat-tools')), legend: shown(q('#seat-map .legend')),
    mapScroll: shown(body) ? body.scrollHeight - body.clientHeight : 0,
    empty: shown(empty) ? empty.querySelector('.plan-empty-text p').textContent : null, emptyScroll: shown(empty) ? empty.scrollHeight - empty.clientHeight : 0,
    notice: shown(q('#plan-notice')) ? q('#plan-notice').textContent.trim() : null,
    panelState: panel.state ?? null, panelLevel: panel.level ?? null, panelHint: panel.hint ?? null, panelOut: panel.out ?? null, panelFit: panel.fit ?? null, panelFitted: panel.fitted ?? null,
    dialogTitle: q('#plan-dialog').open ? q('#plan-dialog-name').textContent : null, dialogState: dialog.state ?? null, dialogLevel: dialog.level ?? null, dialogHint: dialog.hint ?? null,
    dialogMessage: q('#plan-dialog[open] .dialog-message')?.textContent.trim() ?? null,
    confirm: q('#dialog').open ? q('#dialog .dialog-title').textContent : null,
    toast: q('#toast').hidden ? null : q('#toast').textContent.trim(), toastInDialog: !!q('#plan-dialog #toast'), status: q('#save-status').textContent.trim(),
    focus: active?.id || active?.dataset?.action || active?.dataset?.mapView || active?.className || null,
    focusRing: (() => { const label = active?.id ? q(`label[for="${active.id}"]`) : null; return getComputedStyle(label || active).outlineStyle; })(),
    downloads: performance.getEntriesByType('resource').filter(e => e.name.includes('/api/v1/assets/')).length,
    overflow: { x: document.scrollingElement.scrollWidth - innerWidth, y: document.scrollingElement.scrollHeight - innerHeight },
  };
}
// Distinct colours in a 3D canvas: a blank or failed render has one or two.
function sceneColors(frameSelector, containerSelector) {
  const d = frameSelector ? document.querySelector(frameSelector)?.contentDocument : document;
  const canvas = d?.querySelector(`${containerSelector} canvas`);
  if (!canvas || !canvas.width || !canvas.height) return '3D canvas 없음';
  const copy = document.createElement('canvas'); copy.width = 48; copy.height = 48;
  const context = copy.getContext('2d'); context.drawImage(canvas, 0, 0, 48, 48);
  const data = context.getImageData(0, 0, 48, 48).data, colors = new Set();
  for (let i = 0; i < data.length; i += 4) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
  return colors.size >= 4 ? { colors: colors.size } : `3D 화면 색이 ${colors.size}개뿐 (그려지지 않음)`;
}

// Phone layout of the booking page and the widget in it (or the widget page
// alone): overflow, finger-sized and spaced controls, cut text, canvas pixels.
function phoneLayout(frameSelector) {
  const frame = frameSelector ? document.querySelector(frameSelector) : null;
  const docs = frame ? [document, frame.contentDocument] : [document];
  const shown = el => el.getClientRects().length > 0 && !el.closest('[hidden]');
  const name = el => el.dataset.action || el.dataset.label || el.textContent.trim().slice(0, 12) || el.tagName.toLowerCase();
  const small = [], crowded = [], cut = [];
  for (const d of docs) {
    const controls = [...d.querySelectorAll('button, a[href], input, select')].filter(el => shown(el) && !el.disabled);
    const boxes = controls.map(el => el.getBoundingClientRect());
    controls.forEach((el, i) => {
      if (boxes[i].width < 44 - 0.5 || boxes[i].height < 44 - 0.5) small.push(`${name(el)} ${Math.round(boxes[i].width)}×${Math.round(boxes[i].height)}`);
      for (let j = i + 1; j < controls.length; j++) {
        const a = boxes[i], b = boxes[j];
        const gap = Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
        if (gap < 8 - 0.5) crowded.push(`${name(el)}·${name(controls[j])} ${Math.round(gap)}px`);
      }
    });
    // Text that is wider than its box (the A/B tags cut long names on purpose).
    for (const el of d.querySelectorAll('h1, h2, p:not(.visually-hidden), .hint, .score, .compare-value, .button-outline, .button-text, .seat')) {
      if (shown(el) && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') cut.push(`${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
      const box = el.getBoundingClientRect();
      if (shown(el) && box.width && box.right > d.documentElement.clientWidth + 1) cut.push(`${name(el)}: 화면 밖 ${Math.round(box.right - d.documentElement.clientWidth)}px`);
    }
  }
  const d = docs.at(-1), canvas = d.querySelector('#scene:not([hidden]) canvas');
  const css = canvas?.getBoundingClientRect();
  const view = d.querySelector('.view')?.getBoundingClientRect(), divider = d.querySelector('.divider')?.getBoundingClientRect();
  return {
    scrollX: Math.max(...docs.map(doc => doc.documentElement.scrollWidth - doc.documentElement.clientWidth)),
    small, crowded, cut,
    // Drawing-buffer pixels per CSS pixel, across and down (equal unless stretched).
    canvas: canvas ? [canvas.width / css.width, canvas.height / css.height].map(r => Math.round(r * 100) / 100) : null,
    // Each A/B tag stays in its own half of the comparison.
    tagsInHalves: !divider || [...d.querySelectorAll('#view-content .tag')].every((tag, i) => { const r = tag.getBoundingClientRect(); return i === 0 ? r.right <= divider.left : r.left >= divider.right && r.right <= view.right; }),
  };
}

// Waits until every key of `expected` matches the snapshot. Values are
// compared as JSON, or tested when a RegExp or a function.
async function expectState(page, what, snapshot, expected, args = [], timeout = 15000) {
  const start = Date.now();
  for (;;) {
    let state = null, diff = '';
    try { state = await page.call(snapshot, ...args); } catch (error) { diff = error.message; }
    if (state) {
      for (const [key, want] of Object.entries(expected)) {
        const got = state[key];
        const ok = typeof want === 'function' ? want(got, state) : want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
        if (!ok) { diff = `${key}: 기대 ${typeof want === 'function' ? want.label || '조건' : want instanceof RegExp ? want : JSON.stringify(want)}, 실제 ${JSON.stringify(got)}`; break; }
      }
      if (!diff) return state;
    } else diff ||= '화면이 아직 없어요';
    if (Date.now() - start > timeout) throw new Error(`${what} → ${diff}`);
    await sleep(100);
  }
}
const named = (label, fn) => Object.assign(fn, { label });
// The embed script clamps the reported height to 200–1200 px.
const heightSynced = named('위젯 높이와 같은 iframe 높이', (got, s) => got === `${Math.min(Math.max(s.widgetHeight, 200), 1200)}px` && s.innerScroll <= 1);
const isNull = named('없음', got => got === null);
const notNull = named('있음', got => typeof got === 'string' && got.length > 0);
const has = item => named(`${item} 포함`, got => Array.isArray(got) && got.includes(item));
const lacks = item => named(`${item} 없음`, got => Array.isArray(got) && !got.includes(item));
const fitsPhone = { scrollX: named('가로 스크롤 없음', got => got <= 0), small: [], crowded: [], cut: [] };
// Not stretched, and sharp enough: the 3D view caps its pixel ratio at 1.6 (src/scene.js).
const sharpCanvas = named('늘어나지 않고 1.5배 이상', got => Array.isArray(got) && Math.abs(got[0] - got[1]) <= 0.02 && got[0] >= 1.5);
const attr = value => String(value).replace(/["\\]/g, '\\$&');
// Sets a field's text and fires "input" like typing (number boxes cannot be
// selected for page.fill, and an empty text cannot be typed).
const setValue = (page, selector, text) => page.call((selector, text) => { const el = document.querySelector(selector); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, selector, text);
const fieldValue = (page, selector) => page.call(selector => document.querySelector(selector)?.value ?? null, selector);

// ---- check groups ---------------------------------------------------------------
const FRAME = '#embed iframe';

async function widgetChecks(t) {
  const { slug, publication } = await livePublication(t.api);
  const page = await t.newPage();
  await page.setViewport(1280, 720);
  const labels = publication.model.seats.map(s => s.label);
  let seatA, seatB;

  await t.step('widget.before', '좌석 고르기 전: 예매 좌석도와 첫 안내', page, async () => {
    await page.goto(`${t.base}/integration.html?publication=${slug}`);
    await page.waitFor('예매 좌석도에 게시한 좌석이 모두 나와야 해요', count => document.querySelectorAll('#seats .seat').length === count || `좌석 ${document.querySelectorAll('#seats .seat').length}개 · ${document.querySelector('#status').textContent}`, [labels.length]);
    const order = await page.call(() => [...document.querySelectorAll('#seats .seat')].map(b => b.dataset.label));
    [seatA, seatB] = await Promise.all([expectedSeat(publication, order[0]), expectedSeat(publication, order.at(-1))]);
    await expectState(page, '위젯 첫 안내', widgetSnapshot, { panel: '좌석을 골라 주세요', panelText: '선택한 좌석의 시야를 미리 보여드려요.', sceneHidden: true, frameHeight: heightSynced, pressed: [] }, [FRAME]);
  });

  await t.step('widget.seat', '좌석 고르기: 비율·안내 문장·iframe 높이·3D', page, async () => {
    await page.click(`#seats .seat[data-label="${attr(seatA.label)}"]`, { what: `예매 좌석 ${seatA.label}` });
    const state = await expectState(page, `${seatA.label} 시야`, widgetSnapshot, {
      panel: isNull, title: seatA.title, score: seatA.score, suffix: '가 보여요', description: seatA.description,
      dragHint: '드래그해서 둘러보기', sceneHidden: false, pressed: [seatA.label], selection: '선택한 좌석 1석',
      actions: has('compare'), frameHeight: heightSynced,
    }, [FRAME]);
    if (state.frameHeight === '312px') throw new Error('iframe 높이가 첫 높이(312px) 그대로예요. resize 메시지가 반영되지 않았어요.');
    await page.waitFor('위젯 3D 화면이 그려져야 해요', sceneColors, [FRAME, '#scene']);
  });

  await t.step('widget.compare', '다른 좌석과 비교: A 기억 → B 고르기, 예매 좌석도 A·B 표시', page, async () => {
    await page.click('[data-action="compare"]', { frame: FRAME, what: '다른 좌석과 비교' });
    await expectState(page, '비교 대기', widgetSnapshot, { hint: '좌석도에서 비교할 좌석을 눌러 주세요.', actions: has('end-compare'), marks: [`${seatA.label}=A/A`] }, [FRAME]);
    await page.click(`#seats .seat[data-label="${attr(seatB.label)}"]`, { what: `예매 좌석 ${seatB.label}` });
    await expectState(page, `${seatA.label}·${seatB.label} 비교`, widgetSnapshot, {
      title: '시야 비교', compare: [`A · ${seatA.title} = ${seatA.score}`, `B · ${seatB.title} = ${seatB.score}`],
      tags: [`A · ${seatA.title}`, `B · ${seatB.title}`], hint: '좌석도에서 다른 좌석을 누르면 B가 바뀌어요.',
      marks: named(`${seatA.label}=A, ${seatB.label}=B`, got => JSON.stringify([...got].sort()) === JSON.stringify([`${seatA.label}=A/A`, `${seatB.label}=B/B`].sort())),
      frameHeight: heightSynced,
    }, [FRAME]);
  });

  await t.step('widget.end-compare', '비교 끝내기: B 좌석 하나만 남음', page, async () => {
    await page.click('[data-action="end-compare"]', { frame: FRAME, what: '비교 끝내기' });
    await expectState(page, '비교 끝낸 뒤', widgetSnapshot, { title: seatB.title, score: seatB.score, compare: [], marks: [], pressed: [seatB.label], actions: has('compare'), frameHeight: heightSynced }, [FRAME]);
  });

  await t.step('widget.missing-seat', '게시하지 않은 좌석: "이 좌석은 시야 정보가 없어요"', page, async () => {
    // The example booking map draws only published seats, so send the
    // message the embed script would send for any other seat.
    await page.call((frame, slug) => document.querySelector(frame).contentWindow.postMessage({ namespace: 'sightcheck', version: 1, type: 'select-seat', publicationId: slug, seatLabel: 'UI-CHECK-NOT-PUBLISHED' }, location.origin), FRAME, slug);
    await expectState(page, '없는 좌석 안내', widgetSnapshot, { panel: '이 좌석은 시야 정보가 없어요', panelText: /^공연 측에서 아직 준비하지 않은 좌석이에요\./, sceneHidden: true, score: isNull, frameHeight: heightSynced }, [FRAME]);
    await page.click(`#seats .seat[data-label="${attr(seatA.label)}"]`, { what: `예매 좌석 ${seatA.label}` });
    await expectState(page, '게시한 좌석으로 돌아오기', widgetSnapshot, { panel: isNull, title: seatA.title, score: seatA.score, frameHeight: heightSynced }, [FRAME]);
  });

  await t.step('widget.photo', '현장 사진: API로 올리고 일치 기록 → 다시 게시 → 현장 사진 보기', page, async () => {
    // The demo has no photos, so add one (shared with the audience) for seat A,
    // record it as matching, and publish again: only a new publication carries it.
    const { slug: photoSlug, publication: republished } = await publishPhoto(t.api, seatA.label);
    const seat = await expectedSeat(republished, seatA.label);
    await page.goto(`${t.base}/integration.html?publication=${photoSlug}`);
    await page.click(`#seats .seat[data-label="${attr(seat.label)}"]`, { what: `예매 좌석 ${seat.label}` });
    await expectState(page, `${seat.label} 시야`, widgetSnapshot, { title: seat.title, score: seat.score, actions: has('photo') }, [FRAME]);
    await page.click('[data-action="photo"]', { frame: FRAME, what: '현장 사진 보기' });
    await expectState(page, '현장 사진', widgetSnapshot, { photoLoaded: true, tags: ['현장 사진'], description: '이 좌석에서 직접 찍은 사진이에요.', meta: '2026년 11월 20일 촬영 · 눈높이 1.2m · UI 점검 합성 그림', frameHeight: heightSynced }, [FRAME]);
    await page.click('[data-action="back-to-3d"]', { frame: FRAME, what: '3D 시야로 돌아가기' });
    await expectState(page, '3D로 돌아오기', widgetSnapshot, { score: seat.score, photoLoaded: false }, [FRAME]);
  });
}

async function noWebglChecks(t) {
  const { slug, publication } = await livePublication(t.api);
  const browser = await t.launch(['--disable-webgl', '--disable-3d-apis']);
  const page = await t.newPage(browser);
  await page.setViewport(1280, 720);
  const seat = await expectedSeat(publication, publication.model.seats[0].label);
  await t.step('no-webgl.panel', 'WebGL을 끈 브라우저: 3D 대신 안내와 계산 결과', page, async () => {
    // three.js reports the failed WebGL context with console.error; the widget handles it.
    page.allowConsole(/^console\.error: THREE\.WebGLRenderer: /);
    await page.goto(`${t.base}/viewer.html?publication=${slug}&seat=${encodeURIComponent(seat.label)}`);
    await expectState(page, '3D를 볼 수 없다는 안내', widgetSnapshot, { panel: '이 브라우저에서는 3D를 볼 수 없어요', panelText: '아래 계산 결과는 그대로 볼 수 있어요.', title: seat.title, score: seat.score, sceneHidden: true });
  });
  await t.step('no-webgl.phone', '320×740 휴대폰: 안내와 계산 결과가 잘리지 않음', page, async () => {
    page.allowConsole(/^console\.error: THREE\.WebGLRenderer: /);
    await page.setViewport(320, 740, PHONE);
    await page.goto(`${t.base}/viewer.html?publication=${slug}&seat=${encodeURIComponent(seat.label)}`);
    await expectState(page, '3D를 볼 수 없다는 안내', widgetSnapshot, { panel: '이 브라우저에서는 3D를 볼 수 없어요', score: seat.score, announcement: seat.announcement });
    await expectState(page, '320px 화면', phoneLayout, fitsPhone);
  });
}

// ---- phone -----------------------------------------------------------------------
const PHONE = { scale: 3, mobile: true, touch: true };

async function phoneChecks(t) {
  // The first seat on the booking map gets a field photo (if no seat has one yet).
  let { slug, publication } = await livePublication(t.api);
  const firstSeat = [...publication.model.seats].sort((a, b) => a.section.localeCompare(b.section) || a.row - b.row || a.x - b.x)[0].label;
  if (!publication.evidence.some(e => e.assetId)) ({ slug, publication } = await publishPhoto(t.api, firstSeat));
  const photoSeat = publication.evidence.find(e => e.assetId).seatLabel;
  const labels = publication.model.seats.map(s => s.label);
  const seatA = await expectedSeat(publication, photoSeat), seatB = await expectedSeat(publication, labels.find(label => label !== photoSeat && label !== labels[0]) ?? labels.at(-1));
  const page = await t.newPage();
  await page.setViewport(360, 800, PHONE);
  const frameLayout = what => expectState(page, what, phoneLayout, fitsPhone, [FRAME]);
  const frameDoc = `document.querySelector(${JSON.stringify(FRAME)}).contentDocument`;

  await t.step('phone.before', '예매 화면 예시: 가로 스크롤 없음, 44px 좌석과 8px 간격, 위젯 첫 안내', page, async () => {
    await page.goto(`${t.base}/integration.html?publication=${slug}`);
    await page.waitFor('예매 좌석도에 게시한 좌석이 모두 나와야 해요', count => document.querySelectorAll('#seats .seat').length === count || `좌석 ${document.querySelectorAll('#seats .seat').length}개`, [labels.length]);
    const media = await page.call(() => ({ coarse: matchMedia('(pointer: coarse)').matches, hoverNone: matchMedia('(hover: none)').matches, width: innerWidth, dpr: devicePixelRatio }));
    if (!media.coarse || !media.hoverNone || media.width !== 360 || media.dpr !== 3) throw new Error(`휴대폰 흉내가 안 됐어요: ${JSON.stringify(media)}`);
    await expectState(page, '위젯 첫 안내', widgetSnapshot, { panel: '좌석을 골라 주세요', frameHeight: heightSynced }, [FRAME]);
    await frameLayout('첫 화면 배치');
  });

  await t.step('phone.seat', '좌석 누르기(터치): 비율·안내 문장·읽어 주는 문장, iframe 안 스크롤 없음, 3D 선명도', page, async () => {
    await page.tap(`#seats .seat[data-label="${attr(seatA.label)}"]`, { what: `예매 좌석 ${seatA.label}` });
    await expectState(page, `${seatA.label} 시야`, widgetSnapshot, {
      title: seatA.title, score: seatA.score, description: seatA.description, pressed: [seatA.label], actions: has('photo'),
      announcement: seatA.announcement, sceneLabel: named('좌석·비율·가리는 것', got => got?.startsWith(`${seatA.title} 좌석에서 본 3D 예상 시야. ${seatA.score}가 보여요. ${seatA.description}`)),
      frameHeight: heightSynced,
    }, [FRAME]);
    await page.waitFor('위젯 3D 화면이 그려져야 해요', sceneColors, [FRAME, '#scene']);
    await expectState(page, '한 좌석 배치', phoneLayout, { ...fitsPhone, canvas: sharpCanvas }, [FRAME]);
  });

  await t.step('phone.touch', '3D 위 끌기: 옆으로는 시야가 돌고, 위아래로는 예매 화면이 스크롤됨', page, async () => {
    const box = () => page.call(frame => { scrollTo(0, 0); const host = document.querySelector(frame), r = host.contentDocument.querySelector('#scene canvas').getBoundingClientRect(), o = host.getBoundingClientRect(); return { x: o.left + r.left + r.width / 2, y: Math.min(o.top + r.top + r.height / 2, innerHeight - 20), renders: Number(host.contentDocument.querySelector('#scene canvas').dataset.renderCount) }; }, FRAME);
    await page.call(frame => { const d = document.querySelector(frame).contentDocument; window.uiCheckSpoken = 0; new MutationObserver(list => { window.uiCheckSpoken += list.length; }).observe(d.querySelector('#announcement'), { childList: true, characterData: true, subtree: true }); }, FRAME);
    let start = await box();
    await page.touchDrag(start, { x: start.x - 120, y: start.y });
    await page.waitFor('옆으로 끌면 3D 시야가 다시 그려져야 해요', (frame, before) => Number(document.querySelector(frame).contentDocument.querySelector('#scene canvas').dataset.renderCount) > before + 3 || '다시 그리지 않음', [FRAME, start.renders]);
    start = await box();
    await page.touchDrag(start, { x: start.x, y: start.y - 200 });
    await page.waitFor('3D 위에서 위로 쓸면 예매 화면이 내려가야 해요', () => scrollY > 100 || `scrollY ${scrollY}`);
    const spoken = await page.call(() => window.uiCheckSpoken);
    if (spoken) throw new Error(`끄는 동안 읽어 주는 문장이 ${spoken}번 바뀌었어요.`);
    await expectState(page, '끈 뒤', widgetSnapshot, { title: seatA.title, announcement: seatA.announcement }, [FRAME]);
  });

  await t.step('phone.compare', '두 좌석 비교: 반쪽 3D마다 A·B 이름표, 비율 줄바꿈 없음, iframe 높이', page, async () => {
    await page.tap('[data-action="compare"]', { frame: FRAME, what: '다른 좌석과 비교' });
    await expectState(page, '비교 대기', widgetSnapshot, { hint: '좌석도에서 비교할 좌석을 눌러 주세요.', announcement: '좌석도에서 비교할 좌석을 눌러 주세요.' }, [FRAME]);
    await page.tap(`#seats .seat[data-label="${attr(seatB.label)}"]`, { what: `예매 좌석 ${seatB.label}` });
    await expectState(page, `${seatA.label}·${seatB.label} 비교`, widgetSnapshot, {
      title: '시야 비교', compare: [`A · ${seatA.title} = ${seatA.score}`, `B · ${seatB.title} = ${seatB.score}`], tags: [`A · ${seatA.title}`, `B · ${seatB.title}`],
      announcement: compareAnnouncement(seatA, seatB), sceneLabel: /왼쪽은 A · .+, 오른쪽은 B · /, frameHeight: heightSynced,
    }, [FRAME]);
    await expectState(page, '비교 배치', phoneLayout, { ...fitsPhone, tagsInHalves: true }, [FRAME]);
    const wraps = await page.call(frame => [...document.querySelector(frame).contentDocument.querySelectorAll('.compare-value')].filter(el => el.getClientRects().length > 1 || el.getBoundingClientRect().height > 48).map(el => el.textContent), FRAME);
    if (wraps.length) throw new Error(`비율이 두 줄로 나뉘었어요: ${wraps.join(', ')}`);
  });

  await t.step('phone.rotate', '가로로 돌리기(800×360)와 되돌리기: 가로 스크롤 없음, iframe 높이 다시 맞춤', page, async () => {
    await page.setViewport(800, 360, PHONE);
    await expectState(page, '가로 화면', widgetSnapshot, { title: '시야 비교', frameHeight: heightSynced }, [FRAME]);
    await frameLayout('가로 화면 배치');
    await page.setViewport(360, 800, PHONE);
    await expectState(page, '세로 화면', widgetSnapshot, { title: '시야 비교', frameHeight: heightSynced }, [FRAME]);
    await page.tap('[data-action="end-compare"]', { frame: FRAME, what: '비교 끝내기' });
    await page.tap(`#seats .seat[data-label="${attr(seatA.label)}"]`, { what: `예매 좌석 ${seatA.label}` });
    await expectState(page, '비교 끝', widgetSnapshot, { title: seatA.title, compare: [], frameHeight: heightSynced }, [FRAME]);
  });

  await t.step('phone.photo', '현장 사진 보기·닫기(터치): 잘림 없음, iframe 높이', page, async () => {
    await page.tap('[data-action="photo"]', { frame: FRAME, what: '현장 사진 보기' });
    await expectState(page, '현장 사진', widgetSnapshot, { photoLoaded: true, tags: ['현장 사진'], meta: /^2026년 11월 20일 촬영/, frameHeight: heightSynced, announcement: seatA.announcement }, [FRAME]);
    await frameLayout('현장 사진 배치');
    await page.tap('[data-action="back-to-3d"]', { frame: FRAME, what: '3D 시야로 돌아가기' });
    await expectState(page, '3D로 돌아오기', widgetSnapshot, { score: seatA.score, photoLoaded: false, frameHeight: heightSynced }, [FRAME]);
  });

  await t.step('phone.keyboard', '키보드: 좌석도 → 3D → 버튼 → 예매 화면, 초점 표시, Enter·Space·Esc 뒤에도 초점 유지', page, async () => {
    const where = () => page.call(frame => { const a = document.activeElement; if (a !== document.querySelector(frame)) return `예매 화면 ${a.dataset.label ?? a.tagName.toLowerCase()}`; const b = a.contentDocument.activeElement; const ring = b.tagName === 'CANVAS' ? (b.closest('.view').classList.contains('scene-focused') ? 'ring' : 'no-ring') : getComputedStyle(b).outlineStyle === 'solid' ? 'ring' : 'no-ring'; return `위젯 ${b.dataset.action ?? b.tagName.toLowerCase()} ${ring}`; }, FRAME);
    // From the last seat on the booking map, through the widget, back to the page.
    await page.call(() => [...document.querySelectorAll('#seats .seat')].at(-1).focus());
    const path = [];
    for (let i = 0; i < 4; i++) { await page.press('Tab'); path.push(await where()); }
    const expected = ['위젯 canvas ring', '위젯 compare ring', '위젯 photo ring'];
    if (JSON.stringify(path.slice(0, 3)) !== JSON.stringify(expected) || !path[3].startsWith('예매 화면')) throw new Error(`Tab 순서: ${path.join(' → ')} (기대 ${expected.join(' → ')} → 예매 화면)`);
    await page.call(frame => document.querySelector(frame).contentDocument.querySelector('[data-action="photo"]').focus(), FRAME);
    await page.press('Enter');
    await expectState(page, 'Enter로 현장 사진', widgetSnapshot, { photoLoaded: true, focus: 'back-to-3d' }, [FRAME]);
    await page.press('Escape');
    await expectState(page, 'Esc로 사진 닫기', widgetSnapshot, { photoLoaded: false, score: seatA.score, focus: 'photo' }, [FRAME]);
    await page.call(frame => document.querySelector(frame).contentDocument.querySelector('[data-action="compare"]').focus(), FRAME);
    await page.press('Enter');
    await expectState(page, 'Enter로 비교 시작', widgetSnapshot, { actions: has('end-compare'), focus: 'end-compare' }, [FRAME]);
    await page.press(' ');
    await expectState(page, 'Space로 비교 끝', widgetSnapshot, { actions: has('compare'), focus: 'compare', frameHeight: heightSynced }, [FRAME]);
  });

  await t.step('phone.unavailable', '게시 중지: 위젯 안내·다시 확인 버튼이 잘리지 않고, 예매 화면에도 알림', page, async () => {
    const { event } = await livePublication(t.api);
    await t.api(`/events/${event.id}/unpublish`, { method: 'POST', body: { expectedRevision: event.revision } });
    page.allowRequest(new RegExp(`/api/v1/publications/${slug}$`), 410);
    // The widget checks again when its page becomes visible (or every 15 s).
    await page.eval(`${frameDoc}.dispatchEvent(new Event('visibilitychange'))`);
    await expectState(page, '멈춤 안내', widgetSnapshot, { panel: '지금은 시야를 볼 수 없어요', actions: ['retry'], announcement: /^지금은 시야를 볼 수 없어요\. 공연 측에서/, frameHeight: heightSynced }, [FRAME]);
    await page.waitFor('예매 화면에 멈춤 안내가 나와야 해요', () => document.querySelector('#status').textContent.includes('시야 안내가 멈춘') || document.querySelector('#status').textContent);
    await frameLayout('멈춤 안내 배치');
    await livePublication(t.api);
  });
}

// ---- embed script ----------------------------------------------------------------
// Two widgets on one page, and what a page or frame from another origin can do.
async function embedChecks(t) {
  const { slug, publication } = await livePublication(t.api);
  const labels = publication.model.seats.map(s => s.label);
  const [first, second] = await Promise.all([expectedSeat(publication, labels[0]), expectedSeat(publication, labels.at(-1))]);
  const page = await t.newPage();
  await page.setViewport(1280, 720);
  const SECOND = '#second-widget iframe';

  await t.step('embed.two', '한 페이지에 위젯 두 개: 각자 고른 좌석과 높이를 따로 유지', page, async () => {
    await page.goto(`${t.base}/integration.html?publication=${slug}`);
    await page.waitFor('예매 좌석도가 나와야 해요', () => document.querySelectorAll('#seats .seat').length > 0);
    await page.call(slug => {
      const box = document.createElement('div'); box.id = 'second-widget'; document.querySelector('.right-column').append(box);
      window.uiCheckSecond = { events: [] };
      window.uiCheckSecond.widget = window.SightCheck.create({ container: box, publicationId: slug, onEvent: event => window.uiCheckSecond.events.push(event.type) });
    }, slug);
    await page.click(`#seats .seat[data-label="${attr(first.label)}"]`, { what: `예매 좌석 ${first.label}` });
    await page.waitFor('두 번째 위젯이 준비돼야 해요', () => window.uiCheckSecond.events.includes('ready') || window.uiCheckSecond.events.join(','));
    await page.call(label => window.uiCheckSecond.widget.selectSeat(label), second.label);
    await expectState(page, '첫 위젯', widgetSnapshot, { title: first.title, score: first.score, frameHeight: heightSynced }, [FRAME]);
    await expectState(page, '두 번째 위젯', widgetSnapshot, { title: second.title, score: second.score, frameHeight: heightSynced }, [SECOND]);
    const events = await page.call(() => window.uiCheckSecond.events);
    if (events.filter(type => type === 'seat-changed').length !== 1) throw new Error(`두 번째 위젯이 받은 이벤트: ${events.join(', ')}`);
  });

  await t.step('embed.foreign-frame', '다른 출처의 프레임: 위젯을 움직이거나 위젯 메시지를 받지 못하고, 가짜 메시지는 무시됨', page, async () => {
    // A sandboxed frame has an opaque origin ("null"): it stands for any other
    // site's script on the booking page. It sends the widget a seat, sends
    // the booking page a fake height and A/B marks, and counts what it hears.
    await page.call(slug => {
      window.uiCheckForeign = null;
      addEventListener('message', event => { if (event.data?.uiCheck) window.uiCheckForeign = event.data; });
      const script = `let heard = 0; addEventListener('message', e => { if (e.source !== window && e.data && e.data.namespace === 'sightcheck') heard++; });
        const fake = { namespace: 'sightcheck', version: 1, publicationId: ${JSON.stringify(slug)} };
        for (let i = 0; i < parent.frames.length; i++) { if (parent.frames[i] !== window) parent.frames[i].postMessage({ ...fake, type: 'select-seat', seatLabel: 'UI-CHECK-FOREIGN' }, '*'); }
        parent.postMessage({ ...fake, type: 'resize', height: 999 }, '*');
        parent.postMessage({ ...fake, type: 'compare-changed', a: 'UI-CHECK-A', b: 'UI-CHECK-B' }, '*');
        setTimeout(() => parent.postMessage({ uiCheck: true, heard, origin: origin }, '*'), 1500);`;
      const frame = document.createElement('iframe');
      frame.sandbox = 'allow-scripts'; frame.srcdoc = `<script>${script}<\/script>`; frame.style.cssText = 'width:10px;height:10px;border:0';
      document.body.append(frame);
    }, slug);
    // Meanwhile the booking page changes seats, so the widgets do send messages.
    await page.click(`#seats .seat[data-label="${attr(second.label)}"]`, { what: `예매 좌석 ${second.label}` });
    const report = await page.waitFor('다른 출처 프레임의 보고를 기다려요', () => window.uiCheckForeign || '보고 없음');
    if (report.origin !== 'null') throw new Error(`시험 프레임의 출처가 ${report.origin}예요 (기대 null).`);
    if (report.heard) throw new Error(`다른 출처 프레임이 위젯 메시지 ${report.heard}개를 받았어요.`);
    await expectState(page, '첫 위젯은 예매 좌석도를 따름', widgetSnapshot, { title: second.title, panel: isNull, marks: [], frameHeight: heightSynced }, [FRAME]);
    await expectState(page, '두 번째 위젯은 그대로', widgetSnapshot, { title: second.title, panel: isNull, frameHeight: heightSynced }, [SECOND]);
    const events = await page.call(() => window.uiCheckSecond.events);
    if (events.some(type => type === 'selection-unavailable' || type === 'compare-changed')) throw new Error(`가짜 메시지가 두 번째 위젯 이벤트로 넘어왔어요: ${events.join(', ')}`);
  });

  await t.step('embed.foreign-host', '허용하지 않은 사이트(localhost)는 위젯을 넣지 못하고, allowedOrigins에 넣으면 됨', page, async () => {
    const foreign = t.base.replace('127.0.0.1', 'localhost');
    const tryEmbed = async publicationId => {
      await page.goto(`${foreign}/integration.html`);
      return page.call((base, publicationId) => new Promise(resolve => {
        const box = document.createElement('div'); document.body.append(box);
        const seen = [];
        // Done at "ready", or after 2.5 s without it.
        window.SightCheck.create({ container: box, publicationId, baseUrl: base, onEvent: event => { seen.push(event.type); if (event.type === 'ready') resolve(seen); } });
        setTimeout(() => resolve(seen), 2500);
      }), t.base, publicationId);
    };
    // Chrome reports the refused frame as a console error and a failed request.
    page.allowConsole(/frame-ancestors|Refused to (frame|display)/);
    page.allowRequest(new RegExp(`/viewer\\.html\\?publication=${slug}$`), 0);
    const refused = await tryEmbed(slug);
    if (refused.length) throw new Error(`허용하지 않은 사이트에서 위젯이 열렸어요: ${refused.join(', ')}`);
    const { event } = await livePublication(t.api);
    const publish = allowedOrigins => t.api(`/events/${event.id}/publish`, { method: 'POST', body: { expectedRevision: event.revision, mode: 'demo', seatLabels: event.model.seats.map(s => s.label), rightsConfirmed: true, reviewer: 'UI 점검', allowedOrigins } });
    const allowed = (await publish([foreign])).event;
    const opened = await tryEmbed(allowed.publication.slug);
    if (!opened.includes('ready')) throw new Error(`allowedOrigins에 넣은 사이트에서 위젯이 준비되지 않았어요: ${opened.join(', ') || '이벤트 없음'}`);
    // Back to no allowed sites for the groups after this one.
    await t.api(`/events/${allowed.id}/publish`, { method: 'POST', body: { expectedRevision: allowed.revision, mode: 'demo', seatLabels: allowed.model.seats.map(s => s.label), rightsConfirmed: true, reviewer: 'UI 점검', allowedOrigins: [] } });
  });
}

async function operatorChecks(t, width, height) {
  const name = `operator-${width}`;
  const page = await t.newPage();
  await page.setViewport(width, height);
  const noScroll = named('페이지 스크롤 없음', got => got.x <= 0 && got.y <= 0);
  const scroll = width === 1280 ? { overflow: noScroll } : {};
  const saved = { message: isNull, status: '모든 변경 저장됨' };
  const event = () => demoEvent(t.api);
  let stageWidth, obstacleCount, published;

  await t.step(`${name}.load`, '로컬 모드로 열림, 데모 공연과 3D', page, async () => {
    const auth = await fetch(`${t.base}/api/v1/auth`).then(r => r.json());
    if (auth.mode !== 'local' || !auth.authenticated) throw new Error(`로컬 모드가 아니에요: ${JSON.stringify(auth)}`);
    await page.goto(`${t.base}/operator.html`);
    await expectState(page, '운영 스튜디오 첫 화면', operatorSnapshot, { ...saved, bare: false, step: 'space', crumb: named(`${DEMO_PROJECT} / ${DEMO_EVENT}`, got => got?.includes(DEMO_PROJECT) && got.includes(DEMO_EVENT)), forms: has('space-form') });
    await page.waitFor('운영 3D 화면이 그려져야 해요', sceneColors, [null, '#scene']);
  });

  const steps = [
    ['space', '01 공간', { forms: has('space-form'), viewsHidden: false }],
    ['layout', '02 배치', { forms: named('설치물 또는 관람대상 편집', got => got.includes('obstacle-form') || got.includes('target-form')), viewsHidden: false }],
    ['review', '03 대조', { photoViewHidden: false, viewsHidden: false }],
    ['publish', '04 게시', { viewsHidden: true, panelTitle: /^게시/ }],
  ];
  for (const [id, label, expected] of steps) {
    await t.step(`${name}.step-${id}`, `${label} 열기${width === 1280 ? ' (페이지 스크롤 없음)' : ''}`, page, async () => {
      await page.click(`[data-step="${id}"]`, { what: `${label} 단계` });
      await expectState(page, `${label} 화면`, operatorSnapshot, { message: isNull, step: id, studioStep: `step-${id}`, mapView: 'seats', mapCaption: notNull, ...expected, ...scroll });
    });
  }

  // Each step and tab: seat tools and legend still fit under the toolbar, and
  // the picture view hides them and shows the empty state without a page scroll.
  await t.step(`${name}.plan-toolbar`, '좌석도 전환: 모든 단계·탭에서 좌석 ↔ 원본 도면, 도구와 범례는 좌석에만', page, async () => {
    const places = [['space', 'info', '01 공간 · 공간 정보'], ['space', 'floor', '01 공간 · 좌석 높이'], ['layout', null, '02 배치'], ['review', null, '03 대조'], ['publish', null, '04 게시']];
    const fits = named('좌석도 안에서 스크롤 없음', got => got <= 0);
    for (const [step, tab, where] of places) {
      await page.click(`[data-step="${step}"]`, { what: `${where} 단계` });
      if (tab && (await page.call(tab => document.querySelector(`[data-tab="space:${tab}"]`)?.getAttribute('aria-selected'), tab)) !== 'true') await page.click(`[data-tab="space:${tab}"]`, { what: `${where} 탭` });
      const seats = await expectState(page, `${where}: 좌석`, planSnapshot, { mapView: 'seats', caption: notNull, enlarge: false, mapScroll: fits, overflow: noScroll });
      const toolsBefore = seats.tools, legendBefore = seats.legend;
      await page.click('[data-map-view="plan"]', { what: `${where}: 원본 도면` });
      await expectState(page, `${where}: 원본 도면 없음`, planSnapshot, { mapView: 'plan', caption: '', tools: false, legend: false, empty: '원본 도면이 아직 없어요', emptyScroll: named('빈 안내가 잘리지 않음', got => got <= 0), overflow: noScroll });
      await page.click('[data-map-view="seats"]', { what: `${where}: 좌석` });
      await expectState(page, `${where}: 다시 좌석`, planSnapshot, { mapView: 'seats', tools: toolsBefore, legend: legendBefore });
    }
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    if ((await page.call(() => document.querySelector('[data-tab="space:info"]')?.getAttribute('aria-selected'))) !== 'true') await page.click('[data-tab="space:info"]', { what: '공간 정보 탭' });
  });

  // Measured with the box's own font, so the form keeps its saved values.
  await t.step(`${name}.measure-fit`, '크기·위치 칸: 9글자 값(-0.123456)이 잘리지 않음 (01 공간·02 배치)', page, async () => {
    const fit = () => {
      const boxes = [...document.querySelectorAll('#editor .measures input')], context = document.createElement('canvas').getContext('2d');
      if (boxes.length < 3) return `크기 칸이 ${boxes.length}개뿐`;
      const cut = boxes.filter(box => { context.font = getComputedStyle(box).font; return context.measureText('-0.123456').width > box.clientWidth; });
      return cut.length ? `잘리는 칸: ${cut.map(box => `${box.id} ${box.clientWidth}px`).join(', ')}` : true;
    };
    await page.waitFor('01 공간 무대 크기 칸에 9글자가 들어가야 해요', fit);
    await page.click('[data-step="layout"]', { what: '02 배치 단계' });
    await page.waitFor('02 배치 크기·위치 칸에 9글자가 들어가야 해요', fit);
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    await expectState(page, '01 공간으로 돌아오기', operatorSnapshot, { ...saved, forms: has('space-form') });
  });

  // Behaviour checks that need no second screen size run at 1440 only.
  const wide = width === 1440;
  if (wide) await t.step(`${name}.form-memory`, '입력 기억: 공간 정보 → 좌석 높이 탭·02 배치 → 돌아와도 그대로', page, async () => {
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    await expectState(page, '01 공간 화면', operatorSnapshot, { ...saved, forms: has('space-form') });
    const original = await fieldValue(page, '#event-session'), typed = 'UI 점검 · 저장 안 한 회차';
    await page.fill('#event-session', typed);
    await expectState(page, '입력한 뒤', operatorSnapshot, { message: isNull, status: '저장하지 않은 변경이 있어요' });
    const kept = async where => { const now = await fieldValue(page, '#event-session'); if (now !== typed) throw new Error(`${where}: 적용 회차가 "${now}"예요 (기대 "${typed}").`); };
    await page.click('[data-tab="space:floor"]', { what: '좌석 높이 탭' });
    await expectState(page, '좌석 높이 탭', operatorSnapshot, { forms: has('floor-form'), status: '저장하지 않은 변경이 있어요' });
    await page.click('[data-tab="space:info"]', { what: '공간 정보 탭' });
    await expectState(page, '공간 정보 탭', operatorSnapshot, { forms: has('space-form') });
    await kept('탭을 오간 뒤');
    await page.click('[data-step="layout"]', { what: '02 배치 단계' });
    await expectState(page, '02 배치 화면', operatorSnapshot, { step: 'layout', status: '저장하지 않은 변경이 있어요' });
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    await expectState(page, '01 공간 화면', operatorSnapshot, { step: 'space', forms: has('space-form'), status: '저장하지 않은 변경이 있어요' });
    await kept('단계를 오간 뒤');
    // Typing the old text back leaves nothing unsaved.
    await setValue(page, '#event-session', original);
    await expectState(page, '원래 값으로 되돌린 뒤', operatorSnapshot, saved);
  });

  if (wide) await t.step(`${name}.overview-seat`, '01 공간 전체 보기에는 고른 좌석 없음, 좌석을 누르면 그 시점과 표시, 02 배치는 유지', page, async () => {
    await expectState(page, '01 공간 전체 보기', operatorSnapshot, { step: 'space', viewMode: 'overview', currentSeats: [] });
    const label = await page.call(() => document.querySelectorAll('#seat-map .seat')[3]?.dataset.seat);
    await page.click(`#seat-map .seat[data-seat="${attr(label)}"]`, { what: `좌석 ${label}` });
    await expectState(page, `${label} 시점`, operatorSnapshot, { viewMode: 'seat', currentSeats: [label], sceneTag: /시점$/ });
    await page.click('[data-view="overview"]', { what: '공간 전체 보기' });
    await expectState(page, '다시 공간 전체', operatorSnapshot, { viewMode: 'overview', currentSeats: [], sceneTag: '공간 전체' });
    await page.click('[data-step="layout"]', { what: '02 배치 단계' });
    await expectState(page, '02 배치 화면', operatorSnapshot, { step: 'layout', viewMode: 'seat', currentSeats: [label] });
  });

  await t.step(`${name}.stepper`, '무대 폭 ▲ 버튼: 0.1 올라가고 저장 안 된 변경 표시', page, async () => {
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    await expectState(page, '01 공간 화면', operatorSnapshot, { ...saved, forms: has('space-form') });
    const before = Number(await page.call(() => document.querySelector('#stage-size-0').value));
    await page.click('button[data-nudge-for="stage-size-0"][data-delta="0.1"]', { what: '무대 폭 0.1 올리기' });
    stageWidth = Number((before + 0.1).toFixed(6));
    await page.waitFor(`무대 폭이 ${before} → ${stageWidth}이 돼야 해요`, want => Number(document.querySelector('#stage-size-0').value) === want || `지금 값 ${document.querySelector('#stage-size-0').value}`, [stageWidth]);
    await expectState(page, '저장 안 된 변경 표시', operatorSnapshot, { message: isNull, status: '저장하지 않은 변경이 있어요' });
  });

  await t.step(`${name}.save`, '저장: 서버에 새 무대 폭이 저장됨', page, async () => {
    await page.click('#space-form button[type="submit"]', { what: '저장 버튼' });
    await expectState(page, '저장 끝', operatorSnapshot, { ...saved, toast: '공간 정보를 저장했어요.' });
    const stored = (await event()).model.stageWidth;
    if (stored !== stageWidth) throw new Error(`서버의 무대 폭이 ${stored}예요 (기대 ${stageWidth}).`);
  });

  if (wide) await t.step(`${name}.stage-limits`, '무대 폭 250은 저장 거절(서버 값 그대로), ▼는 최솟값 2에서 멈춤', page, async () => {
    const rendered = await page.call(() => document.querySelector('#stage-size-0').defaultValue);
    await setValue(page, '#stage-size-0', '250');
    await page.click('#space-form button[type="submit"]', { what: '저장 버튼' });
    await expectState(page, '범위 안내', operatorSnapshot, { message: /무대 폭은 2~200m 사이로 적어 주세요\./, status: '저장하지 않은 변경이 있어요' });
    const stored = (await event()).model.stageWidth;
    if (stored !== stageWidth) throw new Error(`거절한 값이 저장됐어요: 서버의 무대 폭 ${stored} (기대 ${stageWidth}).`);
    await setValue(page, '#stage-size-0', '2.05');
    const down = 'button[data-nudge-for="stage-size-0"][data-delta="-0.1"]';
    for (const want of ['2.0', '2.0']) {
      await page.click(down, { what: '무대 폭 0.1 내리기' });
      await page.waitFor(`▼ 뒤 무대 폭이 ${want}이어야 해요`, want => document.querySelector('#stage-size-0').value === want || `지금 값 ${document.querySelector('#stage-size-0').value}`, [want]);
    }
    await setValue(page, '#stage-size-0', rendered);
    await page.click('#message [data-action="dismiss"]', { what: '안내 닫기' });
    await expectState(page, '되돌린 뒤', operatorSnapshot, saved);
  });

  await t.step(`${name}.obstacle-add`, '설치물 추가 후 저장', page, async () => {
    await page.click('[data-step="layout"]', { what: '02 배치 단계' });
    if ((await page.call(() => document.querySelector('[data-tab="layout:obstacles"]')?.getAttribute('aria-selected'))) !== 'true') await page.click('[data-tab="layout:obstacles"]', { what: '설치물 탭' });
    obstacleCount = (await event()).model.obstacles.length;
    await expectState(page, '설치물 목록', operatorSnapshot, { ...saved, obstacles: named(`${obstacleCount}개`, got => got.length === obstacleCount) });
    await page.click('[data-action="add-obstacle"]', { what: '+ 설치물 추가' });
    await expectState(page, '새 설치물', operatorSnapshot, { message: isNull, obstacles: named(`${obstacleCount + 1}개`, got => got.length === obstacleCount + 1), selectedObstacle: '새 설치물', status: '저장하지 않은 변경이 있어요' });
    await page.click('#obstacle-form button[type="submit"]', { what: '저장 버튼' });
    await expectState(page, '설치물 저장 끝', operatorSnapshot, { ...saved, toast: '설치물을 저장했어요.' });
    const stored = (await event()).model.obstacles;
    if (stored.length !== obstacleCount + 1 || !stored.some(o => o.name === '새 설치물')) throw new Error(`서버의 설치물: ${stored.map(o => o.name).join(', ')}`);
  });

  await t.step(`${name}.obstacle-delete`, '설치물 삭제: 확인 창에서 취소하면 그대로, 삭제하면 지워짐', page, async () => {
    await page.click('[data-action="delete-obstacle"]', { what: '삭제 버튼' });
    await expectState(page, '삭제 확인 창', operatorSnapshot, { dialog: '‘새 설치물’을 지울까요?' });
    await page.click('#dialog [data-action="close-dialog"]', { what: '확인 창의 취소' });
    await expectState(page, '취소한 뒤', operatorSnapshot, { ...saved, dialog: isNull, obstacles: named(`${obstacleCount + 1}개`, got => got.length === obstacleCount + 1), selectedObstacle: '새 설치물' });
    if ((await event()).model.obstacles.length !== obstacleCount + 1) throw new Error('취소했는데 서버에서 설치물이 지워졌어요.');
    await page.click('[data-action="delete-obstacle"]', { what: '삭제 버튼' });
    await expectState(page, '삭제 확인 창', operatorSnapshot, { dialog: '‘새 설치물’을 지울까요?' });
    await page.click('#dialog [data-action="confirm-delete-obstacle"]', { what: '확인 창의 삭제' });
    await expectState(page, '삭제한 뒤', operatorSnapshot, { ...saved, dialog: isNull, toast: '지우고 저장했어요.', obstacles: named(`${obstacleCount}개, 새 설치물 없음`, got => got.length === obstacleCount && !got.includes('새 설치물')) });
    const stored = (await event()).model.obstacles;
    if (stored.length !== obstacleCount || stored.some(o => o.name === '새 설치물')) throw new Error(`서버의 설치물: ${stored.map(o => o.name).join(', ')}`);
  });

  if (wide) await t.step(`${name}.obstacle-select`, '02 배치 설치물 고르기: 이름표는 상자 없이 그대로', page, async () => {
    await page.click('[data-view="overview"]', { what: '공간 전체 보기' });
    const items = await page.call(() => [...document.querySelectorAll('#editor [data-obstacle]')].map(b => [b.dataset.obstacle, b.textContent.trim()]));
    const [id, label] = items.at(-1);
    await page.click(`#editor [data-obstacle="${attr(id)}"]`, { what: `설치물 ${label}` });
    await expectState(page, `${label} 고름`, operatorSnapshot, { ...saved, selectedObstacle: label, viewMode: 'overview' });
    await page.waitFor(`${label} 이름표가 상자 없이 보여야 해요`, label => {
      const tags = [...document.querySelectorAll('#scene-labels .obstacle-label')];
      if (!tags.some(tag => tag.textContent === label)) return `이름표: ${tags.map(tag => tag.textContent).join(', ') || '없음'}`;
      const boxed = tags.filter(tag => {
        const style = getComputedStyle(tag);
        return tag.className !== 'obstacle-label' || (style.borderStyle !== 'none' && parseFloat(style.borderWidth) > 0) || style.outlineStyle !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.boxShadow !== 'none';
      });
      return boxed.length ? `상자가 있는 이름표: ${boxed.map(tag => `${tag.textContent} (${tag.className})`).join(', ')}` : true;
    }, [label]);
  });

  if (wide) await t.step(`${name}.conflict`, '동시 수정: 충돌 안내 → 불러오기 전엔 저장 거절 → 불러오면 서버 값, 다시 저장됨', page, async () => {
    await page.click('[data-action="add-obstacle"]', { what: '+ 설치물 추가' });
    await expectState(page, '저장 안 한 새 설치물', operatorSnapshot, { message: isNull, selectedObstacle: '새 설치물', status: '저장하지 않은 변경이 있어요' });
    // Another operator changes the same show meanwhile.
    const before = await event(), theirs = Number((before.model.stageWidth + 1).toFixed(6));
    await t.api(`/events/${before.id}`, { method: 'PATCH', body: { expectedRevision: before.revision, model: { ...before.model, stageWidth: theirs }, name: before.name, sessionLabel: before.sessionLabel } });
    const changed = await event();
    // The page's save is refused with 409 (expected), then it loads the server version.
    page.allowRequest(new RegExp(`/api/v1/events/${changed.id}$`), 409);
    await page.click('#obstacle-form button[type="submit"]', { what: '저장 버튼' });
    await expectState(page, '충돌 안내', operatorSnapshot, { message: /^다른 운영자가 이 공연을 바꿨어요/, status: '다른 운영자가 바꾼 내용이 있어요' });
    await page.click('#obstacle-form button[type="submit"]', { what: '저장 버튼 (다시)' });
    await expectState(page, '불러오기 확인 창', operatorSnapshot, { dialog: '최신 내용을 불러올까요?' });
    await page.click('#dialog [data-action="close-dialog"]', { what: '확인 창의 취소' });
    await expectState(page, '취소한 뒤', operatorSnapshot, { dialog: isNull, status: '다른 운영자가 바꾼 내용이 있어요' });
    const server = await event();
    if (server.revision !== changed.revision || server.model.obstacles.length !== obstacleCount) throw new Error(`충돌 중에 저장됐어요: 리비전 ${changed.revision} → ${server.revision}, 설치물 ${server.model.obstacles.length}개`);
    await page.click('#message [data-action="open-conflict"]', { what: '최신 내용 불러오기' });
    await expectState(page, '불러오기 확인 창', operatorSnapshot, { dialog: '최신 내용을 불러올까요?' });
    await page.click('#dialog [data-action="confirm-reload"]', { what: '확인 창의 불러오기' });
    await expectState(page, '최신 내용', operatorSnapshot, { ...saved, dialog: isNull, toast: '최신 내용을 불러왔어요.', obstacles: named(`${obstacleCount}개, 새 설치물 없음`, got => got.length === obstacleCount && !got.includes('새 설치물')) });
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    await page.waitFor(`서버의 무대 폭 ${theirs}이 보여야 해요`, want => Number(document.querySelector('#stage-size-0')?.value) === want || `지금 값 ${document.querySelector('#stage-size-0')?.value}`, [theirs]);
    await page.click('button[data-nudge-for="stage-size-0"][data-delta="0.1"]', { what: '무대 폭 0.1 올리기' });
    await page.click('#space-form button[type="submit"]', { what: '저장 버튼' });
    await expectState(page, '다시 저장', operatorSnapshot, { ...saved, toast: '공간 정보를 저장했어요.' });
    const stored = (await event()).model.stageWidth, want = Number((theirs + 0.1).toFixed(6));
    if (stored !== want) throw new Error(`서버의 무대 폭이 ${stored}예요 (기대 ${want}).`);
  });

  await t.step(`${name}.publish`, '검수 전 시연으로 2개 좌석 게시', page, async () => {
    await page.click('[data-step="publish"]', { what: '04 게시 단계' });
    await expectState(page, '04 게시 화면', operatorSnapshot, { message: isNull, step: 'publish', panelTitle: /^게시/ });
    if ((await page.call(operatorSnapshot)).panelTitle === '게시했어요') await page.click('[data-action="republish"]', { what: '좌석 바꿔서 다시 게시하기' });
    await page.click('[data-action="scope-clear"]', { what: '선택 해제' });
    const labels = await page.call(() => [...document.querySelectorAll('#seat-map .seat[data-seat-mode="publish"]')].slice(0, 2).map(b => b.dataset.seat));
    for (const label of labels) await page.click(`#seat-map .seat[data-seat="${attr(label)}"]`, { what: `좌석 ${label}` });
    await expectState(page, '좌석 2개 고름', operatorSnapshot, { message: isNull, submit: '2개 좌석 게시하기' });
    // The seat tools and legend still fit under the map toolbar; the picture view hides them and keeps the choice.
    const fits = { mapScroll: named('좌석도 안에서 스크롤 없음', got => got <= 0), ...scroll };
    await expectState(page, '게시할 좌석 고르기', planSnapshot, { mapView: 'seats', tools: true, legend: true, ...fits });
    await page.click('[data-map-view="plan"]', { what: '원본 도면' });
    await expectState(page, '게시 단계의 원본 도면', planSnapshot, { mapView: 'plan', tools: false, legend: false, empty: notNull, ...fits });
    await page.click('[data-map-view="seats"]', { what: '좌석' });
    await expectState(page, '다시 좌석', operatorSnapshot, { mapView: 'seats', submit: '2개 좌석 게시하기' });
    await page.click('label[for="publication-mode-demo"]', { what: '검수 전 시연으로 공개' });
    await page.fill('#publication-reviewer', 'UI 점검');
    // The stand-in booking site, where the copied embed code is pasted later.
    await page.fill('#publication-origins', t.host.origin);
    await page.click('label[for="publication-rights"]', { what: '게시 권한 확인' });
    const form = await page.call(() => ({ mode: document.querySelector('#publication-mode-demo').checked, rights: document.querySelector('#publication-rights').checked, reviewer: document.querySelector('#publication-reviewer').value }));
    if (!form.mode || !form.rights || form.reviewer !== 'UI 점검') throw new Error(`게시 입력이 채워지지 않았어요: ${JSON.stringify(form)}`);
    await page.click('#publish-form button[type="submit"]', { what: '2개 좌석 게시하기' });
    await expectState(page, '게시 끝', operatorSnapshot, { message: isNull, panelTitle: '게시했어요', status: '게시 중 · 2개 좌석', toast: '검수 전 시연으로 게시했어요.', ...scroll });
    // The embed code box shows the whole code where the panel has room (1440×900);
    // at 1280×720 it grows only into free space. The panel itself never scrolls.
    await page.waitFor(`삽입 코드 칸이 ${wide ? '코드를 다 보여 주고 ' : ''}게시 패널은 스크롤되지 않아야 해요`, whole => {
      const code = document.querySelector('#embed-code'), body = document.querySelector('#editor .panel-body');
      if (!code || !body) return '삽입 코드 칸 없음';
      if (body.scrollHeight > body.clientHeight) return `게시 패널이 ${body.scrollHeight - body.clientHeight}px 스크롤돼요`;
      if (code.clientHeight < 78) return `삽입 코드 칸이 ${code.clientHeight}px로 3줄보다 낮아요`;
      return !whole || code.scrollHeight <= code.clientHeight || `삽입 코드 칸 ${code.clientHeight}px, 코드 ${code.scrollHeight}px`;
    }, [wide]);
    const links = await page.call(() => ({ viewer: document.querySelector('#viewer-url').value, integration: document.querySelector('a.link[href*="/integration.html"]')?.href }));
    if (!/\/viewer\.html\?publication=[a-f0-9-]+$/.test(links.viewer) || !links.integration) throw new Error(`게시 링크가 이상해요: ${JSON.stringify(links)}`);
    // 코드 복사 copies this text as it is.
    const code = await fieldValue(page, '#embed-code');
    published = { labels, ...links, code, slug: new URL(links.viewer).searchParams.get('publication') };
  });

  // The copied code, pasted unchanged into a blank page of the allowed site,
  // on a laptop and on a phone. The page's own seat map would call
  // selectSeat; the widget's own compare button starts the comparison.
  if (!wide) await t.step(`${name}.embed-code`, '복사한 삽입 코드를 허용한 사이트의 빈 페이지에 넣으면 1280×720과 휴대폰에서 안쪽 스크롤 없이 보임', page, async () => {
    const { publication } = await t.api(`/publications/${published.slug}`);
    const [a, b] = await Promise.all(published.labels.map(label => expectedSeat(publication, label)));
    const url = t.host.serve(`<!doctype html>\n<html lang="ko">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>예매 사이트</title></head>\n<body>\n${published.code}\n</body>\n</html>\n`);
    for (const [screen, w, h, options] of [['1280×720', 1280, 720, {}], ['휴대폰 360×800', 360, 800, PHONE]]) {
      const host = await t.newPage();
      await host.setViewport(w, h, options);
      await host.goto(url);
      // A tab behind others does not render, so the widget would not resize.
      await host.send('Page.bringToFront');
      const frame = await host.browser.frame(`publication=${published.slug}`);
      const select = label => host.call(label => document.querySelector('[data-sightcheck-publication]').sightcheck.selectSeat(label), label);
      // Frame height (booking page) equals the widget's height (inside the frame), with nothing scrolling inside.
      const expectPasted = async (what, expected) => {
        await expectState(frame, `${screen} · ${what}`, widgetSnapshot, expected);
        for (const start = Date.now(); ;) {
          const [outside, inside] = await Promise.all([
            host.call(() => ({ frameHeight: document.querySelector('[data-sightcheck-publication] iframe').style.height, scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth })),
            frame.call(() => ({ widgetHeight: Math.ceil(document.querySelector('.widget').getBoundingClientRect().height), innerScroll: document.documentElement.scrollHeight - innerHeight })),
          ]);
          if (outside.frameHeight === `${inside.widgetHeight}px` && inside.innerScroll <= 0 && outside.scrollX <= 0) return;
          if (Date.now() - start > 5000) throw new Error(`${screen} · ${what}: iframe ${outside.frameHeight}, 위젯 ${inside.widgetHeight}px, 안쪽 스크롤 ${inside.innerScroll}px, 가로 스크롤 ${outside.scrollX}px`);
          await sleep(100);
        }
      };
      await expectState(frame, `${screen} · 위젯 준비`, widgetSnapshot, { panel: '좌석을 골라 주세요' });
      await select(a.label);
      await expectPasted(`좌석 ${a.label}`, { title: a.title, score: a.score });
      // Clicked from inside the frame: mouse and touch input routed into a
      // cross-origin frame sometimes stalls for a minute in headless Chrome.
      await frame.call(() => document.querySelector('[data-action="compare"]').click());
      await expectState(frame, `${screen} · 비교 시작`, widgetSnapshot, { actions: has('end-compare') });
      await select(b.label);
      await expectPasted(`${a.label}·${b.label} 비교`, { title: '시야 비교', compare: [`A · ${a.title} = ${a.score}`, `B · ${b.title} = ${b.score}`] });
      await host.close();
    }
  });

  const viewer = await t.newPage();
  await viewer.setViewport(width, height);
  await t.step(`${name}.widget-link`, '게시 링크로 관객 위젯과 예매 화면 예시가 열림', viewer, async () => {
    const { publication } = await t.api(`/publications/${published.slug}`);
    const names = publication.model.seats.map(s => s.label);
    if (JSON.stringify(names) !== JSON.stringify(published.labels)) throw new Error(`게시된 좌석이 ${names.join(', ')}예요 (기대 ${published.labels.join(', ')}).`);
    const seat = await expectedSeat(publication, published.labels[0]);
    await viewer.goto(published.viewer);
    await expectState(viewer, '관객용 링크', widgetSnapshot, { panel: '좌석을 골라 주세요' });
    await viewer.goto(`${published.viewer}&seat=${encodeURIComponent(seat.label)}`);
    await expectState(viewer, `관객용 링크 · ${seat.label}`, widgetSnapshot, { title: seat.title, score: seat.score });
    await viewer.goto(published.integration);
    await viewer.waitFor('예매 화면 예시에 게시한 2개 좌석이 나와야 해요', want => JSON.stringify([...document.querySelectorAll('#seats .seat')].map(b => b.dataset.label)) === want || document.querySelector('#status').textContent, [JSON.stringify(published.labels)]);
    await expectState(viewer, '예매 화면 예시의 위젯', widgetSnapshot, { panel: '좌석을 골라 주세요', frameHeight: heightSynced }, [FRAME]);
  });

  if (wide) await planChecks(t, page, name, published);
}

// The seat plan picture: upload through the panel's file input, zoom, the
// 크게 보기 dialog, replace, delete, and privacy. Runs on the operator page
// after the publication of the steps above exists.
async function planChecks(t, page, name, published) {
  const saved = { message: isNull, status: '모든 변경 저장됨' };
  const files = {
    first: path.join(resources.tempDir, '오름아트홀-1층-좌석배치도.png'),
    second: path.join(resources.tempDir, '바꾼-도면-세로.png'),
    wrong: path.join(resources.tempDir, '도면.gif'),
  };
  await writeFile(files.first, planPng(1600, 1000, [176, 18, 44]));
  await writeFile(files.second, planPng(900, 1300, [14, 107, 117]));
  await writeFile(files.wrong, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)]));
  const server = () => demoEvent(t.api);
  let typed;
  // Asset downloads so far (03 대조 may have loaded photos): each picture is fetched once.
  let fetched = 0;
  const downloads = count => named(`원본 도면 ${count}번 받음`, got => got === fetched + count);
  // The widget-link step put its own tab in front; input to a tab behind it is slow.
  await page.send('Page.bringToFront');

  await t.step(`${name}.plan-empty`, '원본 도면 없음: 빈 안내, 키보드로 올리기 버튼에 초점', page, async () => {
    await page.click('[data-step="space"]', { what: '01 공간 단계' });
    await page.click('[data-map-view="plan"]', { what: '원본 도면' });
    fetched = (await expectState(page, '원본 도면 없음', planSnapshot, { mapView: 'plan', empty: '원본 도면이 아직 없어요', enlarge: false, notice: isNull })).downloads;
    await page.press('Tab');
    await expectState(page, '올리기 버튼에 키보드 초점', planSnapshot, { focus: 'plan-file', focusRing: 'solid' });
  });

  await t.step(`${name}.plan-upload`, '올리기: 저장 안 한 입력은 그대로(저장도 안 됨), 맞춤 100%, 게시는 그대로이고 공개 자료에 없음', page, async () => {
    const before = await server();
    typed = 'UI 점검 · 도면 올리는 동안 쓴 회차';
    await page.fill('#event-session', typed);
    await expectState(page, '입력한 뒤', operatorSnapshot, { message: isNull, status: '저장하지 않은 변경이 있어요' });
    await page.setFiles('#plan-file', [files.first]);
    // The toast lasts 4.5 s, so it is checked before the picture has to be ready.
    await expectState(page, '올렸다는 안내', planSnapshot, { toast: '원본 도면을 올렸어요.' });
    await expectState(page, '올린 뒤', planSnapshot, { caption: '오름아트홀-1층-좌석배치도.png', enlarge: true, empty: isNull, panelState: 'ready', panelLevel: '100%', panelOut: true, panelFit: true, panelHint: false, panelFitted: true, status: '저장하지 않은 변경이 있어요', downloads: downloads(1) });
    const kept = await fieldValue(page, '#event-session');
    if (kept !== typed) throw new Error(`올린 뒤 적용 회차가 "${kept}"예요 (기대 "${typed}").`);
    const after = await server();
    if (!after.planImage || after.planImage.name !== '오름아트홀-1층-좌석배치도.png') throw new Error(`서버에 원본 도면이 없어요: ${JSON.stringify(after.planImage)}`);
    if (after.sessionLabel !== before.sessionLabel) throw new Error(`입력한 회차가 함께 저장됐어요: "${after.sessionLabel}"`);
    if (after.revision !== before.revision + 1) throw new Error(`리비전이 ${before.revision} → ${after.revision}이에요 (기대 +1).`);
    // The picture is operator-only: the live publication keeps working and never carries it.
    const response = await fetch(`${t.base}/api/v1/publications/${published.slug}`), body = await response.text();
    if (response.status !== 200) throw new Error(`도면을 올린 뒤 게시가 ${response.status}로 멈췄어요.`);
    if (body.includes(after.planImage.assetId) || body.includes('planImage') || body.includes('좌석배치도')) throw new Error('공개 게시 자료에 원본 도면이 들어 있어요.');
    const leak = await fetch(`${t.base}/api/v1/publications/${published.slug}/assets/${after.planImage.assetId}`);
    if (leak.status !== 404) throw new Error(`공개 사진 주소로 원본 도면이 열려요 (${leak.status}).`);
  });

  await t.step(`${name}.plan-zoom`, '확대: + → 150%와 끌기 안내, − → 100%, 맞춤, 다시 200%', page, async () => {
    await page.click('#plan-host [data-action="in"]', { what: '확대' });
    await expectState(page, '150%', planSnapshot, { panelLevel: '150%', panelHint: true, panelOut: false, panelFit: false });
    await page.click('#plan-host [data-action="out"]', { what: '축소' });
    await expectState(page, '100%', planSnapshot, { panelLevel: '100%', panelHint: false, panelOut: true });
    await page.click('#plan-host [data-action="in"]', { what: '확대' });
    await page.click('#plan-host [data-action="in"]', { what: '확대' });
    await expectState(page, '200%', planSnapshot, { panelLevel: '200%', panelHint: true });
    await page.click('#plan-host [data-action="fit"]', { what: '맞춤' });
    await expectState(page, '맞춤', planSnapshot, { panelLevel: '100%', panelHint: false, panelFit: true, panelFitted: true });
    await page.click('#plan-host [data-action="in"]', { what: '확대' });
    await page.click('#plan-host [data-action="in"]', { what: '확대' });
    await expectState(page, '다시 200%', planSnapshot, { panelLevel: '200%', panelHint: true });
  });

  await t.step(`${name}.plan-dialog`, '크게 보기: 같은 그림을 다시 받지 않음, 확대, Esc로 닫으면 버튼으로 초점, 패널 확대는 그대로', page, async () => {
    await page.click('[data-action="open-plan"]', { what: '크게 보기' });
    await expectState(page, '크게 보기 창', planSnapshot, { dialogTitle: '오름아트홀-1층-좌석배치도.png', dialogState: 'ready', dialogLevel: '100%', dialogHint: false, downloads: downloads(1), focus: 'plan-view__viewport' });
    await page.click('#plan-dialog [data-action="in"]', { what: '창의 확대' });
    await page.click('#plan-dialog [data-action="in"]', { what: '창의 확대' });
    await page.click('#plan-dialog [data-action="in"]', { what: '창의 확대' });
    await expectState(page, '창 300%', planSnapshot, { dialogLevel: '300%', dialogHint: true });
    await page.press('Escape');
    await expectState(page, '창 닫힘', planSnapshot, { dialogTitle: isNull, focus: 'open-plan', panelLevel: '200%' });
  });

  await t.step(`${name}.plan-replace`, '다른 그림으로 바꾸기: 그 사이 다른 저장이 있어도 충돌 없이 바뀌고 이전 파일은 사라짐', page, async () => {
    await page.click('[data-action="open-plan"]', { what: '크게 보기' });
    await expectState(page, '크게 보기 창', planSnapshot, { dialogState: 'ready' });
    // Another session saves without changing the layout: the page's revision is
    // stale, so the upload gets 409, loads the latest version and sends again.
    const stale = await server();
    const before = stale.planImage;
    await t.api(`/events/${stale.id}`, { method: 'PATCH', body: { expectedRevision: stale.revision } });
    page.allowRequest(new RegExp(`/api/v1/events/${stale.id}/plan-image$`), 409);
    await page.setFiles('#plan-file-replace', [files.second]);
    await expectState(page, '바꿨다는 안내', planSnapshot, { toast: '원본 도면을 바꿨어요.', toastInDialog: true });
    await expectState(page, '바꾼 뒤', planSnapshot, { dialogTitle: '바꾼-도면-세로.png', dialogState: 'ready', dialogLevel: '100%', dialogMessage: isNull, caption: '바꾼-도면-세로.png', downloads: downloads(2) });
    await expectState(page, '충돌 안내 없음', operatorSnapshot, { message: isNull, status: '저장하지 않은 변경이 있어요' });
    const after = (await server()).planImage;
    if (after?.name !== '바꾼-도면-세로.png' || after.assetId === before.assetId) throw new Error(`서버의 원본 도면: ${JSON.stringify(after)}`);
    const old = await fetch(`${t.base}/api/v1/assets/${before.assetId}`);
    if (old.status !== 404) throw new Error(`바꾸기 전 파일이 아직 열려요 (${old.status}).`);
    page.allowRequest(new RegExp(`/api/v1/assets/${before.assetId}$`), 404);
  });

  await t.step(`${name}.plan-delete`, '지우기: 확인 창에서 취소하면 그대로, 지우면 빈 안내', page, async () => {
    await page.click('#plan-dialog [data-action="delete-plan"]', { what: '지우기' });
    await expectState(page, '지우기 확인 창', planSnapshot, { confirm: '원본 도면을 지울까요?', dialogTitle: '바꾼-도면-세로.png' });
    await page.click('#dialog [data-action="close-dialog"]', { what: '확인 창의 취소' });
    await expectState(page, '취소한 뒤', planSnapshot, { confirm: isNull, dialogTitle: '바꾼-도면-세로.png', dialogState: 'ready' });
    if (!(await server()).planImage) throw new Error('취소했는데 서버에서 원본 도면이 지워졌어요.');
    await page.click('#plan-dialog [data-action="delete-plan"]', { what: '지우기' });
    await expectState(page, '지우기 확인 창', planSnapshot, { confirm: '원본 도면을 지울까요?' });
    await page.click('#dialog [data-action="confirm-delete-plan"]', { what: '확인 창의 지우기' });
    await expectState(page, '지웠다는 안내', planSnapshot, { toast: '원본 도면을 지웠어요.' });
    await expectState(page, '지운 뒤', planSnapshot, { confirm: isNull, dialogTitle: isNull, empty: '원본 도면이 아직 없어요', enlarge: false, caption: '', focus: 'plan-file' });
    if ((await server()).planImage) throw new Error('서버에 원본 도면이 남아 있어요.');
  });

  await t.step(`${name}.plan-wrong-type`, 'GIF를 고르면 패널 안에 안내, 서버에 보내지 않음', page, async () => {
    const before = await server();
    await page.setFiles('#plan-file', [files.wrong]);
    await expectState(page, '형식 안내', planSnapshot, { notice: '원본 도면을 올리지 못했어요 PNG, JPG, WebP 그림만 올릴 수 있어요.', empty: '원본 도면이 아직 없어요' });
    if ((await server()).revision !== before.revision) throw new Error('잘못된 그림을 서버에 보냈어요.');
  });

  await t.step(`${name}.plan-then-save`, '도면을 바꾼 뒤에도 저장은 충돌 없이 됨, 입력한 회차도 저장', page, async () => {
    const kept = await fieldValue(page, '#event-session');
    if (kept !== typed) throw new Error(`적용 회차가 "${kept}"예요 (기대 "${typed}").`);
    await page.click('[data-map-view="seats"]', { what: '좌석' });
    await page.click('#space-form button[type="submit"]', { what: '저장 버튼' });
    await expectState(page, '저장 끝', operatorSnapshot, { ...saved, toast: '공간 정보를 저장했어요.', mapView: 'seats' });
    if ((await server()).sessionLabel !== typed) throw new Error('입력한 회차가 저장되지 않았어요.');
  });
}

async function errorChecks(t) {
  const page = await t.newPage();
  await page.setViewport(1280, 720);
  const stoppedPanel = { panel: '지금은 시야를 볼 수 없어요', actions: has('retry'), score: isNull };

  await t.step('errors.no-slug', '주소에 게시 ID가 없을 때', page, async () => {
    await page.goto(`${t.base}/viewer.html`);
    await expectState(page, '주소 안내', widgetSnapshot, { ...stoppedPanel, panelText: '공연 측에서 받은 시야 안내 주소로 열어 주세요.' });
  });

  await t.step('errors.unknown-slug', '없는 게시 ID일 때', page, async () => {
    const slug = '00000000-0000-4000-8000-000000000000';
    page.allowRequest(new RegExp(`/api/v1/publications/${slug}$`), 404);
    await page.goto(`${t.base}/viewer.html?publication=${slug}`);
    await expectState(page, '멈춤 안내', widgetSnapshot, { ...stoppedPanel, panelText: /^공연 측에서 시야 안내를 잠시 멈췄어요\./ });
  });

  await t.step('errors.stopped', '게시를 멈춘 공연일 때', page, async () => {
    const { event, slug } = await livePublication(t.api);
    await t.api(`/events/${event.id}/unpublish`, { method: 'POST', body: { expectedRevision: event.revision } });
    const { status } = await t.api(`/publications/${slug}`, { allow: [410] });
    if (status !== 410) throw new Error(`게시 중지 뒤 공개 API가 ${status}를 돌려줬어요 (기대 410).`);
    page.allowRequest(new RegExp(`/api/v1/publications/${slug}$`), 410);
    await page.goto(`${t.base}/viewer.html?publication=${slug}`);
    await expectState(page, '멈춤 안내', widgetSnapshot, { ...stoppedPanel, panelText: /^공연 측에서 시야 안내를 잠시 멈췄어요\./ });
  });
}

const RUNNERS = {
  widget: widgetChecks, 'no-webgl': noWebglChecks, phone: phoneChecks, embed: embedChecks, errors: errorChecks,
  'operator-1280': t => operatorChecks(t, 1280, 720), 'operator-1440': t => operatorChecks(t, 1440, 900),
};

// ---- runner -------------------------------------------------------------------------
function staleBuildNote() {
  const built = statSync(path.join(ROOT, 'dist/server/api.mjs')).mtimeMs;
  const sources = ['src', 'server'].flatMap(dir => readdirSync(path.join(ROOT, dir)).map(file => path.join(ROOT, dir, file)));
  sources.push(...['operator.html', 'viewer.html', 'integration.html', 'public/sightcheck-embed.js'].map(file => path.join(ROOT, file)));
  const newer = sources.filter(file => { try { return statSync(file).mtimeMs > built; } catch { return false; } });
  return newer.length ? `참고: 빌드 뒤에 바뀐 파일이 있어요 (${newer.map(f => path.relative(ROOT, f)).slice(0, 3).join(', ')}${newer.length > 3 ? ' 등' : ''}). 바뀐 코드를 점검하려면 npm run build를 먼저 실행하세요.` : '';
}

async function main() {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 22 || typeof WebSocket !== 'function') throw new SetupError(`Node 22 이상이 필요해요 (지금 ${process.version}). 내장 WebSocket으로 브라우저를 다뤄요.`);
  const options = parseArgs(process.argv.slice(2));
  for (const file of ['dist/operator.html', 'dist/viewer.html', 'dist/integration.html', 'dist/server/api.mjs', 'dist/server/demo.mjs']) {
    if (!existsSync(path.join(ROOT, file))) throw new SetupError(`빌드 결과(${file})가 없어요. 먼저 npm run build를 실행하세요.`);
  }
  let executable;
  try { executable = findBrowser(); } catch (error) { throw error instanceof BrowserNotFoundError ? new SetupError(error.message, EXIT.noBrowser) : error; }

  resources.tempDir = await mkdtemp(path.join(os.tmpdir(), 'sightcheck-ui-'));
  const dataDir = path.join(resources.tempDir, 'data');
  await mkdir(dataDir);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = childEnv(dataDir, port);
  console.log('시야체크 UI 점검');
  console.log(`  브라우저: ${executable}`);
  console.log(`  서버: ${base} · 임시 데이터: ${dataDir}`);
  const note = staleBuildNote();
  if (note) console.log(`  ${note}`);
  await runNode('dist/server/demo.mjs', env);
  await startServer(env, base);
  const host = await startHostPage();
  const api = apiClient(base);
  // Guard: the server must be reading the fresh demo store, not real data.
  const { projects } = await api('/projects');
  if (projects.length !== 1 || projects[0].name !== DEMO_PROJECT) throw new SetupError(`서버가 임시 데모 데이터가 아닌 자료를 읽고 있어요: ${projects.map(p => p.name).join(', ')}`);
  if (options.shots) await mkdir(options.shots, { recursive: true });

  let mainBrowser = null, shotNumber = 0;
  const counts = { PASS: 0, FAIL: 0, SKIP: 0 };
  const report = (status, name, title, details = [], seconds) => {
    counts[status]++;
    console.log(`${status}  ${name.padEnd(28)} ${title}${seconds === undefined ? '' : `  (${seconds.toFixed(1)}s)`}`);
    for (const line of details) console.log(`        - ${String(line).replace(/\n/g, '\n          ')}`);
  };
  const launch = async (extraArgs = []) => {
    const profile = path.join(resources.tempDir, `chrome-profile-${resources.profiles.length + 1}`);
    resources.profiles.push(profile);
    const browser = await launchBrowser(executable, { profileDir: profile, headed: options.headed, extraArgs });
    resources.browsers.push(browser);
    return browser;
  };

  for (const group of options.groups) {
    if (interrupted) break;
    const title = GROUPS.find(([name]) => name === group)[1];
    console.log(`\n[${group}] ${title}`);
    const pages = [];
    let groupFailed = false;
    const t = {
      base, api, launch, host,
      async newPage(browser) {
        mainBrowser ??= await launch();
        const page = await (browser || mainBrowser).newPage({ origin: base });
        pages.push(page);
        return page;
      },
      async step(name, stepTitle, page, run) {
        if (interrupted) return;
        if (groupFailed) { report('SKIP', name, stepTitle, ['앞 단계가 실패해서 건너뜀']); return; }
        page.takeProblems();
        const start = Date.now();
        let outcome, error;
        try { outcome = await run(); } catch (caught) { error = caught; }
        if (interrupted) return;
        // Late console errors and requests still belong to this step.
        await sleep(300);
        const collected = pages.map(p => p.takeProblems());
        const problems = collected.flatMap(c => c.problems), notes = collected.flatMap(c => c.notes);
        if (options.shots && !outcome?.skip) {
          // Move the pointer off the page so hover tooltips stay out of the picture.
          await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 }).catch(() => {});
          await page.screenshot(path.join(options.shots, `${String(++shotNumber).padStart(2, '0')}-${name}.png`)).catch(() => {});
        }
        const seconds = (Date.now() - start) / 1000;
        if (error || problems.length) {
          groupFailed = true;
          report('FAIL', name, stepTitle, [...(error ? [error.message] : []), ...problems.map(p => `브라우저: ${p}`), ...notes], seconds);
        } else if (outcome?.skip) report('SKIP', name, stepTitle, [outcome.skip, ...notes]);
        else report('PASS', name, stepTitle, notes, seconds);
      },
    };
    try { await RUNNERS[group](t); }
    catch (error) { if (!interrupted) report('FAIL', `${group}.setup`, '점검 준비', [error.message]); }
    finally { for (const page of pages) await page.close(); }
  }

  console.log(`\n결과: 통과 ${counts.PASS} · 실패 ${counts.FAIL} · 건너뜀 ${counts.SKIP}`);
  return counts.FAIL ? EXIT.failed : 0;
}

const keepTemp = process.argv.includes('--keep');
const onSignal = () => {
  if (interrupted) return;
  interrupted = true;
  console.log('\n중단했어요. 브라우저와 서버를 닫고 임시 폴더를 지우는 중…');
  cleanup(keepTemp).finally(() => process.exit(EXIT.interrupted));
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, onSignal);

let code;
try { code = await main(); }
catch (error) {
  if (!interrupted) console.error(`\n점검을 시작하지 못했어요: ${error.message}`);
  code = error instanceof SetupError ? error.code : EXIT.setup;
}
if (!interrupted) {
  await cleanup(keepTemp);
  // Let stdout drain before exiting; force the exit only if a handle lingers.
  process.exitCode = code;
  setTimeout(() => process.exit(code), 3000).unref();
}
