// SPDX-License-Identifier: GPL-3.0-or-later
// run-e2e-ai.js - end-to-end test of the built-in AI upscaler in a headless
// Chrome/Edge (no window, no focus change), opened from file:// like a player
// does it: no --allow-file-access-from-files, the page's own CSP, no network.
//
//   built-in model: speed test 256 -> 1024 px, refused model files (garbage,
//   PyTorch file, unsupported operation), own 2x model added, single texture
//   upscale with preview -> 2x/4x slots marked AI, "AI upscale many" with the
//   category settings (HUD crisp, ground wrapped, rest AI), build -> green
//   pack with kind "ai", GameBanana dialog preset "AI used: yes".
//
// usage: node tests/e2e/run-e2e-ai.js <out-folder>
//   AI_BACKEND=cpu      run the models on the processor (no WebGPU)
//   CHROME=<path>       browser, STUDIO_PAGE=<start.html> another copy (release zip)
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { writeSyntheticDumps, fakeHash } = require('../synthetic.js');
const P = require('../../js/core/sbpack.js');
const W = require('../onnx-writer.js');
const { BOMBS, RUN_BOMBS } = require('../onnx-bombs.js');

const OUT = path.resolve(process.argv[2] || '');
if (!process.argv[2]) { console.error('usage: node tests/e2e/run-e2e-ai.js <out-folder>'); process.exit(2); }
const PAGE = 'file:///' + path.resolve(process.env.STUDIO_PAGE || path.join(__dirname, '../../start.html')).replace(/\\/g, '/');
const BACKEND = process.env.AI_BACKEND === 'cpu' ? 'cpu' : 'auto';

