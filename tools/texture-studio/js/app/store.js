// SPDX-License-Identifier: GPL-3.0-or-later
// store.js - local persistence in the browser (nothing leaves the computer):
// IndexedDB for the player's 2x/4x images and the last dump folder handle,
// localStorage for notes/tags, selection and form values.
(function () {
  'use strict';
  const DB_NAME = 'steelbound-texture-studio';
  const DB_VER = 1;
  let dbp = null;

  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB not available')); return; }
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('variants')) d.createObjectStore('variants');
        if (!d.objectStoreNames.contains('handles')) d.createObjectStore('handles');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then((v) => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

  // ---------------------------------------------------------------- variants
  // key: game:hash:slot  value: {png: Uint8Array, w, h, kind, source, derived, fmt, alpha, note}
  const vkey = (game, hash, slot) => game + ':' + hash + ':' + slot;
  const Variants = {
    async put(game, hash, slot, v) { return tx('variants', 'readwrite', (s) => req(s.put(v, vkey(game, hash, slot)))); },
    async get(game, hash, slot) { return tx('variants', 'readonly', (s) => req(s.get(vkey(game, hash, slot)))); },
    async del(game, hash, slot) { return tx('variants', 'readwrite', (s) => req(s.delete(vkey(game, hash, slot)))); },
    async keys() { return tx('variants', 'readonly', (s) => req(s.getAllKeys())); },
    async clearGame(game) {
      const ks = (await this.keys()).filter((k) => String(k).startsWith(game + ':'));
      return tx('variants', 'readwrite', (s) => Promise.all(ks.map((k) => req(s.delete(k)))));
    },
  };
  const Handles = {
    async put(name, h) { return tx('handles', 'readwrite', (s) => req(s.put(h, name))); },
    async get(name) { return tx('handles', 'readonly', (s) => req(s.get(name))); },
  };

  // ---------------------------------------------------------------- local
  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }

  const NOTES_KEY = 'sbts.notes.v1';
  const Notes = {
    all() { return lsGet(NOTES_KEY, {}); },
    get(game, hash) { return this.all()[game + ':' + hash] || { tags: [], note: '', category: '' }; },
    set(game, hash, n) {
      const a = this.all();
      const clean = { tags: (n.tags || []).filter(Boolean), note: n.note || '', category: n.category || '' };
      if (!clean.tags.length && !clean.note && !clean.category) delete a[game + ':' + hash];
      else a[game + ':' + hash] = clean;
      lsSet(NOTES_KEY, a);
    },
    exportJson() { return JSON.stringify({ format: 'sbts-notes', version: 1, notes: this.all() }, null, 2); },
    importJson(text) {
      const d = JSON.parse(text);
      if (!d || d.format !== 'sbts-notes' || typeof d.notes !== 'object') throw new Error('not a notes file');
      const a = this.all();
      let n = 0;
      for (const [k, v] of Object.entries(d.notes)) {
        if (!/^(sb|loc):[0-9a-f]{16}$/.test(k) || !v || typeof v !== 'object') continue;
        const cur = a[k] || { tags: [], note: '', category: '' };
        const tags = Array.from(new Set([].concat(cur.tags || [], Array.isArray(v.tags) ? v.tags.map(String) : [])));
        a[k] = { tags, note: cur.note || String(v.note || ''), category: cur.category || String(v.category || '') };
        n++;
      }
      lsSet(NOTES_KEY, a);
      return n;
    },
  };

  const Prefs = {
    get(k, d) { return lsGet('sbts.pref.' + k, d); },
    set(k, v) { lsSet('sbts.pref.' + k, v); },
  };

  globalThis.SBTS = globalThis.SBTS || {};
  globalThis.SBTS.store = { Variants, Handles, Notes, Prefs };
})();
