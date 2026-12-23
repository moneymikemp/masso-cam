# DMDCAM

A 2.5D CAD/CAM program for the Masso G3 CNC router and CandCNC CommandCNC plasma tables. Draw or import a design, set up the cuts, check them on screen, and save the G-code. See [FEATURES.md](FEATURES.md) for everything it does.

## Features

### Operations
- **2D Contour** — Profile cuts (outside/inside/center), with tabs, ramp entry, finish pass
- **2D Pocket** — Pocket clearing with inward offsets, finish pass
- **2D Adaptive** — Trochoidal-style clearing with optimal load control
- **Face** — Raster surface facing passes
- **Drill** — Point drilling with peck, chip break, dwell
- **Bore** — Helical bore interpolation
- **Circular** — Circular pocket from center outward
- **Engrave** — Follow DXF curves at depth
- **Trace** — Open curve following
- **Slot** — Slot with ramp entry
- **2D Chamfer** — Chamfer milling along contours
- **Thread** — Helical thread milling
- **V-Carve** — Letters and art carved in, or left standing with the background cut away; wide areas cleared with end mills
- **Inlay** — Matched tapered pocket and plug, with a wizard and an on-screen fit check

### Plasma
- Nesting onto one or more sheets, with hand editing
- Material library with kerf, speeds, amps and volts
- CommandCNC programs, one per sheet, with true arcs and path rules

### CAD Input
- DXF import (AutoCAD R12 through 2024)
- Supports: Lines, Arcs, Circles, LWPolylines, Polylines, Splines, Ellipses
- Layer management with visibility toggle
- Select by click, select box or the All button
- Text boxes: text that fits its box, stays editable, and can be curved
- SVG import, and image tracing to clean closed outlines

### Tool Library
- Saved on your computer and shared by all projects
- Multiple tool types (flat, ball, V-bit, upcut, downcut, etc.)
- Per-material feeds & speeds presets
- Default library included (8 common tools)

### Post Processor
- Masso G3 compatible Fanuc-dialect G-code
- Configurable: units (mm/inch), coolant, line numbering, safe Z, etc.
- Estimated cycle time
- Syntax-highlighted G-code preview

### Project
- Save/load projects (.dmdcam files; legacy .mcam files can still be opened)
- Full undo/redo support

---

## Building the .exe (GitHub Actions — no local install needed)

### Step 1: Create a GitHub account
Go to https://github.com and sign up (free).

### Step 2: Create a new repository
1. Click **New repository**
2. Name it `dmd-cam`
3. Set it to **Public** (required for free Actions minutes)
4. Click **Create repository**

### Step 3: Upload the project files
Option A — GitHub Desktop (easiest):
1. Download GitHub Desktop: https://desktop.github.com
2. Clone your new repository
3. Copy all these project files into the cloned folder
4. Commit and push

Option B — GitHub web upload:
1. In your repository, click **Add file → Upload files**
2. Drag and drop all the project files/folders
3. Click **Commit changes**

### Step 4: Watch it build
1. Go to your repository on GitHub
2. Click the **Actions** tab
3. You'll see "Build Windows Installer" running
4. Wait ~5-10 minutes

### Step 5: Download your .exe
1. When the build is green ✅, click on it
2. Scroll down to **Artifacts**
3. Download **DMDCAM-Windows-Installer**
4. Unzip it — inside is `DMDCAM Setup X.X.X.exe`
5. Run the installer on your Windows machine

A push to `main` builds the installer **and publishes it as a release**. To build a test installer from another branch, go to **Actions → Build Windows Installer → Run workflow** and pick the branch.

---

## Local development (if you have Node.js)

```bash
npm install
npm start
```

## Local build

```bash
npm run build
```

The installer will be in the `dist/` folder.

---

## Usage

1. **Stock** — On the Stock tab, set the board size and which corner is X0 Y0.
2. **Draw or import** — Draw on the CAD screen, or File → Import DXF (Ctrl+I).
3. **Select** — On CAM, click shapes, drag a box around them, or press **All**.
4. **Add an operation** — Click **+** on the Ops tab. The selected shapes are assigned to it. For an inlay, click **⬡ Inlay** instead.
5. **Set it up** — Pick a tool from the library, then set depths and feeds.
6. **Calculate** — Click **⟳ Calculate**. A green dot means it's ready. After that, changes recalculate by themselves.
7. **Check it** — **◉ Cut Preview** shows the finished wood and any rapids that run through it.
8. **Save** — **💾 G-code** saves the files, named after the project.

For plasma, use the **⚡ PLASMA** screen: Import DXF → ▦ Nest → Apply → 💾 Plasma G-code.

---

## G-code compatibility

Generated code uses:
- G20/G21 for units
- G90 absolute positioning
- G0 rapid, G1 feed, G2/G3 arcs
- M3/M5 spindle, M8/M9 coolant
- G4 dwell
- M30 program end

Tested format: Masso G3 v3.xx firmware

---

## License
MIT
