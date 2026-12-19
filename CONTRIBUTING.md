# Contributing to Steelbound Tools

Thank you for considering a contribution. The tools are free software under
the **GNU General Public License v3.0 or later** (SPDX: `GPL-3.0-or-later`,
see `LICENSE`). Contributions are accepted under the same license
("inbound = outbound"): no separate rights agreement, no copyright transfer.
Nothing here is legal advice.

## Reporting bugs and ideas

Open an issue with one of the templates (*Bug report*, *Idea*). Say which
tool, which browser and what you did. Screenshots of the tool are welcome as
long as they show no textures from the game.

## What I cannot accept

- **No game content:** no textures, screenshots, dumps, packs, audio, movies,
  saves, lists of game files or texture IDs, or any file taken or derived
  from the game – not in code, tests, examples or issues. Test data must be
  self-made (see `tools/texture-studio/tests/synthetic.js` and
  `tests/synthetic-image.js`).
- **No incompatible code:** only code you wrote yourself, or code under a
  license that is compatible with the GPL version 3 (for example MIT, BSD,
  Apache-2.0, LGPL/GPL version 3). Nothing copied from projects licensed
  GPL-2.0-only or from any source whose license is unclear.
- **No executables or bundles:** no compiled or packed programs, no
  downloaded models, no minified third-party bundles. (The one exception is
  the Texture Studio's built-in upscale model in
  `tools/texture-studio/vendor/realesrgan/`: official source, permissive
  license, conversion script and checksums in `tools/texture-studio/MODELS.md`.)
- **No secrets or personal data:** no credentials, tokens, webhook URLs,
  machine paths or personal data.

Pull requests that contain any of the above will be closed without review.

## Developer Certificate of Origin

Every commit in a pull request needs a sign-off line. With it you confirm
the [Developer Certificate of Origin 1.1](https://developercertificate.org/):
the contribution is your own work (or you have the right to submit it), and
you license it under the project's license.

```
Signed-off-by: Your Name <you@example.com>
```

(`git commit -s` adds it. Replace the name and address with your own; the
address above is only a format example, not a real contact.)

Pull requests without a sign-off cannot be merged. Every pull request is
reviewed by a maintainer before it is merged.

## Before you push

```
npm test           # unit tests (Node.js 20 or newer, no packages needed)
npm run check      # repository check: no game data, binaries, paths, secrets
npm run hooks      # once per clone: run the check before every push
```

## Guidelines

- One topic per pull request; describe the change and how you tested it.
- Tools run locally and offline: no network access, no telemetry, no
  downloads, no uploads.
- Keep tools dependency-free where possible: plain HTML/CSS/JavaScript, no
  build step. A new tool lives in `tools/<name>/` with its own `README.md`
  and tests.
- Files that Steelbound reads (like `.sbpack`) must follow Steelbound's
  published format and pass the launcher's checks.
- User-visible text is English.
