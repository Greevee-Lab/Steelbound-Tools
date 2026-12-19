// SPDX-License-Identifier: GPL-3.0-or-later
// parts-ui.js - "Split into parts" in the build dialog, the result table of
// all parts and "Prepare for GameBanana" for all parts. Offline only: files
// are downloaded or written into a folder the player picks.
(function () {
  'use strict';
  const NS = globalThis.SBTS;
  const { sbpack: P, share: SH, parts: PT, store: ST } = NS;
  const U = NS.app.ui;
  const S = NS.app.state;
  const $ = (id) => document.getElementById(id);
  const el = U.el;
  const fmtMB = PT.fmtMB;
  let last = null; // last build: {meta, r}

  function limitMb() {
    const v = Number($('bSplitMb').value);
    return v >= PT.MIN_LIMIT_MB ? v : PT.DEFAULT_LIMIT_MB;
  }
  function previous(id, version) { return PT.previousParts(U.projects()[id], version); }

  // ---------------------------------------------------------------- pages per part
  // Every part has its own GameBanana page (the launcher 0.10.0 checks one page
  // per installed pack for updates). One field per part in the build dialog
  // (when split) and in the share dialog for parts; remembered per pack project.
  const projectPages = (id) => (U.projects()[id] || {}).gbParts || {};
  function readPages(box) {
    const out = {};
    for (const inp of box.querySelectorAll('input[data-part]')) out[inp.dataset.part] = inp.value;
    return out;
  }
  // (Re)builds the fields when the number of parts or the pack changes; typed
  // values of the same pack stay. values: {no: url} for a fresh pack.
  function pageFields(box, n, key, values, onInput) {
    const same = box.dataset.key === key;
    if (same && box.querySelectorAll('input[data-part]').length === n) return;
    const keep = same ? readPages(box) : {};
    box.textContent = '';
    box.dataset.key = key;
    box.append(el('p', { class: 'muted', text: 'Every part gets its own GameBanana page. After the first upload paste the address of each page here (one per part); each part then carries its own page and every page description links the others.' }));
    for (let no = 1; no <= n; no++) {
      const inp = el('input', { id: box.id.replace(/s$/, '') + no, 'data-part': String(no), maxlength: '80', placeholder: 'https://gamebanana.com/mods/…' });
      inp.value = keep[no] !== undefined ? keep[no] : (values[no] || '');
      if (onInput) inp.addEventListener('input', onInput);
      box.append(el('label', { for: inp.id, text: 'Part ' + no + ' page' }), inp);
    }
  }

  // Items of the build dialog with their sizes (no pixels are read).
  function planItems() {
    const mode = $('bCompress').value || 'bc';
    return U.scopeItems().map((e) => {
      const variants = {};
      for (const slot of U.SLOTS) {
        const m = U.vmeta(S.game, e.hash, slot);
        if (m) variants[slot] = { w: m.w, h: m.h, fmt: U.fmtFor(m, mode) };
      }
      return { hash: e.hash, category: U.catOf(e), variants };
    });
  }

  // Estimate in the build dialog (updated with every change of the form).
  function summary() {
    const box = $('bParts');
    if (!box) return;
    const on = $('bSplit').checked;
    $('bSplitMb').disabled = !on;
    box.hidden = !on;
    $('bGb').closest('label').hidden = on; // parts: one page per part (below)
    $('bGbParts').hidden = true;
    if (!on || !U.G()) return;
    box.textContent = '';
    const id = $('bId').value.trim();
    const bad = PT.checkBaseId(id);
    if (id && bad) { box.append(el('span', { class: 'warn', text: bad })); return; }
    try {
      const its = planItems();
      if (!its.length) { box.textContent = 'No textures to split.'; return; }
      const prev = previous(id, $('bVersion').value.trim());
      const plan = PT.planParts(its.map((it) => ({ hash: it.hash, category: it.category, bytes: PT.itemBytes(it) })), { limit: PT.limitBytes(limitMb()), prev });
      const n = plan.parts.length;
      if (!bad) {
        pageFields($('bGbParts'), n, id, projectPages(id), null);
        $('bGbParts').hidden = false;
      }
      box.append(el('b', { text: '≈ ' + n + (n === 1 ? ' part' : ' parts') + ' of at most ' + fmtMB(PT.limitBytes(limitMb())) + ': ' }));
      box.append(document.createTextNode(plan.parts.map((p) => 'Part ' + p.no + ' – ' + PT.catList(p.cats) + ' (' + p.hashes.length + ', ≈ ' + fmtMB(p.bytes) + ')').join(' · ')));
      if (prev) box.append(el('div', { class: 'muted', text: plan.kept + ' textures stay in their part from ' + (U.projects()[id].parts.version || 'the last build') + ', ' + plan.added + ' new' + (plan.moved ? ', ' + plan.moved + ' moved (a part got too big)' : '') + '.' }));
      if (plan.renumbered) box.append(el('div', { class: 'warn', text: 'A part became empty: the parts after it get new numbers (new ids). Players must remove the old parts.' }));
      if (n > PT.MANY_PARTS) box.append(el('div', { class: 'warn', text: 'Each part takes one of the ' + PT.LAUNCHER_MAX_PACKS + ' pack places in the launcher – a larger size per part makes fewer parts.' }));
    } catch (er) { box.append(el('span', { class: 'warn', text: U.errText(er) })); }
  }

  async function build(meta, items, ctx) {
    const bad = PT.checkBaseId(meta.id);
    if (bad) { U.toast(bad, true); return; }
    const mb = limitMb();
    const prev = previous(meta.id, meta.version);
    const pg = PT.normPages($('bGbParts').hidden ? projectPages(meta.id) : readPages($('bGbParts')));
    if (pg.errors.length) { U.toast(pg.errors.join(' '), true); return; }
    let r;
    try {
      U.busy('Building parts…', 0);
      r = await PT.buildParts(meta, items, { limitMb: mb, game: S.game, prev, pages: pg.pages, yieldFn: U.tick,
        onProgress: (d, t, what) => U.busy('Encoding ' + what + ' (' + d + '/' + t + ')…', d / t) });
    } catch (er) { U.busy(false); U.toast('Build failed: ' + U.errText(er), true); return; }
    U.busy(false);
    const date = new Date().toISOString().slice(0, 10);
    // recordBuild writes a fresh project record: compute the parts first (they compare with the last version)
    const parts = PT.recordParts(U.projects(), meta, mb, r.plan, r.parts, date)[meta.id].parts;
    const pr = SH.recordBuild(U.projects(), meta, ctx.gbUrl, date);
    const gbParts = {};
    for (const p of r.parts) if (pg.pages[p.no]) gbParts[p.no] = pg.pages[p.no];
    pr[meta.id] = Object.assign({}, pr[meta.id], { parts, gbParts });
    ST.Prefs.set('projects', pr);
    ST.Prefs.set('splitMb', mb);
    U.fillProjects(meta.id, true);
    last = { meta, r };
    for (const p of r.parts) U.download(p.blob, fileOf(p));
    showResult(r, ctx);
  }
  const fileOf = (p) => p.meta.id + '-' + p.meta.version + '.sbpack';

  function showResult(r, ctx) {
    const box = $('bResult');
    box.textContent = '';
    box.hidden = false;
    const v = r.verdict;
    box.append(el('p', {}, [el('span', { class: 'verdict ' + v, text: v.toUpperCase() }),
      document.createTextNode(' ' + r.parts.length + ' parts built. ' + (v === 'green' ? 'Every part passes the launcher\'s checks on its own; together they have no conflicts.'
        : v === 'yellow' ? 'The parts load, with warnings.' : 'At least one part would be rejected, or parts overlap.'))]));
    const t = el('table', { class: 'ov', id: 'bPartsTable' }, [el('tr', {}, ['Part', 'Pack id', 'Textures', 'Size', 'Check', 'Since last version', ''].map((h) => el('th', { text: h })))]);
    const diff = new Map(r.diff.parts.map((d) => [d.no, d]));
    for (const p of r.parts) {
      const d = diff.get(p.no) || {};
      const st = d.state === 'unchanged' ? 'unchanged' + (d.since ? ' (since ' + d.since + ')' : '') : d.state === 'changed' ? 'changed – upload again' : 'new';
      t.append(el('tr', { 'data-part': String(p.no) }, [
        el('td', { text: String(p.no) }), el('td', { text: p.meta.id }), el('td', { text: String(p.count) }), el('td', { text: fmtMB(p.blob.size) }),
        el('td', {}, [el('span', { class: 'verdict ' + p.res.verdict, text: p.res.verdict.toUpperCase() })]),
        el('td', { class: d.state === 'unchanged' ? 'muted' : '', text: st }),
        el('td', {}, [el('button', { text: 'Download', onclick: () => U.download(p.blob, fileOf(p)) })]),
      ]));
    }
    box.append(t);
    if (r.diff.removed.length) box.append(el('p', { class: 'warn', text: 'Part ' + r.diff.removed.join(', ') + ' of the last version is gone (its textures moved or were removed). Remove its old file on GameBanana.' }));
    box.append(el('p', { class: 'muted', text: 'Conflicts between the parts: ' + (r.overlap.shared ? r.overlap.shared + ' textures in more than one part' : 'none – every texture is in exactly one part') + '.' }));
    for (const p of r.parts) {
      if (!p.res.findings.length) continue;
      const f = el('div', { class: 'findings' });
      for (const x of p.res.findings) f.append(el('div', { class: x.level, text: 'Part ' + p.no + ': ' + P.findingText(x) }));
      box.append(f);
    }
    if (ctx && ctx.hud) box.append(el('p', { class: 'warn hudhint', text: 'Hint: ' + ctx.hud + ' HUD/text texture(s) use BC1 with transparency. Use BC3 for HUD/text.' }));
    box.append(el('p', { class: 'muted', text: 'The browser saves one file per part; if it asks whether this page may download several files, allow it (or use the Download buttons). ' +
      'Install: Steelbound launcher › Packs › "+ Add pack…" for every part (or drop all files onto the launcher), then choose texture detail 2× or 4×.' }));
    box.append(el('p', { class: 'row' }, [
      el('button', { text: 'Download all parts again', onclick: () => { for (const p of r.parts) U.download(p.blob, fileOf(p)); } }),
      v === 'red' ? null : el('button', { id: 'bShareParts', class: 'primary', text: 'Prepare all parts for GameBanana…', onclick: () => openShareParts(r.parts.map((p) => ({ blob: p.blob, name: fileOf(p) }))) }),
    ]));
  }

  // ---------------------------------------------------------------- share
  // "Prepare a pack for GameBanana…": one ordinary pack goes to the normal dialog,
  // parts (one or several files) to the dialog for all parts.
  async function openShareFiles(files) {
    if (files.length === 1) {
      let m = null;
      try { m = (await P.validatePack(files[0], {})).manifest; } catch (er) { m = null; }
      if (!m || !PT.partNo(m.id)) { U.openShare(files[0], files[0].name); return; }
    }
    await openShareParts(files.map((f) => ({ blob: f, name: f.name })));
  }
  async function openShareParts(list) {
    U.busy('Checking parts…');
    const parts = [];
    try {
      for (const it of list) {
        const res = await P.validatePack(it.blob, {});
        if (!res.manifest) throw new Error(it.name + ' is not a valid pack');
        parts.push({ blob: it.blob, name: it.name, res, m: res.manifest, fp: await PT.fingerprint(res.entries, res.manifest) });
      }
    } catch (er) { U.busy(false); U.toast(U.errText(er), true); return; }
    U.busy(false);
    parts.sort((a, b) => PT.partNo(a.m.id) - PT.partNo(b.m.id));
    const m = parts[0].m;
    const game = m.game && m.game.family === 'line-of-contact' ? 'loc' : 'sb';
    const id = PT.baseId(m.id);
    S.share = { parts, m, game, id, res: parts[0].res, blob: parts[0].blob, name: parts.map((p) => p.name).join(', ') };
    // pages: the pack project's, else what the parts carry
    const values = Object.assign({}, ...parts.map((p) => (p.m.links && typeof p.m.links.gamebanana === 'string' ? { [PT.partNo(p.m.id)]: p.m.links.gamebanana } : {})), projectPages(id));
    $('sGb').value = '';
    $('sGb').closest('label').hidden = true;
    $('sGbParts').dataset.key = '';
    pageFields($('sGbParts'), parts.length, id + '@' + parts.length, values, () => {
      const pages = readPages($('sGbParts'));
      ST.Prefs.set('projects', PT.setProjectPages(U.projects(), id, pages));
      renderShareChecks();
    });
    $('sGbParts').hidden = false;
    $('sCredits').value = ST.Prefs.get('credits', {})[id] || m.author || '';
    $('sSubmit').value = ST.Prefs.get('gbSubmit.' + game, SH.GB_SUBMIT_DEFAULT[game]) || '';
    for (const r of document.querySelectorAll('input[name=sAi]')) r.checked = false;
    const size = parts.reduce((s, p) => s + p.blob.size, 0);
    $('sPack').textContent = parts.length + ' parts of ' + id + ' ' + m.version + ' · ' + U.GAME_NAME[game] + ' · ' +
      parts.reduce((s, p) => s + p.res.entries.length, 0) + ' textures · ' + fmtMB(size) + ' · checks ' + parts.map((p) => p.res.verdict.toUpperCase()).join(', ');
    $('sResult').hidden = true;
    $('sResult').textContent = '';
    renderShareChecks();
    if ($('buildDlg').open) $('buildDlg').close();
    $('shareDlg').showModal();
  }
  // Which parts changed since the last version (from the pack project).
  function changes(sh) {
    const pp = (U.projects()[sh.id] || {}).parts;
    const out = {};
    if (!pp || pp.version !== sh.m.version) return { changes: out, removed: [] };
    for (const p of sh.parts) {
      const rec = (pp.list || []).find((x) => x.id === p.m.id);
      if (rec && rec.fp === p.fp) out[PT.partNo(p.m.id)] = { state: rec.state, since: rec.since };
    }
    return { changes: out, removed: pp.removed || [] };
  }
  function shareLimit() {
    const pp = (U.projects()[S.share.id] || {}).parts;
    return PT.limitBytes(pp && pp.limitMb ? pp.limitMb : ST.Prefs.get('splitMb', PT.DEFAULT_LIMIT_MB));
  }
  function shareInput() {
    return Object.assign(U.shareInput(), { gb: '', pages: readPages($('sGbParts')) });
  }
  function renderShareChecks() {
    const sh = S.share;
    const inp = shareInput();
    const pg = PT.normPages(inp.pages);
    const errors = [], warnings = [];
    const n = sh.parts.length;
    if (sh.parts.some((p) => PT.baseId(p.m.id) !== sh.id)) errors.push('The files belong to different packs.');
    const want = PT.partCount(sh.m) || n;
    if (n !== want || sh.parts.some((p, i) => PT.partNo(p.m.id) !== i + 1)) errors.push('Choose all ' + want + ' parts of the pack at once (part 1 to ' + want + ').');
    if (sh.parts.some((p) => p.m.version !== sh.m.version)) errors.push('All parts must have the same version.');
    const ov = P.overlap(sh.parts.map((p) => ({ label: p.m.id, entries: p.res.entries })));
    if (ov.shared) errors.push(ov.shared + ' texture(s) are in more than one part.');
    for (const e of pg.errors) errors.push(e);
    for (const p of sh.parts) {
      const no = PT.partNo(p.m.id);
      const chk = SH.shareCheck(p.m, p.res.verdict, SH.packStats(p.m, p.res.entries, p.blob.size), Object.assign({}, inp, { pages: undefined, gb: pg.pages[no] || '' }));
      for (const e of chk.errors) if (errors.indexOf(e) < 0) errors.push(e);
      for (const w of chk.warnings) {
        const t = /^The pack (carries|does not carry)/.test(w) ? 'Part ' + no + ': ' + w : w;
        if (warnings.indexOf(t) < 0) warnings.push(t);
      }
    }
    const sbe = SH.normSubmitUrl($('sSubmit').value).error;
    if (sbe) errors.push(sbe);
    const box = $('sChecks');
    box.textContent = '';
    const f = el('div', { class: 'findings' });
    for (const e of errors) f.append(el('div', { class: 'red', text: e }));
    for (const w of warnings) f.append(el('div', { class: 'yellow', text: w }));
    if (errors.length || warnings.length) box.append(f);
    const ch = changes(sh).changes;
    box.append(el('p', { class: 'muted', text: 'One GameBanana page per part: one upload zip (each at most ' + fmtMB(shareLimit()) + ') and one description per part, one checklist. ' +
      (Object.keys(ch).length ? 'Unchanged since the last version: ' + (Object.keys(ch).filter((k) => ch[k].state === 'unchanged').map((k) => 'part ' + k).join(', ') || 'none') + '.' : '') }));
    const sub = inp.submitUrl;
    box.append(el('p', { id: 'sSubmitInfo' }, sub ? [document.createTextNode('Submission page: '), U.extLink(sub, 'Open GameBanana in the browser')]
      : [document.createTextNode(U.GAME_NAME[sh.game] + ' has no GameBanana game page yet. When the community has made one, paste its submission address above.')]));
    const known = Object.keys(pg.pages).map(Number).sort((a, b) => a - b);
    if (known.length) {
      const pl = el('p', {}, [document.createTextNode('Your pages: ')]);
      known.forEach((no, i) => pl.append(document.createTextNode((i ? ', ' : '') + 'part ' + no + ' '), U.extLink(pg.pages[no], pg.pages[no])));
      box.append(pl);
    }
    $('sGo').disabled = errors.length > 0;
  }
  async function doShare() {
    const sh = S.share;
    const inp = Object.assign(shareInput(), { year: new Date().getFullYear() });
    const ch = changes(sh);
    let r;
    try {
      U.busy('Preparing GameBanana files for ' + sh.parts.length + ' parts…');
      r = await PT.prepareGameBananaParts(sh.parts.map((p) => ({ blob: p.blob, name: p.name })), inp,
        { limit: shareLimit(), changes: ch.changes, removed: ch.removed, yieldFn: U.tick });
    } catch (er) { U.busy(false); U.toast('Could not prepare: ' + U.errText(er), true); return; }
    U.busy(false);
    if (!r.ok) { U.toast(r.errors.join(' '), true); return; }
    let where = '';
    if (window.showDirectoryPicker) {
      try {
        const root = await window.showDirectoryPicker({ id: 'sbts-share', mode: 'readwrite' });
        U.busy('Writing files…');
        await U.writeFolder(root, r.folder, r.files);
        where = 'Saved in ' + root.name + '/' + r.folder + '.';
      } catch (er) {
        if (er && er.name === 'AbortError') { U.busy(false); return; }
        where = '';
      } finally { U.busy(false); }
    }
    if (!where) {
      const name = r.folder + '.zip';
      U.download(await SH.bundleZip(r.folder, r.files), name);
      where = 'Downloaded ' + name + '. Unpack it and upload the ' + r.parts.length + ' inner part zips.';
    }
    const checklist = new TextDecoder().decode(r.files.find((x) => x.path === 'checklist.txt').data);
    const out = $('sResult');
    out.textContent = '';
    out.append(el('h3', { text: 'Ready to upload: ' + r.parts.length + ' parts' }),
      el('p', { text: where }),
      el('p', { class: 'muted', text: 'Files: ' + r.files.map((x) => x.path).join(', ') + (r.previews ? '' : ' (no preview images: add your own in-game screenshots)') }),
      el('pre', { class: 'checklist', text: checklist }));
    out.hidden = false;
    U.toast('GameBanana files for ' + r.parts.length + ' parts prepared.');
  }

  function wire() {
    $('bSplitMb').value = String(ST.Prefs.get('splitMb', PT.DEFAULT_LIMIT_MB));
    // the split follows the pack project: when the build dialog opens and when
    // another project is picked, its parts setting (or none) is restored
    const fromProject = () => {
      const pp = (U.projects()[$('bId').value.trim()] || {}).parts;
      $('bSplit').checked = !!pp;
      $('bSplitMb').value = String(pp && pp.limitMb ? pp.limitMb : ST.Prefs.get('splitMb', PT.DEFAULT_LIMIT_MB));
      $('bGbParts').dataset.key = ''; // page fields again from the pack project
      summary();
    };
    new MutationObserver(() => { if ($('buildDlg').open) fromProject(); })
      .observe($('buildDlg'), { attributes: true, attributeFilter: ['open'] });
    new MutationObserver(() => {
      if (!$('shareDlg').open || (S.share && S.share.parts)) return;
      $('sGb').closest('label').hidden = false;
      $('sGbParts').hidden = true;
    }).observe($('shareDlg'), { attributes: true, attributeFilter: ['open'] });
    $('bProject').addEventListener('change', fromProject); // after app.js has filled id and version
    $('bSplit').addEventListener('change', summary);
    for (const id of ['bSplitMb', 'bId', 'bVersion']) $(id).addEventListener('input', summary);
    for (const id of ['bCompress', 'bScope']) $(id).addEventListener('change', summary);
  }
  wire();
  NS.partsUi = { summary, build, openShareParts, openShareFiles, renderShareChecks, doShare, last: () => last };
})();
