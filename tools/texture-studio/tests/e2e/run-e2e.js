// SPDX-License-Identifier: GPL-3.0-or-later
// run-e2e.js - end-to-end test of the studio in a headless Chrome/Edge
// (no window, no focus change). Drives the page only through the DevTools
// protocol on the loopback interface: synthetic dump -> own images ->
// build pack -> validation, for Steel Battalion and Line of Contact.
//
// usage: node tests/e2e/run-e2e.js <out-folder>
//   CHROME=<path to chrome.exe or msedge.exe> to pick the browser.
// Writes the packs, screenshots and a summary JSON into <out-folder>.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { writeSyntheticDumps, pattern, fakeHash } = require('../synthetic.js');
const PNG = require('../../js/core/png.js');

const OUT = path.resolve(process.argv[2] || '');
if (!process.argv[2]) { console.error('usage: node tests/e2e/run-e2e.js <out-folder>'); process.exit(2); }
const PAGE = 'file:///' + path.resolve(__dirname, '../../index.html').replace(/\\/g, '/');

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
  const dumps = path.join(OUT, 'dumps');
  await writeSyntheticDumps(dumps);
  // the player's "own artwork": a self-made pattern at 4x of a 64x64 cockpit texture
  fs.writeFileSync(path.join(OUT, 'my_cockpit_x4.png'), await PNG.encodePNG(pattern('rings', 256, 256, 3), 256, 256));
  fs.writeFileSync(path.join(OUT, 'my_cockpit_big.png'), await PNG.encodePNG(pattern('rings', 512, 512, 3), 512, 512)); // 8x -> resized
  fs.writeFileSync(path.join(OUT, 'wrong_shape.png'), await PNG.encodePNG(pattern('checker', 100, 60, 1), 100, 60));
  const dl = path.join(OUT, 'downloads');
  fs.mkdirSync(dl);
  const prof = path.join(OUT, 'profile');
  const browser = findBrowser();
  const proc = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + prof, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--mute-audio', '--window-size=1600,1000', '--allow-file-access-from-files', 'about:blank'],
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
      while (Date.now() - t0 < (ms || 15000)) { if (await ev(expr)) return; await sleep(100); }
      throw new Error('timeout: ' + what);
    };
    const setFiles = async (sel, files) => {
      const doc = await cdp.send('DOM.getDocument', { depth: 1 });
      const n = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
      await cdp.send('DOM.setFileInputFiles', { nodeId: n.nodeId, files });
    };
    const shot = async (name) => {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
    };
    const waitDownload = async (re) => {
      for (let i = 0; i < 300; i++) {
        const f = fs.readdirSync(dl).find((x) => re.test(x) && !x.endsWith('.crdownload'));
        if (f) { await sleep(200); return path.join(dl, f); }
        await sleep(100);
      }
      throw new Error('no download ' + re);
    };
    await until('!!(window.SBTS && SBTS.app)', 'app start');
    step('page loads (file://, CSP, no network)', true);

    // ---- Steel Battalion dump
    const sbDir = path.join(dumps, 'dump');
    await setFiles('#dirInput', [sbDir]); // a folder, like the folder picker
    await until('document.getElementById("gameDlg").open', 'game question');
    await ev('document.getElementById("gSb").click()');
    await until('document.querySelectorAll("#grid .card").length > 0', 'grid');
    const nCards = await ev('document.querySelectorAll("#grid .card").length');
    step('SB dump loaded, locked textures hidden by default', nCards === 6, { cards: nCards });
    const H = (label) => fakeHash('sb:' + label);
    const openCard = async (hash) => {
      await ev('document.querySelector(\'#grid .card[data-hash="' + hash + '"]\').click()');
      await until('document.getElementById("detail").open && document.getElementById("dHash").textContent === "' + hash + '"', 'detail ' + hash);
    };
    const vmeta = (g, h, s) => ev('JSON.stringify(SBTS.app.state.vmeta["' + g + ':' + h + ':' + s + '"] || null)').then(JSON.parse);
    // own 4x image into the cockpit panel
    await openCard(H('cockpit-panel-a'));
    await ev('document.getElementById("slotInput").dataset.slot = "x4"');
    await setFiles('#slotInput', [path.join(OUT, 'my_cockpit_x4.png')]);
    await until('!!SBTS.app.state.vmeta["sb:' + H('cockpit-panel-a') + ':x4"]', 'x4 import');
    // sharp scale for 2x
    await ev('(() => { const s = document.querySelector(\'.panel[data-slot="x2"] [data-act=scale]\'); s.value = "scale2x"; s.dispatchEvent(new Event("change")); })()');
    await until('!!SBTS.app.state.vmeta["sb:' + H('cockpit-panel-a') + ':x2"]', 'x2 scale');
    const m4 = await vmeta('sb', H('cockpit-panel-a'), 'x4'), m2 = await vmeta('sb', H('cockpit-panel-a'), 'x2');
    step('import own PNG (4x) and sharp scale (2x)', m4.w === 256 && !m4.derived && m2.w === 128 && m2.derived, { x4: m4, x2: m2 });
    await sleep(300);
    await shot('shot_detail_sb.png');
    // wrong shape is refused, too big same shape is resized
    await openCard(H('cockpit-panel-b'));
    await ev('document.getElementById("slotInput").dataset.slot = "x4"');
    await setFiles('#slotInput', [path.join(OUT, 'wrong_shape.png')]);
    await sleep(800);
    const refused = !(await vmeta('sb', H('cockpit-panel-b'), 'x4'));
    const toastText = await ev('document.getElementById("toast").textContent');
    step('wrong shape refused', refused && /shape/.test(toastText), { toast: toastText });
    await openCard(H('cockpit-gauge'));
    await ev('document.getElementById("slotInput").dataset.slot = "x4"');
    await setFiles('#slotInput', [path.join(OUT, 'my_cockpit_big.png')]); // gauge is 32x32 -> 512 is 16x
    await until('!!SBTS.app.state.vmeta["sb:' + H('cockpit-gauge') + ':x4"]', 'resize import');
    const mg = await vmeta('sb', H('cockpit-gauge'), 'x4');
    step('same shape, other size is resized', mg.w === 128 && /Resized/.test(mg.note), { meta: mg });
    // HUD font gets a 2x too, but will not be selected (cockpit-only pack)
    await openCard(H('hud-font'));
    const pick = (slot, act, v) => ev('(() => { const s = document.querySelector(\'.panel[data-slot="' + slot + '"] [data-act=' + act + ']\'); s.value = "' + v + '"; s.dispatchEvent(new Event("change")); })()');
    await pick('x2', 'scale', 'crisp');
    await until('!!SBTS.app.state.vmeta["sb:' + H('hud-font') + ':x2"]', 'hud x2');
    const mh = await vmeta('sb', H('hud-font'), 'x2');
    // forced BC1 on a HUD texture with soft alpha: hint in the slot
    await pick('x2', 'fmt', 'BC1');
    await until('/Use BC3 for HUD\\/text/.test(document.querySelector(\'.panel[data-slot="x2"] .pwarn\').textContent)', 'hud hint');
    await pick('x2', 'fmt', 'auto');
    await until('!/Use BC3 for HUD/.test(document.querySelector(\'.panel[data-slot="x2"] .pwarn\').textContent)', 'hud hint gone');
    // smooth alpha edges on a nearest-scaled 4x (hard 1-bit alpha)
    await pick('x4', 'scale', 'nearest');
    await until('!!SBTS.app.state.vmeta["sb:' + H('hud-font') + ':x4"]', 'hud x4');
    const hard = await vmeta('sb', H('hud-font'), 'x4');
    await pick('x4', 'alpha', 'smooth');
    await until('/smoothed/.test((SBTS.app.state.vmeta["sb:' + H('hud-font') + ':x4"] || {}).note || "")', 'smooth alpha');
    const soft = await vmeta('sb', H('hud-font'), 'x4');
    const info4 = await ev('document.querySelector(\'.panel[data-slot="x4"] .pinfo\').textContent');
    step('keep text crisp + smooth alpha edges: soft alpha resolves to BC3, BC1 hint for HUD',
      mh.alpha === 'full' && mh.source === 'scaled: crisp' && hard.alpha === '1bit' && soft.alpha === 'full' && /BC3/.test(info4),
      { x2: mh, x4: soft, info4 });
    await pick('x2', 'fmt', 'BC1'); // stays forced: build hint check below (scope "all")
    await sleep(300);
    await ev('document.getElementById("dClose").click()');
    // notes + tags
    await openCard(H('cockpit-panel-a'));
    await ev('(() => { const t = document.getElementById("dTags"); t.value = "left panel, test"; t.dispatchEvent(new Event("change")); const n = document.getElementById("dNote"); n.value = "synthetic note"; n.dispatchEvent(new Event("change")); })()');
    await ev('document.getElementById("dClose").click()');
    const note = await ev('JSON.stringify(SBTS.store.Notes.get("sb", "' + H('cockpit-panel-a') + '"))');
    step('notes and tags stored', /left panel/.test(note) && /synthetic note/.test(note), { note: JSON.parse(note) });
    // only the cockpit: filter, select shown
    await ev('SBTS.app.state.sel.sb.clear(); localStorage.setItem("sbts.pref.sel.sb", "[]")');
    await ev('(() => { for (const cb of document.querySelectorAll("#fCats input")) { if ((cb.value === "cockpit") !== cb.checked) cb.click(); } })()');
    await until('document.querySelectorAll("#grid .card").length === 3', 'cockpit filter');
    await ev('document.getElementById("btnSelVisible").click()');
    const selN = await ev('SBTS.app.state.sel.sb.size');
    step('cockpit filter + select shown', selN === 3, { selected: selN });
    await sleep(500);
    await shot('shot_grid_sb.png');
    // build
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog');
    await ev('(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); e.dispatchEvent(new Event("change")); };' +
      'set("bName", "Synthetic Cockpit"); set("bAuthor", "Tester"); set("bVersion", "1.0.0"); set("bDesc", "Self-made test patterns only."); })()');
    const summ = await ev('document.getElementById("bSummary").textContent');
    const idv = await ev('document.getElementById("bId").value');
    step('build summary: cockpit only', /^2 textures, 3 images/.test(summ) && idv === 'tester.synthetic-cockpit', { summary: summ, id: idv });
    const hudSel = await ev('document.getElementById("bHud").hidden');
    await ev('(() => { const s = document.getElementById("bScope"); s.value = "all"; s.dispatchEvent(new Event("change")); })()');
    const hudAll = await ev('document.getElementById("bHud").hidden ? "" : document.getElementById("bHud").textContent');
    await ev('(() => { const s = document.getElementById("bScope"); s.value = "sel"; s.dispatchEvent(new Event("change")); })()');
    step('build: BC3 hint for HUD/text with BC1 (non-blocking, counted)', hudSel === true && /^1 HUD\/text texture uses BC1/.test(hudAll) && /Use BC3/.test(hudAll), { hint: hudAll });
    await ev('document.getElementById("bGo").click()');
    await until('!document.getElementById("bResult").hidden', 'build result', 60000);
    const sbPack = await waitDownload(/^tester\.synthetic-cockpit-1\.0\.0\.sbpack$/);
    const verdict = await ev('document.querySelector("#bResult .verdict").textContent');
    step('SB pack built and validated in the studio', verdict === 'GREEN', { file: path.basename(sbPack), verdict, bytes: fs.statSync(sbPack).size });
    await sleep(300);
    await shot('shot_build_sb.png');
    await ev('document.getElementById("bCancel").click()');

    // ---- Line of Contact dump
    // pick the remaster folder itself: both games are found by their folders (dump, loc/dump)
    await setFiles('#dirInput', [dumps]);
    await until('Object.keys(SBTS.app.state.games).length === 2', 'both games');
    step('remaster folder: SB and LoC detected without asking', !(await ev('document.getElementById("gameDlg").open')),
      { tabs: await ev('Array.from(document.querySelectorAll("#gameTabs button")).map((b) => b.textContent).join(" | ")') });
    await until('SBTS.app.state.game === "loc" && document.querySelectorAll("#grid .card").length > 0', 'loc grid');
    const L = (label) => fakeHash('loc:' + label);
    await until('!!document.querySelector(\'#grid .card[data-hash="' + L('cockpit-panel-a') + '"]\')', 'loc card');
    await openCard(L('cockpit-panel-a'));
    await ev('(() => { const s = document.querySelector(\'.panel[data-slot="x4"] [data-act=scale]\'); s.value = "bicubic"; s.dispatchEvent(new Event("change")); })()');
    await until('!!SBTS.app.state.vmeta["loc:' + L('cockpit-panel-a') + ':x4"]', 'loc x4');
    await ev('document.getElementById("dClose").click()');
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog loc');
    await ev('(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); }; document.getElementById("bId").dataset.touched = ""; set("bName", "Synthetic LoC Cockpit"); set("bAuthor", "Tester"); })()');
    await ev('document.getElementById("bGo").click()');
    await until('!document.getElementById("bResult").hidden', 'build result loc', 60000);
    const locPack = await waitDownload(/^tester\.synthetic-loc-cockpit-1\.0\.0\.sbpack$/);
    const v2 = await ev('document.querySelector("#bResult .verdict").textContent');
    step('LoC pack built and validated in the studio', v2 === 'GREEN', { file: path.basename(locPack), verdict: v2 });
    await ev('document.getElementById("bCancel").click()');

    // ---- check both packs against Steel Battalion (LoC pack must be red)
    await ev('document.getElementById("btnCheck").click()');
    await ev('document.getElementById("cGame").value = "sb"');
    await setFiles('#cInput', [sbPack, locPack]);
    await until('document.querySelectorAll("#cResult .packres").length === 2', 'check result');
    const vs = await ev('Array.from(document.querySelectorAll("#cResult .verdict")).map((x) => x.textContent).join(",")');
    step('check packs: SB green, LoC pack red for SB', vs === 'GREEN,RED', { verdicts: vs });
    await sleep(300);
    await shot('shot_check.png');
    await ev('document.getElementById("cClose").click()');

    // ---- continue later: remove all SB images, load the pack back into the workspace
    await ev('document.querySelector(\'#gameTabs button[data-game="sb"]\').click()');
    await ev('document.getElementById("btnClearWork").click()');
    await until('!Object.keys(SBTS.app.state.vmeta).some((k) => k.startsWith("sb:"))', 'clear work');
    await setFiles('#loadPackInput', [sbPack]);
    await until('Object.keys(SBTS.app.state.vmeta).filter((k) => k.startsWith("sb:")).length === 3', 'load pack back');
    const back = await vmeta('sb', H('cockpit-panel-a'), 'x4');
    step('pack loaded back into the workspace', back && back.w === 256 && back.source === 'from pack', { meta: back });
    summary.packs = { sb: sbPack, loc: locPack };
  } catch (e) {
    let ctx = null;
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: 'JSON.stringify({toast: document.getElementById("toast").textContent, game: SBTS.app.state.game, status: document.getElementById("statusText").textContent})', returnByValue: true });
      ctx = r.result.value;
    } catch (e2) { /* page gone */ }
    step('run', false, { error: String(e && e.stack || e), page: ctx });
  } finally {
    try { if (cdp) await cdp.send('Browser.close'); } catch (e) { /* closing */ }
    await sleep(500);
    try { process.kill(proc.pid); } catch (e) { /* already gone */ }
    const csp = summary.errors.filter((x) => /Content Security Policy|Refused/.test(x));
    step('no page errors', summary.errors.length === 0, { errors: summary.errors, csp: csp.length });
    fs.writeFileSync(path.join(OUT, 'e2e-summary.json'), JSON.stringify(summary, null, 2));
    const failed = summary.steps.filter((s) => !s.ok).length;
    console.log(failed ? failed + ' step(s) failed' : 'all steps passed');
    process.exitCode = failed ? 1 : 0;
  }
}
main();
