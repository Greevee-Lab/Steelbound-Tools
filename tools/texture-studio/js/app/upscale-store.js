// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-store.js - the player's own upscale models (.onnx files they picked)
// in this browser (IndexedDB, own database), plus the model that comes with
// the studio (vendor/realesrgan, loaded only when it is needed).
// Nothing is downloaded: models come from the player's disk or the studio folder.
(function () {
  'use strict';
  const DB_NAME = 'steelbound-texture-studio-models';
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB not available')); return; }
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
        if (!d.objectStoreNames.contains('bytes')) d.createObjectStore('bytes');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return dbp;
  }
  const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  async function tx(stores, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(stores, mode);
      let out;
      Promise.resolve(fn(t)).then((v) => { out = v; }, reject);
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('storage aborted (browser storage full?)'));
    });
  }

  // The model that comes with the studio.
  const BUNDLED = [{
    id: 'bundled:realesr-general-x4v3', bundled: true, name: 'Real-ESRGAN General x4v3 (built in)',
    file: 'realesr-general-x4v3.onnx', script: 'vendor/realesrgan/realesr-general-x4v3.onnx.js', key: 'realesr-general-x4v3',
    sha256: '8c666804b75134fa293d0833c31dd5801ab271ddbc6ba651c20207fcedbb3a80', size: 2438245, factor: 4, params: 1213300, macsPerPixel: 1209024,
    license: 'BSD-3-Clause (Copyright (c) 2021, Xintao Wang)', settings: { range: 1, bgr: false },
    note: 'Small, fast, general purpose: photos, painted and rendered textures.',
  }];

  async function sha256hex(bytes) {
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const scriptLoads = new Map();
  function loadScript(src) {
    if (!scriptLoads.has(src)) {
      scriptLoads.set(src, new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = () => { scriptLoads.delete(src); reject(new Error('the built-in model file is missing (' + src + ')')); };
        document.head.append(s);
      }));
    }
    return scriptLoads.get(src);
  }
  async function bundledBytes(m) {
    await loadScript(m.script);
    const b64 = (globalThis.SBTS_MODELS || {})[m.key];
    if (typeof b64 !== 'string') throw new Error('the built-in model file is broken');
    const bin = atob(b64.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    if ((await sha256hex(out)) !== m.sha256) throw new Error('the built-in model file is damaged (checksum)');
    return out;
  }

  const Models = {
    BUNDLED,
    sha256hex,
    async list() {
      let own = [];
      try { own = await tx(['meta'], 'readonly', (t) => req(t.objectStore('meta').getAll())); } catch (e) { own = []; }
      own.sort((a, b) => (a.added || 0) - (b.added || 0));
      return BUNDLED.concat(own);
    },
    async get(id) { return (await this.list()).find((m) => m.id === id) || null; },
    async bytes(id) {
      const b = BUNDLED.find((m) => m.id === id);
      if (b) return bundledBytes(b);
      const v = await tx(['bytes'], 'readonly', (t) => req(t.objectStore('bytes').get(id)));
      if (!v) throw new Error('model not found in this browser');
      return new Uint8Array(v);
    },
    async put(meta, bytes) {
      await tx(['meta', 'bytes'], 'readwrite', (t) => Promise.all([req(t.objectStore('meta').put(meta, meta.id)), req(t.objectStore('bytes').put(bytes, meta.id))]));
    },
    async update(meta) { await tx(['meta'], 'readwrite', (t) => req(t.objectStore('meta').put(meta, meta.id))); },
    async remove(id) { await tx(['meta', 'bytes'], 'readwrite', (t) => Promise.all([req(t.objectStore('meta').delete(id)), req(t.objectStore('bytes').delete(id))])); },
  };

  globalThis.SBTS = globalThis.SBTS || {};
  globalThis.SBTS.upStore = Models;
})();
