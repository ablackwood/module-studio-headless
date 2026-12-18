import { buildPrimitiveGeometry } from '../geometry/primitive';
import type { EditableMeshSource, PrimitiveSource, Vec3 } from '../model/types';
import { analyzeFace, distance, edgeKey, tolerance } from './geometry';
import { analyze } from './validation';

interface Corner { vertexId: string; uv: [number, number]; normal: Vec3 }
interface Triangle { index: number; corners: Corner[] }

function namespace(id: string): string {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return `primitive:${(hash >>> 0).toString(36)}`;
}

/** Remove interior edges, retaining the source's oriented boundary and corner seams. */
function boundary(triangles: Triangle[]): Corner[] | undefined {
  const edges = new Map<string, { a: Corner; b: Corner }>();
  const corners = new Map<string, Corner>();
  for (const triangle of triangles) for (let i = 0; i < 3; i++) {
    const a = triangle.corners[i], b = triangle.corners[(i + 1) % 3];
    const previous = corners.get(a.vertexId);
    if (previous && [...a.uv, ...a.normal].some((v, axis) =>
      Math.abs(v - [...previous.uv, ...previous.normal][axis]) > 1e-7)) return;
    corners.set(a.vertexId, a);
    const key = edgeKey(a.vertexId, b.vertexId);
    if (edges.has(key)) edges.delete(key);
    else edges.set(key, { a, b });
  }
  const outgoing = new Map([...edges.values()].map(edge => [edge.a.vertexId, edge]));
  if (outgoing.size !== edges.size || !edges.size) return;
  const first = edges.values().next().value!, result: Corner[] = [];
  let next = first;
  do {
    result.push(next.a);
    const edge = outgoing.get(next.b.vertexId);
    if (!edge || result.length > edges.size) return;
    next = edge;
  } while (next !== first);
  return result.length === edges.size ? result : undefined;
}

/**
 * Canonical topology comes from the renderer, never a second approximation of its
 * primitive formulas. Coincident positions weld independently of UV/normal seams.
 * Planar source cells keep their original diagonal; curved cells stay triangles.
 */
