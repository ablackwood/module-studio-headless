import type { CompiledMechanism, ControlValues, JointValues, SolveResult, Vec3 } from './types';
import { add, anchor, cross, dot, fail, inverse, localPoint, MechanismFailure, mul, norm, planeFrame, point, rotate, rotationForDirection, sub, unit, worldFrame } from './math';
import { planarProfileClearance } from './clearance';
import { sampleCyclicJoint } from './cyclic';

export function solveMechanism(m:CompiledMechanism,requested:ControlValues={},inputPose:JointValues={}): SolveResult {
  let constraintId: string|undefined;
  try {
    const controls:Record<string,number>={},pose:Record<string,number>={},residuals:Record<string,number>={},clearanceDistances:Record<string,number>={};
    for(const id of Object.keys(requested))if(!m.definition.controls.some(c=>c.id===id))fail('UNKNOWN_CONTROL',`Unknown control ${id}.`,{controlId:id});
    for(const c of m.definition.controls) {
      const v=requested[c.id]??c.defaultValue;
      if(!Number.isFinite(v))fail('CONTROL_LIMIT',`Control ${c.id} must be finite.`,{controlId:c.id});
      if(c.semantics==='bounded'&&(v<c.limits!.min||v>c.limits!.max))fail('CONTROL_LIMIT',`Control ${c.id} is outside limits.`,{controlId:c.id});
      controls[c.id]=v;
    }
    for(const [id,value] of Object.entries(inputPose)){
      if(!m.externalJointIds.includes(id))fail('EXTERNAL_INPUT',`Joint ${id} is not a declared external input.`,{jointId:id});
      const j=m.rig.objects[id].joint!;
      if(!Number.isFinite(value)||value<j.limits.min||value>j.limits.max)fail('JOINT_LIMIT',`External joint ${id} outside limits.`,{jointId:id});
      pose[id]=value;
    }
    const set=(id:string,value:number)=>{
      const j=m.rig.objects[id].joint!;
      if(!Number.isFinite(value))fail('JOINT_LIMIT',`Joint ${id} produced a nonfinite value.`,{jointId:id});
      if(!m.continuousJointIds.includes(id)&&(value<j.limits.min-1e-10||value>j.limits.max+1e-10))fail('JOINT_LIMIT',`Joint ${id} value ${value} outside [${j.limits.min}, ${j.limits.max}].`,{jointId:id});
      pose[id]=value;
    };
    for(const c of m.orderedConstraints) {
      constraintId=c.id;
      if(c.type==='directJoint'){set(c.jointId,controls[c.controlId]*(c.multiplier??1)+(c.offset??0));continue;}
      if(c.type==='cyclicJoint'){set(c.jointId,sampleCyclicJoint(c,controls[c.controlId]));continue;}
      const f=planeFrame(m,c.frame,pose),n=c.frame.normal,worldNormal=rotate(f.q,n),tol=c.tolerance??1e-6;
      const planar=(v:Vec3)=>{
        if(Math.abs(dot(v,n))>tol)fail('OUT_OF_PLANE',`Constraint ${c.id} inputs are outside plane.`);
      };
      if(c.type==='planarCylinder') {
        const a=localPoint(f,anchor(m,c.baseAnchorId,pose)),b=localPoint(f,anchor(m,c.targetAnchorId,pose)),v=sub(b,a),length=norm(v);
        planar(v);
        if(length<=tol)fail('ZERO_LENGTH',`Cylinder ${c.id} pin distance is zero.`);
        if(length<c.minLength-tol||length>c.maxLength+tol)fail('STROKE_LIMIT',`Cylinder ${c.id} pin distance ${length} is outside stroke.`);
        set(c.swivelJointId,rotationForDirection(m,c.swivelJointId,c.barrelAxis,rotate(f.q,v),pose,worldNormal,c.winding??0));
        const slider=(length-(c.lengthOffset??0))/(c.sliderScale??1);
        if(c.minOverlap!==undefined&&(c.overlapAtZero!-(c.overlapScale??1)*slider)<c.minOverlap-tol)
          fail('STROKE_LIMIT',`Cylinder ${c.id} has insufficient rod/barrel overlap.`);
        set(c.sliderJointId,slider);
        const error=norm(sub(anchor(m,c.tipAnchorId,pose),anchor(m,c.targetAnchorId,pose)))/f.s;
        residuals[c.id]=error;
        if(error>tol)fail('UNREACHABLE_LINKAGE',`Cylinder ${c.id} rod-tip closure residual ${error} exceeds ${tol}.`);
      } else {
        const r=localPoint(f,anchor(m,c.centerAnchorId,pose)),target=localPoint(f,anchor(m,c.targetAnchorId,pose)),v=sub(target,r),d=norm(v);
        planar(v);
        if(d<=tol)fail('SINGULAR_LINKAGE',`Four-bar ${c.id} circle centers coincide.`);
        const radius=c.rockerLength,length=c.linkLength;
        if(d>radius+length+tol||d<Math.abs(radius-length)-tol)fail('UNREACHABLE_LINKAGE',`Four-bar ${c.id} circles do not intersect.`);
        const cosine=(radius*radius+d*d-length*length)/(2*radius*d);
        if(cosine>1+tol/radius||cosine< -1-tol/radius)fail('UNREACHABLE_LINKAGE',`Four-bar ${c.id} cosine outside reach.`);
        const u=Math.max(-1,Math.min(1,cosine)),sine=Math.sqrt(Math.max(0,1-u*u));
        if(radius*sine<=tol)fail('SINGULAR_LINKAGE',`Four-bar ${c.id} is tangent (assembly branch is singular).`);
        const direction=unit(v),end=add(r,mul(add(mul(direction,u),mul(cross(n,direction),c.branch*sine)),radius));
        const endWorld=point(f,end),centerWorld=anchor(m,c.centerAnchorId,pose);
        const zeroPose={...pose,[c.rockerJointId]:0};
        const rockerZero=worldFrame(m.rig,c.rockerJointId,zeroPose);
        const localDirection=rotate(inverse(rockerZero.q),sub(anchor(m,c.rockerEndAnchorId,zeroPose),centerWorld));
        if(norm(localDirection)<=tol)fail('ZERO_LENGTH',`Four-bar ${c.id} rocker endpoint is zero.`);
        set(c.rockerJointId,rotationForDirection(m,c.rockerJointId,localDirection,sub(endWorld,centerWorld),pose,worldNormal,c.rockerWinding??0));
        const linkZeroPose={...pose,[c.linkJointId]:0},linkZero=worldFrame(m.rig,c.linkJointId,linkZeroPose);
        const linkDirection=rotate(inverse(linkZero.q),sub(anchor(m,c.linkEndAnchorId,linkZeroPose),linkZero.p));
        if(norm(linkDirection)<=tol)fail('ZERO_LENGTH',`Four-bar ${c.id} link endpoint is zero.`);
        set(c.linkJointId,rotationForDirection(m,c.linkJointId,linkDirection,sub(anchor(m,c.targetAnchorId,pose),linkZero.p),pose,worldNormal,c.linkWinding??0));
        const actualEnd=anchor(m,c.rockerEndAnchorId,pose),actualTarget=anchor(m,c.targetAnchorId,pose),linkOrigin=worldFrame(m.rig,c.linkJointId,pose).p;
        const error=Math.max(norm(sub(actualEnd,endWorld)),norm(sub(actualEnd,linkOrigin)),
          norm(sub(anchor(m,c.linkEndAnchorId,pose),actualTarget)),
          Math.abs(norm(sub(actualEnd,centerWorld))-radius*f.s),
          Math.abs(norm(sub(actualTarget,actualEnd))-length*f.s))/f.s;
        residuals[c.id]=error;
        if(error>tol)fail('UNREACHABLE_LINKAGE',`Four-bar ${c.id} closure residual ${error} exceeds ${tol}.`);
      }
    }
    constraintId=undefined;
    for(const rule of m.definition.clearance) {
      const distance=planarProfileClearance(m,rule,pose);clearanceDistances[rule.id]=distance;
      if(distance<=0||distance<rule.minDistance-1e-9)fail('CLEARANCE_FAILED',`Clearance ${rule.id} proxy separation ${distance} below ${rule.minDistance}.`);
    }
    return {ok:true,jointValues:Object.fromEntries(m.ownedJointIds.map(id=>[id,pose[id]])),controls,residuals,clearanceDistances,diagnostics:[]};
  } catch(error) {
    if(error instanceof MechanismFailure)return {ok:false,diagnostics:[{...error.diagnostic,mechanismId:m.definition.id,constraintId:error.diagnostic.constraintId??constraintId}]};
    throw error;
  }
}
