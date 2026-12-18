import type { EditableMeshSource, Vec3 } from '../model/types';
import { meshChanges, rebuildEdges } from './index';
import { add, cross, defaultUVs, distance, dot, edgeKey, length, mul, sub } from './geometry';
import { analyze } from './validation';
import type { MeshOperationResult } from './types';

/** A planar, equal-face-setback chamfer. Connected strips meet by plane intersection. */
export function bevelEdges(source: EditableMeshSource, edgeIds: string[], width: number): MeshOperationResult {
  const input = analyze(source), result = input.source, epsilon = input.epsilon;
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= epsilon || width > 1000) {
    throw new Error('Bevel width must be positive finite local metres above mesh tolerance and at most 1000 metres.');
  }
  if (!Array.isArray(edgeIds) || !edgeIds.length || new Set(edgeIds).size !== edgeIds.length) {
    throw new Error('Select one or more distinct existing edges to bevel.');
  }
  const positions = new Map(result.vertices.map(v => [v.id, v.position]));
  const ancestry = new Map(result.vertices.map(v => [v.id, new Set([v.id])]));
  const originalVertices = new Set(positions.keys());
  const originalFaces = new Set(result.faces.map(f => f.id));
  const planes = edgeIds.map(id => {
    const edge = result.edges.find(e => e.id === id);
    if (!edge) throw new Error(`Select one existing edge to bevel: ${id}.`);
    const uses = input.uses.get(edgeKey(...edge.vertexIds))!;
    if (uses.length !== 2) throw new Error(`Bevel edge ${id} is a boundary edge; a closed manifold component is required.`);
    const first = uses[0], n1 = input.faces[first.face].normal, n2 = input.faces[uses[1].face].normal;
    const direction = sub(positions.get(first.to)!, positions.get(first.from)!);
    const turn = dot(cross(n1, n2), direction) / length(direction);
    if (turn <= 1e-8) throw new Error(`Bevel edge ${id} is concave, coplanar or has a degenerate dihedral angle; only convex creases are eligible.`);
    const sum = add(n1, n2), magnitude = length(sum);
    if (magnitude < 1e-8) throw new Error(`Bevel edge ${id} has opposing face normals.`);
    const normal = mul(sum, 1 / magnitude), origin = positions.get(first.from)!;
    const setback = width * Math.sqrt(Math.max(0, (1 - dot(n1, n2)) / 2));
    if (setback <= epsilon) throw new Error(`Bevel width on edge ${id} creates a strip below mesh tolerance.`);
    const endpoints = new Set(edge.vertexIds);
    const signed = (point: Vec3) => dot(normal, sub(point, origin)) + setback;
    const pending = [first.face], component = new Set<number>();
    while (pending.length) {
      const f = pending.pop()!;
      if (component.has(f)) continue;
      component.add(f);
      const face = result.faces[f];
      face.vertexIds.forEach((a, i) => {
        const adjacent = input.uses.get(edgeKey(a, face.vertexIds[(i + 1) % face.vertexIds.length]))!;
        if (adjacent.length !== 2) throw new Error(`Bevel edge ${id} belongs to an open component; a closed manifold component is required.`);
        adjacent.forEach(use => { if (!component.has(use.face)) pending.push(use.face); });
      });
    }
    return { id, endpoints, signed, normal, origin, direction: mul(direction, 1 / length(direction)),
      materialId: result.faces[first.face].materialId, hard: edge.hard, capId: crypto.randomUUID() };
  });
  for (let i = 0; i < planes.length; i++) for (let j = planes.length - 1; j > i; j--) {
    const a = planes[i], b = planes[j];
    if (dot(a.normal, b.normal) > 1 - 1e-12 && Math.abs(a.signed(b.origin) - b.signed(b.origin)) <= epsilon &&
        [...a.endpoints].some(id => b.endpoints.has(id))) {
      b.endpoints.forEach(id => a.endpoints.add(id));
      planes.splice(j, 1);
      j = planes.length;
    }
  }
  // Only the endpoint star may be consumed, not unrelated topology in the same half-space.
  for (const plane of planes) for (const face of result.faces.filter(f => f.vertexIds.some(v => plane.endpoints.has(v)))) {
    for (const v of face.vertexIds) if (!plane.endpoints.has(v) && plane.signed(positions.get(v)!) >= -epsilon) {
      throw new Error(`Bevel width on edge ${plane.id} collides with another vertex or a nonlocal part of its endpoint face; reduce width or select the complete collinear crease.`);
    }
  }
  const inherited = new Map<string, boolean>();
  const stripFaces = new Map<string, Set<string>>();
  for (const plane of planes) {
    const before = analyze(result), geometry = before.faces;
    const oldBoundaries = new Set([...before.uses].filter(([, uses]) => uses.length === 1).map(([key]) => key));
    const positive = new Set(result.vertices.filter(v => plane.signed(v.position) > epsilon).map(v => v.id));
    const removed = new Set<string>(), pending = [...positive].filter(id =>
      [...ancestry.get(id)!].some(parent => plane.endpoints.has(parent)));
    const neighbors = new Map<string, string[]>();
    for (const edge of result.edges) for (let i = 0; i < 2; i++) {
      const a = edge.vertexIds[i], b = edge.vertexIds[1 - i];
      neighbors.set(a, [...(neighbors.get(a) ?? []), b]);
    }
    while (pending.length) {
      const id = pending.pop()!;
      if (removed.has(id)) continue;
      removed.add(id);
      if (originalVertices.has(id) && !plane.endpoints.has(id)) {
        throw new Error(`Bevel width on edge ${plane.id} reaches an unrelated vertex; reduce width.`);
      }
      for (const next of neighbors.get(id) ?? []) if (positive.has(next) && !removed.has(next)) pending.push(next);
    }
    if (!removed.size) throw new Error(`Bevel edge ${plane.id} was completely consumed by another selected strip; widths collide.`);
    const intersections = new Map<string, { id: string; t: number }>();
    const cuts: [string, string][] = [];
    result.faces = result.faces.flatMap(face => {
      if (!face.vertexIds.some(id => removed.has(id))) return [face];
      if (face.vertexIds.some(id => positive.has(id) && !removed.has(id))) {
        throw new Error(`Bevel edge ${plane.id} would split a nonconvex face into disconnected pieces; split that face first.`);
      }
      const oldUVs = face.uvs ?? defaultUVs(geometry[result.faces.indexOf(face)]);
      const ids: string[] = [], uvs: [number, number][] = [];
      face.vertexIds.forEach((a, i) => {
        const j = (i + 1) % face.vertexIds.length, b = face.vertexIds[j];
        if (!removed.has(a)) {
          ids.push(a); uvs.push(oldUVs[i]);
        }
        if (removed.has(a) === removed.has(b)) return;
        const pa = positions.get(a)!, pb = positions.get(b)!;
        const da = plane.signed(pa), db = plane.signed(pb), t = da / (da - db);
        const kept = removed.has(a) ? b : a;
        if (Math.abs(plane.signed(positions.get(kept)!)) <= epsilon) {
          return;
        }
        if (t <= 0 || t >= 1) throw new Error(`Bevel edge ${plane.id} contacts an existing corner within tolerance; change width.`);
        const key = edgeKey(a, b);
        let intersection = intersections.get(key);
        if (!intersection) {
          const id = crypto.randomUUID(), position = add(pa, mul(sub(pb, pa), t));
          intersection = { id, t }; intersections.set(key, intersection);
          positions.set(id, position); result.vertices.push({ id, position });
          ancestry.set(id, new Set([...ancestry.get(a)!, ...ancestry.get(b)!]));
          const old = result.edges.find(e => edgeKey(...e.vertexIds) === key)!;
          inherited.set(edgeKey(id, removed.has(a) ? b : a), old.hard);
        }
        ids.push(intersection.id);
        uvs.push(oldUVs[i].map((v, axis) => v + (oldUVs[j][axis] - v) * t) as [number, number]);
      });
      if (ids.length < 3) {
        if (originalFaces.has(face.id)) throw new Error(`Bevel width on edge ${plane.id} collapses an original face; reduce width.`);
        return [];
      }
      const updated = { ...face, vertexIds: ids, uvs };
      delete updated.normals;
      return [updated];
    });
    const boundary = new Map<string, { a: string; b: string; count: number }>();
    for (const face of result.faces) face.vertexIds.forEach((a, i) => {
      const b = face.vertexIds[(i + 1) % face.vertexIds.length], key = edgeKey(a, b);
      const old = boundary.get(key);
      boundary.set(key, { a, b, count: (old?.count ?? 0) + 1 });
    });
    for (const { a, b, count } of boundary.values()) if (count === 1 && !oldBoundaries.has(edgeKey(a, b))) {
      if (Math.abs(plane.signed(positions.get(a)!)) > epsilon || Math.abs(plane.signed(positions.get(b)!)) > epsilon) {
        throw new Error(`Bevel edge ${plane.id} opens a nonplanar corner patch.`);
      }
      cuts.push([b, a]); inherited.set(edgeKey(a, b), plane.hard);
    }
    const next = new Map<string, string>();
    for (const [a, b] of cuts) {
      if (next.has(a)) throw new Error(`Bevel edge ${plane.id} has a branching corner patch; width collision or nonmanifold join.`);
      next.set(a, b);
    }
    if (cuts.length < 3) throw new Error(`Bevel edge ${plane.id} has no surviving strip; widths collide.`);
    const cap: string[] = [], start = cuts[0][0];
    let current: string | undefined = start;
    do {
      if (!current || cap.includes(current)) throw new Error(`Bevel edge ${plane.id} cannot close its corner patch.`);
      cap.push(current); current = next.get(current);
    } while (current !== start);
    if (cap.length !== cuts.length) throw new Error(`Bevel edge ${plane.id} produces multiple corner loops; split the selection or reduce width.`);
    const across = cross(plane.normal, plane.direction);
    const uv = (id: string): [number, number] => {
      const p = sub(positions.get(id)!, plane.origin);
      return [dot(p, plane.direction), dot(p, across)];
    };
    const collinear = cap.some((id, i) => {
      const p = positions.get(id)!, a = positions.get(cap[(i + cap.length - 1) % cap.length])!;
      const b = positions.get(cap[(i + 1) % cap.length])!;
      return length(cross(sub(a, p), sub(b, p))) <= epsilon * Math.max(distance(a, p), distance(b, p));
    });
    const material = plane.materialId === undefined ? {} : { materialId: plane.materialId };
    const generated = new Set<string>();
    if (collinear) {
      // Retain subdivision vertices on the rim: deleting them would create T junctions.
      const id = crypto.randomUUID();
      const position = mul(cap.reduce<Vec3>((sum, v) => add(sum, positions.get(v)!), [0, 0, 0]), 1 / cap.length);
      result.vertices.push({ id, position }); positions.set(id, position);
      ancestry.set(id, new Set(cap.flatMap(v => [...ancestry.get(v)!])));
      cap.forEach((a, i) => {
        const b = cap[(i + 1) % cap.length];
        const faceId = i === 0 ? plane.capId : crypto.randomUUID();
        generated.add(faceId);
        result.faces.push({ id: faceId, vertexIds: [a, b, id], ...material,
          uvs: [uv(a), uv(b), uv(id)] });
        inherited.set(edgeKey(a, id), false);
      });
    } else {
      generated.add(plane.capId);
      result.faces.push({ id: plane.capId, vertexIds: cap, ...material, uvs: cap.map(uv) });
    }
    stripFaces.set(plane.capId, generated);
    const used = new Set(result.faces.flatMap(f => f.vertexIds));
    result.vertices = result.vertices.filter(v => used.has(v.id));
    rebuildEdges(result, inherited);
    // Every strip must survive the complete miter, never silently drop an edge.
    for (const previous of planes.slice(0, planes.indexOf(plane) + 1)) {
      if (!result.faces.some(f => stripFaces.get(previous.capId)!.has(f.id))) throw new Error(`Selected bevel strips collide at edge ${previous.id}.`);
    }
    try { analyze(result); } catch (error) {
      throw new Error(`Bevel width/corner degeneracy on edge ${plane.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const validated = analyze(result).source;
  const selected = stripFaces.get(planes[planes.length - 1].capId)!;
  return { source: validated, changes: meshChanges(source, validated, validated.faces.find(f => selected.has(f.id))!.id) };
}

export function bevelEdge(source: EditableMeshSource, edgeId: string, width: number): MeshOperationResult {
  return bevelEdges(source, [edgeId], width);
}
