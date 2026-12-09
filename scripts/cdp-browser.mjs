// Small Chrome DevTools Protocol client for scripts/ui-check.mjs. Only Node
// built-ins: the global WebSocket (Node 22+) and child_process.
import { spawn, execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export class BrowserNotFoundError extends Error {}

const isFile = file => { try { return statSync(file).isFile(); } catch { return false; } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Newest Playwright Chromium first (it is what the earlier manual checks used).
function playwrightChromes(env) {
  const roots = [];
  if (env.LOCALAPPDATA) roots.push([path.join(env.LOCALAPPDATA, 'ms-playwright'), ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']]);
  if (process.platform === 'linux') roots.push([path.join(os.homedir(), '.cache/ms-playwright'), ['chrome-linux64/chrome', 'chrome-linux/chrome']]);
  const found = [];
  for (const [root, relatives] of roots) {
    let names = [];
    try { names = readdirSync(root); } catch { continue; }
    for (const name of names) {
      const match = /^chromium-(\d+)$/.exec(name);
      if (match) for (const relative of relatives) found.push({ build: Number(match[1]), file: path.join(root, name, relative) });
    }
  }
  return found.sort((a, b) => b.build - a.build).map(item => item.file);
}

function installedBrowsers(env) {
  if (process.platform === 'win32') {
    const bases = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    const relatives = ['Google/Chrome/Application/chrome.exe', 'Chromium/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
    return relatives.flatMap(relative => bases.map(base => path.join(base, relative)));
  }
  if (process.platform === 'darwin') {
    const apps = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Chromium.app/Contents/MacOS/Chromium', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
    return apps.flatMap(app => ['/Applications', path.join(os.homedir(), 'Applications')].map(dir => path.join(dir, app)));
  }
  const names = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge-stable', 'microsoft-edge'];
  const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  return names.flatMap(name => [...dirs, '/usr/bin', '/snap/bin'].map(dir => path.join(dir, name)));
}

// SIGHTCHECK_CHROME, then Playwright's Chromium, then installed Chrome/Edge.
export function findBrowser(env = process.env) {
  if (env.SIGHTCHECK_CHROME) {
    if (isFile(env.SIGHTCHECK_CHROME)) return env.SIGHTCHECK_CHROME;
    throw new BrowserNotFoundError(`SIGHTCHECK_CHROME에 적은 파일이 없어요: ${env.SIGHTCHECK_CHROME}`);
  }
  const file = [...playwrightChromes(env), ...installedBrowsers(env)].find(isFile);
  if (file) return file;
  throw new BrowserNotFoundError('Chrome·Chromium·Edge를 찾지 못했어요. 브라우저를 설치하거나, 실행 파일 경로를 SIGHTCHECK_CHROME 환경 변수에 적어 주세요.');
}

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  if (process.platform === 'win32') return new Promise(resolve => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
  child.kill('SIGKILL');
  return Promise.resolve();
}

export async function launchBrowser(executable, { profileDir, headed = false, extraArgs = [], timeout = 30000 }) {
  const args = [
    ...(headed ? [] : ['--headless=new']),
    '--remote-debugging-port=0', `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-default-apps',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--mute-audio',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    // Software WebGL so the 3D views render without a GPU.
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--force-device-scale-factor=1', '--window-size=1440,900',
    ...extraArgs, 'about:blank',
  ];
  const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let log = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`브라우저가 ${timeout / 1000}초 안에 시작되지 않았어요.\n${log.slice(-800)}`)), timeout);
    child.once('error', error => { clearTimeout(timer); reject(new Error(`브라우저를 실행하지 못했어요: ${error.message}`)); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`브라우저가 바로 종료됐어요 (코드 ${code}).\n${log.slice(-800)}`)); });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      log = (log + chunk).slice(-20000);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(log);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  }).catch(async error => { await killTree(child); throw error; });
  const browser = new Browser(child, exited);
  await browser.connect(url).catch(async error => { await killTree(child); throw error; });
  return browser;
}

export class Browser {
  constructor(child, exited) { this.child = child; this.exited = exited; this.pending = new Map(); this.sessions = new Map(); this.nextId = 0; }
  async connect(url) {
    this.ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('브라우저 디버깅 연결에 실패했어요.')), { once: true });
    });
    this.ws.addEventListener('message', event => this.receive(JSON.parse(event.data)));
    this.ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('브라우저 연결이 끊겼어요.'));
      this.pending.clear();
    });
  }
  receive(message) {
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
      else waiter.resolve(message.result);
    } else if (message.sessionId) this.sessions.get(message.sessionId)?.handle(message.method, message.params);
  }
  send(method, params = {}, sessionId) {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('브라우저 연결이 끊겼어요.'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  async newPage({ origin }) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, targetId, sessionId, origin);
    this.sessions.set(sessionId, page);
    await page.init();
    return page;
  }
  // A cross-origin iframe runs in its own target; this attaches to the first
  // one not attached yet whose URL contains `urlPart`, so a check can read the
  // page inside it. The returned Page must not be closed: the frame belongs
  // to its parent.
  async frame(urlPart, { timeout = 15000 } = {}) {
    const attached = new Set([...this.sessions.values()].map(page => page.targetId));
    for (const start = Date.now(); ;) {
      const { targetInfos } = await this.send('Target.getTargets');
      const info = targetInfos.find(t => t.type === 'iframe' && t.url.includes(urlPart) && !attached.has(t.targetId));
      if (info) {
        const { sessionId } = await this.send('Target.attachToTarget', { targetId: info.targetId, flatten: true });
        const page = new Page(this, info.targetId, sessionId, new URL(info.url).origin);
        this.sessions.set(sessionId, page);
        await Promise.all(['Runtime.enable', 'Log.enable'].map(method => page.send(method)));
        return page;
      }
      if (Date.now() - start > timeout) throw new Error(`${urlPart}을(를) 연 다른 출처 iframe이 없어요.`);
      await sleep(100);
    }
  }
  // Asks Chrome to quit, then kills the whole process tree if it lingers.
  async close() {
    const done = this.child.exitCode !== null || this.child.signalCode !== null;
    if (!done) {
      await Promise.race([this.send('Browser.close').catch(() => {}), sleep(3000)]);
      await Promise.race([this.exited, sleep(5000)]);
      await killTree(this.child);
      await Promise.race([this.exited, sleep(5000)]);
    }
    try { this.ws?.close(); } catch {}
  }
}

// A tab. Collects console errors, uncaught exceptions and failed requests so a
// check step can fail on them; `allow*` marks the ones a step expects.
export class Page {
  constructor(browser, targetId, sessionId, origin) {
    Object.assign(this, { browser, targetId, sessionId, origin });
    this.problems = []; this.notes = []; this.urls = new Map(); this.listeners = new Set();
    this.allowedRequests = []; this.allowedConsole = [];
  }
  send(method, params) { return this.browser.send(method, params, this.sessionId); }
  async init() {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable'].map(method => this.send(method)));
  }
  handle(method, params) {
    for (const listener of this.listeners) listener(method, params);
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails;
      this.console(`잡히지 않은 예외: ${details.exception?.description || details.text}`);
    } else if (method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(params.type)) {
      this.console(`console.${params.type}: ${params.args.map(arg => arg.value ?? arg.description ?? arg.unserializableValue ?? '').join(' ')}`);
    } else if (method === 'Log.entryAdded' && params.entry.level === 'error' && params.entry.source !== 'network') {
      // Network errors are reported once, from the Network events below.
      this.console(`브라우저 로그(${params.entry.source}): ${params.entry.text}${params.entry.url ? ` · ${params.entry.url}` : ''}`);
    } else if (method === 'Network.requestWillBeSent') {
      this.urls.set(params.requestId, params.request.url);
    } else if (method === 'Network.responseReceived' && params.response.status >= 400) {
      this.request(params.response.url, params.response.status, `HTTP ${params.response.status}`);
    } else if (method === 'Network.loadingFailed' && !params.canceled) {
      this.request(this.urls.get(params.requestId) || '(주소 모름)', 0, params.blockedReason || params.errorText);
    } else if (method === 'Page.javascriptDialogOpening') {
      if (params.type !== 'beforeunload') this.problems.push(`예상하지 못한 ${params.type} 창: ${params.message}`);
      this.send('Page.handleJavaScriptDialog', { accept: params.type === 'beforeunload' }).catch(() => {});
    }
  }
  console(text) {
    if (this.allowedConsole.some(pattern => pattern.test(text))) return;
    this.problems.push(text.slice(0, 400));
  }
  request(url, status, reason) {
    if (this.allowedRequests.some(rule => rule.url.test(url) && (rule.status === undefined || rule.status === status))) return;
    let sameOrigin = false;
    try { sameOrigin = new URL(url).origin === this.origin; } catch {}
    // Outside requests (web fonts) depend on the network, not on the app.
    // A missing icon counts too: every page names /favicon.svg.
    if (sameOrigin) this.problems.push(`요청 실패 (${reason}): ${url}`);
    else this.notes.push(`외부 요청 실패 (${reason}): ${url}`);
  }
  allowRequest(url, status) { this.allowedRequests.push({ url, status }); }
  allowConsole(pattern) { this.allowedConsole.push(pattern); }
  // Returns and clears what was collected since the last call.
  takeProblems() {
    const result = { problems: [...new Set(this.problems)], notes: [...new Set(this.notes)] };
    this.problems = []; this.notes = []; this.allowedRequests = []; this.allowedConsole = [];
    return result;
  }
  waitEvent(name, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.listeners.delete(listener); reject(new Error(`${name} 이벤트를 ${timeout / 1000}초 동안 기다렸어요.`)); }, timeout);
      const listener = (method, params) => { if (method === name) { clearTimeout(timer); this.listeners.delete(listener); resolve(params); } };
      this.listeners.add(listener);
    });
  }
  async goto(url) {
    const loaded = this.waitEvent('Page.loadEventFired');
    const result = await this.send('Page.navigate', { url });
    if (result.errorText) { loaded.catch(() => {}); throw new Error(`${url} 열기 실패: ${result.errorText}`); }
    await loaded;
  }
  // `scale` is the device pixel ratio; `mobile` applies the page's viewport
  // meta tag as a phone does; `touch` makes the page see a touch screen
  // (pointer: coarse, hover: none) and accept touch input.
  async setViewport(width, height, { scale = 1, mobile = false, touch = false } = {}) {
    this.mobile = mobile;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: touch, ...(touch ? { maxTouchPoints: 5 } : {}) });
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(`페이지 스크립트 오류: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
    return result.result.value;
  }
  // Runs a self-contained function inside the page with JSON arguments.
  call(fn, ...args) { return this.eval(`(${fn})(...${JSON.stringify(args)})`); }
  // Polls `fn` until it returns true or an object. A returned string is the
  // reason it is not ready yet and ends up in the timeout message.
  async waitFor(what, fn, args = [], { timeout = 15000 } = {}) {
    const start = Date.now();
    let last = '';
    for (;;) {
      let value;
      try { value = await this.call(fn, ...args); } catch (error) { value = error.message; }
      if (value === true || (value && typeof value === 'object')) return value;
      if (typeof value === 'string') last = value;
      if (Date.now() - start > timeout) throw new Error(`${what}${last ? ` (마지막 상태: ${last})` : ''}`);
      await sleep(100);
    }
  }
  // Clicks like a user: waits until the element is visible, enabled and not
  // covered, then sends real mouse events to its centre. `frame` is the
  // selector of a same-origin iframe that holds the element.
  async click(selector, { frame = null, what = selector, timeout } = {}) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    const point = await this.target(selector, { frame, what, timeout });
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
  }
  // Taps like a finger (needs setViewport(..., { touch: true })).
  async tap(selector, options = {}) {
    const point = await this.target(selector, options);
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  // Drags one finger from `from` to `to` (page coordinates) in `steps` moves.
  async touchDrag(from, to, steps = 10) {
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let i = 1; i <= steps; i++) {
      await this.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }] });
      await sleep(16);
    }
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  // The page-coordinate centre of an element a user could press now.
  target(selector, { frame = null, what = selector, timeout } = {}) {
    return this.waitFor(`누를 수 있는 ${what}이(가) 나와야 해요`, (selector, frame) => {
      const host = frame ? document.querySelector(frame) : null;
      if (frame && !host?.contentDocument) return `${frame} 없음`;
      const doc = host ? host.contentDocument : document;
      const el = doc.querySelector(selector);
      if (!el) return `${selector} 없음`;
      if (el.disabled) return `${selector} 비활성`;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) return `${selector} 크기 0`;
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const hit = doc.elementFromPoint(x, y);
      if (!hit || !el.contains(hit)) return `${selector} 위를 ${hit ? hit.tagName.toLowerCase() + (hit.className ? '.' + String(hit.className).split(' ').join('.') : '') : '빈 곳'}이 가림`;
      const offset = host ? host.getBoundingClientRect() : { left: 0, top: 0 };
      return { x: offset.left + x, y: offset.top + y };
    }, [selector, frame], { timeout });
  }
  // Replaces an input's text the way typing does (fires input events).
  async fill(selector, text) {
    await this.click(selector);
    await this.call(selector => { const el = document.querySelector(selector); el.focus(); el.select?.(); }, selector);
    await this.send('Input.insertText', { text });
  }
  // Puts files (absolute paths) on a file input, as choosing them in the file
  // dialog does; the page gets its input and change events.
  async setFiles(selector, files) {
    const { result } = await this.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
    if (!result.objectId) throw new Error(`파일 입력 ${selector}이(가) 없어요.`);
    await this.send('DOM.setFileInputFiles', { files, objectId: result.objectId });
  }
  // Presses a key on the focused element (e.g. Tab, Escape, Enter, ' ').
  // Enter and Space carry text, as a real keyboard's do: buttons act on it.
  // Headless Chrome sends key events only to the tab in front, so this page comes first.
  async press(key, { code, keyCode, shift = false } = {}) {
    await this.send('Page.bringToFront');
    const codes = { Tab: 9, Escape: 27, Enter: 13, ' ': 32 };
    const text = { Enter: '\r', ' ': ' ' }[key];
    const base = { key, code: code ?? (key === ' ' ? 'Space' : key), windowsVirtualKeyCode: keyCode ?? codes[key] ?? 0, modifiers: shift ? 8 : 0 };
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text, unmodifiedText: text } : {}), ...base });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  // A phone page (setViewport mobile) is captured whole, not just the screen.
  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', ...(this.mobile ? { captureBeyondViewport: true } : {}) });
    await writeFile(file, Buffer.from(data, 'base64'));
  }
  async close() {
    this.browser.sessions.delete(this.sessionId);
    await this.browser.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
}
