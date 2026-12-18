import { Quaternion, Vector3 } from 'three';
import { collectSkeletonBoneIds } from './bones';
import { cloneDocument, newId, objectById, owns } from './helpers';
import type {
  BoneRotationKey,
  BoneTrack,
  CharacterClip,
  Project,
  Quat,
  SceneObject,
  Transform,
  Vec3,
} from './types';

export const CLIP_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MIN_CLIP_DURATION = 0.05;
export const MAX_CLIP_DURATION = 120;
export const EXPECTED_CHARACTER_CLIPS = ['idle', 'walk', 'carry-walk', 'shovel', 'hammer', 'wave'] as const;

function isFiniteVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
}

function isUnitQuat(v: unknown): v is Quat {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) return false;
  return Math.abs(Math.hypot(...v) - 1) <= 1e-4;
}

function vec3Equal(a: Vec3, b: Vec3, tol = 1e-5): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;
}

function quatEqual(a: Quat, b: Quat, tol = 1e-5): boolean {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  return Math.abs(Math.abs(dot) - 1) <= tol;
}

export function characterClipIssues(
  objectsById: Record<string, unknown>,
  clipsById: Record<string, unknown>,
): string[] {
  const issues: string[] = [];
  const namesBySkeleton = new Map<string, Set<string>>();

  for (const [clipId, raw] of Object.entries(clipsById)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(`Character clip "${clipId}" must be an object.`);
      continue;
    }
    const clip = raw as Partial<CharacterClip>;
    if (typeof clip.name !== 'string' || !CLIP_NAME_PATTERN.test(clip.name)) {
      issues.push(`Clip name "${String(clip.name)}" must be lower-case and hyphenated (e.g. idle, walk, carry-walk).`);
    }
    if (typeof clip.skeletonRootId !== 'string' || !owns(objectsById, clip.skeletonRootId)) {
      issues.push(`Clip "${clip.name ?? clipId}" references missing skeleton root "${String(clip.skeletonRootId)}".`);
      continue;
    }
    const rootObj = objectsById[clip.skeletonRootId] as SceneObject;
    if (!rootObj || rootObj.kind !== 'bone' || (rootObj.parentId !== null && (objectsById[rootObj.parentId] as SceneObject | undefined)?.kind === 'bone')) {
      issues.push(`Clip "${clip.name ?? clipId}" skeletonRootId must be a skeleton root bone.`);
      continue;
    }
    if (typeof clip.name === 'string') {
      const set = namesBySkeleton.get(clip.skeletonRootId) ?? new Set<string>();
      if (set.has(clip.name)) {
        issues.push(`Duplicate clip name "${clip.name}" on skeleton "${rootObj.name}".`);
      }
      set.add(clip.name);
      namesBySkeleton.set(clip.skeletonRootId, set);
    }
    if (typeof clip.duration !== 'number' || !Number.isFinite(clip.duration) ||
      clip.duration < MIN_CLIP_DURATION || clip.duration > MAX_CLIP_DURATION) {
      issues.push(`Clip "${clip.name}" duration must be between ${MIN_CLIP_DURATION} and ${MAX_CLIP_DURATION} seconds.`);
      continue;
    }
    if (typeof clip.loop !== 'boolean') {
      issues.push(`Clip "${clip.name}" loop flag must be boolean.`);
    }
    if (typeof clip.strideMeters !== 'number' || !Number.isFinite(clip.strideMeters) || clip.strideMeters < 0) {
      issues.push(`Clip "${clip.name}" strideMeters must be a finite non-negative number.`);
    }
    if (!clip.tracks || typeof clip.tracks !== 'object' || Array.isArray(clip.tracks)) {
      issues.push(`Clip "${clip.name}" tracks must be an object map.`);
      continue;
    }

    const validBoneIds = new Set<string>();
    const stack = [clip.skeletonRootId];
    while (stack.length) {
      const bId = stack.pop()!;
      if (validBoneIds.has(bId)) continue;
      const bObj = objectsById[bId] as SceneObject | undefined;
      if (!bObj || bObj.kind !== 'bone') continue;
      validBoneIds.add(bId);
      for (const c of bObj.childIds ?? []) stack.push(c);
    }

    for (const [boneId, rawTrack] of Object.entries(clip.tracks)) {
      if (!validBoneIds.has(boneId)) {
        issues.push(`Clip "${clip.name}" targets bone "${boneId}" outside skeleton "${rootObj.name}".`);
        continue;
      }
      if (!rawTrack || typeof rawTrack !== 'object' || Array.isArray(rawTrack)) {
        issues.push(`Clip "${clip.name}" track for "${boneId}" must be an object.`);
        continue;
      }
      const track = rawTrack as BoneTrack;
      const checkChannel = <T>(
        keys: { time: number; value: T }[] | undefined,
        channelName: string,
        validVal: (v: unknown) => v is T,
        equalVal: (a: T, b: T) => boolean,
      ) => {
        if (keys === undefined) return;
        if (!Array.isArray(keys) || keys.length < 1) {
          issues.push(`Clip "${clip.name}" ${channelName} channel must contain at least 1 keyframe.`);
          return;
        }
        let prevTime = -Infinity;
        for (const k of keys) {
          if (!k || typeof k !== 'object' || typeof k.time !== 'number' || !Number.isFinite(k.time) ||
            k.time < -1e-9 || k.time > clip.duration! + 1e-9 || k.time <= prevTime + 1e-9 || !validVal(k.value)) {
            issues.push(`Clip "${clip.name}" ${channelName} has invalid or out-of-order keyframe times/values.`);
            return;
          }
          prevTime = k.time;
        }
        if (clip.loop) {
          if (keys.length < 2 || Math.abs(keys[0].time) > 1e-6 || Math.abs(keys[keys.length - 1].time - clip.duration!) > 1e-6) {
            issues.push(`Looping clip "${clip.name}" ${channelName} must start at 0 and end at duration (${clip.duration}s).`);
            return;
          }
          if (!equalVal(keys[0].value, keys[keys.length - 1].value)) {
            issues.push(`Looping clip "${clip.name}" last frame must match its first frame on ${channelName} so playback wraps without a pop.`);
          }
        }
      };

      checkChannel(track.translation, 'translation', isFiniteVec3, vec3Equal);
      checkChannel(track.rotation, 'rotation', isUnitQuat, quatEqual);
      checkChannel(track.scale, 'scale', isFiniteVec3, vec3Equal);

      if ((clip.strideMeters ?? 0) > 0 && boneId === clip.skeletonRootId && track.translation?.length) {
        const restX = rootObj.transform.position[0];
        const restZ = rootObj.transform.position[2];
        const drifts = track.translation.some(
          k => Math.abs(k.value[0] - restX) > 1e-4 || Math.abs(k.value[2] - restZ) > 1e-4,
        );
        if (drifts) {
          issues.push(`In-place locomotion clip "${clip.name}" must keep the root bone at the origin in X/Z.`);
        }
      }
    }
  }
  return issues;
}

