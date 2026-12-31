# Procedural assemblies

Use `create_procedural_assembly` for repeated or symmetric geometry. Pass this tool argument object through the CLI or MCP. With the agent profile, wrap it in `studio_call` as `args` with `tool` set to the name above.

```json
{
  "expectedRevision": 0,
  "dryRun": true,
  "recipe": {
    "name": "Rack",
    "vars": {"pitch": 0.32},
    "seed": 7,
    "nodes": [
      {"id":"rail","size":[1.28,0.1,0.1]},
      {"id":"peg","size":[0.05,0.2,0.05],"at":["-1.5*pitch",0.15,0],
       "grid":{"count":4,"step":["pitch",0,0]},
       "vary":{"finish":[0.1,0.4]},"metalness":"finish"}
    ]
  }
}
```

Use the current revision. Dry run validates and counts the five parts. Omit dryRun to commit in one undo step. Keep the recipe to regenerate variants. Projects and exports contain expanded, editable geometry without live recipe bindings.

- Coordinates use meters and angles use degrees. Use numbers or scalar arithmetic strings with named variables. Put one pattern on each node. Each placement appends its zero-based index to the ID.
- A grid with scalar count moves along the step vector. With [nx,ny,nz] counts, X advances fastest, followed by Z then Y. Use take for a partial layer. Expressions can read i, x, y, z.
- A radial pattern takes count and radius, optional axis (default z), start and step. It offsets positions around the axis. Use angle in rot to turn each part.
- A loop takes count, optional as (default i), start and step. Filter placements with e.g. `"when":["i","<",3]`. Set vary to named [low,high] ranges with a 32-bit unsigned recipe seed. Samples depend on instance path and variable name. Mirrored copies share the original sample.
- Set mirror to e.g. `{"axis":"x","plane":0,"id":"right"}`. This reflects the complete node, including any nested axes. Use a component for a whole mirrored rig.
- Declare components by name with inputs (numeric defaults or expressions) and nodes. Instantiate with use and optional args. Pass caller variables explicitly in args. Component IDs are prefixed with the instance ID. The local ID $ resolves to the instance ID itself.
- Add a group with group set to true or a joint with axis and keys. Use parent for local coordinates. Joint motion defaults to rotate, or use translate. Supply 2–32 values, optionally with matching normalized times. Tool duration defaults to four seconds.
- Limits include 32 component definitions, eight nesting levels, 184 placements per pattern, 1,024 placement attempts overall, 96 parts, 64 groups and 24 joints. Duplicate IDs, cycles and invalid geometry reject the entire request.

## Reproduce the five cases

Install the root and benchmarks dependencies. From the repository root run the following with a fresh output directory.

```sh
STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/proc-1 benchmarks/procedural
```

Omit the final directory for Phase 1. The procedural profile replaces just the pallet and excavator recipes. It reuses both plate jobs and the hydraulic lift. Check checks.json for export validation and replay.json for the dashboard measure. Each case counts normalized expanded requests, textual replies and compact verification evidence with o200k_base. Catalogs and images are separate. The historical metrics.json uses the original authored-request method. Neither report measures live agent billing.
