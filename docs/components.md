# Component library

Use the MCP operations directly or pass their names and arguments through `studio_call` in the agent profile. Reuse a known ID without listing the library. Measurements use meters, angles use degrees and durations use seconds. Coordinates are local to the parent.

## Find and place a component

Call `search_components` with `{"query":"hydraulic-cylinder"}` for the latest version, description and parameter defaults. Keyword searches match all words across names, descriptions and families. Listings return up to eight compact entries by default. Pass `next` as the next `offset`, or request `detail:true` and a limit of 1–24.

| Family | Built-in IDs at version 1 |
| --- | --- |
| hardware | bolt, nut, washer, bearing, gear, shaft, spring |
| structure | beam, channel, angle, tube, truss, bracket, stairs |
| vehicle | wheel, tire, axle, tracks, suspension, hydraulic-cylinder, steering-linkage |
| industrial | conveyor, roller, tank, hopper, auger, motor, sprocket |

Read the current revision from `studio_session_status`. For a new scene at revision zero, call `create_component` with the following arguments.

```json
{"id":"hydraulic-cylinder","version":1,"args":{"length":0.8,"stroke":0.5},"expectedRevision":0,"duration":4}
```

The rod, piston and moving eye travel along Y and return. Set `dryRun:true` to check the recipe and see counts without committing. An optional `parentId` attaches the assembly. Successful creation expands an editable snapshot. Later changes to a definition leave existing geometry unchanged.

## Reuse within a procedural assembly

Call `create_procedural_assembly` with a top-level library map. Set built-in dimensions in the import. Different dimensions require separate aliases. Each placement has its own local IDs.

```json
{"expectedRevision":0,"library":{"post":{"id":"shaft","version":1,"args":{"length":1}}},"recipe":{"name":"posts","nodes":[{"id":"column","use":"post","grid":{"count":4,"step":[1,0,0]}}]}}
```

## Keep custom designs reproducible

Send a JSON definition to `register_component`. Definitions use the [procedural node syntax](procedural.md) and finite positive numeric defaults. No scripts or remote downloads are involved.

```json
{"definition":{"id":"drum","version":1,"description":"Drive drum with spindle","defaults":{"diameter":0.3},"dependencies":{"pin":{"id":"shaft","version":1,"args":{"length":0.6}}},"nodes":[{"id":"spindle","use":"pin"},{"id":"body","shape":"cylinder","size":["diameter",0.4,"diameter"]}]}}
```

Use `create_component` with `{"id":"drum","args":{"diameter":0.5},"expectedRevision":0}` or import it like a built-in. Discovery lists the highest registered version. Top-level creation and export default to that version. Registering a definition defaults to version 1. Publish changes under a new positive integer version. An existing ID and version cannot be overwritten. Built-in names are reserved.

Each dependency needs an explicit version already available in this server session. To transfer a design, save the result of `export_component` with `{"id":"drum","version":1}` and any referenced custom definitions. Register dependencies first in the next session. A session holds at most 128 custom versions. A recipe can contain 32 definitions in total, with up to eight levels of nesting. Expansion and ordinary assembly limits still apply.

These are editable visual assemblies. Gears, threads, curved sections, flights and similar details are simplified. Only components with joint keys such as the roller or hydraulic cylinder animate automatically. For precise bores, manufacturing tolerances or watertight solids use the [CAD recipes](cad-recipes.md).

## Benchmark

Run `STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/lib-run benchmarks/library` with a fresh output directory. The excavator imports the roller. The other four cases reuse their Phase 4 workflows. Scripted token counts assume a known ID and exclude discovery, as well as agent reasoning and image processing.
