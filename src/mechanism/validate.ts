import type { CompileResult, DecodeResult, MechanismDefinition, RigDefinition, MechanismConstraint, MechanismDiagnostic } from './types';
import { norm } from './math';

type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => !!v && typeof v==='object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v==='number' && Number.isFinite(v);
const text = (v: unknown): v is string => typeof v==='string' && v.length>0 && v.length<=1024 && !['__proto__','constructor','prototype'].includes(v);
const tuple = (v: unknown,n: number): boolean => Array.isArray(v)&&v.length===n&&v.every(finite);
const list = (v: unknown,check: (v: unknown)=>boolean): boolean => Array.isArray(v)&&v.length<=10000&&v.every(check);
const limits = (v: unknown): boolean => object(v)&&finite(v.min)&&finite(v.max)&&v.min<=v.max;
const numbers = (v: unknown): boolean => object(v)&&Object.entries(v).every(([k,n])=>text(k)&&finite(n));
const plane = (v: unknown): boolean => object(v)&&text(v.objectId)&&tuple(v.normal,3)&&
  (v.position===undefined||tuple(v.position,3))&&(v.rotation===undefined||tuple(v.rotation,4));
const optionalNumbers = (v: Obj,keys: string[]) => keys.every(k=>v[k]===undefined||finite(v[k]));
const shapeFailure = <T>(message: string): DecodeResult<T> => ({ok:false,diagnostics:[{code:'INVALID_SHAPE',message}]});
function constraint(v: unknown): boolean {
  if (!object(v)||!text(v.id)) return false;
  if (v.type==='directJoint') return text(v.controlId)&&text(v.jointId)&&optionalNumbers(v,['multiplier','offset'])&&(v.continuous===undefined||typeof v.continuous==='boolean');
  if (v.type==='cyclicJoint') return text(v.controlId)&&text(v.jointId)&&finite(v.period)&&
    Array.isArray(v.keys)&&v.keys.length>=2&&v.keys.length<=256&&v.keys.every(k=>object(k)&&finite(k.phase)&&finite(k.value)&&
      (k.easing===undefined||['linear','easeInOut'].includes(k.easing as string)));
  if (!plane(v.frame)||!optionalNumbers(v,['tolerance'])) return false;
  if (v.type==='planarCylinder') return ['baseAnchorId','targetAnchorId','tipAnchorId','swivelJointId','sliderJointId'].every(k=>text(v[k]))&&
    tuple(v.barrelAxis,3)&&finite(v.minLength)&&finite(v.maxLength)&&optionalNumbers(v,['sliderScale','lengthOffset','overlapAtZero','overlapScale','minOverlap','winding']);
  if (v.type==='planarFourBar') return ['centerAnchorId','targetAnchorId','rockerEndAnchorId','linkEndAnchorId','rockerJointId','linkJointId'].every(k=>text(v[k]))&&
    finite(v.rockerLength)&&finite(v.linkLength)&&(v.branch===1||v.branch===-1)&&optionalNumbers(v,['rockerWinding','linkWinding']);
  return false;
}
export function decodeMechanismDefinition(v: unknown): DecodeResult<MechanismDefinition> {
  if (object(v)&&v.version!==1) return {ok:false,diagnostics:[{code:'UNSUPPORTED_VERSION',message:'Mechanism version must be 1.'}]};
  if (!object(v)||!['id','name','rootId'].every(k=>text(v[k]))||
    !list(v.controls,c=>object(c)&&text(c.id)&&text(c.name)&&['rad','m','unitless'].includes(c.unit as string)&&finite(c.defaultValue)&&
      ['bounded','continuous'].includes(c.semantics as string)&&(c.semantics==='continuous'||limits(c.limits))&&(c.limits===undefined||limits(c.limits)))||
    !list(v.anchors,a=>object(a)&&text(a.id)&&text(a.objectId)&&tuple(a.position,3))||
    !list(v.constraints,constraint)||
    !list(v.groups,g=>object(g)&&text(g.id)&&text(g.name)&&list(g.controlIds,text)&&list(g.jointIds,text))||
    !list(v.poses,p=>object(p)&&text(p.id)&&text(p.name)&&numbers(p.controls))||
    !list(v.actions,a=>object(a)&&text(a.id)&&text(a.name)&&finite(a.duration)&&a.duration>0&&list(a.groupIds,text)&&['hold','loop'].includes(a.endBehavior as string)&&
      list(a.curves,c=>object(c)&&text(c.controlId)&&list(c.keys,k=>object(k)&&finite(k.time)&&finite(k.value)&&(k.easing===undefined||['linear','easeInOut','step'].includes(k.easing as string)))))||
    !list(v.clearance,c=>object(c)&&text(c.id)&&c.type==='planarProfiles'&&plane(c.frame)&&finite(c.minDistance)&&
      [c.a,c.b].every(p=>object(p)&&text(p.objectId)&&Array.isArray(p.vertices)&&p.vertices.length>=3&&list(p.vertices,x=>tuple(x,3))&&(p.thickness===undefined||(finite(p.thickness)&&p.thickness>=0))))||
    (v.externalJointIds!==undefined&&!list(v.externalJointIds,text)))
    return shapeFailure('Malformed mechanism definition, tuple, constraint, control, or action.');
  return {ok:true,value:structuredClone(v) as unknown as MechanismDefinition};
}
export function decodeRigDefinition(v: unknown): DecodeResult<RigDefinition> {
  if (!object(v)||!object(v.objects)||Object.keys(v.objects).length>100000||
    !Object.entries(v.objects).every(([id,o])=>text(id)&&object(o)&&o.id===id&&(o.parentId===null||text(o.parentId))&&object(o.transform)&&
      tuple(o.transform.position,3)&&tuple(o.transform.rotation,4)&&tuple(o.transform.scale,3)&&
      (o.joint===undefined||(object(o.joint)&&['rotate','translate'].includes(o.joint.motion as string)&&tuple(o.joint.axis,3)&&finite(o.joint.restValue)&&limits(o.joint.limits)))))
    return shapeFailure('Malformed zero-frame rig.');
  return {ok:true,value:structuredClone(v) as unknown as RigDefinition};
}
export function outputs(c: MechanismConstraint): string[] {
  return c.type==='directJoint'||c.type==='cyclicJoint'?[c.jointId]:c.type==='planarCylinder'?[c.swivelJointId,c.sliderJointId]:[c.rockerJointId,c.linkJointId];
}
/** Residual-only end anchors deliberately do not participate in graph inputs. */
export function inputAnchors(c: MechanismConstraint): string[] {
  return c.type==='directJoint'||c.type==='cyclicJoint'?[]:c.type==='planarCylinder'?[c.baseAnchorId,c.targetAnchorId]:[c.centerAnchorId,c.targetAnchorId];
}
export function compileMechanism(definition: MechanismDefinition,rig: RigDefinition): CompileResult {
  const dd = decodeMechanismDefinition(definition), rr = decodeRigDefinition(rig);
  if (!dd.ok) return dd;
  if (!rr.ok) return rr;
  const d=dd.value,r=rr.value, diagnostics: MechanismDiagnostic[]=[];
  const issue = (code: MechanismDiagnostic['code'],message: string) => diagnostics.push({code,message,mechanismId:d.id});
  const ancestors = (id: string): string[] => {
    const chain: string[]=[];
    while (id) {
      if (chain.includes(id)) { issue('DEPENDENCY_CYCLE',`Hierarchy cycle at ${id}.`); break; }
      const o=r.objects[id];
      if (!o) {issue('MISSING_BINDING',`Object ${id} missing.`);break;}
      chain.push(id); id=o.parentId??'';
    }
    return chain;
  };
  if (!r.objects[d.rootId]) issue('MISSING_BINDING',`Root ${d.rootId} missing.`);
  const referenced = new Set<string>([d.rootId]);
  const writers = new Map<string,MechanismConstraint>(), controls = new Map(d.controls.map(c=>[c.id,c]));
  const unique = (items: {id:string}[],label:string) => { if (new Set(items.map(x=>x.id)).size!==items.length) issue('INVALID_SHAPE',`Duplicate ${label} ID.`); };
  for (const [arr,label] of [[d.controls,'control'],[d.anchors,'anchor'],[d.constraints,'constraint'],[d.groups,'group'],[d.actions,'action'],[d.poses,'pose'],[d.clearance,'clearance']] as const) unique(arr,label);
  const anchors = new Map(d.anchors.map(a=>[a.id,a]));
  const joint = (id: string,motion?: string) => {
    referenced.add(id);
    if (!r.objects[id]?.joint || (motion&&r.objects[id].joint!.motion!==motion)) issue('MISSING_BINDING',`Joint ${id} missing or wrong motion.`);
  };
  for (const c of d.controls) if (c.semantics==='bounded' && (c.defaultValue<c.limits!.min||c.defaultValue>c.limits!.max)) issue('CONTROL_LIMIT',`Default ${c.id} outside limits.`);
  for (const a of d.anchors) referenced.add(a.objectId);
  for (const c of d.constraints) {
    for (const id of outputs(c)) {joint(id); if (writers.has(id)) issue('DUPLICATE_WRITER',`Joint ${id} has competing constraints.`);writers.set(id,c);}
    if (c.type==='directJoint'||c.type==='cyclicJoint') {
      if (!controls.has(c.controlId)) issue('MISSING_BINDING',`Control ${c.controlId} missing.`);
      if (c.type==='directJoint'&&c.continuous && (r.objects[c.jointId]?.joint?.motion!=='rotate'||controls.get(c.controlId)?.semantics!=='continuous'))
        issue('INVALID_SHAPE','Continuous direct mappings require continuous controls and rotation joints.');
      if(c.type==='cyclicJoint'){
        const limits=r.objects[c.jointId]?.joint?.limits;
        if(c.period<=0||controls.get(c.controlId)?.semantics!=='continuous'||c.keys[0].phase!==0||
          c.keys[c.keys.length-1].phase!==c.period||c.keys.some((k,i)=>k.phase<0||k.phase>c.period||
            (i>0&&k.phase<=c.keys[i-1].phase)||(limits&&(k.value<limits.min||k.value>limits.max))))
          issue('INVALID_SHAPE',`Cyclic joint ${c.id} requires a positive complete cycle, continuous control, ordered keys and in-limit values.`);
      }
    } else {
      referenced.add(c.frame.objectId);
      if (Math.abs(norm(c.frame.normal)-1)>1e-7) issue('UNSUPPORTED_FRAME',`Constraint ${c.id} normal must be unit.`);
      if (c.frame.rotation && Math.abs(Math.hypot(...c.frame.rotation)-1)>1e-7) issue('UNSUPPORTED_FRAME',`Constraint ${c.id} rotation must be unit.`);
      const ids=c.type==='planarCylinder'?[c.baseAnchorId,c.targetAnchorId,c.tipAnchorId]:[c.centerAnchorId,c.targetAnchorId,c.rockerEndAnchorId,c.linkEndAnchorId];
      for (const id of ids) if (!anchors.has(id)) issue('MISSING_BINDING',`Anchor ${id} missing.`);
      if ((c.tolerance??1e-6)<=0) issue('INVALID_SHAPE',`Constraint ${c.id} tolerance must be positive.`);
      if (c.type==='planarCylinder') {
        joint(c.swivelJointId,'rotate');joint(c.sliderJointId,'translate');
        if (Math.abs(norm(c.barrelAxis)-1)>1e-7||c.minLength<0||c.maxLength<c.minLength||(c.sliderScale??1)===0)
          issue('INVALID_SHAPE',`Cylinder ${c.id} has invalid calibration.`);
        if ((c.minOverlap!==undefined)&&(c.overlapAtZero===undefined)) issue('INVALID_SHAPE',`Cylinder ${c.id} overlap calibration missing.`);
      } else {joint(c.rockerJointId,'rotate');joint(c.linkJointId,'rotate');
        if (c.rockerLength<=0||c.linkLength<=0) issue('ZERO_LENGTH',`Four-bar ${c.id} lengths must be positive.`);
      }
    }
  }
  const external=d.externalJointIds??[];
  for (const id of external) {joint(id);if (writers.has(id)) issue('DUPLICATE_WRITER',`External joint ${id} is owned.`);}
  if (new Set(external).size!==external.length) issue('INVALID_SHAPE','Duplicate external input.');
  const groupedJoints=new Set<string>(),groupedControls=new Set<string>();
  for (const g of d.groups) {
    for (const id of g.jointIds) { if (!writers.has(id)) issue('MISSING_BINDING',`Group ${g.id} joint ${id} not owned.`);if(groupedJoints.has(id))issue('DUPLICATE_WRITER',`Joint ${id} belongs to multiple groups.`);groupedJoints.add(id); }
    for (const id of g.controlIds) {if(!controls.has(id))issue('MISSING_BINDING',`Group ${g.id} control ${id} missing.`);if(groupedControls.has(id))issue('DUPLICATE_WRITER',`Control ${id} belongs to multiple groups.`);groupedControls.add(id);}
    for(const c of d.constraints) {
      const ids=outputs(c);
      if(ids.some(id=>g.jointIds.includes(id))&&!ids.every(id=>g.jointIds.includes(id)))issue('DUPLICATE_WRITER',`Group ${g.id} splits constraint ${c.id} output ownership.`);
      if((c.type==='directJoint'||c.type==='cyclicJoint')&&g.jointIds.includes(c.jointId)&&!g.controlIds.includes(c.controlId))
        issue('MISSING_BINDING',`Group ${g.id} must own control ${c.controlId} of its driving joint.`);
      if((c.type==='directJoint'||c.type==='cyclicJoint')&&g.controlIds.includes(c.controlId)&&!g.jointIds.includes(c.jointId))
        issue('MISSING_BINDING',`Group ${g.id} omits joint ${c.jointId} driven by its control.`);
    }
  }
  for (const p of d.poses) if (Object.keys(p.controls).length!==controls.size||Object.entries(p.controls).some(([id,v])=>!controls.has(id)||(controls.get(id)!.semantics==='bounded'&&(v<controls.get(id)!.limits!.min||v>controls.get(id)!.limits!.max))))issue('CONTROL_LIMIT',`Pose ${p.id} must supply complete valid controls.`);
  for (const a of d.actions) {
    const owned=new Set(a.groupIds.flatMap(id=>d.groups.find(g=>g.id===id)?.controlIds??[]));
    if (a.groupIds.some(id=>!d.groups.some(g=>g.id===id))||new Set(a.groupIds).size!==a.groupIds.length) issue('INVALID_ACTION',`Action ${a.id} group missing or duplicated.`);
    if (new Set(a.curves.map(c=>c.controlId)).size!==a.curves.length) issue('ACTION_CONFLICT',`Action ${a.id} duplicate control curves.`);
    for (const curve of a.curves) {
      if (!owned.has(curve.controlId)||!controls.has(curve.controlId))issue('INVALID_ACTION',`Action ${a.id} does not own ${curve.controlId}.`);
      if (!curve.keys.length||curve.keys.some((k,i)=>k.time<0||k.time>a.duration||(i>0&&k.time<=curve.keys[i-1].time)))issue('INVALID_ACTION',`Action ${a.id} keys must be strictly ordered within duration.`);
    }
  }
  for (const c of d.clearance) {
    referenced.add(c.frame.objectId);referenced.add(c.a.objectId);referenced.add(c.b.objectId);
    if(c.minDistance<0||Math.abs(norm(c.frame.normal)-1)>1e-7||(c.frame.rotation&&Math.abs(Math.hypot(...c.frame.rotation)-1)>1e-7))issue('INVALID_SHAPE',`Clearance ${c.id} is invalid.`);
  }
  for (const id of referenced) {
    const chain=ancestors(id);
    if (!chain.includes(d.rootId) && id!==d.rootId) issue('MISSING_BINDING',`Object ${id} is outside mechanism root.`);
    for (const ancestor of chain) {
      const o=r.objects[ancestor],t=o.transform;
      if(t.scale.some(v=>v<=0)||Math.max(...t.scale)-Math.min(...t.scale)>1e-9*Math.max(...t.scale)||Math.abs(Math.hypot(...t.rotation)-1)>1e-7)
        issue('UNSUPPORTED_FRAME',`Object ${ancestor} requires uniform positive scale and unit quaternion.`);
      if(o.joint&&Math.abs(norm(o.joint.axis)-1)>1e-7)issue('UNSUPPORTED_FRAME',`Joint ${ancestor} axis must be unit.`);
      if(o.joint&&(o.joint.restValue<o.joint.limits.min||o.joint.restValue>o.joint.limits.max))issue('JOINT_LIMIT',`Joint ${ancestor} rest outside limits.`);
    }
  }
  const dependencies = new Map<MechanismConstraint,Set<MechanismConstraint>>();
  for (const c of d.constraints) {
    const inputs=inputAnchors(c).map(id=>anchors.get(id)?.objectId).filter((x):x is string=>!!x);
    if(c.type!=='directJoint'&&c.type!=='cyclicJoint') {
      // Moving parents are inputs; each block's own output is solved internally.
      for(const id of outputs(c)) if(r.objects[id]?.parentId)inputs.push(r.objects[id].parentId!);
    }
    const deps=new Set<MechanismConstraint>();
    const frameAncestors=c.type==='directJoint'||c.type==='cyclicJoint'?[]:ancestors(c.frame.objectId);
    for (const id of inputs) {
      const inputAncestors=ancestors(id);
      // A rigid common ancestor moves both geometry and solve frame together:
      // it affects world placement, not the block's internal scalar solution.
      const relativeAncestors=[...inputAncestors.filter(a=>!frameAncestors.includes(a)),
        ...frameAncestors.filter(a=>!inputAncestors.includes(a))];
      for (const ancestor of relativeAncestors) {
      const writer=writers.get(ancestor);
      if(writer && writer!==c)deps.add(writer);
      if(writer===c && inputAnchors(c).some(a=>{
        const binding=anchors.get(a);
        if(!binding||!ancestors(binding.objectId).includes(ancestor))return false;
        // A pin authored on its own hinge origin is invariant under that hinge.
        return !(binding.objectId===ancestor&&norm(binding.position)<1e-12&&r.objects[ancestor].joint?.motion==='rotate');
      }))
        issue('DEPENDENCY_CYCLE',`Constraint ${c.id} uses its own follower as an input target.`);
      }
    }
    dependencies.set(c,deps);
  }
  const jointGroup=new Map(d.groups.flatMap(g=>g.jointIds.map(id=>[id,g.id] as const)));
  for(const [c,deps] of dependencies)for(const dependency of deps){
    const outGroup=jointGroup.get(outputs(c)[0]),inputGroup=jointGroup.get(outputs(dependency)[0]);
    if((outGroup||inputGroup)&&outGroup!==inputGroup)
      issue('MISSING_BINDING',`Dependent constraints ${dependency.id} and ${c.id} must belong to one ownership group.`);
  }
  const ordered: MechanismConstraint[]=[];
  while(ordered.length<d.constraints.length) {
    const next=d.constraints.find(c=>!ordered.includes(c)&&[...dependencies.get(c)!].every(dep=>ordered.includes(dep)));
    if(!next){issue('DEPENDENCY_CYCLE','Constraint dependency cycle.');break;} ordered.push(next);
  }
  if(diagnostics.length)return {ok:false,diagnostics};
  return {ok:true,mechanism:{definition:d,rig:r,orderedConstraints:ordered,ownedJointIds:[...writers.keys()],externalJointIds:[...external],
    constraintDependencies:new Map([...dependencies].map(([constraint,deps])=>[constraint.id,[...deps].map(dep=>dep.id)])),
    continuousJointIds:d.constraints.filter((c)=>c.type==='directJoint'&&c.continuous).flatMap(outputs)},diagnostics:[]};
}
