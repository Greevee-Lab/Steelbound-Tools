// SPDX-License-Identifier: GPL-3.0-or-later
// run-e2e.js - end-to-end test of the Map Editor in a headless Chrome/Edge (no
// window, no focus change), driven through the DevTools protocol on the
// loopback interface: self-made game image -> pick map -> drag and turn bases
// in the top view and in the 3D view -> start points, sides, strength,
// container homes, time limit -> single buildings -> real sizes, other objects
// and the overlap hint -> save -> read back with the format core.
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
      // real sizes up close: around the first base of the first map, top view and 3D
      {
        const m = Number((process.env.MAPS || '7,10').split(',')[0]);
        await ev('SBME.app.selectMap(' + m + ', false)');
        await sleep(800);
        const rs = await ev('(() => { const d = SBME.app.v2.d, near = (b) => d.parts.filter((p) => (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 9e8).length, b = d.bases.reduce((a, x) => (near(x) > near(a) ? x : a)); SBME.app.state.sel = { kind: "base", id: b.id }; SBME.app.update(); const ps = d.parts.filter((p) => (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 9e8), cx = ps.length ? ps.reduce((s, p) => s + p.x, 0) / ps.length : b.x, cz = ps.length ? ps.reduce((s, p) => s + p.z, 0) / ps.length : b.z; SBME.app.v2.scale = 1.6; SBME.app.v2.focus(cx, cz); SBME.app.v3.focus(cx, cz); SBME.app.v3.orbit.dist = 260; SBME.app.v3.render(); return JSON.stringify({ real: d.realSizes, exact: d.parts.filter((p) => p.exact).length, parts: d.parts.length, others: d.others.length, exactOthers: d.others.filter((o) => o.exact).length, fromModel: d.parts.concat(d.others).filter((o) => o.sizeFrom === "model").length }); })()').then(JSON.parse);
        await sleep(800);
        await shot('own_sizes_split.png');
        step('own copy: real sizes from the collision shapes and models (' + rs.exact + ' of ' + rs.parts + ' buildings, ' + rs.exactOthers + ' of ' + rs.others + ' other objects, ' + rs.fromModel + ' of them from models)', rs.real && rs.exact > 0, rs);
      }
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
        // and one single building near that base: zoom in, drag it, turn it
        const bi = await ev('(() => { const d = SBME.app.v2.d, b = d.bases.find((x) => x.id === ' + id + '); let best = null, bd = Infinity; for (const p of d.parts) { const q = (p.x - b.x) ** 2 + (p.z - b.z) ** 2; if (q > 9000000 && q < bd) { bd = q; best = p; } } if (!best) return -1; SBME.app.v2.scale = 1.2; SBME.app.v2.focus(best.x, best.z); return best.index; })()');
        if (bi >= 0) {
          await sleep(300);
          const pp = await ev('JSON.stringify(SBME.app.v2.screenOf("building", ' + bi + '))').then(JSON.parse);
          await dragOn('view2d', pp, { x: pp.x + 50, y: pp.y - 30 });
          await key('e');
          await shot('own_building.png');
        }
        await check('fTimeOn');
        await setValue('fTime', '5');
        await setValue('fName', 'Own copy test', 'input');
        await setValue('fAuthor', 'tester', 'input');
        await ev('document.getElementById("btnSave").click()');
        const f = await waitDownload(/\.sbmv\.json$/);
        const r = MV.check(new Uint8Array(fs.readFileSync(f)));
        fs.copyFileSync(f, path.join(OUT, 'own_variant.sbmv.json'));
        await shot('own_edit.png');
        step('own copy: edited and saved a variant', r.ok && r.variant.bases.length === 1 && r.variant.time_limit_s === 300 &&
          (bi < 0 || (r.variant.buildings.length === 1 && r.variant.buildings[0].index === bi && r.variant.format_version === 2)),
        { hash64: r.hash64, base: r.ok && r.variant.bases[0], building: r.ok && r.variant.buildings[0] });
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

    // ---- single buildings (format version 2): pick, drag, turn, base carries the others, 3D, reset, save, open again
    const clickOn = async (id, p) => { const a = await canvasAt(id, p); await mouse('mouseMoved', a, 'none'); await mouse('mousePressed', a); await mouse('mouseReleased', a); await sleep(150); };
    const part = (idx) => ev('JSON.stringify(SBME.app.v2.d.parts.find((p) => p.index === ' + idx + '))').then(JSON.parse);
    await ev('document.getElementById("btnNew").click()');
    await setValue('modeSel', '0');
    const md0 = await ev('JSON.stringify({ base: SBME.app.state.md.bases.find((b) => b.baseId === 0), p12: SBME.app.state.md.parts.find((p) => p.index === 12) })').then(JSON.parse);
    await ev('(() => { const v = SBME.app.v2; v.scale = 1.2; v.focus(' + md0.base.x + ', ' + md0.base.z + '); })()');
    await sleep(200);
    const pb = await ev('JSON.stringify(SBME.app.v2.screenOf("building", 12))').then(JSON.parse);
    await clickOn('view2d', pb);
    const picked = await ev('JSON.stringify({ sel: SBME.app.state.sel, title: document.getElementById("selTitle").textContent, revert: document.getElementById("pRevert").textContent, side: document.getElementById("pSideF").hidden })').then(JSON.parse);
    step('top view zoomed in: a click picks a single building, panel shows "Building #12 (942)" with Reset',
      picked.sel && picked.sel.kind === 'building' && picked.sel.id === 12 && picked.title === 'Building #12 (942)' && picked.revert === 'Reset' && picked.side, picked);
    await dragOn('view2d', pb, { x: pb.x + 60, y: pb.y - 40 });
    v = await variant();
    const g12 = v.buildings.find((e) => e.index === 12);
    const others = await ev('SBME.app.v2.d.parts.filter((p) => p.moved).length');
    step('drag a building: only this building moves (own entry, format version 2), its base stays',
      !!g12 && g12.type === 942 && g12.set === MV.SET.POS && Math.abs(g12.x_cm - (md0.p12.x + 5000)) <= 300 && Math.abs(g12.z_cm - (md0.p12.z + 3333)) <= 300 &&
      v.format_version === 2 && v.bases.length === 0 && others === 1, { entry: g12, version: v.format_version, moved: others });
    await key('e');
    v = await variant();
    const g12b = v.buildings.find((e) => e.index === 12);
    step('E turns the selected building by 15 degrees (same keys as for bases)', g12b.set === (MV.SET.POS | MV.SET.YAW) && g12b.yaw_cdeg === (MV.radToCdeg(md0.p12.yaw) + 1500) % 36000, { yaw: g12b.yaw_cdeg });
    const at12 = await part(12);
    const pBase = await ev('JSON.stringify(SBME.app.v2.screenOf("base", 0))').then(JSON.parse);
    await dragOn('view2d', pBase, { x: pBase.x + 80, y: pBase.y });
    v = await variant();
    const after12 = await part(12), after11 = await part(11);
    const info = await ev('(() => { SBME.app.state.sel = { kind: "building", id: 12 }; SBME.app.update(); return document.getElementById("pInfo").textContent; })()');
    step('dragging the base moves its other buildings, the single building keeps its own place (note in the panel)',
      v.bases.length === 1 && v.bases[0].id === 0 && after12.x === at12.x && after12.z === at12.z && after11.moved && !after11.changed && /keeps its own place/.test(info),
      { b12: [after12.x, after12.z], b11moved: after11.moved, info });
    await shot('shot_building_top.png');
    // 3D: same positions; pick and drag another building there
    // every building of the 3D view (a group of its boxes) stands where the top view draws that building
    const same3d = await ev('(() => { const ms = SBME.app.v3.pick.filter((m) => m.userData.sel && m.userData.sel.kind === "building"), ps = SBME.app.v2.d.parts; const ids = new Set(ms.map((m) => m.userData.sel.id)); return ids.size === ps.length && ms.every((m) => { const p = ps.find((x) => x.index === m.userData.sel.id), g = m.parent; return Math.abs(g.position.x - p.x / 100) < 1e-6 && Math.abs(g.position.z + p.z / 100) < 1e-6 && Math.abs(g.rotation.y + p.yaw) < 1e-6; }); })()');
    await ev('(() => { const v3 = SBME.app.v3, p = SBME.app.v2.d.parts.find((x) => x.index === 11); v3.orbitAt(p.x, p.z); v3.orbit.dist = 320; v3.orbit.phi = 1.1; v3.render(); })()');
    await sleep(300);
    const q11 = await ev('JSON.stringify(SBME.app.v3.screenOf("building", 11))').then(JSON.parse);
    await dragOn('view3d', q11, { x: q11.x + 50, y: q11.y + 20 });
    v = await variant();
    const g11 = v.buildings.find((e) => e.index === 11);
    const sel3 = await ev('JSON.stringify(SBME.app.state.sel)').then(JSON.parse);
    step('3D view: same building positions as the top view; pick and drag a building there',
      same3d && !!g11 && g11.set === MV.SET.POS && sel3.kind === 'building' && sel3.id === 11, { entry: g11, sel: sel3, same3d });
    await shot('shot_building_3d.png');
    const listed = await ev('JSON.stringify(Array.from(document.querySelectorAll("#buildingList li .t")).map((e) => e.textContent))').then(JSON.parse);
    await ev('document.querySelector(\'#buildingList li[data-id="11"] .reset\').click()');
    v = await variant();
    step('list shows "Building #index (type)" for each change; Reset removes one', JSON.stringify(listed) === '["Building #11 (940)","Building #12 (942)"]' && v.buildings.length === 1 && v.buildings[0].index === 12, { listed, left: v.buildings.map((e) => e.index) });
    await setValue('fName', 'Synthetic buildings', 'input');
    await ev('document.getElementById("btnSave").click()');
    const fb = await waitDownload(/\.sbmv\.json$/);
    const tb = fs.readFileSync(fb, 'utf8');
    const rb = MV.check(new Uint8Array(Buffer.from(tb)));
    const e12 = rb.ok && rb.variant.buildings[0];
    step('save: format version 2, buildings in the canonical form, valid for the game rules',
      rb.ok && rb.text === tb && tb.includes('"format_version": 2,') && tb.includes(',\n  "buildings": [\n    { "index": 12, "type": 942, "pos": [' + (e12.x_cm / 100) + ', ' + (e12.z_cm / 100) + '], "yaw": ') && rb.variant.buildings.length === 1,
      { hash64: rb.hash64, entry: e12, error: rb.error });
    fs.copyFileSync(fb, path.join(OUT, 'buildings.sbmv.json'));
    await ev('document.getElementById("btnNew").click()');
    const emptied = await ev('JSON.stringify([SBME.app.state.variant.buildings.length, SBME.app.state.variant.format_version])');
    await setFiles('#varInput', [fb]);
    await until('SBME.app.state.fromFile && SBME.app.state.variant.buildings.length === 1', 'variant with buildings opened');
    const back = await variant();
    const re12 = await part(12);
    const checkText = await ev('document.getElementById("check").textContent');
    step('open it again: the single building is back in the same place and heading, same checksum',
      emptied === '[0,1]' && JSON.stringify(back.buildings) === JSON.stringify(rb.variant.buildings) && re12.x === e12.x_cm && re12.z === e12.z_cm && re12.yaw === MV.cdegToRad(e12.yaw_cdeg) && checkText.includes(rb.hash64) && /format version 2/.test(checkText),
      { b12: [re12.x, re12.z], check: checkText.slice(0, 60) });
    await ev('document.querySelector(\'#buildingList li[data-id="12"]\').click()');
    await ev('document.getElementById("pRevert").click()');
    v = await variant();
    step('Reset in the panel: the building follows its base again, the file goes back to version 1', v.buildings.length === 0 && v.format_version === 1 && /format version 1/.test(await ev('document.getElementById("check").textContent')), { version: v.format_version });

    // ---- real sizes, other objects (format version 3), overlap hint
    const sizes = await ev('JSON.stringify({ real: SBME.app.v2.d.realSizes, p12: SBME.app.v2.d.parts.find((p) => p.index === 12), p14: SBME.app.v2.d.parts.find((p) => p.index === 14), o32: SBME.app.v2.d.others.find((o) => o.index === 32), hint: document.getElementById("sizeHint").textContent })').then(JSON.parse);
    step('real sizes: a building with a collision shape shows its size (20 x 8 x 30 m), one without the size of its model (24 x 6 x 6 m, two boxes), an object with neither a dashed stand-in',
      sizes.real && JSON.stringify(sizes.p12.size) === '[20,8,30]' && sizes.p12.exact && sizes.p12.sizeFrom === 'collision' && sizes.p14.exact && sizes.p14.sizeFrom === 'model' && JSON.stringify(sizes.p14.size) === '[24,6,6]' && sizes.p14.boxes.length === 2 && !sizes.o32.exact && /real size/i.test(sizes.hint),
      { p12: sizes.p12.size, p14: [sizes.p14.sizeFrom, sizes.p14.size], o32: sizes.o32.exact, hint: sizes.hint });
    await ev('SBME.app.state.sel = { kind: "building", id: 14 }; SBME.app.update()');
    const info14 = await ev('document.getElementById("pInfo").textContent');
    step('real sizes: the panel names the model as the source of the size', /from its 3D model in your copy/.test(info14), info14.slice(-160));
    const OBJ = 29, FIXED = 30;
    const objAt = await ev('JSON.stringify(SBME.app.state.md.others.find((o) => o.index === ' + OBJ + '))').then(JSON.parse);
    await ev('(() => { const v = SBME.app.v2; v.scale = 1.2; v.focus(' + objAt.x + ', ' + objAt.z + '); })()');
    await sleep(200);
    const po = await ev('JSON.stringify(SBME.app.v2.screenOf("object", ' + OBJ + '))').then(JSON.parse);
    await clickOn('view2d', po);
    const pickedO = await ev('JSON.stringify({ sel: SBME.app.state.sel, title: document.getElementById("selTitle").textContent, info: document.getElementById("pInfo").textContent, x: document.getElementById("pX").disabled })').then(JSON.parse);
    step('top view zoomed in: a click picks an other object, panel shows "Object #29 (840)", its real size and that the game grounds it',
      pickedO.sel && pickedO.sel.kind === 'object' && pickedO.sel.id === OBJ && pickedO.title === 'Object #29 (840)' && /16\.0 × 4\.0 × 16\.0 m/.test(pickedO.info) && /back on the ground/.test(pickedO.info) && !pickedO.x, pickedO);
    await shot('shot_object_top.png');
    await dragOn('view2d', po, { x: po.x + 48, y: po.y + 24 });
    await key('e');
    v = await variant();
    const eo = (v.objects || []).find((e) => e.index === OBJ);
    step('drag + E: the object gets its own entry (position and heading), format version 3',
      !!eo && eo.type === 0x348 && eo.set === (MV.SET.POS | MV.SET.YAW) && Math.abs(eo.x_cm - (objAt.x + 4000)) <= 300 && Math.abs(eo.z_cm - (objAt.z - 2000)) <= 300 && eo.yaw_cdeg === 1500 && v.format_version === 3,
      { entry: eo, version: v.format_version });
    // a fixed object (keeps its own height in the game): picked, but nothing can change it
    const pf = await ev('JSON.stringify(SBME.app.v2.screenOf("object", ' + FIXED + '))').then(JSON.parse);
    await clickOn('view2d', pf);
    await dragOn('view2d', pf, { x: pf.x + 30, y: pf.y });
    const fixed = await ev('JSON.stringify({ sel: SBME.app.state.sel, info: document.getElementById("pInfo").textContent, x: document.getElementById("pX").disabled, n: SBME.app.state.variant.objects.length })').then(JSON.parse);
    step('an object that keeps its own height: picked, fields off, a drag changes nothing',
      fixed.sel && fixed.sel.id === FIXED && fixed.x && /cannot be moved/.test(fixed.info) && fixed.n === 1, fixed);
    // overlap hint: put the object onto building #12 with the panel fields
    await ev('(() => { SBME.app.state.sel = { kind: "object", id: ' + OBJ + ' }; SBME.app.update(); })()');
    const at12o = await part(12);
    await setValue('pX', String(Math.round(at12o.x / 100)));
    await setValue('pZ', String(Math.round(at12o.z / 100)));
    const ov = await ev('JSON.stringify({ text: document.getElementById("pOverlap").textContent, hidden: document.getElementById("pOverlap").hidden, check: document.getElementById("check").textContent, n: SBME.app.v2.d.overlaps.length, red: SBME.app.v2.d.parts.find((p) => p.index === 12).overlap })').then(JSON.parse);
    step('overlap hint: the moved object over building #12 is named in the panel and in the file check, both drawn red; only a hint',
      !ov.hidden && /building #12/.test(ov.text) && /only a hint/i.test(ov.text) && /new overlap/.test(ov.check) && ov.n >= 1 && ov.red && /^OK/.test(ov.check), ov);
    await shot('shot_overlap_top.png');
    // 3D: the objects are one instanced mesh at the same places; a click there picks the object
    await sleep(300);
    const inst = await ev('(() => { const im = SBME.app.v3.pick.find((m) => m.isInstancedMesh); const d = SBME.app.v3.d; return JSON.stringify({ n: im && im.count, boxes: d.others.reduce((a, o) => a + o.boxes.length, 0), sels: im && im.userData.sels.length }); })()').then(JSON.parse);
    await ev('(() => { const o = SBME.app.state.md.others.find((x) => x.index === ' + FIXED + '); SBME.app.state.sel = null; SBME.app.update(); SBME.app.v3.focus(o.x, o.z); })()');
    await ev('(() => { SBME.app.v3.orbit.dist = 160; SBME.app.v3.render(); })()');
    await sleep(300);
    const q29 = await ev('JSON.stringify(SBME.app.v3.screenOf("object", ' + FIXED + '))').then(JSON.parse);
    await clickOn('view3d', q29);
    const sel3o = await ev('JSON.stringify(SBME.app.state.sel)').then(JSON.parse);
    step('3D view: other objects as one instanced mesh (one box per instance); a click picks the object',
      inst.n === inst.boxes && inst.sels === inst.boxes && sel3o && sel3o.kind === 'object' && sel3o.id === FIXED, { inst, sel: sel3o, at: q29 });
    await shot('shot_object_3d.png');
    // save version 3 and read it back with the game's rules
    await setValue('fName', 'Synthetic objects', 'input');
    await ev('document.getElementById("btnSave").click()');
    const fo = await waitDownload(/\.sbmv\.json$/);
    const to = fs.readFileSync(fo, 'utf8');
    const ro = MV.check(new Uint8Array(fs.readFileSync(fo)));
    step('save: format version 3, objects in the canonical form, valid for the game rules',
      ro.ok && ro.text === to && to.includes('"format_version": 3,') && to.includes(',\n  "objects": [\n    { "index": 29, "type": 840, "pos": [') && ro.variant.objects.length === 1, { hash64: ro.hash64, error: ro.error });
    fs.copyFileSync(fo, path.join(OUT, 'objects.sbmv.json'));
    await ev('document.querySelector(\'#objectList li[data-id="29"] .reset\').click()');
    v = await variant();
    step('Reset in the list: the object stands in its original place again, the file goes back to version 1', v.objects.length === 0 && v.format_version === 1, { version: v.format_version });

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
