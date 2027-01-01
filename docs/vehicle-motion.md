# Vehicle motion v1

This optional contract covers level-ground rigid mechanisms. The base is intent-phase-12 at 4d2afb3033521aff4417edd7280b5760d275f99a. It contains the main branch plus 100 commits. No Foundry Vale source or gameplay assumptions are changed.

## Reproduce

Use Node 24 from the project root. Choose fresh output directories. The viewer and benchmark use local dependencies only.

```sh
npm ci
npm ci --prefix benchmarks
npm run build
npm test -- --testTimeout=20000
CHECK_GAME=1 node --import tsx scripts/vehicle/generate.mjs output/vehicles
node --import tsx benchmarks/vehicle.mjs output/vehicles/benchmarks.json
(cd output/vehicles && node ../../bin/studio.mjs run job.json)
```

Open Vehicle-Motion.html offline. The generator reads and verifies each exported GLB pair before embedding its profile and bundling the same solver used by tests. The dashboard renders collision proxies and wheel cylinders. Select a case to rerun it. Tap the contact message to seek to the first possible hit. Drag in Orbit to rotate. The time slider traverses the entire request, including rejected motion for diagnosis. The shaded overlay is a decimated ground projection for display only. Use the full time slices for reservations.

## Authoring

See front.recipe.json and vehicle.schema.json in the generated bundle. The declaration goes in the optional vehicle field of a procedural recipe. The schema covers the declaration. The existing cloud model-job schema remains restricted to its supported recipe families. Use standalone expanded recipes without external component slots. The TypeScript entry points are src/vehicle/compiler.ts for authoring and src/vehicle/browser.ts for playback. The bundled vehicle.mjs needs Web Crypto when verifying files. Serve from a trusted origin or localhost for verification. No network connection is required for the HTML.

MCP and local CLI jobs share inspect_vehicle, compile_vehicle, validate_maneuver and sweep_vehicle. Supply recipe and, for a move, initial overrides and segments. The compact sweep returns bounds and a slice count. Use the browser library for full slices. Create the assembly with create_procedural_assembly and pass vehicleMotion true to export_glb_file in that session. A changed assembly must be rebuilt first. The independent runtimeRig option still requires a complete linked mechanism. Ordinary procedural joints use the vehicle node map. Existing sample_rig and inspect_rig_motion keep their original semantics. The game exporter accepts vehicleMotion true with a verified sibling .vehicle.json, disables instancing, refuses scale changes and binds each final LOD separately.

## Example for a worker

```js
import { verifyVehicle, start, advanceVehicle, validateManeuver, sweepVehicle,
  firstContact, pose, sampleVehicleRig } from './vehicle.mjs'
const {profile:p,nodes} = await verifyVehicle(glbArrayBuffer,vehicleJsonText)
const initial = start(p)
const segments = [
  {dt:2, speedMps:0, gear:1, steerRad:Math.PI/6},
  {dt:2, speedMps:2, gear:1, steerRad:Math.PI/6}
]
const plan = validateManeuver(p, initial, segments)
if (plan.status !== 'feasible') throw Error(plan.violation.reason)
const sweep = sweepVehicle(p,initial,segments,0.025)
if (sweep.status !== 'feasible') throw Error(sweep.violation.reason)
const obstacle = {id:'gate',layer:'solid',min:[3,0,4],max:[4,3,6]}
const hit = firstContact(sweep,[obstacle],0.1)
if (!hit) {
  const state = advanceVehicle(p,initial,segments[0]).state
  const {root,bodies} = pose(p,state)
  const degrees = sampleVehicleRig(p,state)
  // Translate the model to root, rotate by state.yawRad around +Y.
  // Use each node's rest transform and its exported parent-local axis.
  for (const [id,d] of Object.entries(degrees))
    applyLocalRotation(nodes[id],d*Math.PI/180)
}
```

Use right-handed metres with +Y up, +Z forward, +X left. Root-to-reference maps coordinates by adding the exported translation. The reference position in model coordinates is referenceM. Positive yaw turns toward +X. constructionHeading converts to construction XZ convention. Travel direction reverses with negative speed. Derive operator signals from gear, speedMps, steering and changes in toolRad. Use a stop before shifting. Segments specify end speed, end virtual steering and optional tool angle reached by linear ramps over dt seconds. Pivot rate is constant. Goals are endpoint assertions within 1e-6 m or radian. A failure leaves the last computed diagnostic pose. Never reserve an unsuccessful request. Start a cached segment only from its exact initial state. Treat shared cache results as immutable.

