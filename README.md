# Module Studio Headless

Standalone Node.js modeling engine extracted from the local Module Studio B-rep editor.
No editor checkout, web server, browser, or AI provider is required. The CLI starts
the same stdio MCP server that agents use.

See [AGENTS.md](AGENTS.md) for the modeling workflow, revision rules, and
how to pass object IDs between operations.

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

See [verification and limits](docs/parametric.md).

## Generate procedural trees

Use Node 24 with dependencies installed. Both examples need a fresh destination for each run.

```powershell
node bin/studio.mjs schema generate_vegetation
node bin/studio.mjs run examples/vegetation.json
node --import tsx scripts/model-job.ts examples/vegetation.request.json model-output/spruce-stand
```

The CLI example creates 12 oaks in `model-output/oak-grove`. The second command that generates trees
uses the cloud request format. It creates three spruces. A tree request accepts a name, recipe and
`["glb"]` or `["glb","png"]`. It operates independently of the current editable Studio scene.

| Recipe field | Values |
| --- | --- |
| generator, style | Required `tree`, default style `foundry-vale` |
| species | oak, maple, beech, birch, pine, spruce, fir |
| age, height | sapling, young, mature (default), old. Optional 1-45 m override. Age still affects proportions. |
| seed, variants | Unsigned 32-bit seed, 1-16 variants. Defaults are 1 and 1. |
| branchDepth, lodLevels | Integers 1-4, default 3 and 4 respectively |
| canopyDensity, asymmetry, rootFlare | 0-1, default 0.78, 0.35, 0.8. Zero density gives bare wood. |
| wind | Defaults to true. Includes a vertex attribute for use in a runtime shader. |

The generator grows a tapered skeleton once per seed. It sweeps bark rings and roots, then
builds faceted foliage around forks or needle fans along boughs. Levels reuse branch anchors,
reduce ring and limb counts, and group the canopy into larger volumes. LOD0 has the most detail.
The ground pivot is at the origin with +Y up. Visible crown width, depth and total height are
matched across levels. These are visual meshes with intersecting branch junctions.

Each GLB has one primitive and one material with linear vertex colors. `_WIND` is a float VEC3
with squared normalized height, seed phase in [0,1) and foliage mask. Three.js GLTFLoader exposes
it as `_wind`. Multiply sway by the first component to pin the roots. Supply per-instance phase
variation when repeating a tree. The host controls instancing, animation and LOD selection.

`manifest.json` records the resolved recipe, per-model seed, bounds, horizontal radius,
triangles, bytes and warnings. Reproduce a variant by setting its seed and `variants: 1`.
Check `validation.json` for a successful complete batch. Every GLB goes through Khronos
validation. Failed or interrupted runs may leave partial output. Use a new directory to retry.
`views.png` shows four views of the first near tree. In `levels.png` rows follow seed order and
columns progress from near to far. Each tile is individually framed.

### Foundry Vale forest catalog

Run `node --import tsx scripts/tree02.ts model-output/tree02` with a new destination to bake
all seven species at four ages and four detail levels. The catalog contains 112 GLBs.
The near mesh uses small clusters around fork tips and overlapping sprays on individual
boughs. Review the spaces between branches at a common physical scale as well as the
individually framed previews. Mature oak uses 13,266 triangles and mature spruce uses 12,042.

## Run a cloud job without installing the engine

After private publication, enable Actions and put `.github/workflows/model.yml`
on the default branch. Allow GitHub-hosted Ubuntu runners, the referenced
official actions and npm dependency downloads. The caller needs repository
access and workflow dispatch rights (Actions write for a repository-scoped
GitHub App, plus Actions read for results). Repository read alone cannot
dispatch. No agent credentials belong in the request. Runs and artifacts
are visible to repository readers, not private to the submitting agent.

Use **Actions > Generate model > Run workflow** and paste
`examples/lift.request.json` into `job`, or use an authenticated CLI with
only the request file, not a checkout:

