# Steelbound Map Editor

Make your own layout of a **Line of Contact** map: move and turn the bases and
single buildings, change the side and strength of the bases, place the Battle
Royal start points, pick the
home bases for Capture the Container and set the time limit. The editor saves
your changes as a small **map variant** file (`.sbmv.json`) that Steelbound
applies when a mission starts.

The editor is a plain web page. It works offline, has no network access,
uploads nothing and contains no game data – it reads the maps from **your own
copy** of the game, on your computer, while it runs.

## Start

1. Double-click **`start.html`** (current Chrome or Edge).
2. **Open game image…** and pick your own Line of Contact disc image
   (`.iso` / `.xiso`). An unpacked game folder works too (▾ next to the button).
3. Pick a **map** at the top.

## Editing

The **top view** (left) and the **3D view** (right) always show the same
state; switch between *Top view*, *Both* and *3D* at the top right.

| What | How |
|---|---|
| Select | Click a base or start point, in either view or in the lists on the left; zoom in to click a single building |
| Move | Drag it. The buildings of a base (everything within 300 m) move and turn with it |
| Turn | <kbd>Q</kbd> / <kbd>E</kbd> by 15° (<kbd>Shift</kbd>: 1°), or the heading field |
| Exact place | X / Z fields on the right (metres) |
| Side, strength | Fields on the right; *Original* keeps the game's value |
| Undo one item | **Back to original** or <kbd>Del</kbd> |
| Top view | Wheel: zoom, drag on empty ground: pan, <kbd>F</kbd>: whole map |
| Top view background | **Map image** / **Relief** / **Both** at the top right of the top view, with the opacity of the map image next to it |
| 3D view | Left drag: orbit, right drag: pan, wheel: zoom |
| VT eye height | Look from a walker's eye height at the selection; <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> to walk, drag to look; **Orbit view** goes back |

**Show** at the top switches the rules the views use: *Conquest*, *Battle
Royal* (shows the start points) or *Capture the Container* (sides from the
container rules, home bases A and B marked).

On the left you set the variant's **name** and **license** (both required), an
optional short **author** name and description, the **modes** it applies in,
a different **time limit** and the **container home bases**.

## Single buildings

Zoom in on a base in the top view (or get close in the 3D view) and click one
of its buildings. Drag it to move it, turn it with <kbd>Q</kbd> / <kbd>E</kbd>
or the heading field – the same controls as for a base. The panel on the right
names it **Building #index (type)**: its place in the map's object table and
its building type in your copy.

A building moves and turns with its base until you move or turn it on its own.
From then on it keeps its own place (and heading, if you turned it), even when
you move its base later; the other buildings of the base still follow the base.
**Reset** (in the panel or in the list *Single buildings* on the left) gives the
building back to its base. A variant can change up to 64 single buildings.

If a file names a building that your copy has not at that place (another
release of the game or another map), the editor marks it as *missing* and the
game skips it – nothing else is changed.

## Map image

The top view shows the map's own overview image from your copy
(`media/BumpData/mapNNrgb.tga`, the ground colours with roads, rivers and
clearings) under the bases, together with the shaded relief of the ground
height. Choose **Map image**, **Relief** or **Both**; the slider sets how strong
the map image is. In the 3D view **Map image on ground** paints the same image
onto the terrain.

The image is read while the editor runs, like everything else from your copy.
It is never saved, cached or put into a variant file. If your copy has no
readable map image for a map, the editor shows the relief only.

Placement: the image covers the whole 14 km map, one pixel per 50 m ground
cell, west on the left and north at the top of the top view. I checked this on
every map of the World disc that has ground data: only this placement makes the
image follow the slopes of the ground (steep slopes are darker on every map),
and the bases sit on the roads and clearings of the image. (In an ordinary image
viewer the file looks upside down compared to the top view, because there
north is at the bottom.)

The 3D view is simplified: the ground comes from your copy's height data (a
flat plane with a grid on maps without it); bases, buildings and start points
are simple shapes. The shapes have fixed sizes – the maps store positions, not
the size of the buildings.

## Saving and sharing

**Save variant…** writes a cleaned `.sbmv.json` file: texts lose local paths,
e-mail addresses and control characters, and the file is written in one fixed
form, so the same layout always gets the same **checksum** (shown under *File
check*). Saving changes counts the variant's version up.

**Open variant…** loads a file again. Files are checked with exactly the same
rules the game uses; a file the editor accepts, Steelbound accepts too.

A variant file contains only **your changes** – positions, settings and your
own texts, with references like "map 10, base 3" to the player's own copy. It
never contains parts of the game, so you can share it. In a match everybody
needs the same file.

## In Steelbound

Map variants are experimental. Set the file in Steelbound's configuration
(`loc_map_variant=<path to the file>`); without it the game is the original.
The variant applies from the next mission start, only on its map and in the
modes it lists.

## Format

The format is `steelbound-map-variant`, specified by the Steelbound project.
The editor reads versions 1 and 2 and saves version 2 only when the variant
changes single buildings (`buildings`); every other variant stays version 1,
so files saved before keep their checksum. A Steelbound release that knows
only version 1 refuses a file with single buildings. The editor's command line
check gives the same answer as the game:

```
node tools/map-editor/cli/mapvar-check.js my-layout.sbmv.json
```

## License

GPL-3.0-or-later. The 3D preview uses [three.js](https://threejs.org/) (MIT
license, see [vendor/three](vendor/three/README.md)).
