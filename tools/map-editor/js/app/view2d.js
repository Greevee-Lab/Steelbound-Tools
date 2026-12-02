// SPDX-License-Identifier: GPL-3.0-or-later
// view2d.js - top view of a map on a canvas: the map image of your copy and/or
// the ground height as shaded relief (or a plain grid without either), the
// bases with their buildings, the other map objects (scenery, obstacles), the
// Battle Royal start points and the Capture the Container home bases. Buildings
// and objects show their real footprint from your copy's collision shapes, or
// from their 3D models where they have none; without either they are drawn
// dashed ("size unknown").
// North (+z) is up, x grows to the right; a heading of 0 points up and turns
// clockwise, like a compass.
(function () {
  'use strict';
  const WORLD_M = 14000;
  const COLORS = { side: ['#4f8fd6', '#d65b52', '#b9b9a0'], start: '#5fb36b', sel: '#e0bd63', home: ['#59c3c3', '#c36bc3'], part: '#c9ced6', partMoved: '#e0bd63', partSingle: '#f0883c', other: '#8f969e', otherFixed: '#5d6268', overlap: '#ff4d4d' };

  function sideColor(s) { return COLORS.side[s === 0 || s === 1 ? s : 2]; }

  // ground (Float32Array 280*280, cm) -> canvas 280x280 with shaded relief
  function reliefCanvas(ground, grid) {
    const c = document.createElement('canvas');
    c.width = grid; c.height = grid;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(grid, grid);
    let lo = Infinity, hi = -Infinity;
    for (const h of ground) { if (h < lo) lo = h; if (h > hi) hi = h; }
    const span = Math.max(1, hi - lo);
    const H = (i, j) => ground[Math.min(grid - 1, Math.max(0, j)) * grid + Math.min(grid - 1, Math.max(0, i))];
    for (let j = 0; j < grid; j++) {
      for (let i = 0; i < grid; i++) {
        const h = H(i, j);
        const dx = (H(i + 1, j) - H(i - 1, j)) / 10000, dz = (H(i, j + 1) - H(i, j - 1)) / 10000;
        const shade = Math.max(0.35, Math.min(1.25, 0.85 + (-dx + dz) * 1.6)); // light from the north-west
        const t = (h - lo) / span;
        const r = (60 + 120 * t) * shade, g = (78 + 95 * t) * shade, b = (52 + 70 * t) * shade;
        const o = ((grid - 1 - j) * grid + i) * 4; // north up
        img.data[o] = Math.min(255, r); img.data[o + 1] = Math.min(255, g); img.data[o + 2] = Math.min(255, b); img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  // map image {w, h, rgba} (row 0 = north) -> canvas
  function imageCanvas(im) {
    const c = document.createElement('canvas');
    c.width = im.w; c.height = im.h;
    c.getContext('2d').putImageData(new ImageData(im.rgba, im.w, im.h), 0, 0);
    return c;
  }

  const BG_MODES = ['map', 'relief', 'both'];
  const PICK_PARTS_SCALE = 0.35; // px per m
  const SHOW_OTHERS_SCALE = 0.1;  // other objects are drawn from this zoom on (px per m)

  // Draw the boxes of an item (object frame, cm) at its place: filled; dashed when the size is unknown; red outline
  // for a new overlap. k = px per cm.
  // the boxes of an item as one path (filled once: overlapping polygons of one building do not darken each other)
  function drawBoxes(ctx, o, k, fill, alpha) {
    ctx.beginPath();
    for (const b of o.boxes) {
      const w = Math.max(1.5, 2 * b.hx * k), l = Math.max(1.5, 2 * b.hz * k);
      ctx.rect(b.cx * k - w / 2, -b.cz * k - l / 2, w, l);
    }
    ctx.fillStyle = fill;
    ctx.globalAlpha = o.exact === false ? alpha * 0.45 : alpha;
    ctx.fill('nonzero');
    if (o.exact === false) { ctx.globalAlpha = alpha; ctx.setLineDash([3, 3]); ctx.strokeStyle = fill; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]); }
    if (o.overlap) { ctx.globalAlpha = 1; ctx.strokeStyle = COLORS.overlap; ctx.lineWidth = 2; ctx.stroke(); }
    ctx.globalAlpha = 1;
  }
  // Is the screen offset (dx, dy) from the item's place inside one of its boxes (+ slack px)?
  function insideBoxes(o, dx, dy, k, slack) {
    const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
    const lx = dx * c + dy * s, ly = -dx * s + dy * c; // screen frame of the item (y down = -z)
    return o.boxes.some((b) => Math.abs(lx - b.cx * k) <= Math.max(0.75, b.hx * k) + slack && Math.abs(ly + b.cz * k) <= Math.max(0.75, b.hz * k) + slack);
  }

  class View2D {
    constructor(canvas, cb) {
      this.c = canvas;
      this.ctx = canvas.getContext('2d');
      this.cb = cb;
      this.d = null;
      this.sel = null;
      this.scale = 0.05; // px per m
      this.cx = WORLD_M / 2; this.cz = WORLD_M / 2;
      this.relief = null; this.reliefFor = null;
      this.mapCanvas = null; this.mapFor = null;
      this.bg = 'both'; this.mapAlpha = 0.7; // background: map image, relief or both (image over relief)
      this.drag = null;
      this._raf = 0;
      canvas.tabIndex = 0;
      canvas.addEventListener('pointerdown', (e) => this.down(e));
      canvas.addEventListener('pointermove', (e) => this.move(e));
      canvas.addEventListener('pointerup', (e) => this.up(e));
      canvas.addEventListener('pointercancel', (e) => this.up(e));
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    }
    resize() {
      const r = this.c.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = Math.max(10, r.width); this.h = Math.max(10, r.height);
      this.c.width = Math.round(this.w * dpr); this.c.height = Math.round(this.h * dpr);
      this.c.style.width = this.w + 'px'; this.c.style.height = this.h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.autoFit && this.d) this.fit();
      this.render();
    }
    set(d, sel) {
      const newMap = !this.d || this.d.map !== d.map;
      this.d = d; this.sel = sel;
      if (d.ground !== this.reliefFor) { this.relief = d.ground ? reliefCanvas(d.ground, 280) : null; this.reliefFor = d.ground; }
      if (d.mapImage !== this.mapFor) { this.mapCanvas = d.mapImage ? imageCanvas(d.mapImage) : null; this.mapFor = d.mapImage; }
      if (newMap) this.fit();
      this.render();
    }
    // background: mode 'map' | 'relief' | 'both', alpha 0..1 = opacity of the map image
    setBackground(mode, alpha) {
      if (BG_MODES.indexOf(mode) >= 0) this.bg = mode;
      if (Number.isFinite(alpha)) this.mapAlpha = Math.min(1, Math.max(0, alpha));
      this.render();
    }
    // what is drawn now: without a readable map image only the relief
    shownBackground() { return this.mapCanvas ? this.bg : 'relief'; }
    fit() {
      this.autoFit = true; // until the user zooms or pans, a new size fits the map again
      if (!this.w) return;
      this.scale = Math.min(this.w, this.h) / (WORLD_M * 1.04);
      this.cx = WORLD_M / 2; this.cz = WORLD_M / 2;
    }
    focus(xcm, zcm) { this.autoFit = false; this.cx = xcm / 100; this.cz = zcm / 100; this.render(); }
    // world cm <-> screen px
    sx(xcm) { return (xcm / 100 - this.cx) * this.scale + this.w / 2; }
    sy(zcm) { return this.h / 2 - (zcm / 100 - this.cz) * this.scale; }
    wx(px) { return ((px - this.w / 2) / this.scale + this.cx) * 100; }
    wz(py) { return ((this.h / 2 - py) / this.scale + this.cz) * 100; }
    // screen position of an item (for tests and the 3D sync)
    screenOf(kind, id) {
      const o = this.item({ kind, id });
      if (!o) return null;
      if ((kind === 'building' || kind === 'object') && o.boxes.length) { // the middle of its first box
        const bx = o.boxes[0], c = Math.cos(o.yaw), s = Math.sin(o.yaw);
        return { x: this.sx(o.x + bx.cx * c + bx.cz * s), y: this.sy(o.z - bx.cx * s + bx.cz * c) };
      }
      return { x: this.sx(o.x), y: this.sy(o.z) };
    }
    // single buildings can be picked from this zoom on (a 14 m building is then at least 5 px wide)
    partsPickable() { return this.scale >= PICK_PARTS_SCALE; }
    // display item of a selection {kind: 'base'|'start'|'building'|'object', id}
    item(sel) {
      const list = sel.kind === 'base' ? this.d.bases : sel.kind === 'building' ? this.d.parts : sel.kind === 'object' ? this.d.others : this.d.starts;
      return list.find((x) => x.id === sel.id) || null;
    }
    render() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
    }
    draw() {
      const ctx = this.ctx, d = this.d;
      ctx.fillStyle = '#101214';
      ctx.fillRect(0, 0, this.w, this.h);
      if (!d) return;
      const x0 = this.sx(0), y0 = this.sy(WORLD_M * 100), size = WORLD_M * this.scale;
      const bg = this.shownBackground();
      ctx.imageSmoothingEnabled = true;
      if (bg !== 'map' && this.relief) ctx.drawImage(this.relief, x0, y0, size, size);
      else { ctx.fillStyle = bg === 'map' ? '#101214' : '#1f2a22'; ctx.fillRect(x0, y0, size, size); }
      if (bg !== 'relief') {
        // the image covers the whole 14 km square, one pixel per ground cell (same placement as the relief)
        ctx.globalAlpha = this.mapAlpha;
        ctx.drawImage(this.mapCanvas, x0, y0, size, size);
        ctx.globalAlpha = 1;
      }
      // grid: 1 km, finer when zoomed in
      const step = this.scale > 0.6 ? 100 : this.scale > 0.15 ? 500 : 1000;
      ctx.lineWidth = 1;
      for (let m = 0; m <= WORLD_M; m += step) {
        ctx.strokeStyle = m % 1000 === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.07)';
        const X = Math.round(this.sx(m * 100)) + 0.5, Y = Math.round(this.sy(m * 100)) + 0.5;
        ctx.beginPath(); ctx.moveTo(X, y0); ctx.lineTo(X, y0 + size); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x0, Y); ctx.lineTo(x0 + size, Y); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.font = '11px system-ui, sans-serif';
      for (let km = 0; km <= 14; km += 2) {
        ctx.fillText(km + ' km', this.sx(km * 100000) + 3, Math.min(this.h - 4, y0 + size + 13));
      }
      ctx.strokeStyle = 'rgba(224,189,99,0.6)';
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, size, size);
      const px = (m) => Math.max(1.5, m * this.scale);
      // buildings: moved with the base, or on their own (single building change); zoomed in far enough to pick
      // them, they are drawn over the bases (what you see is what a click picks)
      const partsOnTop = this.partsPickable();
      if (this.scale >= SHOW_OTHERS_SCALE || (this.sel && this.sel.kind === 'object')) this.drawOthers();
      if (!partsOnTop) this.drawParts(px);
      this.drawBases(px);
      if (partsOnTop) this.drawParts(px);
      this.drawStarts();
    }
    drawOthers() {
      const ctx = this.ctx, d = this.d, k = this.scale / 100;
      for (const o of d.others || []) {
        const isSel = this.sel && this.sel.kind === 'object' && this.sel.id === o.id;
        if (o.changed & 1) {
          ctx.save(); ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(240,136,60,0.6)';
          ctx.beginPath(); ctx.moveTo(this.sx(o.ox), this.sy(o.oz)); ctx.lineTo(this.sx(o.x), this.sy(o.z)); ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.translate(this.sx(o.x), this.sy(o.z));
        ctx.rotate(o.yaw);
        drawBoxes(ctx, o, k, o.changed ? COLORS.partSingle : o.movable ? COLORS.other : COLORS.otherFixed, 0.8);
        if (isSel) {
          const m = Math.max(8, o.reach * k) + 3;
          ctx.lineWidth = 2.5; ctx.strokeStyle = COLORS.sel; ctx.setLineDash([]);
          ctx.strokeRect(-m, -m, 2 * m, 2 * m);
          ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -m - 6); ctx.stroke(); // heading
        }
        ctx.restore();
      }
    }
    drawParts(px) {
      const ctx = this.ctx, d = this.d;
      for (const p of d.parts) {
        const isSel = this.sel && this.sel.kind === 'building' && this.sel.id === p.id;
        if ((p.changed & 1) && (isSel || this.scale > 0.15)) { // original place of a building moved on its own
          ctx.save();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = 'rgba(240,136,60,0.6)';
          ctx.beginPath(); ctx.moveTo(this.sx(p.ox), this.sy(p.oz)); ctx.lineTo(this.sx(p.x), this.sy(p.z)); ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.translate(this.sx(p.x), this.sy(p.z));
        ctx.rotate(p.yaw);
        drawBoxes(ctx, p, this.scale / 100, p.changed ? COLORS.partSingle : p.moved ? COLORS.partMoved : COLORS.part, 0.85);
        if (isSel) {
          ctx.lineWidth = 2.5; ctx.strokeStyle = COLORS.sel; ctx.setLineDash([]);
          const m = Math.max(px(p.size[0]), px(p.size[2]), p.reach * this.scale / 50, 8) / 2 + 3;
          ctx.strokeRect(-m, -m, 2 * m, 2 * m);
          ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -m - 6); ctx.stroke(); // heading
        }
        ctx.restore();
      }
    }
    drawBases(px) {
      const ctx = this.ctx, d = this.d;
      // bases: original place of changed bases as a dashed ghost
      for (const b of d.bases) {
        if (!(b.changed & 1)) continue;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath(); ctx.arc(this.sx(b.ox), this.sy(b.oz), Math.max(7, px(60)), 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(this.sx(b.ox), this.sy(b.oz)); ctx.lineTo(this.sx(b.x), this.sy(b.z)); ctx.stroke();
        ctx.restore();
      }
      // the base's own structure (real footprint) under its marker
      for (const b of d.bases) {
        if (!b.exact) continue;
        ctx.save();
        ctx.translate(this.sx(b.x), this.sy(b.z));
        ctx.rotate(b.yaw);
        drawBoxes(ctx, b, this.scale / 100, sideColor(b.side), 0.45);
        ctx.restore();
      }
      const home = d.ctcHome;
      for (const b of d.bases) {
        const X = this.sx(b.x), Y = this.sy(b.z), r = Math.max(8, px(60));
        const isSel = this.sel && this.sel.kind === 'base' && this.sel.id === b.id;
        if (home) {
          const k = home.indexOf(b.id);
          if (k >= 0) {
            ctx.strokeStyle = COLORS.home[k]; ctx.lineWidth = 4;
            ctx.beginPath(); ctx.arc(X, Y, r + 6, 0, Math.PI * 2); ctx.stroke();
            ctx.fillStyle = COLORS.home[k]; ctx.font = 'bold 12px system-ui, sans-serif';
            ctx.fillText(k ? 'B' : 'A', X + r + 8, Y - r);
          }
        }
        ctx.fillStyle = sideColor(b.side);
        ctx.globalAlpha = 0.9;
        ctx.beginPath(); ctx.arc(X, Y, r, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.lineWidth = isSel ? 3 : 1.5;
        ctx.strokeStyle = isSel ? COLORS.sel : 'rgba(0,0,0,0.6)';
        ctx.stroke();
        // heading
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X + Math.sin(b.yaw) * (r + 7), Y - Math.cos(b.yaw) * (r + 7)); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.fillText(String(b.id), X - (b.id > 9 ? 7 : 3), Y + 4);
        if (b.changed) { ctx.fillStyle = COLORS.sel; ctx.beginPath(); ctx.arc(X + r * 0.75, Y - r * 0.75, 3.5, 0, Math.PI * 2); ctx.fill(); }
      }
    }
    drawStarts() {
      const ctx = this.ctx, d = this.d;
      // start points
      for (const s of d.starts) {
        const X = this.sx(s.x), Y = this.sy(s.z);
        const isSel = this.sel && this.sel.kind === 'start' && this.sel.id === s.id;
        ctx.save();
        ctx.translate(X, Y);
        ctx.rotate(s.yaw);
        ctx.fillStyle = COLORS.start;
        ctx.strokeStyle = isSel ? COLORS.sel : 'rgba(0,0,0,0.7)';
        ctx.lineWidth = isSel ? 3 : 1.2;
        ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(7, 7); ctx.lineTo(-7, 7); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.restore();
        ctx.fillStyle = '#e8f5ea'; ctx.font = '11px system-ui, sans-serif';
        ctx.fillText('S' + s.id, X + 9, Y + 4);
      }
    }
    hit(px, py) {
      const d = this.d;
      if (!d) return null;
      let best = null, bd = Infinity;
      const consider = (kind, id, o, rad) => {
        const dx = this.sx(o.x) - px, dy = this.sy(o.z) - py, q = dx * dx + dy * dy;
        if (q <= rad * rad && q < bd) { bd = q; best = { kind, id }; }
      };
      for (const s of d.starts) consider('start', s.id, s, 14);
      for (const b of d.bases) consider('base', b.id, b, Math.max(8, 60 * this.scale) + 4);
      if ((best && best.kind === 'start') || !this.partsPickable()) return best;
      // buildings (drawn over the bases when pickable), then other objects: inside a turned box, 3 px of slack
      const k = this.scale / 100;
      let pb = null, pd = Infinity;
      for (const p of d.parts) {
        const dx = px - this.sx(p.x), dy = py - this.sy(p.z);
        if (dx * dx + dy * dy < pd && insideBoxes(p, dx, dy, k, 3)) { pd = dx * dx + dy * dy; pb = { kind: 'building', id: p.id }; }
      }
      if (pb) return pb;
      for (const o of d.others || []) {
        const dx = px - this.sx(o.x), dy = py - this.sy(o.z);
        if (dx * dx + dy * dy < pd && insideBoxes(o, dx, dy, k, 3)) { pd = dx * dx + dy * dy; pb = { kind: 'object', id: o.id }; }
      }
      return best || pb;
    }
    pos(e) { const r = this.c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    down(e) {
      this.c.focus();
      const p = this.pos(e);
      this.c.setPointerCapture(e.pointerId);
      if (e.button === 0) {
        const h = this.hit(p.x, p.y);
        if (h) {
          this.cb.onSelect(h);
          const o = this.item(h);
          this.drag = { mode: 'item', sel: h, sx: p.x, sy: p.y, ox: o.x - this.wx(p.x), oz: o.z - this.wz(p.y), moved: false };
          return;
        }
      }
      this.drag = { mode: 'pan', sx: p.x, sy: p.y, cx: this.cx, cz: this.cz, moved: false, click: e.button === 0 };
    }
    move(e) {
      if (!this.drag) return;
      const p = this.pos(e);
      const dr = this.drag;
      if (Math.abs(p.x - dr.sx) + Math.abs(p.y - dr.sy) > 3) dr.moved = true;
      if (!dr.moved) return;
      if (dr.mode === 'item') this.cb.onMove(dr.sel, this.wx(p.x) + dr.ox, this.wz(p.y) + dr.oz, 'drag');
      else { this.autoFit = false; this.cx = dr.cx - (p.x - dr.sx) / this.scale; this.cz = dr.cz + (p.y - dr.sy) / this.scale; this.render(); }
    }
    up(e) {
      const dr = this.drag;
      this.drag = null;
      if (!dr) return;
      if (dr.mode === 'item' && dr.moved) this.cb.onMove(dr.sel, null, null, 'end');
      if (dr.mode === 'pan' && !dr.moved && dr.click) this.cb.onSelect(null);
    }
    wheel(e) {
      e.preventDefault();
      this.autoFit = false;
      const p = this.pos(e);
      const wx = this.wx(p.x) / 100, wz = this.wz(p.y) / 100;
      const f = Math.pow(1.0015, -e.deltaY);
      this.scale = Math.min(8, Math.max(0.02, this.scale * f));
      // keep the point under the cursor in place
      this.cx = wx - (p.x - this.w / 2) / this.scale;
      this.cz = wz + (p.y - this.h / 2) / this.scale;
      this.render();
    }
  }

  const api = { View2D, COLORS, sideColor, WORLD_M, BG_MODES, PICK_PARTS_SCALE, SHOW_OTHERS_SCALE };
  globalThis.SBME = globalThis.SBME || {};
  globalThis.SBME.view2d = api;
})();
