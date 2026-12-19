// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-run.js - runs an upscale model on whole textures.
//
// The model runs in a worker thread (WebGPU, or several CPU workers when
// WebGPU is missing), never on the page: a slow or broken model cannot freeze
// the studio, and Cancel ends the workers at once. The worker is made from the
// source of the core modules (upscale-onnx/-net/-gpu) as a blob: URL - the
// page is opened from file://, where workers from files are refused. It has
// no network access (the page's Content-Security-Policy applies to it).
//
// upscaleImage() cuts the texture into tiles (upscale-tile.js), sends them to
// the runner and blends the results, then handles alpha, strength, sharpening.
// In Node (unit tests) LocalRunner runs the same code in-process on the CPU.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : globalThis.SBTS;
  const O = NODE ? require('./upscale-onnx.js') : NS.upOnnx;
  const N = NODE ? require('./upscale-net.js') : NS.upNet;
  const T = NODE ? require('./upscale-tile.js') : NS.upTile;
  const SC = NODE ? require('./scale.js') : NS.scale;

  // ------------------------------------------------------------ worker side
  function sbtsUpscaleWorker() {
    const { upOnnx: O, upNet: N, upGpu: G } = self.SBTS;
    let net = null, be = null, info = null;
    async function init(m) {
      const model = O.parse(new Uint8Array(m.bytes));
      net = N.compile(model);
      info = N.analyze(net);
      let note = '';
      if (m.backend !== 'cpu') {
        try {
          be = await G.create();
          // self test: a small input on the GPU and on the CPU must agree
          const s = Math.max(8, info.align);
          if (info.macsPerPixel * s * s < 4e9) {
            const x = new Float32Array(3 * s * s);
            for (let i = 0; i < x.length; i++) x[i] = ((i * 37) % 101) / 100;
            const yc = await N.run(net, N.CPU, N.CPU.upload(x, [1, 3, s, s]));
            const xg = be.upload(x, [1, 3, s, s]);
            const yg = await N.run(net, be, xg);
            const dg = await be.download(yg);
            be.free(xg); be.free(yg);
            let md = 0;
            for (let i = 0; i < dg.length; i++) md = Math.max(md, Math.abs(dg[i] - yc.data[i]));
            if (!(md < 2e-2 * (m.range === 255 ? 255 : 1))) throw new Error('GPU result differs from the CPU (' + md.toFixed(4) + ')');
          }
        } catch (e) {
          note = 'WebGPU not used: ' + (e && e.message ? e.message : e);
          if (be && be.destroy) try { be.destroy(); } catch (e2) { /* ignore */ }
          be = null;
        }
      }
      if (!be) be = N.CPU;
      return { info, backend: be.name, adapter: be.adapterInfo || '', maxBuffer: be.maxBuffer || 0, note };
    }
    // every new tile size is measured first (cheap, sizes only): a model whose
    // values at this size exceed the memory the runner allows is refused
    // before anything is allocated; the run itself is held to the same limit
    const sizes = new Map();
    function sizeCheck(h, w, maxBytes) {
      const k = h + 'x' + w + ':' + maxBytes;
      if (!sizes.has(k)) {
        let err = null;
        try {
          const r = N.dryRun(net, h, w), f = info.factor, need = r.stats.peak + 3 * h * w * 4;
          if (r.dims[2] !== h * f || r.dims[3] !== w * f) throw new O.ModelError('the output size does not follow the input size at ' + h + ' × ' + w);
          if (need > maxBytes) throw new O.ModelError('the model needs ' + Math.round(need / 1048576) + ' MB for a ' + h + ' × ' + w + ' tile, the studio allows ' + Math.round(maxBytes / 1048576) + ' MB; an upscaler does not need this');
        } catch (e) { err = e; }
        sizes.set(k, err);
      }
      if (sizes.get(k)) throw sizes.get(k);
    }
    async function tile(m) {
      const maxBytes = m.maxBytes || N.RUN_BYTES;
      sizeCheck(m.h, m.w, maxBytes);
      // the GPU pool keeps at most the run limit together with the live values
      if (be.setLimit) be.setLimit(maxBytes);
      const go = async () => {
        // GPU: buffers destroyed by the last tile may still be in use by the card
        const wait = be.settle && be.settle();
        if (wait) await wait;
        const x = be.upload(new Float32Array(m.data), [1, 3, m.h, m.w]);
        // a run that stops gives back its own values (upscale-net), the input here
        try {
          const y = await N.run(net, be, x, null, { maxBytes });
          const out = await be.download(y);
          be.free(y);
          return { out: out.slice().buffer, dims: y.dims };
        } finally { be.free(x); }
      };
      // on the GPU: validation and out-of-memory errors end as a GpuError
      return be.scope ? be.scope(go) : go();
    }
    self.onmessage = async (ev) => {
      const m = ev.data;
      try {
        if (m.t === 'check') {
          // model check for "Add model file": checksum here (no copy on the page),
          // then read, compile and measure; the bytes go back without a copy
          const h = new Uint8Array(await crypto.subtle.digest('SHA-256', m.bytes));
          const sha256 = Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
          const r = await init({ bytes: m.bytes, backend: 'cpu' });
          net = null;
          self.postMessage({ t: 'ready', info: r.info, sha256, bytes: m.bytes }, [m.bytes]);
        } else if (m.t === 'init') self.postMessage(Object.assign({ t: 'ready' }, await init(m)));
        else if (m.t === 'tile') { const r = await tile(m); self.postMessage({ t: 'tile', id: m.id, out: r.out, dims: r.dims }, [r.out]); }
      } catch (e) {
        self.postMessage({ t: 'error', id: m.id, msg: e && e.message ? e.message : String(e), model: !!(e && e.constructor && e.constructor.name === 'ModelError'), gpu: !!(e && e.gpu) });
      }
    };
  }

  function workerSource() {
    const parts = NS.workerParts.filter(([k]) => k === 'upOnnx' || k === 'upNet' || k === 'upGpu');
    return '"use strict";\nself.SBTS = {};\n' + parts.map(([k, f]) => 'self.SBTS.' + k + ' = (' + f.toString() + ')();').join('\n') +
      '\n(' + sbtsUpscaleWorker.toString() + ')();\n';
  }
  let workerUrl = null;
  function spawn() {
    if (!workerUrl) workerUrl = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
    return new Worker(workerUrl);
  }

  class WorkerBox {
    constructor() {
      this.w = spawn(); this.wait = new Map(); this.seq = 0; this.dead = null;
      this.w.onmessage = (ev) => {
        const m = ev.data, k = m.t === 'ready' ? 'init' : m.id;
        const p = this.wait.get(k === undefined ? 'init' : k);
        if (!p) return;
        this.wait.delete(k === undefined ? 'init' : k);
        if (m.t === 'error') { const e = new (m.model ? O.ModelError : Error)(m.msg); if (m.gpu) e.gpu = true; p.rej(e); } else p.res(m);
      };
      this.w.onerror = (ev) => { ev.preventDefault(); this.fail(new Error('the upscale worker stopped: ' + (ev.message || 'error'))); };
    }
    fail(e) { this.dead = e; for (const p of this.wait.values()) p.rej(e); this.wait.clear(); }
    call(key, msg, transfer) {
      if (this.dead) return Promise.reject(this.dead);
      return new Promise((res, rej) => { this.wait.set(key, { res, rej }); this.w.postMessage(msg, transfer || []); });
    }
    init(bytes, backend, range) { const b = bytes.slice(0); return this.call('init', { t: 'init', bytes: b.buffer, backend, range }, [b.buffer]); }
    tile(data, w, h, maxBytes) { const id = ++this.seq; return this.call(id, { t: 'tile', id, data: data.buffer, w, h, maxBytes }, [data.buffer]); }
    // the file is handed over (transfer, no copy): the caller gets it back with the answer
    check(bytes) { const b = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice(0).buffer; return this.call('init', { t: 'check', bytes: b }, [b]); }
    kill() { try { this.w.terminate(); } catch (e) { /* gone */ } this.fail(new DOMException('cancelled', 'AbortError')); }
  }

  // longest time one tile may take (a CPU tile is about 30 GMAC at most)
  const TILE_MS = 180000;
  // Pool of workers: one with WebGPU, or several on the CPU.
  class WorkerRunner {
    static async open(bytes, settings, opts) {
      const r = new WorkerRunner();
      r.settings = settings || {};
      const first = new WorkerBox();
      r.boxes = [first];
      try {
        const ready = await first.init(bytes, (opts && opts.backend) || 'auto', r.settings.range);
        Object.assign(r, { info: ready.info, backend: ready.backend, adapter: ready.adapter, maxBuffer: ready.maxBuffer, note: ready.note });
        // hard memory limit of one tile run in a worker (upscale-net budgetBackend)
        r.maxBytes = T.runBytes(r.info, r.backend, r.maxBuffer);
        if (r.backend === 'cpu') {
          const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
          // every worker holds its own copy of the file, the compiled constants
          // (weights) and at most maxBytes for one tile: fewer workers for large models
          const info = r.info;
          const perWorker = bytes.length + (info.constBytes || bytes.length * 2) + r.maxBytes + 32 * 1048576;
          const byMem = Math.max(1, Math.floor(2048 * 1048576 / perWorker));
          const n = Math.max(1, Math.min((opts && opts.workers) || 16, hc - 1, byMem));
          const more = [];
          for (let i = 1; i < n; i++) { const b = new WorkerBox(); r.boxes.push(b); more.push(b.init(bytes, 'cpu', r.settings.range)); }
          await Promise.all(more);
        }
      } catch (e) { r.close(); throw e; }
      r.free = r.boxes.slice();
      r.queue = [];
      return r;
    }
    get parallel() { return this.boxes.length; }
    runTile(data, w, h) {
      return new Promise((res, rej) => { this.queue.push({ data, w, h, res, rej }); this.pump(); });
    }
    pump() {
      while (this.free.length && this.queue.length) {
        const b = this.free.pop(), j = this.queue.shift();
        // a tile that does not finish in time ends its worker (a model that
        // hangs never keeps the processor busy); the runner is then closed
        let late = false;
        const ms = this.tileMs || TILE_MS;
        const timer = setTimeout(() => {
          late = true;
          const e = new Error('one tile took longer than ' + Math.round(ms / 1000) + ' s – the model is too slow for this computer or does not finish; it was stopped');
          e.timeout = true;
          j.rej(e);
          this.close();
        }, ms);
        b.tile(j.data, j.w, j.h, this.maxBytes).then((m) => { clearTimeout(timer); if (late) return; this.free.push(b); j.res({ data: new Float32Array(m.out), dims: m.dims }); this.pump(); },
          (e) => { clearTimeout(timer); if (late) return; this.free.push(b); j.rej(e); this.pump(); });
      }
    }
    close() { for (const b of this.boxes) b.kill(); this.boxes = []; this.free = []; for (const j of this.queue || []) j.rej(new DOMException('cancelled', 'AbortError')); this.queue = []; }
  }

  // Same interface in-process (unit tests, command line): CPU only.
  class LocalRunner {
    static open(bytes, settings) {
      const r = new LocalRunner();
      r.settings = settings || {};
      r.net = N.compile(O.parse(bytes));
      r.info = N.analyze(r.net);
      r.backend = 'cpu'; r.adapter = ''; r.maxBuffer = 0; r.note = '';
      r.maxBytes = T.runBytes(r.info, 'cpu', 0);
      return r;
    }
    get parallel() { return 1; }
    async runTile(data, w, h) {
      const st = N.dryRun(this.net, h, w).stats;
      if (st.peak + 3 * h * w * 4 > this.maxBytes) throw new O.ModelError('the model needs ' + Math.round((st.peak + 3 * h * w * 4) / 1048576) + ' MB for a ' + h + ' × ' + w + ' tile, the studio allows ' + Math.round(this.maxBytes / 1048576) + ' MB');
      const y = await N.run(this.net, N.CPU, N.CPU.upload(data, [1, 3, h, w]), null, { maxBytes: this.maxBytes });
      return { data: y.data, dims: y.dims };
    }
    close() {}
  }

  // Model check for "Add model file": read, compile and measure the model in
  // one worker on the CPU, never on the page. The worker ends afterwards, also
  // when the check takes too long (timeout) - a hostile file cannot keep it.
  // The file is handed to the worker without a copy (bytes is detached
  // afterwards); the answer brings it back: {info, sha256, bytes}.
  async function checkModel(bytes, timeoutMs) {
    const box = new WorkerBox();
    let timer = 0;
    try {
      const ready = await Promise.race([
        box.check(bytes),
        new Promise((res, rej) => { timer = setTimeout(() => rej(new O.ModelError('checking the model took too long')), timeoutMs || 60000); }),
      ]);
      return { info: ready.info, sha256: ready.sha256, bytes: new Uint8Array(ready.bytes) };
    } finally { clearTimeout(timer); box.kill(); }
  }

  // ------------------------------------------------------------ whole texture
  // img {w, h, data RGBA bytes}. opts: {wrap, alpha: 'auto'|'orig'|'ai', strength 0..1, sharpen 0..1, tile}
  // onProgress(done, total, etaSeconds). signal: AbortSignal. Returns {w, h, data, factor, ms}.
  async function upscaleImage(runner, img, opts, onProgress, signal) {
    const o = Object.assign({ wrap: false, alpha: 'auto', strength: 1, sharpen: 0 }, opts || {});
    const { w, h, data } = img, info = runner.info, f = info.factor, st = runner.settings || {};
    if (!(w > 0 && h > 0) || data.length !== w * h * 4) throw new Error('bad image');
    if (w * f > 8192 || h * f > 8192) throw new Error('the result would be larger than 8192 px (' + w * f + ' × ' + h * f + ')');
    const t0 = Date.now();
    const kind = T.alphaKind(data);
    const rgb = kind === 'none' ? data : SC.bleed(data, w, h, 8, o.wrap);
    const topt = T.tileOptions(info, runner.backend, runner.maxBuffer);
    if (o.tile) topt.tile = o.tile;
    // several CPU workers: small textures in several tiles, so every worker has work
    else if (runner.parallel > 1) topt.tile = Math.max(Math.min(32, topt.tile), Math.min(topt.tile, Math.ceil(Math.max(w, h) / Math.ceil(Math.sqrt(runner.parallel)))));
    const plan = T.planTiles(w, h, topt);
    const out = new Uint8Array(w * f * h * f * 4);
    const passes = [{ src: rgb, channel: undefined }];
    if (kind !== 'none' && o.alpha === 'ai') passes.push({ src: data, channel: 3 });
    const total = plan.tiles.length * passes.length;
    let done = 0;
    const check = () => { if (signal && signal.aborted) throw new DOMException('cancelled', 'AbortError'); };
    for (const pass of passes) {
      const bl = new T.Blender(plan, w, h, f, out, { range: st.range, bgr: st.bgr, channel: pass.channel });
      // keep the workers busy; results are blended in tile order
      const results = new Map();
      let next = 0, added = 0;
      await new Promise((resolve, reject) => {
        let failed = false;
        const launch = () => {
          while (!failed && next < plan.tiles.length && next - added < runner.parallel + 1) {
            const i = next++, t = plan.tiles[i];
            const x = T.extract(pass.src, w, h, t, o.wrap ? 'wrap' : 'reflect', st.range, st.bgr, pass.channel);
            runner.runTile(x, t.iw, t.ih).then((r) => {
              if (failed) return;
              try {
                check();
                const d = r.dims;
                if (d[2] !== t.ih * f || d[3] !== t.iw * f || d[1] !== 3) throw new O.ModelError('the model returned ' + d.join('×') + ' for a ' + t.ih + '×' + t.iw + ' tile');
                results.set(i, r.data);
                while (results.has(added)) { bl.add(plan.tiles[added], results.get(added)); results.delete(added); added++; done++; }
                if (onProgress) { const el = (Date.now() - t0) / 1000; onProgress(done, total, done ? el * (total - done) / done : null); }
                if (added === plan.tiles.length) resolve(); else launch();
              } catch (e) { failed = true; reject(e); }
            }, (e) => { if (!failed) { failed = true; reject(e); } });
          }
        };
        try { check(); launch(); } catch (e) { reject(e); }
      });
      bl.finish();
    }
    if (passes.length === 1) T.scaleAlpha(data, w, h, f, out, o.alpha === 'orig' ? 'orig' : 'auto', kind, o.wrap);
    else if (kind === '1bit') for (let i = 3; i < out.length; i += 4) out[i] = out[i] >= 128 ? 255 : 0;
    T.mixClassic(out, data, w, h, f, o.strength, o.wrap);
    T.sharpen(out, w * f, h * f, o.sharpen, o.wrap);
    // the colour under fully transparent texels as in the original (the model
    // saw bled colour there; additive textures show it)
    if (kind !== 'none') SC.restoreHidden(out, w * f, h * f, data, w, h, o.wrap, true);
    return { w: w * f, h: h * f, data: out, factor: f, ms: Date.now() - t0, tiles: plan.tiles.length };
  }

  // The image for a slot (2 or 4) from a model result (factor 2 or 4).
  function toSlot(res, w, h, factor) {
    if (res.factor === factor) return res.data;
    return SC.resize(res.data, res.w, res.h, w * factor, h * factor, 'auto');
  }

  const api = { WorkerRunner, LocalRunner, checkModel, upscaleImage, toSlot, workerSource, TILE_MS };
  if (NODE) module.exports = api;
  else NS.upRun = api;
})();
