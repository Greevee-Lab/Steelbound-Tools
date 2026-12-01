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

## Optional: AI upscaling

The studio does not include or download any AI model. If you want to use an
external upscaler of your choice: **Save PNG** the original or a sharp-scaled
version, upscale it in that tool, and import the result. Check text, gauges
and thin lines carefully – they are often better redrawn or scaled with
*Scale2x*.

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
  GameBanana upload folder (`share.js`), pixel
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

The pack format follows Steelbound's open `PACK_FORMAT.md` (CC BY 4.0).
