// SPDX-License-Identifier: GPL-3.0-or-later
// run-e2e-pro.js - end-to-end test of the 0.4.0 tools for big and good packs
// in a headless Chrome/Edge (no window, no focus change, DevTools protocol on
// the loopback interface only): split a pack into parts with a tiny size per
// part, every part green and all together without conflicts, GameBanana
// folder for all parts, a second version with changed/unchanged parts, the
// Guide and context help, the Quality report with built-in mistakes (alpha
// lost, colour shifted), Inspect (compare, tile, seamless, game view).
//
// usage: node tests/e2e/run-e2e-pro.js <out-folder>
//   CHROME=<path to chrome.exe or msedge.exe> to pick the browser.
//   STUDIO_PAGE=<path to start.html> to test another copy (release download).
// Writes the parts, screenshots and a summary JSON into <out-folder>.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { writeSyntheticDumps, pattern, fakeHash } = require('../synthetic.js');
const PNG = require('../../js/core/png.js');
const P = require('../../js/core/sbpack.js');
const Z = require('../../js/core/zip.js');
const SC = require('../../js/core/scale.js');

const OUT = path.resolve(process.argv[2] || '');
if (!process.argv[2]) { console.error('usage: node tests/e2e/run-e2e-pro.js <out-folder>'); process.exit(2); }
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
const blobOf = (file) => new Blob([fs.readFileSync(file)]);

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const dumps = path.join(OUT, 'dumps');
  await writeSyntheticDumps(dumps);
  // built-in mistake: the gauge (32x32 rings) upscaled 4x, but with a strong red cast
  {
    const o = pattern('rings', 32, 32, 3);
    const up = SC.upscale(o, 32, 32, 4, 'bicubic');
    for (let i = 0; i < up.length; i += 4) up[i] = Math.min(255, up[i] + 60);
    fs.writeFileSync(path.join(OUT, 'gauge_red_x4.png'), await PNG.encodePNG(up, 128, 128));
  }
  const dl = path.join(OUT, 'downloads');
  fs.mkdirSync(dl);
  const prof = path.join(OUT, 'profile');
  const browser = findBrowser();
  const proc = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + prof, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--mute-audio', '--window-size=1600,1000', '--allow-file-access-from-files', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  const summary = { browser: path.basename(browser), page: PAGE, pid: proc.pid, steps: [], errors: [] };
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
    const downloads = (re) => fs.readdirSync(dl).filter((x) => re.test(x) && !x.endsWith('.crdownload')).sort();
    const waitDownloads = async (re, n) => {
      for (let i = 0; i < 400; i++) {
        const f = downloads(re);
        if (f.length >= n && !fs.readdirSync(dl).some((x) => x.endsWith('.crdownload'))) { await sleep(300); return downloads(re).map((x) => path.join(dl, x)); }
        await sleep(100);
      }
      throw new Error('downloads ' + re + ': ' + downloads(re).length + '/' + n);
    };
    const select = (sel, v) => ev('(() => { const s = document.querySelector(' + JSON.stringify(sel) + '); s.value = ' + JSON.stringify(v) + '; s.dispatchEvent(new Event("change")); s.dispatchEvent(new Event("input")); })()');
    const setVal = (id, v) => ev('(() => { const s = document.getElementById("' + id + '"); s.value = ' + JSON.stringify(v) + '; s.dispatchEvent(new Event("input")); s.dispatchEvent(new Event("change")); })()');
    const H = (label) => fakeHash('sb:' + label);

    await until('!!(window.SBTS && SBTS.app && SBTS.partsUi && SBTS.guideUi && SBTS.qualityUi)', 'app start');
    step('page loads with parts, guide and quality modules (file://, CSP, no network)', true);

    // ---- guide from the start screen
    await ev('document.getElementById("wGuide").click()');
    await until('document.getElementById("guideDlg").open', 'guide');
    const g1 = await ev('JSON.stringify({ ch: document.getElementById("gBody").dataset.chapter, toc: document.querySelectorAll("#gToc button").length, h: document.querySelector("#gBody h2").textContent })');
    await shot('shot_guide.png');
    await ev('document.querySelector(\'#gToc button[data-chapter="parts"]\').click()');
    const g2 = await ev('document.getElementById("gBody").dataset.chapter');
    await ev('document.getElementById("gClose").click()');
    step('guide opens from the start screen, chapters switch', JSON.parse(g1).ch === 'first-pack' && JSON.parse(g1).toc >= 7 && g2 === 'parts', { g1: JSON.parse(g1), g2 });

    // ---- SB dump, sharp scale many (bicubic, 2x + 4x) as a quick start for every texture
    await setFiles('#dirInput', [path.join(dumps, 'dump')]);
    await until('document.getElementById("gameDlg").open', 'game question');
    await ev('document.getElementById("gSb").click()');
    await until('document.querySelectorAll("#grid .card").length > 0', 'grid');
    await ev('document.getElementById("btnBulkScale").click()');
    await until('document.getElementById("scaleDlg").open', 'scale dialog');
    await select('#kScope', 'shown');
    await select('#kMethod', 'bicubic');
    await ev('document.getElementById("kGo").click()');
    await until('!document.getElementById("kResult").hidden', 'scale result', 60000);
    await ev('document.getElementById("kClose").click()');
    const nImg = await ev('Object.keys(SBTS.app.state.vmeta).filter((k) => k.startsWith("sb:")).length');
    step('sharp scale many: 6 textures with 2x and 4x', nImg === 12, { images: nImg });

    // ---- context help from the bulk menu and the detail view
    await ev('document.getElementById("bulkMenu").open = true; document.querySelector("#bulkMenu .qhelp").click()');
    await until('document.getElementById("guideDlg").open', 'guide from bulk');
    const hb = await ev('JSON.stringify({ ch: document.getElementById("gBody").dataset.chapter, hit: (document.querySelector("#gBody h4.hit") || {}).id || "", menuOpen: document.getElementById("bulkMenu").open })');
    await ev('document.getElementById("gClose").click()');
    step('context help "?" in the Bulk menu opens upscale › external', JSON.parse(hb).ch === 'upscale' && JSON.parse(hb).hit === 'guide-external' && !JSON.parse(hb).menuOpen, JSON.parse(hb));

    // ---- built-in mistakes: HUD x4 made opaque (alpha lost), gauge x4 with a red cast
    const openCard = async (hash) => {
      await ev('document.querySelector(\'#grid .card[data-hash="' + hash + '"]\').click()');
      await until('document.getElementById("detail").open && document.getElementById("dHash").textContent === "' + hash + '"', 'detail ' + hash);
    };
    await openCard(H('hud-font'));
    await select('.panel[data-slot="x4"] [data-act=alpha]', 'drop');
    await until('SBTS.app.state.vmeta["sb:' + H('hud-font') + ':x4"].alpha === "none"', 'alpha dropped');
    await ev('document.querySelector(\'.panel[data-slot="x4"] .qhelp\').click()');
    await until('document.getElementById("guideDlg").open', 'guide from slot');
    const hs = await ev('JSON.stringify({ ch: document.getElementById("gBody").dataset.chapter, hit: (document.querySelector("#gBody h4.hit") || {}).id || "", detail: document.getElementById("detail").open })');
    await ev('document.getElementById("gClose").click()');
    step('context help "?" at a slot opens the guide on top of the detail view (Sharp scale)', JSON.parse(hs).ch === 'upscale' && JSON.parse(hs).hit === 'guide-sharp' && JSON.parse(hs).detail, JSON.parse(hs));
    await openCard(H('cockpit-gauge'));
    await ev('document.getElementById("slotInput").dataset.slot = "x4"');
    await ev('window.confirm = () => true');
    await setFiles('#slotInput', [path.join(OUT, 'gauge_red_x4.png')]);
    await until('SBTS.app.state.vmeta["sb:' + H('cockpit-gauge') + ':x4"].source === "imported"', 'gauge import');
    await ev('document.getElementById("dClose").click()');

    // ---- quality report
    await ev('document.getElementById("btnQuality").click()');
    await until('document.getElementById("qualityDlg").open', 'quality dialog');
    await select('#qrScope', 'all');
    // Cancel: the dialog steps aside for the progress, comes back with what was checked
    await ev('document.getElementById("qrGo").click(); document.getElementById("busyCancel").click()');
    await until('document.getElementById("qualityDlg").open && /Cancelled after/.test(document.getElementById("qrSummary").textContent)', 'quality cancel');
    const qc = await ev('JSON.stringify({ s: qrSummary.textContent, cancelHidden: busyCancel.hidden, busy: document.getElementById("busy").hidden })');
    step('quality report: progress with Cancel, partial result', /Cancelled after 1 of 6/.test(JSON.parse(qc).s) && JSON.parse(qc).cancelHidden && JSON.parse(qc).busy, JSON.parse(qc));
    await ev('document.getElementById("qrGo").click()');
    await until('document.getElementById("qualityDlg").open && !/Cancelled/.test(document.getElementById("qrSummary").textContent) && document.querySelectorAll("#qrList .qrow").length >= 12', 'quality full', 60000);
    await until('document.querySelectorAll("#qrList .qrow").length > 0', 'quality rows', 60000);
    const rep = JSON.parse(await ev('JSON.stringify(SBTS.qualityUi.report())'));
    const row = (h, s) => rep.rows.find((r) => r.hash === h && r.slot === s) || { issues: [] };
    const hudRow = row(H('hud-font'), 'x4'), gaugeRow = row(H('cockpit-gauge'), 'x4');
    const codes = (r) => r.issues.map((i) => i.code);
    const okRows = rep.rows.filter((r) => r.hash === H('cockpit-panel-a'));
    await shot('shot_quality_report.png');
    step('quality report: alpha lost (HUD 4x) red, colour shift (gauge 4x) red, plain bicubic ones not red',
      hudRow.level === 'red' && codes(hudRow).indexOf('alpha_lost') >= 0 && gaugeRow.level === 'red' && codes(gaugeRow).indexOf('color') >= 0 &&
      okRows.length === 2 && okRows.every((r) => r.level !== 'red') && rep.rows[0].level === 'red',
      { totals: rep.totals, hud: codes(hudRow), gauge: codes(gaugeRow), first: rep.rows[0].level });
    await select('#qrFilter', 'bad');
    const nBad = await ev('document.querySelectorAll("#qrList .qrow").length');
    await ev('document.querySelector(\'#qrList .qrow[data-hash="' + H('cockpit-gauge') + '"]\').click()');
    await until('document.getElementById("detail").open && document.getElementById("dHash").textContent === "' + H('cockpit-gauge') + '"', 'jump to texture');
    step('quality report: filter yellow/red, click jumps to the texture', nBad === rep.totals.red + rep.totals.yellow, { shown: nBad });

    // ---- inspect: compare, quality, game view
    await ev('document.getElementById("dInspect").click()');
    await until('document.getElementById("inspectDlg").open && document.getElementById("iqB").width === 128', 'inspect');
    await setVal('iqSplit', '30');
    const cmp = JSON.parse(await ev('JSON.stringify({ a: [iqA.width, iqA.height], b: [iqB.width, iqB.height], clip: iqB.style.clipPath, line: iqLine.style.left })'));
    await select('#iqMode', 'ab');
    await ev('document.getElementById("iqAB").click()');
    const ab = await ev('JSON.stringify({ vis: iqB.style.visibility, btn: iqAB.textContent })');
    await select('#iqZoom', '2');
    const zoom = await ev('[iqA.style.width, iqB.style.width].join(",")');
    await shot('shot_inspect_compare.png');
    step('inspect › compare: original enlarged vs. mine, split slider, A/B toggle, zoom coupled',
      cmp.a.join() === '128,128' && cmp.b.join() === '128,128' && /inset\(0(px)? 0(px)? 0(px)? 30%\)/.test(cmp.clip) && cmp.line === '30%' && /original \(A\)/.test(JSON.parse(ab).btn) &&
      JSON.parse(ab).vis === 'hidden' && zoom === '256px,256px', { cmp, ab: JSON.parse(ab), zoom });
    await ev('document.querySelector(\'#iqTabs [data-tab="quality"]\').click()');
    const qtext = await ev('document.getElementById("iqResult").textContent');
    step('inspect › quality: the colour shift is explained', /very likely wrong/.test(qtext) && /Colou?r/.test(qtext), { text: qtext.slice(0, 160) });
    await ev('document.querySelector(\'#iqTabs [data-tab="game"]\').click()');
    await select('#igFmt', 'BC1');
    const mips = await ev('Array.from(document.querySelectorAll("#igMips figcaption")).map((f) => f.textContent).join(" | ")');
    await shot('shot_inspect_game.png');
    step('inspect › game view: mip levels as BC1', /full size – 128 × 128 · BC1/.test(mips) && /mip 3 – 16 × 16/.test(mips), { mips });
    await ev('document.getElementById("iqClose").click()');

    // ---- tile preview + make seamless on the ground tile (noise: plain bicubic shows a seam)
    await ev('document.getElementById("dClose").click()');
    await openCard(H('ground-tile'));
    await ev('document.getElementById("dInspect").click()');
    await until('document.getElementById("inspectDlg").open', 'inspect ground');
    await ev('document.querySelector(\'#iqTabs [data-tab="tile"]\').click()');
    await select('#iqSlot', 'x4');
    await until('document.getElementById("itCanvas").width === 384', 'tile 3x3');
    const before = await ev('JSON.stringify({ t: itScore.textContent, l: itScore.dataset.level })');
    await shot('shot_tile_before.png');
    await select('#itMethod', 'wrap:bicubic');
    await until('/seamless: bicubic/.test(SBTS.app.state.vmeta["sb:' + H('ground-tile') + ':x4"].source)', 'seamless wrap', 20000);
    await sleep(300);
    const after = await ev('JSON.stringify({ t: itScore.textContent, l: itScore.dataset.level })');
    await shot('shot_tile_after.png');
    step('tile: 3×3 preview, seam of plain bicubic is visible, "Make seamless" (wrap) removes it',
      JSON.parse(before).l !== 'green' && JSON.parse(after).l === 'green', { before: JSON.parse(before), after: JSON.parse(after) });
    await select('#iqSlot', 'x2');
    await select('#itMethod', 'blend');
    await until('/seamless edges/.test(SBTS.app.state.vmeta["sb:' + H('ground-tile') + ':x2"].source || "")', 'seamless blend', 20000);
    await sleep(300);
    const blend = await ev('itScore.dataset.level');
    step('tile: "blend the edges" also makes the 2× image seamless', blend !== 'red', { level: blend, text: await ev('itScore.textContent') });
    await ev('document.getElementById("iqClose").click()');
    await ev('document.getElementById("dClose").click()');

    // ---- build in parts (tiny size per part)
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog');
    await setVal('bName', 'Synthetic Big');
    await setVal('bAuthor', 'Tester');
    await ev('(() => { const s = document.getElementById("bId"); s.value = "tester.synthetic-big"; s.dispatchEvent(new Event("input")); })()');
    await setVal('bVersion', '1.0.0');
    await select('#bScope', 'all');
    await select('#bCompress', 'bc');
    await ev('(() => { const c = document.getElementById("bSplit"); c.checked = true; c.dispatchEvent(new Event("change")); })()');
    await setVal('bSplitMb', '0.15');
    const est = await ev('document.getElementById("bParts").textContent');
    await ev('document.querySelector(\'#buildDlg .qhelp[data-guide="parts"]\').click()');
    await until('document.getElementById("guideDlg").open', 'guide from build');
    const hp = await ev('document.getElementById("gBody").dataset.chapter');
    await ev('document.getElementById("gClose").click()');
    step('build dialog: split estimate, "?" opens the parts chapter', /≈ \d+ parts of at most 0\.15 MB/.test(est) && hp === 'parts', { est: est.slice(0, 200), hp });
    await ev('document.getElementById("bGo").click()');
    await until('!!document.getElementById("bPartsTable")', 'parts built', 90000);
    const nParts = await ev('document.querySelectorAll("#bPartsTable tr[data-part]").length');
    const files1 = await waitDownloads(/^tester\.synthetic-big\.part\d+-1\.0\.0\.sbpack$/, nParts);
    await shot('shot_parts_built.png');
    const ui1 = await ev('JSON.stringify({ v: document.querySelector("#bResult .verdict").textContent, t: document.getElementById("bResult").textContent })');
    // independent check in node: every part green on its own, all together disjoint and complete
    const res1 = [];
    for (const f of files1) res1.push(await P.validatePack(blobOf(f), { game: 'sb' }));
    const ov = P.overlap(res1.map((r, i) => ({ label: path.basename(files1[i]), entries: r.entries })));
    const all = res1.flatMap((r) => r.entries.map((e) => e.hash));
    const want = Object.keys(await ev('JSON.stringify(SBTS.app.state.vmeta)').then(JSON.parse)).filter((k) => k.startsWith('sb:')).map((k) => k.split(':')[1]);
    const sizesOk = files1.every((f) => fs.statSync(f).size <= 150000);
    step('split: ' + nParts + ' parts, every part green and at most the size per part, together no conflicts, nothing lost or doubled',
      nParts >= 2 && files1.length === nParts && res1.every((r) => r.verdict === 'green') && ov.shared === 0 && all.length === new Set(all).size &&
      JSON.stringify(Array.from(new Set(want)).sort()) === JSON.stringify(all.slice().sort()) && sizesOk && JSON.parse(ui1).v === 'GREEN' && /no conflicts|none/.test(JSON.parse(ui1).t),
      { parts: nParts, sizes: files1.map((f) => fs.statSync(f).size), verdicts: res1.map((r) => r.verdict), shared: ov.shared, textures: all.length });
    const m1 = res1[0].manifest;
    step('part manifest: own id, same version, "Part 1 of n", all parts in the description',
      m1.id === 'tester.synthetic-big.part1' && m1.version === '1.0.0' && m1.name === 'Synthetic Big (Part 1 of ' + nParts + ')' &&
      res1.every((r) => r.manifest.version === '1.0.0') && new RegExp('tester\\.synthetic-big\\.part' + nParts).test(m1.description), { id: m1.id, name: m1.name, description: m1.description });
    fs.mkdirSync(path.join(OUT, 'parts-1.0.0'));
    for (const f of files1) fs.copyFileSync(f, path.join(OUT, 'parts-1.0.0', path.basename(f)));

    // ---- check packs dialog: all parts together
    await ev('document.getElementById("bCancel").click()');
    await ev('document.getElementById("btnCheck").click()');
    await setFiles('#cInput', files1);
    await until('document.querySelectorAll("#cResult .packres").length === ' + nParts, 'check parts');
    const chk = await ev('JSON.stringify({ v: Array.from(document.querySelectorAll("#cResult .packres .verdict")).map((x) => x.textContent), c: document.getElementById("cResult").textContent })');
    step('check packs: all parts green, "No conflicts"', JSON.parse(chk).v.every((x) => x === 'GREEN') && /No conflicts/.test(JSON.parse(chk).c), { verdicts: JSON.parse(chk).v });
    await ev('document.getElementById("cClose").click()');

    // ---- prepare all parts for GameBanana (download fallback instead of a folder picker)
    // menu path "Prepare a pack for GameBanana…": only one part -> asks for all parts
    await setFiles('#shareInput', [files1[1]]);
    await until('document.getElementById("shareDlg").open', 'share dialog one part');
    await ev('document.getElementById("sAiNo").click()');
    const one = await ev('JSON.stringify({ go: document.getElementById("sGo").disabled, t: document.getElementById("sChecks").textContent })');
    await ev('document.getElementById("sClose").click()');
    step('GameBanana with only one part chosen: "choose all parts", prepare blocked', JSON.parse(one).go && /Choose all \d+ parts/.test(JSON.parse(one).t), { text: JSON.parse(one).t.slice(0, 120) });
    // ... and all parts at once
    await setFiles('#shareInput', files1);
    await until('document.getElementById("shareDlg").open', 'share dialog parts');
    const sp = await ev('document.getElementById("sPack").textContent');
    // one page per part: a field per part, the same page twice is refused, the project remembers the pages
    const fields = await ev('JSON.stringify({ n: document.querySelectorAll("#sGbParts input[data-part]").length, one: document.getElementById("sGb").closest("label").hidden, box: document.getElementById("sGbParts").hidden })');
    await ev('document.getElementById("sAiNo").click()');
    await setVal('sGbPart1', 'gamebanana.com/mods/777');
    await setVal('sGbPart2', 'gamebanana.com/mods/777');
    const dupe = await ev('JSON.stringify({ go: document.getElementById("sGo").disabled, t: document.getElementById("sChecks").textContent })');
    await setVal('sGbPart2', 'https://www.gamebanana.com/mods/778/');
    const gbp = JSON.parse(await ev('JSON.stringify(SBTS.app.ui.projects())'));
    const gpr = gbp['tester.synthetic-big'] || {};
    step('parts share: one page field per part (not one page), the same page twice is refused, pages stored for the pack project',
      JSON.parse(fields).n === nParts && JSON.parse(fields).one && !JSON.parse(fields).box && JSON.parse(dupe).go && /same page/.test(JSON.parse(dupe).t) &&
      JSON.stringify(gpr.gbParts) === JSON.stringify({ 1: 'https://gamebanana.com/mods/777', 2: 'https://gamebanana.com/mods/778' }) &&
      !Object.keys(gbp).some((k) => /\.part\d+$/.test(k)), { fields: JSON.parse(fields), dupe: JSON.parse(dupe).t.slice(0, 160), gbParts: gpr.gbParts, projects: Object.keys(gbp) });
    await ev('window.showDirectoryPicker = undefined; document.getElementById("sGo").click()');
    const [bundle] = await waitDownloads(/^tester\.synthetic-big-1\.0\.0-gamebanana\.zip$/, 1);
    await until('!document.getElementById("sResult").hidden', 'share result');
    await shot('shot_share_parts.png');
    {
      const zr = await new Z.ZipReader(blobOf(bundle)).open();
      const f = 'tester.synthetic-big-1.0.0-gamebanana/';
      const names = zr.entries.map((e) => e.name);
      const zips = names.filter((n) => /\.zip$/.test(n));
      let zipsOk = zips.length === nParts;
      for (const z of zips) {
        const data = await zr.read(z);
        const up = await new Z.ZipReader(new Blob([data])).open();
        const readme = new TextDecoder().decode(await up.read('README.txt'));
        const inner = up.entries.find((e) => /\.sbpack$/.test(e.name));
        const v = await P.validatePack(new Blob([await up.read(inner.name)]), { game: 'sb' });
        zipsOk = zipsOk && data.length <= 150000 && v.verdict === 'green' && /Install ALL parts/.test(readme) && (readme.match(/Part \d+ of \d+:/g) || []).length === nParts;
      }
      const descs = [];
      for (let no = 1; no <= nParts; no++) descs.push(names.indexOf(f + 'description_part' + no + '_en.txt') >= 0 ? new TextDecoder().decode(await zr.read(f + 'description_part' + no + '_en.txt')) : '');
      const cl = new TextDecoder().decode(await zr.read(f + 'checklist.txt'));
      fs.writeFileSync(path.join(OUT, 'parts_description_part2_en.txt'), descs[1]);
      fs.writeFileSync(path.join(OUT, 'parts_checklist.txt'), cl);
      const linked = descs.every((d, i) => /Install all parts/.test(d) && /this page/.test(d) && (i === 0 || /mods\/777/.test(d)) && (i === 1 || /mods\/778/.test(d)));
      step('GameBanana for all parts: one page per part – upload zip per part (README lists all parts), one description per part linking the others, checklist (own page, only the current file)',
        /parts of tester\.synthetic-big 1\.0\.0/.test(sp) && zipsOk && linked && /OWN GameBanana page/.test(cl) && /only the current file/.test(cl) &&
        /Open its page https:\/\/gamebanana\.com\/mods\/777/.test(cl) && /Open its page https:\/\/gamebanana\.com\/mods\/778/.test(cl) &&
        (cl.match(/\[ \] New page/g) || []).length === nParts - 2,
        { files: names.map((n) => n.slice(f.length)), sPack: sp, linked });
    }
    await ev('document.getElementById("sClose").click()');

    // ---- version 1.1.0: one texture changes, the others stay -> only its part changed
    await openCard(H('menu-frame'));
    await select('.panel[data-slot="x4"] [data-act=scale]', 'nearest');
    await until('/nearest/.test(SBTS.app.state.vmeta["sb:' + H('menu-frame') + ':x4"].source)', 'menu rescale');
    await ev('document.getElementById("dClose").click()');
    // the dialog forgets the tick; the pack project brings the split back
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open', 'build dialog (untick split)');
    await ev('(() => { const c = document.getElementById("bSplit"); c.checked = false; c.dispatchEvent(new Event("change")); })()');
    await setVal('bSplitMb', '1400');
    await ev('document.getElementById("bCancel").click()');
    await ev('document.getElementById("btnBuild").click()');
    await until('document.getElementById("buildDlg").open && document.getElementById("bSplit").checked', 'build dialog v2: split from the project');
    const proj = await ev('JSON.stringify({ p: document.getElementById("bProject").value, split: document.getElementById("bSplit").checked, mb: document.getElementById("bSplitMb").value, ' +
      'pages: Array.from(document.querySelectorAll("#bGbParts input[data-part]")).map((i) => i.value), one: document.getElementById("bGb").closest("label").hidden })');
    await ev('document.getElementById("bVerMinor").click()');
    const ver = await ev('document.getElementById("bVersion").value');
    const est2 = await ev('document.getElementById("bParts").textContent');
    await ev('document.getElementById("bGo").click()');
    await until('!!document.getElementById("bPartsTable")', 'parts v2', 90000);
    const files2 = await waitDownloads(/^tester\.synthetic-big\.part\d+-1\.1\.0\.sbpack$/, nParts);
    const states = JSON.parse(await ev('JSON.stringify(Array.from(document.querySelectorAll("#bPartsTable tr[data-part]")).map((r) => r.children[5].textContent))'));
    const res2 = [];
    for (const f of files2) res2.push(await P.validatePack(blobOf(f), { game: 'sb' }));
    const byPart = (res) => Object.fromEntries(res.map((r) => [r.manifest.id, r.entries.map((e) => e.hash).sort().join()]));
    const sameAssign = JSON.stringify(byPart(res1)) === JSON.stringify(byPart(res2));
    const menuPart = res2.findIndex((r) => r.entries.some((e) => e.hash === H('menu-frame')));
    await shot('shot_parts_v2.png');
    const links2 = res2.map((r) => (r.manifest.links ? r.manifest.links.gamebanana : '') || '');
    step('version 1.1.0: project remembers the split and the page of each part, every part carries its own page, textures stay in their parts, only the part with the changed texture is "changed"',
      JSON.parse(proj).p === 'tester.synthetic-big' && JSON.parse(proj).split && JSON.parse(proj).mb === "0.15" && ver === '1.1.0' && sameAssign && /stay in their part/.test(est2) &&
      JSON.parse(proj).one && JSON.parse(proj).pages.length === nParts && JSON.parse(proj).pages[0] === 'https://gamebanana.com/mods/777' &&
      links2[0] === 'https://gamebanana.com/mods/777' && links2[1] === 'https://gamebanana.com/mods/778' && links2.slice(2).every((l) => l === '') && res2.every((r) => r.verdict === 'green') &&
      states.filter((s) => /^changed/.test(s)).length === 1 && /^changed/.test(states[menuPart]) && states.filter((s) => /^unchanged \(since 1\.0\.0\)/.test(s)).length === nParts - 1,
      { proj: JSON.parse(proj), ver, states, links2, menuPart: menuPart + 1, est2: est2.slice(-120) });
    fs.mkdirSync(path.join(OUT, 'parts-1.1.0'));
    for (const f of files2) fs.copyFileSync(f, path.join(OUT, 'parts-1.1.0', path.basename(f)));
    await ev('document.getElementById("bShareParts").click()');
    await until('document.getElementById("shareDlg").open', 'share v2');
    await ev('document.getElementById("sAiNo").click()');
    await ev('window.showDirectoryPicker = undefined; document.getElementById("sGo").click()');
    const [bundle2] = await waitDownloads(/^tester\.synthetic-big-1\.1\.0-gamebanana\.zip$/, 1);
    {
      const zr = await new Z.ZipReader(blobOf(bundle2)).open();
      const cl = new TextDecoder().decode(await zr.read('tester.synthetic-big-1.1.0-gamebanana/checklist.txt'));
      fs.writeFileSync(path.join(OUT, 'parts_checklist_1.1.0.txt'), cl);
      step('checklist 1.1.0: changed part to replace on its page, unchanged parts keep their file',
        (cl.match(/changed – replace/g) || []).length === 1 && (cl.match(/unchanged since 1\.0\.0/g) || []).length === nParts - 1 &&
        (cl.match(/Nothing to upload/g) || []).length === Math.min(2, nParts) - (menuPart < 2 ? 1 : 0), { checklist: cl.split('\n').filter((l) => /\.zip/.test(l)) });
    }
    await ev('document.getElementById("sClose").click()');
    summary.parts = { v1: files1.map((f) => path.relative(OUT, path.join(OUT, 'parts-1.0.0', path.basename(f)))), v2: files2.map((f) => path.join('parts-1.1.0', path.basename(f))) };
  } catch (e) {
    let ctx = '';
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: 'JSON.stringify({toast: document.getElementById("toast").textContent, game: SBTS.app.state.game})', returnByValue: true });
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
