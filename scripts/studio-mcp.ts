import {compileVehicle,inspectVehicle} from '../src/vehicle/compiler';
import {validateManeuver,start} from '../src/vehicle/runtime';
import {sweepVehicle} from '../src/vehicle/clearance';
import {gameInput,exportGameAsset} from './game/index';
import {inspectVisual,inspectionInput} from './inspection';
import {inspectFile,fixFile} from './quality';
import {options as qualityChecks} from '../src/qa/report';
import {assertSafeOutputPath as qualityPath} from './mcp-runtime';
import {RigController,instant,controls} from '../src/rig/runtime';
import {inspection,inspectMotion} from '../src/rig/inspect';
import {AssemblyPlans} from '../src/assembly/rebuild';
import {clearance,checkOptions} from '../src/assembly/clearance';
import {createLibrary} from '../src/components/catalog';
import {request as componentRequest,imports,manifest,searchInput} from '../src/components/registry';
import {recipeSchema,editRecipe,inspectRecipe,listRecipeEdges} from '../src/engineering/recipe';
import {plateInput,plateSpec} from '../src/engineering/compact';
import { procedural } from '../src/agent/procedural';
import { AgentGateway } from './agent-gateway';
import { compactReply } from './agent-replies';
import { createPartInput, inspectPartInput, updatePartInput } from '../src/engineering/partSpec';
import { profiles, treeRecipe } from '../src/vegetation/recipe';
import { generateVegetation, planVegetation } from './vegetation';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import pkg from '../package.json' with { type: 'json' };
import { z } from 'zod';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { cadFeatureInput } from '../src/agent/cadSchema';
import { editSavedSketchInput, finishSketchInput } from '../src/agent/persistentSketchSchema';
import { cadInspectionInput, discoveryInput, exportOptionsInput, featureChangesInput } from '../src/agent/interfaceSchemas';
import { solidOptionsInput, solidChangesInput } from '../src/agent/solidBooleanSchema';
import { moveInspectionInput } from '../src/agent/precisionMoveSchema';
import { faceSketchInput, sketchSplitInput, sketchToolInput } from '../src/agent/sketchSchema';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { EditorMethod } from '../src/agent/bridgeProtocol';
import { MAX_EDITOR_RESULT_BYTES } from '../src/agent/bridgeProtocol';
import { CadReferenceError, LocalCadReferences, type CadReferenceService } from './cad-reference';
import { housingRecipeInput, modelingPlanInput } from '../src/agent/modelingPlan';
import { lightweightRecipeInput } from '../src/agent/modelingMesh';
import { editEngineeringInput, evaluateEngineeringInput, measureBodyInput, solveSketchInput } from '../src/agent/engineeringSchema';
import { syncLoopEndpoints } from '../src/model/characterClips';
import { TINT_REGIONS } from '../src/model/tintMask';
import { StudioRuntime } from './mcp-runtime';
import { qualityTargets } from '../src/agent/modelQuality';
import { previewViews } from '../src/io/preview';
import { bracketFeature, bracketInput, mechanicalRecipe } from '../src/agent/mechanicalRecipes';
import type { CharacterClip, SceneObject } from '../src/model/types';

