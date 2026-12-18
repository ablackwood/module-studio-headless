---
name: module-studio
description: Create, edit, measure, preview and export 3D models with Module Studio Headless. Use for native B-rep CAD, lightweight mesh assemblies, animated mechanical joints, editable .moduleproj files, GLB, STL and PNG previews.
---

# Module Studio modeling

Use the connected Module Studio MCP tools. Without MCP, use the installed
`studio` executable or `node` with the absolute path to `bin/studio.mjs`
in the engine package. For approved remote jobs without either interface,
dispatch `model.yml` in the authorized private repository with `job` set to
one stringified `request.schema.json` object (see `examples/lift.request.json`).
For new designs use `examples/custom.request.json` with kind custom, parent-first
joints, normalized key times and local part transforms. Read README for limits.
Wait for that run to succeed, then download its artifact and check
`validation.json`. Do not send CLI steps or paths to the workflow.
If no interface is available, report the limitation instead of inventing outputs.

## Choose the representation

- For measured solids, use `apply_brep_feature` or `create_cad_bracket`.
  Use exact arcs in sketches. The CAD result returns `objectId` for measurement
  and `exportRootId` for file export. Do not use triangle numbers as face IDs.
- For an animated mesh, use `create_mechanical_assembly` with `hinged-case`,
  `linear-slide`, `hydraulic-cylinder` or `wheel`. It returns `rootId` and
  `jointId`. These are visual assemblies, not physical simulations.
- For a linked lift, use `{"kind":"hydraulic-lift","armLength":1,"liftDegrees":60}`.
  Preview with `mechanismPose: {"id":"<mechanismId>","controls":{"lift":0.5}}`
  and validate the `lift` envelope from 0 to 1. Drive the control, not the
  followers. Export with `runtimeRig:true` for interactive playback.
- For custom geometry, discover `list_commands` with `includeSchemas:true`.
  Only batch `batchable` operations in `run_script`. Inside a script use
  `{"$result":0}` to refer to the first operation's return value.

## Author and inspect

1. Inspect `studio_session_status` and `scene_summary`. Use a separate session
   per job. Never reset unsaved work. Open existing files with `open_project_file`.
2. Convert dimensions to meters. Joint rotations use radians, recipe angles and
   CAD revolves use degrees, and clip times use seconds. State any assumptions.
3. Read the current revision before edits. On a stale revision, inspect and
   reconcile rather than replaying the edit. Preserve existing IDs and rigs.
4. Use `render_preview` with `view:"sheet"` to inspect iso/front/right/top.
   Smooth lighting and soft shadows are on by default. Use `shadows:false`
   to inspect recessed details or `shading:"flat"` to examine facets.
   Use `transparent:true` for isolated product images. Views auto-fit; use
   `measure_body` rather than pixels for physical dimensions.
5. For a linked lift, use the returned `actionName` instead of `Articulation`.
   For ordinary assemblies, compare rest with `jointAnimation` set to
   `{"name":"Articulation","time":2}` for a four-second cycle. Use half the
   actual duration for other cycles. Check pivot location and travel direction.
6. Check `assess_model_quality` with `rootId` and task-specific `targets`
   (e.g. `{"maxTriangles":2000,"maxBytes":150000}`). Inspect `result.passed`.
   Use `refine_model_quality` with those targets and a new GLB `outputPath`.
   It changes only export settings, not the project. Do not relax limits
   without approval. Report any loss of individual part picking from batching.
7. Review `validate_scene`, save a new `.moduleproj`, export the requested
   files, and inspect `validate_glb_file` for errors, warnings and expected
   clips. Report real file paths and unresolved issues. Do not claim a visual
   review if you cannot inspect the images.

## CLI fallback

Use `studio tools` and `studio schema TOOL`. Send one JSON array to
`studio run -` via stdin or use `studio run JOB.json`. Each run starts at
revision 0. CLI paths are relative to the caller; MCP paths must be absolute.
Use a fresh directory per job. The following CLI job demonstrates response
references, which are different from references inside `run_script`:

```json
[
  {"tool":"create_mechanical_assembly","args":{"expectedRevision":0,"recipe":{"kind":"wheel","diameter":0.72,"width":0.21,"rimDiameter":0.46,"rotationDegrees":180}}},
  {"tool":"validate_scene"},
  {"tool":"render_preview","args":{"view":"sheet","outputPath":"rest.png"}},
  {"tool":"render_preview","args":{"view":"sheet","jointAnimation":{"name":"Articulation","time":2},"outputPath":"turned.png"}},
  {"tool":"save_project_file","args":{"filePath":"wheel.moduleproj"}},
  {"tool":"export_glb_file","args":{"rootId":{"$from":"0.result.rootId"},"outputPath":"wheel.glb"}},
  {"tool":"validate_glb_file","args":{"filePath":"wheel.glb"}}
]
```

Check the exit status and JSON `ok` before reporting success. A failed step
stops the job but does not remove earlier files.
