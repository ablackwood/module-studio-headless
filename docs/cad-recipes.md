# Editable CAD recipes

Use these tool arguments with MCP or the Studio CLI. In the compact agent profile, supply the tool name and args to `studio_call`. Use `studio_discover` for the current schema. Every write requires the current expectedRevision. Pass dryRun to evaluate without publishing.

## Plates

For a rectangular plate on XY, use `create_plate` with a name, a map of named inputs in mm, optional derived lengths, a size triple of expressions, and hole tuples in key, x, y, diameter order.

```json
{
  "expectedRevision": 0,
  "name": "Mount",
  "mm": {"span":110,"width":30,"stock":5,"pitch":68,"bore":4.6},
  "derive": {"half":"pitch / 2"},
  "size":["span","width","stock"],
  "holes":[["left","-half","0 mm","bore"],["right","half","0 mm","bore"]]
}
```

Use inspect_part_parameters and update_part_parameters on the returned objectId. These plates retain the standard version 1 engineering bindings. See [local parameters](parametric.md) for native geometry limits and guardrails.

## Other solids

Use `create_cad_recipe` for a single native solid. This example cuts a counterbore from the top of a centered block.

```json
{
  "expectedRevision":0,
  "recipe":{
    "name":"Mount block",
    "mm":{"span":40,"stock":10,"shank":4},
    "derive":{"clearance":"shank + 0.5 mm","top":"stock / 2"},
    "steps":[
      {"key":"base","kind":"box","size":["span",25,"stock"]},
      {"key":"seat","kind":"hole","entry":[0,0,"top"],"diameter":"clearance",
       "seat":{"kind":"counterbore","diameter":8,"depth":3}}
    ]
  }
}
```

Use `inspect_cad_recipe` with objectId for editable history. Include edges set to true for stable pairs of adjacent face origins suitable for edge treatment. Use `edit_cad_recipe` with the objectId and expectedRevision, plus any combination of the following fields.

- `set` maps existing input names to literal values, e.g. `{"stock":12,"span":"2 in"}`. Derived expressions are read-only. The engine re-evaluates the local dependency graph and rebuilds the ordered solid.
- `replace` supplies a full step with the same key as the step being changed.
- `append` supplies one additional step. The entire edit is one undo operation.

Native recipe history persists in .moduleproj files. Use these tools for recipe edits. Converting the body or replacing its source with unrelated low-level operations can detach its recipe. Each recipe owns its inputs and models a single solid. Changes to other objects do not trigger recipe replay.

## Feature guide

Lengths are numbers in millimeters or dimensioned expressions. Use explicit units for constants added to a length. Angles are degrees. Output volume is in cubic meters. Limits are 128 names and 16 steps per recipe, plus the existing native geometry and document budgets.

| Kind | Inputs and limitations |
|---|---|
| box, cylinder | Centered size triple or diameter and height along Z |
| extrude | XY points and depth along +Z. Optional endScale gives a uniform taper around the profile centroid |
| revolve | Radius and Z points, plus degrees up to 360 |
| sweep | XY points and a 2–16 point path from the origin along Z, then straight segments with mitered bends |
| loft | 2–8 sections with increasing z and XY points. Sections are connected by ruled surfaces |
| boolean | operation union, subtract or intersect, an inline keyed primitive tool and optional at translation |
| fillet, chamfer | radius and edges. Each edge is a pair from inspection or a box side pair such as ["+x","+z"]. Missing or ambiguous pairs reject |
| shell | A box or cylinder as the preceding base, wall thickness and open side +z or -z |
| hole | entry point along −Z, diameter, optional blind depth. Omit depth for a through cut. Optional seat with kind counterbore or countersink, diameter and depth |
| fastener | Standalone plain cylindrical shank below Z zero and round head above it. Supply diameter, length, headDiameter and headHeight. Threads and standard fit allowances are not inferred |

Use 3–64 vertices per polygon. Omit the repeated closing vertex. The exact sketch solver remains available separately through solve_sketch. Set requireFullyConstrained to true for a zero-DOF result without redundant constraints.

## Benchmark

Run `STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/cad-trial-1 benchmarks/cad`. Only the plate creation request changed. The original plate edit and lift workflows and the Phase 2 procedural pallet and excavator remain fixed. Replay totals include expanded requests, text replies and verification evidence. They exclude agent reasoning, tool listings and images.
