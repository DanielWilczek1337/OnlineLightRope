# Light Rope Frame Generator

Turn a black-on-white line drawing into a 3D-printable frame that holds an LED rope light.
Everything runs in the browser (static site, no server, your images never leave your machine).

## Stages

1. **Single rope route** *(done)*: find one continuous path that covers every line of the drawing,
   starting at the bottom (power inlet), retracing as little as possible.
2. **Bend radius** *(next)*: smooth the route so no curve is tighter than the rope's minimum bend radius.
3. **STL export**: a freestanding frame with a thin backbone and snap clips along the route,
   sized for the rope diameter, nozzle/wall settings and split to fit the print bed.
   Link sections (where the rope crosses between separate parts of the drawing) get an
   opaque sleeve so they stay dark. Retraced sections get a deeper channel for two stacked strands.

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
