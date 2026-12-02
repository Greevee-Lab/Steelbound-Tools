// SPDX-License-Identifier: GPL-3.0-or-later
// app.js - the Map Editor page: open your own game, pick a map, edit in the
// top view and the 3D view, save a cleaned map variant file.
(function () {
  'use strict';
  const { mapvar: MV, locdata: LD, scene: SC, view2d: V2, view3d: V3 } = globalThis.SBME;
  const XD = globalThis.SBTS.xdvdfs; // js/core/xdvdfs.js is the Texture Studio's reader, kept identical
  const EDITOR_VERSION = '0.1.0';
  const $ = (id) => document.getElementById(id);
  const ROT_STEP = 1500, ROT_FINE = 100; // hundredths of a degree

  const state = {
    game: null, gameLabel: '', md: null, map: -1, mode: 0, view: 'split', bg: 'both', bgAlpha: 0.7,
    variant: newVariant(-1), sel: null, lastBody: null, fromFile: false, counts: [],
  };

  function newVariant(map) {
    const v = MV.emptyVariant();
    v.map = map;
    v.license = 'CC-BY-SA-4.0';
    return v;
  }

  // ------------------------------------------------------------------ messages
  let toastTimer = 0;
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
  }

  // ------------------------------------------------------------------ views
  const cb = {
    onSelect(sel) { state.sel = sel; state.moveMsg = ''; update(); },
    onMove(sel, x, z, phase) {
      if (phase === 'end' || !state.md) { state.moveMsg = ''; return; }
      const msg = SC.edit.move(state.variant, state.md, sel, x, z);
      if (msg) { if (msg !== state.moveMsg) toast(msg, true); state.moveMsg = msg; return; } // once per drag
      update();
    },
    onEyeMode(on) { $('btnEye').hidden = on; $('btnOrbit').hidden = !on; },
  };
  const v2 = new V2.View2D($('view2d'), cb);
  const v3 = new V3.View3D($('view3d'), cb);
  if (!v3.ok) $('no3d').hidden = false;

  function setView(view) {
    state.view = view;
    for (const b of document.querySelectorAll('#viewSeg button')) b.classList.toggle('active', b.dataset.view === view);
    const have = !!state.md;
    $('view2dWrap').hidden = !have || view === '3d';
    $('view3dWrap').hidden = !have || view === 'top';
    $('views').classList.toggle('split', view === 'split');
  }

  // ------------------------------------------------------------------ background (map image / relief)
  // Without a readable map image only the relief is offered; the choice stays for the next map.
  function syncBackground() {
    const haveImg = !!(state.md && state.md.mapImage);
    const shown = haveImg ? state.bg : 'relief';
    for (const b of document.querySelectorAll('#bgSeg button')) {
      b.classList.toggle('active', b.dataset.bg === shown);
      b.disabled = !haveImg && b.dataset.bg !== 'relief';
    }
    $('bgAlpha').disabled = shown === 'relief';
    $('bgBar').title = haveImg ? 'Background of the top view' : 'Your copy has no readable map image for this map - the relief is shown';
    $('mapGroundF').hidden = !haveImg;
    v2.setBackground(state.bg, state.bgAlpha);
  }
  for (const b of document.querySelectorAll('#bgSeg button')) {
    b.addEventListener('click', () => { state.bg = b.dataset.bg; syncBackground(); });
  }
  $('bgAlpha').addEventListener('input', () => {
    state.bgAlpha = Number($('bgAlpha').value) / 100;
    $('bgAlphaVal').textContent = $('bgAlpha').value + ' %';
    syncBackground();
  });
  $('mapGround').addEventListener('change', () => v3.setMapOnGround($('mapGround').checked));

  // ------------------------------------------------------------------ game
  async function openGame(source, label) {
    try {
      const g = await LD.openGame(source);
      state.game = g;
      state.gameLabel = label;
      state.counts = [];
      for (let m = 0; m < LD.MAPS; m++) {
        try { state.counts.push(LD.readObjects(g.xbe, m).filter((o) => o.kind === 'base').length); } catch (e) { state.counts.push(-1); }
      }
      const sel = $('mapSel');
      sel.textContent = '';
      state.counts.forEach((n, m) => {
        const o = document.createElement('option');
        o.value = String(m);
        o.textContent = 'Map ' + m + (n > 0 ? ' – ' + n + ' bases' : n === 0 ? ' – no bases' : ' – unreadable');
        o.disabled = n < 0;
        sel.appendChild(o);
      });
      $('mapPick').hidden = false; $('modePick').hidden = false; $('viewSeg').hidden = false;
      $('welcome').hidden = true;
      const want = state.variant.map >= 0 ? state.variant.map : Math.max(0, state.counts.findIndex((n) => n > 0));
      await selectMap(want, true);
      toast('Opened ' + label + '.');
    } catch (e) {
      if (!(e instanceof LD.GameDataError) && !/XDVDFS|Xbox game image|incomplete/i.test(e.message)) console.error(e);
      toast(e.message, true);
    }
  }

  async function selectMap(m, keepVariant) {
    if (!state.game) return;
    state.md = await LD.loadMap(state.game, m);
    state.map = m;
    $('mapSel').value = String(m);
    state.sel = null;
    if (state.variant.map !== m) {
      if (!keepVariant && hasChanges()) {
        if (!window.confirm('The variant is for map ' + state.variant.map + '. Start a new variant for map ' + m + '? (Unsaved changes are lost.)')) {
          $('mapSel').value = String(state.variant.map);
          state.md = await LD.loadMap(state.game, state.variant.map);
          state.map = state.variant.map;
          syncBackground();
          update();
          return;
        }
      }
      if (!keepVariant || state.variant.map < 0 || !hasChanges()) {
        const keep = state.variant;
        state.variant = newVariant(m);
        for (const k of ['name', 'author', 'license', 'description', 'modes']) state.variant[k] = keep[k];
        state.lastBody = null; state.fromFile = false;
      }
    }
    setView(state.view);
    syncBackground();
    fillCtcSelects();
    syncForm();
    update();
  }

  function hasChanges() {
    const v = state.variant;
    return v.bases.length > 0 || v.starts.length > 0 || v.buildings.length > 0 || (v.objects || []).length > 0 || !!v.ctc_home || !!v.time_limit_s;
  }

  function readerFromFile(file) {
    return { size: file.size, read: async (off, len) => new Uint8Array(await file.slice(off, off + len).arrayBuffer()) };
  }

  $('btnOpenImage').addEventListener('click', () => $('imgInput').click());
  $('imgInput').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await openGame(await LD.imageSource(readerFromFile(f), XD), f.name); } catch (err) { toast(err.message, true); }
  });
  $('btnOpenGameDir').addEventListener('click', () => { $('openMore').open = false; $('gameDirInput').click(); });
  $('gameDirInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = '';
    if (!files.length) return;
    const entries = files.map((f) => ({ path: f.webkitRelativePath || f.name, file: f }));
    const top = (files[0].webkitRelativePath || '').split('/')[0] || 'folder';
    await openGame(LD.folderSource(entries, async (f) => new Uint8Array(await f.arrayBuffer())), top);
  });
  $('mapSel').addEventListener('change', (e) => selectMap(Number(e.target.value), false));
  $('modeSel').addEventListener('change', (e) => { state.mode = Number(e.target.value); if (state.sel && state.sel.kind === 'start' && state.mode !== 1) state.sel = null; update(); });
  for (const b of document.querySelectorAll('#viewSeg button')) b.addEventListener('click', () => setView(b.dataset.view));

  // ------------------------------------------------------------------ variant form
  function fillCtcSelects() {
    for (const id of ['fCtc0', 'fCtc1']) {
      const s = $(id);
      s.textContent = '';
      for (const b of state.md ? state.md.bases : []) {
        const o = document.createElement('option');
        o.value = String(b.baseId); o.textContent = 'Base ' + b.baseId;
        s.appendChild(o);
      }
    }
  }
  function syncForm() {
    const v = state.variant;
    $('fName').value = v.name;
    $('fAuthor').value = v.author;
    const known = ['CC-BY-SA-4.0', 'CC-BY-4.0', 'CC0-1.0'];
    $('fLicense').value = known.includes(v.license) ? v.license : 'other';
    $('fLicenseOther').hidden = known.includes(v.license);
    if (!known.includes(v.license)) $('fLicenseOther').value = v.license;
    $('fDesc').value = v.description;
    for (const c of document.querySelectorAll('#fModes input')) c.checked = !!(v.modes & Number(c.value));
    $('fTimeOn').checked = !!v.time_limit_s;
    $('fTime').disabled = !v.time_limit_s;
    if (v.time_limit_s) $('fTime').value = String(Math.round(v.time_limit_s / 60));
    const home = v.ctc_home || (state.md && state.md.ctc ? state.md.ctc.home : null);
    $('fCtcOn').checked = !!v.ctc_home;
    for (const k of [0, 1]) { $('fCtc' + k).disabled = !v.ctc_home; if (home) $('fCtc' + k).value = String(home[k]); }
  }
  const onText = (id, key) => $(id).addEventListener('input', () => { state.variant[key] = $(id).value; update(); });
  onText('fName', 'name');
  onText('fAuthor', 'author');
  onText('fDesc', 'description');
  $('fLicense').addEventListener('change', () => {
    const v = $('fLicense').value;
    $('fLicenseOther').hidden = v !== 'other';
    state.variant.license = v === 'other' ? $('fLicenseOther').value.trim() : v;
    update();
  });
  $('fLicenseOther').addEventListener('input', () => { state.variant.license = $('fLicenseOther').value.trim(); update(); });
  for (const c of document.querySelectorAll('#fModes input')) c.addEventListener('change', () => {
    let m = 0;
    for (const x of document.querySelectorAll('#fModes input')) if (x.checked) m |= Number(x.value);
    if (!m) { c.checked = true; toast('A variant needs at least one mode.', true); return; }
    state.variant.modes = m;
    update();
  });
  const timeFromForm = () => {
    if (!$('fTimeOn').checked) { state.variant.time_limit_s = 0; return; }
    const min = Math.round(Number($('fTime').value) || 15);
    state.variant.time_limit_s = Math.min(MV.TIME_MAX_S, Math.max(MV.TIME_MIN_S, min * 60));
  };
  $('fTimeOn').addEventListener('change', () => { $('fTime').disabled = !$('fTimeOn').checked; timeFromForm(); update(); });
  $('fTime').addEventListener('change', () => { timeFromForm(); update(); });
  const ctcFromForm = () => {
    if (!$('fCtcOn').checked) { state.variant.ctc_home = null; return true; }
    const a = Number($('fCtc0').value), b = Number($('fCtc1').value);
    if (!Number.isInteger(a) || !Number.isInteger(b) || $('fCtc0').value === '' || $('fCtc1').value === '') { state.variant.ctc_home = null; return false; }
    if (a === b) { toast('Container A and B need two different home bases.', true); return false; }
    state.variant.ctc_home = [a, b];
    return true;
  };
  $('fCtcOn').addEventListener('change', () => { for (const k of [0, 1]) $('fCtc' + k).disabled = !$('fCtcOn').checked; ctcFromForm(); update(); });
  // picking the other container's base swaps the two
  const ctcPrev = ['', ''];
  for (const k of [0, 1]) {
    $('fCtc' + k).addEventListener('focus', () => { ctcPrev[k] = $('fCtc' + k).value; });
    $('fCtc' + k).addEventListener('change', () => {
      const other = $('fCtc' + (1 - k));
      if (other.value === $('fCtc' + k).value) other.value = ctcPrev[k] || (state.variant.ctc_home ? String(state.variant.ctc_home[k]) : '');
      ctcPrev[k] = $('fCtc' + k).value;
      ctcFromForm();
      update();
    });
  }

  // ------------------------------------------------------------------ selection panel
  function fillStrength() {
    const s = $('pStr');
    if (s.options.length) return;
    const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; s.appendChild(o); };
    add('orig', 'Original');
    for (let k = 10; k <= 490; k += 10) add(String(k), String(k));
    add('999', 'Invulnerable');
  }
  fillStrength();
  const SIDE_NAME = (s) => (s === 0 ? 'side 0' : s === 1 ? 'side 1' : 'neutral');

  const buildingName = (index, type) => 'Building #' + index + ' (' + type + ')';
  const objectName = (index, type) => 'Object #' + index + ' (' + type + ')';
  const SINGLE_NOTE = 'A building you moved or turned on its own keeps its own place and heading when its base moves.';
  const SIZE_FROM = {
    collision: 'from its collision shape in your copy',
    model: 'from its 3D model in your copy – it has no collision shape the editor can read',
  };
  const sizeText = (item) => (item.exact
    ? 'Real size ' + item.size.map((m) => (Math.round(m * 10) / 10).toFixed(1)).join(' × ') + ' m (width × height × depth, ' + SIZE_FROM[item.sizeFrom] + ').'
      + (item.approx ? ' Turned parts are drawn as boxes that hold them in any turn, so it may look a little larger.' : '')
    : 'Size unknown (no collision shape or model in your copy) – drawn as a dashed stand-in.');
  // the overlaps of the selected item, as a line of text (empty without)
  function overlapText(d, sel) {
    const list = SC.overlapsOf(d, sel);
    if (!list.length) return '';
    const names = list.slice(0, 6).map(SC.itemName).join(', ') + (list.length > 6 ? ' and ' + (list.length - 6) + ' more' : '');
    return 'Overlaps ' + names + ' (footprint, not in the original). Only a hint – the game does not check it.';
  }

  function updateSelPanel(d) {
    const sel = state.sel;
    const item = SC.itemOf(d, sel);
    $('selBody').hidden = !item;
    if (!item) { $('selTitle').textContent = 'Nothing selected'; return; }
    const isBase = sel.kind === 'base', isBuilding = sel.kind === 'building', isObject = sel.kind === 'object';
    $('selTitle').textContent = (isBase ? 'Base ' + sel.id : isBuilding ? buildingName(item.index, item.type) : isObject ? objectName(item.index, item.type) : 'Start point ' + sel.id) + (item.changed ? ' (changed)' : '');
    $('pRevert').textContent = isBuilding || isObject ? 'Reset' : 'Back to original';
    $('pRevert').title = isBuilding ? 'Remove the change of this building: it moves and turns with its base again' : isObject ? 'Remove the change of this object: it stands where it stands in the original' : 'Undo every change of this item';
    const fixed = isObject && !item.movable;
    for (const id of ['pX', 'pZ', 'pYaw', 'pRotL', 'pRotR', 'pRevert']) $(id).disabled = fixed;
    $('pOverlap').textContent = overlapText(d, sel);
    $('pOverlap').hidden = !$('pOverlap').textContent;
    const act = document.activeElement;
    const setNum = (id, v) => { if (act !== $(id)) $(id).value = String(v); };
    setNum('pX', Math.round(item.x / 100));
    setNum('pZ', Math.round(item.z / 100));
    setNum('pYaw', Math.round(SC.edit.yaw(state.variant, state.md, sel) / 100));
    $('pSideF').hidden = !isBase; $('pStrF').hidden = !isBase;
    if (isBase) {
      const e = state.variant.bases.find((x) => x.id === sel.id);
      $('pSide').textContent = '';
      const so = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; $('pSide').appendChild(o); };
      so('orig', 'Original (' + SIDE_NAME(item.origSide) + ')'); so('0', 'Side 0'); so('1', 'Side 1'); so('2', 'Neutral');
      $('pSide').value = e && (e.set & MV.SET.SIDE) ? String(e.side) : 'orig';
      $('pStr').options[0].textContent = 'Original (' + (item.origStrength === 999 ? 'invulnerable' : item.origStrength) + ')';
      $('pStr').value = e && (e.set & MV.SET.STRENGTH) ? String(e.strength) : 'orig';
      $('pInfo').textContent = 'Buildings within ' + MV.PART_RADIUS_CM / 100 + ' m of the base move and turn with it. ' + SINGLE_NOTE;
    } else if (isBuilding) {
      const what = [(item.changed & MV.SET.POS) ? 'position' : '', (item.changed & MV.SET.YAW) ? 'heading' : ''].filter(Boolean).join(' and ');
      $('pInfo').textContent = (item.changed ? 'Changed on its own (' + what + '). ' : 'Moves and turns with its base until you move or turn it here. ') + SINGLE_NOTE + ' ' + sizeText(item);
    } else if (isObject) {
      $('pInfo').textContent = (item.movable
        ? 'Scenery or obstacle. The game puts it back on the ground after the change. '
        : item.fixed + ' ') + sizeText(item);
    } else {
      $('pInfo').textContent = state.md.ground ? 'The height follows the ground of your copy.' : 'Without ground data the original height stays.';
    }
  }
  const selEdit = (fn) => {
    if (!state.sel || !state.md) return;
    const msg = fn();
    if (msg) toast(msg, true);
    update();
  };
  $('pX').addEventListener('change', () => selEdit(() => { const it = curItem(); return SC.edit.move(state.variant, state.md, state.sel, Number($('pX').value) * 100, it.z); }));
  $('pZ').addEventListener('change', () => selEdit(() => { const it = curItem(); return SC.edit.move(state.variant, state.md, state.sel, it.x, Number($('pZ').value) * 100); }));
  $('pYaw').addEventListener('change', () => selEdit(() => SC.edit.setYaw(state.variant, state.md, state.sel, Math.round(Number($('pYaw').value) * 100))));
  $('pRotL').addEventListener('click', () => selEdit(() => SC.edit.rotate(state.variant, state.md, state.sel, -ROT_STEP)));
  $('pRotR').addEventListener('click', () => selEdit(() => SC.edit.rotate(state.variant, state.md, state.sel, ROT_STEP)));
  $('pSide').addEventListener('change', () => selEdit(() => SC.setBaseSide(state.variant, state.md, state.sel.id, $('pSide').value === 'orig' ? null : Number($('pSide').value))));
  $('pStr').addEventListener('change', () => selEdit(() => SC.setBaseStrength(state.variant, state.md, state.sel.id, $('pStr').value === 'orig' ? null : Number($('pStr').value))));
  $('pRevert').addEventListener('click', () => selEdit(() => SC.edit.revert(state.variant, state.sel)));
  function curItem() {
    return SC.itemOf(SC.display(state.md, state.variant, state.mode), state.sel);
  }

  // keyboard (not while typing)
  document.addEventListener('keydown', (e) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !state.md) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { state.sel = null; update(); return; }
    if (k === 'f' && document.activeElement === $('view2d')) { v2.fit(); v2.render(); return; }
    if (!state.sel) return;
    if (k === 'q' || k === 'e') { e.preventDefault(); selEdit(() => SC.edit.rotate(state.variant, state.md, state.sel, (k === 'q' ? -1 : 1) * (e.shiftKey ? ROT_FINE : ROT_STEP))); }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); selEdit(() => SC.edit.revert(state.variant, state.sel)); }
  });

  // ------------------------------------------------------------------ lists
  function renderLists(d) {
    const bl = $('baseList');
    bl.textContent = '';
    for (const b of d.bases) {
      const li = document.createElement('li');
      li.dataset.kind = 'base'; li.dataset.id = String(b.id);
      li.className = (state.sel && state.sel.kind === 'base' && state.sel.id === b.id ? 'sel ' : '') + (b.changed ? 'changed' : '');
      li.innerHTML = '<span class="dot"></span><span class="t"></span><span class="s muted small"></span>';
      li.querySelector('.dot').style.background = V2.sideColor(b.side);
      li.querySelector('.t').textContent = 'Base ' + b.id + (d.ctcHome && d.ctcHome.indexOf(b.id) >= 0 ? (d.ctcHome[0] === b.id ? ' · home A' : ' · home B') : '');
      li.querySelector('.s').textContent = b.changed ? 'changed' : '';
      bl.appendChild(li);
    }
    $('nBases').textContent = d.bases.length ? '(' + state.variant.bases.length + ' of ' + MV.MAX_BASES + ' changes)' : '(none on this map)';
    const sl = $('startList');
    sl.textContent = '';
    for (const s of d.allStarts) {
      const li = document.createElement('li');
      li.dataset.kind = 'start'; li.dataset.id = String(s.id);
      li.className = (state.sel && state.sel.kind === 'start' && state.sel.id === s.id ? 'sel ' : '') + (s.changed ? 'changed' : '');
      li.innerHTML = '<span class="dot start"></span><span class="t"></span><span class="s muted small"></span>';
      li.querySelector('.t').textContent = 'Start ' + s.id;
      li.querySelector('.s').textContent = s.changed ? 'changed' : '';
      sl.appendChild(li);
    }
    $('nStarts').textContent = state.md.starts ? (state.mode === 1 ? '' : '(shown in Battle Royal)') : '(no start file)';
    // single buildings: the changed ones (others are picked in the views), each with Reset
    const gl = $('buildingList');
    gl.textContent = '';
    const v = state.variant;
    for (const e of v.buildings.slice().sort((a, b) => a.index - b.index)) {
      const missing = d.buildingsMissing.indexOf(e.index) >= 0;
      const li = document.createElement('li');
      li.dataset.kind = 'building'; li.dataset.id = String(e.index);
      li.className = (state.sel && state.sel.kind === 'building' && state.sel.id === e.index ? 'sel ' : '') + (missing ? 'missing' : 'changed');
      li.innerHTML = '<span class="dot building"></span><span class="t"></span><span class="s muted small"></span><button class="reset">Reset</button>';
      li.querySelector('.t').textContent = buildingName(e.index, e.type);
      li.querySelector('.s').textContent = missing ? 'missing' : '';
      li.querySelector('.reset').title = 'Remove the change of building #' + e.index + ': it moves and turns with its base again';
      gl.appendChild(li);
    }
    $('nBuildings').textContent = '(' + v.buildings.length + ' of ' + MV.MAX_BUILDINGS + ' changes)';
    $('buildingHint').hidden = v.buildings.length > 0;
    // other objects: the moved ones, each with Reset
    const ol = $('objectList');
    ol.textContent = '';
    for (const e of (v.objects || []).slice().sort((a, b) => a.index - b.index)) {
      const missing = d.objectsMissing.indexOf(e.index) >= 0;
      const li = document.createElement('li');
      li.dataset.kind = 'object'; li.dataset.id = String(e.index);
      li.className = (state.sel && state.sel.kind === 'object' && state.sel.id === e.index ? 'sel ' : '') + (missing ? 'missing' : 'changed');
      li.innerHTML = '<span class="dot object"></span><span class="t"></span><span class="s muted small"></span><button class="reset">Reset</button>';
      li.querySelector('.t').textContent = objectName(e.index, e.type);
      li.querySelector('.s').textContent = missing ? 'missing' : '';
      li.querySelector('.reset').title = 'Remove the change of object #' + e.index;
      ol.appendChild(li);
    }
    $('nObjects').textContent = '(' + (v.objects || []).length + ' of ' + MV.MAX_OBJECTS + ' changes)';
    $('objectHint').hidden = (v.objects || []).length > 0;
    $('sizeHint').textContent = d.realSizes ? 'Buildings and objects show their real size from your copy.' : 'No collision shapes or models found in your copy: buildings are drawn with stand-in sizes.';
  }
  for (const id of ['baseList', 'startList', 'buildingList', 'objectList']) {
    $(id).addEventListener('click', (e) => {
      const li = e.target.closest('li');
      if (!li) return;
      const sel = { kind: li.dataset.kind, id: Number(li.dataset.id) };
      if (e.target.closest('.reset')) { if (sel.kind === 'object') SC.revertObject(state.variant, sel.id); else SC.revertBuilding(state.variant, sel.id); update(); return; }
      if (sel.kind === 'start' && state.mode !== 1) { state.mode = 1; $('modeSel').value = '1'; }
      const it = SC.itemOf(SC.display(state.md, state.variant, state.mode), sel);
      if (!it) { toast('No ' + (sel.kind === 'object' ? 'object' : 'building') + ' of that type at this place in your copy; the game skips this change.', true); return; }
      state.sel = sel;
      v2.focus(it.x, it.z); v3.focus(it.x, it.z);
      update();
    });
  }

  // ------------------------------------------------------------------ file check, save, open
  function updateCheck(d) {
    const v = state.variant;
    const box = $('check');
    const notes = [];
    if (d.missing.length) notes.push('Not on this map (the game skips them): base ' + d.missing.join(', ') + '.');
    if (d.startsMissing) notes.push('This map has no Battle Royal start file; start point changes are skipped.');
    if (d.buildingsMissing.length) notes.push('No building of that type at this place in your copy (the game skips them): building #' + d.buildingsMissing.join(', #') + '.');
    if ((d.objectsMissing || []).length) notes.push('No movable object of that type at this place in your copy (the game skips them): object #' + d.objectsMissing.join(', #') + '.');
    if ((d.overlaps || []).length) notes.push('Hint: ' + d.overlaps.length + ' new overlap' + (d.overlaps.length > 1 ? 's' : '') + ' of footprints (' + d.overlaps.slice(0, 4).map((p) => SC.itemName(p.a) + ' / ' + SC.itemName(p.b)).join(', ') + (d.overlaps.length > 4 ? ', …' : '') + '). The game allows it; check it in the views.');
    let text = null;
    if (!v.name.trim() || !v.license) {
      box.className = 'small warn';
      box.textContent = 'Add a name and a license to save.';
      $('btnSave').disabled = true;
    } else {
      try {
        const c = MV.checksum(v);
        text = c.text;
        box.className = 'small ok';
        box.textContent = 'OK – checksum ' + c.hash64 + ' · format version ' + v.format_version + ' · ' + v.bases.length + ' bases, ' + v.starts.length + ' start points' +
          (v.buildings.length ? ', ' + v.buildings.length + ' buildings' : '') + ((v.objects || []).length ? ', ' + v.objects.length + ' objects' : '') +
          (v.ctc_home ? ', container homes' : '') + (v.time_limit_s ? ', time limit' : '') + '.';
        $('btnSave').disabled = false;
      } catch (e) {
        box.className = 'small bad';
        box.textContent = e.message;
        $('btnSave').disabled = true;
      }
    }
    for (const n of notes) { const p = document.createElement('div'); p.className = 'warn'; p.textContent = n; box.appendChild(p); }
    $('preview').hidden = !text;
    if (text) $('preview').textContent = text;
    $('fVersion').textContent = 'Version ' + v.variant_version + (state.fromFile ? ' (opened from a file)' : '') + ' · counts up when you save changes.';
  }

  function slug(name) {
    const s = name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40);
    return s || 'map-variant';
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function save() {
    const v = state.variant;
    const body = SC.body(v);
    if (body === null) { updateCheck(SC.display(state.md, v, state.mode)); return null; }
    if (state.lastBody !== null && body !== state.lastBody && v.variant_version < 1000000) v.variant_version++;
    const c = MV.checksum(v);
    const back = MV.check(new TextEncoder().encode(c.text)); // read back with the same rules as the game
    if (!back.ok || back.hash64 !== c.hash64) { toast('Internal check failed: ' + (back.error || 'checksum'), true); return null; }
    state.lastBody = body;
    const name = slug(v.name) + '.sbmv.json';
    download(name, c.text);
    toast('Saved ' + name + ' – checksum ' + c.hash64 + '.');
    update();
    return { name, hash64: c.hash64, text: c.text };
  }
  $('btnSave').addEventListener('click', save);
  $('btnNew').addEventListener('click', () => {
    if (hasChanges() && !window.confirm('Discard the current changes and start a new variant?')) return;
    state.variant = newVariant(state.map);
    state.lastBody = null; state.fromFile = false; state.sel = null;
    syncForm();
    update();
  });
  $('btnOpenVar').addEventListener('click', () => $('varInput').click());
  $('varInput').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > MV.MAX_FILE) { toast('This file is too large for a map variant (max. 64 KB).', true); return; }
    await openVariantBytes(new Uint8Array(await f.arrayBuffer()), f.name);
  });
  async function openVariantBytes(bytes, name) {
    const r = MV.check(bytes);
    if (!r.ok) { toast(name + ': not a valid map variant – ' + r.error, true); return false; }
    state.variant = r.variant;
    SC.syncVersion(state.variant); // the editor writes version 2 only with single buildings
    state.lastBody = SC.body(r.variant);
    state.fromFile = true;
    state.sel = null;
    if (state.game && state.map !== r.variant.map) await selectMap(r.variant.map, true);
    syncForm();
    update();
    toast('Opened ' + name + ' (map ' + r.variant.map + ', checksum ' + r.hash64 + ').');
    return true;
  }

  // ------------------------------------------------------------------ update
  function update() {
    SC.syncVersion(state.variant); // version 2 exactly when there are single buildings
    if (!state.md) { updateCheck({ missing: [], startsMissing: false, buildingsMissing: [], objectsMissing: [], overlaps: [] }); return; }
    const d = SC.display(state.md, state.variant, state.mode);
    if (state.sel && !SC.itemOf(d, state.sel)) state.sel = null;
    v2.set(d, state.sel);
    v3.set(d, state.sel);
    renderLists(d);
    updateSelPanel(d);
    updateCheck(d);
  }

  $('btnEye').addEventListener('click', () => {
    if (!state.md) return;
    const d = SC.display(state.md, state.variant, state.mode);
    const it = SC.itemOf(d, state.sel);
    const at = it || d.bases[0] || { x: 700000, z: 700000, yaw: 0 };
    // stand a little behind the selection, looking at it
    const back = it && state.sel.kind === 'base' ? 15000 : 3000;
    v3.eyeAt(at.x - Math.sin(at.yaw) * back, at.z - Math.cos(at.yaw) * back, at.yaw);
    cb.onEyeMode(true);
    $('view3d').focus();
  });
  $('btnOrbit').addEventListener('click', () => {
    const it = state.sel && curItem();
    v3.orbitAt(it ? it.x : undefined, it ? it.z : undefined);
    cb.onEyeMode(false);
  });

  window.addEventListener('beforeunload', (e) => {
    if (hasChanges() && SC.body(state.variant) !== state.lastBody) { e.preventDefault(); e.returnValue = ''; }
  });

  $('ver').textContent = 'v' + EDITOR_VERSION;
  setView('split');
  update();

  globalThis.SBME.app = { state, update, save, openVariantBytes, selectMap, openGame, v2, v3, EDITOR_VERSION, setView, syncBackground };
})();