function findBrowser() {
  if (process.env.CHROME) return process.env.CHROME;
  const pf = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const rel = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe'];
  for (const p of pf) for (const r of rel) { const f = path.join(p, r); if (fs.existsSync(f)) return f; }
  throw new Error('no Chrome/Edge found, set CHROME');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }).on('error', reject);
});
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); this.handlers = []; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new CDP(ws);
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && c.wait.has(m.id)) { const w = c.wait.get(m.id); c.wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
      else if (m.method) for (const h of c.handlers) h(m);
    };
    return c;
  }
  send(method, params) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params: params || {} })); return new Promise((res, rej) => this.wait.set(id, { res, rej })); }
  on(fn) { this.handlers.push(fn); }
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const dumps = path.join(OUT, 'dumps');
  await writeSyntheticDumps(dumps);
  // model files: one good own model, three that must be refused
  const files = path.join(OUT, 'models');
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, 'tiny-2x.onnx'), W.tinyUpscaler({ factor: 2, half: true }));
  fs.writeFileSync(path.join(files, 'garbage.onnx'), Buffer.from(Array.from({ length: 4096 }, (v, i) => (i * 131 + 7) & 255)));
  fs.writeFileSync(path.join(files, 'pytorch.onnx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200)]));
  fs.writeFileSync(path.join(files, 'constants-bomb.onnx'), BOMBS.where());
  fs.writeFileSync(path.join(files, 'superlinear.onnx'), RUN_BOMBS.superlinear());
  fs.writeFileSync(path.join(files, 'zero-late.onnx'), RUN_BOMBS.zeroLate());
  fs.writeFileSync(path.join(files, 'late-grow.onnx'), RUN_BOMBS.lateGrow());
  fs.writeFileSync(path.join(files, 'transformer.onnx'), W.model({
    nodes: [{ op: 'MatMul', inputs: ['input', 'm'], outputs: ['output'] }],
    inits: [{ name: 'm', dims: [4, 4], data: new Array(16).fill(0.1) }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 4] }], outputs: [{ name: 'output', dims: [1, 3, 'h', 4] }],
  }));
  const dl = path.join(OUT, 'downloads');
  fs.mkdirSync(dl);
  const prof = path.join(OUT, 'profile');
  const browser = findBrowser();
  const proc = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + prof, '--no-first-run',
    '--no-default-browser-check', '--mute-audio', '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const summary = { browser: path.basename(browser), backendWanted: BACKEND, page: PAGE, steps: [], errors: [], timings: {} };
  // local server for the network probe: every request it gets is a leak
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.method + ' ' + req.url); res.end('x'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const probeUrl = 'http://127.0.0.1:' + server.address().port;
  let probing = false;
  const blockedMsg = /Content Security Policy|Refused to|net::ERR|importScripts|WebSocket|EventSource|Failed to fetch|NetworkError/i;
  const noteError = (msg) => { if (!(probing && blockedMsg.test(msg))) summary.errors.push(msg); };
  const step = (s, ok, extra) => { summary.steps.push(Object.assign({ step: s, ok }, extra || {})); console.log((ok ? 'PASS ' : 'FAIL ') + s + (extra ? ' ' + JSON.stringify(extra) : '')); };
  let cdp;
  try {
    let port = 0;
    for (let i = 0; i < 100 && !port; i++) {
      await sleep(100);
      try { port = Number(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch (e) { /* not yet */ }
    }
    if (!port) throw new Error('browser did not start');
    const list = await getJson('http://127.0.0.1:' + port + '/json/list');
    cdp = await CDP.connect(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    cdp.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') noteError('exception: ' + (m.params.exceptionDetails.exception || {}).description + ' ' + (m.params.exceptionDetails.text || ''));
      if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) noteError('console: ' + m.params.args.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') noteError('log: ' + m.params.entry.text);
      if (m.method === 'Page.javascriptDialogOpening') cdp.send('Page.handleJavaScriptDialog', { accept: true });
    });
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('DOM.enable');
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: PAGE });
    const ev = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception || {}).description);
      return r.result.value;
    };
    const until = async (expr, what, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 15000)) { if (await ev(expr)) return; await sleep(150); }
      throw new Error('timeout: ' + what);
    };
    const setFiles = async (sel, list2) => {
      const doc = await cdp.send('DOM.getDocument', { depth: 1 });
      const n = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
      await cdp.send('DOM.setFileInputFiles', { nodeId: n.nodeId, files: list2 });
    };
    const shot = async (name) => { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64')); };
    const toast = () => ev('document.getElementById("toast").textContent');
    const waitDownload = async (re) => {
      for (let i = 0; i < 300; i++) {
        const f = fs.readdirSync(dl).find((x) => re.test(x) && !x.endsWith('.crdownload'));
        if (f) { await sleep(200); return path.join(dl, f); }
        await sleep(100);
      }
      throw new Error('no download ' + re);
    };
    await until('!!(window.SBTS && SBTS.app && SBTS.upUi)', 'app start');
    if (BACKEND === 'cpu') await ev('SBTS.store.Prefs.set("ai.backend", "cpu")');
    const gpu = await ev('!!navigator.gpu');
    step('page loads from file:// with the upscaler', true, { webgpu: gpu, backend: BACKEND });

    // ---- network probe: the upscale worker (its real source) and the page try every way out
    probing = true;
    const probe = await ev('(async () => {' +
      'const url = ' + JSON.stringify(probeUrl) + ';' +
      'const code = SBTS.upRun.workerSource() + "\\n(async () => { const r = {}; const url = " + JSON.stringify(url) + ";' +
      'try { await fetch(url + \'/fetch\'); r.fetch = \'open\'; } catch (e) { r.fetch = \'blocked\'; }' +
      'try { const x = new XMLHttpRequest(); x.open(\'GET\', url + \'/xhr\', false); x.send(); r.xhr = \'open\'; } catch (e) { r.xhr = \'blocked\'; }' +
      'try { importScripts(url + \'/import.js\'); r.importScripts = \'open\'; } catch (e) { r.importScripts = \'blocked\'; }' +
      'r.websocket = await new Promise((res) => { try { const w = new WebSocket(url.replace(\'http\', \'ws\') + \'/ws\'); w.onopen = () => res(\'open\'); w.onerror = () => res(\'blocked\'); setTimeout(() => res(\'blocked\'), 3000); } catch (e) { res(\'blocked\'); } });' +
      'r.eventsource = await new Promise((res) => { try { const s = new EventSource(url + \'/es\'); s.onopen = () => res(\'open\'); s.onerror = () => { s.close(); res(\'blocked\'); }; setTimeout(() => res(\'blocked\'), 3000); } catch (e) { res(\'blocked\'); } });' +
      'try { new Function(\'return 1\')(); r.eval = \'open\'; } catch (e) { r.eval = \'blocked\'; }' +
      'self.postMessage({ probe: r }); })();";' +
      'const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));' +
      'const inWorker = await new Promise((res) => { w.onmessage = (ev) => { if (ev.data && ev.data.probe) res(ev.data.probe); }; w.onerror = (ev) => { ev.preventDefault(); res({ error: ev.message }); }; setTimeout(() => res({ error: "timeout" }), 15000); });' +
      'w.terminate();' +
      'let page = "blocked"; try { await fetch(url + "/page"); page = "open"; } catch (e) { /* blocked */ }' +
      'return JSON.stringify({ worker: inWorker, page });' +
    '})()').then(JSON.parse);
    await sleep(500);
    probing = false;
    const ways = ['fetch', 'xhr', 'importScripts', 'websocket', 'eventsource', 'eval'];
    step('no network: fetch, XHR, importScripts, WebSocket, EventSource and eval blocked in the upscale worker and on the page, server got 0 requests',
      ways.every((k) => probe.worker[k] === 'blocked') && probe.page === 'blocked' && hits.length === 0, { probe, hits });

    // ---- models: built-in model, speed test
    await ev('document.getElementById("btnModels").click()');
    await until('document.getElementById("modelsDlg").open && document.querySelectorAll("#mdList .mdrow").length === 1', 'models dialog');
    await ev('document.querySelector("#mdList .mdrow button").click()');
    await until('!!document.querySelector("#mdList .mdtest").dataset.ms || /failed/.test(document.querySelector("#mdList .mdtest").textContent)', 'speed test', 600000);
    const speed = await ev('JSON.stringify({ ms: Number(document.querySelector("#mdList .mdtest").dataset.ms), backend: document.querySelector("#mdList .mdtest").dataset.backend, text: document.querySelector("#mdList .mdtest").textContent })').then(JSON.parse);
    summary.timings.speed256to1024 = speed;
    step('built-in model: 256 × 256 -> 1024 × 1024', speed.ms > 0 && (BACKEND === 'cpu' ? speed.backend === 'cpu' : true), speed);
    await shot('shot_models.png');

    // ---- refused model files
    const refuse = async (file, re, label) => {
      await ev('document.getElementById("toast").textContent = ""');
      await setFiles('#mdInput', [path.join(files, file)]);
      await until('/cannot be used|PyTorch|not an .onnx/.test(document.getElementById("toast").textContent)', 'refuse ' + file, 30000);
      const t = await toast();
      step('refused: ' + label, re.test(t), { toast: t });
    };
    await refuse('garbage.onnx', /cannot be used: not an ONNX model/, 'random bytes named .onnx');
    await refuse('pytorch.onnx', /PyTorch file/, 'PyTorch (.pth zip) renamed to .onnx');
    await refuse('transformer.onnx', /MatMul/, 'model with unsupported operations (MatMul)');
    await refuse('superlinear.onnx', /grows with the image size/, 'small model whose values grow faster than the image (H^6)');
    await refuse('zero-late.onnx', /too large/, 'small model that loops over a size of 0 at real tile sizes');
    // a small file that asks for gigabytes of constants: refused fast, the page stays responsive
    const tb = Date.now();
    await ev('document.getElementById("toast").textContent = ""');
    await setFiles('#mdInput', [path.join(files, 'constants-bomb.onnx')]);
    let maxGap = 0, last = Date.now();
    while (Date.now() - tb < 30000) {
      const t = await ev('document.getElementById("toast").textContent');
      const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now;
      if (/cannot be used/.test(t)) break;
      await sleep(50);
    }
    const bombToast = await toast();
    step('refused: small model with huge constants, fast and the page stays responsive', /cannot be used: .*too large|too much from its constants/.test(bombToast) && Date.now() - tb < 10000 && maxGap < 1000,
      { toast: bombToast, ms: Date.now() - tb, maxPageGapMs: maxGap });
    const stillOne = await ev('document.querySelectorAll("#mdList .mdrow").length');
    step('refused files are not stored', stillOne === 1, { models: stillOne });

    // ---- own model (2x) added
    await setFiles('#mdInput', [path.join(files, 'tiny-2x.onnx')]);
    await until('document.getElementById("modelAddDlg").open', 'add dialog', 30000);
    const addInfo = await ev('document.getElementById("maInfo").textContent');
    await ev('(() => { const n = document.getElementById("maName"); n.value = "Tiny test 2x"; document.getElementById("maLicense").value = "GPL-3.0-or-later"; document.getElementById("maSave").click(); })()');
    await until('document.querySelectorAll("#mdList .mdrow").length === 2', 'model list 2');
    const listText = await ev('document.getElementById("mdList").textContent');
    step('own .onnx model added (2×, size, SHA-256 listed)', /· 2× ·/.test(addInfo) && /Tiny test 2x/.test(listText) && /SHA-256 [0-9a-f]{16}/.test(listText), { info: addInfo });
    await ev('document.getElementById("mdClose").click()');

    // ---- open the synthetic dump
    await setFiles('#dirInput', [path.join(dumps, 'dump')]);
    await until('document.getElementById("gameDlg").open', 'game question');
    await ev('document.getElementById("gSb").click()');
    await until('document.querySelectorAll("#grid .card").length > 0', 'grid');
    const H = (label) => fakeHash('sb:' + label);
    const vmeta = (h, s) => ev('JSON.stringify(SBTS.app.state.vmeta["sb:' + h + ':' + s + '"] || null)').then(JSON.parse);

    // ---- one texture: AI upscale with preview, into 2x and 4x
    const hA = H('cockpit-panel-a');
    await ev('document.querySelector(\'#grid .card[data-hash="' + hA + '"]\').click()');
    await until('document.getElementById("detail").open && document.getElementById("dHash").textContent === "' + hA + '"', 'detail');
    await ev('document.getElementById("dAi").click()');
    await until('document.getElementById("aiDlg").open && document.getElementById("aModel").options.length === 2', 'ai dialog');
    await ev('(() => { const m = document.getElementById("aModel"); m.value = "bundled:realesr-general-x4v3"; document.getElementById("aSlot").value = "both"; document.getElementById("aRun").click(); })()');
    const t1 = Date.now();
    await until('!document.getElementById("aApply").disabled', 'single result', 600000);
    summary.timings.single64 = { ms: Date.now() - t1, caption: await ev('document.getElementById("aPrevCap").textContent') };
    await sleep(300);
    await shot('shot_ai_single.png');
    await ev('document.getElementById("aApply").click()');
    await until('!!SBTS.app.state.vmeta["sb:' + hA + ':x2"] && !!SBTS.app.state.vmeta["sb:' + hA + ':x4"] && !document.getElementById("aiDlg").open', 'apply');
    const a4 = await vmeta(hA, 'x4'), a2 = await vmeta(hA, 'x2');
    const warn4 = await ev('document.querySelector(\'.panel[data-slot="x4"] .pwarn\').textContent');
    step('single texture: AI result into 2× and 4×, marked AI', a4.w === 256 && a2.w === 128 && a4.ai && a2.ai && a4.kind === 'ai' && /^AI: Real-ESRGAN/.test(a4.source) && /AI made/.test(warn4),
      { x4: a4, x2: { w: a2.w, ai: a2.ai }, caption: summary.timings.single64.caption });
    await ev('document.getElementById("dClose").click()');

    // ---- many textures with category settings
    await ev('document.getElementById("btnBulkAi").click()');
    await until('document.getElementById("aiManyDlg").open && document.querySelectorAll("#mPresets select").length > 5', 'many dialog');
    const pre = await ev('JSON.stringify({ hud: document.querySelector(\'#mPresets [data-cat="font_hud"]\').value, ground: document.querySelector(\'#mPresets [data-cat="ground"]\').value, groundWrap: document.querySelector(\'#mPresets [data-wrap="ground"]\').checked, cockpit: document.querySelector(\'#mPresets [data-cat="cockpit"]\').value })').then(JSON.parse);
    const msum = await ev('document.getElementById("mSummary").textContent');
    step('many: default settings (HUD crisp, ground AI + wrap, rest AI)', pre.hud === 'crisp' && pre.ground === 'ai' && pre.groundWrap && pre.cockpit === 'ai', Object.assign(pre, { summary: msum }));
    await ev('(() => { document.getElementById("mModel").value = "bundled:realesr-general-x4v3"; document.getElementById("mGo").click(); })()');
    const t2 = Date.now();
    await until('document.getElementById("aiManyDlg").open && !document.getElementById("mResult").hidden', 'many result', 1200000);
    summary.timings.many = { ms: Date.now() - t2 };
    const rep = await ev('JSON.stringify(SBTS.app.lastAiReport)').then(JSON.parse);
    const mHud = await vmeta(H('hud-font'), 'x4'), mGround = await vmeta(H('ground-tile'), 'x4'), mMenu = await vmeta(H('menu-frame'), 'x2'), mKeep = await vmeta(hA, 'x4');
    const resText = await ev('document.getElementById("mResult").textContent');
    await shot('shot_ai_many.png');
    step('many: HUD crisp (not AI), ground + menu AI, existing images kept, report',
      mHud && !mHud.ai && mHud.source === 'scaled: crisp' && mGround && mGround.ai && mGround.w === 128 && mMenu && mMenu.ai && mKeep.ai && rep.kept === 1 && !rep.failed.length && /images made/.test(resText),
      { report: rep, hud: mHud && mHud.source, ground: mGround && mGround.source });
    await ev('document.getElementById("mClose").click()');
    await sleep(300);
    const badges = await ev('document.querySelectorAll("#grid .card .badge.ai").length');
    await shot('shot_ai_grid.png');
    step('grid: textures with AI images carry an AI badge', badges === 5, { badges });

    // ---- reload: AI marks of "Upscale many" are stored (kind "ai", AI used)
    const storedBefore = await ev('JSON.stringify(SBTS.store.Prefs.get("vmeta", {})["sb:' + H('ground-tile') + ':x4"] || null)').then(JSON.parse);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await until('!!(window.SBTS && SBTS.app && SBTS.upUi)', 'app start after reload');
    await setFiles('#dirInput', [path.join(dumps, 'dump')]);
    await until('document.getElementById("gameDlg").open || document.querySelectorAll("#grid .card").length > 0', 'game question after reload');
    if (await ev('document.getElementById("gameDlg").open')) await ev('document.getElementById("gSb").click()');
    await until('document.querySelectorAll("#grid .card").length > 0', 'grid after reload');
    await sleep(500);
    const rGround = await vmeta(H('ground-tile'), 'x4'), rMenu = await vmeta(H('menu-frame'), 'x2');
    const rBadges = await ev('document.querySelectorAll("#grid .card .badge.ai").length');
    step('reload: AI marks from "Upscale many" are kept (kind "ai", AI badge)', !!(storedBefore && storedBefore.ai && rGround && rGround.ai && rGround.kind === 'ai' && rMenu && rMenu.ai && rBadges === 5),
      { storedBefore: storedBefore && { ai: storedBefore.ai, kind: storedBefore.kind }, ground: rGround && { ai: rGround.ai, kind: rGround.kind }, badges: rBadges });

    // ---- build: all textures with images -> green, kind "ai"
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog');
    await ev('(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); e.dispatchEvent(new Event("change")); };' +
      'set("bName", "AI Test"); set("bAuthor", "Tester"); set("bVersion", "1.0.0"); set("bDesc", "Synthetic test patterns."); set("bScope", "all"); })()');
    await ev('document.getElementById("bGo").click()');
    await until('!document.getElementById("bResult").hidden', 'build result', 120000);
    const pack = await waitDownload(/^tester\.ai-test-1\.0\.0\.sbpack$/);
    const verdict = await ev('document.querySelector("#bResult .verdict").textContent');
    const val = await P.validatePack(new Blob([fs.readFileSync(pack)]), { game: 'sb' });
    const kinds = {};
    for (const e of val.entries) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
    const hudKind = (val.entries.find((e) => e.hash === H('hud-font')) || {}).kind;
    step('pack green, AI textures as kind "ai", HUD (crisp) as "mixed"', verdict === 'GREEN' && val.verdict === 'green' && kinds.ai >= 4 && hudKind === 'mixed', { kinds, verdict });

    // ---- GameBanana: "AI used" preset to yes
    await ev('document.getElementById("bShare").click()');
    await until('document.getElementById("shareDlg").open', 'share dialog');
    const aiYes = await ev('document.getElementById("sAiYes").checked');
    step('GameBanana dialog: "AI used: yes" preset for a pack with AI textures', aiYes === true);
    await ev('document.getElementById("sClose").click()');

    // ---- cancel: a run on many textures stops at once (on the processor, so it runs long enough)
    await ev('SBTS.store.Prefs.set("ai.backend", "cpu"); SBTS.upUi.closeRunner()');
    await ev('document.getElementById("btnBulkAi").click()');
    await until('document.getElementById("aiManyDlg").open', 'many dialog 2');
    await ev('(() => { document.getElementById("mOverwrite").checked = true; document.getElementById("mOverwrite").dispatchEvent(new Event("change")); document.getElementById("mGo").click(); })()');
    await until('!document.getElementById("busyCancel").hidden && /^Upscaling/.test(document.getElementById("busyText").textContent)', 'busy', 60000);
    await sleep(1000);
    const tc = Date.now();
    await ev('document.getElementById("busyCancel").click()');
    await until('document.getElementById("busy").hidden && document.getElementById("aiManyDlg").open', 'cancelled', 20000);
    const cres = await ev('document.getElementById("mResult").textContent');
    step('many: Cancel stops the run (workers ended)', /cancelled/.test(cres) && Date.now() - tc < 10000, { ms: Date.now() - tc, result: cres });
    await ev('document.getElementById("mClose").click()');
    await ev('SBTS.store.Prefs.set("ai.backend", "' + BACKEND + '")');

    // ---- a model that only grows at real tile sizes: the check accepts it, the
    // first tile is refused before anything is allocated, the model is marked
    await ev('document.getElementById("btnModels").click()');
    await until('document.getElementById("modelsDlg").open', 'models dialog 3');
    const rows0 = await ev('document.querySelectorAll("#mdList .mdrow").length');
    await setFiles('#mdInput', [path.join(files, 'late-grow.onnx')]);
    await until('document.getElementById("modelAddDlg").open', 'add dialog late', 30000);
    await ev('(() => { document.getElementById("maName").value = "Late grow"; document.getElementById("maSave").click(); })()');
    await until('document.querySelectorAll("#mdList .mdrow").length === ' + (rows0 + 1), 'model list late');
    const tl = Date.now();
    await ev('Array.from(document.querySelectorAll("#mdList .mdrow")).find((r) => /Late grow/.test(r.textContent)).querySelector("button").click()');
    await until('/Refused: /.test(document.getElementById("mdList").textContent)', 'late refused', 60000);
    const lateRow = await ev('Array.from(document.querySelectorAll("#mdList .mdrow")).find((r) => /Late grow/.test(r.textContent)).textContent');
    const lateStored = await ev('SBTS.upStore.list().then((l) => JSON.stringify(l.filter((m) => /Late grow/.test(m.name)).map((m) => m.refused || "")))').then(JSON.parse);
    const lateAgain = await ev('SBTS.upUi.getRunner(' + "SBTS.store.Prefs.get('ai.model')" + ').then(() => "ran", (e) => e.message)');
    step('run-time check: a model that grows only at real tile sizes is refused at its first tile, marked in the list and not run again',
      /MB for a \d+ × \d+ tile/.test(lateRow) && lateStored.length === 1 && /MB for a/.test(lateStored[0]) && /refused this model earlier/.test(lateAgain) && Date.now() - tl < 30000,
      { ms: Date.now() - tl, row: lateRow.slice(0, 300), stored: lateStored, again: lateAgain });
    // ---- "Close" ends a running speed test (its workers stop)
    await ev('SBTS.store.Prefs.set("ai.backend", "cpu"); SBTS.upUi.closeRunner()');
    await ev('Array.from(document.querySelectorAll("#mdList .mdrow")).find((r) => /Comes with the studio/.test(r.textContent)).querySelector("button").click()');
    await until('/tile \\d+/.test(Array.from(document.querySelectorAll("#mdList .mdrow")).find((r) => /Comes with the studio/.test(r.textContent)).querySelector(".mdtest").textContent)', 'speed test running', 120000);
    const tq = Date.now();
    await ev('document.getElementById("mdClose").click()');
    await until('/failed: .*cancel/i.test(Array.from(document.querySelectorAll("#mdList .mdrow")).find((r) => /Comes with the studio/.test(r.textContent)).querySelector(".mdtest").textContent)', 'speed test ended', 15000);
    step('models: "Close" ends a running speed test', Date.now() - tq < 15000, { ms: Date.now() - tq });
    await ev('SBTS.store.Prefs.set("ai.backend", "' + BACKEND + '")');

    // ---- guide dialog with links that open outside
    await ev('document.getElementById("btnModelGuide").click()');
    await until('document.getElementById("modelGuideDlg").open', 'guide');
    const links = await ev('Array.from(document.querySelectorAll("#modelGuideDlg a")).map((a) => a.target + " " + a.href).join(" | ")');
    step('model guide: links open in the normal browser', /_blank https:\/\/openmodeldb\.info/.test(links) && /_blank https:\/\/github\.com\/xinntao\/Real-ESRGAN\/releases/.test(links), { links });
    await shot('shot_guide.png');
    await ev('document.getElementById("lgClose").click()');
  } catch (e) {
    let ctx = null;
    try { const r = await cdp.send('Runtime.evaluate', { expression: 'JSON.stringify({toast: document.getElementById("toast").textContent, busy: document.getElementById("busyText").textContent})', returnByValue: true }); ctx = r.result.value; } catch (e2) { /* page gone */ }
    step('run', false, { error: String(e && e.stack || e), page: ctx });
  } finally {
    try { if (cdp) await cdp.send('Browser.close'); } catch (e) { /* closing */ }
    await sleep(500);
    try { process.kill(proc.pid); } catch (e) { /* already gone */ }
    server.close();
    step('no page errors', summary.errors.length === 0, { errors: summary.errors });
    fs.writeFileSync(path.join(OUT, 'e2e-ai-summary.json'), JSON.stringify(summary, null, 2));
    const failed = summary.steps.filter((s) => !s.ok).length;
    console.log(failed ? failed + ' step(s) failed' : 'all steps passed');
    process.exitCode = failed ? 1 : 0;
  }
}
main();