export function syncLoopEndpoints(clip: CharacterClip): CharacterClip {
  const next = cloneDocument(clip);
  if (!next.loop) return next;
  for (const track of Object.values(next.tracks)) {
    for (const key of ['translation', 'rotation', 'scale'] as const) {
      const channel = track[key];
      if (!channel?.length) continue;
      if (Math.abs(channel[0].time) > 1e-6) {
        channel.unshift({ time: 0, value: cloneDocument(channel[0].value) } as never);
      } else {
        channel[0].time = 0;
      }
      const firstVal = cloneDocument(channel[0].value);
      const last = channel[channel.length - 1];
      if (Math.abs(last.time - next.duration) <= 1e-6 && channel.length > 1) {
        last.time = next.duration;
        last.value = firstVal as never;
      } else {
        channel.push({ time: next.duration, value: firstVal } as never);
      }
    }
  }
  return next;
}

export function upsertCharacterClip(
  project: Project,
  input: Omit<CharacterClip, 'id'> & { id?: string },
): string {
  const id = input.id ?? newId();
  const normalizedTracks: Record<string, BoneTrack> = {};
  for (const [boneId, track] of Object.entries(input.tracks)) {
    const copy: BoneTrack = {};
    if (track.translation?.length) copy.translation = cloneDocument(track.translation);
    if (track.rotation?.length) {
      copy.rotation = track.rotation.map(k => {
        const norm = Math.hypot(...k.value) || 1;
        return { time: k.time, value: k.value.map(v => v / norm) as Quat };
      });
    }
    if (track.scale?.length) copy.scale = cloneDocument(track.scale);
    if (copy.translation || copy.rotation || copy.scale) normalizedTracks[boneId] = copy;
  }
  const candidate: CharacterClip = {
    id,
    name: input.name.trim(),
    skeletonRootId: input.skeletonRootId,
    duration: input.duration,
    loop: input.loop,
    strideMeters: input.strideMeters,
    tracks: normalizedTracks,
  };
  const nextMap = { ...(project.characterClipsById ?? {}), [id]: candidate };
  const issues = characterClipIssues(project.objectsById, nextMap);
  if (issues.length) throw new Error(issues.join(' '));
  project.characterClipsById = nextMap;
  return id;
}

export function deleteCharacterClip(project: Project, clipId: string): void {
  if (!project.characterClipsById?.[clipId]) throw new Error(`Character clip "${clipId}" does not exist.`);
  delete project.characterClipsById[clipId];
  if (!Object.keys(project.characterClipsById).length) delete project.characterClipsById;
}

