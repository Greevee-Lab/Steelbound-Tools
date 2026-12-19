// SPDX-License-Identifier: GPL-3.0-or-later
// guide.js - the in-studio Guide: chapters from guide-content.js, rendered
// with textContent only (no HTML from data). "?" buttons (class "qhelp",
// data-guide="chapter" or "chapter#anchor") open the matching chapter.
// External links are plain links for the normal browser; the page itself
// never loads anything.
(function () {
  'use strict';
  const NS = globalThis.SBTS;
  const $ = (id) => document.getElementById(id);
  const CH = (NS.guide && NS.guide.CHAPTERS) || [];
  let cur = '';

  function mk(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  // **bold** and `code` -> elements (text only)
  function inline(parent, s) {
    const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
    let i = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > i) parent.append(document.createTextNode(s.slice(i, m.index)));
      parent.append(mk(m[1] !== undefined ? 'b' : 'code', '', m[1] !== undefined ? m[1] : m[2]));
      i = re.lastIndex;
    }
    if (i < s.length) parent.append(document.createTextNode(s.slice(i)));
    return parent;
  }
  function block(b) {
    const k = b[0];
    if (k === 'h4') { const h = inline(mk('h4'), String(b[1])); if (b[2]) h.id = 'guide-' + b[2]; return h; }
    if (k === 'ul' || k === 'ol') { const l = mk(k); for (const t of b[1] || []) l.append(inline(mk('li'), String(t))); return l; }
    if (k === 'tip' || k === 'warn') return inline(mk('p', 'guide-' + k), String(b[1]));
    if (k === 'link') {
      const url = String(b[1]);
      if (!/^https:\/\/[^\s"'<>]+$/.test(url)) return null;
      const p = mk('p');
      const a = mk('a', '', String(b[2] || url));
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      p.append(a, document.createTextNode(' (opens in your browser)'));
      return p;
    }
    return inline(mk('p'), String(b[1]));
  }
  function render(id, anchor) {
    const ch = CH.find((c) => c.id === id) || CH[0];
    if (!ch) return;
    cur = ch.id;
    const toc = $('gToc');
    toc.textContent = '';
    toc.append(mk('h3', '', 'Guide'));
    CH.forEach((c, i) => {
      const b = mk('button', c.id === cur ? 'active' : '', (i + 1) + '. ' + c.title);
      b.dataset.chapter = c.id;
      b.addEventListener('click', () => render(c.id));
      toc.append(b);
    });
    const body = $('gBody');
    body.textContent = '';
    body.dataset.chapter = ch.id;
    body.append(mk('h2', '', ch.title));
    for (const b of ch.body || []) { const e = block(b); if (e) body.append(e); }
    const target = anchor ? document.getElementById('guide-' + anchor) : null;
    if (target) { target.classList.add('hit'); target.scrollIntoView({ block: 'start' }); } else body.scrollTop = 0;
  }
  // topic: "chapter" or "chapter#anchor"
  function open(topic) {
    const [id, anchor] = String(topic || '').split('#');
    const d = $('guideDlg');
    if (!d.open) d.showModal();
    render(id || cur, anchor);
  }

  $('btnGuide').addEventListener('click', () => open('first-pack'));
  $('wGuide').addEventListener('click', () => open('first-pack'));
  $('gClose').addEventListener('click', () => $('guideDlg').close());
  // every "?" button, also ones inside menus and other dialogs (the guide opens on top)
  document.addEventListener('click', (ev) => {
    const q = ev.target && ev.target.closest ? ev.target.closest('.qhelp') : null;
    if (!q) return;
    ev.preventDefault();
    ev.stopPropagation();
    const menu = q.closest('details.menu');
    if (menu) menu.open = false;
    open(q.dataset.guide);
  }, true);
  NS.guideUi = { open, current: () => cur };
})();
