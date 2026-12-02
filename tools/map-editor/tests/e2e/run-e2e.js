// SPDX-License-Identifier: GPL-3.0-or-later
// run-e2e.js - end-to-end test of the Map Editor in a headless Chrome/Edge (no
// window, no focus change), driven through the DevTools protocol on the
// loopback interface: self-made game image -> pick map -> drag and turn bases
// in the top view and in the 3D view -> start points, sides, strength,
// container homes, time limit -> save -> read back with the format core.
//
// usage: node tests/e2e/run-e2e.js <out-folder> [image]
//   CHROME=<path to chrome.exe or msedge.exe> to pick the browser.
//   EDITOR_PAGE=<path to start.html> to test another copy (release download).
//   [image]: open this image instead of the self-made one and only take
//   pictures (your own copy, pictures stay in <out-folder>).
// Writes screenshots, the saved variant and a summary JSON into <out-folder>.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const SG = require('../synthetic-game.js');
const MV = require('../../js/core/mapvar.js');

const OUT = path.resolve(process.argv[2] || '');
if (!process.argv[2]) { console.error('usage: node tests/e2e/run-e2e.js <out-folder> [image]'); process.exit(2); }
const OWN_IMAGE = process.argv[3] ? path.resolve(process.argv[3]) : null;
const PAGE = 'file:///' + path.resolve(process.env.EDITOR_PAGE || path.join(__dirname, '../../start.html')).replace(/\\/g, '/');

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
  send(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((res, rej) => this.wait.set(id, { res, rej }));
  }
  on(fn) { this.handlers.push(fn); }
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const img = OWN_IMAGE || path.join(OUT, 'synthetic.iso');
  if (!OWN_IMAGE) {
    fs.writeFileSync(img, SG.syntheticGame().image);
    fs.writeFileSync(path.join(OUT, 'other-release.iso'), SG.syntheticGame({ badCall: true }).image);
    fs.writeFileSync(path.join(OUT, 'broken.sbmv.json'), '{"format":"steelbound-map-variant","format_version":1,"game":"loc","map":0,"name":"x","license":"CC0-1.0","units":[]}');
  }
  const dl = path.join(OUT, 'downloads');
  fs.mkdirSync(dl);
  const prof = path.join(OUT, 'profile');
  const browser = findBrowser();
  const proc = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + prof, '--no-first-run',
    '--no-default-browser-check', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--window-size=1600,1000', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  const summary = { browser: path.basename(browser), pid: proc.pid, steps: [], errors: [] };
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
    const pg = list.find((t) => t.type === 'page');
    cdp = await CDP.connect(pg.webSocketDebuggerUrl);
    cdp.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') summary.errors.push('exception: ' + (m.params.exceptionDetails.exception || {}).description);
      if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) summary.errors.push('console: ' + m.params.args.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') summary.errors.push('log: ' + m.params.entry.text);
      if (m.method === 'Page.javascriptDialogOpening') cdp.send('Page.handleJavaScriptDialog', { accept: true });
    });
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('DOM.enable');
    // downloads: each file under its id, events tell the suggested name (several downloads in a row)
    const downloads = [];
    cdp.on((m) => {
      if (m.method === 'Browser.downloadWillBegin') downloads.push({ guid: m.params.guid, name: m.params.suggestedFilename, done: false });
      if (m.method === 'Browser.downloadProgress' && m.params.state === 'completed') { const d = downloads.find((x) => x.guid === m.params.guid); if (d) d.done = true; }
    });
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dl, eventsEnabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: PAGE });
    const ev = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception || {}).description);
      return r.result.value;
    };
    const until = async (expr, what, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 15000)) { if (await ev(expr)) return; await sleep(100); }
      throw new Error('timeout: ' + what);
    };
    const setFiles = async (sel, files) => {
      const doc = await cdp.send('DOM.getDocument', { depth: 1 });
      const n = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
      await cdp.send('DOM.setFileInputFiles', { nodeId: n.nodeId, files });
    };
    const shot = async (name) => {
      await sleep(400);
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
    };
    let taken = 0;
    const waitDownload = async (re) => {
      for (let i = 0; i < 300; i++) {
        const d = downloads[taken];
        if (d && d.done) {
          taken++;
          if (!re.test(d.name)) throw new Error('unexpected download ' + d.name);
          const f = path.join(dl, String(taken).padStart(2, '0') + '-' + d.name);
          fs.renameSync(path.join(dl, d.guid), f);
          return f;
        }
        await sleep(100);
      }
      throw new Error('no download ' + re);
    };
    // mouse on a canvas: page coordinates from a canvas-relative point
    const canvasAt = async (id, p) => ev('(() => { const r = document.getElementById("' + id + '").getBoundingClientRect(); return { x: r.left + ' + p.x + ', y: r.top + ' + p.y + ' }; })()');
    const mouse = (type, p, button) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: button || 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const dragOn = async (id, from, to) => {
      const a = await canvasAt(id, from), b = await canvasAt(id, to);
      await mouse('mouseMoved', a, 'none');
      await mouse('mousePressed', a);
      for (let k = 1; k <= 6; k++) { await mouse('mouseMoved', { x: a.x + (b.x - a.x) * k / 6, y: a.y + (b.y - a.y) * k / 6 }); await sleep(30); }
      await mouse('mouseReleased', b);
      await sleep(150);
    };
    const key = async (k) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, text: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) });
      await sleep(100);
    };
    const variant = () => ev('JSON.stringify(SBME.app.state.variant)').then(JSON.parse);
    const setValue = (id, v, evt) => ev('(() => { const e = document.getElementById("' + id + '"); e.value = ' + JSON.stringify(v) + '; e.dispatchEvent(new Event("' + (evt || 'change') + '", { bubbles: true })); })()');
    const check = (id) => ev('(() => { const e = document.getElementById("' + id + '"); e.checked = true; e.dispatchEvent(new Event("change", { bubbles: true })); })()');

    // background of the top view: mode button + opacity slider
    const bgPick = (mode, alpha) => ev('(() => { document.querySelector(\'#bgSeg button[data-bg="' + mode + '"]\').click(); const a = document.getElementById("bgAlpha"); a.value = "' + alpha + '"; a.dispatchEvent(new Event("input", { bubbles: true })); })()');

    await until('!!(window.SBME && SBME.app)', 'app start');
    const three = await ev('JSON.stringify({ rev: THREE.REVISION, gl: SBME.app.v3.ok })').then(JSON.parse);
    step('page loads (file://, CSP, no network), three.js as classic script, WebGL', three.rev === '186' && three.gl, three);
    await shot('shot_start.png');

    if (OWN_IMAGE) {
      // pictures with your own copy only (no edits are checked)
      await setFiles('#imgInput', [img]);
      await until('!document.getElementById("mapPick").hidden', 'map list', 60000);
      for (const m of (process.env.MAPS || '7,10').split(',').map(Number)) {
        await ev('SBME.app.selectMap(' + m + ', false)');
        await sleep(800);
        await shot('own_map' + String(m).padStart(2, '0') + '_split.png');
        for (const [bg, a] of [['map', 100], ['relief', 100]]) {
          await bgPick(bg, a);
          await shot('own_map' + String(m).padStart(2, '0') + '_' + bg + '.png');
        }
        await bgPick('both', 70);
        await ev('SBME.app.setView("3d")');
        await shot('own_map' + String(m).padStart(2, '0') + '_3d.png');
        await ev('(() => { SBME.app.state.sel = { kind: "base", id: SBME.app.state.md.bases[0].baseId }; SBME.app.update(); document.getElementById("btnEye").click(); })()');
        await shot('own_map' + String(m).padStart(2, '0') + '_eye.png');
        await ev('document.getElementById("btnOrbit").click(); SBME.app.setView("split")');
      }
      step('own copy: maps opened and pictured', true);
      if (process.env.EDIT_MAP) {
        // one real edit with your own copy: drag the first base, turn it, 5 min time limit, save
        await ev('SBME.app.selectMap(' + Number(process.env.EDIT_MAP) + ', false)');
        await sleep(500);
        const id = await ev('SBME.app.state.md.bases[0].baseId');
        await ev('document.querySelector(\'#baseList li[data-id="' + id + '"]\').click()');
        await sleep(300);
        const p = await ev('JSON.stringify(SBME.app.v2.screenOf("base", ' + id + '))').then(JSON.parse);
        await dragOn('view2d', p, { x: p.x + 40, y: p.y - 25 });
        await key('e'); await key('e');
        await check('fTimeOn');
        await setValue('fTime', '5');
        await setValue('fName', 'Own copy test', 'input');
        await setValue('fAuthor', 'tester', 'input');
        await ev('document.getElementById("btnSave").click()');
        const f = await waitDownload(/\.sbmv\.json$/);
        const r = MV.check(new Uint8Array(fs.readFileSync(f)));
        fs.copyFileSync(f, path.join(OUT, 'own_variant.sbmv.json'));
        await shot('own_edit.png');
        step('own copy: edited and saved a variant', r.ok && r.variant.bases.length === 1 && r.variant.time_limit_s === 300, { hash64: r.hash64, base: r.ok && r.variant.bases[0] });
      }
      return;
    }

    // ---- refused: other release, broken variant
    await setFiles('#imgInput', [path.join(OUT, 'other-release.iso')]);
    await until('!document.getElementById("toast").hidden', 'refusal toast');
    const refusal = await ev('document.getElementById("toast").textContent');
    step('other release of the game is refused with a clear message', /not supported/.test(refusal), { toast: refusal });

    // ---- open the self-made image
    await setFiles('#imgInput', [img]);
    await until('!document.getElementById("mapPick").hidden && !!SBME.app.state.md', 'map list');
    const opened = await ev('JSON.stringify({ map: SBME.app.state.map, bases: document.querySelectorAll("#baseList li").length, opts: document.getElementById("mapSel").options.length, label: document.getElementById("mapSel").selectedOptions[0].textContent, ground: !!SBME.app.state.md.ground })').then(JSON.parse);
    step('game image opened: map list, first map with bases, ground data', opened.map === 0 && opened.bases === 3 && opened.opts === 27 && opened.ground, opened);
    await shot('shot_split.png');

    // ---- map image as background of the top view (self-made image: four coloured quarters)
    // colour of the top view at a world point (metres), after the next frame
    const pixelAt = async (xm, zm) => {
      await sleep(250);
      return ev('(() => { const v = SBME.app.v2; const d = v.ctx.getImageData(Math.round(v.sx(' + xm * 100 + ')), Math.round(v.sy(' + zm * 100 + ')), 1, 1).data; return [d[0], d[1], d[2]]; })()');
    };
    const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) <= 6);
    const quarters = async () => ({ sw: await pixelAt(1500, 1500), se: await pixelAt(12500, 1500), nw: await pixelAt(1500, 12500), ne: await pixelAt(12500, 12500) });
    const quartersOk = (q) => near(q.sw, SG.QUARTER_RGB[0]) && near(q.se, SG.QUARTER_RGB[1]) && near(q.nw, SG.QUARTER_RGB[2]) && near(q.ne, SG.QUARTER_RGB[3]);
    const bgDefault = await ev('JSON.stringify({ shown: SBME.app.v2.shownBackground(), active: document.querySelector("#bgSeg button.active").dataset.bg, ground: !document.getElementById("mapGroundF").hidden })').then(JSON.parse);
    step('map image read from the game image, top view shows map image + relief by default', bgDefault.shown === 'both' && bgDefault.active === 'both' && bgDefault.ground, bgDefault);
    await bgPick('map', 100);
    const q0m = await quarters();
    step('map image placed exactly: north up, east right (each quarter in its colour)', quartersOk(q0m), q0m);
    await shot('shot_bg_map.png');
    await bgPick('relief', 100);
    const q0r = await quarters();
    step('Relief: no map image colours', !near(q0r.ne, SG.QUARTER_RGB[3]) && !near(q0r.sw, SG.QUARTER_RGB[0]) && await ev('document.getElementById("bgAlpha").disabled'), q0r);
    await bgPick('both', 50);
    const q0b = await quarters();
    step('Both at 50 %: map image mixed over the relief', !near(q0b.ne, SG.QUARTER_RGB[3]) && q0b.ne[0] > q0r.ne[0] + 30 && q0b.se[2] > q0r.se[2] + 30, { both: q0b.ne, relief: q0r.ne });
    await shot('shot_bg_both.png');
    const tex0 = await ev('JSON.stringify({ map: !!SBME.app.v3.groundMesh.material.map, w: SBME.app.v3.groundMesh.material.map && SBME.app.v3.groundMesh.material.map.image.width })').then(JSON.parse);
    await ev('(() => { const c = document.getElementById("mapGround"); c.checked = false; c.dispatchEvent(new Event("change", { bubbles: true })); })()');
    const tex0off = await ev('!!SBME.app.v3.groundMesh.material.map');
    await ev('(() => { const c = document.getElementById("mapGround"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); })()');
    step('3D: map image on the ground, can be switched off', tex0.map && tex0.w === 280 && !tex0off && await ev('!!SBME.app.v3.groundMesh.material.map'), { on: tex0, off: tex0off });
    await shot('shot_3d_mapground.png');
    // map 1: other spelling, 24 bit, top row first, no ground -> same placement on the flat plane
    await ev('SBME.app.selectMap(1, false)');
    await bgPick('map', 100);
    const q1 = await quarters();
    step('map image in another spelling / bit depth / row order: same placement, also without ground', quartersOk(q1) && await ev('!!SBME.app.v3.groundMesh.material.map && !SBME.app.v3.grid.visible'), q1);
    // map 2: no map image -> relief only, choices off
    await ev('SBME.app.selectMap(2, false)');
    const nob = await ev('JSON.stringify({ shown: SBME.app.v2.shownBackground(), mapBtn: document.querySelector(\'#bgSeg button[data-bg="map"]\').disabled, active: document.querySelector("#bgSeg button.active").dataset.bg, ground: document.getElementById("mapGroundF").hidden, mat: !!SBME.app.v3.groundMesh.material.map })').then(JSON.parse);
    step('no readable map image: back to the relief, map choices off', nob.shown === 'relief' && nob.mapBtn && nob.active === 'relief' && nob.ground && !nob.mat, nob);
    await ev('SBME.app.selectMap(0, false)');
    await bgPick('both', 70);
    await until('SBME.app.state.map === 0 && SBME.app.v2.shownBackground() === "both"', 'back on map 0');

    // ---- top view: drag base 1, turn with E
    const p1 = await ev('JSON.stringify(SBME.app.v2.screenOf("base", 1))').then(JSON.parse);
    await dragOn('view2d', p1, { x: p1.x + 120, y: p1.y + 40 });
    let v = await variant();
    const e1 = v.bases.find((b) => b.id === 1);
    step('top view: drag a base moves it (selection + position change)', !!e1 && (e1.set & MV.SET.POS) && e1.x_cm > 700000 && e1.z_cm < 900000, { entry: e1 });
    await key('e');
    v = await variant();
    const e1b = v.bases.find((b) => b.id === 1);
    step('top view: E turns the selected base by 15 degrees', e1b && (e1b.set & MV.SET.YAW) && e1b.yaw_cdeg === 19500, { yaw: e1b && e1b.yaw_cdeg });
    const moved = await ev('SBME.app.v2.d.parts.filter((p) => p.moved).length');
    step('buildings of the base follow it', moved === 5, { moved });

    // ---- 3D view: pick base 0 and drag it; both views agree
    const q0 = await ev('JSON.stringify(SBME.app.v3.screenOf("base", 0))').then(JSON.parse);
    await dragOn('view3d', q0, { x: q0.x + 60, y: q0.y - 30 });
    v = await variant();
    const e0 = v.bases.find((b) => b.id === 0);
    const sync = await ev('JSON.stringify({ sel: SBME.app.state.sel, v2: SBME.app.v2.sel, v3: SBME.app.v3.sel, a: SBME.app.v2.d.bases.find((b) => b.id === 0), b: SBME.app.v3.d.bases.find((b) => b.id === 0) })').then(JSON.parse);
    step('3D view: pick and drag a base; selection and position same in both views',
      !!e0 && (e0.set & MV.SET.POS) && sync.sel.id === 0 && sync.v2.id === 0 && sync.v3.id === 0 && sync.a.x === sync.b.x && sync.a.z === sync.b.z && sync.a.x === e0.x_cm,
      { entry: e0, sel: sync.sel });
    await shot('shot_3d_drag.png');

    // ---- properties: side, strength, heading field
    await ev('document.querySelector(\'#baseList li[data-id="1"]\').click()');
    await setValue('pSide', '2');
    await setValue('pStr', '999');
    await setValue('pYaw', '200');
    v = await variant();
    const e1c = v.bases.find((b) => b.id === 1);
    step('side, strength and heading from the panel', e1c.side === 2 && e1c.strength === 999 && e1c.yaw_cdeg === 20000 && (e1c.set & (MV.SET.SIDE | MV.SET.STRENGTH)) === (MV.SET.SIDE | MV.SET.STRENGTH), { entry: e1c });
    const colour = await ev('document.querySelector(\'#baseList li[data-id="1"] .dot\').style.background');
    step('neutral side shown in the list', /185, 185, 160/.test(colour), { colour });

    // ---- Battle Royal start point: from the list, X field, height from ground
    await ev('document.querySelector(\'#startList li[data-id="3"]\').click()');
    await setValue('pX', '6000');
    v = await variant();
    const s3 = v.starts.find((s) => s.id === 3);
    step('start point: picked from the list (switches to Battle Royal), moved, height follows the ground', !!s3 && s3.x_cm === 600000 && (s3.set & MV.SET.Y) && await ev('SBME.app.state.mode') === 1, { entry: s3 });
    await shot('shot_br.png');

    // ---- container homes, time limit, modes
    await check('fCtcOn');
    await setValue('fCtc0', '2');
    await setValue('fCtc1', '0');
    await check('fTimeOn');
    await setValue('fTime', '10');
    await ev('(() => { const c = document.querySelector(\'#fModes input[value="2"]\'); c.checked = false; c.dispatchEvent(new Event("change")); })()');
    await setValue('modeSel', '2');
    v = await variant();
    step('container homes, time limit, modes', JSON.stringify(v.ctc_home) === '[2,0]' && v.time_limit_s === 600 && v.modes === 5, { ctc: v.ctc_home, time: v.time_limit_s, modes: v.modes });
    await shot('shot_ctc.png');

    // ---- save needs name + license; cleaned on save
    const before = await ev('document.getElementById("btnSave").disabled');
    await setValue('fName', 'Synthetic E2E layout', 'input');
    await setValue('fAuthor', 'tester someone@example.com', 'input');
    await setValue('fDesc', 'Made in the end-to-end test.\nOnly self-made data.', 'input');
    const after = await ev('document.getElementById("btnSave").disabled');
    await ev('document.getElementById("btnSave").click()');
    const f1 = await waitDownload(/\.sbmv\.json$/);
    const r1 = MV.check(new Uint8Array(fs.readFileSync(f1)));
    const shown = await ev('document.getElementById("check").textContent');
    step('save: needs name and license, file is valid, cleaned, checksum shown', before && !after && r1.ok && r1.variant.author === 'tester' && shown.includes(r1.hash64) && r1.variant.variant_version === 1,
      { file: path.basename(f1), hash64: r1.hash64, author: r1.variant.author, error: r1.error });
    fs.copyFileSync(f1, path.join(OUT, 'example.sbmv.json'));
    await shot('shot_saved.png');

    // ---- open again, save without change keeps the version, a change counts up
    await ev('document.getElementById("btnNew").click()');
    const cleared = await ev('SBME.app.state.variant.bases.length');
    await setFiles('#varInput', [f1]);
    await until('SBME.app.state.fromFile', 'variant opened');
    const re = await variant();
    await ev('document.getElementById("btnSave").click()');
    const f2 = await waitDownload(/\.sbmv\.json$/);
    const r2 = MV.check(new Uint8Array(fs.readFileSync(f2)));
    await ev('document.querySelector(\'#baseList li[data-id="2"]\').click()');
    await key('q');
    await ev('document.getElementById("btnSave").click()');
    const f3 = await waitDownload(/\.sbmv\.json$/);
    const r3 = MV.check(new Uint8Array(fs.readFileSync(f3)));
    step('open a variant: same content; save unchanged keeps version 1, a change makes version 2',
      cleared === 0 && re.bases.length === 2 && r2.ok && r2.hash64 === r1.hash64 && r3.ok && r3.variant.variant_version === 2 && r3.variant.bases.length === 3,
      { versions: [r1.variant.variant_version, r2.ok && r2.variant.variant_version, r3.ok && r3.variant.variant_version] });

    // ---- refused variant file
    await setFiles('#varInput', [path.join(OUT, 'broken.sbmv.json')]);
    await until('/reserved/.test(document.getElementById("toast").textContent)', 'refusal of a broken variant');
    step('a variant with a reserved key is refused (same rule as the game)', true);

    // ---- eye height, map without ground
    await ev('document.querySelector(\'#baseList li[data-id="1"]\').click()');
    await ev('document.getElementById("btnEye").click()');
    await sleep(300);
    const eye = await ev('JSON.stringify({ eye: !!SBME.app.v3.eye, y: SBME.app.v3.cam.position.y, ground: SBME.app.v3.groundY(SBME.app.v3.eye.x * 100, -SBME.app.v3.eye.z * 100) })').then(JSON.parse);
    step('VT eye height: camera 9 m above the ground', eye.eye && Math.abs(eye.y - eye.ground - 9) < 0.01, eye);
    await shot('shot_eye.png');
    await ev('document.getElementById("btnOrbit").click()');
    await ev('SBME.app.selectMap(1, false)');
    await sleep(500);
    const flat = await ev('JSON.stringify({ map: SBME.app.state.map, ground: !!SBME.app.state.md.ground, bases: SBME.app.v3.d.bases.length, newVariant: SBME.app.state.variant.map })').then(JSON.parse);
    step('map without ground data: flat plane with grid, new variant for that map', flat.map === 1 && !flat.ground && flat.bases === 2 && flat.newVariant === 1, flat);
    await shot('shot_flat.png');
  } catch (e) {
    step('run', false, { error: e.message });
  } finally {
    if (summary.errors.length) step('no script errors in the page', false, { errors: summary.errors.slice(0, 5) });
    else step('no script errors in the page', true);
    try { if (cdp) await cdp.send('Browser.close'); } catch (e) { /* closing */ }
    await sleep(500);
    try { process.kill(proc.pid); } catch (e) { /* already closed */ }
    const failed = summary.steps.filter((s) => !s.ok).length;
    summary.result = failed ? 'FAIL' : 'PASS';
    fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
    console.log((failed ? 'E2E FAIL: ' + failed + ' step(s)' : 'E2E PASS: ' + summary.steps.length + ' steps') + ' -> ' + path.join(OUT, 'summary.json'));
    process.exitCode = failed ? 1 : 0;
  }
}

main();
