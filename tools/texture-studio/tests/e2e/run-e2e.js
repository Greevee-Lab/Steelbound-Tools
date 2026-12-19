// SPDX-License-Identifier: GPL-3.0-or-later
// run-e2e.js - end-to-end test of the studio in a headless Chrome/Edge
// (no window, no focus change). Drives the page only through the DevTools
// protocol on the loopback interface: synthetic dump -> own images ->
// build pack -> validation, for Steel Battalion and Line of Contact; bulk
// export -> test upscaler -> bulk import -> pack.
//
// usage: node tests/e2e/run-e2e.js <out-folder>
//   CHROME=<path to chrome.exe or msedge.exe> to pick the browser.
//   STUDIO_PAGE=<path to start.html> to test another copy (release download).
// Writes the packs, screenshots and a summary JSON into <out-folder>.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { writeSyntheticDumps, pattern, fakeHash } = require('../synthetic.js');
const PNG = require('../../js/core/png.js');
const P = require('../../js/core/sbpack.js');
const SI = require('../synthetic-image.js');

const OUT = path.resolve(process.argv[2] || '');
if (!process.argv[2]) { console.error('usage: node tests/e2e/run-e2e.js <out-folder>'); process.exit(2); }
// STUDIO_PAGE=<path to start.html> tests another copy, e.g. the unzipped release download.
const PAGE = 'file:///' + path.resolve(process.env.STUDIO_PAGE || path.join(__dirname, '../../start.html')).replace(/\\/g, '/');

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
    const startUi = await ev('JSON.stringify({ welcome: !document.getElementById("welcome").hidden, img: document.getElementById("wOpenImage").textContent, dump: document.getElementById("wOpenDump").textContent })');
    step('start screen: open your game image or a texture dump folder', /"welcome":true/.test(startUi) && /game image/.test(startUi) && /dump folder/.test(startUi), JSON.parse(startUi));
    await shot('shot_start.png');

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

    // ---- share on GameBanana: files only, no upload (folder picker replaced by the download fallback)
    await ev('document.getElementById("bShare").click()');
    await until('document.getElementById("shareDlg").open', 'share dialog');
    const goBlocked = await ev('document.getElementById("sGo").disabled');
    const needAi = await ev('/AI used/.test(document.getElementById("sChecks").textContent)');
    const noPage = await ev('/no GameBanana game page yet/.test(document.getElementById("sSubmitInfo").textContent)');
    await ev('document.getElementById("sAiNo").click()');
    const goFree = await ev('!document.getElementById("sGo").disabled');
    step('share: AI answer required, no game page -> hint instead of link', goBlocked && needAi && noPage && goFree, { goBlocked, needAi, noPage, goFree });
    await ev('window.showDirectoryPicker = undefined; document.getElementById("sGo").click()');
    const bundle = await waitDownload(/^tester\.synthetic-cockpit-1\.0\.0-gamebanana\.zip$/);
    await until('!document.getElementById("sResult").hidden', 'share result');
    {
      const Z = require('../../js/core/zip.js');
      const zr = await new Z.ZipReader(new Blob([fs.readFileSync(bundle)])).open();
      const names = zr.entries.map((e) => e.name);
      const f = 'tester.synthetic-cockpit-1.0.0-gamebanana/';
      const up = await new Z.ZipReader(new Blob([await zr.read(f + 'tester.synthetic-cockpit-1.0.0.zip')])).open();
      const upNames = up.entries.map((e) => e.name);
      const inner = new Blob([await up.read('tester.synthetic-cockpit-1.0.0.sbpack')]);
      const innerOk = inner.size === fs.statSync(sbPack).size && (await P.validatePack(inner, { game: 'sb' })).verdict === 'green';
      const desc = new TextDecoder().decode(await zr.read(f + 'description_en.txt'));
      const prev = names.filter((n) => n.startsWith(f + 'preview/'));
      fs.writeFileSync(path.join(OUT, 'gamebanana_description_en.txt'), desc);
      fs.writeFileSync(path.join(OUT, 'gamebanana_checklist.txt'), new TextDecoder().decode(await zr.read(f + 'checklist.txt')));
      if (prev.length) fs.writeFileSync(path.join(OUT, 'gamebanana_preview-01.png'), await zr.read(prev[0]));
      step('share: folder with upload zip (pack + README + LICENSE), description, checklist, previews',
        upNames.join(',') === 'tester.synthetic-cockpit-1.0.0.sbpack,README.txt,LICENSE.txt' && innerOk &&
        names.indexOf(f + 'description_en.txt') >= 0 && names.indexOf(f + 'checklist.txt') >= 0 && prev.length === 1 &&
        /AI usage: no/.test(desc) && /does not provide, host or recommend/.test(desc),
        { files: names.map((n) => n.slice(f.length)), upload: upNames, previews: prev.length });
    }
    await sleep(300);
    await shot('shot_share_sb.png');
    // the mod page address is stored for the project
    await ev('(() => { const e = document.getElementById("sGb"); e.value = "https://www.gamebanana.com/mods/424242/"; e.dispatchEvent(new Event("input")); })()');
    const stored = await ev('JSON.parse(localStorage.getItem("sbts.pref.projects"))["tester.synthetic-cockpit"].gb');
    const carryWarn = await ev('/does not carry your mod page/.test(document.getElementById("sChecks").textContent)');
    step('share: mod page stored for the pack project (normalized)', stored === 'https://gamebanana.com/mods/424242' && carryWarn, { stored, carryWarn });
    await ev('document.getElementById("sClose").click()');
    // next version of the same project: id fixed, version proposed, page goes into the manifest
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog 2');
    const proj = await ev('JSON.stringify({p: document.getElementById("bProject").value, v: document.getElementById("bVersion").value, ro: document.getElementById("bId").readOnly, gb: document.getElementById("bGb").value})');
    await ev('document.getElementById("bVerMinor").click()');
    const vMinor = await ev('document.getElementById("bVersion").value');
    step('pack project: id fixed, next patch proposed, + minor', proj === JSON.stringify({ p: 'tester.synthetic-cockpit', v: '1.0.1', ro: true, gb: 'https://gamebanana.com/mods/424242' }) && vMinor === '1.1.0', { proj: JSON.parse(proj), vMinor });
    await ev('document.getElementById("bGo").click()');
    await until('!document.getElementById("bResult").hidden', 'build result 2', 60000);
    const sbPack2 = await waitDownload(/^tester\.synthetic-cockpit-1\.1\.0\.sbpack$/);
    {
      const r2 = await P.validatePack(new Blob([fs.readFileSync(sbPack2)]), { game: 'sb' });
      step('second build carries links.gamebanana, green', r2.verdict === 'green' && r2.manifest.links && r2.manifest.links.gamebanana === 'https://gamebanana.com/mods/424242' && r2.manifest.id === 'tester.synthetic-cockpit',
        { verdict: r2.verdict, links: r2.manifest.links, version: r2.manifest.version });
    }
    await ev('(() => { const s = document.getElementById("bVersion"); s.value = "1.1.0"; s.dispatchEvent(new Event("input")); })()');
    const sameHint = await ev('document.getElementById("bVerHint").hidden ? "" : document.getElementById("bVerHint").textContent');
    step('pack project: same version again gives a hint', /already built/.test(sameHint), { hint: sameHint });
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
    await ev('(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); }; document.getElementById("bId").dataset.touched = ""; set("bName", "Synthetic LoC Cockpit"); set("bAuthor", "Tester"); set("bVersion", "1.0.0"); })()');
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

    // ---- game image (self-made XISO with BIN0/XPR0 containers, no game data)
    const gsb = SI.syntheticGame('sb');
    const isoSb = path.join(OUT, 'synthetic_sb.iso');
    fs.writeFileSync(isoSb, gsb.image);
    const wantSb = Array.from(new Set(gsb.expect.filter((x) => x.hash).map((x) => x.hash))).sort();
    await setFiles('#imgInput', [isoSb]);
    await until('SBTS.app.state.games.sb && SBTS.app.state.games.sb.origin === "image" && document.querySelectorAll("#grid .card").length > 0', 'image grid');
    const gotSb = JSON.parse(await ev('JSON.stringify(SBTS.app.state.games.sb.entries.map((e) => e.hash).sort())'));
    step('game image: same texture IDs as the reference (sbt1)', JSON.stringify(gotSb) === JSON.stringify(wantSb), { ids: gotSb.length, want: wantSb.length });
    await ev('(() => { for (const cb of document.querySelectorAll("#fCats input")) if (!cb.checked) cb.click(); })()');
    await until('document.querySelectorAll("#grid .card").length === ' + wantSb.length, 'all image cards');
    await until('Array.from(document.querySelectorAll("#grid .card img")).every((i) => i.src.startsWith("blob:") && i.complete && i.naturalWidth > 0)', 'image thumbs', 20000);
    const st = await ev('document.getElementById("statusText").textContent');
    step('thumbnails and status from the image', /game image/.test(st), { status: st });
    await sleep(300);
    await shot('shot_grid_image.png');
    const dxt = gsb.expect[0]; // 64x32 DXT1, 3 mips, twice in the image
    await openCard(dxt.hash);
    await until('/64 × 32/.test(document.querySelector(\'.panel[data-slot="orig"] .pinfo\').textContent)', 'orig from image');
    const meta = await ev('document.getElementById("dMeta").textContent + " | " + document.getElementById("dSrc").textContent');
    fs.writeFileSync(path.join(OUT, 'my_image_x4.png'), await PNG.encodePNG(pattern('rings', 256, 128, 5), 256, 128));
    await ev('document.getElementById("slotInput").dataset.slot = "x4"');
    await setFiles('#slotInput', [path.join(OUT, 'my_image_x4.png')]);
    await until('!!SBTS.app.state.vmeta["sb:' + dxt.hash + ':x4"]', 'image x4');
    step('detail view reads mip 0 from the image', /in the image 2/.test(meta) && /game image/.test(meta), { meta });
    await sleep(300);
    await shot('shot_detail_image.png');
    await ev('document.getElementById("dClose").click()');
    await ev('SBTS.app.state.sel.sb.clear(); SBTS.app.state.sel.sb.add("' + dxt.hash + '"); localStorage.setItem("sbts.pref.sel.sb", JSON.stringify(["' + dxt.hash + '"]))');
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog image');
    // the loaded pack's project is preselected; a new pack starts with "new pack" (own id, 1.0.0)
    const preSel = await ev('document.getElementById("bProject").value');
    await ev('(() => { const s = document.getElementById("bProject"); s.value = ""; s.dispatchEvent(new Event("change")); })()');
    const fresh = await ev('JSON.stringify({ro: document.getElementById("bId").readOnly, v: document.getElementById("bVersion").value})');
    step('pack project preselected after loading a pack, "new pack" frees id and version', preSel === 'tester.synthetic-cockpit' && fresh === '{"ro":false,"v":"1.0.0"}', { preSel, fresh: JSON.parse(fresh) });
    await ev('(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); }; document.getElementById("bId").dataset.touched = ""; set("bName", "Synthetic Image Pack"); set("bAuthor", "Tester"); })()');
    await ev('document.getElementById("bGo").click()');
    await until('!document.getElementById("bResult").hidden', 'build result image', 60000);
    const imgPack = await waitDownload(/^tester\.synthetic-image-pack-1\.0\.0\.sbpack$/);
    const v3 = await ev('document.querySelector("#bResult .verdict").textContent');
    const val = await P.validatePack(new Blob([fs.readFileSync(imgPack)]), { game: 'sb' });
    const ents = val.manifest ? (val.manifest.entries || []) : [];
    step('pack from the image: GREEN, entry ID = reference sbt1', v3 === 'GREEN' && val.verdict === 'green' && ents.length === 1 && ents[0].hash === dxt.hash && ents[0].orig.w === 64,
      { verdict: v3, node: val.verdict, entries: ents.map((e) => e.hash + ' ' + JSON.stringify(e.orig)) });
    await ev('document.getElementById("bCancel").click()');
    summary.packs.image = imgPack;

    // unpacked game folder: same IDs
    const gameDir = path.join(OUT, 'synthetic_game');
    const writeTree = (node, dir) => { fs.mkdirSync(dir, { recursive: true }); for (const [k, v] of Object.entries(node)) { if (Buffer.isBuffer(v)) fs.writeFileSync(path.join(dir, k), v); else writeTree(v, path.join(dir, k)); } };
    writeTree(gsb.tree, gameDir);
    await ev('delete SBTS.app.state.games.sb');
    await setFiles('#gameDirInput', [gameDir]);
    await until('SBTS.app.state.games.sb && SBTS.app.state.games.sb.origin === "image"', 'folder grid');
    const gotDir = JSON.parse(await ev('JSON.stringify(SBTS.app.state.games.sb.entries.map((e) => e.hash).sort())'));
    step('unpacked game folder: same IDs as the image', JSON.stringify(gotDir) === JSON.stringify(wantSb), { ids: gotDir.length });

    // ---- bulk: export originals -> external upscaler (test stand-in) -> import -> pack
    {
      const BU = require('../../js/core/bulk.js');
      const Z = require('../../js/core/zip.js');
      const { upscaleFolder } = require('../fake-upscaler.js');
      const bulkDir = path.join(OUT, 'bulk');
      await ev('window.showDirectoryPicker = undefined');
      await ev('document.getElementById("btnBulkExport").click()');
      await until('document.getElementById("exportDlg").open', 'export dialog');
      await ev('(() => { const s = document.getElementById("xScope"); s.value = "all"; s.dispatchEvent(new Event("change")); const a = document.getElementById("xAlpha"); if (!a.checked) a.click(); const c = document.getElementById("xByCat"); if (!c.checked) c.click(); })()');
      const xs = await ev('document.getElementById("xSummary").textContent');
      await ev('document.getElementById("xGo").click()');
      const exZip = await waitDownload(/^sb-originals\.zip$/);
      await until('!document.getElementById("xResult").hidden && document.getElementById("exportDlg").open', 'export result');
      const xres = await ev('document.getElementById("xResult").textContent');
      await ev('document.getElementById("xClose").click()');
      const entriesSb = JSON.parse(await ev('JSON.stringify(SBTS.app.state.games.sb.entries.map((e) => ({ hash: e.hash, w: e.w, h: e.h, a: e.alphaKind })))'));
      // unpack (only safe relative names) like a player would
      const orig = path.join(bulkDir, 'originals');
      const zr = await new Z.ZipReader(new Blob([fs.readFileSync(exZip)])).open();
      let unsafe = 0;
      for (const e of zr.entries) {
        const rel = e.name.replace(/^sb-originals\//, '');
        if (!BU.safeRel(rel)) { unsafe++; continue; }
        const p = path.join(orig, ...rel.split('/'));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, await zr.read(e.name, true));
      }
      const man = BU.parseManifest(fs.readFileSync(path.join(orig, 'manifest.json'), 'utf8'));
      const how = fs.readFileSync(path.join(orig, 'HOW-TO-UPSCALE.txt'), 'utf8');
      const withAlpha = entriesSb.filter((e) => e.a !== 'none');
      let sizesOk = true;
      for (const t of man.textures) {
        const s = PNG.pngSize(new Uint8Array(fs.readFileSync(path.join(orig, ...t.file.split('/')))));
        if (!s || s.w !== t.w || s.h !== t.h) sizesOk = false;
      }
      step('bulk export: one PNG per texture in original size, alpha masks, manifest + HOW-TO (zip without folder access)',
        man.game === 'sb' && man.textures.length === entriesSb.length && sizesOk && unsafe === 0 &&
        man.textures.filter((t) => t.alphaFile).length === withAlpha.length && /16-digit hash/.test(how) && /Exported \d+ textures/.test(xres),
        { summary: xs, textures: man.textures.length, masks: withAlpha.length, files: zr.entries.length });
      // with folder access (an in-memory stand-in for the picked folder): an
      // earlier export is only overwritten after asking; nothing to export is said
      await ev(`(() => {
        const fs = window.__fs = { files: {}, dirs: new Set(), writes: 0, asked: [] };
        const nf = () => new DOMException('not found', 'NotFoundError');
        const dirH = (prefix, name) => ({
          kind: 'directory', name,
          async getDirectoryHandle(n, o) {
            const p = prefix + n + '/';
            if (!fs.dirs.has(p)) { if (!(o && o.create)) throw nf(); fs.dirs.add(p); }
            return dirH(p, n);
          },
          async getFileHandle(n, o) {
            const p = prefix + n;
            if (!(p in fs.files)) { if (!(o && o.create)) throw nf(); fs.files[p] = new Uint8Array(0); }
            return { kind: 'file', name: n, async getFile() { return new File([fs.files[p]], n); },
              async createWritable() { const parts = []; return { async write(d) { parts.push(d); }, async close() { fs.files[p] = new Uint8Array(await new Blob(parts).arrayBuffer()); fs.writes++; } }; } };
          },
          async *entries() {
            const seen = new Set();
            for (const k of Object.keys(fs.files).concat(Array.from(fs.dirs))) {
              if (!k.startsWith(prefix) || k === prefix) continue;
              const rest = k.slice(prefix.length), i = rest.indexOf('/'), n = i < 0 ? rest : rest.slice(0, i);
              if (seen.has(n)) continue;
              seen.add(n);
              yield [n, i < 0 ? await this.getFileHandle(n) : await this.getDirectoryHandle(n)];
            }
          },
        });
        window.__confirm = window.confirm;
        window.__answer = false;
        window.confirm = (m) => { fs.asked.push(String(m)); return window.__answer; };
        window.showDirectoryPicker = async () => dirH('', 'picked');
      })()`);
      const exportOnce = async (tag) => {
        await ev('document.getElementById("xClose").click(); document.getElementById("btnBulkExport").click()');
        await until('document.getElementById("exportDlg").open', 'export dialog ' + tag);
        await ev('document.getElementById("xGo").click()');
      };
      await exportOnce('folder 1');
      await until('!document.getElementById("xResult").hidden', 'folder export result');
      const fs1 = JSON.parse(await ev('JSON.stringify({ writes: __fs.writes, n: Object.keys(__fs.files).filter((k) => /^sb-originals[/].*[.]png$/.test(k) && !/[.]alpha[.]png$/.test(k)).length, man: Object.keys(__fs.files).indexOf("sb-originals/manifest.json") >= 0 })'));
      // "my upscaled work" written into the export folder by mistake
      const victim = 'sb-originals/' + man.textures[0].file;
      await ev('__fs.files[' + JSON.stringify(victim) + '] = new TextEncoder().encode("my upscaled work")');
      await exportOnce('folder 2 (cancel)');
      await until('__fs.asked.length === 1', 'overwrite question');
      await sleep(300);
      const fs2 = JSON.parse(await ev('JSON.stringify({ writes: __fs.writes, asked: __fs.asked[0], kept: new TextDecoder().decode(__fs.files[' + JSON.stringify(victim) + ']), result: !document.getElementById("xResult").hidden })'));
      await ev('window.__answer = true');
      await exportOnce('folder 3 (overwrite)');
      await until('!document.getElementById("xResult").hidden', 'overwrite export result');
      const fs3 = JSON.parse(await ev('JSON.stringify({ writes: __fs.writes, asked: __fs.asked.length, kept: new TextDecoder().decode(__fs.files[' + JSON.stringify(victim) + '].subarray(0, 16)) })'));
      await ev('(() => { const m = document.getElementById("xMin"); m.value = "4096"; m.dispatchEvent(new Event("input")); })()');
      const none = JSON.parse(await ev('JSON.stringify({ s: document.getElementById("xSummary").textContent, off: document.getElementById("xGo").disabled })'));
      await ev('(() => { const m = document.getElementById("xMin"); m.value = "0"; m.dispatchEvent(new Event("input")); document.getElementById("xClose").click(); window.confirm = window.__confirm; window.showDirectoryPicker = undefined; })()');
      step('bulk export into a folder: an earlier export is overwritten only after asking (Cancel keeps it), nothing to export is said',
        fs1.man && fs1.n === man.textures.length && fs2.writes === fs1.writes && fs2.kept === 'my upscaled work' && !fs2.result &&
        /already has \d+ PNG files and manifest\.json of an earlier export \(\d+ textures\)/.test(fs2.asked) &&
        fs3.asked === 2 && fs3.writes === 2 * fs1.writes && fs3.kept !== 'my upscaled work' && /Nothing to export/.test(none.s) && none.off,
        { first: fs1, cancel: Object.assign({}, fs2, { asked: fs2.asked.slice(0, 120) }), overwrite: fs3, none });
      // the external upscaler: nearest x4, suffix "_x4_out", alpha dropped, one 3x, one other shape, one unknown file
      const up = path.join(bulkDir, 'upscaled');
      const wrote = await upscaleFolder(orig, up, { factor: 4, extras: true });
      const firstHash = BU.matchName(wrote[0], new Set(entriesSb.map((e) => e.hash))).hashes[0];
      const had = JSON.parse(await ev('JSON.stringify(Object.keys(SBTS.app.state.vmeta).filter((k) => k.startsWith("sb:")))'));
      const hasX4 = new Set(had.filter((k) => k.endsWith(':x4')).map((k) => k.split(':')[1]));
      const hasX2 = new Set(had.filter((k) => k.endsWith(':x2')).map((k) => k.split(':')[1]));
      await ev('document.getElementById("btnBulkImport").click()');
      await until('document.getElementById("importDlg").open', 'import dialog');
      await ev('(() => { document.getElementById("iAlpha").value = "auto"; if (!document.getElementById("iFrom4").checked) document.getElementById("iFrom4").click(); })()');
      await setFiles('#iDirInput', [up]);
      await until('!document.getElementById("iResult").hidden && document.getElementById("importDlg").open', 'import report', 60000);
      const rep = JSON.parse(await ev('JSON.stringify(Object.fromEntries(Object.entries(SBTS.app.state.lastReport).map(([k, v]) => [k, Array.isArray(v) ? v.length : v])))'));
      const repText = await ev('document.querySelector("#iResult pre").textContent');
      const isum = await ev('document.getElementById("iSummary").textContent');
      const n = entriesSb.length, existing = entriesSb.filter((e) => hasX4.has(e.hash)).length;
      const wantDerived = entriesSb.filter((e) => !hasX4.has(e.hash) && !hasX2.has(e.hash)).length;
      step('bulk import: matched by hash despite suffixes, 3x resized, other shape refused, unknown file and existing slot reported',
        rep.assigned === n - existing && rep.exists === existing && rep.wrongShape === 1 && rep.unknown === 1 &&
        rep.resized === (hasX4.has(firstHash) ? 0 : 1) && rep.masks === withAlpha.length && rep.derived === wantDerived &&
        rep.failed === 0 && rep.duplicates === 0 && /holiday-photo\.png/.test(repText) && /_crop\.png/.test(repText),
        { report: rep, summary: isum });
      const alphaBack = [];
      for (const e of withAlpha) { const m = await vmeta('sb', e.hash, 'x4'); alphaBack.push(m ? m.alpha : 'missing'); }
      const sel = JSON.parse(await ev('JSON.stringify(Array.from(SBTS.app.state.sel.sb))'));
      step('bulk import: transparency back from the (upscaled) alpha masks, textures ticked in pack',
        alphaBack.every((a) => a !== 'none' && a !== 'missing') && entriesSb.every((e) => sel.indexOf(e.hash) >= 0), { alpha: alphaBack });
      await ev('document.getElementById("iSave").click()');
      const repFile = await waitDownload(/^import-report-sb\.txt$/);
      step('bulk import: report can be saved as text', /Imported \(\d+\)/.test(fs.readFileSync(repFile, 'utf8')));
      await sleep(200);
      await shot('shot_bulk_import.png');
      await ev('document.getElementById("iClose").click()');
      // batch sharp scale: chosen method, "Keep text crisp" for HUD & fonts, existing images only with "replace"
      const fresh2 = entriesSb.filter((e) => !hasX4.has(e.hash) && !hasX2.has(e.hash)); // both slots from the import
      const sh = fresh2[0].hash, sh2 = fresh2[1].hash;
      await ev('SBTS.store.Notes.set("sb", "' + sh2 + '", { tags: [], note: "", category: "font_hud" }); localStorage.setItem("sbts.pref.catsOff", "[]")');
      await ev('(() => { const f = document.getElementById("fSearch"); f.value = "' + sh + ' "; f.dispatchEvent(new Event("input")); })()');
      await ev('document.getElementById("btnBulkScale").click()');
      await until('document.getElementById("scaleDlg").open', 'scale dialog');
      await ev('(() => { const k = document.getElementById("kScope"); k.value = "shown"; k.dispatchEvent(new Event("change")); document.getElementById("kMethod").value = "nearest"; document.getElementById("kMethod").dispatchEvent(new Event("change")); })()');
      const kBefore = await ev('document.getElementById("kSummary").textContent + "|" + document.getElementById("kGo").disabled');
      await ev('document.getElementById("kOverwrite").click()');
      const kAfter = await ev('document.getElementById("kSummary").textContent');
      await ev('document.getElementById("kGo").click()');
      await until('!document.getElementById("kResult").hidden && document.getElementById("scaleDlg").open', 'scale result');
      await ev('document.getElementById("kClose").click()');
      await ev('(() => { const f = document.getElementById("fSearch"); f.value = "' + sh2 + '"; f.dispatchEvent(new Event("input")); })()');
      await ev('document.getElementById("btnBulkScale").click()');
      await until('document.getElementById("scaleDlg").open', 'scale dialog 2');
      await ev('(() => { document.getElementById("kOverwrite").click(); const x = document.getElementById("kX4"); if (x.checked) x.click(); })()');
      await ev('document.getElementById("kGo").click()');
      await until('!document.getElementById("kResult").hidden && document.getElementById("scaleDlg").open', 'scale result 2');
      await ev('document.getElementById("kClose").click()');
      await ev('(() => { const f = document.getElementById("fSearch"); f.value = ""; f.dispatchEvent(new Event("input")); })()');
      const s1 = await vmeta('sb', sh, 'x2'), s4 = await vmeta('sb', sh, 'x4'), s2 = await vmeta('sb', sh2, 'x2'), s24 = await vmeta('sb', sh2, 'x4');
      step('sharp scale many: existing images stay unless "replace", HUD & fonts get Keep text crisp',
        /^1 textures, 0 images to make/.test(kBefore) && /true$/.test(kBefore) && /2 images to make/.test(kAfter) &&
        s1.source === 'scaled: nearest' && s4.source === 'scaled: nearest' && s2.source === 'scaled: crisp' && s24.source !== 'scaled: crisp',
        { before: kBefore, after: kAfter, x2: s1.source, hud: s2.source, hud4: s24.source });
      // pack from everything
      await ev('document.getElementById("btnBuild").click()');
      await until('document.getElementById("buildDlg").open', 'build dialog bulk');
      await ev('(() => { const s = document.getElementById("bProject"); s.value = ""; s.dispatchEvent(new Event("change")); const sc = document.getElementById("bScope"); sc.value = "all"; sc.dispatchEvent(new Event("change")); })()');
      await ev('(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); }; document.getElementById("bId").dataset.touched = ""; set("bName", "Bulk Upscaled"); set("bAuthor", "Tester"); })()');
      const bsum = await ev('document.getElementById("bSummary").textContent');
      await ev('document.getElementById("bGo").click()');
      await until('!document.getElementById("bResult").hidden', 'build result bulk', 90000);
      const bulkPack = await waitDownload(/^tester\.bulk-upscaled-1\.0\.0\.sbpack$/);
      const vb = await ev('document.querySelector("#bResult .verdict").textContent');
      const valB = await P.validatePack(new Blob([fs.readFileSync(bulkPack)]), { game: 'sb' });
      const entB = valB.manifest ? valB.manifest.entries : [];
      const no2 = entriesSb.filter((e) => hasX4.has(e.hash) && !hasX2.has(e.hash)).length; // kept 4x, no 2x file
      step('pack from the bulk import: GREEN, every texture with 4x, 2x made from it',
        vb === 'GREEN' && valB.verdict === 'green' && entB.length === n && entB.every((e) => e.variants.x4) && entB.filter((e) => e.variants.x2).length === n - no2,
        { verdict: vb, node: valB.verdict, entries: entB.length, summary: bsum });
      await ev('document.getElementById("bCancel").click()');
      summary.packs.bulk = bulkPack;
    }

    // Line of Contact image with an atlas: atlas + tiles, game from the program file
    const at = SI.atlasXpr();
    const isoLoc = path.join(OUT, 'synthetic_loc.iso');
    fs.writeFileSync(isoLoc, SI.xiso({ 'default.xbe': SI.xbeStub(SI.TITLE.loc), media: { bin: { 'ATLAS.bin': SI.bin0([at.xpr]) } } }));
    await setFiles('#imgInput', [isoLoc]);
    await until('SBTS.app.state.game === "loc" && SBTS.app.state.games.loc.origin === "image" && document.querySelectorAll("#grid .card").length === 4', 'loc image grid');
    const gotLoc = JSON.parse(await ev('JSON.stringify(SBTS.app.state.games.loc.entries.map((e) => e.hash).sort())'));
    const wantLoc = Array.from(new Set([at.atlasHash].concat(at.tileHashes))).sort();
    await openCard(at.tileHashes[1]);
    const tmeta = await ev('document.getElementById("dSrc").textContent');
    await ev('document.getElementById("dClose").click()');
    step('LoC image: atlas and its tiles with the client IDs', JSON.stringify(gotLoc) === JSON.stringify(wantLoc) && /Tile 2,1 of atlas/.test(tmeta), { ids: gotLoc.length, detail: tmeta });
    // cancel while reading
    await ev('window.__slow = SBTS.extract.blobReader; SBTS.extract.blobReader = (b) => { const r = window.__slow(b); return { size: r.size, read: async (o, l) => { await new Promise((z) => setTimeout(z, 150)); return r.read(o, l); } }; }');
    await setFiles('#imgInput', [isoLoc]);
    await until('!document.getElementById("busyCancel").hidden', 'busy with cancel');
    await ev('document.getElementById("busyCancel").click()');
    await until('document.getElementById("busy").hidden', 'cancel done');
    const ctoast = await ev('document.getElementById("toast").textContent');
    await ev('SBTS.extract.blobReader = window.__slow');
    step('reading can be cancelled', /Cancelled/.test(ctoast), { toast: ctoast });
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
