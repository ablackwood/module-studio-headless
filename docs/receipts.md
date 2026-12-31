# Compact batch receipts

Use studio_batch with the agent profile. Choose receipt for a sequence when the workflow already specifies the paths and needs concise confirmation. For example, to validate a scene and save a new project at the inspected revision, send

```json
{
  "mode":"receipt",
  "steps":[
    ["validate_scene",{}],
    ["save_project_file",{"filePath":"/tmp/checked.moduleproj","expectedRevision":{"$from":"0.revision"}}]
  ]
}
```

Like sequence, this stops at the first tool failure. Prior effects remain. A successful validation call may still report findings. Read findings before making consequential edits in a later request. Use atomic for transactional modeling operations.

Each step is a pair of tool name and arguments or an ordinary object step. The server resolves references against the original sequence results before summarizing. The top level carries the current revision and an ordered results array. The array index identifies the corresponding step. On failure read failedStep, code and failure alongside earlier rows. Images, validation issues, warnings and unrecognized operations retain the agent profile behavior.

Successful file and preview steps can return only the revision. Export steps retain the geometry report and sidecar path. Parameter edits keep changes and commit state. Measurements keep volume and area. Pose summaries keep controls, residuals and clearances. For more information such as bounds, generated paths, editable flags or intermediate IDs, request an object step with full set to true in the original request. Do not repeat a write just to get a longer reply.

Existing atomic, sequence and studio_call clients need no changes.
