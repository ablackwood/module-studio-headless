import type { EditableMeshSource, GeometrySource, Vec3 } from '../model/types';
import { cross, dot, edgeKey, LIMITS, project, sub } from '../topology/geometry';
import { analyze } from '../topology/validation';

/**
 * Deliberately smaller than arbitrary-mesh CSG: every plane is an exact operand
 * bound, never a voxel approximation. Output also obeys the editable mesh limits.
 */
export const SOLID_LIMITS = Object.freeze({
  depth: 16,
  nodes: 63,
  cells: 32768,
  faces: 256,
  vertices: LIMITS.vertices,
  edges: LIMITS.edges,
  coordinate: 1000,
  minimumDimension: 1e-6,
  maximumDimension: 1e6,
  planeToleranceMultiplier: 8,
});

type Box = { kind: 'box'; min: Vec3; max: Vec3 };
type Operation = {
  kind: 'union' | 'subtract'; base: Node; cutter: Node; material?: string;
};
type Node = (Box | Operation) & { occupied?: Uint8Array };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= LIMITS.idLength;
function fail(message: string): never { throw new Error(`Box boolean: ${message}`); }
function vector(value: unknown, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 ||
      value.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
    fail(`${label} requires three finite numbers.`);
  }
  return [value[0], value[1], value[2]];
}

/**
 * Evaluate in the base source's local frame. Cutter frames compose as
 * p' = parentPosition + parentScale * cutterPosition, s' = parentScale * cutterScale.
 * No identity/content cache: retained dependencies can be edited in place.
 *
 * UVs are source-local metres: X-normal faces use (Y,Z), Y-normal faces (X,Z),
 * Z-normal faces (X,Y), for either normal sign. All edges are explicitly hard.
 * Exactly equal planes are shared. Distinct planes within eight times the full
 * editable validator's coordinate-relative tolerance are rejected, not snapped.
 */
