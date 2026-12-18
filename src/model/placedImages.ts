import { Matrix4, Quaternion, Vector3 } from 'three';
import { createMaterial, createObject, insertObject, newId, unlockedObjectById } from './helpers';
import { decomposePlacement, worldMatrix } from './transforms';
import { evaluateEditingSource } from '../geometry/editing';
import { sourceGraphIds } from './source-usage';
import { fingerprint } from '../solid/source';
import type { FaceSketchSnapshot } from './faceSketch';
import type { GeometrySource, Project, PrimitiveSource, SceneObject } from './types';
import { canvasCalibrationInput, imageLabelInput, imagePlacementInput, referenceCanvasInput,
  type ImageLabel, type ImagePlacement, type ReferenceCanvas } from './placedImagesSchema';

export function imagePlaneMatrix(placement: ImagePlacement): Matrix4 {
  const { plane } = imagePlacementInput.parse(placement);
  const x = new Vector3(...plane.x), y = new Vector3(...plane.y), normal = x.clone().cross(y);
  return new Matrix4().makeBasis(x, y, normal).setPosition(new Vector3(...plane.origin).addScaledVector(normal, placement.normalOffset));
}
export function imageSourceFingerprint(project: Pick<Project, 'geometrySourcesById'>, sourceId: string): string {
  return fingerprint([...sourceGraphIds(project, sourceId)].map(id => project.geometrySourcesById[id]));
}
export function imageWorldMatrix(project: Project, placement: ImagePlacement): Matrix4 {
  const owner = placement.ownerId ? worldMatrix(project, placement.ownerId) : new Matrix4();
  return owner.multiply(imagePlaneMatrix(placement));
}
export function reframeImagePlacement(project: Project, placement: ImagePlacement, ownerId: string | null, previousProject = project): ImagePlacement {
  const previous = placement.ownerId ? worldMatrix(previousProject, placement.ownerId) : new Matrix4();
  const inverse = ownerId ? worldMatrix(project, ownerId).invert() : new Matrix4();
  const local = decomposePlacement(inverse.clone().multiply(imageWorldMatrix(previousProject, placement)), 'mesh');
  const rotation = new Quaternion(...local.rotation), x = new Vector3(1, 0, 0).applyQuaternion(rotation), y = new Vector3(0, 1, 0).applyQuaternion(rotation);
  const normalOffset = placement.normalOffset * local.scale[2];
  return imagePlacementInput.parse({ ...placement, ownerId, normalOffset,
    plane: { origin: new Vector3(...local.position).addScaledVector(x.clone().cross(y), -normalOffset).toArray(), x: x.toArray(), y: y.toArray() },
    size: [placement.size[0] * local.scale[0], placement.size[1] * local.scale[1]],
    ...(placement.faceReference ? { faceReference: { ...placement.faceReference,
      relativeMatrix: inverse.multiply(previous).multiply(new Matrix4().fromArray(placement.faceReference.relativeMatrix)).elements } } : {}),
  });
}
export function imageReferenceStatus(project: Project, placement: ImagePlacement): string | undefined {
  const reference = placement.faceReference;
  if (!reference) return undefined;
  const object = project.objectsById[reference.objectId];
  if (placement.ownerId && !project.objectsById[placement.ownerId]) return 'The original image frame was removed. Geometry retains its snapshot placement; detach the old face reference.';
  if (!object || object.sourceId !== reference.sourceId) return 'Source face changed or was removed. Placement is a retained snapshot; reselect the face or detach its reference explicitly.';
  if (imageSourceFingerprint(project, reference.sourceId) !== reference.sourceFingerprint)
    return 'Source geometry changed. Placement is a retained snapshot; reattach the current face or detach its reference explicitly.';
  const source = project.geometrySourcesById[reference.sourceId];
  const faces = source.type === 'cad' ? source.display.faces : evaluateEditingSource(source.id, project.geometrySourcesById).faces;
  if (reference.faceIds.some(id => !faces.some(face => face.id === id)))
    return 'Source face identities changed. The plane retains its snapshot placement; reselect the face explicitly.';
  const inverse = placement.ownerId ? worldMatrix(project, placement.ownerId).invert() : new Matrix4();
  const matrix = inverse.multiply(worldMatrix(project, object.id));
  if (matrix.elements.some((value, i) => Math.abs(value - reference.relativeMatrix[i]) > 1e-9))
    return 'Source placement changed relative to this image frame. Reattach explicitly or keep the detached snapshot.';
  return undefined;
}
export function imagePlacementFromFace(project: Project, snapshot: FaceSketchSnapshot,
  ownerId: string | null, previous: ImagePlacement): ImagePlacement {
  if (project.objectsById[snapshot.objectId]?.sourceId !== snapshot.sourceId) throw new Error('The face source changed. Select the current face again.');
  if (imageSourceFingerprint(project, snapshot.sourceId) !== snapshot.sourceFingerprint ||
      worldMatrix(project, snapshot.objectId).elements.some((value, i) => Math.abs(value - snapshot.sourceWorldMatrix[i]) > 1e-9))
    throw new Error('The face geometry or placement changed after capture. Select the current face again.');
  const inverse = ownerId ? worldMatrix(project, ownerId).invert() : new Matrix4();
  const { plane } = snapshot.sketch;
  const x = new Vector3(...plane.x).transformDirection(inverse), y = new Vector3(...plane.y).transformDirection(inverse);
  return imagePlacementInput.parse({ ...previous, ownerId, plane: {
    origin: new Vector3(...plane.origin).applyMatrix4(inverse).toArray(), x: x.toArray(), y: y.toArray(),
  }, faceReference: { objectId: snapshot.objectId, sourceId: snapshot.sourceId, sourceFingerprint: imageSourceFingerprint(project, snapshot.sourceId), faceIds: snapshot.faceIds,
    relativeMatrix: inverse.clone().multiply(worldMatrix(project, snapshot.objectId)).elements } });
}
function writablePlacement(project: Project, placement: ImagePlacement) {
  imagePlacementInput.parse(placement);
  if (placement.ownerId) unlockedObjectById(project, placement.ownerId);
  imageWorldMatrix(project, placement);
}
export function isImagePlane(source: GeometrySource | undefined): source is PrimitiveSource {
  return source?.type === 'primitive' && source.primitive === 'plane';
}

