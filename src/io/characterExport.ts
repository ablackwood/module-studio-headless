import {
  AnimationClip,
  Bone,
  KeyframeTrack,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  VectorKeyframeTrack,
} from 'three';
import type { Project } from '../model/types';

/** Max angular step (radians) before subdividing slerp into dense linear quaternion keys for glTF LINEAR samplers. */
const MAX_QUAT_STEP_RAD = Math.PI / 6;

export function buildCharacterAnimations(
  project: Project,
  exportedBones: ReadonlyMap<string, Bone>,
): AnimationClip[] {
  const clips: AnimationClip[] = [];
  for (const clip of Object.values(project.characterClipsById ?? {})) {
    if (!exportedBones.has(clip.skeletonRootId)) continue;
    const tracks: KeyframeTrack[] = [];
    for (const [boneId, track] of Object.entries(clip.tracks)) {
      const bone = exportedBones.get(boneId);
      if (!bone) continue;
      if (track.translation?.length) {
        const times = track.translation.map(k => k.time);
        const values = track.translation.flatMap(k => k.value);
        tracks.push(new VectorKeyframeTrack(`${bone.uuid}.position`, times, values));
      }
      if (track.rotation?.length) {
        const times: number[] = [], values: number[] = [];
        let prevQuat: Quaternion | undefined;
        for (let seg = 0; seg < track.rotation.length - 1; seg++) {
          const a = track.rotation[seg], b = track.rotation[seg + 1];
          const qa = new Quaternion(...a.value).normalize();
          const qb = new Quaternion(...b.value).normalize();
          if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
          const angle = 2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb))));
          const steps = Math.max(1, Math.ceil(angle / MAX_QUAT_STEP_RAD));
          for (let i = seg === 0 ? 0 : 1; i <= steps; i++) {
            const f = i / steps;
            const q = qa.clone().slerp(qb, f).normalize();
            if (prevQuat && q.dot(prevQuat) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
            times.push(a.time + (b.time - a.time) * f);
            values.push(q.x, q.y, q.z, q.w);
            prevQuat = q;
          }
        }
        if (track.rotation.length === 1) {
          const q = new Quaternion(...track.rotation[0].value).normalize();
          times.push(track.rotation[0].time);
          values.push(q.x, q.y, q.z, q.w);
        }
        tracks.push(new QuaternionKeyframeTrack(`${bone.uuid}.quaternion`, times, values));
      }
      if (track.scale?.length) {
        const times = track.scale.map(k => k.time);
        const values = track.scale.flatMap(k => k.value);
        tracks.push(new VectorKeyframeTrack(`${bone.uuid}.scale`, times, values));
      }
    }
    if (!tracks.length) {
      const rootBone = exportedBones.get(clip.skeletonRootId)!;
      const q = rootBone.quaternion.clone().normalize();
      tracks.push(new QuaternionKeyframeTrack(
        `${rootBone.uuid}.quaternion`,
        [0, clip.duration],
        [q.x, q.y, q.z, q.w, q.x, q.y, q.z, q.w],
      ));
    }
    const anim = new AnimationClip(clip.name, clip.duration, tracks);
    anim.userData = { loop: clip.loop, strideMeters: clip.strideMeters };
    clips.push(anim);
  }
  return clips;
}

/** Share one glTF skins[] entry across main + LOD SkinnedMeshes bound to the identical Skeleton instance. */
export function registerSharedSkeletonWriter(writer: unknown): void {
  const w = writer as {
    processSkin?: (object: SkinnedMesh) => number | null;
    nodeMap?: Map<unknown, number>;
    json?: { nodes?: { skin?: number }[] };
  };
  if (typeof w.processSkin !== 'function') return;
  const skinIndexBySkeleton = new Map<Skeleton, number>();
  const original = w.processSkin.bind(w);
  w.processSkin = (object: SkinnedMesh) => {
    if (object.skeleton && skinIndexBySkeleton.has(object.skeleton)) {
      const idx = skinIndexBySkeleton.get(object.skeleton)!;
      const nodeIdx = w.nodeMap?.get(object);
      if (nodeIdx !== undefined && w.json?.nodes?.[nodeIdx]) {
        w.json.nodes[nodeIdx].skin = idx;
      }
      return idx;
    }
    const idx = original(object);
    if (object.skeleton && typeof idx === 'number') {
      skinIndexBySkeleton.set(object.skeleton, idx);
    }
    return idx;
  };
}
