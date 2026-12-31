# Game asset export

Call export_game_asset directly or via studio_call. Use absolute paths to a rigid, named, texture-free standard material GLB or binary STL in millimetres. The destination must be new and its parent must exist.

```json
{
  "profile":"foundry-vale",
  "filePath":"/tmp/loader.glb",
  "directory":"/tmp/loader-game",
  "variants":[{"id":"base"},{"id":"blue","paint":{"back":"#3989cc"}}],
  "sockets":[{"role":"bucket","part":"wrist"}],
  "budget":{"triangles":5000,"drawCalls":55,"materials":6,"bytes":125000},
  "strict":true
}
```

Read manifest.json first. Load one GLB per variant and distance, in metres with Y up. Level 0 retains all triangles. Levels 1 and 2 target 60% and 30% per eligible mesh with relative error caps of 0.025 and 0.08. Seams and small primitives can prevent reductions. Set atlas or instances to false to disable either optimization. The PNG palette stores constant base colors. Repeated opaque siblings with identical geometry and finish share EXT_mesh_gpu_instancing draws. Each batch lists parts in instance order.

Box colliders have local centers and sizes and column-major rest matrices. Transform socket local positions and directions with the current part or instance matrix during movement. Get mesh names via inspect_model_file with listParts. Socket defaults are bounds center and local +Y. Apply footprint.offsetY to ground the asset. contactHull uses vertices within 1 mm of ground. outline includes the full projection. Both are convex XZ hulls. Review these proxies before gameplay.

Variants support uniform scale, seeded palette selection in traversal order and paint by mesh name. Budget checks use serialized bytes, submitted triangles including repeated copies, material count and one-pass primitive draws. Strict mode removes failed packages. Advisory mode returns failures in the manifest. These are estimates of rendering work. No game is modified.

For regression runs set STUDIO_BENCH_GAME=1 with the batch profile. This enables QA and exports three GLBs per model. The game checks run separately from the modeling token replay.
