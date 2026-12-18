import type { CompiledMechanism, DiagnosticCode, JointValues, MechanismDiagnostic, PlanarFrame, Quat, RigDefinition, Vec3 } from './types';

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
export const mul = (a: Vec3, n: number): Vec3 => [a[0]*n,a[1]*n,a[2]*n];
export const dot = (a: Vec3,b: Vec3) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const cross = (a: Vec3,b: Vec3): Vec3 => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const norm = (a: Vec3) => Math.hypot(...a);
export const unit = (a: Vec3): Vec3 => mul(a,1/norm(a));
export function qmul(a: Quat,b: Quat): Quat {
  return [a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],
    a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
    a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],
    a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];
}
export const inverse = (q: Quat): Quat => [-q[0],-q[1],-q[2],q[3]];
export function rotate(q: Quat,v: Vec3): Vec3 {
  const t = mul(cross([q[0],q[1],q[2]],v),2);
  return add(v,add(mul(t,q[3]),cross([q[0],q[1],q[2]],t)));
}
export class MechanismFailure extends Error {
  diagnostic: MechanismDiagnostic;
  constructor(code: DiagnosticCode,message: string, details: Partial<MechanismDiagnostic> = {}) {
    super(message); this.diagnostic = {code,message,...details};
  }
}
export function fail(code: DiagnosticCode,message: string, details: Partial<MechanismDiagnostic> = {}): never {
  throw new MechanismFailure(code,message,details);
}
export interface WorldFrame { p: Vec3; q: Quat; s: number }
function checkedFrame(f:WorldFrame,id:string):WorldFrame {
  if(!Number.isFinite(f.s)||f.s<=0||f.p.some(v=>!Number.isFinite(v))||f.q.some(v=>!Number.isFinite(v)))
    fail('UNSUPPORTED_FRAME',`Object ${id} hierarchy overflows a finite transform.`);
  return f;
}
export function worldFrame(rig: RigDefinition,id: string,pose: JointValues, zeroId?: string): WorldFrame {
  const object = rig.objects[id];
  if (!object) fail('MISSING_BINDING',`Object ${id} is missing.`);
  const t = object.transform, scale = t.scale;
  if (scale.some(v=>!Number.isFinite(v)||v<=0) || Math.max(...scale)-Math.min(...scale)>1e-9*Math.max(...scale))
    fail('UNSUPPORTED_FRAME',`Object ${id} requires positive uniform scale.`);
  let p: Vec3 = [...t.position], q: Quat = [...t.rotation];
  const j = object.joint;
  if (j) {
    const value = id===zeroId ? 0 : pose[id] ?? j.restValue;
    if (j.motion==='rotate') {
      const a = mul(j.axis,Math.sin(value/2));
      q = qmul(q,[...a,Math.cos(value/2)]);
    } else p = add(p,rotate(q,mul(j.axis,value*scale[0])));
  }
  if (!object.parentId) return checkedFrame({p,q,s:scale[0]},id);
  const parent = worldFrame(rig,object.parentId,pose,zeroId);
  return checkedFrame({p:add(parent.p,rotate(parent.q,mul(p,parent.s))),q:qmul(parent.q,q),s:parent.s*scale[0]},id);
}
export const point = (f: WorldFrame,p: Vec3): Vec3 => add(f.p,rotate(f.q,mul(p,f.s)));
export const localPoint = (f: WorldFrame,p: Vec3): Vec3 => mul(rotate(inverse(f.q),sub(p,f.p)),1/f.s);
export function planeFrame(m: CompiledMechanism,plane: PlanarFrame,pose: JointValues): WorldFrame {
  const base = worldFrame(m.rig,plane.objectId,pose);
  return {p:point(base,plane.position??[0,0,0]),q:qmul(base.q,plane.rotation??[0,0,0,1]),s:base.s};
}
export function anchor(m: CompiledMechanism,id: string,pose: JointValues): Vec3 {
  const a = m.definition.anchors.find(v=>v.id===id);
  if (!a) fail('MISSING_BINDING',`Anchor ${id} is missing.`);
  return point(worldFrame(m.rig,a.objectId,pose),a.position);
}
export function angle(from: Vec3,to: Vec3,axis: Vec3,center=0): number {
  const raw = Math.atan2(dot(axis,cross(from,to)),dot(from,to));
  return raw + 2*Math.PI*Math.round((center-raw)/(2*Math.PI));
}
export function rotationForDirection(m: CompiledMechanism,id: string,localDirection: Vec3,desired: Vec3,pose: JointValues,normal: Vec3,center=0): number {
  const zero = worldFrame(m.rig,id,pose,id);
  const axis = rotate(zero.q,m.rig.objects[id].joint!.axis);
  if (Math.abs(Math.abs(dot(axis,normal))-1)>1e-7) fail('UNSUPPORTED_FRAME',`Joint ${id} axis is not parallel to plane.`,{jointId:id});
  const from = rotate(zero.q,localDirection);
  if (Math.abs(dot(unit(from),axis))>1e-7 || Math.abs(dot(unit(desired),axis))>1e-7)
    fail('OUT_OF_PLANE',`Joint ${id} direction leaves hinge plane.`,{jointId:id});
  return angle(from,desired,axis,center);
}
