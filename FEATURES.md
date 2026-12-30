# DMDCAM Feature Reference

**Version 3.19.0** — 2.5D CAM for the Masso G3 router, and nesting and programs for CandCNC CommandCNC plasma tables  
**Stack:** Electron 29 + React 18 · Formats: DXF R12–2024 · Post Processors: Masso G3, LinuxCNC, GRBL, CommandCNC plasma and others

---

## Table of Contents

1. [File Operations](#file-operations)
2. [CAD / Drawing Tools](#cad--drawing-tools)
3. [CAD Edit Tools](#cad-edit-tools)
4. [Selection & Transform](#selection--transform)
5. [Snap & Grid](#snap--grid)
6. [CAM Operations](#cam-operations)
7. [Common Operation Parameters](#common-operation-parameters)
8. [Tool Library](#tool-library)
9. [Machine Profiles & Post Processors](#machine-profiles--post-processors)
10. [Stock Configuration](#stock-configuration)
11. [Text Engraving](#text-engraving)
12. [Inlay Operations (Tapered Pocket / Plug)](#inlay-operations-tapered-pocket--plug)
13. [V-Carve](#v-carve)
14. [Dogbone Fillets](#dogbone-fillets)
15. [G-Code Panel](#g-code-panel)
16. [Layer Management](#layer-management)
17. [Reference Image & Auto-Trace](#reference-image--auto-trace)
18. [Array & Offset Tools](#array--offset-tools)
19. [View & Display](#view--display)
20. [CAD, CAM, 3D and PLASMA](#cad-cam-3d-and-plasma)
21. [Keyboard Shortcuts](#keyboard-shortcuts)
22. [Project Files & Persistence](#project-files--persistence)
23. [Exported file names](#exported-file-names)
24. [Inlay cutting order](#inlay-cutting-order)
25. [V-Carve: letters cut in, or standing up](#v-carve-letters-cut-in-or-standing-up)
26. [V-Carve: clearing wide areas with end mills](#v-carve-clearing-wide-areas-with-end-mills)
27. [Keeping toolpaths up to date](#keeping-toolpaths-up-to-date)
28. [Plasma](#plasma)
29. [3D: carving an STL model](#3d-carving-an-stl-model)

Pockets, adaptive, inlays, V-carves and 3D carvings are worked out in the background. A box at the bottom of the drawing shows what is being worked on, with **Cancel**; the rest of the program keeps working. Changing the shapes, the settings or the stock meanwhile starts it over.

---

## File Operations

| Action | Shortcut | Description |
|---|---|---|
| New Project | Ctrl+N | Create a blank project |
| Open Project | Ctrl+O | Load a saved `.dmdcam` or `.mcam` project file |
| Save Project | Ctrl+S | Save current project to disk |
| Save Project As | Ctrl+Shift+S | Save project to a new filename |
| Import DXF | Ctrl+I | Import 2D geometry from AutoCAD DXF (R12–2024); auto-detects units and preserves layers. Blocks are opened up into plain shapes, and an outline that ends where it began counts as closed. A file with no units is read in the units the app is set to. It says what was left out (text, dimensions, hatches) |
| Export DXF | Ctrl+Shift+D | Export all canvas entities back to DXF format with layer info preserved |
| Export G-code | Ctrl+E | Save the program(s) for the calculated operations: one file per bit, or one per board with a toolchanger. See [Exported file names](#exported-file-names) |
| Import SVG | Ctrl+Shift+V | Import shapes from an SVG file |
| Export SVG | Ctrl+Shift+E | Export the drawing as SVG |
| Import Reference Image | Toolbar | Load a JPG/PNG/BMP/GIF/WEBP image to trace over |

---

## CAD / Drawing Tools

All tools are in the **CAD Tools panel** (left sidebar, visible in CAD mode). Most tools also have a single-letter hotkey.

| Tool | Key | Icon | Description |
|---|---|---|---|
| Select | S | ▲ | Click to select; drag from an empty spot for a select box; drag from anywhere inside the selection to move it; Shift+click for one piece of an outline |
| Line | L | ╱ | Click start point, click end point; Shift constrains to 45° increments |
| Circle | C | ○ | Click center, then click or type radius; diameter input overlay appears at first point |
| Arc | A | ⌒ | Click start point, click a midpoint on the arc, click end point |
| Rectangle | R | □ | Click one corner, click opposite corner; Shift forces a square; W/H input overlay available |
| Polyline | P | ⌒╱ | Click to add vertices; **A** toggles arc segments (tangent mode by default), **L** returns to line segments, **3** toggles 3-point arc mode, **C** closes the path, **Enter** finishes |
| Polygon | ⬡ | ⬡ | Click center; set number of sides in the overlay (persists across draws); click to set radius |
| Text |  | T | Drag a box and type. The text fills the box and stays editable; it can also be curved. See [Selection & Transform](#selection--transform) |
| Mirror | M | ⇔ | Select entities first, then click two points to define the mirror axis; ghost preview shown while defining axis |

### Polyline Arc Sub-modes

When in polyline arc mode (`A`):

| Key | Mode | Behavior |
|---|---|---|
| *(default)* | Tangent arc | One click sets the endpoint; arc is automatically smooth and continuous with the previous segment |
| `3` | 3-point arc | Two clicks — first sets a midpoint on the arc, second sets the endpoint; reverts to tangent mode after committing |
| `L` | Return to lines | Switches back to straight line segments |

---

## CAD Edit Tools

| Tool | Key | Icon | Description |
|---|---|---|---|
| Trim | T | ✂ | Click the part to take away: it goes, back to whatever crosses it on each side. Works on lines, arcs, circles, ellipses and joined outlines, and arcs stay arcs |
| Extend | E | →\| | Click near an open end to carry it on to the next thing it meets. Works on lines, arcs and open polylines |
| Fillet | F | ╭ | Click the two sides of a corner to round it: sides of one joined outline (AutoCAD polylines, rectangles), loose lines and arcs, or a mix. Do it again on a rounded corner to change the radius. Radius set in the bottom-right box |
| Chamfer | H | ⌐ | Click the two sides of a corner to cut it off; works on the same shapes as Fillet, straight sides only. Distances set in the bottom-right box |
| Measure | *(panel)* | ⊢→ | Click two points to read distance with a label; click a third point to show the included angle with an arc indicator; resets after third click |
| Dimension | D | |↔| | Click a line, circle or arc (or two points), then click where the size goes. It stays on the drawing, follows the shape when the shape changes, and is saved with the project. Shift+click uses the exact point. Click a dimension to pick it, drag to move it, Delete removes it. Never cut or exported |
| Join | J | *(button)* | Lines, arcs and open polylines whose ends meet become one polyline; arcs stay arcs |
| Explode | X | *(button)* | Takes a polyline apart into its lines and arcs |

---

## Selection & Transform

The drawing is only changed on the **CAD** tab. On **CAM** and **PLASMA** you pick shapes: one click takes a whole outline (loose lines and arcs included) in or out of the selection, Shift+click takes a single piece. A click on empty space changes nothing; Esc or the Clear button empties the selection. On CAD, double-click adds the whole connected outline.

**Picking several at once:** drag a box from an empty spot. Left to right takes only what is completely inside; right to left takes everything it touches. Hold Ctrl to take shapes out instead, Shift to start a box on top of the selection. Ctrl+A or the All button takes everything on the visible layers.

To move things on CAD, press and drag from anywhere inside the selection's box (Shift keeps it straight, Esc puts it back). Right-click → Move is still there for exact point-to-point moves.

**Text boxes:** pick the Text tool, drag a box and type. The text fills the box and stays inside it. Drag the box or its corners and it refits; double-click it later to change the words, font or size. **Curve** bends it up over an arch or down round the bottom, up to most of a full circle; with Set height you can type the radius to match a round sign. Operations on the text pick up the new letters and are recalculated. Right-click → Turn into Plain Shapes to edit single letters (it can't be retyped after that).

| Feature | Where | Description |
|---|---|---|
| Select entity | Select tool / canvas click | Highlights entity; shows grip handles |
| Select box | Drag from an empty spot | Left to right takes what is completely inside; right to left takes everything it touches |
| Add or remove | Click / Shift+click | Click takes a whole outline in or out of the selection; Shift+click takes a single piece |
| Select All | Ctrl+A or the **All** button | Selects all visible shapes |
| Select by Layer | Layers panel | Click a layer name to select all entities on that layer |
| Move (drag) | CAD tab | Press and drag from anywhere inside the selection's box |
| Grip editing | One shape selected | Yellow square grips on endpoints and cyan diamond grips on midpoints/centers move individual points; the arc midpoint grip changes its radius and keeps its ends |
| Rotate handle | Selection bbox | Blue circle above the selection bounding box; drag to rotate the selection around its centroid |
| Scale handles | Selection bbox | Yellow squares at bounding box corners (visible when ≥2 entities selected); drag to scale uniformly |
| Context Menu — Cut | Right-click | Copy selected entities to clipboard and delete them |
| Context Menu — Copy | Right-click | Copy selected entities to clipboard |
| Context Menu — Copy with Base Point | Right-click | Copy entities; prompts for a base point before paste |
| Context Menu — Paste | Right-click | Paste clipboard entities at original position or relative to a base point |
| Context Menu — Move | Right-click | Two-click move: click base point, click destination |
| Context Menu — Scale… | Right-click | Typed scale dialog; applies uniform scale factor to selection |
| Context Menu — Rotate… | Right-click | Typed angle dialog; rotates selection around its centroid |
| Context Menu — Erase | Right-click | Delete selected entities |
| Delete | Del | Delete currently selected entities |
| Nodes on several shapes | Drag | With several shapes picked, all their nodes show. Ends that sit on the same point move together |
| Undo | Ctrl+Z | Undo last entity edit (up to 50 snapshots) |
| Redo | Ctrl+Y | Redo last undone entity edit |
| Coordinate input | Space (while drawing) | Opens X/Y dialog to enter an exact point position; Tab switches fields |

---

## Snap & Grid

| Feature | Where | Description |
|---|---|---|
| Endpoint snap | Automatic | Snaps cursor to line/arc/polyline endpoints |
| Midpoint snap | Automatic | Snaps to segment midpoints |
| Center snap | Automatic | Snaps to circle/arc centers |
| Tangent snap | Automatic | While drawing a line: where it just touches a circle or arc |
| Snap to | CAD Tools panel | Turns each kind on or off (End, Middle, Center, Cross, Tangent, Grid); remembered |
| Intersection snap | Automatic | Snaps to line-line intersections |
| Grid snap | **Snap to → Grid** | 1/4" grid in inch mode, 10 mm in mm |
| Snap indicator | Canvas | A mark with the name of the snap at the cursor |

---

## CAM Operations

Operations are created in the **Operations panel** (CAM mode, right sidebar). Each operation has a dedicated parameters section.

### 2D Contour

Profile cut following a closed or open curve.

- **Cut side:** Outside / Inside / Center-line  
- **Stock to leave:** Radial allowance for finish passes  
- **Lead-in:** Plunge, Ramp (configurable angle), or Tangential Arc  
- **Tabs:** Auto or manual placement; tab shapes: DMD Curve (the default), Flat or Triangle; width and height  
- **Finish pass:** Optional second pass with separate stock allowance and feed rate  
- **Depth per pass / number of passes**

### 2D Pocket

Clear an enclosed area.

- **Cut side:** Inside or Outside  
- **Stepover %**  
- **Start from center** toggle  
- **Rest machining:** Leave areas for a smaller tool; set previous tool diameter  
- **Lead-in:** Plunge, Ramp, or Helical  
- **Finish pass** with separate allowance  
- **Boundary clipping:** Confine cuts to selected entities rather than the full stock outline

### 2D Adaptive

High-efficiency trochoidal pocket clearing.

- **Stepover %**  
- **Optimal load %** (arc engagement limit)  
- **Rest machining**  
- **Lead-in:** Plunge, Ramp, or Helical  
- **Cut side:** Inside / Outside

### Face

Surfacing passes across stock.

- **Stepover %**  
- **Facing angle**  
- **Stock margins:** X+, X−, Y+, Y− overhang beyond stock  
- **Lead-in:** Plunge or Ramp  
- **Progressive depth passes**

### Drill

Point drilling with optional peck cycle.

- **Peck depth** (0 = full-depth single plunge)  
- **Chip break / dwell** option  
- **Spindle RPM, feed rate, plunge rate**

### Bore

Helical boring interpolation for precise circular pockets.

- **Helical pitch**  
- **Direction:** Climb or Conventional  
- **Tool diameter**

### Circular

Concentric circular passes from center outward.

- **Stepover %**  
- **Helical entry** option  
- **Rest machining**  
- **Direction:** Climb / Conventional

### Engrave

Single-pass vector engraving along entity shapes.

- Fixed depth cut; follows open or closed curves exactly  
- **Depth, Top Z, Safe Z, Feed, Plunge**

### Trace

Open-curve tracing (similar to Engrave; optimized for open paths).

### Slot

Slot routing with ramp entry.

- **Ramp angle**  
- **Direction:** Climb / Conventional  
- **Progressive depth passes**

### 2D Chamfer

Chamfer-mill along a profile edge.

- **Cut side:** Outside edge / Inside edge  
- **Chamfer angle** and **width**  
- **Tool diameter, Top Z, Safe Z**

### Thread Mill

Helical thread milling.

- **Pitch**  
- **Direction:** Right-hand / Left-hand  
- **Type:** Internal / External  
- **Spindle RPM**

---

## Common Operation Parameters

These appear on nearly every operation:

| Parameter | Description |
|---|---|
| Entity assignment | "Assign Selected" button links the current canvas selection to the operation |
| Tool selection | Pick from library (shows name + diameter) or enter diameter manually |
| Spindle RPM | Spindle speed |
| Feed rate | XY cutting speed |
| Plunge rate | Z descent speed |
| Total depth | Full cutting depth |
| Depth per pass | Step-down per cutting pass; or set number of passes to auto-calculate |
| Top of stock (Z) | Z reference height of the stock surface |
| Safe Z | Rapid-travel clearance height |
| Direction | Climb vs Conventional milling direction |
| Lead-in style | Plunge / Ramp (+ angle) / Helical / Tangential Arc |

---

## Tool Library

Located in the **Tools tab** of the right sidebar (CAM mode).

| Feature | Description |
|---|---|
| Tool list | All saved tools shown with name, type icon, and diameter |
| Add tool (+) | Create a new tool entry |
| Tool types | Flat, Ball, Tapered, Upcut, Downcut, Compression, Diamond, V-bit |
| Tool number | 1–99 machine slot number; duplicate numbers flagged with a warning |
| Units (IN / MM) | Each tool keeps its own, whatever the project is set to. Its sizes, feeds and depth per pass are typed and shown that way, also in the tool menus. Switching never changes the bit's real size. Tools from before follow the program until one is picked. Fusion and VCarve imports keep the units from the file |
| Diameter | In the tool's units |
| Tip diameter | For tapered/V-bit tools |
| Taper angle | For tapered/V-bit tools |
| Cutting Length | From the tip to the top of the cutting edges |
| Shank Diameter | The plain round part above the cutting edges |
| Sticks Out | How far the bit sticks out of the collet |
| Flutes | Number of flutes |
| Material | Carbide, HSS, Cobalt, Ceramic, Diamond PCD |
| Notes | Free-text notes field |
| Feeds & Speeds profiles | Per-material RPM, feed, plunge, depth-per-pass, stepover — add rows for: MDF, Plywood, Softwood, Hardwood, Aluminum, HDPE, Acrylic, Foam, Brass, Steel, Copper |
| Save / Delete | Persist changes or remove the tool |
| Import from Fusion 360 | Import `.json` tool library from Fusion 360; auto-maps types and materials |
| Import from VCarve | Import `.vtdb` tool database from VCarve Pro |

### Bit length check

When an operation is calculated, DMDCAM works out how much wood stands right beside the bit at its deepest and compares that with the bit's Cutting Length, and with how far it Sticks Out of the collet. Wood already cleared by earlier operations doesn't count. If the bit is too short, the Ops tab says so, and **💾 G-code** asks before it saves. If a bit has no Cutting Length and the cut is deeper than three times its diameter, the Ops tab says how long the bit has to be.

---

## Machine Profiles & Post Processors

Accessed via the **Machine Setup** button (top toolbar, CAM mode) or **Ctrl+Shift+M**.

### Machine Profiles

| Feature | Description |
|---|---|
| Profile list | Named profiles with post-processor type badge; active profile highlighted |
| Add / Delete profile | Create new profiles; delete with confirmation |
| Active profile | One profile active at a time (single-instance lock) |

### Hardware Configuration

| Setting | Description |
|---|---|
| X/Y/Z travel | Machine working envelope in mm |
| Max spindle RPM | Upper spindle speed limit |
| Min spindle RPM | Lower spindle speed limit |
| Max feed rate (XY) | Maximum XY rapid/feed speed |
| Max feed rate (Z) | Maximum Z rapid/feed speed |
| Machine home position | X/Y/Z home coordinates |

### Post Processor Settings (Masso G3)

| Setting | Description |
|---|---|
| Output units | mm or inch; auto-converts all parameter values |
| Coolant | Off, Flood (M8), or Mist (M7) |
| Spindle ramp-up delay | Seconds to dwell after M3 before starting the cut |
| Safe Z | Rapid clearance height |
| Tool change Z | Height to raise before M6 tool change |
| Line numbering | Toggle N-code line numbers; set increment |
| Home at end | Emit G28 return-to-home at program end |
| Program header | Freeform G-code prepended to every file |
| Program footer | Freeform G-code appended to every file |
| Tool number mapping | Table mapping library tool IDs to machine tool slot numbers for M6 codes |

---

## Stock Configuration

The **Stock tab** is the first tab on the right, and where a new project starts. Every workspace (the main board, and each inlay pocket and plug) has its own.

| Feature | Description |
|---|---|
| Width / Length / Thickness | Board size, in the units set by the IN / MM switch |
| Z reference | Work-zero height; preset buttons: Stock Top / Stock Bottom |
| Datum selector | 3×3 grid (TL/TC/TR, ML/MC/MR, BL/BC/BR) sets which corner/edge/center is the machine origin |
| Stock bounds display | Shows computed stock min/max X, Y, Z in world coordinates |
| WCS selector | G54–G59 work coordinate system dropdown |
| Fit Stock to Part | Sizes the board to the drawing plus the **Stock Offset** on each side |
| Move to Origin | Shifts all entities so the selected datum lands at (0, 0) |

---

## Text Engraving

For most signs, use the **Text** tool on CAD (text boxes) and V-Carve the letters. This separate operation engraves, outlines or pockets text without putting it in the drawing; add it with **+** on the Ops tab.

| Feature | Description |
|---|---|
| Text content | Multiline text input |
| Font selection | System font picker (dynamically loads installed fonts) |
| Cap height | Font size (controls height of capital letters in mm) |
| Output mode — Engraved | V-bit trace follows the skeleton of each letter |
| Output mode — Outlined | Contour cut around the outer profile of each letter |
| Output mode — Filled | Pocket operation with configurable stepover fills each letter |
| Place on canvas | Click **Place** button then click the canvas to position the text |
| Generate Geometry | Converts font outlines to CAD entities (lines, arcs) on the canvas |
| Common CAM params | Depth, Top Z, Safe Z, Feed, Plunge, Tool selection |

---

## Inlay Operations (Tapered Pocket / Plug)

Two linked operation types for producing fitted wood inlays.

### Passes, in cutting order

| Pass | What it does |
|---|---|
| Taper Contour | Cuts the angled walls while there is solid wood behind them |
| Taper Cleanup | Takes the last 0.005" off the walls, and the corners |
| Bulk Endmill | Clears the big open areas |
| Detail Endmill | Clears where the bulk end mill won't fit |

Each pass has its own tool, RPM, feed, plunge and number of passes, and can be turned off.

### The fit

| Setting | Description |
|---|---|
| Squeeze | How much bigger than the pocket the plug is on each side once it is clamped home. 0.005" to start; 0.003–0.007" is ideal. The same number gives the same fit with any bit angle |
| Glue Gap | Space left under the plug for glue (0.02") |
| Saw Gap | Space between the board and the plug's blank, to saw it off (0.075") |
| Total plug depth | Pocket Depth − Glue Gap + Saw Gap |
| Stands proud before clamping | How high the plug sits when dropped in by hand |
| Mirror X / Mirror Y | Which way the plug is flipped over to glue it in |

### Inlay Wizard

A 5-step guided workflow (**⬡ Inlay** on the CAM toolbar, or Ctrl+Shift+W) that makes a pocket and one or more plugs, each in its own workspace tab. Settings can be saved as a preset. The Inlay Wizard Guide walks through it.

---

## V-Carve

Variable-depth V-bit carving for text and artistic shapes.

| Feature | Description |
|---|---|
| V-bit half angle | Half-angle of the cutter (e.g. 15° for a 30° bit) |
| Tip diameter | Flat-bottom tip diameter (0 for a true pointed V-bit) |
| Max depth | Maximum carving depth limit |
| Clear flat areas | Where the shape is wider than the bit can reach, follow the walls at max depth and clear the flat middle |
| Flat stepover | Spacing between passes on the flat floor |
| Medial axis preview | Toggle magenta skeleton overlay on canvas showing the computed centerline skeleton |
| Calculate button | Run medial axis computation and show skeleton before generating toolpath |

---

## Cut Preview

**◉ Cut Preview** on the CAM toolbar shows the wood after the calculated operations in the current workspace have been cut.

| Feature | Description |
|---|---|
| Pass slider / Play | Step through the job, or click a pass to see the wood right after it |
| Rapid check | Rapids that run through wood are shown in red, with a Show me button |
| Depth readout | Hover to read the depth; zoom in for finer detail |
| Inlay fit | Puts a simulated plug into its pocket: how far it drops in, how proud it stands before clamping, and where the seam is squeezed or open |

---

## Dogbone Fillets

Drills internal corners so square-edged parts fit flush in pockets.

| Feature | Description |
|---|---|
| Auto mode | Automatically finds all sharp internal corners in selected geometry |
| Manual mode | Click individual corners on the canvas to select which ones get dogbones |
| Corner selection display | Highlights selected corners on canvas |
| Tool diameter | Sets the drill/endmill diameter (determines dogbone hole size) |
| Depth parameters | Depth, Top Z, Safe Z |
| Feeds & speeds | Spindle RPM, feed rate, plunge rate |

---

## G-Code Panel

Located in the **G-Code tab** of the right sidebar (CAM mode).

| Feature | Description |
|---|---|
| Syntax-highlighted preview | Color-coded display: comments (green), G0 rapids (red), G1 feeds (green), G2/G3 arcs (cyan), M-codes (yellow), N-codes (gray) |
| Cycle time estimate | Computed from move distances and feed rates; displayed as HH:MM:SS |
| Move count | Total number of G-code moves |
| Line count | Total number of output lines |
| Generate button | Recalculates G-code from all enabled operations |
| Export | One file per bit, or one per board with a toolchanger. See [Exported file names](#exported-file-names) |
| Post processor settings | Inline controls for units, coolant, spindle delay, Safe Z, tool-change Z, line numbers, home-at-end |

---

## Layer Management

Located in the **Layers panel** (left sidebar, CAD mode).

| Feature | Description |
|---|---|
| Layer list | All DXF layers with name, color swatch, and entity count |
| Visibility toggle | Eye icon shows/hides each layer on the canvas |
| Select by layer | Click a layer name to select all entities on that layer |

---

## Reference Image & Auto-Trace

Available in the **top toolbar** in CAD mode when an image is loaded.

| Feature | Description |
|---|---|
| Import Reference Image | Loads a raster image (JPG/PNG/BMP/GIF/WEBP) as a semi-transparent underlay; auto-scales to ~200 mm wide |
| Opacity slider | 5–80 % opacity for the image underlay |
| Width | The picture's real width; everything traced comes out to that size |
| Clear image | Removes the reference image |
| Auto-Trace | Turns the picture's dark shapes into closed outlines made of lines and true arcs, with sharp corners kept. Type the picture's Width first. Threshold picks itself (Auto) or drag it; Smooth irons out rough edges; Ignore specks leaves out dust. ✓ Apply Trace adds the outlines, selected, as one undo step |

---

## Array & Offset Tools

Accessed from the **top toolbar** in CAD mode (require an active selection).

### Array (Offset button → Array dialog)

| Tab | Feature | Description |
|---|---|---|
| Rectangular | Columns / Rows | Number of instances in each direction |
| Rectangular | X / Y spacing | Distance between instances (mm or inch) |
| Circular | Count | Total copies (including original) |
| Circular | Center X / Y | Auto-calculated from selection bounds; editable |
| Circular | Start angle | Angular offset of first copy |

### Offset (CAD Tools panel; the ± Offset button and O key jump to it)

| Setting | Description |
|---|---|
| Distance | Typed in the project's units; Enter does it |
| Out / In / Both | Bigger, smaller, or one of each. Open lines move to one side or the other |
| Round corners | Rounds the outside corners instead of keeping them sharp |
| One outline around all | A single outline around everything picked |
| Preview | Shown in green while the pointer or cursor is in the Offset box |

Lines stay lines and each arc stays one arc. Loose lines and arcs that make an outline are offset as that outline.


---

## View & Display

| Feature | Where | Description |
|---|---|---|
| ☀ Light / 🌙 Dark | Right end of the toolbar | Switches the whole app between a light and a dark look, and is remembered. Pale drawing lines (white, yellow) are shown darker on the light background; the drawing and exported files keep their own colors |
| Sharper 3D wood | **▦ Wood** view, on the 3D tab or in CAM's **◈ View** | Zoomed in close enough to see blocks, the part on screen is cut again on a finer grid once the view holds still |
| Zoom In | Ctrl+Plus / scroll wheel | Zoom into the canvas |
| Zoom Out | Ctrl+Minus / scroll wheel | Zoom out of the canvas |
| Zoom to Fit | ⊡ button / Ctrl+Shift+H | Frame the drawing and its board |
| Pan | Middle-click drag / Alt+drag | Pan the viewport |
| Show Toolpaths | Top toolbar toggle | Show/hide calculated toolpath lines on canvas |
| Show Rapids | Top toolbar toggle | Show/hide rapid (air) moves |
| Toolpath colors | Canvas | Cutting moves = green, rapids = red/dashed, plunges = orange |
| Z-level filter slider | CAM mode canvas | Scrub through depth passes to visualize individual Z levels |
| Medial axis overlay | V-Carve operation | Magenta skeleton shown when **Show Medial Axis** is toggled in the operation |
| Stock rectangle | Canvas | Semi-transparent stock boundary always shown in CAM mode |
| Origin crosshair | Canvas | Red (X) and green (Y) crosshair at the datum origin |
| Entity colors | Canvas | Default blue, selected yellow, hovered light-blue |

---

## CAD, CAM, 3D and PLASMA

Pick a screen with the **✏ CAD / ⚙ CAM / ⚡ PLASMA** buttons (top left).

| Mode | Available Features |
|---|---|
| **CAD** | The only place the drawing is changed: drawing and edit tools, text boxes, measure, mirror, array, offset, layers, reference image and trace. Right side: Props and Stock. Toolpaths are hidden; **⬡ Paths** shows them faded behind the drawing, and they follow the changes. CAD and CAM each remember their own Paths setting |
| **CAM** | Router jobs: Stock, Tools, Ops and G-code tabs, inlays, Cut Preview, Z-level slider |
| **PLASMA** | Plasma jobs: Nest, Materials, Machine, and the Sheet, Ops and G-code tabs |

---

## Typing numbers

Clicking in a number box picks the whole number, so typing replaces it; click again to change part of it. `.004` works without the zero. An empty box goes back to what it was.

---

## Keyboard Shortcuts

### File & Project

| Shortcut | Action |
|---|---|
| Ctrl+N | New Project |
| Ctrl+O | Open Project |
| Ctrl+S | Save Project |
| Ctrl+Shift+S | Save Project As |
| Ctrl+I | Import DXF |
| Ctrl+Shift+D | Export DXF |
| Ctrl+Shift+V | Import SVG |
| Ctrl+Shift+E | Export SVG |
| Ctrl+E | Export G-code |

### Edit

| Shortcut | Action |
|---|---|
| Ctrl+Z | Undo |
| Ctrl+Y | Redo |
| Ctrl+A | Select All |
| Delete | Delete selected entities |

### View

| Shortcut | Action |
|---|---|
| Ctrl+Shift+H | Zoom to Fit |
| Ctrl++ | Zoom In |
| Ctrl+− | Zoom Out |

### Machine

| Shortcut | Action |
|---|---|
| Ctrl+Shift+W | Open Inlay Wizard |

### Drawing (canvas, CAD mode)

| Key | Action |
|---|---|
| S | Select tool |
| L | Line tool |
| C | Circle tool |
| A | Arc tool (or arc segment in polyline) |
| R | Rectangle tool |
| P | Polyline tool |
| M | Mirror tool |
| T | Trim tool |
| E | Extend tool |
| F | Fillet tool |
| H | Chamfer tool |
| O | Go to the Offset box |
| D | Dimension |
| J / X | Join / Explode |
| Space | Open coordinate input dialog (while drawing) |
| Escape | Cancel current draw operation / close dialog |

### Polyline-specific

| Key | Action |
|---|---|
| A | Toggle arc segments (enters tangent arc mode) |
| L | Return to straight line segments |
| 3 | Toggle 3-point arc mode (while in arc mode) |
| C | Close the polyline path |
| Enter | Finish and commit the polyline |

---

## Project Files & Persistence

| Item | Storage | Contents |
|---|---|---|
| Project file (`.dmdcam`) | User-selected path | Entities, layers, operations, stock config, machine config, post config, geometry bounds |
| Tool library | Electron store (global) | All saved tools with feeds/speeds profiles; default tools pre-populated |
| Machine profiles | Electron store (global) | All machine profiles and post processor settings; one profile active at a time |

### DXF Import Capabilities

- Auto-detects drawing units (unitless, mm, inch) and converts to app units
- Preserves layer names and colors
- Supported entity types: Line, Circle, Arc, Polyline (LWPolyline and Polyline), Spline (approximated)

### G-code Export Formats

| Format | Extension |
|---|---|
| Masso G3 NC | `.nc` |
| Generic G-code | `.gcode` |
| Tormach | `.tap` |
| Generic CNC | `.cnc` |

---

## Exported file names

Type a **Project name** (right of the workspace tabs), or save the project and its file name is used.

| Machine | Board | Inlay plugs |
|---|---|---|
| No toolchanger | `Star Board 1.nc`, `Star Board 2.nc` (one per bit, in cutting order) | `Star Board Inlay 1-1.nc`, `Star Board Inlay 2-1.nc` (plug, then file) |
| **Toolchanger installed** (Machine settings) | `Star Board.nc`, with `T# M6` before each bit | `Star Board Inlay 1.nc`, `Star Board Inlay 2.nc` |

Cuts follow the operation list. Cuts with the same bit are only grouped when nothing cut in between overlaps them. With a toolchanger, every bit must come from the Tool Library and have its own number, or the file is not written.

## Inlay cutting order

Taper Contour first, then Taper Cleanup (same bit), Bulk Endmill, Detail Endmill. The tapered walls are cut while there is solid wood behind them; clearing first lets small parts break off. The tapered bit eases in from a corner, or slopes down along the wall where there is no corner.

Every bit has a **Passes** number (1 = full depth at once). The wizard starts with proven feeds: tapered bit 15 in/min at 20,000 rpm, 1/4" 30 in/min at 15,000, 1/8" 20 in/min at 18,000, 2 mm 10 in/min at 20,000.

## V-Carve: letters cut in, or standing up

**Carve → Inside the shapes** cuts the letters into the board. **Background around them** cuts the board away and leaves the letters standing. It goes to the edge of the board set on the Stock tab, so no outer rectangle is needed (one the size of the board is ignored if it is selected). Border Width leaves a flat frame of wood around the edge. Selecting an outer outline with Inside the shapes still works as before.

## V-Carve: clearing wide areas with end mills

Where a shape is too wide for the V-bit to reach both walls at Max Depth, the middle is a flat floor. **Clear With → End mills** cuts that floor with a large end mill and, if ticked, a small one that only takes what the large one couldn't reach. The V-bit does the walls, corners and tight spots. It goes first by default so small raised pieces keep their support; Cut First changes that. Each bit gets its own file, or a tool change with a toolchanger.

## Keeping toolpaths up to date

The Stock tab comes first, and is where a new project starts. If the stock, a shape or a text is changed after calculating, the affected toolpaths are dropped and calculated again as soon as you leave the Stock tab or CAD. Export stops with a message if an operation that is turned on has not been calculated, instead of leaving it out of the file. Drag the panel's left edge to make it wider; double-click the edge to put it back.

## Plasma

| Feature | Description |
|---|---|
| ▦ Nest | Part list from the drawing or DXF/SVG files, with quantity (or Fill), material, priority and rotation, nested onto as many sheets as it takes. Parts can be moved, turned, bumped, locked and re-nested by hand; red means closer than the spacing asked for |
| ⚡ Materials | Kerf, cut speed, lead-in, amps, volts, pierce delay and heights for each thickness |
| ⚙ Machine | CommandCNC settings: which corner is X0 Y0, table size, heights, RS485 and air, and path rules that slow down with the THC off on small holes, tight curves and sharp corners |
| 💾 Plasma G-code | One program per sheet, `Name-sheet1.tap`; cuts that aren't on a nested sheet go in `Name-loose.tap`. Curves are written as true G2/G3 arcs |
| Checks | Duplicate lines are cut once. Warnings for lead-ins with no clear spot, outlines with a gap, materials with no amps, spots thinner than the kerf, and programs bigger than the table |

The Plasma Setup & First Cut guide covers this start to finish.

---

## 3D: carving an STL model

The **◆ 3D** tab has what a carving needs and nothing else. Work down the right side:

| Step | Description |
|---|---|
| 1 Model | **Load STL**, then its size. **File Is In**: STL files don't say inches or mm; if the size is about 25 times off, change this. **Height** changes how deep the carving is without changing the rest. **Start Below Top** sinks the whole model. **Turn** and **Tip** are quarter turns. It says how deep it carves and how much wood is left |
| 2 Board | Size, thickness and where zero is. **Fit Board to Model** sizes the board around it, thickness too, with **Extra Each Side**. The arrows on screen show X0 Y0 Z0 |
| 3 Rough | Clears in steps of **Depth per Pass**, leaving a little on every side for the finish bit. **Clear Around Model** also takes the wood beside the model down to the lowest spot carved, so shorter bits reach; **Leave at Board Edge** keeps wood for clamps |
| 4 Finish | Close lines that follow the model. Where roughing couldn't reach, it steps down by its own **Depth per Pass** first |
| 5 Cut Out | Last of all, cuts around the outside of the model and through the board, with tabs to hold it: DMD Curve, Flat or Triangle. **Slide Tabs** moves them all around the edge |
| 6 More | Direction of the lines, whether to cut to the model's edge or stay inside it, and Safe Z |
| Calculate | Runs in the background and shows a percent; the rest of the app keeps working. **Cancel** stops it. Changing something while it runs starts it over |
| G-code | One file per bit, or tool changes with a toolchanger. Cuts from the CAM tab on the same board are saved too |

The model sits in the middle of the board, with its highest point at the top of the wood, and is saved with the project. Bits can be flat, ball nose or tapered ball nose, from the Tool Library or typed in. It cuts from straight above, so undercuts are not reached.

The finished board is cut on screen once, and checked for rapids that run through wood; **Show me** goes to each one. Zoomed in close, the part on screen sharpens by itself after a moment. On the CAM tab a carving shows as a dashed outline, so you can place text around it.

---

*DMDCAM is developed by Mike Parnell. Built with Electron and React.*
