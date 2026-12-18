import { Quaternion, Vector3 } from 'three';

export interface RuntimeTransform {
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
}

export interface RuntimeJoint {
  axis: [number, number, number];
  motion: 'rotate' | 'translate';
  restValue: number;
  limits: { min: number; max: number };
  continuous?: boolean;
}

/** Absolute zero-frame composition, never relative to the GLB's already-posed rest. */
export function mechanismJointTransform(zero: RuntimeTransform, joint: RuntimeJoint, value: number): RuntimeTransform {
  if (!Number.isFinite(value)) throw new Error('Joint scalar must be finite.');
  const rotation = new Quaternion(...zero.rotation);
  const position = new Vector3(...zero.position);
  const axis = new Vector3(...joint.axis);
  if (joint.motion === 'rotate') {
    const angle = joint.continuous ? value % (Math.PI * 2) : value;
    rotation.multiply(new Quaternion().setFromAxisAngle(axis, angle)).normalize();
  } else {
    position.add(axis.multiplyScalar(value * zero.scale[0]).applyQuaternion(rotation));
  }
  return { position: position.toArray(), rotation: rotation.toArray(), scale: [...zero.scale] };
}

export function transformsAgree(a: RuntimeTransform, b: RuntimeTransform, tolerance = 1e-5): boolean {
  return a.position.every((value, index) => Math.abs(value - b.position[index]) <= tolerance) &&
    a.scale.every((value, index) => Math.abs(value - b.scale[index]) <= tolerance) &&
    1 - Math.abs(new Quaternion(...a.rotation).normalize().dot(new Quaternion(...b.rotation).normalize())) <= tolerance * tolerance;
}
