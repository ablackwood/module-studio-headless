# Local parametric modeling

## PARAM-01 baseline at 255cc12

The CLI calls the same MCP tools as an external client. In scripts/studio-mcp.ts,
inspect_engineering and edit_engineering invoke StudioRuntime.request and
dispatchEditorCall. AgentSession.runOperation dispatches editEngineering.
resolveEngineering evaluates the dependency graph. prepareEngineeringEdit
solves changed constraints, collects feature replacements per body and calls
prepareCadHistoryEdit. commitEngineeringEdit publishes via EditorStore.execute.
The project archive goes through encodeProject and decodeProject in
src/io/project.ts. Engineering records have been supported since project schema 12.

The native bracket regression saves and reopens an extrusion with a fixed
arc center, an arc radius constraint and a depth computed from two inputs.
Both constraints survive depth replay. A fixed center requires two numeric
coordinates. Point distance is unsigned and cannot independently drive signed
X and Y across zero. Names collide even across different owners. The existing
full-definition write requires the caller to retain stable IDs and references.

First observed full edit on this runner, including native replay under load,
took 1686 ms for one call, 895 UTF-8 JSON argument bytes and 70 result bytes.
Depth changed from 6 to 7 mm. Measured volume matched
(30 × 170 − 2π × 25) × 7 mm³ within 0.005 mm³. Use the paired warm
measurements below for comparisons.

## Storage and limits

The optional version 1 local name and role live on the engineering parameter.
The optional version 1 plate binding lives on the native extrusion depth binding.
Its width, height, signed center coordinates and diameters use the same expression
records as depth. The compiler discards the submitted spec. Replay regenerates
the four lines and two semicircles per hole using stable feature keys. Parameter
names remain globally unique internally. A project that lacks these optional
fields continues to use the existing schema 15 serializer.

The base is centered on XY at Z = 0 and extrudes toward +Z. Native sizes are
0.01–10000 mm, with more than 0.0001 mm of material required between bores
and at edges. A plate supports 32 holes, or 68 exact entities including its
perimeter. General sketch solving retains its 64-entity limit. These plates use
direct expression bindings, independent of the constraint solver. The project
budget remains 128 parameters and 512 feature bindings. Expressions allow
512 characters, 256 tokens and 32 levels. Use distinct ASCII names starting
with a letter, up to 48 letters, digits or underscores. Units and reserved
names are excluded. Changes to a bound sketch require explicit repair or
detachment. Inspect the complete engineering definition before detaching.

## Reproduction

Run the three CLI examples in the README. To exercise the same fixtures over
stdio MCP and independently read the binary mesh, run the following commands
from the repository root with a fresh output folder.

```sh
node scripts/verify-plates.mjs output/mcp
node scripts/check-plate-stl.mjs output/mcp/output/plate.stl
PARAM_BENCH=1 npm test -- tests/parameters.test.ts -t 'paired warm'
```

The opt-in benchmark alternates ordering after one warmup pair. It resets each
trial to the same reopened native bracket and changes stock from 3 to 4 mm,
producing a 7 mm extrusion. It counts UTF-8 JSON arguments including revision
and the editor result, excluding the transport envelope. Both paths start with
the required identifiers and original definition available. Timing covers
AgentSession.runOperation through commit, excluding measurement and startup.

| Median of five warm runs | Full edit | Partial update |
| --- | ---: | ---: |
| Elapsed ms | 146.36 | 167.37 |
| Request bytes | 895 | 95 |
| Response bytes | 70 | 325 |
| Tool calls | 1 | 1 |
| Native bodies rebuilt | 1 | 1 |

The request shrank by 89.4%. The response grew because it includes changed
values and affected bodies. Total JSON fell from 965 to 420 bytes. These
measurements do not demonstrate a speedup.

## Verification measurements

| Quantity | Created | Reopened and edited |
| --- | ---: | ---: |
| Dimensions in mm | 110 × 30 × 5 | 110 × 30 × 6.35 |
| Centers X in mm, Y = 0 | ±34 | ±36 |
| Diameter in mm | 4.6 | 4.6 |
| Horizontal edge material in mm | 18.7 | 16.7 |
| Native volume in mm³ | 16333.809749 | 20743.938381 |

Both scene checks returned no issues. Analytic volume assertions use an absolute
tolerance of 0.0005 mm³. The four-view sheet shows two symmetric openings.
The edited STL has 532 triangles, 798 paired edges with opposite directions,
outward winding and a positive signed volume of 20744.277 mm³. Minimum
sampled bore radius was 2.29723 mm, within the 0.01 mm chord tolerance.
These are geometric checks only. They do not establish mechanical strength.

## Milestone regression record

Node 24.24.0, locked dependencies, TypeScript build after every milestone.
The original unrestricted test run exceeded timeouts under parallel load.
Subsequent runs used `npm test -- --maxWorkers=2 --minWorkers=1` without
changing test timeouts or removing existing tests.

| Milestone | Passed | Notes |
| --- | ---: | --- |
| PARAM-01 | 37 | 36 in the limited run, with the timed-out hydraulic-lift test passing on its isolated file rerun |
| PARAM-02 | 38 | Includes stale revisions, undo and preview |
| PARAM-03 | 40 | Includes 32 holes, independent edits and rejection |
| PARAM-04 | 42 | Includes cancellation, matching labels and conflicting edits |
| PARAM-05 | 43 | Includes shared ownership and dependency order |

Fresh-process verification also reopened two same-label plates, updated
only the second pitch from 68 to 72 mm and exported its STL. No cloud job
schema, package dependency or existing test was changed.
