# Steelbound Tools

Community tools for [Steelbound](https://github.com/Greevee-Lab/Steelbound), the
game preservation project for **Steel Battalion** and **Line of Contact**.

I keep the tools in their own repository so that Steelbound itself stays small
and players can build things around it – their own texture packs and their own
map layouts.

| Tool | What it does |
|---|---|
| [Texture Studio](tools/texture-studio/) | Reads the textures straight from your own game image, lets you add your own 2× / 4× versions, builds a `.sbpack` texture pack and checks it with the launcher's rules. Works for the whole game or just a part, for example only the cockpit. Upscales with its own offline AI upscaler (built-in model or your own `.onnx` models, one texture or many with settings per category), or exports and imports whole sets for an external upscaler of your choice (also on the command line). Runs on its own, without Steelbound. |
| [Map Editor](tools/map-editor/) | Reads the maps of Line of Contact from your own game image and lets you move and turn the bases and single buildings, change sides and strength, place the Battle Royal start points, pick the Capture the Container home bases and set the time limit – in a top view and a simplified 3D view. Saves a small map variant file that Steelbound applies at mission start. Runs on its own, without Steelbound. |

More tools may follow in `tools/<name>/`.

## No game data

This repository contains **no game data** – no textures, no screenshots, no
extracted files, no packs, no maps or height data, no lists of game files or
texture IDs. The tools only read your own copy of the game on your computer
(your game image, or a texture dump Steelbound wrote). Tests use self-made
patterns, self-made mini containers and a self-made mini game only.

A map variant file holds only your changes (positions, settings, your own
texts) with references to the player's own copy – never parts of the game.

**Steelbound does not provide texture packs.** It supports packs that players
make and share themselves. A pack you share should contain only your own
artwork; you are responsible for what you share.

## Download: Texture Studio

1. Download the newest **`Steelbound-Texture-Studio-<version>.zip`** from the
   [Releases page](https://github.com/Greevee-Lab/Steelbound-Tools/releases/latest).
2. Unzip it anywhere (for example your desktop).
3. Double-click **`start.html`** – it opens in your browser (a current Chrome
   or Edge).
4. Follow the steps in [the Texture Studio guide](tools/texture-studio/README.md)
   (also included in the download as `README.md`).

Nothing to install, nothing to run: the studio is a plain web page that works
offline. It has no network access and uploads nothing. Each release lists a
SHA-256 checksum for the zip.

**From source:** clone this repository and open
`tools/texture-studio/start.html` – it is the same page. The command-line
tools for scripts (`tools/texture-studio/cli/`, Node.js 18 or newer) are only
in the source, see [the guide](tools/texture-studio/README.md#on-the-command-line).

## Download: Map Editor

1. Download the newest **`Steelbound-Map-Editor-<version>.zip`** from the
   [Releases page](https://github.com/Greevee-Lab/Steelbound-Tools/releases)
   (releases named "Map Editor").
2. Unzip it anywhere (for example your desktop).
3. Double-click **`start.html`** – it opens in your browser (a current Chrome
   or Edge).
4. Follow the steps in [the Map Editor guide](tools/map-editor/README.md)
   (also included in the download as `README.md`).

Like the studio it is a plain web page: offline, no network access, nothing
uploaded, no game data. Each release lists a SHA-256 checksum for the zip.

**From source:** clone this repository and open
`tools/map-editor/start.html` – it is the same page.

## License

The tools are free software under the **GNU General Public License v3.0 or
later** (`GPL-3.0-or-later`, see [LICENSE](LICENSE)).

The `.sbpack` format is specified by the Steelbound project in
`PACK_FORMAT.md` under CC BY 4.0; the Texture Studio implements that open
specification. The Map Editor implements the `steelbound-map-variant` format
of the Steelbound project and makes the same decisions as the game.

The Map Editor's 3D preview uses [three.js](https://threejs.org/) (MIT license),
kept in `tools/map-editor/vendor/three/` with its license and checksums.
The Texture Studio's built-in upscale model is Real-ESRGAN General x4v3
(BSD-3-Clause, Copyright (c) 2021 Xintao Wang), converted from the official
weights and kept in `tools/texture-studio/vendor/realesrgan/` with its license
and checksums (origin and conversion: `tools/texture-studio/MODELS.md`).

Steel Battalion and Line of Contact are trademarks of their respective owners.
This project is not affiliated with or endorsed by them.

## Contributing

Bug reports, ideas and pull requests are welcome – see
[CONTRIBUTING.md](CONTRIBUTING.md). Please never attach game files or textures
taken from the game.
