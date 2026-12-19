// SPDX-License-Identifier: GPL-3.0-or-later
// share.js - "Share on GameBanana": pack projects with versions, the upload
// folder (upload zip, description, preview sheets, checklist) and the limits
// the studio enforces before sharing. Everything here works offline: the
// studio never uploads, never logs in and never talks to the network. It only
// writes files and shows links the player opens in the browser.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : globalThis.SBTS;
  const B = NODE ? require('./bytes.js') : NS.bytes;
  const Z = NODE ? require('./zip.js') : NS.zip;
  const P = NODE ? require('./sbpack.js') : NS.sbpack;
  const DDS = NODE ? require('./dds.js') : NS.dds;
  const PNG = NODE ? require('./png.js') : NS.png;

  // Same rule as PACK_FORMAT section 3 "links" (V15): only this exact form.
  const GB_MOD_RE = P.GB_MOD_RE;
  // Submission page of the game on GameBanana. There is no Steel Battalion
  // page yet, so the default is empty and the assistant shows a hint instead.
  const GB_SUBMIT_DEFAULT = { sb: '', loc: '' };
  const GB_HELP = 'https://gamebanana.com/';
  // Packs above this size get a suggestion to split by category (smaller
  // downloads, easier to combine; check GameBanana's file size limit).
  const SPLIT_HINT_MB = 200;
  const PREVIEW = { cell: 256, cols: 4, rows: 3, maxSheets: 4, gap: 8 };
  const CAT_LABEL = {
    font_hud: 'HUD & fonts', cockpit: 'Cockpit', ground: 'Ground', buildings: 'Buildings', vehicles: 'Vehicles',
    effects: 'Effects', effect: 'Effects', menu: 'Menus', world: 'World', unknown: 'Other',
  };
  const LICENSES = {
    'CC-BY-4.0': { name: 'Creative Commons Attribution 4.0 International', url: 'https://creativecommons.org/licenses/by/4.0/' },
    'CC-BY-SA-4.0': { name: 'Creative Commons Attribution-ShareAlike 4.0 International', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
    'CC-BY-NC-4.0': { name: 'Creative Commons Attribution-NonCommercial 4.0 International', url: 'https://creativecommons.org/licenses/by-nc/4.0/' },
    'CC0-1.0': { name: 'Creative Commons Zero 1.0 Universal (public domain dedication)', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  };
  const NO_HOSTING = 'Steelbound does not provide, host or recommend texture packs.';

  // ---------------------------------------------------------------- addresses
  // Address of the player's own mod page -> {url} (normalized) or {error}.
  // Empty input is fine (no page yet).
  function normGbUrl(s) {
    const t = String(s || '').trim();
    if (!t) return { url: '' };
    const m = /^(?:https?:\/\/)?(?:www\.)?gamebanana\.com\/mods\/([0-9]+)(?:[/?#].*)?$/i.exec(t);
    const url = m ? 'https://gamebanana.com/mods/' + String(Number(m[1])) : '';
    if (!m || !GB_MOD_RE.test(url)) return { error: 'Use the address of your mod page, for example https://gamebanana.com/mods/123456' };
    return { url };
  }
  // Submission page (configurable): only https on gamebanana.com.
  function normSubmitUrl(s) {
    const t = String(s || '').trim();
    if (!t) return { url: '' };
    const m = /^https:\/\/(?:www\.)?gamebanana\.com(\/[^\s"'<>]*)?$/i.exec(t);
    if (!m) return { error: 'Only https://gamebanana.com/… addresses are allowed here.' };
    return { url: 'https://gamebanana.com' + (m[1] || '/') };
  }
  function linksFor(gbUrl) {
    const r = normGbUrl(gbUrl);
    return r.url ? { gamebanana: r.url } : null;
  }

  // ---------------------------------------------------------------- versions
  function parseVer(v) {
    const m = /^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
    return m ? { a: +m[1], b: +m[2], c: +m[3], pre: m[4] || '' } : null;
  }
  // kind: 'patch' | 'minor' | 'major'. A pre-release (1.2.0-beta) becomes the
  // release itself for "patch" (SemVer: 1.2.0-beta < 1.2.0).
  function nextVersion(v, kind) {
    const p = parseVer(v);
    if (!p) return '1.0.0';
    if (kind === 'major') return (p.a + 1) + '.0.0';
    if (kind === 'minor') return p.a + '.' + (p.b + 1) + '.0';
    if (p.pre) return p.a + '.' + p.b + '.' + p.c;
    return p.a + '.' + p.b + '.' + (p.c + 1);
  }
  // SemVer order (pre-release identifiers compared simply).
  function cmpVersion(x, y) {
    const a = parseVer(x), b = parseVer(y);
    if (!a || !b) return a ? 1 : b ? -1 : 0;
    for (const k of ['a', 'b', 'c']) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
    if (a.pre === b.pre) return 0;
    if (!a.pre) return 1;
    if (!b.pre) return -1;
    return a.pre < b.pre ? -1 : 1;
  }

  // ---------------------------------------------------------------- projects
  // projects: plain object id -> {id, name, game, lastVersion, gb, builds:[{version, date}]}
  // (the app keeps it in localStorage; this module only computes).
  function proposeVersion(project, kind) {
    return project && project.lastVersion ? nextVersion(project.lastVersion, kind || 'patch') : '1.0.0';
  }
  // Version check for a build of an existing project: the id stays, the
  // version must go up (a lower or equal version would not count as update).
  function versionCheck(project, version) {
    if (!project || !project.lastVersion) return null;
    const c = cmpVersion(version, project.lastVersion);
    if (c > 0) return null;
    return c === 0 ? 'Version ' + version + ' was already built. Raise it so the launcher sees an update.'
      : 'Version ' + version + ' is lower than the last build ' + project.lastVersion + '.';
  }
  function recordBuild(projects, meta, gbUrl, date) {
    const out = Object.assign({}, projects || {});
    const old = out[meta.id] || {};
    const builds = (old.builds || []).filter((b) => b.version !== meta.version);
    builds.push({ version: meta.version, date: date || '' });
    builds.sort((a, b) => cmpVersion(a.version, b.version));
    const last = old.lastVersion && cmpVersion(old.lastVersion, meta.version) > 0 ? old.lastVersion : meta.version;
    out[meta.id] = { id: meta.id, name: meta.name, game: meta.game, lastVersion: last,
      gb: gbUrl !== undefined ? (normGbUrl(gbUrl).url || '') : (old.gb || ''), builds: builds.slice(-20) };
    return out;
  }
  function setProjectGb(projects, id, gbUrl) {
    const r = normGbUrl(gbUrl);
    if (r.error) throw new Error(r.error);
    const out = Object.assign({}, projects || {});
    out[id] = Object.assign({ id, builds: [] }, out[id] || {}, { gb: r.url });
    return out;
  }

  // ---------------------------------------------------------------- stats + limits
  // "Own" textures: kind manual/text (or none). mixed/ai = scaled or derived
  // from the original artwork (the studio writes "mixed" for scaled originals).
  const isDerived = (e) => !!e && (e.kind === 'mixed' || e.kind === 'ai');
  function packStats(manifest, entries, size) {
    const list = entries || (manifest && manifest.entries) || [];
    const s = { count: 0, x2: 0, x4: 0, derived: 0, own: 0, cats: {}, size: size || 0 };
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      s.count++;
      const v = e.variants || {};
      if (v.x2) s.x2++;
      if (v.x4) s.x4++;
      if (isDerived(e)) s.derived++; else s.own++;
      const c = CAT_LABEL[e.category] ? (e.category === 'effect' ? 'effects' : e.category) : 'unknown';
      s.cats[c] = (s.cats[c] || 0) + 1;
    }
    return s;
  }
  function slotText(s) {
    return s.x2 && s.x4 ? '2× and 4×' : s.x4 ? '4×' : s.x2 ? '2×' : '–';
  }
  function catText(s) {
    return Object.entries(s.cats).sort((a, b) => b[1] - a[1]).map(([c, n]) => (CAT_LABEL[c] || c) + ' ' + n).join(', ');
  }
  // share: {ai: 'yes'|'no'|'', gb, credits}. verdict: result of validatePack.
  // -> {errors: [...], warnings: [...]}; errors block the export.
  function shareCheck(manifest, verdict, stats, share) {
    const errors = [], warnings = [];
    const m = manifest || {};
    if (!m.author || !String(m.author).trim()) errors.push('Set an author before sharing.');
    if (!m.license || !String(m.license).trim()) errors.push('Choose a license before sharing.');
    if (!share || (share.ai !== 'yes' && share.ai !== 'no')) errors.push('Answer "AI used?" (yes or no). GameBanana asks for it too.');
    if (share && share.gb && normGbUrl(share.gb).error) errors.push(normGbUrl(share.gb).error);
    if (verdict === 'red') errors.push('The pack check is red – the launcher would reject this pack. Fix it and build again.');
    else if (verdict === 'yellow') warnings.push('The pack check has warnings (yellow). It loads, but look at the findings before sharing.');
    if (stats && stats.count && stats.derived * 2 > stats.count) {
      warnings.push('This pack mostly contains upscaled original game artwork. Check the rules of GameBanana and declare AI usage.');
    }
    if (stats && stats.count && !stats.own) warnings.push('No preview images: the pack has no textures of your own. Use your own in-game screenshots as previews.');
    if (manifest && !P.ID_RE.test(m.id || '')) errors.push('The pack id is not valid.');
    // The page address inside the pack should be the one given here.
    const want = share ? normGbUrl(share.gb).url || '' : '';
    const inPack = m.links && typeof m.links === 'object' && typeof m.links.gamebanana === 'string' ? m.links.gamebanana : '';
    if (want && inPack && inPack !== want) warnings.push('The pack carries another GameBanana address (' + inPack + '). Build again to update it.');
    if (want && !inPack) warnings.push('The pack does not carry your mod page yet. Build again so launchers can match manual installs.');
    return { errors, warnings };
  }
  // Suggest parts by category for big packs: [{id, category, label, count}] or null.
  function splitSuggestion(manifest, stats, limitMb) {
    const lim = (limitMb || SPLIT_HINT_MB) * 1048576;
    if (!manifest || !stats || stats.size <= lim) return null;
    const cats = Object.keys(stats.cats);
    if (cats.length < 2) return null;
    return cats.sort((a, b) => stats.cats[b] - stats.cats[a]).map((c) => ({
      id: (manifest.id + '-' + c.replace(/_/g, '-')).slice(0, 120), category: c, label: CAT_LABEL[c] || c, count: stats.cats[c],
    }));
  }

  // ---------------------------------------------------------------- texts
  const GAME_NAME = { 'steel-battalion': 'Steel Battalion', 'line-of-contact': 'Line of Contact' };
  function gameName(m) { return (m && m.game && GAME_NAME[m.game.family]) || 'Steel Battalion'; }
  function aiLine(share) {
    return share && share.ai === 'yes' ? 'AI usage: yes – AI tools were used to make some of these textures.'
      : 'AI usage: no – no AI tools were used to make these textures.';
  }
  function licenseLine(lic) {
    const l = LICENSES[lic];
    return l ? lic + ' (' + l.name + ', ' + l.url + ')' : lic;
  }
  function fileBase(m) { return m.id + '-' + m.version; }
  function fmtMB(n) { return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB'; }

  function descriptionText(m, stats, share) {
    const g = gameName(m);
    const lines = [
      m.name + ' ' + m.version + ' – texture pack for ' + g,
      '',
      m.description ? m.description + '\n' : '',
      'What it replaces: ' + stats.count + ' textures (' + catText(stats) + '), ' + slotText(stats) + ' detail.',
      'Game: ' + g + ' (Steelbound). Pack id: ' + m.id + ', version ' + m.version + '.',
      '',
      'Install',
      '- Steelbound launcher › Packs › Community: find this pack and click Install, or',
      '- download ' + fileBase(m) + '.zip and use Packs › "+ Add pack…" (or drop the file onto the launcher).',
      '- Then choose texture detail 2× or 4×. Texture packs are Experimental in the launcher.',
      '',
      'Credits: ' + ((share && share.credits) ? share.credits : m.author),
      'License: ' + licenseLine(m.license),
      aiLine(share),
      '',
      'Made with Steelbound Texture Studio. ' + NO_HOSTING,
      '',
    ];
    return lines.filter((l, i) => !(l === '' && lines[i - 1] === '')).join('\n');
  }
  function readmeText(m, stats, share) {
    return [
      m.name + ' ' + m.version,
      'Texture pack for ' + gameName(m) + ' (Steelbound .sbpack format).',
      '',
      'Pack id:  ' + m.id,
      'Author:   ' + m.author,
      'Credits:  ' + ((share && share.credits) ? share.credits : m.author),
      'License:  ' + licenseLine(m.license) + ' – see LICENSE.txt',
      'Textures: ' + stats.count + ' (' + slotText(stats) + ')',
      aiLine(share),
      share && share.gb ? 'Page:     ' + normGbUrl(share.gb).url : null,
      '',
      m.description ? m.description + '\n' : '',
      'Install: Steelbound launcher, page Packs, "+ Add pack…", and pick ' + fileBase(m) + '.sbpack',
      '(or this whole zip). Then choose texture detail 2× or 4×.',
      '',
      'The author is responsible for the content of this pack. ' + NO_HOSTING,
      '',
    ].filter((l) => l !== null).filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  }
  function licenseText(m, year) {
    const y = year || new Date().getFullYear();
    const lic = String(m.license || '').trim();
    const l = LICENSES[lic];
    const head = m.name + ' ' + m.version + ' (pack id ' + m.id + ')';
    if (l) {
      return [head, '', 'Copyright (c) ' + y + ' ' + m.author, '',
        'This texture pack is licensed under ' + l.name + ' (' + lic + ').',
        'Full license text: ' + l.url, ''].join('\n');
    }
    if (/^all rights reserved$/i.test(lic)) {
      return [head, '', 'Copyright (c) ' + y + ' ' + m.author + '. All rights reserved.', '',
        'You may download and use this pack for yourself. Do not redistribute or modify it without the author\'s permission.', ''].join('\n');
    }
    return [head, '', 'Copyright (c) ' + y + ' ' + m.author, '', 'License: ' + lic, '',
      'See the license named above for the terms.', ''].join('\n');
  }
  function checklistText(m, stats, share, submitUrl, opts) {
    opts = opts || {};
    const sub = normSubmitUrl(submitUrl).url;
    const g = gameName(m);
    const page = share && share.gb ? normGbUrl(share.gb).url : '';
    const out = [
      'Share ' + m.name + ' ' + m.version + ' on GameBanana – checklist',
      '',
      'The studio prepares the files; you upload them yourself in your browser.',
      NO_HOSTING,
      '',
      page ? '[ ] Update: open your mod page ' + page + ', choose Edit, upload the new file ' + fileBase(m) + '.zip,'
        : (sub ? '[ ] Open the submission page: ' + sub
          : '[ ] ' + g + ' has no GameBanana game page yet. Once it exists, open it and choose Submit › Mod.'),
      page ? '    and remove the old file or mark it as old (keep the same page for all versions).'
        : '    Category: Texture Pack (' + g + ').',
      '[ ] Upload ' + fileBase(m) + '.zip (exactly this file; it holds the pack, README and LICENSE).',
      '[ ] Paste description_en.txt into the description.',
      stats.own ? '[ ] Add the images in preview/ (your own textures only) and your own in-game screenshots.'
        : '[ ] Add your own in-game screenshots as previews (no images from the original game).',
      '[ ] License: ' + licenseLine(m.license) + '.',
      '[ ] AI Usage: ' + (share && share.ai === 'yes' ? 'yes' : 'no') + ' (as in the description).',
      '[ ] Credits: ' + ((share && share.credits) ? share.credits : m.author) + '.',
      page ? null : '[ ] After the upload: copy the address of your mod page (https://gamebanana.com/mods/…)',
      page ? null : '    into the studio (Share on GameBanana › Your GameBanana page). Later versions carry it in the',
      page ? null : '    pack, so launchers can match manual installs and offer updates.',
      '',
      'Next version: raise the version in the studio (same pack id), build, prepare again and upload',
      'the new zip on the same GameBanana page.',
    ];
    if (opts.split) {
      out.push('', 'This pack is large (' + fmtMB(stats.size) + '). If it is too big for one upload, build it again with', '"Split into parts" in the Build pack dialog (parts by category, all prepared together):');
      for (const p of opts.split) out.push('  - ' + p.label + ' (' + p.count + ' textures)');
    }
    out.push('');
    return out.filter((l) => l !== null).filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  }

  // ---------------------------------------------------------------- preview sheets
  function fitInto(src, sw, sh, cell) {
    const s = Math.min(cell / sw, cell / sh);
    const w = Math.max(1, Math.round(sw * s)), h = Math.max(1, Math.round(sh * s));
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * sh / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sh / h));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * sw / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sw / w));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const o = (yy * sw + xx) * 4, al = src[o + 3];
            r += src[o] * al; g += src[o + 1] * al; b += src[o + 2] * al; a += al; n++;
          }
        }
        const o = (y * w + x) * 4;
        if (a) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
        out[o + 3] = Math.round(a / n);
      }
    }
    return { data: out, w, h };
  }
  // images: [{rgba, w, h}] -> [{name, png}] (Uint8Array PNGs), alpha shown on a checkerboard.
  async function previewSheets(images, opts) {
    const o = Object.assign({}, PREVIEW, opts || {});
    const per = o.cols * o.rows;
    const sheets = [];
    for (let s = 0; s < o.maxSheets && s * per < images.length; s++) {
      const part = images.slice(s * per, (s + 1) * per);
      const rows = Math.ceil(part.length / o.cols), cols = Math.min(o.cols, part.length);
      const W = cols * o.cell + (cols + 1) * o.gap, H = rows * o.cell + (rows + 1) * o.gap;
      const d = new Uint8Array(W * H * 4);
      for (let i = 0; i < d.length; i += 4) { d[i] = 24; d[i + 1] = 26; d[i + 2] = 28; d[i + 3] = 255; }
      part.forEach((im, k) => {
        const t = fitInto(im.rgba, im.w, im.h, o.cell);
        const cx = o.gap + (k % o.cols) * (o.cell + o.gap) + ((o.cell - t.w) >> 1);
        const cy = o.gap + Math.floor(k / o.cols) * (o.cell + o.gap) + ((o.cell - t.h) >> 1);
        for (let y = 0; y < t.h; y++) {
          for (let x = 0; x < t.w; x++) {
            const si = (y * t.w + x) * 4, di = ((cy + y) * W + cx + x) * 4;
            const bg = (((x >> 3) + (y >> 3)) & 1) ? 90 : 60, a = t.data[si + 3];
            for (let c = 0; c < 3; c++) d[di + c] = Math.round((t.data[si + c] * a + bg * (255 - a)) / 255);
            d[di + 3] = 255;
          }
        }
      });
      sheets.push({ name: 'preview/preview-' + String(s + 1).padStart(2, '0') + '.png', png: await PNG.encodePNG(d, W, H) });
    }
    return sheets;
  }
  // Pick own entries for the previews: round robin over categories, stable order.
  function previewPick(entries, max) {
    const by = {};
    for (const e of entries || []) {
      if (!e || isDerived(e) || !e.variants || typeof e.hash !== 'string') continue;
      (by[e.category || 'unknown'] = by[e.category || 'unknown'] || []).push(e);
    }
    const lists = Object.keys(by).sort().map((k) => by[k].sort((a, b) => (a.hash < b.hash ? -1 : 1)));
    const out = [];
    for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length && out.length < max) out.push(l[i]);
    }
    return out;
  }

  // ---------------------------------------------------------------- export
  // pack: Blob/File of the built .sbpack. share: {ai, gb, credits, submitUrl, year}
  // -> {ok, errors, warnings, folder, files: [{path, data: Uint8Array|Blob}], stats, split, verdict, findings}
  async function prepareGameBanana(pack, share, opts) {
    opts = opts || {};
    share = share || {};
    const res = await P.validatePack(pack, {});
    const m = res.manifest;
    if (!m) return { ok: false, errors: ['Not a valid pack: ' + res.findings.map(P.findingText).join('; ')], warnings: [], files: [] };
    const stats = packStats(m, res.entries, pack.size);
    const chk = shareCheck(m, res.verdict, stats, share);
    const split = splitSuggestion(m, stats, opts.splitLimitMb);
    const base = { ok: !chk.errors.length, errors: chk.errors, warnings: chk.warnings, stats, split, verdict: res.verdict, findings: res.findings, manifest: m };
    if (chk.errors.length) return Object.assign(base, { files: [] });
    const fb = fileBase(m);
    const readme = readmeText(m, stats, share);
    const license = licenseText(m, share.year);
    const zw = new Z.ZipWriter();
    // The .sbpack goes in stored (it is already a zip; keeps range reads possible).
    const packBytes = new Uint8Array(await pack.arrayBuffer());
    await zw.add(fb + '.sbpack', packBytes, 0);
    await zw.add('README.txt', B.utf8(readme), 8);
    await zw.add('LICENSE.txt', B.utf8(license), 8);
    const upload = zw.finish();
    const files = [
      { path: fb + '.zip', data: upload },
      { path: 'description_en.txt', data: B.utf8(descriptionText(m, stats, share)) },
      { path: 'checklist.txt', data: B.utf8(checklistText(m, stats, share, share.submitUrl, { split })) },
    ];
    // Previews: only the creator's own textures, never the original artwork.
    const zr = await new Z.ZipReader(pack).open();
    const max = PREVIEW.cols * PREVIEW.rows * PREVIEW.maxSheets;
    const imgs = [];
    for (const e of previewPick(res.entries, max)) {
      const v = e.variants.x4 || e.variants.x2;
      if (!v || typeof v.file !== 'string' || !zr.has(v.file)) continue;
      try {
        const img = DDS.decodeDDSLevel0(await zr.read(v.file));
        imgs.push({ rgba: img.data, w: img.w, h: img.h });
      } catch (er) { /* BC7 and others the studio cannot decode: skip */ }
      if (opts.yieldFn) await opts.yieldFn();
    }
    for (const s of await previewSheets(imgs)) files.push({ path: s.name, data: s.png });
    return Object.assign(base, { folder: fb + '-gamebanana', files, previews: imgs.length });
  }

  // Fallback when the browser cannot write a folder: one zip with the folder
  // inside (the player unpacks it and uploads only the inner <id>-<version>.zip).
  async function bundleZip(folder, files) {
    const zw = new Z.ZipWriter();
    for (const f of files) {
      const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(await f.data.arrayBuffer());
      await zw.add(folder + '/' + f.path, data, /\.txt$/i.test(f.path) ? 8 : 0);
    }
    return zw.finish();
  }

  const api = { bundleZip, GB_MOD_RE, GB_SUBMIT_DEFAULT, GB_HELP, SPLIT_HINT_MB, PREVIEW, LICENSES, NO_HOSTING,
    normGbUrl, normSubmitUrl, linksFor, parseVer, nextVersion, cmpVersion,
    proposeVersion, versionCheck, recordBuild, setProjectGb,
    isDerived, packStats, shareCheck, splitSuggestion,
    descriptionText, readmeText, licenseText, checklistText,
    previewSheets, previewPick, prepareGameBanana };
  if (NODE) module.exports = api;
  else NS.share = api;
})();
