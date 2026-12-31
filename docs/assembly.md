# Assembly positioning

Use `create_procedural_assembly` with a [procedural recipe](procedural.md) and optional [library imports](components.md). Units are meters, degrees and seconds. Read the current revision before editing. This example uses revision zero.

```json
{
  "expectedRevision": 0,
  "library": {"beam":{"id":"axle"},"rim":{"id":"wheel"}},
  "recipe": {
    "name":"Axle",
    "nodes":[
      {"id":"frontAxle","use":"beam","frame":true},
      {"id":"frontLeftWheel","use":"rim","frame":true},
      {"id":"frontRightWheel","use":"rim","frame":true}
    ],
    "layout":{"place":{
      "frontLeftWheel.hub":{"to":"frontAxle.leftMount","offset":0.02},
      "frontRightWheel.hub":{"to":"frontAxle.rightMount","offset":0.02}
    }}
  }
}
```

Use `frame:true` on an instance without a root to give its parts a common named parent. Existing instances without this flag keep their flat naming. An instance with an explicit $ root already has a parent frame. Place component frames at the top level or under a static group. A joint can itself be placed using its pivot.

## Constraints

- The place map keys identify the moving member and optional attachment point. Each moving member has one driver. A string value is shorthand for a target. The solver visits parents and targets first. Cycles, duplicate drivers and unresolved constraints reject the recipe before scene creation.
- An undecorated member, origin or hub means its local origin. Add local points such as `"pins":{"rail.socket":[0.03,0,0]}` under layout. Part rotations rotate those points. Custom pins override standard names.
- The named center and faces use the assembly-axis bounds at rest. Left/right use −X/+X, bottom/top use −Y/+Y, back/front use −Z/+Z. Axle leftMount/rightMount use −Z/+Z. Join names for edges or corners, as in `"leg.top-left":"frame.bottom-left"`. Curved and rotated parts use bounding envelopes.
- Set axes to a subset such as `"xz"` to keep Y unchanged. Offsets can be XYZ vectors or signed outward distances on standard faces. Use `{"to":"base","side":"top","gap":0.03}` to center the moving member above the base with 30 mm of clearance.
- For a part, add `"mate":"fixed"` to follow the target's parent frame, or `"mate":{"kind":"hinge","axis":[0,0,1],"keys":[0,90,0]}` to pivot around the aligned point. Slider keys give travel in meters. Both generate evenly timed native joints named after the source plus Mate. Use existing explicit joints for multi-part motion. These directed constraints do not solve closed kinematic loops.
- For centered rows use `"spread":["x",4,3]` for four equally spaced centers across 3 m. Use `"spread":["z",4,{"gap":0.02}]` for a uniform, unrotated part with 20 mm clear spacing. The node's at position is the row center. Use only one pattern per node.

## Checks and revision

Call `inspect_assembly_clearance` with recipe, optional library, and optional checks. For example, `{"poses":[0,0.5,1],"minimum":0.01,"pairs":[["frontAxleshaft","frontLeftWheelhub"]]}` checks two expanded parts. Poses are normalized cycle fractions, defaulting to rest. By default all part pairs are compared. Use exclude for intentional contacts and limit for the maximum number of returned diagnostics. Counts are per pair per pose. Box overlaps use the separating axis test. Other conflicts and possible clearance shortfalls are conservative bounds warnings. Touching surfaces are allowed at zero clearance. Sampling cannot guarantee clearance between poses.

Use `revise_assembly` in the same server session with the returned rootId, expectedRevision and `"replace":{"beam":{"id":"axle","args":{"span":3}}}`. Both wheels move automatically. A replacement swaps all uses of that alias. Use separate aliases for independent variants. Set vars to patch declared recipe variables. Imported versions are pinned when the assembly is created. Use dryRun to validate without writing.

A successful revision regenerates descendants under the same root as one undoable edit. Refresh child IDs afterwards. The tool refuses stale revisions and modified member trees. Save your JSON recipe and custom definitions separately for future sessions. A saved project retains expanded geometry and animation, while the editable recipe association is session-local.
