# Texture Studio

Make your own texture packs for **Steel Battalion** and **Line of Contact** in
Steelbound: see every texture your game uses, add sharper 2× and 4× versions,
and build a `.sbpack` that the Steelbound launcher loads. A pack can be as
small as you like – for example only the cockpit.

The studio is a single offline web page. It contains no game data, has no
network access and uploads nothing: it only reads the texture dump your own
game writes, and keeps your images and notes in your browser.

## What you need

- Steelbound with your own copy of the game.
- A current **Chrome** or **Edge** (tested). Other browsers with folder
  upload may work but are not tested.

## Step by step

### 1. Collect the textures in Steelbound

**Steelbound 0.7.1 and newer:** in the launcher, open **Tools › Collect
textures** (Steel Battalion or Line of Contact), press **Collect next
session** and start the game. Play the parts you want to change – menus, a
mission, the cockpit, … – then quit. Collecting turns itself off after that
session. **Open folder** shows the `texture_dump` folder in your Steelbound
data folder; pick exactly this folder in step 2.

Every texture the game uses is written **once** as a PNG, named by its
content hash, plus an `index.json` with size, format, transparency, a
category guess, the game and the Steelbound version:
- Steel Battalion: `texture_dump/dump/`
- Line of Contact: `texture_dump/loc/dump/`

Playing more later simply adds the new textures to the same dump.

**Older versions, or by hand:** close the game, open your `user.cfg` (the
launcher shows where it is under **Advanced › Diagnostics › Show**) and add
two lines (any empty folder):

```
tex_dump=1
tex_dump_dir=D:/SteelboundTextures
```

Before 0.7.1 use `remaster_dir=` instead of `tex_dump_dir=`. Remove the lines
again when you are done – dumping costs some speed.

### 2. Open the dump

1. Open `index.html` from this folder in your browser.
2. Press **Open dump folder…** and pick the `texture_dump` folder (or the
   folder you set by hand) – the studio finds both games by their folders.
   You can also pick a `dump` folder directly; dumps from 0.7.1 name their
   game, older ones make the studio ask which game it is.
3. Chrome and Edge remember the folder: next time use **Reopen "…"**.

### 3. Find textures

The grid shows all textures of the selected game. Filter by **category**
(HUD & fonts, Cockpit, Ground, Buildings, Vehicles, Effects, Menus, World,
Other), **size**, **transparency** and state (with or without your images,
selected, with notes). The search looks at hash, your tags and notes and the
source file name from the dump.

Textures marked **Not replaceable** are written by the game while it runs
(movies, text layers). The game never swaps them, so the studio does not
offer them for packs. They are hidden by default.

Categories come from a guess in Steelbound's dump. If one is wrong, change
**Category in pack** in the detail view; packs use your choice (the launcher
uses categories for its per-category detail limits).

### 4. Make your 2× / 4× versions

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

### 5. Choose what goes into the pack

Tick **in pack** on a card or in the detail view. Importing or scaling ticks
the texture for you. For a part of the game, filter first (for example only
*Cockpit*) and press **Select shown**.

### 6. Build the pack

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

### 7. Install the pack

1. Steelbound launcher › **Packs** (Steel Battalion or Line of Contact) ›
   **+ Add pack…**, or drop the `.sbpack` onto the launcher window.
2. Set **Graphics › Textures** to *Texture packs* and choose the texture
   detail **2×** or **4× (best)** on the Packs page.

A pack is made for one game: a Line of Contact pack is rejected for Steel
Battalion and the other way round. Texture packs count as *Experimental* in
the launcher.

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
- *A texture is missing from the dump.* It is only dumped when the game uses
  it; collect again and play that part of the game.
- *The folder dialog does not open.* Some browsers block it for local files;
  the studio then falls back to the classic folder upload dialog.

## Development

Plain HTML, CSS and JavaScript – no build step, no dependencies.

- `js/core/` – PNG, DDS, BC1/BC3, ZIP, pack building and validation, pixel
  scaling, dump reading. These files also run in Node.js for the tests.
- `js/app/` – the user interface and browser storage.
- `tests/` – `node --test "tools/texture-studio/tests/*.test.js"` (from the
  repository root: `npm test`). Optional: set `SBPACK_REF` to the path of a
  reference `sbpack.py` to cross-check the built packs.
- `tests/e2e/run-e2e.js <out-folder>` – drives the page in a headless
  Chrome/Edge with a synthetic dump (`tests/synthetic.js` can also write one
  for trying the studio without the game).

The pack format follows Steelbound's open `PACK_FORMAT.md` (CC BY 4.0).
