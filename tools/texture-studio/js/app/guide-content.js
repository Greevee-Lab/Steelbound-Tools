// SPDX-License-Identifier: GPL-3.0-or-later
// guide-content.js - texts of the in-studio Guide (offline, rendered with textContent).
(function () {
  'use strict';
  // Inline markup inside strings: **bold** and `code` only.
  // Blocks: ['h4', text, anchorId?] ['p', text] ['ul', [text,…]] ['ol', [text,…]] ['tip', text] ['warn', text] ['link', url, label]
  const CHAPTERS = [
    {
      id: 'first-pack',
      title: 'Your first pack in 10 minutes',
      body: [
        ['p', 'This walk-through makes a small pack, for example only one cockpit texture, and loads it in the game. Everything stays on your computer.'],
        ['ol', [
          '**Open your game image.** Press **Open your game image** (or **Open game image…** at the top) and pick your own `.iso` / `.xiso`. An unpacked game folder works too (**▾ › Open an unpacked game folder…**). The studio reads all textures in a few seconds.',
          '**Pick a texture.** Filter the grid by category, for example **Cockpit**, and click a texture. The original is on the left, your 2× and 4× slots are next to it.',
          '**Fill a slot.** Either press **Sharp scale…** and choose a method (see "Upscaling base-game textures"), or paint in an editor: **Save PNG**, edit, then **Import PNG…** (or drop the PNG on the slot). A 2× image must be exactly twice the original size, a 4× image four times.',
          '**Select it.** Tick **in pack**. Importing or scaling ticks it for you. For a whole part of the game filter first and press **Select shown**.',
          '**Build the pack.** Press **Build pack…**, enter name, author, version (like `1.0.0`) and license, and build. The studio checks the result with the same rules as the launcher. Green means the launcher accepts it.',
          '**Install it.** In the Steelbound launcher open **Packs** for the right game, press **+ Add pack…** (or drop the `.sbpack` on the launcher window). If the Packs page says the game uses the original textures, press **Use texture packs**. Then choose the texture detail **2×** or **4×** on the Packs page.'
        ]],
        ['tip', 'Start small. One category (HUD & fonts or Cockpit) is quick to build, easy to check in the game and a good base to grow from.'],
        ['p', 'A pack is made for one game: a Line of Contact pack is rejected for Steel Battalion and the other way round. Texture packs count as "Experimental" in the launcher.'],
        ['p', 'If a texture does not change in the game, check that the pack is switched on, no higher pack covers the texture, and the detail level is 2× or 4×.']
      ]
    },
    {
      id: 'upscale',
      title: 'Upscaling base-game textures',
      body: [
        ['p', 'The game textures are small. You can make 2× and 4× versions inside the studio or with an external tool. You can mix both routes in one pack.'],
        ['h4', 'Inside the studio', 'inside'],
        ['ul', [
          '**Sharp scale…** (single texture) and **Bulk › Sharp scale many…** (many at once): classic pixel methods, no AI, fast, predictable.',
          '**Keep text crisp**: the best base for HUD, fonts and gauges.',
          '**AI upscale…** in the detail view and **Upscale many…** (with presets per category, for example HUD & fonts → Keep text crisp, Ground → AI with tile/wrap mode) use an offline AI model. Models are added under **Models › Add model file…** (ONNX). The dialogs have their own help; read it there for model requirements and options.'
        ]],
        ['h4', 'Sharp scale methods', 'sharp'],
        ['ul', [
          '**Nearest**: blocky; every original pixel becomes a 2×2 or 4×4 block. Only for pixel-art look or as a technical base.',
          '**Scale2x**: smooths stairs on hard edges (text, lines, pixel art) without blur.',
          '**Bicubic**: smooth surfaces and gradients. Blurry on text.',
          '**Keep text crisp**: round contours instead of stairs, edges about one pixel wide, no halos. Fonts with baked-in dark rims are detected and get a clean soft edge.',
          '**Lanczos**: sharper than Bicubic for surfaces and photos; can ring slightly at hard edges.',
          '**xBR-style**: edge-aware, keeps diagonal edges clean on hard-edged graphics (signs, markings, pixel art) without blur.',
          '**Filter…** (next to Sharp scale) works on your image in the slot: **Sharpen** (light or strong, unsharp mask) and **Reduce noise** (light or strong, keeps edges). Sharpen lightly and check the Quality report for halos (see "Typical mistakes").'
        ]],
        ['h4', 'External upscaler (Bulk and command line)', 'external'],
        ['p', 'The studio does not include or recommend any upscaler. Any program that writes PNG files works.'],
        ['ol', [
          '**Bulk › Export originals…** writes `<hash>.png` per texture (original size, with transparency), `manifest.json` and `HOW-TO-UPSCALE.txt`. Optional grey alpha masks (`<hash>.alpha.png`) help because many upscalers drop transparency.',
          'Upscale into a **new folder**. **Keep the 16-digit hash in every file name**; additions like `upscaled_<hash>_x4_out.png` are fine.',
          '**Bulk › Import upscaled folder…** matches files by hash, picks the 2× or 4× slot from the size, restores the original alpha when the upscaler dropped it, and shows a report.'
        ]],
        ['p', 'Without a browser use `cli/bulk-export.js` and `cli/build-pack.js` (Node.js 18 or newer); the README has the commands and options.'],
        ['tip', 'Do the HUD and text with Keep text crisp, the rest with your upscaler. AI upscalers tend to smear letters and thin lines.']
      ]
    },
    {
      id: 'methods',
      title: 'Which method for which category',
      body: [
        ['p', 'Short recommendations. Categories are a suggestion from the studio; change **Category in pack** if one is wrong.'],
        ['ul', [
          '**HUD, fonts, text.** Method: Keep text crisp, then **alpha… › smooth alpha edges** for cut-out icons. Format: BC3 or RGBA8, never BC1. Check: letters stay one pixel wide, no dark fringe, Game view at distance still readable.',
          '**Cockpit.** Method: AI, Lanczos or Bicubic for surfaces, Keep text crisp for labels and gauges. Format: auto; RGBA8 for fine gauge faces. Use 4× here, you look at it closely. Check: no changed colour or brightness (Quality report).',
          '**Ground and terrain tiles.** They repeat, so the edges must fit. Method: AI with tile/wrap mode, or Bicubic, then **Inspect… › Tile › Make seamless**. Format: BC1 (opaque). Check: Tile tab, no visible seams or repeating bright spots.',
          '**Line of Contact buildings (atlases).** The game builds 2048 × 2048 atlases from 1024 × 1024 tiles. Replace the **tiles**, not the atlas: a tile fits every map that uses it and 4× of a tile (4096 px) needs far less memory than 4× of an atlas (8192 px). An entry for the whole atlas only fits that atlas. Check: tile edges against neighbours in the game, no colour change at the borders.',
          '**Effects with alpha** (smoke, flames, glows). Method: Bicubic or AI, then keep the original alpha or **smooth alpha edges**. Premultiplied or dark edges cause halos: use **alpha… › use original alpha** if an upscaler damaged it. Format: BC3. Check: Quality report (alpha lost or changed shape, halos).',
          '**Sky.** Method: Bicubic or AI, low sharpening. Format: BC1 if opaque. Check: no banding, no visible seam where the sky wraps.',
          '**Portraits and faces.** Method: AI, then check the colours; skin tones shift easily. Format: BC1 or BC3 as the transparency demands. Check: Compare tab with the split slider.'
        ]],
        ['tip', 'When unsure: 2× with Bicubic is always a safe start. Make a better version only for textures you actually notice in the game.']
      ]
    },
    {
      id: 'mistakes',
      title: 'Typical mistakes',
      body: [
        ['p', 'Most problems are visible in the studio before you build. Use **More › Quality report…**, and in the detail view **Inspect…** (Tile, Game view).'],
        ['ul', [
          '**Seams on repeating textures.** The image is fine alone but shows lines in the game. See: **Inspect… › Tile** (3×3 repeat, seams marked). Fix: **Make seamless**, or upscale with the tile/wrap mode of your tool.',
          '**Alpha fringes and halos at cut-out edges.** Light or dark outlines around icons, leaves, effects. See: Quality report (alpha, halos), Compare with the A/B toggle on a dark and a light background. Fix: **alpha… › use original alpha** or **smooth alpha edges**; avoid heavy sharpening.',
          '**Wrong format (BC1 or BC3).** See "Formats" below. A soft-edged texture saved as BC1 gets stairs back; the Quality report flags BC1 used with soft transparency. Fix: set **Format** to BC3 or RGBA8.',
          '**Colour or brightness shift.** Some upscalers change gamma or saturation. See: Quality report (shift vs. original), Compare tab. Fix: use another model or settings, or correct the image in an editor.',
          '**Too much sharpening.** Bright and dark rims along edges. See: Quality report (halos/over-sharpening), zoom into edges in Compare. Fix: less or no sharpening, a softer method, or Reduce noise instead.',
          '**Moiré and flicker on fine patterns** (grids, mesh, fine stripes) at a distance. See: **Inspect… › Game view**, look at the mip levels. Fix: soften the pattern slightly or use a lower-contrast version.',
          '**Size not exactly 2× or 4×.** The studio resizes same-shape images, which blurs them. The Quality report flags it. Fix: export at the exact factor.'
        ]],
        ['h4', 'Formats', 'formats'],
        ['ul', [
          '**BC1**: 1-bit alpha (transparent or not), small. Good for opaque textures.',
          '**BC3**: smooth alpha, twice the size of BC1. Use for HUD, text and effects.',
          '**RGBA8**: lossless, 4× larger than BC3. Use for small, sharp HUD or text textures.',
          '**auto** picks BC1 for opaque images and BC3 for images with transparency. **Show compressed result** previews the BC1/BC3 look.'
        ]]
      ]
    },
    {
      id: 'factor',
      title: '2× or 4×, memory and size',
      body: [
        ['p', '4× has 16 times the pixels of the original, 2× has 4 times. Size and graphics memory grow with it, and so does the work of making and checking the images.'],
        ['h4', 'Rough sizes'],
        ['ul', [
          'BC1: 0.5 byte per pixel. BC3: 1 byte per pixel. RGBA8: 4 bytes per pixel.',
          'Add about 33% for the mip levels.',
          'Example: a 256×256 original at 4× is 1024×1024. BC1 ≈ 0.7 MB, BC3 ≈ 1.4 MB, RGBA8 ≈ 5.6 MB.'
        ]],
        ['h4', 'The 2× and 4× slots', 'slots'],
        ['p', 'Each texture has a 2× and a 4× slot. The exact size is original × factor. An image with the same shape but another size is resized for you (shrinking averages pixels, growing uses bicubic); the quality suffers, so export exact sizes when you can. A different shape is refused. **From 4×** makes the 2× image from your 4× image. Imported images may be at most 8192 px per side.'],
        ['h4', 'In the launcher'],
        ['p', 'The texture detail on the launcher\'s Packs page (original, 2×, 4×) decides what is used. With 2× only 2× images are used. With 4× the 4× image is used, and the 2× image if there is no 4× image. In a pack, an entry with only a 2× image still works at 4×.'],
        ['tip', 'Recommendation: 2× for most textures, 4× where you look closely (cockpit, HUD). A pack with only 2× is much smaller and runs on weaker graphics cards.'],
        ['p', 'The studio keeps your images in the browser. Thousands of 4× images need several GB of disk space there. Build by category, or use parts, if the browser runs out of storage.']
      ]
    },
    {
      id: 'parts',
      title: 'Publishing big packs in parts',
      body: [
        ['p', 'A pack with many 4× textures can get large. Sites limit the size of a file, so the studio can split one pack into several complete packs.'],
        ['h4', 'Build in parts'],
        ['ol', [
          'Press **Build pack…** and tick **Split into parts**.',
          'Set **Max size per part (MB)**. Default 1400. 1 MB = 1,000,000 bytes. A small reserve is kept for README and LICENSE in the upload zip.',
          'Build. The studio shows the parts and checks every part and all parts together (no conflicts).'
        ]],
        ['p', 'How the parts are made:'],
        ['ul', [
          'Parts are grouped by category, for example Part 1 = HUD & fonts + Cockpit, Part 2 = Ground.',
          'A category is split by size only if it does not fit into one part.',
          'A texture is never in two parts.',
          'Each part is a complete pack with its own id: `author.pack-name.part1`, `.part2`, … Same version. The name is "My Pack (Part 1 of 3)". The description lists all parts.',
          'Players install all parts. Priority between parts does not matter because no texture is in two parts.'
        ]],
        ['h4', 'Upload to GameBanana: one page per part'],
        ['p', '**Prepare for GameBanana…** writes one upload zip and one description per part ("install all parts") and a checklist.'],
        ['ul', [
          'Every part gets its **own** GameBanana page. The Steelbound launcher checks one page per installed pack for updates and compares with the newest file on that page, so a page must hold one part only.',
          'Each page holds only the **current** file of its part. When a part changes, upload the new file on its page and remove the old one.',
          'Each page names and links the other parts: paste the description of that part (`description_part1_en.txt`, …) into the page.',
          'After the first upload paste the address of each page into the studio (**Part 1 page**, **Part 2 page**, … in the build or GameBanana dialog). The pack project remembers them; prepare again so every description links all pages, and the next build writes each part\'s own page into that part.',
          'Check GameBanana\'s current upload rules yourself; the size per part is only a setting in the studio, not a fact it knows.'
        ]],
        ['h4', 'Updates'],
        ['p', 'The pack project remembers which texture is in which part, and the page of each part. In the next version textures stay in their part where possible, and the studio shows which parts changed. Replace the file only on the pages of the changed parts. Pick the project under **Pack project** in the build dialog; the id stays and the next version is proposed (**+ patch** for fixes, **+ minor** for new textures).'],
        ['tip', 'Change the part size only when you must. A new size moves textures between parts, and then every part needs a new upload.']
      ]
    },
    {
      id: 'rights',
      title: 'Rights and AI disclosure',
      body: [
        ['warn', 'Scaled original artwork is still the game\'s artwork. Keep packs that are made from scaled or upscaled originals for yourself, or check the rules of the platform before you share them.'],
        ['ul', [
          '**Share only your own artwork.** Textures you painted or created yourself are yours to license. An upscale of the original is not.',
          '**Declare AI usage honestly.** If an AI model made or changed any texture, say so. GameBanana asks, and the studio asks **AI used?** (yes/no, required) when you prepare files; the answer goes into the description and the README.',
          '**Choose a license** that fits what you share, for example CC-BY-4.0 (others can reuse it if they credit you). A license and an author are required for the GameBanana files. Respect the license of any tool, model or source image you used.',
          '**Credits.** Name the people and tools whose work is in your pack.',
          '**Previews.** The generated previews contain only your own textures. For screenshots you add yourself, follow the platform rules for game material.'
        ]],
        ['p', 'Steelbound does not provide, host or recommend texture packs. The studio never uploads anything, never logs in and has no network access: you upload the files yourself, in your browser, and you are responsible for what you publish.'],
        ['link', 'https://gamebanana.com/', 'GameBanana (opens in your browser)']
      ]
    },
    {
      id: 'quality',
      title: 'Quality tools',
      body: [
        ['h4', 'Inspect… (one texture)', 'inspect'],
        ['p', 'Open a texture in the detail view and press **Inspect…**. The dialog has four tabs:'],
        ['ul', [
          '**Compare**: the original enlarged next to your image, with a split slider and an A/B toggle. Zoom is coupled.',
          '**Tile**: shows the texture as a 3×3 repeat with seams marked. **Make seamless** either re-scales the original with wrap-around edges, or blends the edges of your image.',
          '**Game view**: the mip levels (how the texture looks from a distance) and the BC1/BC3 compressed result.',
          '**Quality**: the checks for this texture.'
        ]],
        ['h4', 'Quality report (all textures)', 'report'],
        ['p', '**More › Quality report…** checks every texture that has your images and shows a traffic light per row (green, yellow, red). Click a row to jump to the texture. It checks:'],
        ['ul', [
          'colour and brightness shift against the original,',
          'alpha lost or changed shape,',
          'halos and over-sharpening,',
          'size not exactly 2× or 4×,',
          'BC1 used with soft transparency.'
        ]],
        ['tip', 'Run the report before every build. Red rows are worth a look; yellow ones are hints, not errors.']
      ]
    }
  ];
  const api = { CHAPTERS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.SBTS.guide = api;
})();
