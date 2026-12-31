# Procedural rigging

Pass a recipe to create_procedural_assembly. Axes accept x, y, z or a unit vector. A scalar key value expands to a return stroke. Arrays keep their existing timing. Use auto for generated motion.

```json
{
  "name":"reducer",
  "nodes":[
    {"id":"input","axis":"z","keys":90},
    {"id":"output","axis":"z","at":[0.3,0,0],"keys":"auto"},
    {"id":"gearA","parent":"input","size":[0.18,0.18,0.05]},
    {"id":"gearB","parent":"output","size":[0.38,0.38,0.05]}
  ],
  "rig":{"drives":{"output":{"kind":"gear","from":"input","driver":12,"driven":24}}}
}
```

## Driver reference

Use expanded joint IDs, metres, degrees and normalized time. Native limits still apply, including 24 joints, 32 keys each, moving tracks starting at zero, ±360 degrees and ±100 m. Each automatic joint needs exactly one driver. Dependency cycles fail compilation.

- `pivots: {hinge:"shaft.eye"}` uses a layout pin or face anchor in the rest pose.
- `links: {follower:{from:"input",ratio:-0.5}}` preserves source key times. Drives accept gear or chain tooth counts and pulley or belt diameters. External gears reverse direction. Crossed belts and pulleys use `crossed:true`.
- `cycles: {input:{to:45,delay:0.2,hold:0.1,repeat:2}}` waits for 20% of the clip and dwells for 10% of each cycle.
- `ik: [{shoulder:"boom",elbow:"stick",tip:[1,0],targets:[[1,1]],branch:-1}]` solves two nested +Z hinges. Supply the tip offset from the elbow at rest, then XY waypoints relative to the shoulder. Branch defaults to +1. Choose waypoints away from angle wrap. Linear interpolation occurs in joint space.
- `rams: [{base:"ram0",slide:"ram0slide",target:"boom",pin:[1.34,-0.58,-0.42],stroke:0.65}]` solves a swivel and its translating child. The pin is local to the target. Align the slider axis along the resting pin vector. The pin must stay in the swivel plane. Travel starts at zero and must lie between minimum (default zero) and minimum plus stroke. Use 2–32 samples (default 25). See the [loader](../benchmarks/rigging/loader.json).
- `vehicles` accepts an array. For wheels use `{kind:"wheels",joints:["l","r"],radius:0.5,distance:[0,1,0]}`. For steering use `{kind:"steering",left:"l",right:"r",angle:[0,30,0],wheelbase:2,gauge:1.5}`. For tracks use `{kind:"tracks",left:"l",right:"r",distance:[0,0],yaw:[0,45],gauge:2,radius:0.5}`. Paths are cumulative, positive turns go left. Tracks output sprocket angles.

## Runtime

```ts
import { RigController } from '../src/rig/runtime'
const controller = new RigController(model, recipe.rig, {
  shoulder:'boom', elbow:'stick', tip:[0.6,-1.38], branch:-1,
  slew:'slew', curl:'curl', curlRange:[0,-90]
})
controller.setBucketTarget(2,1,-1).setBucketCurl(0.8)
const values = controller.sample(0.5)
controller.reset().setSlewAngle(45)
```

Pass the compiled assembly and its matching rig. A target is a displacement from the shoulder in axes aligned with the unturned machine. With a +Y slew parent, yaw aims the arm along the horizontal displacement. Without slew, Z must be zero. Apply returned degrees or metres to local joints. Manual overrides persist until reset. Links, drives and rams follow overrides. Runtime solves pins directly while exports interpolate baked keys.

Read-only MCP calls accept the recipe and optional library. Use sample_rig with time and optional values keyed by independent joint ID. Use inspect_rig_motion with optional checks (samples, pairs, exclude, minimum, limit). The inspection unions part bounds at every key and 17 uniform samples by default. Box interferences are confirmed at samples. Other shape bounds can report false positives. Between-sample collisions or overtravel can be missed. These are kinematic controls without forces or load simulation.
