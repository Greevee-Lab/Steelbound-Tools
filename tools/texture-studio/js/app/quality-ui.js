// SPDX-License-Identifier: GPL-3.0-or-later
// quality-ui.js - "Inspect…" for one texture (Compare with split slider and
// A/B, Tile 3×3 with seams and "Make seamless", Game view with mip levels and
// BC1/BC3 result, Quality checks) and the "Quality report" over many
// textures. Pixels only, no network.
(function () {
  'use strict';
  const NS = globalThis.SBTS;
  const { quality: Q, scale: SC, png: PNG } = NS;
  const U = NS.app.ui;
  const S = NS.app.state;
  const $ = (id) => document.getElementById(id);
  const el = U.el;
  const I = { e: null, slot: 'x4', orig: null, img: null, tab: 'compare', showA: false };

  function draw(cv, img) {
    cv.width = img.w; cv.height = img.h;
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(img.w, img.h);
    id.data.set(img.data);
    ctx.putImageData(id, 0, 0);
  }
  const vm = (slot) => U.vmeta(S.game, I.e.hash, slot);

  // ---------------------------------------------------------------- inspect
  async function open() {
    const e = U.curEntry();
    if (!e || e.cpu) return;
    I.e = e;
    const has4 = !!vm('x4'), has2 = !!vm('x2');
    I.slot = has4 ? 'x4' : 'x2';
    for (const o of $('iqSlot').options) o.disabled = !vm(o.value);
    $('iqSlot').value = I.slot;
    $('iqHash').textContent = e.hash;
    if (!$('inspectDlg').open) $('inspectDlg').showModal();
    if (!has2 && !has4) { $('iqMeta').textContent = 'no 2× / 4× image yet – the tile view shows the original'; I.slot = ''; }
    await load();
  }
  async function load() {
    I.orig = await U.origRGBA(I.e);
    I.img = I.slot ? await U.variantRGBA(S.game, I.e.hash, I.slot) : null;
    if (I.img) $('iqMeta').textContent = I.e.w + ' × ' + I.e.h + ' → ' + I.img.w + ' × ' + I.img.h + ' (' + I.slot + ')';
    $('itSrc').value = I.img ? $('itSrc').value : 'orig';
    for (const t of ['compare', 'game', 'quality']) $('iqTabs').querySelector('[data-tab=' + t + ']').disabled = !I.img;
    if (!I.img && I.tab !== 'tile') I.tab = 'tile';
    tab(I.tab);
  }
  function tab(t) {
    I.tab = t;
    for (const b of $('iqTabs').querySelectorAll('button')) b.classList.toggle('active', b.dataset.tab === t);
    for (const p of $('inspectDlg').querySelectorAll('.pane')) p.hidden = p.dataset.pane !== t;
    if (t === 'compare') renderCompare();
    else if (t === 'tile') renderTile();
    else if (t === 'game') renderGame();
    else renderQuality();
  }

  // Compare: original enlarged to the size of the new image (A) vs. new (B)
  function renderCompare() {
    if (!I.img) return;
    const o = I.orig, n = I.img;
    const f = n.w / o.w;
    const method = $('iqUp').value;
    const up = Number.isInteger(f) && n.h === o.h * f ? SC.upscale(o.data, o.w, o.h, f, method) : SC.resize(o.data, o.w, o.h, n.w, n.h, method);
    draw($('iqA'), { w: n.w, h: n.h, data: up });
    draw($('iqB'), n);
    zoomCompare();
    splitCompare();
  }
  function zoomCompare() {
    const v = $('iqView'), z = $('iqZoom').value;
    v.classList.toggle('dark', $('iqDark').checked);
    const w = $('iqB').width, h = $('iqB').height;
    let s = Number(z);
    if (z === 'fit') s = Math.min((v.clientWidth - 4) / w, (v.clientHeight - 4) / h) || 1;
    for (const cv of [$('iqA'), $('iqB')]) { cv.style.width = Math.round(w * s) + 'px'; cv.style.height = Math.round(h * s) + 'px'; }
  }
  function splitCompare() {
    const ab = $('iqMode').value === 'ab';
    $('iqSplit').hidden = ab;
    $('iqAB').hidden = !ab;
    $('iqLine').hidden = ab;
    const x = Number($('iqSplit').value);
    $('iqHint').textContent = ab ? 'A/B: the button switches between the original (A) and your image (B) at the same place.'
      : 'Left of the line: original (A), right: your image (B). Move the slider; zoom and scroll apply to both.';
    if (ab) {
      $('iqB').style.clipPath = 'none';
      $('iqB').style.visibility = I.showA ? 'hidden' : 'visible';
      $('iqAB').textContent = I.showA ? 'Showing: original (A) – click for mine (B)' : 'Showing: mine (B) – click for original (A)';
    } else {
      $('iqB').style.visibility = 'visible';
      $('iqB').style.clipPath = 'inset(0 0 0 ' + x + '%)';
      $('iqLine').style.left = x + '%';
    }
  }

  // Tile: 3×3 repeat, seam score, make seamless
  function renderTile() {
    const src = $('itSrc').value === 'orig' || !I.img ? I.orig : I.img;
    const t = Q.tile3x3(src.data, src.w, src.h, 2400);
    const cv = $('itCanvas');
    draw(cv, t);
    if ($('itLines').checked) {
      const ctx = cv.getContext('2d');
      ctx.strokeStyle = 'rgba(224,189,99,0.9)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1;
      for (const k of [1, 2]) {
        const x = Math.round(t.w * k / 3) + 0.5, y = Math.round(t.h * k / 3) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, t.h); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(t.w, y); ctx.stroke();
      }
    }
    // small tiles: enlarge by whole pixels to fill the view
    const v = cv.parentElement;
    const s = Math.max(1, Math.floor(Math.min((v.clientWidth - 4) / t.w, (v.clientHeight - 4) / t.h)) || 1);
    cv.style.width = (t.w * s) + 'px';
    cv.style.height = (t.h * s) + 'px';
    const sc = Q.seamScore(src.data, src.w, src.h);
    const lv = Q.seamLevel(sc);
    $('itScore').textContent = 'Seam: ' + sc.x.toFixed(2) + ' across, ' + sc.y.toFixed(2) + ' down (1 = seamless) – ' +
      (lv === 'green' ? 'tiles without a visible seam' : lv === 'yellow' ? 'a seam may show when tiled' : 'visible seam when tiled');
    $('itScore').dataset.level = lv;
    $('itMethod').disabled = !I.img;
  }
  async function makeSeamless(val) {
    if (!val || !I.img) return;
    const m = vm(I.slot);
    if (!confirm('Replace your ' + I.slot + ' image with a seamless version?')) { $('itMethod').value = ''; return; }
    U.busy('Making seamless…');
    await U.tick();
    try {
      let data, meta;
      if (val.startsWith('wrap:')) {
        const method = val.slice(5), f = I.img.w / I.orig.w;
        data = Q.seamlessWrap(I.orig.data, I.orig.w, I.orig.h, f, method);
        meta = { kind: 'mixed', derived: true, source: 'seamless: ' + method + ' (wrap)', fmt: m ? m.fmt : 'auto' };
      } else {
        data = Q.seamlessBlend(I.img.data, I.img.w, I.img.h);
        meta = Object.assign({}, m, { source: (m && m.source ? m.source + ', ' : '') + 'seamless edges', note: 'Edges blended for tiling.' });
      }
      await U.putVariant(S.game, I.e.hash, I.slot, data, I.img.w, I.img.h, meta);
      U.refreshCard(I.e.hash);
      U.updateStatus();
      U.renderDetail();
      $('itSrc').value = 'slot';
      await load();
      U.toast('Seamless ' + I.slot + ' image set (' + $('itScore').textContent.split(' – ')[0] + ').');
    } catch (er) { U.toast(U.errText(er), true); } finally { U.busy(false); $('itMethod').value = ''; }
  }

  // Game view: format result and mip levels (distance)
  function renderGame() {
    if (!I.img) return;
    const m = vm(I.slot);
    let fmt = $('igFmt').value;
    if (fmt === 'pack') fmt = U.fmtFor(m, $('bCompress').value || 'bc');
    const box = $('igMips');
    box.textContent = '';
    box.classList.toggle('dark', $('igDark').checked);
    const levels = Q.mipPreview(I.img.data, I.img.w, I.img.h, 6);
    for (const l of levels) {
      const d = Q.compressPreview(l.data, l.w, l.h, fmt);
      const cv = el('canvas');
      draw(cv, { w: l.w, h: l.h, data: d });
      const fit = Math.min(1, 512 / Math.max(l.w, l.h));
      cv.style.width = Math.round(l.w * fit) + 'px';
      cv.style.height = Math.round(l.h * fit) + 'px';
      box.append(el('figure', {}, [cv, el('figcaption', { text: (l.level ? 'mip ' + l.level + ' – ' : 'full size – ') + l.w + ' × ' + l.h + ' · ' + fmt })]));
    }
    const fi = Q.formatIssue(fmt, PNG.alphaKind(I.img.data));
    if (fi) box.append(el('p', { class: 'warn', text: fi.text }));
  }

  // Quality of this texture
  function check(e, orig, img, slot) {
    const m = U.vmeta(S.game, e.hash, slot);
    const res = Q.compare(orig.data, orig.w, orig.h, img.data, img.w, img.h);
    return { slot, compare: res, fmt: U.fmtFor(m, $('bCompress').value || 'bc'), alphaKind: m && m.alpha ? m.alpha : PNG.alphaKind(img.data) };
  }
  function issuesBox(issues) {
    const box = el('div', { class: 'qissues' });
    if (!issues.length) box.append(el('div', { class: 'green', text: 'No problems found.' }));
    for (const x of issues) box.append(el('div', { class: x.level, text: x.text }));
    return box;
  }
  function renderQuality() {
    if (!I.img) return;
    const r = check(I.e, I.orig, I.img, I.slot);
    const rep = Q.packReport([{ hash: I.e.hash, category: U.catOf(I.e), results: [r] }]).rows[0];
    const c = r.compare;
    const out = $('iqResult');
    out.textContent = '';
    out.append(el('p', {}, [el('span', { class: 'light ' + rep.level }), document.createTextNode(' ' + I.slot + ': ' + (rep.level === 'green' ? 'looks good' : rep.level === 'yellow' ? 'worth a look' : 'very likely wrong'))]),
      issuesBox(rep.issues));
    const rows = [['Factor', c.factorOk ? c.factor + '× exactly' : 'not exact'], ['Colour shift (max of R, G, B)', fmtN(c.colorShift)], ['Brightness shift', fmtN(c.lumaShift)],
      ['Histogram distance (0–2)', fmtN(c.histDist, 2)], ['Alpha difference', fmtN(c.alphaDiff)], ['Alpha shape overlap', c.alphaIoU === undefined || c.alphaIoU === null ? '–' : Math.round(c.alphaIoU * 100) + '%'],
      ['Halo / overshoot pixels', c.halo === undefined ? '–' : (c.halo * 100).toFixed(1) + '%'], ['Format in the pack', r.fmt]];
    out.append(el('table', { class: 'ov' }, rows.map(([k, v]) => el('tr', {}, [el('td', { text: k }), el('td', { text: String(v) })]))));
  }
  const fmtN = (v, d) => (typeof v === 'number' && isFinite(v) ? v.toFixed(d || 1) : '–');

  // ---------------------------------------------------------------- classic filters (detail view)
  const FX = {
    sharpen1: { run: (d, w, h) => NS.enhance.unsharp(d, w, h, 0.6, 1, 2), note: 'Sharpened (light).' },
    sharpen2: { run: (d, w, h) => NS.enhance.unsharp(d, w, h, 1.2, 1.2, 2), note: 'Sharpened (strong) – check Inspect… › Quality for halos.' },
    denoise1: { run: (d, w, h) => NS.enhance.denoise(d, w, h, 0.35), note: 'Noise reduced (light).' },
    denoise2: { run: (d, w, h) => NS.enhance.denoise(d, w, h, 0.7), note: 'Noise reduced (strong).' },
  };
  async function applyFx(slot, sel) {
    const fx = FX[sel.value];
    sel.value = '';
    const e = U.curEntry();
    if (!fx || !e || e.cpu) return;
    const m = U.vmeta(S.game, e.hash, slot);
    if (!m) { U.toast('Add a ' + slot + ' image first.', true); return; }
    U.busy('Filtering…');
    await U.tick();
    try {
      const v = await U.variantRGBA(S.game, e.hash, slot);
      await U.putVariant(S.game, e.hash, slot, fx.run(v.data, v.w, v.h), v.w, v.h, Object.assign({}, m, { note: fx.note }));
      U.refreshCard(e.hash);
      U.renderDetail();
    } catch (er) { U.toast(U.errText(er), true); } finally { U.busy(false); }
  }

  // ---------------------------------------------------------------- report
  let report = null;
  function reportEntries() {
    const g = U.G();
    const scope = $('qrScope').value;
    const list = scope === 'shown' ? S.filtered : scope === 'sel' ? Array.from(S.sel[S.game]).map((h) => g.byHash.get(h)).filter(Boolean) : g.entries;
    return list.filter((e) => e && !e.cpu && U.hasAny(S.game, e.hash));
  }
  async function runReport() {
    if (!U.G()) { U.toast('Open your game image (or a dump folder) first.', true); return; }
    const ents = reportEntries();
    const items = [];
    // like the bulk jobs: the dialog steps aside so the progress (with Cancel) is visible
    const dlg = $('qualityDlg');
    let stop = false;
    const cancel = () => { stop = true; };
    if (dlg.open) dlg.close();
    $('busyCancel').hidden = false;
    $('busyCancel').addEventListener('click', cancel);
    try {
      for (let i = 0; i < ents.length && !stop; i++) {
        const e = ents[i];
        U.busy('Checking ' + e.hash + ' (' + (i + 1) + '/' + ents.length + ')…', i / Math.max(1, ents.length));
        await U.tick();
        const orig = await U.origRGBA(e, false);
        const results = [];
        for (const slot of U.SLOTS) {
          if (!U.vmeta(S.game, e.hash, slot)) continue;
          const img = await U.variantRGBA(S.game, e.hash, slot);
          if (img) results.push(check(e, orig, img, slot));
        }
        items.push({ hash: e.hash, category: U.catOf(e), results });
      }
    } catch (er) { U.toast(U.errText(er), true); } finally {
      U.busy(false);
      $('busyCancel').hidden = true;
      $('busyCancel').removeEventListener('click', cancel);
      if (!dlg.open) dlg.showModal();
    }
    report = Q.packReport(items);
    report.cancelled = stop ? items.length + ' of ' + ents.length : '';
    renderReport();
  }
  function renderReport() {
    const list = $('qrList');
    list.textContent = '';
    if (!report) { $('qrSummary').textContent = ''; return; }
    const t = report.totals;
    $('qrSummary').textContent = (report.cancelled ? 'Cancelled after ' + report.cancelled + ' textures. ' : '') + report.rows.length + ' images checked: ' + t.red + ' red, ' + t.yellow + ' yellow, ' + t.green + ' green.' +
      (t.red || t.yellow ? ' Click a row to open the texture; Inspect… shows the details.' : '');
    const bad = $('qrFilter').value === 'bad';
    for (const r of report.rows) {
      if (bad && r.level === 'green') continue;
      const row = el('div', { class: 'qrow', role: 'listitem', 'data-hash': r.hash, 'data-level': r.level, title: 'Open this texture' }, [
        el('span', { class: 'light ' + r.level }), el('code', { text: r.hash }), el('span', { text: r.slot }), issuesBox(r.issues)]);
      row.addEventListener('click', () => { if (!U.openByHash(r.hash)) U.toast('This texture is not in the current game.', true); });
      list.append(row);
    }
  }

  function wire() {
    $('dInspect').addEventListener('click', open);
    for (const sel of document.querySelectorAll('#detail [data-fx]')) {
      const slot = sel.closest('.panel').dataset.slot;
      sel.addEventListener('change', () => applyFx(slot, sel));
    }
    $('iqClose').addEventListener('click', () => $('inspectDlg').close());
    $('iqSlot').addEventListener('change', () => { I.slot = $('iqSlot').value; load(); });
    for (const b of $('iqTabs').querySelectorAll('button')) b.addEventListener('click', () => tab(b.dataset.tab));
    $('iqMode').addEventListener('change', splitCompare);
    $('iqSplit').addEventListener('input', splitCompare);
    $('iqAB').addEventListener('click', () => { I.showA = !I.showA; splitCompare(); });
    $('iqZoom').addEventListener('change', zoomCompare);
    $('iqDark').addEventListener('change', zoomCompare);
    $('iqUp').addEventListener('change', renderCompare);
    $('itSrc').addEventListener('change', renderTile);
    $('itLines').addEventListener('change', renderTile);
    $('itMethod').addEventListener('change', () => makeSeamless($('itMethod').value));
    $('igFmt').addEventListener('change', renderGame);
    $('igDark').addEventListener('change', renderGame);
    $('btnQuality').addEventListener('click', () => {
      if (!U.G()) { U.toast('Open your game image (or a dump folder) first.', true); return; }
      renderReport();
      $('qualityDlg').showModal();
    });
    $('qrGo').addEventListener('click', runReport);
    $('qrFilter').addEventListener('change', renderReport);
    $('qrClose').addEventListener('click', () => $('qualityDlg').close());
  }
  wire();
  NS.qualityUi = { open, tab, runReport, report: () => report };
})();
