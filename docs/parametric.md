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
