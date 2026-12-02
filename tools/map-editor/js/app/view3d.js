// SPDX-License-Identifier: GPL-3.0-or-later
// view3d.js - simplified 3D preview with three.js: the ground from your own
// copy's height data (a flat plane with a grid without it), optionally painted
// with the map image of your copy, bases, their buildings and the other map
// objects at their real size (the boxes of your copy's collision shapes, or of
// their 3D models where they have none; dashed
// grey stand-ins where a size is unknown), start points and container home
// bases as markers. Free orbit camera and a walker's eye height; bases,
// buildings, movable objects and start points can be picked and dragged, in
// sync with the top view.
//
// Axes: three.js x = map x, y = height, z = -(map z), so north (+z on the map)
// is "forward" for a camera in the south; all in metres.
(function () {
  'use strict';
  const T = globalThis.THREE;
  const LD = globalThis.SBME.locdata;
  const V2 = globalThis.SBME.view2d;
  const SC = globalThis.SBME.scene;
  const W = 14000;
  const EYE_M = 9;

  const toV = (xcm, ycm, zcm) => new T.Vector3(xcm / 100, ycm / 100, -zcm / 100);

  class View3D {
    constructor(canvas, cb) {
      this.c = canvas;
      this.cb = cb;
      this.ok = false;
      if (!T) return;
      try {
        this.r = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
      } catch (e) { return; }
      this.ok = true;
      this.r.setClearColor(0x15181b);
      this.scene = new T.Scene();
      this.scene.fog = new T.Fog(0x15181b, 60000, 150000);
      this.cam = new T.PerspectiveCamera(50, 1, 2, 160000);
      this.scene.add(new T.HemisphereLight(0xdfe8f0, 0x3a3226, 1.6));
      const sun = new T.DirectionalLight(0xffffff, 1.6);
      sun.position.set(-0.5, 1, 0.35);
      this.scene.add(sun);
      this.groundGroup = new T.Group();
      this.objGroup = new T.Group();
      this.scene.add(this.groundGroup, this.objGroup);
      this.mats = {};
      this.geo = {
        base: new T.CylinderGeometry(SC.SHAPES.base.r, SC.SHAPES.base.r, SC.SHAPES.base.h, 28),
        nose: new T.BoxGeometry(6, 6, 18),
        box: new T.BoxGeometry(1, 1, 1),
        cone: new T.ConeGeometry(7, 20, 16).rotateX(-Math.PI / 2),
        beacon: new T.CylinderGeometry(5, 5, 220, 16),
        ring: new T.TorusGeometry(38, 2.5, 8, 48).rotateX(Math.PI / 2),
      };
      this.labels = new Map();
      this.d = null; this.sel = null; this.groundFor = undefined; this.mapFor = undefined;
      this.mapOnGround = true; this.groundMesh = null; this.groundTex = null;
      this.orbit = { tx: W / 2, ty: 0, tz: -W / 2, dist: 17000, theta: 0, phi: 0.95 };
      this.eye = null; // {x, z, yaw, pitch} in eye mode
      this.keys = new Set();
      this.drag = null;
      this.ray = new T.Raycaster();
      canvas.tabIndex = 0;
      canvas.addEventListener('pointerdown', (e) => this.down(e));
      canvas.addEventListener('pointermove', (e) => this.move(e));
      canvas.addEventListener('pointerup', (e) => this.up(e));
      canvas.addEventListener('pointercancel', (e) => this.up(e));
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
      canvas.addEventListener('keydown', (e) => { if (this.eye && /^[wasd]$/i.test(e.key)) { this.keys.add(e.key.toLowerCase()); this.render(); e.stopPropagation(); } });
      canvas.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
      canvas.addEventListener('blur', () => this.keys.clear());
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    }
    mat(color, opts) {
      const k = color + JSON.stringify(opts || {});
      if (!this.mats[k]) this.mats[k] = new T.MeshLambertMaterial(Object.assign({ color }, opts || {}));
      return this.mats[k];
    }
    resize() {
      if (!this.ok) return;
      const rc = this.c.parentElement.getBoundingClientRect();
      this.w = Math.max(10, rc.width); this.h = Math.max(10, rc.height);
      this.r.setPixelRatio(window.devicePixelRatio || 1);
      this.r.setSize(this.w, this.h, true);
      this.cam.aspect = this.w / this.h;
      this.cam.updateProjectionMatrix();
      if (this.autoOrbit) this.fitOrbit();
      this.render();
    }
    // whole map in view (from the south), until the user moves the camera
    fitOrbit() {
      this.autoOrbit = true;
      const v = this.cam.fov * Math.PI / 180, aspect = this.w && this.h ? this.w / this.h : 1;
      const hf = 2 * Math.atan(Math.tan(v / 2) * aspect);
      Object.assign(this.orbit, { tx: W / 2, tz: -W / 2, theta: 0, phi: 0.95, dist: (W * 0.62) / Math.tan(Math.min(v, hf) / 2) });
    }
    groundY(xcm, zcm) { return this.d && this.d.ground ? LD.heightAt(this.d.ground, xcm, zcm) / 100 : 0; }

    // the map image {w, h, rgba} (row 0 = north) as texture: v = 1 at the north edge (z = 14 km)
    mapTexture(im) {
      const cv = document.createElement('canvas');
      cv.width = im.w; cv.height = im.h;
      cv.getContext('2d').putImageData(new ImageData(im.rgba, im.w, im.h), 0, 0);
      const tex = new T.CanvasTexture(cv);
      tex.colorSpace = T.SRGBColorSpace;
      tex.anisotropy = Math.min(8, this.r.capabilities.getMaxAnisotropy());
      return tex;
    }
    groundMaterial() {
      const flat = !this.d || !this.d.ground;
      if (this.mapOnGround && this.groundTex) return new T.MeshLambertMaterial({ map: this.groundTex });
      return flat ? new T.MeshLambertMaterial({ color: 0x2b3a2f }) : new T.MeshLambertMaterial({ vertexColors: true });
    }
    // map image on the ground on/off (only the material changes)
    setMapOnGround(on) {
      this.mapOnGround = !!on;
      if (!this.ok || !this.groundMesh) return;
      this.groundMesh.material.dispose();
      this.groundMesh.material = this.groundMaterial();
      if (this.grid) this.grid.visible = !(this.mapOnGround && this.groundTex);
      this.render();
    }
    buildGround(ground, mapImage) {
      for (const o of this.groundGroup.children.slice()) {
        this.groundGroup.remove(o);
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      }
      if (this.groundTex) { this.groundTex.dispose(); this.groundTex = null; }
      if (mapImage) this.groundTex = this.mapTexture(mapImage);
      this.grid = null;
      if (ground) {
        const N = LD.GRID, step = LD.CELL_CM / 100;
        const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2);
        let lo = Infinity, hi = -Infinity;
        for (const h of ground) { if (h < lo) lo = h; if (h > hi) hi = h; }
        const span = Math.max(1, hi - lo);
        for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
          const k = j * N + i, h = ground[k];
          pos[3 * k] = i * step; pos[3 * k + 1] = h / 100; pos[3 * k + 2] = -j * step;
          const t = (h - lo) / span;
          col[3 * k] = (70 + 120 * t) / 255; col[3 * k + 1] = (92 + 95 * t) / 255; col[3 * k + 2] = (60 + 70 * t) / 255;
          // image pixel i covers x = i * 50 m .. (i + 1) * 50 m, like the top view
          uv[2 * k] = (i * step) / W; uv[2 * k + 1] = (j * step) / W;
        }
        const idx = new Uint32Array((N - 1) * (N - 1) * 6);
        let n = 0;
        for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
          const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
          idx[n++] = a; idx[n++] = b; idx[n++] = c; idx[n++] = b; idx[n++] = d; idx[n++] = c;
        }
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.BufferAttribute(pos, 3));
        g.setAttribute('color', new T.BufferAttribute(col, 3));
        g.setAttribute('uv', new T.BufferAttribute(uv, 2));
        g.setIndex(new T.BufferAttribute(idx, 1));
        g.computeVertexNormals();
        this.groundMesh = new T.Mesh(g, this.groundMaterial());
        this.groundGroup.add(this.groundMesh);
        this.orbit.ty = (lo + hi) / 200;
      } else {
        // flat plane; its own uv runs 0..1 west->east and south->north, like the texture
        const g = new T.PlaneGeometry(W, W).rotateX(-Math.PI / 2);
        this.groundMesh = new T.Mesh(g, this.groundMaterial());
        this.groundMesh.position.set(W / 2, 0, -W / 2);
        this.grid = new T.GridHelper(W, 28, 0x6f7d72, 0x3f4b42);
        this.grid.position.set(W / 2, 0.5, -W / 2);
        this.grid.visible = !(this.mapOnGround && this.groundTex);
        this.groundGroup.add(this.groundMesh, this.grid);
        this.orbit.ty = 0;
      }
      // map edge
      const e = new T.BufferGeometry().setFromPoints([new T.Vector3(0, 0, 0), new T.Vector3(W, 0, 0), new T.Vector3(W, 0, -W), new T.Vector3(0, 0, -W), new T.Vector3(0, 0, 0)]);
      const edge = new T.Line(e, new T.LineBasicMaterial({ color: 0xc8a24a }));
      edge.position.y = this.orbit.ty;
      this.groundGroup.add(edge);
    }
    label(text, color) {
      const k = text + color;
      if (!this.labels.has(k)) {
        const cv = document.createElement('canvas');
        cv.width = 128; cv.height = 64;
        const x = cv.getContext('2d');
        x.font = 'bold 40px system-ui, sans-serif';
        x.textAlign = 'center'; x.textBaseline = 'middle';
        x.lineWidth = 8; x.strokeStyle = 'rgba(0,0,0,0.75)'; x.strokeText(text, 64, 34);
        x.fillStyle = color; x.fillText(text, 64, 34);
        const tex = new T.CanvasTexture(cv);
        tex.colorSpace = T.SRGBColorSpace;
        // fixed size on screen (sizeAttenuation off), readable from far away and at eye height
        this.labels.set(k, new T.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
      }
      const s = new T.Sprite(this.labels.get(k));
      s.renderOrder = 10;
      return s;
    }
    set(d, sel) {
      if (!this.ok) return;
      const newMap = !this.d || this.d.map !== d.map;
      this.d = d; this.sel = sel;
      if (d.ground !== this.groundFor || d.mapImage !== this.mapFor) { this.buildGround(d.ground, d.mapImage); this.groundFor = d.ground; this.mapFor = d.mapImage; }
      if (newMap) { this.eye = null; this.cb.onEyeMode && this.cb.onEyeMode(false); this.fitOrbit(); }
      this.rebuild();
    }
    rebuild() {
      const g = this.objGroup;
      g.clear();
      this.pick = [];
      this.markers = []; // bases, start points, rings, labels: grow with the camera distance so they stay visible
      const d = this.d;
      const selColor = 0xe0bd63;
      for (const p of d.parts) {
        const color = p.overlap ? 0xff4d4d : p.changed ? 0xf0883c : p.moved ? 0xd9c27a : 0xb8bec6;
        const grp = this.boxGroup(p, p.exact ? this.mat(color) : this.mat(color, { transparent: true, opacity: 0.45 }), { kind: 'building', id: p.id });
        g.add(grp);
        if (this.sel && this.sel.kind === 'building' && this.sel.id === p.id) {
          const ring = new T.Mesh(this.geo.ring, this.mat(selColor, { emissive: 0x6b5520 }));
          ring.position.set(p.x / 100, this.groundY(p.x, p.z) + 1, -p.z / 100);
          ring.scale.setScalar(Math.max(p.size[0], p.size[2]) / 50);
          g.add(ring);
        }
      }
      this.addOthers(d.others || [], selColor);
      const H = SC.SHAPES.base.h;
      for (const b of d.bases) {
        const y = this.groundY(b.x, b.z);
        if (b.exact) g.add(this.boxGroup(b, this.mat(b.overlap ? 0xff4d4d : new T.Color(V2.sideColor(b.side)).lerp(new T.Color(0x9aa0a6), 0.55).getHex()), { kind: 'base', id: b.id }));
        const grp = new T.Group();
        grp.position.set(b.x / 100, y, -b.z / 100);
        grp.rotation.y = -b.yaw;
        const body = new T.Mesh(this.geo.base, this.mat(new T.Color(V2.sideColor(b.side)).getHex()));
        body.position.y = H / 2;
        body.userData.sel = { kind: 'base', id: b.id };
        const nose = new T.Mesh(this.geo.nose, this.mat(0xffffff));
        nose.position.set(0, H - 3, -SC.SHAPES.base.r - 6);
        grp.add(body, nose);
        g.add(grp);
        this.pick.push(body);
        this.markers.push({ o: grp, s: 1 });
        const lb = this.label(String(b.id), '#ffffff');
        lb.position.set(b.x / 100, y, -b.z / 100);
        g.add(lb);
        this.markers.push({ o: lb, s: [0.06, 0.03], lift: H + 10 });
        if (this.sel && this.sel.kind === 'base' && this.sel.id === b.id) {
          const ring = new T.Mesh(this.geo.ring, this.mat(selColor, { emissive: 0x6b5520 }));
          ring.position.set(b.x / 100, y + 2, -b.z / 100);
          g.add(ring);
          this.markers.push({ o: ring, s: 1 });
        }
        if (b.changed & 1) { // original place
          const oy = this.groundY(b.ox, b.oz);
          const ghost = new T.Mesh(this.geo.base, new T.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.35 }));
          ghost.position.set(b.ox / 100, oy + H / 2, -b.oz / 100);
          const ln = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(b.ox / 100, oy + H, -b.oz / 100), new T.Vector3(b.x / 100, y + H, -b.z / 100)]),
            new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }));
          g.add(ghost, ln);
        }
      }
      if (d.ctcHome) {
        d.ctcHome.forEach((id, k) => {
          const b = d.bases.find((x) => x.id === id);
          if (!b) return;
          const m = new T.Mesh(this.geo.beacon, new T.MeshLambertMaterial({ color: new T.Color(V2.COLORS.home[k]), transparent: true, opacity: 0.55, emissive: new T.Color(V2.COLORS.home[k]).multiplyScalar(0.4) }));
          m.position.set(b.x / 100 + 45, this.groundY(b.x, b.z) + 110, -b.z / 100);
          const lb = this.label(k ? 'B' : 'A', V2.COLORS.home[k]);
          lb.position.set(b.x / 100 + 45, this.groundY(b.x, b.z), -b.z / 100);
          g.add(m, lb);
          m.position.y = this.groundY(b.x, b.z);
          this.markers.push({ o: m, s: 1, lift: 110 }, { o: lb, s: [0.07, 0.035], lift: 240 });
        });
      }
      for (const s of d.starts) {
        const y = (s.changed & 16) || !this.d.ground ? s.y / 100 : Math.max(s.y / 100, this.groundY(s.x, s.z));
        const m = new T.Mesh(this.geo.cone, this.mat(0x5fb36b, { emissive: 0x18341c }));
        m.position.set(s.x / 100, y + 6, -s.z / 100);
        m.rotation.y = -s.yaw;
        m.userData.sel = { kind: 'start', id: s.id };
        g.add(m);
        this.pick.push(m);
        m.position.y = y;
        this.markers.push({ o: m, s: 1, lift: 6 });
        const lb = this.label('S' + s.id, '#e8f5ea');
        lb.position.set(s.x / 100, y, -s.z / 100);
        g.add(lb);
        this.markers.push({ o: lb, s: [0.05, 0.025], lift: 20 });
        if (this.sel && this.sel.kind === 'start' && this.sel.id === s.id) {
          const ring = new T.Mesh(this.geo.ring, this.mat(selColor, { emissive: 0x6b5520 }));
          ring.position.set(s.x / 100, y + 1, -s.z / 100);
          g.add(ring);
          this.markers.push({ o: ring, s: 0.5 });
        }
      }
      this.render();
    }
    // the boxes of an item (object frame, cm) as one group at its place; every box picks the item
    boxGroup(o, material, sel) {
      const grp = new T.Group();
      grp.position.set(o.x / 100, this.groundY(o.x, o.z), -o.z / 100);
      grp.rotation.y = -o.yaw;
      for (const b of o.boxes) {
        const m = new T.Mesh(this.geo.box, material);
        m.scale.set(Math.max(0.2, b.hx / 50), Math.max(0.2, b.hy / 50), Math.max(0.2, b.hz / 50));
        m.position.set(b.cx / 100, b.cy / 100, -b.cz / 100);
        m.userData.sel = sel;
        grp.add(m);
        this.pick.push(m);
      }
      return grp;
    }
    // other map objects: one instanced mesh of all their boxes (picked per instance)
    addOthers(others, selColor) {
      let n = 0;
      for (const o of others) n += o.boxes.length;
      if (!n) return;
      const im = new T.InstancedMesh(this.geo.box, new T.MeshLambertMaterial({ color: 0xffffff }), n);
      const dummy = new T.Object3D(), col = new T.Color();
      const sels = [];
      let i = 0;
      for (const o of others) {
        const c = Math.cos(o.yaw), s = Math.sin(o.yaw), y0 = this.groundY(o.x, o.z);
        col.setHex(o.overlap ? 0xff4d4d : o.changed ? 0xf0883c : o.movable ? 0x8f969e : 0x5d6268);
        if (!o.exact) col.multiplyScalar(0.6);
        for (const b of o.boxes) {
          dummy.position.set((o.x + b.cx * c + b.cz * s) / 100, y0 + b.cy / 100, -(o.z - b.cx * s + b.cz * c) / 100);
          dummy.rotation.set(0, -o.yaw, 0);
          dummy.scale.set(Math.max(0.2, b.hx / 50), Math.max(0.2, b.hy / 50), Math.max(0.2, b.hz / 50));
          dummy.updateMatrix();
          im.setMatrixAt(i, dummy.matrix);
          im.setColorAt(i, col);
          sels.push({ kind: 'object', id: o.id });
          i++;
        }
        if (this.sel && this.sel.kind === 'object' && this.sel.id === o.id) {
          const ring = new T.Mesh(this.geo.ring, this.mat(selColor, { emissive: 0x6b5520 }));
          ring.position.set(o.x / 100, y0 + 1, -o.z / 100);
          ring.scale.setScalar(Math.max(0.3, o.reach / 3800));
          this.objGroup.add(ring);
        }
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.userData.sels = sels;
      this.objGroup.add(im);
      this.pick.push(im);
    }
    // camera
    placeCamera() {
      if (this.eye) {
        const e = this.eye;
        const y = this.groundY(e.x * 100, -e.z * 100) + EYE_M;
        this.cam.position.set(e.x, y, e.z);
        const dir = new T.Vector3(Math.sin(e.yaw) * Math.cos(e.pitch), Math.sin(e.pitch), -Math.cos(e.yaw) * Math.cos(e.pitch));
        this.cam.lookAt(this.cam.position.clone().add(dir));
        return;
      }
      const o = this.orbit;
      this.cam.position.set(o.tx + o.dist * Math.cos(o.phi) * Math.sin(o.theta), o.ty + o.dist * Math.sin(o.phi), o.tz + o.dist * Math.cos(o.phi) * Math.cos(o.theta));
      this.cam.lookAt(o.tx, o.ty, o.tz);
    }
    render() {
      if (!this.ok || this._raf) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = 0;
        if (this.eye && this.keys.size) { this.walk(); this.render(); }
        this.placeCamera();
        this.scaleMarkers();
        this.r.render(this.scene, this.cam);
      });
    }
    // marker size factor: 1 up close (real size), larger from far away
    markerScale() { return this.eye ? 1 : Math.min(30, Math.max(1, this.orbit.dist / 2000)); }
    scaleMarkers() {
      const k = this.markerScale();
      for (const m of this.markers || []) {
        if (m.base === undefined) m.base = m.o.position.y;
        if (Array.isArray(m.s)) m.o.scale.set(m.s[0], m.s[1], 1); // labels: screen size
        else m.o.scale.setScalar(m.s * k);
        m.o.position.y = m.base + (m.lift || 0) * k;
      }
    }
    walk() {
      const e = this.eye, sp = 6; // metres per frame
      const fx = Math.sin(e.yaw), fz = -Math.cos(e.yaw);
      if (this.keys.has('w')) { e.x += fx * sp; e.z += fz * sp; }
      if (this.keys.has('s')) { e.x -= fx * sp; e.z -= fz * sp; }
      if (this.keys.has('a')) { e.x += fz * sp; e.z -= fx * sp; }
      if (this.keys.has('d')) { e.x -= fz * sp; e.z += fx * sp; }
      e.x = Math.min(W, Math.max(0, e.x)); e.z = Math.min(0, Math.max(-W, e.z));
    }
    // Eye height at a place (cm), looking along yaw (rad)
    eyeAt(xcm, zcm, yaw) {
      this.eye = { x: xcm / 100, z: -zcm / 100, yaw: yaw || 0, pitch: -0.05 };
      this.render();
    }
    orbitAt(xcm, zcm) {
      this.eye = null;
      this.autoOrbit = false;
      if (xcm !== undefined) { this.aimAt(xcm, zcm); this.orbit.dist = Math.min(this.orbit.dist, 2500); }
      this.render();
    }
    // orbit target on the ground at a place (cm): up close on hills the camera stays above that ground
    aimAt(xcm, zcm) { this.orbit.tx = xcm / 100; this.orbit.tz = -zcm / 100; this.orbit.ty = this.groundY(xcm, zcm); }
    focus(xcm, zcm) { if (!this.eye) { this.autoOrbit = false; this.aimAt(xcm, zcm); this.render(); } }
    // display item of a selection {kind: 'base'|'start'|'building', id}
    item(sel) {
      const list = sel.kind === 'base' ? this.d.bases : sel.kind === 'building' ? this.d.parts : sel.kind === 'object' ? this.d.others : this.d.starts;
      return list.find((x) => x.id === sel.id) || null;
    }
    // screen position of an item (tests)
    screenOf(kind, id) {
      const o = this.item({ kind, id });
      if (!o) return null;
      this.placeCamera();
      this.scaleMarkers();
      this.cam.updateMatrixWorld();
      const k = this.markerScale();
      let px = o.x, pz = o.z, y;
      if ((kind === 'building' || kind === 'object') && o.boxes.length) { // the middle of its first box (an L-shaped wall has none at its origin)
        const bx = o.boxes[0], c = Math.cos(o.yaw), s = Math.sin(o.yaw);
        px = o.x + bx.cx * c + bx.cz * s; pz = o.z - bx.cx * s + bx.cz * c;
        y = this.groundY(o.x, o.z) + bx.cy / 100;
      } else y = kind === 'base' ? this.groundY(o.x, o.z) + k * SC.SHAPES.base.h / 2 : this.groundY(o.x, o.z) + 6 * k;
      const v = new T.Vector3(px / 100, y, -pz / 100).project(this.cam);
      return { x: (v.x + 1) / 2 * this.w, y: (1 - v.y) / 2 * this.h };
    }
    // input
    ndc(e) { const r = this.c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, nx: ((e.clientX - r.left) / r.width) * 2 - 1, ny: -((e.clientY - r.top) / r.height) * 2 + 1 }; }
    down(e) {
      this.c.focus();
      const p = this.ndc(e);
      this.c.setPointerCapture(e.pointerId);
      this.placeCamera();
      this.scaleMarkers();
      this.cam.updateMatrixWorld();
      this.objGroup.updateMatrixWorld(true);
      if (e.button === 0) {
        this.ray.setFromCamera(new T.Vector2(p.nx, p.ny), this.cam);
        const hit = this.ray.intersectObjects(this.pick, false)[0];
        if (hit) {
          const sel = hit.object.userData.sel || (hit.object.userData.sels && hit.object.userData.sels[hit.instanceId]);
          this.cb.onSelect(sel);
          const o = this.item(sel);
          const plane = new T.Plane(new T.Vector3(0, 1, 0), -this.groundY(o.x, o.z));
          const at = new T.Vector3();
          this.ray.ray.intersectPlane(plane, at);
          this.drag = { mode: 'item', sel, plane, ox: o.x - at.x * 100, oz: o.z + at.z * 100, sx: p.x, sy: p.y, moved: false };
          return;
        }
      }
      this.drag = { mode: e.button === 0 ? 'orbit' : 'pan', sx: p.x, sy: p.y, lx: p.x, ly: p.y, moved: false, click: e.button === 0 };
      this.autoOrbit = false;
    }
    move(e) {
      const dr = this.drag;
      if (!dr) return;
      const p = this.ndc(e);
      if (Math.abs(p.x - dr.sx) + Math.abs(p.y - dr.sy) > 3) dr.moved = true;
      if (!dr.moved) return;
      if (dr.mode === 'item') {
        this.placeCamera();
        this.cam.updateMatrixWorld();
        this.ray.setFromCamera(new T.Vector2(p.nx, p.ny), this.cam);
        const at = new T.Vector3();
        if (this.ray.ray.intersectPlane(dr.plane, at)) this.cb.onMove(dr.sel, at.x * 100 + dr.ox, -at.z * 100 + dr.oz, 'drag');
        return;
      }
      const dx = p.x - dr.lx, dy = p.y - dr.ly;
      dr.lx = p.x; dr.ly = p.y;
      if (this.eye) {
        this.eye.yaw += dx * 0.005;
        this.eye.pitch = Math.max(-1.2, Math.min(1.2, this.eye.pitch - dy * 0.005));
      } else if (dr.mode === 'orbit') {
        this.orbit.theta -= dx * 0.006;
        this.orbit.phi = Math.max(0.08, Math.min(1.53, this.orbit.phi + dy * 0.006));
      } else {
        const o = this.orbit, k = o.dist / this.h * 1.2;
        const rx = Math.cos(o.theta), rz = -Math.sin(o.theta); // camera right on the ground
        const fx = -Math.sin(o.theta), fz = -Math.cos(o.theta); // camera forward on the ground
        o.tx += (-dx * rx + dy * fx) * k; o.tz += (-dx * rz + dy * fz) * k;
        o.tx = Math.min(W, Math.max(0, o.tx)); o.tz = Math.min(0, Math.max(-W, o.tz));
      }
      this.render();
    }
    up() {
      const dr = this.drag;
      this.drag = null;
      if (!dr) return;
      if (dr.mode === 'item' && dr.moved) this.cb.onMove(dr.sel, null, null, 'end');
      if (dr.mode === 'orbit' && !dr.moved && dr.click && !this.eye) this.cb.onSelect(null);
    }
    wheel(e) {
      e.preventDefault();
      if (this.eye) return;
      this.autoOrbit = false;
      this.orbit.dist = Math.min(90000, Math.max(40, this.orbit.dist * Math.pow(1.0015, e.deltaY)));
      this.render();
    }
  }

  globalThis.SBME = globalThis.SBME || {};
  globalThis.SBME.view3d = { View3D, EYE_M };
})();