## Geometry and bounds

The compiler uses expanded metre-space primitive boxes, including rotation and parent offsets. Geometry is deliberately conservative. Positive-axis revolute frames bind to steering, rolling, hinge, hitch or one tool. Tyre support boxes participate in collision. Soil, receive, decorative and clearance layers are explicit. Receiving boxes model voids and are excluded from contact. Omit the proxy mesh from the consumer render using the exported node index. receivingM3 sums disjoint axis-aligned receiving boxes. It does not rate mass or payload.

The numerical model integrates constant-curvature subarcs at intervals of at most 10 ms with midpoint controls. Front and rear steering use opposite signs. Additional axle ratios project travel along each tyre, allowing tandem scrub. Hinge yaw solves the front axle lateral constraint from rear travel and joint rate. A single offset hitch uses midpoint integration. Rates, stops, track differential, gear, acceleration, moving discharge and deployment gates are checked during integration.

Between solver knots the exported playback contract is linear root translation, linear unwrapped yaw and linear local joint angles in degrees. Interpolate sampled rig angles directly. For each link in this hierarchy the norm of its second derivative over normalized time is bounded by its length times the square of the summed absolute angular changes on the path. This follows from differentiating the rotation product twice and using unit operator norms. Summing lengths and using the final angle sum therefore bounds every corner. The maximum coordinate interpolation error is at most this bound divided by eight. Subdivision reduces it quadratically. Endpoint AABB unions expanded by that amount, the declared measurement tolerance and 0.1 micrometre for arithmetic enclose the interpolated boxes. The bound describes this playback contract, not the difference from real tyres or a continuously integrated physical vehicle. Large AABB excess is possible. Treat contact as a conservative candidate. Keep planner margins separate. Nonzero terrain transforms and excessive subdivision return unknown.

The optional binary uses little-endian float64 times and min/max XYZ in profile piece order. Read front.sweeps.json with its matching front.sweeps.bin and call unpackSweep with the verified sidecar hash. Check the requested initial state, controls and tolerance against the manifest or recompute. Digest or length errors require discarding the cache. sweepCache uses full serialized profile, exact state, controls, tolerance and optional GLB digest. No state bucketing is applied.

## Scope for Foundry Vale

All supplied assets are synthetic. The checkout's animation benchmarks lack validated handling, tyre contact and load declarations. Confirm actual axle groups, contact patches and tyre sizes, rolling radii, steering rates and stops, signed tool axes, hinge and hitch offsets, self-contact pairs, grade and cross-slope, load centres, masses, payload and mode permissions with the asset author.

- The tipper has 4.5 m wheelbase and 2 m track. At 35° lock the reference radius is 6.426666 m. The bed opening centre is 1 m ahead of the reference. Reconcile the game's -1.4 m offset against the actual game origin.
- The loader uses 3.2 m axle spacing. Check the 5.4 m radius and 4.05 m stand-off against production geometry. The fixture calculates docking from the raised bucket and opening. The last 3 m straight is an example job choice. Dumping is a single-axis visual proxy. Independent lift, curl and material flow require authoring.
- The dozer uses 4.94 m blade, 4.4 m leading reach and 1.275 m half gauge. Leave the 4 m planned pass and overlap with the planner. The roller proxy has 2.305 m drum width and 3.114 m axle spacing.
- The two trailer widths demonstrate distinct configurations. Check folded state, drawbar, header width and parking clearance separately. Self-contact screening covers direct hitch solids against fixed chassis solids. Multiple trailers, arbitrary articulated chains, dynamic coupling, automatic mode transitions, crab, suspension, arbitrary axes and nonlevel terrain remain outside this version.
- Use profile-specific speed limits for approved loading conditions. No automatic load curves, slope ratings, road selection, work scheduling, operator animation authoring or 10-to-1 soil scaling are supplied. The planner must check corridors and timed obstacles. No game fix is implied.
