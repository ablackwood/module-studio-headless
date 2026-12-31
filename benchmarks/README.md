# Module Studio benchmark suite v1

The five briefs are fixed. Keep the original workflows for regression testing and supply separate candidate workflows when a new interface can complete the same task more cheaply. The main score is text tokens per verified job. Also record bytes, triangles, warning count, elapsed time, images, calls and pass rate. A reduced score requires equivalent output.

## Reproduce

Place this directory under the repository root. Use Node 24.24.0 for consistency with the recorded baseline. Run the commands from the repository root. Each destination must be new.

```sh
npm ci
npm ci --prefix benchmarks
node --import tsx benchmarks/run.mjs output/trial1
node --import tsx benchmarks/run.mjs output/trial2
node --import tsx benchmarks/run.mjs output/trial3
node --import tsx benchmarks/compare.mjs output/trial1 output/trial2 output/trial3
```

Each case starts a fresh MCP server. The second case reads the first case's saved project. The runner records every call in a case JSON file, stores exports in the run's output directory and writes metrics.json only after all five checks pass. The rejected edit must fail with the expected code. Unexpected failures stop the run. Record these failures in the evaluation log, including the cost of any retries. The suite never edits the reference baseline automatically.

To test compact recipes, copy workflows into a candidate directory, replace the authoring steps, update result references and keep the same deliverables. Run the following from the repository root.

```sh
node --import tsx benchmarks/run.mjs output/new1 candidate
node --import tsx benchmarks/compare.mjs output/new1
```

One trial is a smoke test. Use at least three for a comparison. The runner uses the CLI-style $from convention, with one extra expectError field for negative cases. Only run trusted workflows because the engine can write local files. The verifier expects the current named measurement and validation results. When a future combined tool changes those response shapes, adapt the extraction of evidence while preserving the independent geometry and motion checks.

## Five design briefs and acceptance criteria

### 01 · Simple printable part

Create an editable 110 × 30 × 5 mm mounting plate. Center the lower face on the origin. Place two through-holes of diameter 4.6 mm at X = ±34 mm, Y = 0. Save the source and a millimeter STL. Verify the analytic solid volume to 0.0005 mm³ and the STL bounds, orientation, paired edges and hole rings on both faces. STL volume tolerance is 3 mm³ and minimum sampled bore radius is 2.29 mm.

This isolates the cost of authoring a simple feature family and asking for dimensions.

### 02 · Revision and recovery

In a fresh process, open the first plate. Preview a change to 72 mm pitch and 0.25 in thickness, then commit it. Save a separate project, sheet and STL. Attempt to change thickness to 6 mm and pitch to 110 mm in a single edit. Reject it without changing either parameter. Check that the preview did not advance revision, the commit advanced once, parameter and feature IDs survived, the rejection points to the first hole and the edited plate measures 6.35 mm with centers at ±36 mm. Reuse the first case's mesh checks.

This measures context recovery, partial changes, unit conversion, error reporting and rollback. Only the cost after reopening belongs to this case, including the open call.

### 03 · Repeated static assembly

Make a 1.2 × 0.8 m pallet with three runners and five deck boards. Stack 73 individually addressable bricks of 194 × 65 × 94 mm on 200 × 100 mm centers. Fill six columns by four rows per layer, X first, from the negative X and Z corner. The fourth layer contains one brick. Preserve all 81 named mesh bodies across save, reopen and GLB export. Check every world-space size and center, the 385 mm loaded height and the absence of animation. Include a sheet.

This tests array generation, partial layers, reuse and the cost of reporting repetitive exports. The intentionally uneven load tests placement logic only.

### 04 · Solver-driven assembly

Build a nine-body lift with a one-meter arm, 60° travel, a four-second cycle and a cylinder constrained to the arm. Deliver a saved project, three pose sheets, GLB and matching runtime rig. Check 101 control samples for a valid envelope and residual below 1e-8. Verify the sidecar against the GLB. Independently play all three animation channels at 1,001 times, requiring less than 0.1 mm pin error and 362.19 ± 0.01 mm stroke.

This measures the value of a specialized recipe, kinematic verification and delivery of linked assets.

### 05 · Custom multi-body excavator

Build a 41-body tracked excavator with a cab, engine, six rollers, boom, stick and five-tooth bucket. Animate ten revolute joints over six seconds. The four nested joints are slew, boom, stick and bucket curl. Each roller has a visible off-axis mark. Export a project, GLB and two sheets. Sample 121 poses including both endpoints. Compare the center tooth and six roller marks with independent forward kinematics to 0.1 mm, and verify that the base stays fixed.