export function evaluateBooleanSource(
  sourceId: string, sources: Record<string, GeometrySource>,
): EditableMeshSource {
  if (!validId(sourceId) || !record(sources)) fail('Expected a bounded source ID and source record.');
  const nodes: Node[] = [], boxes: Box[] = [], active = new Set<string>();
  let nodeCount = 0;
  const visit = (id: unknown, position: Vec3, scale: Vec3, depth: number): Node => {
    if (depth > SOLID_LIMITS.depth) fail(`Graph depth exceeds ${SOLID_LIMITS.depth}.`);
    if (++nodeCount > SOLID_LIMITS.nodes) fail(`Expanded graph node budget exceeds ${SOLID_LIMITS.nodes}.`);
    if (!validId(id)) fail('Invalid operand source ID.');
    if (active.has(id)) fail(`Cyclic source graph at ${id}.`);
    if (!Object.hasOwn(sources, id)) fail(`Missing source ${id}.`);
    const source: unknown = sources[id];
    if (!record(source) || source.id !== id) fail(`Invalid source record or mismatched ID ${id}.`);
    active.add(id);
    let node: Node;
    if (source.type === 'primitive') {
      if (!(source.primitive === 'box' || (source.primitive === 'roundedBox' && source.radius === 0))) {
        fail('Only closed boxes and explicitly zero-radius roundedBox operands are supported; planes, rounded corners, cylinders and profiles are unsupported.');
      }
      const dimensions = vector(source.dimensions, 'Box dimensions');
      if (dimensions.some(v => v < SOLID_LIMITS.minimumDimension || v > SOLID_LIMITS.maximumDimension)) {
        fail('Box dimensions must be between 1e-6 and 1e6 metres.');
      }
      if (source.radius !== undefined &&
          (typeof source.radius !== 'number' || !Number.isFinite(source.radius) || source.radius < 0)) {
        fail('Primitive radius must be finite and non-negative.');
      }
      for (const [field, low, high] of [['segments', 3, 64], ['cornerSegments', 1, 4]] as const) {
        const value = source[field];
        if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high)) {
          fail(`Primitive ${field} must be an integer between ${low} and ${high}.`);
        }
      }
      const min = dimensions.map((d, a) => position[a] - d * scale[a] / 2) as Vec3;
      const max = dimensions.map((d, a) => position[a] + d * scale[a] / 2) as Vec3;
      if (min.some((v, a) => !Number.isFinite(v) || !Number.isFinite(max[a]) ||
          Math.abs(v) > SOLID_LIMITS.coordinate || Math.abs(max[a]) > SOLID_LIMITS.coordinate || v >= max[a])) {
        fail(`Transformed box bounds must be distinct and within ±${SOLID_LIMITS.coordinate} metres.`);
      }
      node = { kind: 'box', min, max };
      boxes.push(node);
    } else if (source.type === 'boolean') {
      if (source.operation !== 'union' && source.operation !== 'subtract') fail('Only union and subtract operations are supported.');
      if (source.cutMaterialId !== undefined && !validId(source.cutMaterialId)) fail('Invalid cut material ID.');
      const transform = source.cutterTransform;
      if (!record(transform)) fail('Missing cutter transform.');
      const translation = vector(transform.position, 'Cutter position');
      const scaling = vector(transform.scale, 'Cutter scale');
      const rotation = transform.rotation;
      if (scaling.some(v => v <= 0)) fail('Cutter scale must be strictly positive.');
      if (!Array.isArray(rotation) || rotation.length !== 4 ||
          rotation[0] !== 0 || rotation[1] !== 0 || rotation[2] !== 0 ||
          (rotation[3] !== 1 && rotation[3] !== -1)) {
        fail('Cutter rotation must be an identity quaternion; arbitrary rotations are unsupported.');
      }
      const childPosition = position.map((v, a) => v + scale[a] * translation[a]) as Vec3;
      const childScale = scale.map((v, a) => v * scaling[a]) as Vec3;
      if (childPosition.some(v => !Number.isFinite(v)) || childScale.some(v => !Number.isFinite(v) || v <= 0)) {
        fail('Composed cutter transform is outside the finite positive range.');
      }
      node = {
        kind: source.operation,
        base: visit(source.baseSourceId, position, scale, depth + 1),
        cutter: visit(source.cutterSourceId, childPosition, childScale, depth + 1),
        ...(source.cutMaterialId === undefined ? {} : { material: source.cutMaterialId as string }),
      };
    } else fail('Editable and other non-box operands are unsupported.');
    active.delete(id);
    nodes.push(node);
    return node;
  };
  const root = visit(sourceId, [0, 0, 0], [1, 1, 1], 1);
  const planes = [0, 1, 2].map(axis =>
    [...new Set(boxes.flatMap(box => [box.min[axis], box.max[axis]]))].sort((a, b) => a - b));
  const magnitude = Math.max(...planes.flat().map(Math.abs));
  const epsilon = Math.max(LIMITS.absoluteTolerance, magnitude * LIMITS.relativeTolerance);
  for (const axis of planes) for (let i = 1; i < axis.length; i++) {
    if (axis[i] - axis[i - 1] <= epsilon * SOLID_LIMITS.planeToleranceMultiplier) {
      fail('Near-coincident coordinate planes or features below the supported tolerance; separate the planes or use exactly equal coordinates.');
    }
  }
  const [nx, ny, nz] = planes.map(axis => axis.length - 1);
  const cellCount = nx * ny * nz;
  if (cellCount > SOLID_LIMITS.cells) fail(`Partition cell budget exceeds ${SOLID_LIMITS.cells}.`);
  const index = (x: number, y: number, z: number): number => (x * ny + y) * nz + z;
  // Only now allocate occupancy: graph size, all transforms and total cell cost
  // are checked first. Index ranges avoid midpoint rounding at small features.
  for (const node of nodes) {
    const occupied = new Uint8Array(cellCount);
    if (node.kind === 'box') {
      const lo = node.min.map((v, a) => planes[a].indexOf(v));
      const hi = node.max.map((v, a) => planes[a].indexOf(v));
      for (let x = lo[0]; x < hi[0]; x++) for (let y = lo[1]; y < hi[1]; y++) {
        occupied.fill(1, index(x, y, lo[2]), index(x, y, hi[2]));
      }
    } else {
      const base = node.base.occupied!, cutter = node.cutter.occupied!;
      for (let i = 0; i < cellCount; i++) occupied[i] =
        node.kind === 'union' ? base[i] | cutter[i] : base[i] & (1 - cutter[i]);
    }
    node.occupied = occupied;
  }
  const at = (node: Node, i: number): boolean => i >= 0 && node.occupied![i] === 1;
  const material = (node: Node, inside: number, outside: number): string | undefined => {
    if (node.kind === 'box') return undefined;
    if (at(node.base, inside) && !at(node.base, outside)) return material(node.base, inside, outside);
    return node.material;
  };
  const directions: Vec3[] = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];
  const loops = [
    [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
    [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
    [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
    [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],
    [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  ];
  const boundary = (node: Node, emit: (x: number, y: number, z: number, side: number, inside: number, outside: number) => void): void => {
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
      const inside = index(x, y, z);
      if (!at(node, inside)) continue;
      directions.forEach(([dx, dy, dz], side) => {
        const a = x + dx, b = y + dy, c = z + dz;
        const outside = a < 0 || a >= nx || b < 0 || b >= ny || c < 0 || c >= nz ? -1 : index(a, b, c);
        if (!at(node, outside)) emit(x, y, z, side, inside, outside);
      });
    }
  };
  const build = (node: Node): EditableMeshSource => {
    let count = 0;
    boundary(node, () => {
      if (++count > SOLID_LIMITS.faces) fail(`Output face budget exceeds ${SOLID_LIMITS.faces}; simplify the partition.`);
    });
    if (count === 0) fail('Operation produces an empty solid.');
    // Quads imply at most 4F vertices/edges/corners, checked before topology
    // allocation as well as the exact counts below.
    if (count * 4 > SOLID_LIMITS.vertices || count * 4 > SOLID_LIMITS.edges || count * 4 > LIMITS.corners) {
      fail('Output topology budget exceeded.');
    }
    const mesh: EditableMeshSource = { id: sourceId, type: 'editableMesh', vertices: [], faces: [], edges: [] };
    const vertices = new Map<string, EditableMeshSource['vertices'][number]>();
    const edges = new Set<string>();
    // The prefix cannot collide with the input ID, even for adversarial IDs.
    const prefix = sourceId.startsWith('solid:') ? 'evaluated:' : 'solid:';
    boundary(node, (x, y, z, side, inside, outside) => {
      const corners = loops[side].map(([dx, dy, dz]) => {
        const key = `${x + dx},${y + dy},${z + dz}`;
        let vertex = vertices.get(key);
        if (!vertex) {
          vertex = { id: `${prefix}v:${key}`, position: [planes[0][x + dx], planes[1][y + dy], planes[2][z + dz]] };
          vertices.set(key, vertex); mesh.vertices.push(vertex);
        }
        return vertex;
      });
      const materialId = material(node, inside, outside);
      mesh.faces.push({
        id: `${prefix}f:${x},${y},${z}:${side}`, vertexIds: corners.map(v => v.id),
        uvs: corners.map(v => project(v.position, Math.floor(side / 2))),
        ...(materialId === undefined ? {} : { materialId }),
      });
      corners.forEach((a, i) => {
        const b = corners[(i + 1) % 4], key = edgeKey(a.id, b.id);
        if (!edges.has(key)) {
          edges.add(key);
          mesh.edges.push({ id: `${prefix}e:${mesh.edges.length}`, vertexIds: [a.id, b.id], hard: true });
        }
      });
    });
    const checked = analyze(mesh);
    if ([...checked.uses.values()].some(uses => uses.length !== 2)) fail('Output is not a closed solid.');
    const neighbors = mesh.faces.map(() => [] as number[]);
    for (const uses of checked.uses.values()) {
      neighbors[uses[0].face].push(uses[1].face); neighbors[uses[1].face].push(uses[0].face);
    }
    const visited = new Set<number>();
    for (let start = 0; start < mesh.faces.length; start++) {
      if (visited.has(start)) continue;
      const origin = checked.faces[start].points[0], pending = [start];
      let volume6 = 0;
      while (pending.length) {
        const f = pending.pop()!;
        if (visited.has(f)) continue;
        visited.add(f); pending.push(...neighbors[f]);
        for (const triangle of checked.faces[f].triangles) {
          const [a, b, c] = triangle.map(i => sub(checked.faces[f].points[i], origin));
          volume6 += dot(a, cross(b, c));
        }
      }
      if (volume6 <= 0) fail('Legacy enclosed cavity / inward shell is unsupported.');
    }
    return mesh;
  };
  // A retained operand must itself satisfy the solid contract. In particular,
  // an enclosed cavity cannot become an accepted operand just because a later
  // operation hides its inward component.
  for (const node of nodes) if (node.kind !== 'box' && node !== root) build(node);
  return build(root);
}
