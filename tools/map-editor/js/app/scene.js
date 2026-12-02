// SPDX-License-Identifier: GPL-3.0-or-later
// scene.js - what the views show and how an edit changes the variant.
// Pure functions (no DOM), shared by the top view and the 3D view, so both
// always show the same state. Positions in cm, angles in radians (display)
// and hundredths of a degree (variant), like the file format.
(function () {
  'use strict';
  const MV = typeof module === 'object' && module.exports ? require('../core/mapvar.js') : globalThis.SBME.mapvar;
  const LD = typeof module === 'object' && module.exports ? require('../core/locdata.js') : globalThis.SBME.locdata;
  const { SET } = MV;

  // Simplified shapes: the map tables hold no sizes (those are in the 3D models,
  // which the editor does not read). Sizes in metres [width, height, depth].
  const SHAPES = {
    base: { r: 22, h: 18 },
    part: { 0x3ac: [14, 10, 14], 0x3ae: [24, 12, 18], 0x3b0: [10, 28, 10], 0x3b2: [30, 6, 10] },
    partDefault: [16, 10, 16],
  };
  const MODE_BIT = [MV.MODE.conquest, MV.MODE.battle_royal, MV.MODE.capture_the_container];

  const findBase = (v, id) => v.bases.find((e) => e.id === id) || null;
  const findStart = (v, id) => v.starts.find((e) => e.id === id) || null;

  const findBuilding = (v, index) => (v.buildings || []).find((e) => e.index === index) || null;
  const sceneObjects = (md) => md.bases.concat(md.parts).map((o) => ({ kind: o.kind, index: o.index, baseId: o.baseId, type: o.type, x: o.x, z: o.z, yaw: o.yaw, side: o.side, strength: o.strength, src: o }));

  // Display state for one map and one rule mode (0 conquest, 1 battle royal, 2 capture the container)
  function display(md, v, mode) {
    const objs = sceneObjects(md);
    const applies = v.map === md.map;
    const st = {};
    const moved = applies ? MV.applyToObjects(v, objs, st) : objs;
    const ctcSide = (id) => (md.ctc && id < md.ctc.sides.length ? md.ctc.sides[id] : null);
    const bases = [], parts = [];
    for (const o of moved) {
      if (o.kind === 'part') {
        parts.push({
          id: o.index, index: o.index, type: o.type, x: o.x, z: o.z, yaw: o.yaw, moved: !!o.moved, changed: o.single || 0,
          ox: o.src.x, oz: o.src.z, size: SHAPES.part[o.type] || SHAPES.partDefault,
        });
        continue;
      }
      const e = applies ? findBase(v, o.baseId) : null;
      const orig = o.src;
      const origSide = mode === 2 && ctcSide(o.baseId) !== null ? ctcSide(o.baseId) : orig.side;
      bases.push({
        id: o.baseId, x: o.x, z: o.z, yaw: o.yaw,
        side: e && (e.set & SET.SIDE) ? e.side : origSide, origSide,
        strength: e && (e.set & SET.STRENGTH) ? e.strength : orig.strength, origStrength: orig.strength,
        ox: orig.x, oz: orig.z, oyaw: orig.yaw,
        changed: e ? e.set : 0,
      });
    }
    const starts = [];
    for (const s of md.starts || []) {
      const e = applies ? findStart(v, s.id) : null;
      const d = { id: s.id, x: s.x, y: s.y, z: s.z, yaw: s.yaw, ox: s.x, oz: s.z, changed: e ? e.set : 0 };
      if (e && (e.set & SET.POS)) { d.x = e.x_cm; d.z = e.z_cm; if (e.set & SET.Y) d.y = e.y_cm; }
      if (e && (e.set & SET.YAW)) d.yaw = MV.cdegToRad(e.yaw_cdeg);
      starts.push(d);
    }
    const orighome = md.ctc ? md.ctc.home.slice() : null;
    const home = applies && v.ctc_home ? v.ctc_home.slice() : orighome;
    const missing = applies ? v.bases.filter((e) => !md.bases.some((b) => b.baseId === e.id)).map((e) => e.id) : [];
    const startsMissing = applies && v.starts.length && !(md.starts && md.startsEnabled);
    return {
      map: md.map, mode, applies, applyInMode: applies && !!(v.modes & MODE_BIT[mode]),
      bases, parts, starts: mode === 1 ? starts : [], allStarts: starts, ctcHome: mode === 2 ? home : null, origHome: orighome,
      ground: md.ground, mapImage: md.mapImage || null, missing, startsMissing, buildingsMissing: applies ? st.missing : [],
    };
  }

  // The display item of a selection {kind: 'base'|'start'|'building', id}
  function itemOf(d, sel) {
    if (!sel) return null;
    const list = sel.kind === 'base' ? d.bases : sel.kind === 'building' ? d.parts : d.allStarts;
    return list.find((x) => x.id === sel.id) || null;
  }

  function entry(list, id, make) {
    let e = list.find((x) => x.id === id);
    if (!e) { e = make(); list.push(e); }
    return e;
  }
  // The editor writes format version 2 exactly when the variant has single buildings, else 1
  // (files without buildings keep their checksum).
  function syncVersion(v) {
    if (!v.buildings) v.buildings = [];
    v.format_version = v.buildings.length ? 2 : MV.FORMAT_VERSION_BASE;
  }
  function prune(v) {
    v.bases = v.bases.filter((e) => e.set);
    v.starts = v.starts.filter((e) => e.set & (SET.POS | SET.YAW));
    v.buildings = (v.buildings || []).filter((e) => e.set & (SET.POS | SET.YAW));
    syncVersion(v);
  }
  const norm = (c) => { c = Math.round(c) % 36000; if (c < 0) c += 36000; return c; };
  const clampCm = (c) => Math.min(MV.XZ_MAX, Math.max(MV.XZ_MIN, Math.round(c)));

  // Base edits. Return '' or a message (why the edit is not possible).
  function baseEntry(v, id) {
    if (!findBase(v, id) && v.bases.length >= MV.MAX_BASES) return null;
    return entry(v.bases, id, () => ({ id, set: 0, x_cm: 0, z_cm: 0, yaw_cdeg: 0, side: 0, strength: 0 }));
  }
  const tooMany = 'A variant can change at most ' + MV.MAX_BASES + ' bases.';

  function moveBase(v, md, id, x, z) {
    const b = md.bases.find((o) => o.baseId === id);
    if (!b) return 'Base ' + id + ' is not on this map.';
    const e = baseEntry(v, id);
    if (!e) return tooMany;
    e.x_cm = clampCm(x); e.z_cm = clampCm(z);
    if (e.x_cm === Math.round(b.x) && e.z_cm === Math.round(b.z)) e.set &= ~SET.POS; else e.set |= SET.POS;
    prune(v);
    return '';
  }
  function setBaseYaw(v, md, id, cdeg) {
    const b = md.bases.find((o) => o.baseId === id);
    if (!b) return 'Base ' + id + ' is not on this map.';
    const e = baseEntry(v, id);
    if (!e) return tooMany;
    e.yaw_cdeg = norm(cdeg);
    if (e.yaw_cdeg === MV.radToCdeg(b.yaw)) e.set &= ~SET.YAW; else e.set |= SET.YAW;
    prune(v);
    return '';
  }
  function baseYawCdeg(v, md, id) {
    const e = findBase(v, id);
    if (e && (e.set & SET.YAW)) return e.yaw_cdeg;
    const b = md.bases.find((o) => o.baseId === id);
    return b ? MV.radToCdeg(b.yaw) : 0;
  }
  function rotateBase(v, md, id, delta) { return setBaseYaw(v, md, id, baseYawCdeg(v, md, id) + delta); }
  // side: 0, 1, 2 (neutral) or null = original
  function setBaseSide(v, md, id, side) {
    if (!md.bases.some((o) => o.baseId === id)) return 'Base ' + id + ' is not on this map.';
    if (side === null) { const e = findBase(v, id); if (e) e.set &= ~SET.SIDE; prune(v); return ''; }
    const e = baseEntry(v, id);
    if (!e) return tooMany;
    e.side = side; e.set |= SET.SIDE;
    return '';
  }
  // strength: 10..490 (steps of 10), 999 (invulnerable) or null = original
  function setBaseStrength(v, md, id, strength) {
    if (!md.bases.some((o) => o.baseId === id)) return 'Base ' + id + ' is not on this map.';
    if (strength === null) { const e = findBase(v, id); if (e) e.set &= ~SET.STRENGTH; prune(v); return ''; }
    const e = baseEntry(v, id);
    if (!e) return tooMany;
    e.strength = strength; e.set |= SET.STRENGTH;
    return '';
  }
  function revertBase(v, id) { v.bases = v.bases.filter((e) => e.id !== id); return ''; }

  // Start point edits (Battle Royal). With ground data the height follows the ground.
  function moveStart(v, md, id, x, z) {
    const s = (md.starts || []).find((o) => o.id === id);
    if (!s) return 'This map has no start point ' + id + '.';
    const e = entry(v.starts, id, () => ({ id, set: 0, x_cm: 0, y_cm: 0, z_cm: 0, yaw_cdeg: 0 }));
    e.x_cm = clampCm(x); e.z_cm = clampCm(z);
    if (e.x_cm === Math.round(s.x) && e.z_cm === Math.round(s.z)) e.set &= ~(SET.POS | SET.Y);
    else {
      e.set |= SET.POS;
      if (md.ground) { e.set |= SET.Y; e.y_cm = Math.min(MV.Y_MAX, Math.max(MV.Y_MIN, Math.round(LD.heightAt(md.ground, e.x_cm, e.z_cm)))); }
      else e.set &= ~SET.Y;
    }
    prune(v);
    return '';
  }
  function startYawCdeg(v, md, id) {
    const e = findStart(v, id);
    if (e && (e.set & SET.YAW)) return e.yaw_cdeg;
    const s = (md.starts || []).find((o) => o.id === id);
    return s ? MV.radToCdeg(s.yaw) : 0;
  }
  function setStartYaw(v, md, id, cdeg) {
    const s = (md.starts || []).find((o) => o.id === id);
    if (!s) return 'This map has no start point ' + id + '.';
    const e = entry(v.starts, id, () => ({ id, set: 0, x_cm: 0, y_cm: 0, z_cm: 0, yaw_cdeg: 0 }));
    e.yaw_cdeg = norm(cdeg);
    if (e.yaw_cdeg === MV.radToCdeg(s.yaw)) e.set &= ~SET.YAW; else e.set |= SET.YAW;
    prune(v);
    return '';
  }
  function rotateStart(v, md, id, delta) { return setStartYaw(v, md, id, startYawCdeg(v, md, id) + delta); }
  function revertStart(v, id) { v.starts = v.starts.filter((e) => e.id !== id); return ''; }

  // Single buildings (format version 2), by their index in the map's object table. A building moves and turns
  // with its base until it gets its own position or heading; that one is absolute (the base no longer carries it).
  const tooManyBuildings = 'A variant can change at most ' + MV.MAX_BUILDINGS + ' single buildings.';
  const noBuilding = (index) => 'This map has no building #' + index + '.';
  // where a building stands without its own entry (with the variant's base changes)
  function inheritedBuilding(v, md, index) {
    const objs = sceneObjects(md);
    const out = v.map === md.map ? MV.applyToObjects(Object.assign({}, v, { buildings: [] }), objs) : objs;
    return out.find((o) => o.kind === 'part' && o.index === index) || null;
  }
  function buildingEntry(v, part) {
    if (!v.buildings) v.buildings = [];
    let e = findBuilding(v, part.index);
    if (!e) {
      if (v.buildings.length >= MV.MAX_BUILDINGS) return null;
      e = { index: part.index, type: part.type, set: 0, x_cm: 0, z_cm: 0, yaw_cdeg: 0 };
      v.buildings.push(e);
    }
    e.type = part.type; // the type at this index in your copy
    return e;
  }
  function moveBuilding(v, md, index, x, z) {
    const part = md.parts.find((o) => o.index === index);
    if (!part) return noBuilding(index);
    const e = buildingEntry(v, part);
    if (!e) return tooManyBuildings;
    const inh = inheritedBuilding(v, md, index);
    e.x_cm = clampCm(x); e.z_cm = clampCm(z);
    if (e.x_cm === Math.round(inh.x) && e.z_cm === Math.round(inh.z)) e.set &= ~SET.POS; else e.set |= SET.POS;
    prune(v);
    return '';
  }
  function buildingYawCdeg(v, md, index) {
    const e = findBuilding(v, index);
    if (e && (e.set & SET.YAW)) return e.yaw_cdeg;
    const inh = inheritedBuilding(v, md, index);
    return inh ? MV.radToCdeg(inh.yaw) : 0;
  }
  function setBuildingYaw(v, md, index, cdeg) {
    const part = md.parts.find((o) => o.index === index);
    if (!part) return noBuilding(index);
    const e = buildingEntry(v, part);
    if (!e) return tooManyBuildings;
    e.yaw_cdeg = norm(cdeg);
    if (e.yaw_cdeg === MV.radToCdeg(inheritedBuilding(v, md, index).yaw)) e.set &= ~SET.YAW; else e.set |= SET.YAW;
    prune(v);
    return '';
  }
  function rotateBuilding(v, md, index, delta) { return setBuildingYaw(v, md, index, buildingYawCdeg(v, md, index) + delta); }
  function revertBuilding(v, index) { v.buildings = (v.buildings || []).filter((e) => e.index !== index); syncVersion(v); return ''; }

  // Generic by selection {kind: 'base'|'start'|'building', id}
  const pick = (sel, base, start, building) => (sel.kind === 'base' ? base : sel.kind === 'building' ? building : start);
  const edit = {
    move: (v, md, sel, x, z) => pick(sel, moveBase, moveStart, moveBuilding)(v, md, sel.id, x, z),
    rotate: (v, md, sel, d) => pick(sel, rotateBase, rotateStart, rotateBuilding)(v, md, sel.id, d),
    setYaw: (v, md, sel, c) => pick(sel, setBaseYaw, setStartYaw, setBuildingYaw)(v, md, sel.id, c),
    yaw: (v, md, sel) => pick(sel, baseYawCdeg, startYawCdeg, buildingYawCdeg)(v, md, sel.id),
    revert: (v, sel) => pick(sel, revertBase, revertStart, revertBuilding)(v, sel.id),
  };

  // Text of the variant without its version number (to see whether anything changed since the last save)
  function body(v) {
    try { return MV.write(Object.assign({}, v, { variant_version: 1 })); } catch (e) { return null; }
  }

  const api = {
    SHAPES, MODE_BIT, display, itemOf, syncVersion, moveBase, setBaseYaw, rotateBase, baseYawCdeg, setBaseSide, setBaseStrength, revertBase,
    moveStart, setStartYaw, rotateStart, startYawCdeg, revertStart,
    moveBuilding, setBuildingYaw, rotateBuilding, buildingYawCdeg, revertBuilding, inheritedBuilding, edit, body,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBME = globalThis.SBME || {}; globalThis.SBME.scene = api; }
})();
