# Automated quality checks

Call inspect_model_file on an absolute binary STL (millimetres) or embedded texture-free rigid GLB path. Checks and reports use metres and seconds. Limits are 64 MB, 512 meshes, one million triangles per mesh and 1,024 animation samples. Use trusted local exports. The tool reads the exported file independently of the current project. Existing assess_model_quality handles export budgets.

```json
{
 "filePath":"/tmp/plate.stl",
 "checks":{
   "dimensions":[{"size":[0.11,0.03,0.005],"tolerance":0.00001}],
   "printing":{"build":[0.22,0.22,0.25],"minWall":0.001},
   "limit":4
 }
}
```

Geometry checks run by default. Invalid input produces a tool error. A successful call returns result.status of pass, review or fail. Inspect errors, reviews, omitted and issues. The first eight findings are returned by default, errors first. Use limit 0 for summary only, or listParts true to obtain mesh names. Duplicate names receive numbered suffixes.

Optional checks may be combined. For example, for a loader GLB use this checks object.

```json
{
 "connection":{"anchor":"pivot","gap":0.0001,"groundY":0},
 "alignment":[{"pair":["side0","side1"],"feature":"mirror","axis":"z","plane":0,"tolerance":0.001}],
 "collision":{"pairs":[["tooth0","tooth6"]],"clearance":0.002},
 "motion":{"samples":17,"envelope":{"min":[-2.8,-0.1,-2.9],"max":[4.7,3.2,1.3]},"collision":{"pairs":[["tooth0","tooth6"]]}}
}
```

- Dimensions cover world extents, optionally scoped by part. Alignment checks min, max, center or mirrored center and size. Matching bounds do not establish surface symmetry.
- Connection follows a graph of nearby axis-aligned bounds. Use ignore for intentionally separate objects. Ground testing covers the anchor group. Overlapping bounds may conceal actual gaps.
- Collision reports candidate overlaps as negative penetration and positive clearance shortfalls as distances. Use exclude to omit mating pairs. Curved or rotated parts can give false positives.
- Motion samples each rigid animation separately or a named clip, including key times. Between-sample violations can be missed. Collision checks inside motion report the first candidate per pair per clip.
- Printing promotes topology issues to failures and checks positive signed volume, singleShell (default true) and optional build bounds. minWall casts inward rays from up to 128 face centers per mesh. This screen cannot certify printability, self-intersection freedom or minimum thickness everywhere.
- repair_stl_copy accepts filePath and a new absolute outputPath. It recomputes incorrect facet normals, removes zero-area and exactly repeated ordered triangles and validates solid topology before exclusive creation. It cannot fill holes or resolve conflicting winding. The source stays untouched.
