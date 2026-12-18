import { BufferAttribute, BufferGeometry } from 'three';

/** Canonical GLB precision and active triangle range, without welding UV seams. */
export function canonicalExportGeometry(geometry: BufferGeometry): BufferGeometry {
  const index = geometry.index;
  if (!index) throw new Error('Canonical export requires indexed triangles.');
  const slots: unknown = geometry.userData.materialIds;
  if (slots !== undefined) {
    if (!Array.isArray(slots) || !slots.length || slots.some(id => id !== null && (typeof id !== 'string' || !id)))
      throw new Error('Invalid face material slots.');
    let end = 0;
    const used = new Set<number>();
    for (const group of geometry.groups) {
      if (group.start !== end || !Number.isInteger(group.count) || group.count <= 0 || group.count % 3 ||
        group.start + group.count > index.count || !Number.isInteger(group.materialIndex) ||
        group.materialIndex! < 0 || group.materialIndex! >= slots.length) throw new Error('Invalid or overlapping face material groups.');
      end += group.count; used.add(group.materialIndex!);
    }
    if (end !== index.count || used.size !== slots.length) throw new Error('Face material groups leave unused triangles or material slots.');
  } else if (geometry.groups.length) throw new Error('Geometry groups require explicit face material slots.');
  const start = geometry.drawRange.start, count = Math.min(geometry.drawRange.count, index.count - start);
  if (!Number.isInteger(start) || start < 0 || start % 3 || !Number.isInteger(count) || count <= 0 || count % 3)
    throw new Error('Active export draw range must contain complete nonempty triangles.');
  const vertices: number[] = [], map = new Map<number, number>(), indices: number[] = [];
  for (let i = start; i < start + count; i++) {
    const old = index.getX(i);
    if (!Number.isInteger(old) || old < 0 || old >= geometry.getAttribute('position').count)
      throw new Error('Active geometry index is outside its vertex buffer.');
    let next = map.get(old);
    if (next === undefined) { next = map.size; map.set(old, next); vertices.push(old); }
    indices.push(next);
  }
  const result = new BufferGeometry();
  try {
    const compact = (attribute: BufferGeometry['attributes'][string]) => {
      if (!(attribute instanceof BufferAttribute)) throw new Error('Export requires non-interleaved vertex attributes.');
      const array = attribute.array instanceof Float64Array ? new Float32Array(vertices.length * attribute.itemSize) :
        attribute.array.slice(0, vertices.length * attribute.itemSize);
      const copy = new BufferAttribute(array, attribute.itemSize, attribute.normalized);
      vertices.forEach((old, i) => copy.copyAt(i, attribute, old));
      copy.name = attribute.name;
      return copy;
    };
    for (const [name, attribute] of Object.entries(geometry.attributes)) result.setAttribute(name, compact(attribute));
    for (const [name, targets] of Object.entries(geometry.morphAttributes)) (result.morphAttributes as Record<string, BufferAttribute[]>)[name] = targets.map(compact);
    result.morphTargetsRelative = geometry.morphTargetsRelative;
    result.setIndex(indices);
    result.userData = structuredClone(geometry.userData);
    if (result.userData.topology?.triangleFaceIds) {
      result.userData.topology.triangleFaceIds = result.userData.topology.triangleFaceIds.slice(start / 3, (start + count) / 3);
    }
    const oldSlots: number[] = [];
    for (const group of geometry.groups) {
      const lo = Math.max(start, group.start), hi = Math.min(start + count, group.start + group.count);
      if (lo >= hi) continue;
      const slot = group.materialIndex ?? 0;
      let mapped = oldSlots.indexOf(slot);
      if (mapped < 0) { mapped = oldSlots.length; oldSlots.push(slot); }
      result.addGroup(lo - start, hi - lo, slots ? mapped : slot);
    }
    if (slots) {
      result.userData.materialIds = oldSlots.map(i => slots[i]);
      result.userData.exportSlotOrder = oldSlots;
    }
    result.setDrawRange(0, indices.length);
    return result;
  } catch (error) { result.dispose(); throw error; }
  finally { geometry.dispose(); }
}