| Time in seconds | Slew | Boom | Stick | Curl | Each roller |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 | 0 | 0 |
| 1.5 | 0 | 8 | −12 | −22 | 90 |
| 3 | 45 | 22 | −18 | −35 | 90 |
| 4.5 | 45 | 12 | 5 | 10 | 0 |
| 6 | 0 | 0 | 0 | 0 | 0 |

Angles are degrees with linear interpolation. Y is up. Slew rotates around Y at (0, 0.74, 0) m. The three arm joints rotate about local Z at successive offsets (0.55, 0.60, 0), (1.55, 1.05, 0), (0.60, −1.38, 0) m. The tooth center is (0.48, −0.41, 0) m from the curl pivot. This is an articulation fixture. It does not simulate track traction, digging forces or hydraulic physics.

## Counting method

The metric is the sum of o200k_base tokens in each minified JSON tool request and text result. Requests retain symbolic references and relative paths as an agent writing a job would. Responses retain UUIDs with the output directory normalized to <run>. Identifier tokenization varies. The comparison reports medians and sums the five case medians. Times cover the step loop, including token counting, excluding server startup, tool discovery and the independent verifier. The full schema catalog is measured separately. No assumption is made about client-side caching or lazy discovery.

Images are counted separately. Transport wrappers, model reasoning, shell code, chat history and image tokens are outside this replay measure. The replay is useful for interface efficiency. It cannot establish the cost of an autonomous agent working from scratch.

## Paired full-agent study

Use the same design briefs, dimensioned reference data, model, tool permissions, output quality and time and token limits. Run fresh sessions in randomized order. Do not supply the completed modeling jobs as solutions. Give case 02 the editable source from case 01 in the corresponding toolchain. Require equivalent editable source, geometry, motion, views and validation evidence in the scratch arm. Score platform-specific file formats separately. Include every attempt in the token log. If deliverables differ materially, do not compare the costs.

The three modes are scratch (ordinary coding harness without Module Studio), studio (frozen fcb89f9) and candidate (improved engine). Use provider-reported usage with input and output inclusive of overhead exactly once. Keep cached input, image and reasoning breakdowns separately. A human or equivalent independent verifier must approve each output before setting pass to true. Record at least three paired trials per case and mode in a JSON array, with one object like the following per trial.

```json
{"task":"pallet","mode":"scratch","trial":1,"model":"model-version","budget":50000,"input":9000,"output":3800,"pass":true}
```

The numbers above illustrate the format. Run `node benchmarks/agent-score.mjs trials.json` to include tokens consumed by failed attempts in the cost per successful task. The scorer suppresses savings claims when candidate pass counts fall below the comparison arm. Review preview quality, export size and performance alongside token counts.

## Baseline at fcb89f9

Three consecutive runs passed all five cases. Each row is the median for that case. The total is the sum of the five medians. The 89-tool catalog measured 93,681 tokens and is excluded from the workflow totals.

| Case | Requests | Responses | Text total | Calls | Images | Time in ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Create | 271 | 2,331 | 2,602 | 5 | 0 | 2,032 |
| Edit | 329 | 5,012 | 5,341 | 12 | 1 | 3,365 |
| Pallet | 3,813 | 8,441 | 12,254 | 7 | 1 | 3,288 |
| Lift | 376 | 2,852 | 3,228 | 12 | 3 | 3,709 |
| Excavator | 3,038 | 4,898 | 7,936 | 8 | 2 | 4,272 |
| Total | 7,827 | 23,534 | 31,361 | 44 | 7 | 16,666 |

The three GLBs passed validation with zero reported warnings. The 81-body pallet used 972 triangles, the lift 1,396 and the excavator 1,956. Maximum pin error was 0.07643 mm. The excavator's largest measured tracking error was 0.00012 mm. These numbers are reproducibility checks for the supplied simplified rigs.

## Phase 1 replay

Use STUDIO_BENCH_PROFILE=classic (default), compact (same tools with smaller responses), agent (one studio_call per operation), or batch (studio_batch sequences). Keep the five workflows unchanged.

```sh
STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/phase1-a
STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/phase1-b
STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/phase1-c
node --import tsx benchmarks/compare.mjs output/phase1-a output/phase1-b output/phase1-c
```

The batch profile uses six MCP calls across 44 operations. The plate rejection intentionally stops one sequence. The last inspection runs separately. Each transport cost is recorded on its first trace entry. The verifier checks each operation and the independently reloaded outputs. As in the original baseline, requests count authored JSON with portable paths and references, before client expansion. Replies normalize the output directory. Catalog and image costs are separate. Fixed workflows already know tool names. No schema lookups, session checkpoints, deltas or alias declarations are required for this replay. Test those behaviors with npm test. Do not infer total live agent costs from these numbers.

