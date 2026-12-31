# Design intent compiler

Start a fresh server with `node bin/mcp.mjs --agent`. Call `studio_compile` directly using a new absolute output stem and the current revision. For a schema scoped to one family call `studio_discover` with `{"tool":"studio_compile","query":"machine"}`. Omit query for all families.

```json
{
  "intent": {
    "type": "wheel-loader",
    "length": 7.2,
    "bucketWidth": 2.6,
    "articulation": 35,
    "features": ["hydraulic-lift", "bucket-tilt", "working-steering"],
    "detail": "medium"
  },
  "expectedRevision": 0,
  "output": "/tmp/example/loader"
}
```

The loader family generates a proportioned layout with a rest length along X, bucket width along Z and an articulation cycle in degrees. Hydraulic lift adds paired follower cylinders to the moving boom. The detailed benchmark uses the general machine format to specify additional parts and exact motion curves. The short example is a different design.

## Families and units

- plate takes a name, [width,height,thickness] in mm, pitch and bore in mm. It creates a centered editable pair of holes.
- revise opens a separate absolute source project with one mesh. Pass set with named parameter expressions. The compiler previews the edit, commits, measures, saves a new project and exports an STL.
- pallet takes deck width and depth, runner section, runner count, inset, board count, deck thickness, cargo dimensions, count and gap. Use grid [columns,rows] for a smaller centered loading area. Layers are inferred from count.
- hydraulic-lift takes armLength and liftDegrees. The output includes a runtime mechanism sidecar, 101 envelope samples and three previews.
- machine takes ordered blocks with an optional parent joint. Each solid uses [id,finish,center,size,shape?,spread?]. Shapes include box, cylinder, pin across Z, roundedBox and wedge. Spread is [axis,count,span]. Named finishes paint, steel, chrome, dark and glass set base colors and accept hex overrides. Glass is a color designation.
- Machine blocks can also contain joint, bar, axle, rollers or ram records. Coordinates are local to the parent. Declare a Z pivot starting at zero before a ram that drives it. Bars use coplanar endpoints. Paired blocks reflect positive Z placements and append 0 and 1 or replace _side in part names. Adjacent paired blocks expand together. Use separate joints for mirrored moving parts.

Use metres for assembly dimensions, degrees for angles and seconds for duration. See the six [intent inputs](../benchmarks/intent) for complete examples.

## Outputs and checks

The stem produces a .moduleproj and .glb or .stl. Optional mesh overrides the mesh basename. Reserve a separate directory for each job because preview names can include raised.png, lowered.png and half.png. Existing targets are checked before the first operation. Use one writer per directory. A later failure can leave earlier files and edits in place. Check failedStep, tool and revision before retrying.

On success read revision, ordered step receipts, images and corrections. Set correct to true to permit reducing oversized tire widths and capping a cargo grid at deck capacity while retaining the requested cargo count. Other invalid dimensions, unresolved joints and failed geometry checks require a revised request. These checks do not certify physical safety or continuous collision clearance.
