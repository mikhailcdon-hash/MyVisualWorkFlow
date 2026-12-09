# Facet Studio

A desktop 3D modeling app for the Mac (it also runs on Windows, Linux and in a browser).
It mixes two styles of working:

- **Quick design, like building with blocks.** Drag shapes onto the workplane, size them in
  millimetres, mark some as **holes**, and **Combine** them: solids join together and holes cut
  out. Great for 3D printing.
- **Real modeling, like a pro tool.** Switch to **Edit mode** and work on vertices, edges and faces:
  extrude, inset, bevel, loop cut, subdivide, merge, fill, and more. Add **modifiers** (Subdivision,
  Mirror, Array, Bevel, live Boolean…) that change the shape without destroying it.

Everything is in **millimetres** with **Z pointing up** (the same as 3D printers and slicers).

---

## Run it on your Mac

You need **Node.js** once (it's the engine that runs the app's tools).

1. Install Node.js 20 or newer from <https://nodejs.org> (pick the "LTS" button), or with
   Homebrew: `brew install node`.
2. Open **Terminal** and go to this folder, for example:
   ```bash
   cd ~/Downloads/MyVisualWorkFlow/3d-studio
   ```
3. Install the app's parts (only needed the first time, takes a minute):
   ```bash
   npm install
   ```
4. Start the app:
   ```bash
   npm start
   ```
   A window called **Facet Studio** opens.

**Want a real Mac app you can put in Applications?** Run `npm run dist` (it has its own icon). When it finishes, open the
`release` folder and double-click the `.dmg`. (macOS may say the app is from an unidentified
developer the first time: right-click the app › **Open** › **Open**.)

**Developer mode** (the app reloads as you change code): `npm run dev`.
**In a browser instead:** `npm run web` and open <http://localhost:5174>. Saving then downloads files.

---

## The basics (5-minute tour)

