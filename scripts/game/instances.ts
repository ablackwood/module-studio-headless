import { InstancedMesh, PropertyBinding, type AnimationClip } from 'three';
import { createHash } from 'node:crypto';
import type { Part } from './lod';
export function batches(meshes: Part[], clips: AnimationClip[]) {
  const animated = new Set(
    clips.flatMap((c) => c.tracks.map((t) => PropertyBinding.parseTrackName(t.name).nodeName)),
  );
  const groups = new Map<string, Part[]>();
  for (const m of meshes) {
    if (
      !m.parent ||
      m.children.length ||
      m.material.transparent ||
      animated.has(m.name) ||
      animated.has(m.uuid) ||
      m.scale.toArray().some((s) => s <= 0)
    )
      continue;
    const hash = createHash('sha256').update(m.parent.uuid).update(m.material.uuid);
    for (const [name, a] of Object.entries({ ...m.geometry.attributes, index: m.geometry.index })) {
      if (!a) continue;
      if ('isInterleavedBufferAttribute' in a) throw Error('Requires deinterleaved attributes for batching');
      hash.update(JSON.stringify([name, a.itemSize, a.normalized, a.array.constructor.name, a.count]));
      hash.update(Buffer.from(a.array.buffer, a.array.byteOffset, a.array.byteLength));
    }
    const key = hash.digest('hex');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }
  const result: { name: string; parts: string[] }[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const first = group[0],
      parent = first.parent!;
    const batch = new InstancedMesh(first.geometry, first.material, group.length);
    let i = result.length;
    do {
      batch.name = 'batch_' + i++;
    } while (
      meshes.some((m) => m.name === batch.name) ||
      result.some((b) => b.name === batch.name) ||
      parent.getObjectByName(batch.name)
    );
    group.forEach((m, j) => {
      m.updateMatrix();
      batch.setMatrixAt(j, m.matrix);
      m.removeFromParent();
    });
    parent.add(batch);
    result.push({ name: batch.name, parts: group.map((m) => m.name) });
  }
  return result;
}
