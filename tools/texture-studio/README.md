# Texture Studio

Make your own texture packs for **Steel Battalion** and **Line of Contact** in
Steelbound: see every texture of your game, add sharper 2× and 4× versions,
and build a `.sbpack` that the Steelbound launcher loads. A pack can be as
small as you like – for example only the cockpit.

The studio is a single offline web page and works on its own – Steelbound
does not need to be installed to read the textures. It contains no game data,
has no network access and uploads nothing: it reads the textures straight
from **your own game image** (or, optionally, from a texture dump Steelbound
wrote while you played) and keeps your images and notes in your browser.

## Get it

Download the newest `Steelbound-Texture-Studio-<version>.zip` from the
[Releases page](https://github.com/Greevee-Lab/Steelbound-Tools/releases/latest),
unzip it anywhere and double-click **`start.html`**. Nothing to install.

## What you need

- Your own copy of the game as an Xbox disc image (`.iso` / `.xiso`) or as an
  unpacked game folder. Steel Battalion (Europe or USA) and Line of Contact
  are supported.
- A current **Chrome** or **Edge** (tested). Other browsers may work but are
  not tested.
- Steelbound to play with your pack.

## Step by step

### 1. Open your game image

1. Open `start.html` from this folder in your browser (double-click it).
2. Press **Open your game image** (or **Open game image…** at the top) and
   pick your disc image. Plain XISO files and full disc dumps both work; the
   file is read in place, piece by piece, and never copied into memory.
3. The studio recognises the game from its program file, finds the texture
   containers and reads every texture in a few seconds (progress bar,
   **Cancel** stops it). Chrome and Edge remember the file: next time use
   **Reopen "…"**.

An unpacked game folder works the same way: **▾ › Open an unpacked game
folder…** and pick the folder with `default.xbe` and `media` (or the `media`
folder itself).

Each texture gets the same ID (content hash `sbt1-fnv64`) that Steelbound
computes when the game loads it, so a pack built here replaces exactly these
textures in the game. Textures that appear several times in the image are
listed once.

What is **not** in the image: pictures the game draws while it runs – text
layers of menus, movie frames, render targets. The game never swaps those, so
they cannot be part of a pack anyway. Line of Contact also builds some large
atlases (2048 × 2048) from 1024 × 1024 tiles that repeat across maps; the
studio lists each atlas and each of its tiles. A pack entry for a tile fits
every map that uses the tile, an entry for the whole atlas only that atlas.

### Optional: a texture dump from Steelbound

The older way still works and shows exactly which textures a scene uses.
Close the game, open your `user.cfg` (the launcher shows where it is under
**Advanced › Diagnostics › Show**) and add two lines (any empty folder):

```
tex_dump=1
tex_dump_dir=D:/SteelboundTextures
```

Before Steelbound 0.7.1 use `remaster_dir=` instead of `tex_dump_dir=`. Play
the parts you want to change, then remove the lines again – dumping costs
some speed. Every texture the game uses is written once as PNG plus an
`index.json` (Steel Battalion: `dump/`, Line of Contact: `loc/dump/`). In the
studio use **▾ › Open a texture dump folder…** (or **Open a texture dump
folder** on the start screen) and pick that folder – both games are found by
their folders.

### 2. Find textures

The grid shows all textures of the selected game. Filter by **category**
(HUD & fonts, Cockpit, Ground, Buildings, Vehicles, Effects, Menus, World,
Other), **size**, **transparency** and state (with or without your images,
selected, with notes). The search looks at hash, your tags and notes and the
source container name.

Categories are a suggestion: from the game image they come from the
container a texture is stored in (for example mission terrain, monitor
pictures, menus) and, for Line of Contact, from size and format; from a dump
they come from Steelbound's guess. If one is wrong, change **Category in
pack** in the detail view; packs use your choice (the launcher uses
categories for its per-category detail limits).

Textures marked **Not replaceable** only appear in dumps: the game writes
them while it runs (movies, text layers) and never swaps them. They are
hidden by default.

### 3. Make your 2× / 4× versions

Click a texture. The original is on the left at 1×, your 2× and 4× slots are
next to it. **View** switches between *fit – same size* (all three at the same
size on screen, good for comparing) and true pixel zooms (1:1, 2×, 4×, 8×);
the panels scroll together.

- **Import PNG…** (or drop a PNG on a slot): a 2× image must be exactly twice
  the original width and height, a 4× image four times. An image with the
  same shape but another size is resized for you (shrinking averages pixels,
  growing uses bicubic). A different shape is refused.
- **Sharp scale…** makes a starting point from the original with classic
  pixel methods – no AI:
  - *Nearest*: blocky, every original pixel becomes a 2×2 or 4×4 block.
  - *Scale2x*: keeps hard edges of text, lines and pixel art smooth.
  - *Bicubic*: smooth surfaces.
  - *Keep text crisp*: sharp, edge-preserving scaling for text and HUD –
    round contours instead of pixel stairs, no blur, no halos (see below).
- **From 4×** makes the 2× image from your 4× image.
- **Save PNG** exports a slot (or the original) to paint over it in any
  image editor; import it again when you are done.
- **alpha…**: *use original alpha* copies the transparency of the original
  (useful when an editor or upscaler dropped it); *make opaque* removes
  transparency; *smooth alpha edges* turns hard cut-out edges (only fully
  transparent or fully opaque pixels) into a soft edge of about one pixel.
- **Format**: *auto* uses the pack setting (compressed BC1 without
  transparency, BC3 with transparency – or lossless RGBA8). You can force
  RGBA8 for sharp text and HUD textures. **Show compressed result** previews
  how BC1/BC3 will look.

The studio warns when your image has transparency but the original has none
(the game may show holes) and the other way round.

Many textures at once – for example with an external upscaler – go through
the **Bulk** menu, see [Upscale many textures with an external
tool](#upscale-many-textures-with-an-external-tool).

Add **tags** and **notes** to any texture (where it appears, ideas, to-dos).
**More › Export notes & tags** saves them as a small JSON file – it contains
only hashes and your text, so you can share it with others who work on the
same game.

> Scaled originals are still the game's artwork. Keep packs that contain them
> for yourself; share only packs with your own artwork.

### 4. Choose what goes into the pack

Tick **in pack** on a card or in the detail view. Importing or scaling ticks
the texture for you. For a part of the game, filter first (for example only
*Cockpit*) and press **Select shown**.

### 5. Build the pack

Press **Build pack…** and fill in name, author, version (like `1.0.0`),
license and an optional description. The pack id is made from author and
name (`author.pack-name`). Choose:

- **Format**: compressed (small) or lossless (sharpest, large).
- **Contents**: the selected textures or all textures with your images.
- **Priority**: *normal*, or *fallback* if other packs should win.

The studio writes every image as DDS with a full mip chain, builds the
`.sbpack` (ZIP with the DDS files stored uncompressed, as the launcher
requires), downloads it and checks it right away with the same rules as the
launcher's Packs page (format, game, sizes, formats, checksums, conflicts).
Green means the launcher accepts it.

### 6. Install the pack

1. Steelbound launcher › **Packs** (Steel Battalion or Line of Contact) ›
   **+ Add pack…**, or drop the `.sbpack` onto the launcher window.
2. Set **Graphics › Textures** to *Texture packs* and choose the texture
   detail **2×** or **4× (best)** on the Packs page.

A pack is made for one game: a Line of Contact pack is rejected for Steel
Battalion and the other way round. Texture packs count as *Experimental* in
the launcher.

### 7. Share it on GameBanana (optional)

The studio prepares the files; **you upload them yourself** in your browser.
The studio never uploads, never logs in and has no network access. Steelbound
does not provide, host or recommend texture packs.

1. After a green build press **Prepare for GameBanana…** (or **More ›
   Prepare a pack for GameBanana…** for an existing `.sbpack`).
2. Answer **AI used?** (yes/no – required, it goes into the description and
   the README), check the credits.
3. Press **Prepare files…** and pick a folder. The studio writes
   `<id>-<version>-gamebanana/` with:
   - `<id>-<version>.zip` – **the file you upload**: exactly one `.sbpack`
     plus `README.txt` and `LICENSE.txt`,
   - `description_en.txt` – text to paste (what it replaces, game, version,
     installation, credits, license, AI usage),
   - `preview/` – image grids made **only from your own textures** (no
     before/after with the original game art; add your own in-game
     screenshots),
   - `checklist.txt` – the upload steps.
   Browsers without folder access get one zip with that folder inside: unpack
   it and upload only the inner `<id>-<version>.zip`.
4. Open GameBanana in your browser and submit the zip as a texture pack.
   The submission page of the game can be stored in the dialog; while there
   is no game page yet, the studio shows a hint instead of a link.
5. Paste the address of your mod page (`https://gamebanana.com/mods/…`) into
   **Your GameBanana page**. It is saved for this pack project.

Limits the studio enforces: a license and an author are required, a red pack
cannot be prepared, and a pack made mostly from scaled original artwork gets
a warning (“check the rules of GameBanana and declare AI usage”). You are
responsible for what you upload. Very large packs get a suggestion to share
smaller packs by category, each with its own id.

**Updates:** the studio remembers each pack project (id, last version, mod
page). Pick it under **Pack project** in the build dialog: the id stays, the
next version is proposed (**+ patch** for fixes, **+ minor** for new
textures), and the mod page goes into the pack as `links.gamebanana`. That
lets launchers match the pack to its page even after a manual install. Then
build, prepare again and upload the new zip on the same GameBanana page
(remove or mark the old file).

## Crisp HUD and text

Text, gauges and HUD icons look pixelated when they are only scaled up with
*Nearest* or blurry with *Bicubic*. For these textures:

- Use **Sharp scale… › Keep text crisp** for text and HUD. It rounds the
  pixel stairs of letters and lines but keeps every edge about one pixel
  wide; flat areas stay exactly as they are and no light or dark halos
  appear around the edges. It is a good base to paint over. Fonts with
  on/off transparency whose smoothing is baked into the colour (dark grey
  pixels around light letters, made for a black background) are detected
  automatically: those dark rim pixels become soft transparency first, so
  the letters get a clean edge instead of a blotchy dark fringe. A
  deliberate near-black outline is kept.
- Use **alpha… › smooth alpha edges** for cut-out icons and letters whose
  transparency is hard (on/off). The outline stays where it is, the stairs
  along it become a soft edge.
- Choose **BC3** (or **RGBA8**) for HUD and text textures. BC1 keeps only
  hard on/off transparency, so soft edges turn back into stairs. *auto* picks
  BC3 as soon as an image has soft transparency; the studio shows a hint in
  the slot and when building if a HUD or text texture would end up as BC1.

From the next Steelbound version on, the game filters pack textures smoothly
(linear filtering with mip levels), so crisp 2× and 4× images stay clean in
the game instead of looking blocky.

## Check packs

**Check packs…** validates one or more `.sbpack` files – also packs made with
other tools – against the chosen game and shows which textures are covered by
a higher pack when you use several packs together.

From Steelbound 0.7.1 the launcher can check a pack from the command line,
for scripts and other tools (exit code 0 green, 1 yellow, 2 red):

```
sb_launcher --pack-check my-pack.sbpack --game sb
```

## Continue later

Your images stay in this browser (IndexedDB). To continue on another computer
or after clearing the browser data, use **More › Load a pack into the
workspace…** with your own `.sbpack`: its images, selection and pack details
come back (BC7 images cannot be loaded back).

## Upscale many textures with an external tool

Hundreds of textures one by one take long. The **Bulk** menu moves whole
sets to an upscaler of your choice and back. The studio does not include,
download or recommend any upscaler; it only prepares the files and reads the
results. Examples of such tools are chaiNNer, Upscayl or the Real-ESRGAN
command line – any program that writes PNG files works.

### 1. Export the originals

1. Filter the grid to what you want to upscale (for example *Cockpit*), or
   select textures, or take all of them.
2. **Bulk › Export originals…**, choose *shown*, *selected* or *all*, and
   pick a folder. The studio writes a folder `sb-originals` (Line of
   Contact: `loc-originals`) with:
   - `<hash>.png` for each texture in its original size, with transparency –
     in sub folders by category (switch off for one flat folder),
   - `manifest.json` – game, tool version and per texture hash, size,
     transparency, category and format (no pictures),
   - `HOW-TO-UPSCALE.txt` – the short version of this section.
3. Options: leave out textures smaller than a size (tiny textures gain
   nothing), leave out *Not replaceable* ones (on by default), and
   **transparency also as grey mask**: an extra `<hash>.alpha.png` (white =
   visible) for each texture with transparency, because many upscalers drop
   the alpha channel.

Browsers without folder access download the same folder as one zip. If the
chosen folder already holds an earlier export, the studio asks before it
overwrites any of its files (a smaller export would also replace the
earlier `manifest.json`).

### 2. Upscale them

- Upscale into a **new folder** and keep the export folder as it is (the
  command line route reads the originals from it).
- **Keep the 16-digit hash in every file name.** Additions are fine:
  `upscaled_0123456789abcdef_x4_out.png` is found, `texture1.png` is not.
  Sub folders and upper/lower case do not matter.
- **2× or 4×:** 4× gives the best result; the studio can make the 2× image
  from it. Packs can carry both; the launcher's texture detail picks one.
  **Factor rule:** under 1.5× is refused as no upscale, 1.5× to under 3×
  fills the 2× slot and 3× or more the 4× slot; sizes that are not exactly
  2× or 4× are resized to the slot (shrinking averages pixels, growing uses
  bicubic) and the report lists them.
- **Transparency:** if your upscaler drops it, the studio puts the original
  transparency back (default). For smoother edges also upscale the
  `<hash>.alpha.png` masks with the same factor; the studio uses them instead.
  Upscalers that keep alpha often leave dark or light fringes along cut-out
  edges – check them, or let the studio use the original alpha.
- **Text, HUD and gauges:** AI upscalers tend to smear letters and thin lines.
  **Bulk › Sharp scale many…** with *Keep text crisp* (on by default for HUD &
  fonts) is often the better base for them.
- **Tiling textures (ground, terrain, walls):** they repeat side by side. An
  upscaler that sees only one copy makes the edges not fit – visible seams in
  the game. Use the *tile* / *wrap* / *seamless* mode of your upscaler if it
  has one, or pad the image with a copy of its opposite edges before
  upscaling and cut the padding off afterwards.
- **Large Line of Contact atlases:** the studio lists each 2048 × 2048 atlas
  and its 1024 × 1024 tiles (`manifest.json` marks tiles with `tile_of`).
  Upscale the tiles rather than the atlases: a tile fits every map that uses
  it, and 4× of a tile (4096 px) needs far less memory than 4× of an atlas
  (8192 px).

### 3. Import the results

1. **Bulk › Import upscaled folder…** and choose the folder (or several
   files, or a zip).
2. Options: **Transparency** – *original alpha when the image has none*
   (default), *always the original alpha*, or *keep the image's own alpha*;
   **make the 2× image from the 4× image** when there is no 2× file;
   **replace images that are already there** (off: existing 2×/4× images
   stay and are listed).
3. The studio reads the files one by one (progress, **Cancel**) and ticks
   every imported texture **in pack**. The report shows what was imported,
   made from 4×, resized, skipped (already there, several files for one
   slot), refused (other shape, too small to be an upscale, too large, not
   a readable PNG) and which files it did not know. **Save report…** keeps it
   as a text file.

### 4. Check and build

Look through the result in the detail view (for example filter *with my
2×/4× images*), fix single textures with **Sharp scale**, **alpha…** or your
own edits, then **Build pack…** as usual. The pack check shows right away
whether the launcher accepts the pack.

### On the command line

The same rules without a browser, for scripts and command-line upscalers
(Node.js 18 or newer, from a clone of this repository):

1. Export the originals of your game image (or unpacked game folder):
   ```
   node tools/texture-studio/cli/bulk-export.js D:/Games/my-game.iso D:/work/sb-originals --alpha-separate
   ```
2. Run your upscaler on every PNG of `D:/work/sb-originals` (sub folders
   included) and let it write into `D:/work/sb-upscaled`, keeping the hash in
   the file names.
3. Build and check the pack:
   ```
   node tools/texture-studio/cli/build-pack.js D:/work/sb-originals D:/work/sb-upscaled --out D:/work/my-hd-pack.sbpack --name "My HD Pack" --author me --version 1.0.0 --license CC-BY-4.0
   ```

`bulk-export.js` also takes `--game sb|loc`, `--only-category
font_hud,cockpit,…`, `--min-size N` and `--flat`; it stops without writing
when the output folder already holds files of an earlier export (replace
them with `--overwrite`) or when no texture is left to export (exit 1).
`build-pack.js` takes `--id`, `--description`, `--format
compressed|lossless`, `--alpha auto|orig|image`, `--no-from4`, `--priority
normal|fallback`, `--report <file>` and `--overwrite` (replace an existing
`--out` / `--report` file); it prints the import report and the pack check
and exits with 0 (green, every matched file used), 1 (yellow, or files were
refused or failed – see the report) or 2 (red or nothing built; no pack is
written). Both write only into the output you name, never through links
(symlinks or junctions), and never use the network.

### Limits and memory

- Imported images may be at most 8192 px on each side (4× of a 2048 × 2048
  atlas); larger files, broken PNGs and zip entries that unpack to more than
  their stated size are refused before they fill the memory.
- The studio keeps one image at a time in memory while it imports or scales,
  but every image is stored in the browser (IndexedDB). Thousands of 4×
  images need several GB of disk space there; build packs by category if the
  browser runs out of storage.
- Exported originals and packs made from upscaled originals are still the
  game's artwork. Keep them for yourself, or follow the rules of the site you
  share on and **say that AI was used** (the GameBanana assistant asks).

## Troubleshooting

- *My texture does not change in the game.* Check that **Graphics ›
  Textures** is set to *Texture packs*, the pack is switched on, no higher pack
  covers the texture, and the texture detail is 2× or 4×. With detail 2× only
  2× images are used; with 4× the 4× image is used, else the 2× image.
- *"This file is not an Xbox game image".* The file is no XDVDFS disc image
  (for example a packed archive). Unpack it first, or open the unpacked game
  folder.
- *The game was not recognised.* Without a known `default.xbe` the studio
  asks which game it is.
- *A texture is missing.* Text layers, movie frames and render targets are
  made while the game runs and are not in the image. In a dump a texture is
  only listed once the game used it; play that part of the game.
- *The file or folder dialog does not open.* Some browsers block it for local
  files; the studio then falls back to the classic upload dialog (the file is
  still read in place).

## Development

Plain HTML, CSS and JavaScript – no build step, no dependencies.

- `js/core/` – PNG, DDS, BC1/BC3, ZIP, pack building and validation, the
  GameBanana upload folder (`share.js`), bulk export and import for external
  upscalers (`bulk.js`: name matching, factor and alpha rules, limits), pixel
  scaling, dump reading, and reading the game image: `xdvdfs.js` (disc image
  file system), `xpr.js` (BIN0/XPR0 texture containers, deswizzle, decoding),
  `sbt1.js` (texture ID) and `extract.js` (scan, categories, atlas tiles).
  These files also run in Node.js for the tests.
- `js/app/` – the user interface and browser storage.
- `tests/` – `node --test "tools/texture-studio/tests/*.test.js"` (from the
  repository root: `npm test`). Optional: set `SBPACK_REF` to the path of a
  reference `sbpack.py` to cross-check the built packs.
- `tests/e2e/run-e2e.js <out-folder>` – drives the page in a headless
  Chrome/Edge with a synthetic dump and a synthetic disc image
  (`tests/synthetic.js` and `tests/synthetic-image.js` can also write them
  for trying the studio without the game).
- `cli/image-index.js <image or folder> [--out index.json] [--compare
  dump/index.json]` – the same reading code on the command line: summary,
  optional index and a comparison of the IDs with a dump Steelbound wrote.
  The files it writes come from your game: keep them to yourself.
- `cli/gb-export.js <pack.sbpack> <out-folder> --ai yes|no [--page URL]
  [--credits TEXT] [--submit URL]` – “Prepare for GameBanana” on the command
  line (same code as the dialog, no network). `--example <out-folder>` builds
  a pack from self-made test patterns and exports it.
- `cli/bulk-export.js` and `cli/build-pack.js` – the bulk route on the
  command line (see above). `tests/fake-upscaler.js` stands in for an
  external upscaler in the tests (nearest neighbour, drops alpha).

The pack format follows Steelbound's open `PACK_FORMAT.md` (CC BY 4.0).

## Changes

### 0.3.0 – many textures at once

- **Bulk › Export originals…**: the shown, selected or all textures as
  `<hash>.png` in their original size, with `manifest.json` and
  `HOW-TO-UPSCALE.txt`; sub folders by category, grey alpha masks, minimum
  size. Into a folder, or a zip without folder access.
- **Bulk › Import upscaled folder…**: a folder, files or a zip from any
  upscaler. Matching by the hash in the file name (upscaler additions, sub
  folders and case do not matter), the slot from the size (1.5× to under
  3× → 2×, 3× and more → 4×, resized when not exact; under 1.5× and other
  shapes refused), the original
  transparency back when the upscaler dropped it, upscaled alpha masks,
  2× made from 4×, existing images kept unless you choose to replace them.
  Progress with Cancel and a report you can save.
- **Bulk › Sharp scale many…**: a pixel method for many textures at once,
  *Keep text crisp* for HUD & fonts.
- **Command line:** `cli/bulk-export.js` and `cli/build-pack.js` – the whole
  route from your game image to a checked pack with any command-line
  upscaler, no browser needed. An earlier export or pack is only replaced
  with `--overwrite`; links in the output are refused.
- **Safer with files from elsewhere:** PNG sizes are checked before
  unpacking, unpacking is limited to what an image can hold
  (decompression bombs), zip entries are size-limited.
- Guide: the new section *Upscale many textures with an external tool*.

### 0.2.0 and earlier

Reading textures straight from the game image, 2× / 4× slots with import
and sharp scaling, alpha helpers, pack building and checking, preparing a
pack for GameBanana. See the
[Releases page](https://github.com/Greevee-Lab/Steelbound-Tools/releases)
for the downloads.
