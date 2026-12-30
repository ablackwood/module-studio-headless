# Modeling with Module Studio Headless

For remote execution after publication, see README's cloud job instructions.
Submit one `request.schema.json` object as the `job` string to `model.yml`.
Use `examples/custom.request.json` for new mechanisms and `examples/lift.request.json` for a solver-linked lift. Retrieve only the specific
successful run's artifact, check `validation.json` and keep rig pairs together.
The cloud runner does not accept arbitrary CLI steps or filesystem paths.

Use the local `module-studio` MCP server or `node .\bin\studio.mjs` from this
checkout. No web server, editor session, or GPU is needed. Install with
`npm ci` if dependencies are missing. Use a separate output directory per
task; do not overwrite the original project or another agent's artifacts.

## Modeling loop

1. Check `studio_session_status` and `scene_summary`. Start a separate process
   for a new project if the current session has unsaved work. To edit a saved
   model use `open_project_file`, then save under a new name.
2. Discover operation parameters with `list_commands`, e.g.
   `{"scope":"mesh","operation":"addPreset","includeSchemas":true}`.
   CLI users can run `tools` and `schema TOOL` and submit `list_commands` as
   a job step. Never assume an object ID or reuse one from a different run.
3. Use meters for dimensions, radians for joint limits, degrees for CAD
   revolves, and seconds for keyframes. Use mesh presets for lightweight
   assets and `apply_brep_feature` for precise solids. A revolved profile
   uses `[radius,z]` pairs and omits the repeated closing point.
4. Supply the latest `expectedRevision` to edits. On conflict re-read the
   scene and reconcile before continuing. Use `run_script` only for operations
   marked `batchable`. Its `{"$result":0}` refers to a prior operation in
   that script. CLI job `{"$from":"0.result.objectId"}` references a prior
   **tool response** instead. Neither reference is a permanent object ID.
5. Inspect `render_preview` with `view:"sheet"` before delivery. Check
   symmetry, clearances, missing components, holes and silhouette from
   multiple views. Measure critical dimensions with `measure_body`; do not
   infer physical size from independently fitted views. For moving assemblies
   use the mechanism preview and envelope tools as well.
6. Check `validate_scene` and resolve relevant issues. Persist changes with
   `save_project_file`; session data is not a disk backup. Pass the module or
   assembly ID, not a leaf mesh ID, to `export_glb_file`. Use `runtimeRig:true`
   when a mechanism sidecar is needed. Check `validate_glb_file` and report
   warnings, actual output paths, and any limitations.

## CLI starting points

Adapt `examples\box.json` or `examples\bushing.json` for native geometry.
For an animated mesh, start with `examples\hinged-case.json` or
`examples\linear-slide.json`. Inspect both rest and full travel using
`render_preview` with `jointAnimation` at half the requested cycle duration.
These use ordinary joints, not the linked mechanism solver. Run a job
with `node .\bin\studio.mjs run JOB.json`. A job is one session; include
`save_project_file` and a PNG `outputPath` before it ends. MCP requires
absolute paths; CLI paths resolve against the caller's working directory.
If a step fails, earlier files may still exist. Do not treat them as evidence
that the whole job completed.

For a linked arm and cylinder, adapt `examples\hydraulic-lift.json`. Drive
`lift` from 0 to 1 with the returned `mechanismId`, not individual joints.
Compare solved poses and baked playback, validate the envelope and keep
the runtime sidecar paired with the exact exported GLB.

Use `examples\quality.json` for an automated GLB quality gate. Set targets
from the task, check `assess_model_quality` failures, then use
`refine_model_quality` for a separate passing export. Never relax a failed
target silently. Check the final attempt's warnings and inspect the model.

For engine changes, run `npm run build` and `npm test`. Keep stdout reserved
for JSON-RPC or CLI JSON. Send diagnostics to stderr.

## Editable plates in local CLI and MCP

From the repository root, use a fresh working directory for generated files
or change the example output paths consistently. The second and third jobs
each reopen the original project in a new process.

```sh
node bin/studio.mjs run examples/plate-create.json
node bin/studio.mjs run examples/plate-edit.json
node bin/studio.mjs run examples/plate-reject.json
```

The last job intentionally exits with code 1 and `HOLE_OUTSIDE_PLATE`.
Use `create_parametric_part` with a version 1 spec, literal inputs with units,
optional derived expressions and one plate followed by at most 32 through-holes.
Use `inspect_part_parameters` on the body to get its local names and revision.
Send only changed inputs to `update_part_parameters`, for example
`"set": {"pitch":"72 mm","thickness":"0.25 in"}`. Both writes require
`expectedRevision`. Use `dryRun: true` to preview the native rebuild.
Recheck the revision before committing. Preview IDs are temporary.
Derived and shared values are read-only. Never retry stale writes blindly.

Lengths resolve to meters, angles to radians and STL coordinates to millimeters.
Use absolute paths over MCP. Export the assembly root and save to a new
`.moduleproj` to retain editability. These operations are local only.