export function authoredImagePlacement(object: SceneObject, source: GeometrySource | undefined, placement: ImagePlacement): ImagePlacement {
  const q = new Quaternion(...object.transform.rotation);
  const x = new Vector3(1, 0, 0).applyQuaternion(q), y = new Vector3(0, 1, 0).applyQuaternion(q);
  return { ...placement, ownerId: object.parentId,
    plane: { x: x.toArray(), y: y.toArray(), origin: new Vector3(...object.transform.position)
      .addScaledVector(x.clone().cross(y), -placement.normalOffset).toArray() },
    size: isImagePlane(source) ? [source.dimensions[0], source.dimensions[1]] : placement.size };
}

export function imageLabelTransform(placement: ImagePlacement, scale: SceneObject['transform']['scale'] = [1, 1, 1]): SceneObject['transform'] {
  const matrix = imagePlaneMatrix(placement);
  return { position: new Vector3().setFromMatrixPosition(matrix).toArray(),
    rotation: new Quaternion().setFromRotationMatrix(matrix).toArray(), scale };
}
export function canvasPoint(project: Project, canvas: ReferenceCanvas, uv: [number, number]): Vector3 {
  return new Vector3((uv[0] - .5) * canvas.placement.size[0], (.5 - uv[1]) * canvas.placement.size[1], 0)
    .applyMatrix4(imageWorldMatrix(project, canvas.placement));
}
export function calibratedCanvas(project: Project, canvas: ReferenceCanvas,
  input: ReferenceCanvas['calibration']): ReferenceCanvas {
  const calibration = canvasCalibrationInput.parse(input);
  const measured = canvasPoint(project, canvas, calibration.a).distanceTo(canvasPoint(project, canvas, calibration.b));
  if (!Number.isFinite(measured) || measured < 1e-9) throw new Error('Calibration needs two distinct image points.');
  const scale = calibration.distance / measured;
  return referenceCanvasInput.parse({ ...canvas, calibration, placement: {
    ...canvas.placement, size: canvas.placement.size.map(value => value * scale),
  } });
}
export function setReferenceCanvas(project: Project, input: ReferenceCanvas): string {
  const canvas = referenceCanvasInput.parse(input);
  writablePlacement(project, canvas.placement);
  const previous = project.referenceCanvasesById?.[canvas.id];
  if (previous?.placement.ownerId) unlockedObjectById(project, previous.placement.ownerId);
  if (!project.assetsById[canvas.assetId]) throw new Error('Reference canvas image is missing. Import a PNG/JPEG first.');
  if (!previous && Object.keys(project.referenceCanvasesById ?? {}).length >= 128) throw new Error('Project supports at most 128 reference canvases.');
  (project.referenceCanvasesById ??= {})[canvas.id] = canvas;
  return canvas.id;
}
export function calibrateReferenceCanvas(project: Project, canvasId: string, calibration: NonNullable<ReferenceCanvas['calibration']>): void {
  const canvas = project.referenceCanvasesById?.[canvasId];
  if (!canvas) throw new Error('Reference canvas no longer exists.');
  setReferenceCanvas(project, calibratedCanvas(project, canvas, calibration));
}
export function removeReferenceCanvas(project: Project, canvasId: string): void {
  const canvas = project.referenceCanvasesById?.[canvasId];
  if (!canvas) throw new Error('Reference canvas no longer exists.');
  if (canvas.placement.ownerId) unlockedObjectById(project, canvas.placement.ownerId);
  delete project.referenceCanvasesById![canvasId];
}
export function createImageLabel(project: Project, assetId: string, input: ImageLabel): string {
  const label = imageLabelInput.parse(input), { placement } = label;
  writablePlacement(project, placement);
  const parent = placement.ownerId ? project.objectsById[placement.ownerId] : undefined;
  if (parent?.kind === 'mesh') throw new Error('Labels need a component/assembly frame; mesh bodies cannot parent geometry. Pick a face into that frame.');
  if (!project.assetsById[assetId]) throw new Error('Label image is missing. Import a PNG/JPEG first.');
  const object = createObject('mesh', label.kind === 'text-label' ? `Label - ${label.text ?? 'Text'}` : 'Image decal', placement.ownerId);
  object.transform = imageLabelTransform(placement);
  object.imagePlacement = label;
  const material = createMaterial('Image label', '#ffffff', 0);
  material.baseColorAssetId = assetId; material.roughness = .8; material.alphaMode = 'blend';
  project.materialsById[material.id] = material; object.materialId = material.id;
  const sourceId = newId();
  project.geometrySourcesById[sourceId] = { id: sourceId, type: 'primitive', primitive: 'plane', dimensions: [...placement.size, .0001] };
  object.sourceId = sourceId; insertObject(project, object);
  return object.id;
}
export function validatePlacedImages(project: Pick<Project, 'objectsById' | 'assetsById'>, input: unknown): void {
  if (input === undefined) return;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 128)
    throw new Error('Reference canvases require a bounded object map (max 128).');
  for (const [key, value] of Object.entries(input)) {
    const canvas = referenceCanvasInput.parse(value);
    if (canvas.id !== key || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Canvas map IDs must match safe identities.');
    if (!project.assetsById[canvas.assetId]) throw new Error('Canvas references a missing image.');
    if (canvas.placement.ownerId && !project.objectsById[canvas.placement.ownerId]) throw new Error('Canvas placement frame is missing.');
    if (canvas.calibration && canvas.calibration.a.every((v, i) => v === canvas.calibration!.b[i])) throw new Error('Calibration points must be distinct.');
  }
}
