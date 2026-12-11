# Light Rope Frame Generator

Turn a black-on-white line drawing into a 3D-printable frame that holds an LED rope light.
Everything runs in the browser (static site, no server, your images never leave your machine).

## Stages

1. **Single rope route** *(done)*: find one continuous path that covers every line of the drawing,
   starting at the bottom (power inlet), retracing as little as possible.
2. **Bend radius** *(done)*: turn the route into a 3D rope path in mm that never bends tighter than
   the rope's minimum bend radius (see below).
3. **STL export** *(done)*: a freestanding frame with a thin rib and snap clips along the rope,
   split to fit the print bed, with a 3D preview and a ZIP of STL files (see below).

## How stage 3 works

Choose the **Frame (3D)** view. The frame is built from the stage-2 rope path:

| Part | What it is |
|---|---|
| Frame pieces | A rib running *beside* the rope in the picture plane (so the light is visible from front and back), with C-shaped snap clips every *clip spacing*. The clips open sideways, have a 45° lead-in and a pointed roof, so they print without supports, lying flat. Where the rope runs twice, the clips are taller and hold both strands one behind the other. Links between separate parts get a closed channel so they stay dark. |
| Joint sleeves | The frame is cut into pieces that fit the bed, only at spots with room around them. A sleeve is pushed sideways over each joint (from the rope side) and glued. |
| Ears | One flat part per line end. It holds the turn-around loop standing in depth and joins the frame with a sleeve. |
| Stand | Base plate with a cradle under the lowest point (the power inlet). |

Inputs: wall = nozzle × wall lines; snap opening as % of the rope Ø; clip spacing; bed X/Y/Z.
Every STL is already oriented for printing and may contain several overlapping bodies (slicers
merge them). Parts that still don't fit the bed are shown in red. Click a part in the list to
zoom to it in 3D. The ZIP includes an `ASSEMBLY.txt`.

The 3D preview loads three.js from a CDN. STL export works without it.

## How stage 2 works

- Lines the rope runs twice get two strands **one behind the other** (front / back), so from
  each side they look like a single line.
- At a line end the rope turns around in a **loop standing in depth** (keyhole of three arcs of
  the bend radius), lying along the line. From the front the line just ends; the frame gets
  about 2 × radius + rope Ø of depth there. Line ends that are too short for this are reported.
- Small isolated rings (e.g. an eye) are enlarged to the bend radius.
- Every point whose bend is tighter than the radius is moved exactly as much as needed;
  nothing moves more than 1.5 × radius. Spots that still can't make it (cusps, very narrow
  details) are highlighted, together with where the rope left the drawing or touches itself.

## How stage 1 works

| Step | What happens |
|---|---|
| Threshold | Grey borders/shadows are dropped; dark strokes stay. |
| Filled shapes | Solid blobs (e.g. an eye dot) are replaced by a ring around their outline (or ignored). |
| Thinning | Strokes are reduced to 1-px centre lines (Zhang–Suen + cleanup). |
| Graph | Line ends and junctions become nodes, the lines between them edges. Short stubs from thinning are pruned. |
| Links | Separate parts (e.g. the eye) are joined by the shortest straight link. |
| Route | Open "Chinese postman": the cheapest set of lines to run twice so one rope covers everything, starting at the chosen start and ending wherever is cheapest. An Euler walk then orders the route, preferring to go straight at junctions. |

Click a line on the canvas to exclude it (click again to bring it back), or switch the click mode to pick the start manually.

## Run locally

ES modules need an HTTP server (opening `index.html` as a file does not work):

```powershell
powershell -ExecutionPolicy Bypass -File dev/serve.ps1 -Port 8765
```

Then open <http://localhost:8765/>. Add `?img=path/to/image.png` to load a test image automatically
(`samples/` is git-ignored for local test images).

## Publish

GitHub repo → Settings → Pages → Source: *Deploy from a branch*, branch `main`, folder `/ (root)`.