export function evaluatePrimitiveMesh(source: PrimitiveSource): EditableMeshSource {
  const geometry = buildPrimitiveGeometry(source);
  try {
    const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    const uvs = geometry.getAttribute('uv'), indices = geometry.index;
    const prefix = namespace(source.id);
    const id = (kind: string, index: number): string => {
      const value = `${prefix}:${kind}:${index}`;
      return value === source.id ? `${value}:component` : value;
    };
    const mesh: EditableMeshSource = { id: source.id, type: 'editableMesh', vertices: [], faces: [], edges: [] };
    const shortest = Math.min(...source.dimensions);
    const collapsedRadius = source.primitive === 'roundedBox' && source.radius === shortest / 2;
    // Three's maximal-radius center strips contain near-zero Float32 remnants.
    // Only that known degeneracy is welded at render precision; small authored
    // radii otherwise reach the unchanged geometric validator rather than vanish.
    const weld = shortest * (collapsedRadius ? 1e-7 : 1e-12);
    const buckets = new Map<string, number[]>();
    const renderIds: string[] = [];
    for (let i = 0; i < positions.count; i++) {
      const position: Vec3 = [positions.getX(i), positions.getY(i), positions.getZ(i)];
      const cell = position.map(value => Math.floor(value / weld));
      let existing: number | undefined;
      for (let x = -1; x <= 1 && existing === undefined; x++) for (let y = -1; y <= 1 && existing === undefined; y++) {
        for (let z = -1; z <= 1 && existing === undefined; z++) {
          const candidates = buckets.get(`${cell[0] + x},${cell[1] + y},${cell[2] + z}`);
          existing = candidates?.find(index => distance(mesh.vertices[index].position, position) <= weld);
        }
      }
      if (existing === undefined) {
        existing = mesh.vertices.length;
        mesh.vertices.push({ id: id('v', existing), position });
        const key = cell.join(',');
        const bucket = buckets.get(key) ?? [];
        bucket.push(existing); buckets.set(key, bucket);
      }
      renderIds.push(mesh.vertices[existing].id);
    }
    const vertexMap = new Map(mesh.vertices.map(vertex => [vertex.id, vertex.position]));
    const epsilon = tolerance(mesh.vertices);
    const triangles: Triangle[] = [];
    for (let offset = 0; offset < (indices?.count ?? positions.count); offset += 3) {
      const corners = [0, 1, 2].map(corner => {
        const i = indices ? indices.getX(offset + corner) : offset + corner;
        return {
          vertexId: renderIds[i], uv: [uvs.getX(i), uvs.getY(i)] as [number, number],
          normal: [normals.getX(i), normals.getY(i), normals.getZ(i)] as Vec3,
        };
      });
      if (new Set(corners.map(corner => corner.vertexId)).size < 3) {
        if (!collapsedRadius) throw new Error('Primitive contains a collapsed render triangle; enlarge its smallest features.');
        continue;
      }
      triangles.push({ index: offset / 3, corners });
    }
    const emit = (corners: Corner[]) => mesh.faces.push({
      id: id('f', mesh.faces.length), vertexIds: corners.map(corner => corner.vertexId),
      uvs: corners.map(corner => corner.uv), normals: corners.map(corner => corner.normal),
    });
    const caps = new Map<number, Triangle[]>(), cells = new Map<number, Triangle[]>();
    const capAxis = source.primitive === 'cylinder' || source.primitive === 'cone' ? 1 : source.primitive === 'profile' ? 2 : undefined;
    for (const triangle of triangles) {
      const axis = capAxis;
      const cap = axis !== undefined && triangle.corners.every(corner => Math.abs(corner.normal[axis]) === 1);
      const group = cap ? caps : cells;
      const key = cap ? triangle.corners[0].normal[axis!] : Math.floor(triangle.index / 2);
      const list = group.get(key) ?? [];
      list.push(triangle); group.set(key, list);
    }
    for (const cell of cells.values()) {
      let merged = cell.length === 2 ? boundary(cell) : undefined;
      if (merged?.length === 4) {
        const common = cell[0].corners.filter(a => cell[1].corners.some(b => a.vertexId === b.vertexId));
        // Ear clipping begins with [last,0,1]. Rotate to retain the renderer's
        // diagonal, including non-affine interpolated normals and rounded UVs.
        if (common.some(corner => corner.vertexId === merged![0].vertexId)) merged.push(merged.shift()!);
        try {
          const points = merged.map(corner => vertexMap.get(corner.vertexId)!);
          analyzeFace(points, Math.min(epsilon, shortest * 2e-7));
          analyzeFace(points, epsilon);
        }
        catch { merged = undefined; }
      } else merged = undefined;
      if (merged) emit(merged);
      else for (const triangle of cell) emit(triangle.corners);
    }
    // Cap normals and UVs are affine. Removing fan centers and retriangulating
    // their boundary therefore preserves the complete rendered surface.
    for (const cap of caps.values()) {
      const polygon = boundary(cap);
      if (!polygon) throw new Error('Primitive cap does not have one seam-consistent simple boundary.');
      emit(polygon);
    }
    const flatBox = source.primitive === 'box' || (source.primitive === 'roundedBox' && source.radius === 0);
    const plane = source.primitive === 'plane';
    if (flatBox || plane) {
      // Retain the original editable box/plane's logical corner and face order.
      // Ideal doubles compile to the identical Float32 renderer coordinates.
      const [x, y, z] = source.dimensions.map(value => value / 2);
      const points: Vec3[] = plane
        ? [[-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0]]
        : [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z],
          [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
      const loops = plane ? [[0, 1, 2, 3]]
        : [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];
      const oldIds = points.map(point => mesh.vertices.find(vertex =>
        vertex.position.every((value, axis) => Math.fround(point[axis]) === value))!.id);
      mesh.faces = loops.map((loop, f) => {
        analyzeFace(loop.map(index => points[index]), epsilon);
        const originalIds = loop.map(index => oldIds[index]);
        const original = mesh.faces.find(face => originalIds.every(id => face.vertexIds.includes(id)))!;
        const corners = originalIds.map(id => original.vertexIds.indexOf(id));
        return {
          id: id('f', f), vertexIds: loop.map(index => id('v', index)),
          uvs: corners.map(corner => original.uvs![corner]), normals: corners.map(corner => original.normals![corner]),
        };
      });
      mesh.vertices = points.map((position, index) => ({ id: id('v', index), position }));
    }
    const used = new Set(mesh.faces.flatMap(face => face.vertexIds));
    mesh.vertices = mesh.vertices.filter(vertex => used.has(vertex.id));
    const edges = new Map<string, EditableMeshSource['edges'][number]>();
    const edgeNormals = new Map<string, [Corner, Corner]>();
    for (const face of mesh.faces) face.vertexIds.forEach((a, corner) => {
      const next = (corner + 1) % face.vertexIds.length, b = face.vertexIds[next], key = edgeKey(a, b);
      const pair: [Corner, Corner] = [
        { vertexId: a, normal: face.normals![corner], uv: face.uvs![corner] },
        { vertexId: b, normal: face.normals![next], uv: face.uvs![next] },
      ];
      const previous = edgeNormals.get(key);
      if (!previous) {
        edges.set(key, { id: id('e', edges.size), vertexIds: [a, b], hard: true });
        edgeNormals.set(key, pair);
      } else {
        edges.get(key)!.hard = pair.some(value => {
          const other = previous.find(candidate => candidate.vertexId === value.vertexId)!;
          return distance(value.normal, other.normal) > 1e-6;
        });
      }
    });
    mesh.edges = [...edges.values()];
    // Axis-aligned flat primitives are represented exactly by their hard-edge
    // geometric normals. Do not freeze redundant shading into legacy editable
    // boxes/planes: explicit smoothing and rigid authoring transforms still work.
    if (flatBox || plane) for (const face of mesh.faces) delete face.normals;
    return analyze(mesh).source;
  } finally { geometry.dispose(); }
}
