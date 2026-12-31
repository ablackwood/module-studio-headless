# Visual inspection

Call render_inspection through studio_call or the full MCP catalog. Supply an absolute texture-free rigid GLB or binary STL input and an unused absolute PNG or HTML output in an existing directory. The active project is untouched. STL coordinates are read as mm. Inspection coordinates are metres.

```json
{
 "filePath":"/tmp/loader.glb",
 "outputPath":"/tmp/bucket.html",
 "parts":["wrist","back","floor","side0","side1","edge"],
 "views":["iso","front","right","top"],
 "size":384,
 "checks":{"collision":{"pairs":[["side0","side1"]]}}
}
```

- Omit views for iso and three orthographic views ordered by projected bounding-box area. Also available are back, left, bottom and reverse. Sheets run left to right in two columns. Specify size per tile (96–768) and fill (0.25–0.98). Up to eight views.
- Use inspect_model_file with checks.listParts to discover mesh IDs. Only selected parts are rasterized. Optional QA runs on the complete original file. Red marks errors and amber marks review candidates among returned findings. Check omitted for truncation. Global findings mark the whole selection. Clip-level findings may have no matching part.
- explode (0–5) applies radial displacement to a display copy. Use section with axis x, y or z, at in metres, and side negative, positive or outline. The section follows explosion. Orange contours trace crossing triangles. The cut is open and intended for inspection. Avoid planes coincident with faces.
- Supply before as a second input path and one view to compare both selections with shared framing. The three images show the earlier model, current model and red changed pixels. A channel difference over three levels counts as changed. Occluded geometry may require another view.
- HTML embeds the selected rest-pose geometry and contact sheet. Drag to orbit, pinch to zoom, isolate by name or adjust separation. Reset returns to the initial display. Requires WebGL2 for live controls. Materials use flat base colors. The read-only images and comparisons do not establish dimensional or manufacturing accuracy.