export function createStudioMcpServer(
  runtime = new StudioRuntime(),
  cad: CadReferenceService = new LocalCadReferences(),
  profile: "classic" | "agent" | "compact" = "classic",
): McpServer {
  const { request } = runtime;
  const server = new McpServer({ name: pkg.name, version: pkg.version });
  const requestSignals = new AsyncLocalStorage<AbortSignal>();
  const gateway = new AgentGateway(runtime);
  const tool = <T extends z.ZodRawShape>(name: string, config: {
    description: string; inputSchema: T; annotations?: ToolAnnotations;
  }, callback: (args: z.output<z.ZodObject<T>>) => Promise<CallToolResult>) => {
    const schema = z.object(config.inputSchema).strict();
    if (profile === 'agent') {
      gateway.operations.set(name, {
        schema, description: config.description, readOnly: config.annotations?.readOnlyHint === true,
        call: (args, signal) => requestSignals.run(signal, () => callback(args as z.output<z.ZodObject<T>>)),
      });
      return;
    }
    return server.registerTool<z.ZodRawShape, typeof schema>(name, { ...config, inputSchema: schema },
      (args, extra) => requestSignals.run(extra.signal, async () => {
        const reply = await callback(args as z.output<z.ZodObject<T>>);
        return profile === "compact" ? compactReply(name, reply) : reply;
      }));
  };
  const onClose = server.server.onclose;
  server.server.onclose = () => {
    onClose?.();
    void cad.dispose().catch(error => console.error('Module Studio CAD reference cleanup failed:', error));
  };
  const invoke = async (method: EditorMethod, params: Record<string, unknown>) => {
    try {
      const result = await request(method, params, requestSignals.getStore());
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: !result.ok };
    } catch (error) {
      const cancelled = requestSignals.getStore()?.aborted;
      return { content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, code: cancelled ? 'CANCELLED' : 'ENGINE_ERROR',
        error: cancelled ? 'MCP request cancelled; pending preparation was aborted. Read the current scene before retrying an uncertain completion.' :
          error instanceof Error ? error.message : String(error) }) }], isError: true };
    }
  };
  const revision = z.number().int().nonnegative();
  const objectId = z.string().min(1);
  const operation = z.string().min(1);
  const parameters = z.record(z.string(), z.unknown());
  const readOnly = { readOnlyHint: true } as const;
  const edit = { readOnlyHint: false, destructiveHint: true } as const;
  const solidOptions = solidOptionsInput;
  const brepFeature = cadFeatureInput;
  const exportOptions = exportOptionsInput.optional();
  tool('modeling_job_create', {
    description: 'Create session-local version-1 plan before execution. New default quality is budget-first: coarse mesh definitions, 1000 triangles/150000 actual GLB bytes unless budget overrides. Native requires definition nativeJustification + triangleAllowance; advanced-native requires explicit reason. Meters, normalized placements, identity mapping, max240KiB. Exact normalized plan ID is idempotent.',
    inputSchema: { plan: modelingPlanInput, expectedRevision: revision }, annotations: readOnly,
  }, args => invoke('modelingJob', { action: 'create', ...args }));
  tool('modeling_plan_validate', {
    description: 'Preflight coarse policy, compiled mesh triangle allocations, CAD justification, dependencies and budgets without scene mutation. Returns effective per-job budget/quality/estimates. Byte cost is only certified by actual checkpoint GLB, not estimated. Not STEP fitting/kernel evaluation.',
    inputSchema: { plan: modelingPlanInput }, annotations: readOnly,
  }, args => invoke('modelingJob', { action: 'validate-plan', ...args }));
  tool('modeling_job_inspect', {
    description: 'Paged session job/source/component inventory, actual scene receipts/mappings, flags and measured export report. Scene mismatch reports conflict, even if ledger says complete. Max64/page.',
    inputSchema: { jobId: objectId.optional(), offset: revision.optional(), limit: z.number().int().min(1).max(64).optional() }, annotations: readOnly,
  }, args => invoke('modelingJob', { action: 'inspect', ...args }));
  for (const action of ['run', 'resume'] as const) tool(`modeling_job_${action}`, {
    description: 'Start/resume serialized visible coarse mesh or justified native construction. Actual Native GLB budgets checked after each completed component/connector. Over-budget leaves partial committed checkpoint and stops later parts; ask/replan, never silently widen or Ultra Low replay. Returns running; inspect current revisions/receipts. approve:true is protected-evidence approval, not budget override.',
    inputSchema: { jobId: objectId, expectedRevision: revision, approve: z.boolean().optional() }, annotations: edit,
  }, args => invoke('modelingJob', { action, ...args }));
  for (const action of ['pause', 'cancel', 'validate'] as const) tool(`modeling_job_${action}`, {
    description: action === 'validate' ? 'Completion gate: required mesh/native features/connectors, local bounds/Z bore rays, hierarchy, display budgets and any actual-export budgetBlock. Inspect job exportChecks/exportReport for measured serialized costs; no download.' :
      'Pause at safe boundary or cancel pending native preparation; preserve committed siblings and receipts. Does not Undo.',
    inputSchema: { jobId: objectId }, annotations: action === 'validate' ? readOnly : edit,
  }, args => invoke('modelingJob', { action, ...args }));
  tool('modeling_recipe_expand', {
    description: 'Legacy/advanced native housing tabs and bores. For small assets prefer modeling_mesh_recipe_expand. Native plans in budget-first require nativeJustification and triangleAllowance; no STEP fitting.',
    inputSchema: housingRecipeInput.shape, annotations: readOnly,
  }, args => invoke('expandModelingRecipe', args));
  tool('modeling_mesh_recipe_expand', {
    description: 'Expand reusable coarse mesh recipe data, not a scene/script: recipe.kind primitive (box/cylinder/XY profile), stepped-revolve (closed radius/Z contour, real holes allowed), or tube-path (open points/radii). Default 8 sides or tube 6; keep <=12 sides/path stations and <=16 profile points for budget-first. Returns operations and compiled triangle estimate. Explicit meter coordinates, no automatic reference fitting.',
    inputSchema: { recipe: lightweightRecipeInput }, annotations: readOnly,
  }, args => invoke('expandModelingRecipe', args.recipe));
  tool('combine_brep_bodies', {
    description: 'Real OCCT Boolean between CAD leaves in a shared rigid frame; prepares supported positive body Scale and rejects mixed representation/shear. Captures private saved tool snapshot; keeps tool. No mesh-to-CAD conversion.',
    inputSchema: { targetObjectId: objectId, toolObjectId: objectId, operation: z.enum(['union', 'subtract', 'intersect']), expectedRevision: revision, requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('applyCadBoolean', args));
  tool('retessellate_brep', {
    description: 'Change native display chord (meters, .000001–.001) and optional angle (radians, .01–1; omitted preserves current). Preserves native BREP, history and logical references.',
    inputSchema: { objectId, tolerance: z.number().min(.000001).max(.001), angularTolerance: z.number().min(.01).max(1).optional(), expectedRevision: revision, requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('retessellateCad', args));
  tool('inspect_brep_body', {
    description: 'Compact paged native faces/edges with provenance, planar frames, blockers and recipes, never tessellation/BREP payloads. history:detailed includes paged inputEdges/inputFaces for selector edits (not final-body IDs). Defaults 64 logical elements, summary history; pagination counts are explicit.',
    inputSchema: cadInspectionInput.shape, annotations: readOnly,
  }, args => invoke('inspectCadBody', args));
  tool('inspect_move_anchors', {
    description: 'Paged exact world-space move snaps with source-bound handles: object/attachment origins, connection points, mesh vertices/midpoints, native CAD endpoints, line/arc midpoints, circle centers and planar face centers/normals. Never CAD tessellation vertices. Read revision, then run_operation precisionMove with these handles; distances in meters.',
    inputSchema: moveInspectionInput.shape, annotations: readOnly,
  }, args => invoke('inspectMoveAnchors', args));
  tool('extract_face_sketch', {
    description: 'Read-only planar face snapshot in world meters. Exact CAD lines/circular arcs and holes; mesh regions explicitly polygonal. Curved/unsupported boundaries reject without sampling or source edits. Copy is not associative.',
    inputSchema: faceSketchInput.shape, annotations: readOnly,
  }, args => invoke('extractFaceSketch', args));
  tool('edit_sketch_profile', {
    description: 'Read-only exact draft tools: rectangle/circle, line length/angle, arc radius, line-line fillet/chamfer, last-open-line trim/extend against a reference. Meter sizes, degree angles. Returns sketch only; apply/edit_brep_feature commits it.',
    inputSchema: sketchToolInput.shape, annotations: readOnly,
  }, args => invoke('editSketchProfile', args));
  tool('sketch_to_face_split', {
    description: 'Read-only conversion of one closed straight-line world-plane sketch to a source-local planar face-split recipe. Supply the current object/source/face IDs; arcs, holes, off-plane or stale references reject. apply_brep_feature commits with the current revision.',
    inputSchema: sketchSplitInput.shape, annotations: readOnly,
  }, args => invoke('sketchToFaceSplit', args));
  tool('apply_brep_feature', {
    description: 'Native OCCT primitive or feature. face-split: selectedFaceIds [one planar face], profile [[u,v],...] in source-local meters from inspected faces[].sketchPlane origin/axes, closed true for interior contour or false for two-point boundary cut; preserves volume. face-extrude: one geometrically planar face, including flat B-spline walls, with optional tiltAngle/tiltDirection in degrees and endScale factor. face-offset: one native face offset along its varying surface normals; no tilt/scale options. Both use signed scene distance, positive Add/negative Cut. Scale prepared atomically, no mesh conversion. Invalid or unresolved offsets leave the body unchanged. Curved face splitting remains unsupported. expectedRevision required; call save_project_file to persist.',
    inputSchema: { feature: brepFeature, expectedRevision: revision, objectId: objectId.optional(), name: z.string().optional(), requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('applyCadFeature', args));
  tool('edit_brep_feature', {
    description: 'Rebuild native CAD history. Optional toolObjectId intentionally replaces a Boolean saved tool with the current body snapshot/placement (tool kept; target Scale 1; no later scale preparation). Other numeric recipe fields use local meters/degrees. Does not silently remap ambiguous edges.',
    inputSchema: { objectId, operationId: objectId, feature: brepFeature, expectedRevision: revision, toolObjectId: objectId.optional(), requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('editCadFeature', args));
  tool('edit_brep_feature_fields', {
    description: 'Edit retained recipe fields without reading/retransmitting its saved native tool BREP. Kind unchanged; unsupported fields reject. Shared history replay, reference repair tokens and frame guards. Local meters, revolve degrees.',
    inputSchema: { objectId, operationId: objectId, changes: featureChangesInput, expectedRevision: revision,
      toolObjectId: objectId.optional(), requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('editCadFeatureChanges', args));
  tool('repair_brep_references', {
    description: 'Explicit selection repair for CAD_REFERENCE_REPAIR_REQUIRED. Supply edgeIds OR selectedFaceIds [one planar face] from the staged display and repairToken, never current-body indices or both selectors.',
    inputSchema: { objectId, repairToken: objectId, edgeIds: z.array(objectId).min(1).max(128).optional(),
      selectedFaceIds: z.array(objectId).length(1).optional(), expectedRevision: revision, requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('repairCadFeature', args));
  tool('inspect_solid_body', {
    description: 'Validate a closed manifold solid body and read retained Boolean history. Open sheets, skins and semantic parents are not operands.',
    inputSchema: { objectId }, annotations: readOnly,
  }, args => invoke('inspectSolidBody', args));
  tool('preview_solid_boolean', {
    description: 'Prepare a bounded mesh Boolean without changing the document. Intersect is volume common to target and EVERY tool. Inputs are snapshots in the authored rigid frame.',
    inputSchema: { targetObjectId: objectId, toolObjectIds: z.array(objectId).max(16), options: solidOptions, requestId: objectId.optional() },
    annotations: readOnly,
  }, args => invoke('previewSolidBoolean', args));
  tool('apply_solid_boolean', {
    description: 'Async prepare then atomically commit Union(Add), Subtract or Intersect. Keeps tools by default, preserves target identity/transform, retains history snapshots. Empty/no-op never deletes the target.',
    inputSchema: { targetObjectId: objectId, toolObjectIds: z.array(objectId).max(16), options: solidOptions, expectedRevision: revision, requestId: objectId.optional() },
    annotations: edit,
  }, args => invoke('applySolidBoolean', args));
  tool('edit_solid_boolean_operation', {
    description: 'Edit a retained feature and rebuild all downstream features copy-on-write. A failing rebuild preserves the old valid chain. Changes use operation/toolObjectIds/generatedMaterialId/metersPerTile or retained tools matrix/primitive parameter edits.',
    inputSchema: { resultObjectId: objectId, operationId: objectId, changes: solidChangesInput,
      expectedRevision: revision, requestId: objectId.optional() },
    annotations: edit,
  }, args => invoke('editSolidBooleanOperation', args));
  tool('cancel_solid_boolean', {
    description: 'Terminate a running Boolean worker by its request ID. Never commits preview state.',
    inputSchema: { requestId: objectId }, annotations: readOnly,
  }, args => invoke('cancelSolidBoolean', args));

  const invokeCad = async (work: () => Promise<unknown>) => {
    try {
      const text = JSON.stringify({ ok: true, result: await work() });
      if (Buffer.byteLength(text) > MAX_EDITOR_RESULT_BYTES) {
        throw new CadReferenceError('CAD_RESULT_TOO_LARGE', 'CAD reference result exceeds 6 MiB. Request a smaller part or page.');
      }
      return { content: [{ type: 'text' as const, text }], isError: false };
    } catch (error) {
      console.error('Module Studio CAD reference request failed:', error);
      const result = {
        ok: false, code: error instanceof CadReferenceError ? error.code : 'CAD_TOOL_FAILED',
        error: error instanceof Error ? error.message : String(error),
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: true };
    }
  };
  const analysisId = z.string().uuid();
  tool('cad_capabilities', {
    description: 'Check local STEP/JT geometry analysis dependencies. STEP uses Python/Open Cascade; JT also needs a licensed Siemens JT/STEP translator. No scene edits or TCVis screenshots.',
    inputSchema: {}, annotations: readOnly,
  }, () => invokeCad(() => cad.capabilities()));
  tool('analyze_cad', {
    description: 'Analyze a user-requested absolute local .step/.stp/.jt CAD reference without modifying it or the scene. Returns an analysis ID, measured meter bounds, source units, assembly counts and limitations. JT is translated locally to AP242, not photographed.',
    inputSchema: { filePath: z.string().min(1).max(4096) }, annotations: readOnly,
  }, ({ filePath }) => invokeCad(() => cad.analyze(filePath)));
  tool('list_cad_parts', {
    description: 'Page through CAD occurrences and nested assemblies with measured bounds, row-major placements, names, colors and definition statistics. Repeated instances share a definition; solid count is not part count. parentId selects immediate children.',
    inputSchema: {
      analysisId, parentId: objectId.optional(), offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }, annotations: readOnly,
  }, args => invokeCad(() => cad.listParts(args)));
  tool('list_cad_warnings', {
    description: 'Page all CAD transfer, translation and missing-face-geometry warnings, including those omitted from the initial summary. Do not treat warned source geometry as verified manufacturing CAD.',
    inputSchema: {
      analysisId, offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }, annotations: readOnly,
  }, args => invokeCad(() => cad.listWarnings(args)));
  tool('get_cad_part', {
    description: 'Inspect one CAD occurrence and page its source surface references (planes, cylinder radii/axes/spans, cones, spheres, tori, or tessellated faces). Features are in part-local meters in stable face order. This is geometry, not recovered design intent or connector pin identities.',
    inputSchema: {
      analysisId, partId: objectId, featureOffset: z.number().int().nonnegative().optional(),
      featureLimit: z.number().int().min(1).max(100).optional(),
    }, annotations: readOnly,
  }, args => invokeCad(() => cad.getPart(args)));
  tool('get_cad_mesh', {
    description: 'Read a bounded triangle page of unmodified CAD tessellation for a leaf part, in part-local or assembly meters. Preserves holes/concavities present in the source; does not convex-hull, decimate, or import into the editor. Larger linearDeflectionMm requests coarser tessellation.',
    inputSchema: {
      analysisId, partId: objectId, linearDeflectionMm: z.number().finite().min(0.01).max(100).optional(),
      angularDeflectionRadians: z.number().finite().min(0.05).max(1.5).optional(),
      triangleOffset: z.number().int().nonnegative().optional(), triangleLimit: z.number().int().min(1).max(512).optional(),
      space: z.enum(['part', 'assembly']).optional(),
    }, annotations: readOnly,
  }, args => invokeCad(() => cad.getMesh(args)));

  tool('scene_summary', {
    description: 'Read the headless project, revision, hierarchy overview, materials and asset names without image bytes.',
    inputSchema: {}, annotations: readOnly,
  }, () => invoke('projectSummary', {}));
  tool('inspect_scene', {
    description: 'Preferred compact paged scene/body inventory with representation, transforms, native feature/detail counts, locks and export inclusion. No BREP/tessellation/skin arrays. Defaults 64 objects; filter by subtree/kind.',
    inputSchema: { kind: z.enum(['module', 'assembly', 'mesh', 'joint', 'connector', 'bone']).optional(), rootId: objectId.optional(),
      offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(128).optional() }, annotations: readOnly,
  }, args => invoke('inspectScene', args));
  tool('list_commands', {
    description: 'Compact operation discovery. Filter scope all/cad/mesh/material/rig/scene and operation-name substring; includeSchemas:true returns exact generated JSON schemas. execution/batchable/requiredRevision distinguish async preparation from atomic synchronous scripts.',
    inputSchema: discoveryInput.shape, annotations: readOnly,
  }, args => invoke('listCapabilities', args));
  tool('list_objects', {
    description: 'Read headless objects, optionally restricted by kind or subtree. Includes the current revision.',
    inputSchema: { kind: z.enum(['module', 'assembly', 'mesh', 'joint', 'connector', 'bone']).optional(), rootId: objectId.optional() },
    annotations: readOnly,
  }, args => invoke('listObjects', args));
  tool('inspect_sketches', { description: 'Read portable completed sketches, declared representations/planes and explicit dependent features.',
    inputSchema: {}, annotations: readOnly }, () => invoke('inspectSketches', {}));
  tool('create_plate',{description:'Editable plate. Named numeric inputs in mm or unit strings. derive maps names to length expressions. Size [width,height,depth], holes [name,x,y,diameter].',inputSchema:{...plateInput.shape,expectedRevision:revision}},args=>invoke('createParametricPart',{spec:plateSpec(args),dryRun:args.dryRun??false,expectedRevision:args.expectedRevision}));
  tool('create_parametric_part',{description:'Create a version 1 plate and through-bores.',inputSchema:{...createPartInput.shape,expectedRevision:revision}},args=>invoke('createParametricPart',args));
  tool('inspect_part_parameters',{description:'Read local inputs, dependencies and affected bodies.',inputSchema:inspectPartInput.shape,annotations:readOnly},args=>invoke('inspectPartParameters',args));
  tool('update_part_parameters',{description:'Stage or commit one atomic parameter edit.',inputSchema:{...updatePartInput.shape,expectedRevision:revision}},args=>invoke('updatePartParameters',args));
  tool('inspect_engineering', { description: 'Read persistent parameters, unit-aware expressions, stable references and native feature bindings.',
    inputSchema: {}, annotations: readOnly }, () => invoke('inspectEngineering', {}));
  tool('evaluate_engineering', { description: 'Evaluate bounded arithmetic/units/current named parameters without changing the document. Canonical meters/radians.',
    inputSchema: evaluateEngineeringInput.shape, annotations: readOnly }, args => invoke('evaluateEngineering', args));
  tool('solve_sketch', { description: 'Read-only cancellable exact line/arc constraint-worker solve, including open drafts. requireFullyConstrained rejects remaining freedom or redundancy. Returns solved geometry, DOF and redundant IDs; failures preserve all native work.',
    inputSchema: solveSketchInput.shape, annotations: readOnly }, args => invoke('solveSketch', args));
  tool('measure_body', { description: 'Read-only native OCCT or explicitly approximate mesh world/rest measurements. Canonical m/m2/m3/rad; open mesh volume unavailable.',
    inputSchema: measureBodyInput.shape, annotations: readOnly }, args => invoke('measureBody', args));
  tool('edit_engineering', { description: 'Atomically apply parameters/feature expressions and rebuild dependent exact sketches/native bodies. One Undo step; cycles/failure/cancellation/stale revision do not publish partial work.',
    inputSchema: { ...editEngineeringInput.shape, expectedRevision: z.number().int().nonnegative() } }, args => invoke('editEngineering', args));
  tool('finish_sketch', { description: 'Finish a validated portable sketch without creating a body. No coordinate-based linking; one native Undo step.',
    inputSchema: { ...finishSketchInput.shape, expectedRevision: z.number().int().nonnegative() } }, args => invoke('finishSketch', args));
  tool('edit_saved_sketch', { description: 'Atomically update a completed sketch and its explicit CAD dependents. Native ambiguity/failure leaves all committed work unchanged.',
    inputSchema: { ...editSavedSketchInput.shape, expectedRevision: z.number().int().nonnegative() } }, args => invoke('editSavedSketch', args));
  tool('discard_sketch', { description: 'Explicitly discard an unused completed sketch. Dependent features reject.',
    inputSchema: { sketchId: objectId, expectedRevision: z.number().int().nonnegative() } }, args => invoke('discardSketch', args));
  tool('get_object', {
    description: 'Read one scene object, including joint settings and any native skin binding.',
    inputSchema: { id: objectId }, annotations: readOnly,
  }, args => invoke('getObject', args));
  tool('get_hierarchy', {
    description: 'Read a root or entire nested scene hierarchy.',
    inputSchema: { rootId: objectId.optional() }, annotations: readOnly,
  }, args => invoke('getHierarchy', args));
  tool('list_assets', {
    description: 'List image names, dimensions and MIME types without transferring image bytes.',
    inputSchema: {}, annotations: readOnly,
  }, () => invoke('listAssets', {}));
  tool('describe_object', {
    description: 'Get operation availability, blockers and missing arguments for one object.',
    inputSchema: { objectId }, annotations: readOnly,
  }, args => invoke('describeCapabilities', args));
  tool('mesh_preview', {
    description: 'Read canonical editable mesh vertices, edges and faces for an object without modifying it.',
    inputSchema: { objectId, bakeScale: z.boolean().optional() }, annotations: readOnly,
  }, args => invoke('getEditableMeshPreview', args));
  tool('validate_scene', {
    description: 'Report current document validation issues.',
    inputSchema: {}, annotations: readOnly,
  }, () => invoke('validate', {}));
  tool('probe_operation', {
    description: 'Check synchronous arguments on a disposable draft or native structural target/selector/frame preflight. evaluate:true additionally runs applyCadFeature/applyCadBoolean through the real kernel without commit. Replay feasibility is not claimed by structural-only probes; repair tokens not consumed.',
    inputSchema: { operation, args: parameters, evaluate: z.boolean().optional(), requestId: objectId.optional() }, annotations: readOnly,
  }, args => invoke('probeOperation', args));
  tool('run_operation', {
    description: 'Execute one discovered synchronous OR async CAD/solid operation. Use latest expectedRevision; optional requestId enables cancel_operation. No giant project regeneration or arbitrary code. Async preparation stays outside store transactions.',
    inputSchema: { operation, args: parameters, expectedRevision: revision, requestId: objectId.optional() }, annotations: edit,
  }, args => invoke('runOperation', args));
  tool('run_script', {
    description: 'Atomic batch of synchronous batchable:true operations only. Step args can reference earlier results using {$result: index}. Native/solid worker operations are NOT script steps; execute them individually via run_operation.',
    inputSchema: { steps: z.array(z.object({ operation, args: parameters }).strict()).min(1).max(64), expectedRevision: revision },
    annotations: edit,
  }, args => invoke('runScript', args));
  tool('resolve_attachment', {
    description: 'Read an exported-rest-pose connector attachment by stable semantic address.',
    inputSchema: { rootId: objectId, instanceId: objectId, connectorId: objectId, pointId: objectId.optional() },
    annotations: readOnly,
  }, ({ rootId, ...address }) => invoke('resolveAttachment', { rootId, address }));
  tool('preview_joint_pose', {
    description: 'Resolve connectors at a trial joint pose without changing the document.',
    inputSchema: { rootId: objectId, jointId: objectId, value: z.number().finite() }, annotations: readOnly,
  }, args => invoke('previewJointPose', args));
  tool('describe_mechanism', {
    description: 'Read one typed native mechanism, ownership, dependency order, authored controls/actions and solved defaults.',
    inputSchema: { id: objectId }, annotations: readOnly,
  }, args => invoke('describeMechanism', args));
  tool('preview_mechanism_pose', {
    description: 'Solve a complete coherent mechanism pose without changing document revision. Failure reports diagnostics and applies no partial joints.',
    inputSchema: { id: objectId, controls: z.record(z.string(), z.number().finite()).optional(),
      inputPose: z.record(z.string(), z.number().finite()).optional() }, annotations: readOnly,
  }, args => invoke('previewMechanismPose', args));
  tool('validate_mechanism_envelope', {
    description: 'Sample one operating control with all other controls at defaults. Bounded discrete report, not continuous collision certification.',
    inputSchema: { id: objectId, controlId: objectId, min: z.number().finite(), max: z.number().finite(),
      samples: z.number().int().min(2).max(256).optional() }, annotations: readOnly,
  }, args => invoke('validateMechanismEnvelope', args));
  tool('bake_mechanism_action', {
    description: 'Nonmutating adaptive bake report: solved owned channels, finite budgets, tolerances, sample/evaluation counts. No legacy key arrays are rewritten.',
    inputSchema: { id: objectId, actionId: objectId, options: z.object({
      positionTolerance: z.number().finite().min(1e-9).max(1).optional(),
      angleTolerance: z.number().finite().min(1e-9).max(1).optional(),
      closureTolerance: z.number().finite().min(1e-9).max(1).optional(),
      maxSamples: z.number().int().min(2).max(10000).optional(), maxDepth: z.number().int().min(1).max(24).optional(),
      maxEvaluations: z.number().int().min(2).max(100000).optional(),
      maxTimeStep: z.number().finite().min(0.001).max(120).optional(),
    }).strict().optional() }, annotations: readOnly,
  }, args => invoke('bakeMechanismAction', args));
  tool('cancel_operation', {
    description: 'Cancel a running async mutation/export/face extraction by the requestId you supplied. false means no live request; never creates a pre-cancel for future IDs. Returns CANCELLED to the original caller and cannot undo an already committed edit.',
    inputSchema: { requestId: objectId }, annotations: readOnly,
  }, args => invoke('cancelOperation', args));
  tool('get_material', {
    description: 'Read one shared PBR finish: color/roughness/metalness/shading, image IDs and texture repeat/offset/rotation radians. No image bytes.',
    inputSchema: { materialId: objectId }, annotations: readOnly,
  }, args => invoke('getMaterial', args));
  tool('list_materials', {
    description: 'Page shared PBR finish properties without image bytes. Default64, max128; total/nextOffset indicate completeness.',
    inputSchema: { offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(128).optional() }, annotations: readOnly,
  }, args => invoke('listMaterials', args));

  const invokeRuntime = async <T>(work: (rt: StudioRuntime) => Promise<T>,
    failure?: (result: T) => { code: string; error: string } | undefined): Promise<CallToolResult> => {
    try {
      const value = await work(runtime);
      const rejected = failure?.(value);
      if (rejected) return { isError: true, content: [{ type: 'text',
        text: JSON.stringify({ ok: false, ...rejected, result: value }) }] };
      const rev = value && typeof value === 'object' && 'revision' in value && typeof (value as { revision: unknown }).revision === 'number'
        ? (value as { revision: number }).revision
        : undefined;
      return {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ ok: true, ...(rev !== undefined ? { revision: rev } : {}), result: value }) }],
      };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({
          ok: false,
          code: error instanceof Error && error.message === 'STALE_REVISION' ? 'STALE_REVISION' : requestSignals.getStore()?.aborted ? 'CANCELLED' : 'STUDIO_FILE_TOOL_FAILED',
          error: error instanceof Error ? error.message : String(error),
        }) }],
      };
    }
  };

  tool('create_cad_recipe',{description:'Build named native CAD features in order. Numbers are mm. One undo.',inputSchema:{recipe:recipeSchema,expectedRevision:revision,dryRun:z.boolean().optional()},annotations:edit},
   args=>invokeRuntime(rt=>rt.buildRecipe(args.recipe,args.expectedRevision,args.dryRun,requestSignals.getStore())));
  tool('edit_cad_recipe',{description:'Set named inputs, replace a keyed step or append a feature. Regenerates dependent expressions and native history atomically.',inputSchema:{...editRecipe.shape,expectedRevision:revision,dryRun:z.boolean().optional()},annotations:edit},
   ({expectedRevision,dryRun,...input})=>invokeRuntime(rt=>rt.buildRecipe(input,expectedRevision,dryRun,requestSignals.getStore())));
  tool('inspect_cad_recipe',{description:'Read CAD steps and optional stable edge pairs. Use pairs for fillets or chamfers.',inputSchema:{objectId,edges:z.boolean().optional()},annotations:readOnly},
   args=>invokeRuntime(async rt=>{const snap=rt.agentSnapshot();return {revision:snap.revision,recipe:inspectRecipe(snap.project,args.objectId),...(args.edges?{edges:listRecipeEdges(snap.project,args.objectId)}:{})}}));
  tool('studio_session_status', {
    description: 'Report the current headless project, revision, file path and object/bone/clip counts.',
    inputSchema: {}, annotations: readOnly,
  }, () => invokeRuntime(rt => rt.getSessionStatus()));

  tool('new_project', {
    description: 'Reset the active session to a fresh empty or example project.',
    inputSchema: {
      name: z.string().min(1).max(200).optional(),
      template: z.enum(['empty', 'example']).optional(),
      expectedRevision: revision.optional(),
    }, annotations: edit,
  }, args => invokeRuntime(rt => rt.newProject(args)));

  tool('open_project_file', {
    description: 'Read, validate, and migrate an absolute local .moduleproj archive from disk into the active headless session.',
    inputSchema: {
      filePath: z.string().min(1).max(4096),
      expectedRevision: revision.optional(),
    }, annotations: edit,
  }, args => invokeRuntime(rt => rt.openProjectFile(args)));

  tool('save_project_file', {
    description: 'Encode and save the active headless project directly to an absolute local .moduleproj file path on disk.',
    inputSchema: {
      filePath: z.string().min(1).max(4096).optional(),
      allowExportsOverwrite: z.boolean().optional(),
    }, annotations: edit,
  }, args => invokeRuntime(rt => rt.saveProjectFile(args)));

  tool('create_cad_bracket', {
    description: 'Extrude a flat L-shaped bracket in XY with two exact circular bores through Z. All dimensions in meters. Returns objectId and exportRootId.',
    inputSchema: { dimensions: bracketInput, expectedRevision: revision }, annotations: edit,
  }, ({ dimensions, expectedRevision }) => invoke('applyCadFeature', {
    feature: bracketFeature(dimensions), name: 'Drilled L bracket', expectedRevision,
  }));

  const library=createLibrary();
  const plans = new AssemblyPlans(library);
  tool('revise_assembly', {
    description: 'Rebuild a session procedural assembly by replacing library aliases or changing declared variables. Keeps the root, regenerates children. Use dryRun to validate first.',
    inputSchema: {rootId:objectId,expectedRevision:revision,replace:imports.optional(),vars:z.record(z.string(),z.number().finite()).optional(),dryRun:z.boolean().optional()},annotations:edit
  }, async({rootId,expectedRevision,replace,vars,dryRun})=>{
    const state=runtime.agentSnapshot();
    if(state.revision!==expectedRevision)return {isError:true,content:[{type:'text',text:JSON.stringify({ok:false,code:'STALE_REVISION',revision:state.revision})}]};
    try {
      const next=plans.revise(state,rootId,replace??{},vars??{});
      const compiled=library.assembly(next.recipe,next.library);
      if(dryRun)return componentReply(()=>({ok:true,revision:state.revision,result:{parts:compiled.parts.length,joints:compiled.joints.length}}));
      const result=runtime.createAssembly(compiled,next.duration,expectedRevision,undefined,rootId);
      if(result.ok)plans.remember(runtime.agentSnapshot(),rootId,next);
      return {isError:!result.ok,content:[{type:'text',text:JSON.stringify(result)}]};
    }catch(error){return componentReply(()=>{throw error;});}
  });
  tool('inspect_rig_motion',{
    description:'Sample the motion envelope and collisions at all keys plus evenly spaced poses. Conservative for non-box parts. Gaps between samples are unchecked.',
    inputSchema:{recipe:procedural,library:imports.optional(),checks:inspection.optional()},annotations:readOnly
  },async ({recipe,library:definitions,checks})=>componentReply(()=>inspectMotion(library.assembly(recipe,definitions),checks)));
  for(const operation of ['inspect_vehicle','compile_vehicle','validate_maneuver','sweep_vehicle'] as const){
    tool(operation,{
      description:'Inspect or compile a standalone vehicle recipe, or solve bounded planar controls. World clearance unchecked.',
      inputSchema:{recipe:procedural, toleranceM:z.number().positive().optional(),
        initial:z.record(z.string(),z.unknown()).optional(),
        segments:z.array(z.strictObject({dt:z.number().positive().max(120),speedMps:z.number(),gear:z.union([z.literal(1),z.literal(-1)]),steerRad:z.number(),pivotRadS:z.number().optional(),crab:z.boolean().optional(),toolRad:z.number().optional(),goal:z.strictObject({xM:z.number().optional(),zM:z.number().optional(),yawRad:z.number().optional()}).optional()})).max(64).optional()},
      annotations:readOnly
    },async ({recipe,initial,segments,toleranceM})=>componentReply(()=>{
      if(operation==='inspect_vehicle')return inspectVehicle(recipe)
      const p=compileVehicle(recipe)
      if(operation==='compile_vehicle')return p
      if(!segments?.length||segments.reduce((v,c)=>v+c.dt,0)>120)throw Error('Expected up to 120 seconds of controls')
      const state=start(p,initial)
      if(operation==='validate_maneuver')return validateManeuver(p,state,segments)
      const {slices,states,...summary}=sweepVehicle(p,state,segments,toleranceM)
      return {...summary,slices:slices.length,end:states.at(-1)}
    }))
  }
  tool('sample_rig',{
    description:'Sample a normalized pose with optional independent joint overrides. Returns degrees and meters by joint ID. No scene edits.',
    inputSchema:{recipe:procedural,library:imports.optional(),time:instant,values:controls.optional()},annotations:readOnly
  },async ({recipe,library:definitions,time,values})=>componentReply(()=>{
    const controller=new RigController(library.assembly(recipe,definitions),recipe.rig);
    for(const [id,value] of Object.entries(values??{}))controller.setJoint(id,value);
    return controller.sample(time);
  }));
  tool('inspect_assembly_clearance',{
    description:'Check procedural part pairs at normalized poses. Box overlaps are confirmed, other bounds conflicts are possible. No scene changes.',
    inputSchema:{recipe:procedural,library:imports.optional(),checks:checkOptions.optional()},annotations:readOnly
  },async ({recipe,library:definitions,checks})=>componentReply(()=>clearance(library.assembly(recipe,definitions),checks)));
  tool('search_components',{
    description:'Find components by keyword or family. Exact id or detail returns default dimensions. Page using next as offset.',
    inputSchema:searchInput.shape,annotations:readOnly
  },async args=>componentReply(()=>library.search(args)));
  function componentReply(run:()=>unknown):CallToolResult {
    try { return {content:[{type:'text',text:JSON.stringify(run())}]}; }
    catch(e){return {isError:true,content:[{type:'text',text:JSON.stringify({ok:false,code:'COMPONENT_ERROR',error:e instanceof Error?e.message:String(e)})}]};}
  }
  tool('register_component',{
    description:'Register a data-only procedural component for this session. Keep the manifest for reuse.',
    inputSchema:{definition:manifest},annotations:edit
  },async ({definition})=>componentReply(()=>library.register(definition)));
  tool('export_component',{
    description:'Return a portable custom component definition for registration in another session.',
    inputSchema:{id:componentRequest.shape.id,version:componentRequest.shape.version},annotations:readOnly
  },async ({id,version})=>componentReply(()=>library.export(id,version)));
  tool('create_component',{
    description:'Build one editable library component by id. Meters and degrees. dryRun checks dimensions without changing the scene.',
    inputSchema:{...componentRequest.shape,expectedRevision:revision,parentId:objectId.optional(),duration:z.number().min(.1).max(120).default(4),dryRun:z.boolean().optional()},annotations:edit
  },async({id,version,args,expectedRevision,parentId,duration,dryRun})=>{
    try{
      const current=runtime.agentSnapshot().revision;
      if(current!==expectedRevision)throw Error('STALE_REVISION');
      const model=library.compile({id,version,args});
      const result=dryRun?{ok:true,revision:current,result:{parts:model.parts.length,joints:model.joints.length}}:runtime.createAssembly(model,duration,expectedRevision,parentId);
      return {isError:!result.ok,content:[{type:'text',text:JSON.stringify(result)}]};
    }catch(e){const error=e instanceof Error?e.message:String(e);
      return {isError:true,content:[{type:'text',text:JSON.stringify({ok:false,code:error==='STALE_REVISION'?error:'COMPONENT_ERROR',error})}]};
    }
  });
  tool('create_procedural_assembly', {
    description: 'Compile named nodes into one editable assembly. Meters, degrees, scalar variables and arithmetic. Set dryRun for validated counts without writing.',
    inputSchema: { recipe: procedural, library:imports.optional(), expectedRevision: revision, parentId: objectId.optional(),
      duration: z.number().min(0.1).max(120).default(4), dryRun: z.boolean().optional() }, annotations: edit,
  }, async ({ recipe, library:definitions, expectedRevision, duration, parentId, dryRun }) => {
    try {
      const compiled = library.assembly(recipe,definitions);
      const counts = { parts: compiled.parts.length, joints: compiled.joints.length, groups: compiled.groups?.length ?? 0 };
      const current = runtime.agentSnapshot().revision;
      if (expectedRevision !== current) return { isError: true, content: [{ type: 'text', text: JSON.stringify({
        ok: false, code: 'STALE_REVISION', revision: current, error: 'Inspect the current revision.' }) }] };
      const result = dryRun ? { ok: true, revision: current, result: counts } :
        runtime.createAssembly(compiled, duration, expectedRevision, parentId);
      if (!dryRun && result.ok && "rootId" in result.result) plans.remember(runtime.agentSnapshot(), result.result.rootId,{recipe,library:definitions??{},duration});
      return { isError: !result.ok, content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false,
        code: 'PROCEDURAL_ERROR', error: error instanceof Error ? error.message : String(error) }) }] };
    }
  });
  tool('create_mechanical_assembly', {
    description: 'Create a custom assembly with parts and keyframed joints, a hinged case, linear slide, hydraulic cylinder (+Y), wheel (+Z axle), or solver-linked hydraulic-lift. Meters and degrees. Presets reach full travel at half duration then return. Custom joint times are fractions of duration. The lift returns mechanismId, lift control (0..1), follower joint IDs and cycle action info.',
    inputSchema: {
      recipe: mechanicalRecipe, expectedRevision: revision, parentId: objectId.optional(),
      duration: z.number().min(0.1).max(120).default(4),
    }, annotations: edit,
  }, async ({ recipe, duration, expectedRevision, parentId }) => {
    try {
      const result = runtime.createAssembly(recipe, duration, expectedRevision, parentId);
      return { isError: !result.ok, content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({
        ok: false, code: 'ASSEMBLY_ERROR', error: error instanceof Error ? error.message : String(error),
      }) }] };
    }
  });

  tool('list_vegetation_species', {
    description: 'List tree profiles with mature height in metres and normalized crown dimensions.',
    inputSchema: {}, annotations: readOnly,
  }, () => invokeRuntime(async () => profiles));

  tool('plan_vegetation', {
    description: 'Count tree GLBs and triangles by detail level without changing the scene or writing files.',
    inputSchema: { recipe: treeRecipe }, annotations: readOnly,
  }, ({ recipe }) => invokeRuntime(async () => planVegetation(recipe)));

  tool('generate_vegetation', {
    description: 'Bake seeded trees as validated GLB variants with LOD and PNG sheets in a NEW absolute directory. Leaves the current project untouched.',
    inputSchema: { recipe: treeRecipe, outputPath: z.string().min(1).max(4096) },
    annotations: { destructiveHint: false, readOnlyHint: false },
  }, ({ recipe, outputPath }) => invokeRuntime(() => generateVegetation(recipe, outputPath, recipe.species, true, requestSignals.getStore())));

  tool('render_preview', {
    description: 'CPU PNG of the exportable rest pose or a joint clip at time in seconds. Sheet: iso/front above right/top. Returns an inline image; optionally writes an absolute PNG path. Specify rootId for multiple roots.',
    inputSchema: {
      rootId: objectId.optional(), outputPath: z.string().min(1).max(4096).optional(),
      view: z.enum(previewViews).optional(), size: z.number().int().min(128).max(1024).multipleOf(2).optional(),
      transparent: z.boolean().optional().describe('Transparent PNG background with antialiased edges.'),
      shading: z.enum(['smooth', 'flat']).optional().describe('Smooth vertex lighting by default; flat restores faceted inspection.'),
      shadows: z.boolean().optional().describe('Soft cast shadows. On by default for smooth, off for flat. Only opaque isometric views include a floor shadow.'),
      jointAnimation: z.strictObject({ name: z.string().min(1), time: z.number().nonnegative() }).optional(),
      mechanismPose: z.strictObject({
        id: objectId, controls: z.record(z.string(), z.number().finite()),
      }).optional().describe('Solve a linked pose without changing the project. Alternative to jointAnimation.'),
    }, annotations: edit,
  }, async args => {
    const images: CallToolResult['content'] = [];
    const response = await invokeRuntime(async rt => {
      const { png, metadata } = await rt.preview(args);
      images.push({ type: 'image', mimeType: 'image/png', data: png.toString('base64') });
      return metadata;
    });
    return { ...response, content: [...response.content, ...images] };
  });

  tool('render_inspection',{
    description:'New PNG sheet or offline HTML viewer from a rigid GLB or binary STL. Optional named parts, camera views, explosion, section in meters, QA highlights or before file. Absolute paths.',
    inputSchema:inspectionInput.shape,annotations:edit
  },args=>invokeRuntime(()=>inspectVisual(args)));
  tool('export_game_asset',{
    description:'Export rigid texture-free GLB or binary STL to a new absolute directory. Foundry Vale LODs, collision boxes, footprint and sockets in meters. Returns manifest path.',
    inputSchema:gameInput.shape,annotations:edit
  },args=>invokeRuntime(()=>exportGameAsset(args)));
  tool('inspect_model_file',{
    description:'Check rigid texture-free GLB or binary STL geometry. Units in meters. Optional dimensions, connection, collision, alignment, motion and printing. Review is advisory.',
    inputSchema:{filePath:z.string().min(1).max(4096),checks:qualityChecks.optional()},annotations:readOnly
  },args=>invokeRuntime(()=>inspectFile(args.filePath,args.checks)));
  tool('repair_stl_copy',{
    description:'Correct binary STL facet normals and remove redundant facets in a new validated file. Never overwrites.',
    inputSchema:{filePath:z.string().min(1).max(4096),outputPath:z.string().min(1).max(4096)},annotations:edit
  },args=>invokeRuntime(()=>fixFile(args.filePath,qualityPath(args.outputPath,'.stl'))));
  tool('assess_model_quality', {
    description: 'Measure an in-memory GLB against rest dimensions, CAD sampling, triangles, bytes, draw calls and warnings. Inspect passed and failures. Does not write files.',
    inputSchema: { rootId: objectId, targets: qualityTargets }, annotations: readOnly,
  }, args => invokeRuntime(rt => rt.modelQuality(args.rootId, args.targets)));
  tool('refine_model_quality', {
    description: 'Try native GLB, rigid batching and CAD resampling without changing the project. Write only a passing GLB. Set maxCadDetail to bound coarsening. No runtime sidecar.',
    inputSchema: { rootId: objectId, targets: qualityTargets, outputPath: z.string().min(1).max(4096) }, annotations: edit,
  }, args => invokeRuntime(rt => rt.modelQuality(args.rootId, args.targets, args.outputPath),
    result => result.passed ? undefined : { code: 'QUALITY_TARGETS_UNMET', error: 'No passing GLB; output untouched.' }));

  tool('export_glb_file', {
    description: 'Export a module/assembly rootId as standard glTF 2.0 .glb (and .mechanism.json when runtimeRig:true) directly to an absolute local path, run Khronos gltf-validator, and return measured costs + validation report.',
    inputSchema: {
      rootId: objectId,
      outputPath: z.string().min(1).max(4096),
      options: exportOptions,
      vehicleMotion: z.boolean().optional(),
      runtimeRig: z.boolean().optional(),
      allowExportsOverwrite: z.boolean().optional(),
    }, annotations: edit,
  }, args => invokeRuntime(rt => rt.exportGlbFile(args.vehicleMotion ? {...args, vehicle:compileVehicle(plans.current(rt.agentSnapshot(),args.rootId).recipe)} : args)));

  tool('export_stl_file', {
    description: 'Export a module/assembly rootId as binary .stl (millimeters, +Y up, baked rest/skin pose) directly to an absolute local path on disk.',
    inputSchema: {
      rootId: objectId,
      outputPath: z.string().min(1).max(4096),
      allowExportsOverwrite: z.boolean().optional(),
    }, annotations: edit,
  }, args => invokeRuntime(rt => rt.exportStlFile(args)));

  tool('validate_glb_file', {
    description: 'Validate an absolute local .glb file on disk with Khronos gltf-validator and inspect skins, joint names, vertex attributes (JOINTS_0, WEIGHTS_0, COLOR_0), and animation clip extras.',
    inputSchema: { filePath: z.string().min(1).max(4096) }, annotations: readOnly,
  }, args => invokeRuntime(rt => rt.validateGlbFile(args)));

  // --- First-Class Skinned Character Authoring Tools ---
  const vec3Tuple = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
  const quatTuple = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]);

  tool('create_humanoid_character', {
    description: 'Create a 24-bone crowd biped skeleton (+Y up, +Z front, feet at Y=0, with attach-hand-l/r and attach-head sockets) inside a new or existing module/assembly container in one atomic Undo step.',
    inputSchema: {
      containerId: objectId.optional(),
      name: z.string().min(1).max(100).optional(),
      expectedRevision: revision,
    }, annotations: edit,
  }, async ({ containerId, name, expectedRevision }) => {
    if (containerId) {
      const steps: { operation: string; args: Record<string, unknown> }[] = [];
      if (name) steps.push({ operation: 'renameObject', args: { id: containerId, name } });
      steps.push({ operation: 'createHumanoidSkeleton', args: { containerId } });
      const res = await request('runScript', { steps, expectedRevision }, requestSignals.getStore());
      if (!res.ok) return { isError: true, content: [{ type: 'text', text: JSON.stringify(res) }] };
      const results = (res.result as { results: unknown[] }).results;
      const skel = results.at(-1) as { rootBoneId: string; bonesByName: Record<string, string> };
      return {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ ok: true, revision: res.revision, result: { containerId, ...skel } }) }],
      };
    }
    const steps: { operation: string; args: Record<string, unknown> }[] = [
      { operation: 'addContainer', args: { kind: 'module' } },
      ...(name ? [{ operation: 'renameObject', args: { id: { $result: 0 }, name } }] : []),
      { operation: 'createHumanoidSkeleton', args: { containerId: { $result: 0 } } },
    ];
    const res = await request('runScript', { steps, expectedRevision }, requestSignals.getStore());
    if (!res.ok) return { isError: true, content: [{ type: 'text', text: JSON.stringify(res) }] };
    const results = (res.result as { results: unknown[] }).results;
    const newContainerId = results[0] as string;
    const skel = results.at(-1) as { rootBoneId: string; bonesByName: Record<string, string> };
    return {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, revision: res.revision, result: { containerId: newContainerId, ...skel } }) }],
    };
  });

  tool('add_character_bone', {
    description: 'Add a named 3-DOF bone (or attachment leaf socket) under a container or parent bone. Automatically rebinds any character meshes already bound to that skeleton.',
    inputSchema: {
      parentId: objectId,
      name: z.string().min(1).max(100),
      position: vec3Tuple.optional(),
      rotation: quatTuple.optional(),
      scale: vec3Tuple.optional(),
      attachment: z.boolean().optional(),
      expectedRevision: revision,
    }, annotations: edit,
  }, async ({ parentId, name, position, rotation, scale, attachment, expectedRevision }) => {
    let skeletonRootId: string | undefined;
    let cursor: string | null = parentId;
    while (cursor) {
      const objRes = await request('getObject', { id: cursor }, requestSignals.getStore());
      if (!objRes.ok) break;
      const obj = objRes.result as SceneObject;
      if (obj.kind !== 'bone') break;
      skeletonRootId = obj.id;
      cursor = obj.parentId;
    }
    const boundMeshIds: string[] = [];
    if (skeletonRootId) {
      const meshesRes = await request('listObjects', { kind: 'mesh' }, requestSignals.getStore());
      if (meshesRes.ok && Array.isArray(meshesRes.result)) {
        for (const m of meshesRes.result as SceneObject[]) {
          if (m.skin?.skeletonRootId === skeletonRootId) boundMeshIds.push(m.id);
        }
      }
    }
    const steps: { operation: string; args: Record<string, unknown> }[] = [
      {
        operation: 'createBone',
        args: {
          parentId,
          name,
          ...(position ? { position } : {}),
          ...(rotation ? { rotation } : {}),
          ...(scale ? { scale } : {}),
          ...(attachment !== undefined ? { attachment } : {}),
        },
      },
      ...boundMeshIds.map(id => ({ operation: 'rebindSkin', args: { objectId: id } })),
    ];
    const res = await request('runScript', { steps, expectedRevision }, requestSignals.getStore());
    if (!res.ok) return { isError: true, content: [{ type: 'text', text: JSON.stringify(res) }] };
    const boneId = (res.result as { results: unknown[] }).results[0] as string;
    return {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({
        ok: true,
        revision: res.revision,
        result: { boneId, reboundMeshCount: boundMeshIds.length },
      }) }],
    };
  });

  const bonePoseValue = z.object({
    position: vec3Tuple.optional(),
    rotation: quatTuple.optional(),
    scale: vec3Tuple.optional(),
  }).strict();

  tool('pose_character_bones', {
    description: 'Pose one or more bones (action:"pose"), reset a single bone ("reset-bone"), reset a whole skeleton ("reset-skeleton"), or bake posed TRS into rest transforms and rebind bound meshes ("apply-as-rest").',
    inputSchema: {
      action: z.enum(['pose', 'reset-bone', 'reset-skeleton', 'apply-as-rest']),
      poses: z.record(z.string(), bonePoseValue).optional(),
      boneId: objectId.optional(),
      skeletonRootId: objectId.optional(),
      expectedRevision: revision,
    }, annotations: edit,
  }, async ({ action, poses, boneId, skeletonRootId, expectedRevision }) => {
    const steps: { operation: string; args: Record<string, unknown> }[] = [];
    if (action === 'pose') {
      const entries = Object.entries(poses ?? {});
      if (!entries.length) {
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', error: 'Supply poses map when action is "pose".' }) }] };
      }
      for (const [id, pose] of entries) {
        steps.push({ operation: 'setBonePose', args: { boneId: id, pose } });
      }
    } else if (action === 'reset-bone') {
      if (!boneId) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', error: 'boneId is required for reset-bone.' }) }] };
      steps.push({ operation: 'clearBonePose', args: { boneId } });
    } else if (action === 'reset-skeleton') {
      if (!skeletonRootId) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', error: 'skeletonRootId is required for reset-skeleton.' }) }] };
      steps.push({ operation: 'resetSkeletonPose', args: { skeletonRootId } });
    } else {
      if (!skeletonRootId) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', error: 'skeletonRootId is required for apply-as-rest.' }) }] };
      steps.push({ operation: 'applySkeletonPoseAsRest', args: { skeletonRootId } });
      const meshesRes = await request('listObjects', { kind: 'mesh' }, requestSignals.getStore());
      if (meshesRes.ok && Array.isArray(meshesRes.result)) {
        for (const m of meshesRes.result as SceneObject[]) {
          if (m.skin?.skeletonRootId === skeletonRootId) {
            steps.push({ operation: 'rebindSkin', args: { objectId: m.id } });
          }
        }
      }
    }
    return invoke('runScript', { steps, expectedRevision });
  });

  tool('bind_character_skin', {
    description: 'Bind one or more character meshes (e.g. main body + -lod1/-lod2) to skeletonRootId with automatic proximity weights. Converts primitive meshes to editable automatically unless autoConvertToEditable is false.',
    inputSchema: {
      meshIds: z.array(objectId).min(1).max(32),
      skeletonRootId: objectId,
      autoConvertToEditable: z.boolean().optional(),
      expectedRevision: revision,
    }, annotations: edit,
  }, async ({ meshIds, skeletonRootId, autoConvertToEditable = true, expectedRevision }) => {
    const steps: { operation: string; args: Record<string, unknown> }[] = [];
    for (const id of meshIds) {
      if (autoConvertToEditable) {
        const probe = await request('probeOperation', { operation: 'convertToEditable', args: { objectId: id } }, requestSignals.getStore());
        if (probe.ok && (probe.result as { available?: boolean })?.available === true) {
          steps.push({ operation: 'convertToEditable', args: { objectId: id } });
        }
      }
      steps.push({ operation: 'bindCharacterSkin', args: { objectId: id, skeletonRootId } });
    }
    return invoke('runScript', { steps, expectedRevision });
  });

  const vertexInfluenceInput = z.object({
    jointId: objectId,
    weight: z.number().finite().min(0).max(1),
  }).strict();

  tool('edit_character_weights', {
    description: 'Modify bound mesh skin weights: action "auto" (falloff), "paint" (radial add/subtract/smooth brush), "limit" (1..4 influences), "prune" (threshold), "mirror" (l-to-r / r-to-l), or "vertex" (exact canonical vertex weights).',
    inputSchema: {
      meshId: objectId,
      action: z.enum(['auto', 'paint', 'limit', 'prune', 'mirror', 'vertex']),
      falloff: z.number().finite().min(0.1).max(16).optional(),
      boneId: objectId.optional(),
      brushMode: z.enum(['add', 'subtract', 'smooth']).optional(),
      centerWorld: vec3Tuple.optional(),
      radiusMeters: z.number().finite().positive().optional(),
      strength: z.number().finite().min(0.001).max(1).optional(),
      maxInfluences: z.number().int().min(1).max(4).optional(),
      threshold: z.number().finite().min(0.0001).max(0.99).optional(),
      mirrorDirection: z.enum(['l-to-r', 'r-to-l']).optional(),
      vertexId: objectId.optional(),
      influences: z.array(vertexInfluenceInput).min(1).max(4).optional(),
      expectedRevision: revision,
    }, annotations: edit,
  }, ({ meshId, action, expectedRevision, ...rest }) => {
    switch (action) {
      case 'auto':
        return invoke('runOperation', {
          operation: 'autoWeightSkin',
          args: { objectId: meshId, ...(rest.falloff !== undefined ? { falloff: rest.falloff } : {}) },
          expectedRevision,
        });
      case 'paint':
        return invoke('runOperation', {
          operation: 'paintSkinWeights',
          args: {
            objectId: meshId,
            boneId: rest.boneId,
            mode: rest.brushMode ?? 'add',
            centerWorld: rest.centerWorld,
            radiusMeters: rest.radiusMeters ?? 0.1,
            strength: rest.strength ?? 0.5,
          },
          expectedRevision,
        });
      case 'limit':
        return invoke('runOperation', {
          operation: 'limitSkinInfluences',
          args: { objectId: meshId, maxInfluences: rest.maxInfluences ?? 4 },
          expectedRevision,
        });
      case 'prune':
        return invoke('runOperation', {
          operation: 'pruneSkinWeights',
          args: { objectId: meshId, threshold: rest.threshold ?? 0.02 },
          expectedRevision,
        });
      case 'mirror':
        return invoke('runOperation', {
          operation: 'mirrorSkinWeights',
          args: { objectId: meshId, ...(rest.mirrorDirection ? { direction: rest.mirrorDirection } : {}) },
          expectedRevision,
        });
      case 'vertex':
        return invoke('runOperation', {
          operation: 'setSkinVertexWeights',
          args: { objectId: meshId, vertexId: rest.vertexId, influences: rest.influences },
          expectedRevision,
        });
    }
  });

  tool('set_mesh_tint_region', {
    description: 'Assign or clear crowd recolouring tint mask region (COLOR_0) on specific faceIds or allFaces of an editable mesh (including bound meshes).',
    inputSchema: {
      meshId: objectId,
      faceIds: z.array(objectId).min(1).optional(),
      allFaces: z.boolean().optional(),
      region: z.enum(['skin', 'top', 'trousers', 'hi-vis', 'hair']).nullable().optional(),
      expectedRevision: revision,
    }, annotations: edit,
  }, async ({ meshId, faceIds, allFaces, region, expectedRevision }) => {
    let targets = faceIds;
    if (!targets && allFaces) {
      const preview = await request('getEditableMeshPreview', { objectId: meshId }, requestSignals.getStore());
      if (!preview.ok) return { isError: true, content: [{ type: 'text', text: JSON.stringify(preview) }] };
      const previewResult = preview.result as { source?: { faces: { id: string }[] }; faces?: { id: string }[] };
      const faces = previewResult.source?.faces ?? previewResult.faces ?? [];
      targets = faces.map(f => f.id);
    }
    if (!targets?.length) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', error: 'Supply faceIds or set allFaces: true.' }) }],
      };
    }
    return invoke('runOperation', {
      operation: 'setMeshFaceTintRegion',
      args: {
        objectId: meshId,
        faceIds: targets,
        ...(region && TINT_REGIONS.includes(region) ? { region } : {}),
      },
      expectedRevision,
    });
  });

  const vec3KeySchema = z.object({ time: z.number().finite().nonnegative(), value: vec3Tuple }).strict();
  const quatKeySchema = z.object({ time: z.number().finite().nonnegative(), value: quatTuple }).strict();
  const boneTrackInput = z.object({
    translation: z.array(vec3KeySchema).min(1).optional(),
    rotation: z.array(quatKeySchema).min(1).optional(),
    scale: z.array(vec3KeySchema).min(1).optional(),
  }).strict();

  tool('upsert_character_clip', {
    description: 'Create or update a TRS character animation clip (lower-case hyphenated name, e.g. idle, walk, carry-walk, shovel, hammer, wave) with loop and strideMeters metadata. Set syncLoopSeam:true to automatically copy keyframe 0 onto duration for seamless looping.',
    inputSchema: {
      clipId: objectId.optional(),
      name: z.string().min(1).max(100),
      skeletonRootId: objectId,
      duration: z.number().finite().min(0.05).max(120),
      loop: z.boolean(),
      strideMeters: z.number().finite().nonnegative(),
      syncLoopSeam: z.boolean().optional(),
      tracks: z.record(z.string(), boneTrackInput),
      expectedRevision: revision,
    }, annotations: edit,
  }, ({ clipId, name, skeletonRootId, duration, loop, strideMeters, syncLoopSeam, tracks, expectedRevision }) => {
    let candidate: CharacterClip = {
      id: clipId ?? 'pending',
      name,
      skeletonRootId,
      duration,
      loop,
      strideMeters,
      tracks,
    };
    if (loop && syncLoopSeam) {
      candidate = syncLoopEndpoints(candidate);
    }
    const { id: _ignored, ...withoutId } = candidate;
    return invoke('runOperation', {
      operation: 'upsertCharacterClip',
      args: { clip: { ...(clipId ? { id: clipId } : {}), ...withoutId } },
      expectedRevision,
    });
  });

  tool('delete_character_clip', {
    description: 'Delete a character animation clip by clipId.',
    inputSchema: { clipId: objectId, expectedRevision: revision }, annotations: edit,
  }, ({ clipId, expectedRevision }) =>
    invoke('runOperation', { operation: 'deleteCharacterClip', args: { clipId }, expectedRevision }),
  );

  if (profile === 'agent') gateway.register(server);
  return server;
}