## 06 · Articulated wheel loader

Run the sixth case separately to preserve historical five-case scores. From the repository root, regenerate the three equivalent inputs with `node --import tsx benchmarks/loader/design.mjs`. Run the latest workflow in a fresh output directory with

```sh
STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/loader1 benchmarks/library loader
```

For historical engines run the same absolute runner path from that engine's checkout, passing absolute output and workflow directories. Original uses classic with workflows. Phase 1 uses batch with workflows. Phases 2–4 use batch with procedural. Phase 5 uses batch with library. Repeat with three fresh destinations per engine.

For the independent arm install OpenSCAD on PATH and run `cd benchmarks/loader && node independent.mjs ../../output/loader-independent` with a fresh destination. The input includes the OpenSCAD tire, Three.js model and added render commands. Existing scene and sheet helpers are already charged once in the shared suite cost. These files preserve the measured source formatting. Discovery, verification implementation, reasoning and images are outside the scripted token score.

The six-second cycle has 74 bodies, four rolling wheels, a 22° steering hinge, 52° lift, 84° bucket curl and paired telescoping rams. Each export must pass GLB validation, generate distinct rest and raised sheets, and follow reference paths over 121 samples. The verifier checks wheel markers and bucket center tooth within 0.1 mm, pin alignment within 2 mm and over 600 mm of stroke. Rigid geometry is illustrative. This benchmark scores animation and reuse, not ground contact physics or load capacity.

Pair trial numbers with the archived five-case runs, then select the median by combined replay cost. Select the standalone loader median separately. Keep catalog counts and overlapping wall times separate from token scores.

The Phase 6 workflows use centered distribution on the pallet, excavator and loader. Run the five original cases with `STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/assembly1 benchmarks/assembly` and the loader with `STUDIO_BENCH_PROFILE=batch node --import tsx benchmarks/run.mjs output/loader6 benchmarks/assembly loader`.

Phase 7 uses the rigging directory with STUDIO_BENCH_PROFILE=batch. Run both the default five and the separate loader case with fresh output paths. Plate creation, revision, pallet and lift reuse the Phase 6 inputs. Excavator and loader use principal axes and the loader derives both cylinder tracks from boom pins. The replay measures scripted text tokens. Other rig controls have separate regression coverage.

For Phase 8 use the same rigging workflows and batch profile as Phase 7. Set STUDIO_BENCH_QA=1 for both the five-case run and loader run. This writes quality.json alongside checks.json after the standard assertions. The companion audit runs locally without additional model calls. The historical replay metric continues to count the same verification fields. Quality report payloads and companion execution time are excluded. Motion envelopes use rounded Phase 7 extents and collision checks cover selected pairs. These are regression checks, not independent design specifications.

Phase 9 sets STUDIO_BENCH_VISUAL=1 together with STUDIO_BENCH_QA=1 on both Phase 8 commands. A local pass writes visual.json and visual/ containing an offline four-view inspection page and a targeted PNG per model. These artifacts are separate from the original previews and replay token metric. The revision difference compares the original and edited plate within the same run.

### Receipt comparison

Run from the root with a fresh output directory for each command. Repeat three times. Use the Phase 10 rigging workflows for both groups.

```sh
export STUDIO_BENCH_PROFILE=receipt STUDIO_BENCH_QA=1 STUDIO_BENCH_VISUAL=1 STUDIO_BENCH_GAME=1
node --import tsx benchmarks/run.mjs output/six-1 benchmarks/rigging
node --import tsx benchmarks/run.mjs output/loader-1 benchmarks/rigging loader
```

The profile changes only the wire format of studio_batch. Score the recorded operation inputs and replies with the same output-directory normalization and verification tokens as batch. Count catalog tokens separately. Keep the same validation and expected failure steps. The optional local checks and game exports do not contribute to the modeling score. See [receipt semantics](../docs/receipts.md).

### Intent compiler comparison

Use the two receipt commands above with STUDIO_BENCH_PROFILE=intent and benchmarks/intent as the workflow directory. Choose new output directories for each trial. The complete design intent travels over MCP and contributes to the score. Local plan expansion labels the returned receipts for the unchanged verifier. The plate revision also sends the original rejected edit and a follow-up parameter inspection as two separately metered calls. The high-level loader example in the documentation does not replace the detailed loader input.