function insertKey<T>(
  list: { time: number; value: T }[],
  time: number,
  value: T,
  duration: number,
  loop: boolean,
  restValue: T,
): { time: number; value: T }[] {
  const keys = list.map(k => ({ time: k.time, value: cloneDocument(k.value) }));
  const upsertAt = (t: number, val: T) => {
    const idx = keys.findIndex(k => Math.abs(k.time - t) <= 1e-4);
    if (idx >= 0) keys[idx] = { time: t, value: cloneDocument(val) };
    else keys.push({ time: t, value: cloneDocument(val) });
  };
  if (loop && keys.length === 0) {
    if (Math.abs(time) <= 1e-4 || Math.abs(time - duration) <= 1e-4) {
      upsertAt(0, value);
      upsertAt(duration, value);
    } else {
      upsertAt(0, restValue);
      upsertAt(time, value);
      upsertAt(duration, restValue);
    }
  } else if (loop && (Math.abs(time) <= 1e-4 || Math.abs(time - duration) <= 1e-4)) {
    upsertAt(0, value);
    upsertAt(duration, value);
  } else {
    upsertAt(time, value);
  }
  return keys.sort((a, b) => a.time - b.time);
}

export function captureCharacterKeyframe(
  project: Project,
  clipId: string,
  time: number,
  boneIds?: string[],
): void {
  const existing = project.characterClipsById?.[clipId];
  if (!existing) throw new Error(`Character clip "${clipId}" does not exist.`);
  if (!Number.isFinite(time) || time < 0 || time > existing.duration) {
    throw new Error(`Keyframe time must be within [0, ${existing.duration}] seconds.`);
  }
  const targets = boneIds?.length ? boneIds : collectSkeletonBoneIds(project, existing.skeletonRootId);
  const updated = cloneDocument(existing);
  for (const boneId of targets) {
    const bone = objectById(project, boneId);
    if (bone.kind !== 'bone') throw new Error(`Object "${bone.name}" is not a bone.`);
    const current = bone.bone?.pose ?? bone.transform;
    const rest = bone.transform;
    const track = updated.tracks[boneId] ?? {};
    const posMoved = !vec3Equal(current.position, rest.position) || !!track.translation?.length;
    const rotMoved = !quatEqual(current.rotation, rest.rotation) || !!track.rotation?.length;
    const scaleMoved = !vec3Equal(current.scale, rest.scale) || !!track.scale?.length;

    if (posMoved && !(updated.strideMeters > 0 && boneId === updated.skeletonRootId)) {
      track.translation = insertKey(track.translation ?? [], time, current.position, updated.duration, updated.loop, rest.position);
    } else if (posMoved && updated.strideMeters > 0 && boneId === updated.skeletonRootId) {
      const lockedPos: Vec3 = [rest.position[0], current.position[1], rest.position[2]];
      track.translation = insertKey(track.translation ?? [], time, lockedPos, updated.duration, updated.loop, rest.position);
    }
    if (rotMoved || (!posMoved && !scaleMoved)) {
      track.rotation = insertKey(track.rotation ?? [], time, current.rotation, updated.duration, updated.loop, rest.rotation);
    }
    if (scaleMoved) {
      track.scale = insertKey(track.scale ?? [], time, current.scale, updated.duration, updated.loop, rest.scale);
    }
    updated.tracks[boneId] = track;
  }
  upsertCharacterClip(project, updated);
}

function sampleVec3Keys(keys: readonly { time: number; value: Vec3 }[] | undefined, time: number, fallback: Vec3): Vec3 {
  if (!keys?.length) return [...fallback];
  if (time <= keys[0].time) return [...keys[0].value];
  const hi = keys.findIndex(k => k.time >= time);
  if (hi < 0) return [...keys[keys.length - 1].value];
  const a = keys[hi - 1], b = keys[hi];
  const t = b.time > a.time ? (time - a.time) / (b.time - a.time) : 0;
  return new Vector3(...a.value).lerp(new Vector3(...b.value), t).toArray();
}

function sampleQuatKeys(keys: readonly BoneRotationKey[] | undefined, time: number, fallback: Quat): Quat {
  if (!keys?.length) return [...fallback];
  if (time <= keys[0].time) return [...keys[0].value];
  const hi = keys.findIndex(k => k.time >= time);
  if (hi < 0) return [...keys[keys.length - 1].value];
  const a = keys[hi - 1], b = keys[hi];
  const t = b.time > a.time ? (time - a.time) / (b.time - a.time) : 0;
  const qa = new Quaternion(...a.value).normalize();
  const qb = new Quaternion(...b.value).normalize();
  if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
  return qa.slerp(qb, t).normalize().toArray() as Quat;
}

export function sampleCharacterClipPose(
  project: Project,
  clip: CharacterClip,
  time: number,
): Record<string, Transform> {
  const clamped = clip.loop && clip.duration > 0
    ? ((time % clip.duration) + clip.duration) % clip.duration
    : Math.max(0, Math.min(clip.duration, time));
  const poses: Record<string, Transform> = {};
  for (const boneId of collectSkeletonBoneIds(project, clip.skeletonRootId)) {
    const rest = objectById(project, boneId).transform;
    const track = clip.tracks[boneId];
    poses[boneId] = {
      position: sampleVec3Keys(track?.translation, clamped, rest.position),
      rotation: sampleQuatKeys(track?.rotation, clamped, rest.rotation),
      scale: sampleVec3Keys(track?.scale, clamped, rest.scale),
    };
  }
  return poses;
}
