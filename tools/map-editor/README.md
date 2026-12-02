# Steelbound Map Editor

Make your own layout of a **Line of Contact** map: move and turn the bases,
single buildings and other objects (scenery, obstacles), change the side and strength of the bases, place the Battle
Royal start points, pick the
home bases for Capture the Container and set the time limit. The editor saves
your changes as a small **map variant** file (`.sbmv.json`) that Steelbound
applies when a mission starts.

The editor is a plain web page. It works offline, has no network access,
uploads nothing and contains no game data – it reads the maps from **your own
copy** of the game, on your computer, while it runs.

Version **0.2.0** – see [Changes](#changes).

## Start

Download the newest `Steelbound-Map-Editor-<version>.zip` from the
[Releases page](https://github.com/Greevee-Lab/Steelbound-Tools/releases)
and unzip it anywhere (or use `tools/map-editor/` from a clone of this
repository – it is the same page).

1. Double-click **`start.html`** (current Chrome or Edge).
2. **Open game image…** and pick your own Line of Contact disc image
   (`.iso` / `.xiso`). An unpacked game folder works too (▾ next to the button).
3. Pick a **map** at the top.

## Editing

The **top view** (left) and the **3D view** (right) always show the same
state; switch between *Top view*, *Both* and *3D* at the top right.

| What | How |
|---|---|
| Select | Click a base or start point, in either view or in the lists on the left; zoom in to click a single building or object |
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

## Other objects

Zoomed in, the views also show the map's other objects – scenery and obstacles
such as rocks, walls or trees – in grey. Click one to move or turn it like a
building; the panel names it **Object #index (type)**. The game puts a moved
object back on the ground when the mission starts. A few objects keep their own
height in the game (drawn darker); the editor shows them but cannot move them,
because the game would leave them floating or buried. **Reset** (panel or list
*Other objects*) puts an object back to its original place. A variant can change
up to 64 other objects.

## Real sizes

Buildings, bases and objects are drawn with their **real footprint and height**
in both views. The editor reads them from the collision shapes in your copy
(`media/bin/ATARI.bin`) – the boxes the game itself uses for hits and
collisions – while it runs; nothing of it is saved or put into a variant file.
Each collision surface is drawn as its own box: walls are thin plates, roofs
flat ones, and a large building shows up as its hollow shell with what stands
inside it.

Many objects have no collision shape (or one made of several moving parts that
the editor does not read). For them the editor reads the object's own **3D
model** (`media/bin/MODEL.bin`, also only while it runs): the model's
positions are in the same frame and unit as the collision shapes, so the size
fits. Each connected piece of the model becomes a box, and the closest pieces
are merged until at most 32 boxes are left – a group of huts stays a group of
huts instead of one block. Some models have turned parts (a mast with an arm,
for example); the order of the turns is not known, so such a part is drawn as a
box that holds it in any turn, and the panel says the size may look a little
larger. The panel names where a size comes from (collision shape or model).
Only items with neither are drawn with a dashed stand-in size.

When you move or turn something so that its footprint overlaps another one
(and did not in the original), both are outlined in red and the panel and the
file check name them. This is **only a hint**: the game allows overlaps, and
some of them are intended (a building on a base's own area, for example).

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
flat plane with a grid on maps without it); bases, buildings and objects are
boxes of their real size (see *Real sizes*), start points simple markers.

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
The editor reads versions 1 to 3. It saves version 3 only when the variant
moves other objects (`objects`), version 2 when it changes single buildings
(`buildings`) but no objects; every other variant stays version 1, so files
saved before keep their checksum. A Steelbound release that knows only an older
version refuses a file that needs a newer one. The editor's command line
check gives the same answer as the game:

```
node tools/map-editor/cli/mapvar-check.js my-layout.sbmv.json
```

## Changes

### 0.2.0 – first release

- **Top view and simplified 3D view** of every Line of Contact map: move and
  turn the bases, change side and strength, place the Battle Royal start
  points, pick the Capture the Container home bases, set the time limit.
- **Map image:** the overview image of the map from your own copy under the
  top view and on the 3D ground, together with the shaded relief.
- **Single buildings:** move and turn single buildings, not only whole bases
  (format version 2).
- **Other objects:** move scenery and obstacles too (format version 3). The
  editor names why an object cannot move.
- **Real sizes:** objects are drawn with their real size, taken from their
  collision shape or, where they have none, from their 3D model.
- **Overlap hint:** the editor points out objects that overlap.

## License

GPL-3.0-or-later. The 3D preview uses [three.js](https://threejs.org/) (MIT
license, see [vendor/three](vendor/three/README.md)).
