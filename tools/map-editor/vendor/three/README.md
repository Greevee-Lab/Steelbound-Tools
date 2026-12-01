# three.js (vendored)

The Map Editor's 3D preview uses [three.js](https://threejs.org/) **0.186.1**
(MIT license, see [LICENSE](LICENSE)). It is kept here so the editor works
offline, with no download and no CDN.

- Source: the official npm package `three@0.186.1`, fetched once with
  `npm pack three@0.186.1` (nothing in it was run). Hashes of the tarball and
  the used files are in [vendor.json](vendor.json).
- `three.classic.js` is `build/three.core.js` + `build/three.module.js`,
  unchanged in their code, wrapped by
  [`scripts/vendor-three.js`](../../../../scripts/vendor-three.js) into one
  classic script with a global `THREE`. Reason: the editor is a page you open
  with a double-click (`file://`), and Chrome/Edge do not load ES modules from
  `file://`.
- Check: `node scripts/vendor-three.js <unpacked package> --check` rebuilds the
  file and compares it; `node scripts/check-repo.js` refuses vendor files whose
  SHA-256 differs from `vendor.json`.
