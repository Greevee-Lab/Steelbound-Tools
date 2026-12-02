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

  // Real sizes come from your own copy (locdata, boxes in the object's frame): the collision shape (ATARI.bin), or
  // for an object without a readable one the outline of its own 3D model (MODEL.bin). Where neither can be read
  // (or the files are missing) the editor falls back to these simplified shapes, drawn as "size unknown". Sizes in
  // metres [width, height, depth].
  const SHAPES = {
    base: { r: 22, h: 18 },
    part: { 0x3ac: [14, 10, 14], 0x3ae: [24, 12, 18], 0x3b0: [10, 28, 10], 0x3b2: [30, 6, 10] },
    partDefault: [16, 10, 16],
  };
  const MODE_BIT = [MV.MODE.conquest, MV.MODE.battle_royal, MV.MODE.capture_the_container];

  const findBase = (v, id) => v.bases.find((e) => e.id === id) || null;
  const findStart = (v, id) => v.starts.find((e) => e.id === id) || null;

  const findBuilding = (v, index) => (v.buildings || []).find((e) => e.index === index) || null;
  const findObject = (v, index) => (v.objects || []).find((e) => e.index === index) || null;
  const sceneObjects = (md) => md.bases.concat(md.parts, md.others || []).map((o) => ({ kind: o.kind, index: o.index, baseId: o.baseId, type: o.type, flags: o.flags, x: o.x, z: o.z, yaw: o.yaw, side: o.side, strength: o.strength, src: o }));

  // ---------------------------------------------------------------- footprints (cm, object frame -> world)
  // boxes of a display item: [{cx, cy, cz, hx, hy, hz}] in the object's frame; exact = from the game's shape
  const shapeBoxes = (shape) => shape.boxes.map((b) => ({ cx: b.cx, cy: b.cy, cz: b.cz, hx: b.hx, hy: b.hy, hz: b.hz }));
  const placeholderBox = (size) => [{ cx: 0, cy: size[1] * 50, cz: 0, hx: size[0] * 50, hy: size[1] * 50, hz: size[2] * 50 }];
  // outer radius of the footprint around the object's origin (for a quick distance test)
  const reach = (boxes) => boxes.reduce((r, b) => Math.max(r, Math.hypot(b.cx, b.cz) + Math.hypot(b.hx, b.hz)), 0);
  // world rectangles at x/z/yaw: centre, unit axes u (local x) and w (local z), half sizes. Same turn as the game:
  // x' = x cos + z sin, z' = -x sin + z cos.
  function worldRects(boxes, x, z, yaw) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return boxes.map((b) => ({ x: x + b.cx * c + b.cz * s, z: z - b.cx * s + b.cz * c, ux: c, uz: -s, wx: s, wz: c, hx: b.hx, hz: b.hz }));
  }
  const OVERLAP_SLACK_CM = 10; // touching walls do not count
  const WALL_HALF_CM = 25;      // a wall (a polygon standing upright, no depth) counts as 50 cm thick
  function rectsOverlap(a, b) {
    const ha = [Math.max(WALL_HALF_CM, a.hx) - OVERLAP_SLACK_CM, Math.max(WALL_HALF_CM, a.hz) - OVERLAP_SLACK_CM];
    const hb = [Math.max(WALL_HALF_CM, b.hx) - OVERLAP_SLACK_CM, Math.max(WALL_HALF_CM, b.hz) - OVERLAP_SLACK_CM];
    const dx = b.x - a.x, dz = b.z - a.z;
    for (const [nx, nz] of [[a.ux, a.uz], [a.wx, a.wz], [b.ux, b.uz], [b.wx, b.wz]]) {
      const ra = ha[0] * Math.abs(a.ux * nx + a.uz * nz) + ha[1] * Math.abs(a.wx * nx + a.wz * nz);
      const rb = hb[0] * Math.abs(b.ux * nx + b.uz * nz) + hb[1] * Math.abs(b.wx * nx + b.wz * nz);
      if (Math.abs(dx * nx + dz * nz) >= ra + rb) return false;
    }
    return true;
  }
  // do two items (with exact shapes) overlap when standing at pa / pb ({x, z, yaw})?
  function footprintsOverlap(A, pa, B, pb) {
    if (Math.hypot(pa.x - pb.x, pa.z - pb.z) >= A.reach + B.reach) return false;
    const ra = worldRects(A.boxes, pa.x, pa.z, pa.yaw), rb = worldRects(B.boxes, pb.x, pb.z, pb.yaw);
    return ra.some((a) => rb.some((b) => rectsOverlap(a, b)));
  }
  const nowAt = (o) => ({ x: o.x, z: o.z, yaw: o.yaw });
  const origAt = (o) => ({ x: o.ox, z: o.oz, yaw: o.oyaw });
  // New overlaps of the moved or turned items with anything standing on the map (only items with a real shape).
  // An overlap that the original layout already has is not reported. Only a hint: the game does not check it.
  function findOverlaps(d) {
    const all = d.bases.map((o) => ['base', o]).concat(d.parts.map((o) => ['building', o]), d.others.map((o) => ['object', o]))
      .filter(([, o]) => o.exact);
    const changed = all.filter(([, o]) => o.x !== o.ox || o.z !== o.oz || o.yaw !== o.oyaw);
    const out = [], seen = new Set();
    for (const [ka, A] of changed) {
      for (const [kb, B] of all) {
        if (A === B) continue;
        const key = ka < kb || (ka === kb && A.id < B.id) ? ka + A.id + '|' + kb + B.id : kb + B.id + '|' + ka + A.id;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!footprintsOverlap(A, nowAt(A), B, nowAt(B))) continue;
        if (footprintsOverlap(A, origAt(A), B, origAt(B))) continue;
        out.push({ a: { kind: ka, id: A.id }, b: { kind: kb, id: B.id } });
        A.overlap = true; B.overlap = true;
      }
    }
    return out;
  }

  // Display state for one map and one rule mode (0 conquest, 1 battle royal, 2 capture the container)
  function display(md, v, mode) {
    const objs = sceneObjects(md);
    const applies = v.map === md.map;
    const st = {};
    const moved = applies ? MV.applyToObjects(v, objs, st) : objs;
    const ctcSide = (id) => (md.ctc && id < md.ctc.sides.length ? md.ctc.sides[id] : null);
    const bases = [], parts = [], others = [];
    for (const o of moved) {
      if (o.kind === 'part' || o.kind === 'other') {
        const shape = o.src.shape;
        const size = shape ? [(shape.max[0] - shape.min[0]) / 100, (shape.max[1] - shape.min[1]) / 100, (shape.max[2] - shape.min[2]) / 100]
          : (SHAPES.part[o.type] || SHAPES.partDefault);
        const boxes = shape ? shapeBoxes(shape) : placeholderBox(size);
        const item = {
          id: o.index, index: o.index, type: o.type, x: o.x, z: o.z, yaw: o.yaw, moved: !!o.moved, changed: o.single || 0,
          ox: o.src.x, oz: o.src.z, oyaw: o.src.yaw, size, boxes, exact: !!shape, reach: reach(boxes),
          sizeFrom: shape ? shape.source : null, approx: !!(shape && shape.approx),
        };
        if (o.kind === 'part') parts.push(item);
        else { item.movable = o.flags === 0 && MV.isMovableObjectType(o.type); item.fixed = item.movable ? '' : fixedReason(o.index, o.flags); others.push(item); }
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
        boxes: orig.shape ? shapeBoxes(orig.shape) : [], exact: !!orig.shape, reach: orig.shape ? reach(shapeBoxes(orig.shape)) : 0,
        sizeFrom: orig.shape ? orig.shape.source : null, approx: !!(orig.shape && orig.shape.approx),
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
    const d = {
      map: md.map, mode, applies, applyInMode: applies && !!(v.modes & MODE_BIT[mode]),
      bases, parts, others, starts: mode === 1 ? starts : [], allStarts: starts, ctcHome: mode === 2 ? home : null, origHome: orighome,
      ground: md.ground, mapImage: md.mapImage || null, missing, startsMissing, buildingsMissing: applies ? st.missing : [],
      objectsMissing: applies ? st.objectsMissing || [] : [], realSizes: !!md.shapes,
    };
    d.overlaps = findOverlaps(d);
    return d;
  }

  // The display item of a selection {kind: 'base'|'start'|'building', id}
  function itemOf(d, sel) {
    if (!sel) return null;
    const list = sel.kind === 'base' ? d.bases : sel.kind === 'building' ? d.parts : sel.kind === 'object' ? d.others : d.allStarts;
    return list.find((x) => x.id === sel.id) || null;
  }

  function entry(list, id, make) {
    let e = list.find((x) => x.id === id);
    if (!e) { e = make(); list.push(e); }
    return e;
  }
  // The editor writes format version 3 exactly when the variant moves other objects, 2 when it has single buildings,
  // else 1 (files without these keep their checksum).
  function syncVersion(v) {
    if (!v.buildings) v.buildings = [];
    if (!v.objects) v.objects = [];
    v.format_version = v.objects.length ? 3 : v.buildings.length ? 2 : MV.FORMAT_VERSION_BASE;
  }
  function prune(v) {
    v.bases = v.bases.filter((e) => e.set);
    v.starts = v.starts.filter((e) => e.set & (SET.POS | SET.YAW));
    v.buildings = (v.buildings || []).filter((e) => e.set & (SET.POS | SET.YAW));
    v.objects = (v.objects || []).filter((e) => e.set & (SET.POS | SET.YAW));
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

  // Other map objects (format version 3), by their index in the map's object table: scenery and obstacles the game
  // puts back on the ground after the change (flags 0). Objects that keep their own height cannot move.
  const tooManyObjects = 'A variant can move at most ' + MV.MAX_OBJECTS + ' other objects.';
  const noObject = (index) => 'This map has no object #' + index + '.';
  // why an object cannot move: flag 0x1 keeps the table height (it would float or sink), other flags mark the game's own
  // system and mission objects (start markers, container posts, ...), which the format leaves alone
  const fixedReason = (index, flags) => 'Object #' + index + (flags === 0x1
    ? ' keeps its own height in the game (it is not put back on the ground), so it cannot be moved.'
    : ' is a special object of the game (system or mission object), so it cannot be moved.');
  function movableObject(md, index) {
    const o = (md.others || []).find((x) => x.index === index);
    if (!o) return { err: noObject(index) };
    if (o.flags !== 0 || !MV.isMovableObjectType(o.type)) return { err: fixedReason(index, o.flags) };
    return { o };
  }
  function objectEntry(v, o) {
    if (!v.objects) v.objects = [];
    let e = findObject(v, o.index);
    if (!e) {
      if (v.objects.length >= MV.MAX_OBJECTS) return null;
      e = { index: o.index, type: o.type, set: 0, x_cm: 0, z_cm: 0, yaw_cdeg: 0 };
      v.objects.push(e);
    }
    e.type = o.type;
    return e;
  }
  function moveObject(v, md, index, x, z) {
    const r = movableObject(md, index);
    if (r.err) return r.err;
    const e = objectEntry(v, r.o);
    if (!e) return tooManyObjects;
    e.x_cm = clampCm(x); e.z_cm = clampCm(z);
    if (e.x_cm === Math.round(r.o.x) && e.z_cm === Math.round(r.o.z)) e.set &= ~SET.POS; else e.set |= SET.POS;
    prune(v);
    return '';
  }
  function objectYawCdeg(v, md, index) {
    const e = findObject(v, index);
    if (e && (e.set & SET.YAW)) return e.yaw_cdeg;
    const o = (md.others || []).find((x) => x.index === index);
    return o ? MV.radToCdeg(o.yaw) : 0;
  }
  function setObjectYaw(v, md, index, cdeg) {
    const r = movableObject(md, index);
    if (r.err) return r.err;
    const e = objectEntry(v, r.o);
    if (!e) return tooManyObjects;
    e.yaw_cdeg = norm(cdeg);
    if (e.yaw_cdeg === MV.radToCdeg(r.o.yaw)) e.set &= ~SET.YAW; else e.set |= SET.YAW;
    prune(v);
    return '';
  }
  function rotateObject(v, md, index, delta) { return setObjectYaw(v, md, index, objectYawCdeg(v, md, index) + delta); }
  function revertObject(v, index) { v.objects = (v.objects || []).filter((e) => e.index !== index); syncVersion(v); return ''; }

  // Generic by selection {kind: 'base'|'start'|'building'|'object', id}
  const pick = (sel, base, start, building, object) => (sel.kind === 'base' ? base : sel.kind === 'building' ? building : sel.kind === 'object' ? object : start);
  const edit = {
    move: (v, md, sel, x, z) => pick(sel, moveBase, moveStart, moveBuilding, moveObject)(v, md, sel.id, x, z),
    rotate: (v, md, sel, d) => pick(sel, rotateBase, rotateStart, rotateBuilding, rotateObject)(v, md, sel.id, d),
    setYaw: (v, md, sel, c) => pick(sel, setBaseYaw, setStartYaw, setBuildingYaw, setObjectYaw)(v, md, sel.id, c),
    yaw: (v, md, sel) => pick(sel, baseYawCdeg, startYawCdeg, buildingYawCdeg, objectYawCdeg)(v, md, sel.id),
    revert: (v, sel) => pick(sel, revertBase, revertStart, revertBuilding, revertObject)(v, sel.id),
  };
  // A readable name of an item in messages
  const itemName = (sel) => (sel.kind === 'base' ? 'base ' + sel.id : sel.kind === 'building' ? 'building #' + sel.id : sel.kind === 'object' ? 'object #' + sel.id : 'start point ' + sel.id);
  // The overlaps that involve an item
  const overlapsOf = (d, sel) => (d.overlaps || []).filter((p) => (p.a.kind === sel.kind && p.a.id === sel.id) || (p.b.kind === sel.kind && p.b.id === sel.id))
    .map((p) => (p.a.kind === sel.kind && p.a.id === sel.id ? p.b : p.a));

  // Text of the variant without its version number (to see whether anything changed since the last save)
  function body(v) {
    try { return MV.write(Object.assign({}, v, { variant_version: 1 })); } catch (e) { return null; }
  }

  const api = {
    SHAPES, MODE_BIT, display, itemOf, syncVersion, moveBase, setBaseYaw, rotateBase, baseYawCdeg, setBaseSide, setBaseStrength, revertBase,
    moveStart, setStartYaw, rotateStart, startYawCdeg, revertStart,
    moveBuilding, setBuildingYaw, rotateBuilding, buildingYawCdeg, revertBuilding, inheritedBuilding, edit, body,
    moveObject, setObjectYaw, rotateObject, objectYawCdeg, revertObject, itemName, overlapsOf,
    worldRects, rectsOverlap, footprintsOverlap, findOverlaps, OVERLAP_SLACK_CM,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBME = globalThis.SBME || {}; globalThis.SBME.scene = api; }
})();