```powershell
$repo = 'OWNER/module-studio-headless'
gh workflow run model.yml -R $repo --ref main -F 'job=@request.json'
```

Use the run ID from the dispatch result or the specific run's Actions URL.
Do not assume the newest job belongs to you. Substitute that ID below:

```powershell
gh run watch RUN_ID -R $repo --exit-status
if ($LASTEXITCODE -eq 0) { gh run download RUN_ID -R $repo -D .\delivery-RUN_ID }
```

For API clients, POST to `repos/{owner}/{repo}/actions/workflows/model.yml/dispatches`
with `ref: "main"` and `inputs.job` set to the **stringified** JSON request.
Wait for success before fetching that run's artifact. Each successful run
uploads one `model-RUN_ID-ATTEMPT` artifact for seven days. Download it
before expiry. No permanent server or agent-side Node installation is needed.

The cloud interface accepts a single request up to 16 KiB, not a CLI step
array. For trees see **Generate procedural trees** above. For mechanical jobs see `request.schema.json` for `hydraulic-lift`, `hydraulic-cylinder`,
`hinged-case`, `linear-slide` and `wheel`, or define a new `custom` assembly below. Use meters, degrees and seconds.
`png` produces rest and full-travel sheets. `mechanism` requires a lift and
`glb`. `moduleproj`, `stl` and previews use the authored model. Quality gates
measure the GLB; without `glb` they check a native in-memory export only.
`validation.json` lists the files, attempts and lift envelope when applicable.
Failed jobs do not upload artifacts. Use local CLI/MCP for custom operations.

To rehearse locally after `npm ci`, choose a **new** output directory:

```powershell
node --import tsx .\scripts\model-job.ts .\examples\lift.request.json .\delivery
```

Regenerate the checked-in schema after request changes with
`node --import tsx .\scripts\model-job.ts --schema`.

## Author a new mechanical recipe

Copy `examples/custom.request.json` and change its parts and joints. Submit the
same JSON to Generate model, or pass just its recipe and duration to
`create_mechanical_assembly`. No engine registration or executable code is needed.
Save the JSON as a template to reuse or vary the design.

- Give the assembly a name. IDs start with a letter and use letters, digits,
  underscores or hyphens. Use unique IDs across joints and parts.
- List up to 24 joints in parent-first order. A missing parent means the root.
  A parent must be a joint. Pivots and part centers are local to the parent.
  Every joint must ultimately move a part. Use an empty joints array for static models.
- Set a unit axis and choose `rotate` (degrees) or `translate` (meters).
  Supply 2–32 keys. Start at time fraction 0 with value 0 and end at fraction 1.
  Times increase with at least 1 ms between keys after scaling by duration.
  Repeat a value to hold position. Set `ease: true` on a segment's starting key
  for eased motion. Return to zero for a seamless reciprocating cycle.
- Add 1–96 parts using box, roundedBox, sphere, cylinder, cone, torus or wedge. A cone's
  dimensions are [bottom diameter, height, top diameter] along +Y (24 sides); equal
  diameters give a smoother cylinder than `cylinder` (12 sides). A wedge is a
  right-triangular prism [width, height, depth], centred, upright side at -X and
  sloping down toward +X (rotate it for other ways round).