| To… | Do this |
| --- | --- |
| Add a shape | Click it in the **Shapes** panel, or drag it onto the grid |
| Look around | **Right-drag** to orbit, **Shift + right-drag** to pan, **scroll** to zoom. On a trackpad: two-finger scroll orbits, Shift + scroll pans, pinch zooms. Or use the round buttons at the top-right of the view |
| Select | Click. **Shift/⌘-click** adds. **Drag a box** on empty space to select many |
| Move / rotate / scale | Press **W / E / R** and drag the coloured arrows, rings or boxes. Moves snap to the grid (change the step at the top) |
| Exact sizes | Type into **Position / Rotation / Size** on the right. You can type maths like `20+5`, `1in` or `3cm`. Drag a number left/right to scrub it |
| Stack shapes | Drag a shape over another one: it climbs on top and sits on its surface. Drag it off and it lands back on the grid (hold **Alt** to slide without climbing). Shapes dragged from the panel onto the side of another shape stand on that face |
| Reuse your designs | Select something and click **＋ Save selection as part** (left panel). It appears under **My parts** in every project: click or drag it in. **⌘C / ⌘V** also copy and paste between projects |
| Build on a face | Pick the **Workplane** tool (**⇧W**, the last tool on the left bar) and click any face: the grid moves onto it, and new shapes stand on that face. Click empty space with the tool (or *View › Reset workplane*) to go back |
| Make a hole | Select a shape and press **Shift+H** (or click **Hole** on the right) |
| Combine | Select solids and holes, press **⌘G**. Holes are cut out, solids are joined |
| Edit the mesh | Press **Tab** (or double-click a shape). **1 / 2 / 3** choose vertices / edges / faces. **Shift+E** extrude, **I** inset, **⌘B** bevel, **⌘R** loop cut (then click an edge) |
| Soft editing | In Edit mode press **O** (or the dotted-circle button): moving a vertex also pulls its neighbours smoothly. **[ ]** change the reach; you can also change it after the move in the small panel |
| Tweak the last action | After extrude, inset, bevel, etc. a small panel appears bottom-left: change the numbers and the result updates |
| Undo | **⌘Z** (redo: **⇧⌘Z**). The full history is in **Scene › History** |
| See it nicely | Shading buttons at the top: Wireframe, Solid, Material, **Rendered** (soft shadows and reflections) |
| Look inside | **View › Section view** (**⌥X**) cuts everything open along X, Y or Z; drag the slider to move the cut |
| 3D print | **File › Print check** (closed surface, size vs. your printer bed, weight, thinnest wall), then **Export** STL or 3MF. **Show thickness map** colours walls that are too thin red |
| Sculpt | Select a shape, click **Sculpt** at the top. Paint on it with the brushes at the bottom (**1–7** switch brush, **[ ]** brush size, **X** mirror). **Add detail** makes strokes smoother |
| 3D text | Click **Text** in the Shapes panel, then type your words on the right |
| Animate | Select a shape, press **K** (key) at frame 0. Click further along the timeline at the bottom, move the shape — a new key is made for you. Press **Space** to play |
| Make a video | Click **● Video** on the timeline: record the animation, or a turntable that spins the camera around your model |
| All shortcuts | **⌘/** |

## What's inside (v0.8)

- **Viewport:** orbit/pan/zoom-to-cursor, single or four-view layout (Top/Front/Right/Perspective),
  perspective/orthographic, smart grid, print-bed outline, X-ray, size label, measuring tool.
- **Shapes:** box, rounded box, cylinder, sphere, geo-sphere, cone, pyramid, wedge, torus, tube,
  plane, star, heart. Each stays editable (radius, sides…) until you edit its mesh.
- **Objects:** move/rotate/scale gizmo with snapping, duplicate, group/ungroup, align, mirror,
  drop to workplane, hide/lock, outliner with drag-to-parent.
- **Booleans:** Combine (solids + holes), Union, Subtract, Intersect, plus a live Boolean modifier.
- **Mesh editing:** vertex/edge/face selection (click, box, edge loops, linked, grow, invert),
  extrude (region or individual), inset (region or individual), bevel (with segments),
  loop cut (multiple cuts + slide), subdivide, merge, dissolve, fill, separate, flip/recalculate
  normals, triangulate, smooth, and **soft (proportional) editing** with an adjustable radius.
- **Modifiers:** Subdivision Surface, Mirror, Array, Radial Array, Solidify, Bevel, Smooth,
  Boolean, Twist, Taper, Weld, Triangulate. Reorder, toggle, apply.
- **Materials:** colour, metallic, roughness, clearcoat, glass, opacity, glow, with presets.
- **Lights & cameras:** point, sun, spot and area lights; cameras with "look through".
- **Files:** save/open projects (`.facet`), import STL/OBJ/GLB/glTF/3MF/PLY, export
  STL/OBJ/GLB/3MF/PLY. Drag files onto the window to import.
- **Print check:** watertight test, inside-out faces, floating/below-plate, fits-bed, volume and
  PLA weight, thinnest wall, one-click repair, and a **wall-thickness heat map** (red = too thin to
  print, yellow = borderline, green = fine).
- **Sculpting:** Draw, Inflate, Smooth, Grab, Flatten, Pinch and Crease brushes with radius,
  strength, mirror-X and "Add detail" (subdivide for finer strokes). Each stroke is one undo step.
- **3D text:** any installed font, bold/italic, size, depth, letter spacing; stays editable and
  works with holes and booleans (great for name tags and labels).
- **Animation:** timeline with play/pause, keyframes (K / Alt+K), auto-key, drag keys to retime,
  smooth easing, frame range and FPS. Saved in the project file.
- **Video:** record the animation or a 360° turntable to a WebM video.
- **Snap to surface:** shapes climb onto other shapes while you drag them, and new shapes dropped
  onto a side or slanted face stand on that face.
- **SVG import:** open or drop an `.svg` (logo, outline, icon) and it becomes a 5 mm-thick solid,
  60 mm across. Holes inside letters/shapes are kept.
- **Hollow for printing:** *Object › Hollow for printing* (or the button in Print check) keeps an
  even wall (2 mm by default) and can add a drain hole for resin printers. Saves material.
- **Workplane:** put the grid on any face (even slanted ones) and build from there; dragging and
  snapping follow the workplane's own grid.
- **Section view:** cut models open along X/Y/Z to check walls and insides.
- **My parts:** save any selection (groups, holes, materials and modifiers included) as a reusable
  part with a thumbnail. Export/import the whole library as a `.facetparts` file to back it up or
  share it. Copy/paste works between projects too.

## Roadmap

Next up (roughly in order):

Done so far: sculpting basics, 3D text, animation timeline + video recording, snap-to-surface,
SVG import, hollow for printing, section view, My parts library, copy/paste, movable workplane.

Next up (roughly in order):

1. Animation curves editor, camera animation, rendering image sequences
2. Knife tool and edge slide in Edit mode
3. Image textures on materials
4. WebGPU path-traced final renders

## Decisions I made (and why)

- **Name:** *Facet Studio*, an original name; the UI and icons are its own design.
- **Desktop tech:** Electron + React + TypeScript + three.js. It's the most reliable way to get
  a fast 3D app that runs on a Mac today and can be packaged as a normal `.app`.
- **Units/axes:** millimetres and Z-up, because 3D printing is a main goal.
- **Rendered mode** is high-quality real-time (shadows, reflections, ambient occlusion). I tried a
  GPU path tracer, but the WebGL version no longer works with current three.js; a WebGPU path
  tracer is on the roadmap.
- **The grid never hides your model:** it is drawn underneath everything, and a custom workplane
  is marked on its face with a small fading patch.
- **Hollow** uses an "even thickness" offset (exact on flat faces and box corners). Very thin or
  detailed parts can self-intersect when hollowed; use the Section view to check.
- **Animation** keys whole-object transforms (position, rotation, scale) with smooth ease-in/out.
  Auto-key only records for objects that already have a key, so normal modelling never creates
  keys by surprise. Videos are WebM because the app can record them without extra tools.
- **Shortcuts** mix common conventions: W/E/R for move/rotate/scale (like many 3D tools), Tab for
  edit mode, Shift+E to extrude (plain E is rotate).

## For developers

```bash
npm test            # unit tests (mesh operations, booleans, file formats)
npm run typecheck   # TypeScript
npm run build && npm run e2e   # drives the real app in headless Chromium, saves screenshots
```

Code map: `src/core` (mesh data, operations, modifiers, booleans, document and undo),
`src/viewport` (three.js view, picking, gizmos), `src/ui` (panels and menus), `src/io` (file
formats), `electron` (desktop shell).