- Optional `groups` (up to 64): static named nodes `{ id, parent?, position }` that
  joints and parts may name as `parent`, for files that carry several separate pieces
  (a building kit's parts, each under its own `part_<id>` node). A group must hold something. Specify XYZ
  dimensions and position in meters. Optional XYZ Euler rotation uses degrees.
  Optional color is #RRGGBB and metalness ranges from 0 to 1.
- The 16 KiB request limit still applies. Use compact JSON for larger assemblies.
  Custom GLBs contain keyframed motion. PNGs show rest and half duration, so
  choose a distinctive midpoint. Static models have identical previews.
  Custom jobs do not solve constraints, check collisions or produce rig sidecars.
  Runtime callers receive a jointIds map keyed by the recipe's joint IDs.

## Start locally

Use Node.js 22.12+ (developed on Node 24). From this directory:

```powershell
npm ci
node .\bin\studio.mjs tools
node .\bin\studio.mjs schema apply_brep_feature
node .\bin\studio.mjs run .\examples\box.json
node .\bin\studio.mjs inspect .\output\box.moduleproj
node .\bin\studio.mjs render .\output\box.moduleproj .\output\box.png iso
node .\bin\studio.mjs validate .\output\box.glb
node .\bin\studio.mjs run .\examples\bushing.json
```

The example builds and measures a 40 x 30 x 20 mm native CAD box, saves and
reopens the editable project, exports GLB and STL, and validates the GLB.
It replaces files named `box` in the working directory's `output` folder.
Model distances are meters; STL export uses millimeters.

`run` takes a nonempty JSON array of `{ "tool": "...", "args": {...} }` steps
from a file or `-` (stdin). Paths resolve from the caller's working directory.
`{ "$from": "0.result.exportRootId" }` reads a previous response by zero-based
step and field path. Use the latest `revision` for edits, starting at 0.
CLI stdout is one JSON object. A failed step stops execution with a nonzero
exit code; files written by earlier steps remain. Each run starts fresh.

## Install without a source checkout

Run `npm pack` in the source checkout to create a versioned `.tgz`, or use
the package artifact from a successful GitHub Actions run after extracting
its ZIP. From a separate agent workspace with the tarball:

```powershell
npm install --omit=dev --no-save .\module-studio-headless-0.6.0.tgz
.\node_modules\.bin\studio.cmd tools
.\node_modules\.bin\studio.cmd run .\node_modules\module-studio-headless\examples\hinged-case.json
```

The package includes the engine, examples, and agent guide. It still needs
Node and npm access to its dependencies during installation. For MCP use
`node` with the absolute path to `node_modules\module-studio-headless\bin\mcp.mjs`
in the client configuration below. No global installation is required.

## Portable agent skill

For a client that supports Agent Skills, copy the `skills\module-studio`
folder into its skills directory. The folder contains a self-contained
`SKILL.md` with an executable CLI example. The skill does not install the
engine: connect MCP or make the installed `studio` command available to the
agent. Other clients can read `AGENTS.md` directly.

## Native bracket

`create_cad_bracket` extrudes a flat L-shaped XY profile with two circular
through-holes along Z. Pass `expectedRevision` and a `dimensions` object
containing `width`, `height`, `armWidth`, `thickness`, and `holeDiameter`
in meters. Both outside dimensions must be at least twice the arm width;
the bore diameter must be smaller than the arm width. The bores are centered
half an arm width from each free end. See `examples\bracket.json`.

## Animated mechanical assemblies

`create_mechanical_assembly` adds an editable mesh module in one revision.
Supply `expectedRevision`, optional `parentId`, optional cycle `duration`
in seconds (default 4), and one of these `recipe` objects:

```json
{ "kind": "hinged-case", "width": 0.32, "depth": 0.2, "height": 0.1, "openDegrees": 105 }
```

```json
{ "kind": "linear-slide", "length": 0.5, "width": 0.12, "travel": 0.28 }
```

```json
{ "kind": "hydraulic-cylinder", "barrelLength": 0.6, "barrelDiameter": 0.12, "rodDiameter": 0.055, "stroke": 0.42 }
```

```json
{ "kind": "wheel", "diameter": 0.72, "width": 0.21, "rimDiameter": 0.46, "rotationDegrees": 180 }
```

The cylinder extends along +Y; stroke is limited to 85% of barrel length.
The wheel rotates around +Z. Its width is the tire width, excluding the hub.
Rod and rim diameters must be smaller than their respective outer diameters.

Dimensions are meters. The case height excludes its lid and grip. Slide travel
is limited to 60% of bed length. These are visual models, not manufacturing
drawings or collision simulations. The returned `rootId` selects the module;
`jointId` identifies the editable joint. In a fresh project the
exported `Articulation` clip reaches full travel halfway through and returns
to rest. Use `render_preview` with `"jointAnimation":{"name":"Articulation","time":2}`
to inspect the midpoint of a four-second cycle without editing the project.

Run `examples\hinged-case.json`, `examples\linear-slide.json`,
`examples\hydraulic-cylinder.json` or `examples\wheel.json` with `studio run`
for two previews, an editable project and an animated GLB per model.

## Linked hydraulic lift

Run `node .\bin\studio.mjs run .\examples\hydraulic-lift.json` to create,
reopen and export a lift. The `create_mechanical_assembly` recipe is
`{"kind":"hydraulic-lift","armLength":1,"liftDegrees":60}` (meters, 1-65 degrees).
The `lift` control drives the arm; the solver swivels the barrel and extends
the rod to keep the pin centers aligned. Do not edit those joints separately.

For `render_preview`, choose one input without editing the saved pose:

- `mechanismPose: {"id":"<mechanismId>","controls":{"lift":0.5}}` solves
  half travel. Lowered and Raised correspond to 0 and 1.
- `jointAnimation: {"name":"Lift cycle","time":2}` samples the baked
  action at full lift in a four-second cycle. Use the returned `actionName`
  and half the duration for other cycles.

The GLB plays in standard viewers. For interactive control, export with
`runtimeRig:true` and keep the matching `.mechanism.json` alongside the GLB.
Decode with `decodeMechanismSidecar`, verify the original GLB bytes with
`verifyMechanismAsset`, then use `compileMechanism(definition, sidecar.rig)`
and `solveMechanism` with `{lift: value}` instead of playing the clip.
The example samples 101 poses for pin closure, stroke and overlap. This is
a kinematic check, not collision detection or a load rating.

## Automated model quality

Run `node .\bin\studio.mjs run .\examples\quality.json` to check a 48 mm
spacer and refine its GLB until the exported bounds are within 0.015 mm.

`assess_model_quality` takes a `rootId` and `targets`. It exports in memory,
reloads the GLB and runs Khronos validation. Read `result.passed` even when
the call succeeds. Each attempt lists metrics, failed limits, suggestions,
diagnostics and the export options used. Use `{}` for a baseline or set:

```json
{
  "dimensions": { "meters": [0.048, 0.048, 0.034], "tolerance": 0.000015 },
  "maxCadDetail": { "tolerance": 0.00001, "angularTolerance": 0.08 },
  "maxTriangles": 4000, "maxBytes": 400000, "maxDrawCalls": 2, "maxWarnings": 0
}
```

`refine_model_quality` also takes `outputPath`. It tries native export first,
then relevant rigid batching and CAD resampling options. Only the first
passing GLB is written. An unmet gate stops the job without replacing an
existing file. Neither tool changes the project. GLB errors always fail;
warnings count both exporter and Khronos warnings. Batching can prevent
individual mesh picking. Set `maxCadDetail` to limit CAD coarsening under
budget pressure (meters and radians); these are mesher settings, not a
surface accuracy guarantee. Dimensions are rest-pose bounding extents,
not bore measurements, collision checks or an aesthetic score.

For an interactive rig, use the passing attempt's `options` with
`export_glb_file` and `runtimeRig:true` to produce a fresh matched pair.

## Visual inspection

`render PROJECT.moduleproj OUTPUT.png [VIEW] [ROOT_ID] [--transparent] [--flat] [--no-shadows]` uses CPU rasterization,
not WebGL. Choose `iso` (default), `front` (+Z), `right` (+X), `top` (+Y),
or `sheet` (iso/front above right/top). Each view fits independently.
Specify a module or assembly ID when multiple roots are exportable. Set
`transparent:true` in `render_preview` or append `--transparent` to the CLI
command to remove the background while preserving antialiased edges.

The default `shading:"smooth"` interpolates vertex normals, preserves hard edges
and uses material roughness and metalness for highlights. Flat materials,
skinned or actively morphed meshes and geometry without normals use face
normals. Soft shadows fall on other surfaces; opaque isometric views also
show a soft floor shadow. Transparent images never include the floor.
Set `shadows:false` (`--no-shadows`) to inspect surfaces without shadowing.
Choose `shading:"flat"` (`--flat`) for the original faceted, shadow-free
lighting. MCP can override either shading mode with `shadows:true` or `false`.
These settings affect PNGs only, not project geometry or exported materials.

The `render_preview` MCP tool returns JSON metadata followed by an inline PNG.
An optional `outputPath` saves it to disk (required for CLI jobs). `size` is
the even image width and height in pixels, 128-1024, default 768. The preview
uses the exportable rest pose unless a clip or mechanism pose is requested, current
tessellation, and opaque base colors. It does not simulate
textures, translucent materials or character clips.
Use `measure_body` for dimensions. `examples/bushing.json` demonstrates a
revolved profile with a 16 mm through-hole and a four-view inspection sheet.

## Phase 1 agent profile

Run `node bin/mcp.mjs --agent` over stdio. With no flags the original named tools and full results remain available. `--compact` keeps those named tools with smaller replies. Configure the flag on the MCP server, not on the batch CLI. The original CLI and cloud job interfaces are unchanged.

Agent mode provides seven entry points.

| Tool | Usage |
| --- | --- |
| studio_discover | Search names and descriptions with `{"query":"plate"}` or get one input schema with `{"tool":"create_parametric_part"}`. |
| studio_call | Call an operation using `{"tool":"studio_session_status","args":{}}`. Compact results summarize selected high-volume operations. Set `full:true` on the original call when you need every field. |
| studio_alias | Set a map of object aliases at the current revision. Pass an empty object to list them. Use null to remove a binding. |
| studio_session | Use `{"action":"save","expectedRevision":1,"filePath":"/tmp/example.studio-session"}` for a new checkpoint. Resume with `action:"resume"` and the receiving process's current revision. |
| studio_batch | Run up to 64 synchronous batchable operations atomically, or sequence up to 64 named tool calls. |
| studio_compile | [Build and export a design intent](docs/intent.md) in a single agent call. |
| studio_changes | Request net changes with `{"sinceRevision":1}`. For additional pages pass nextOffset as offset and pin atRevision to the first response revision. |

Use absolute local paths. Check session status and save existing work before replacing a project. Checkpoints preserve the native project and up to 256 object aliases. They exclude undo history, temporary CAD analysis handles, in-flight jobs and prior save paths. Resume replaces the project, advances the receiving revision and invalidates prior change history. Only the eight latest observed revisions of this project are retained for deltas. A changed source or engineering table may affect a mesh without changing its object record. Reinspect dependencies when needed.

Example atomic `studio_batch` for a fresh project:

```json
{"mode":"atomic","expectedRevision":0,"steps":[
  {"operation":"addContainer","args":{"kind":"module"}},
  {"operation":"addPreset","args":{"preset":"box","parentId":{"$result":0}}}
]}
```

Then call `studio_batch` in sequence mode:

```json
{"mode":"sequence","steps":[
  {"tool":"list_objects","args":{"kind":"mesh"}},
  {"tool":"get_object","args":{"id":{"$from":"0.result.0.id"}}}
]}
```

Use the returned ID with `studio_alias` as `{"set":{"part":"<id>"},"expectedRevision":1}`. Then `studio_call` accepts `{"tool":"get_object","args":{"id":{"$alias":"part"}}}`. Aliases are scoped to a live project. A regular project open resets aliases. A session resume restores saved aliases.

Sequence references use earlier returned fields, including the result wrapper. Specify full on a step if a later reference needs omitted fields. Each write still uses its own revision guard. A sequence stops on failure and reports the zero-based failedStep, prior results and failure. Earlier edits and file writes remain. Atomic mode uses the existing run_script transaction with one undo and excludes native workers and files. Inspect the revision and existing outputs before retrying a failed or cancelled workflow.

## Connect an MCP client

Replace the example path with your absolute checkout path. Start Node directly;
package-manager banners would interfere with JSON-RPC on stdout.

```json
{
  "mcpServers": {
    "module-studio": {
      "command": "node",
      "args": ["C:\\path\\to\\module-studio-headless\\bin\\mcp.mjs"]
    }
  }
}
```

Use `studio_session_status`, `scene_summary`, and `list_commands` for discovery.
Each server process owns one in-memory session. Save explicitly with
`save_project_file` before disconnecting. MCP file tools require absolute
paths. Use `export_glb_file` with `runtimeRig: true` for a mechanism sidecar.

**Local trusted use only.** Tools have the filesystem permissions of the Node
process and can overwrite output files. Use an isolated working environment
for untrusted jobs. This is not a hosted multi-user service.
External CAD reference analysis optionally requires Python with
`scripts\cad\requirements.txt`; native modeling uses bundled WASM dependencies.
Browser downloads and interactive image editing are not exposed as MCP tools.

Run `npm run build` for type checking and `npm test` for kernel and CLI tests.

See [Procedural assemblies](docs/procedural.md) for repeated geometry, reusable rigs, seeded variations and replay benchmarks.

### GLB export size and quality

The exporter shares identical binary data, accessors and mesh definitions automatically. Exact vertex indexing includes normals, UVs, skin weights and morph data. Shared meshes keep their own selectable nodes, transforms, metadata and rig bindings. This saves storage without batching draw calls. The existing `optimizeMeshes` option still controls batching.

For `export_glb_file` pass e.g. `"options":{"profile":"game","compression":"meshopt"}`. Both settings are optional. Omit profile to preserve authored detail. The profiles preview, mobile, game, high and manufacturing use 8, 12, 24, 48 and 64 sides for directly exported round primitives, respectively. CAD uses ultraLow, low, medium, high and veryHigh sampling without automatic feature suppression. Explicit CAD overrides take precedence. Editable meshes, boolean operands and vertex-bound skins retain their authored resolution. Manufacturing is a fine visual tessellation preset, not a certified fabrication tolerance.

Meshopt requires an EXT_meshopt_compression decoder in the consuming app. Compression is lossless and skipped when the file would grow. Default exports need no additional decoder. Always use the sidecar produced with the final GLB.

Read `report.efficiency` in a full reply (`full:true` on studio_call) for unique resource sizes in bytes. Original size is measured after vertex indexing and before buffer sharing. Geometry includes inverse bind matrices, animation includes timeline and key data. Each category counts shared views once. GPU geometry is an estimate based on decoded attribute and index buffers, excluding textures, driver overhead and copies. Triangles, draw calls and total file size are in the parent report.

See [Editable CAD recipes](docs/cad-recipes.md) for compact plates, named dimensions and native solid feature history.

## Component library

[Search, create and version reusable assemblies](docs/components.md) through the MCP tools.

## Assembly positioning

[Attach components, distribute rows, check motion clearance and revise an assembly](docs/assembly.md).

[Phase 7 rigging guide](docs/rigging.md) covers driven joints, hydraulic and vehicle motion, sampled collision checks and runtime controls.

[Automated quality checks](docs/quality.md) inspect rigid GLB files and binary STL exports and can repair redundant STL facets on a new copy.

[Visual inspection](docs/visual.md) generates contact sheets, differences, sections and offline mobile 3D pages from rigid exports.
