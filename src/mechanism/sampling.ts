import type { BakeOptions, BakeResult, CompiledMechanism, ControlValues, JointValues, MechanismAction, MechanismDiagnostic } from './types';
import { anchor, dot, fail, localPoint, MechanismFailure, norm, planeFrame, sub, worldFrame } from './math';
import { solveMechanism } from './solve';
import { planarProfileClearance } from './clearance';

export type ControlSampleResult = {ok:true;controls:Record<string,number>}|{ok:false;diagnostics:MechanismDiagnostic[]};
function actionDiagnostics(m:CompiledMechanism,action:MechanismAction):MechanismDiagnostic[] {
  const owned=new Set(action.groupIds.flatMap(id=>m.definition.groups.find(g=>g.id===id)?.controlIds??[]));
  const invalid=!Number.isFinite(action.duration)||action.duration<=0||
    action.groupIds.some(id=>!m.definition.groups.some(g=>g.id===id))||
    new Set(action.groupIds).size!==action.groupIds.length||
    new Set(action.curves.map(c=>c.controlId)).size!==action.curves.length||
    action.curves.some(c=>!owned.has(c.controlId)||!c.keys.length||c.keys.some((k,i)=>
      !Number.isFinite(k.time)||!Number.isFinite(k.value)||k.time<0||k.time>action.duration||
      (i>0&&k.time<=c.keys[i-1].time)));
  return invalid?[{code:'INVALID_ACTION',message:'Action requires valid groups, uniquely owned controls and finite ordered keys within its duration.',actionId:action.id}]:[];
}
export function sampleActionControls(m:CompiledMechanism,action:MechanismAction,time:number,base:ControlValues={}):ControlSampleResult {
  return sampleActionControlsAt(m,action,time,base);
}
/** The left limit is used by STEP baking; it is evaluated exactly, without epsilon time offsets. */
function sampleActionControlsAt(m:CompiledMechanism,action:MechanismAction,time:number,base:ControlValues={},beforeKey=false):ControlSampleResult {
  const diagnostics=actionDiagnostics(m,action);
  if(diagnostics.length)return {ok:false,diagnostics};
  const unknown=Object.keys(base).find(id=>!m.definition.controls.some(c=>c.id===id));
  if(unknown)return {ok:false,diagnostics:[{code:'UNKNOWN_CONTROL',message:`Unknown base control ${unknown}.`,controlId:unknown}]};
  if(!Number.isFinite(time)||time<0)return {ok:false,diagnostics:[{code:'INVALID_ACTION',message:'Action time must be finite and nonnegative.',actionId:action.id,time}]};
  const controls:Record<string,number>=Object.fromEntries(m.definition.controls.map(c=>[c.id,base[c.id]??c.defaultValue]));
  const t=action.endBehavior==='loop'?time%action.duration:Math.min(time,action.duration);
  const cycles=action.endBehavior==='loop'?Math.floor(time/action.duration):0;
  if(!Number.isFinite(t)||action.duration<=0)return {ok:false,diagnostics:[{code:'INVALID_ACTION',message:'Action duration must be positive.',actionId:action.id}]};
  for(const curve of action.curves) {
    const keys=curve.keys;
    if(!keys.length)return {ok:false,diagnostics:[{code:'INVALID_ACTION',message:'Action curve is empty.',actionId:action.id}]};
    let value=keys[0].value;
    if(t>keys[keys.length-1].time||(!beforeKey&&t===keys[keys.length-1].time))value=keys[keys.length-1].value;
    else if(t>keys[0].time){
      const i=keys.findIndex(k=>beforeKey?k.time>=t:k.time>t),a=keys[i-1],b=keys[i];
      let u=(t-a.time)/(b.time-a.time);
      if(a.easing==='easeInOut')u=u*u*(3-2*u);
      if(a.easing==='step')u=0;
      value=a.value+(b.value-a.value)*u;
    }
    if(cycles&&m.definition.controls.find(c=>c.id===curve.controlId)?.semantics==='continuous')
      value+=cycles*(keys[keys.length-1].value-keys[0].value);
    if(!Number.isFinite(value))return {ok:false,diagnostics:[{code:'CONTROL_LIMIT',message:'Sampled continuous action phase overflowed.',actionId:action.id,time,controlId:curve.controlId}]};
    controls[curve.controlId]=value;
  }
  return {ok:true,controls};
}
export function resolveActionControls(m:CompiledMechanism,states:readonly {action:MechanismAction;time:number}[],base:ControlValues={}):ControlSampleResult {
  let controls:Record<string,number>=Object.fromEntries(m.definition.controls.map(c=>[c.id,base[c.id]??c.defaultValue]));
  const groups=new Set<string>(),writers=new Set<string>();
  for(const state of states){
    const diagnostics=actionDiagnostics(m,state.action);
    if(diagnostics.length)return {ok:false,diagnostics};
    const owned=state.action.groupIds.flatMap(id=>m.definition.groups.find(g=>g.id===id)?.controlIds??[]);
    if(state.action.groupIds.some(g=>groups.has(g))||owned.some(id=>writers.has(id)))
      return {ok:false,diagnostics:[{code:'ACTION_CONFLICT',message:'Concurrent actions own overlapping groups or controls.',actionId:state.action.id}]};
    state.action.groupIds.forEach(g=>groups.add(g));owned.forEach(id=>writers.add(id));
    const sample=sampleActionControls(m,state.action,state.time,controls);if(!sample.ok)return sample;
    controls=sample.controls;
  }
  return {ok:true,controls};
}
/** Residual measured on an interpolated scalar pose, not a freshly closed analytic solution. */
export function poseClosureResidual(m:CompiledMechanism,pose:JointValues):number {
  let error=0;
  for(const c of m.orderedConstraints)if(c.type!=='directJoint'&&c.type!=='cyclicJoint'){
    const f=planeFrame(m,c.frame,pose);
    if(c.type==='planarCylinder'){
      const a=anchor(m,c.baseAnchorId,pose),b=anchor(m,c.targetAnchorId,pose);
      const physical=norm(sub(a,b))/f.s;
      error=Math.max(error,norm(sub(anchor(m,c.tipAnchorId,pose),b))/f.s);
      if(physical<c.minLength||physical>c.maxLength)error=Infinity;
      if(c.minOverlap!==undefined&&c.overlapAtZero!-(c.overlapScale??1)*pose[c.sliderJointId]<c.minOverlap)error=Infinity;
      if(Math.abs(dot(sub(localPoint(f,b),localPoint(f,a)),c.frame.normal))>(c.tolerance??1e-6))error=Infinity;
    }else{
      const r=anchor(m,c.centerAnchorId,pose),d=anchor(m,c.rockerEndAnchorId,pose),b=anchor(m,c.targetAnchorId,pose);
      error=Math.max(error,norm(sub(anchor(m,c.linkEndAnchorId,pose),b))/f.s,
        norm(sub(worldFrame(m.rig,c.linkJointId,pose).p,d))/f.s,
        Math.abs(norm(sub(d,r))/f.s-c.rockerLength),Math.abs(norm(sub(b,d))/f.s-c.linkLength));
    }
  }
  for(const c of m.definition.clearance)if(planarProfileClearance(m,c,pose)<c.minDistance)error=Infinity;
  return error;
}
export function bakeMechanismAction(m:CompiledMechanism,action:MechanismAction,options:BakeOptions={},base:ControlValues={},inputPose:JointValues={}):BakeResult {
  const position=options.positionTolerance??0.0005,angle=options.angleTolerance??0.001,closure=options.closureTolerance??0.002;
  const maxSamples=options.maxSamples??8192,maxDepth=options.maxDepth??20,maxEvaluations=options.maxEvaluations??100000,maxStep=options.maxTimeStep??0.1;
  let time=0;
  try {
    if([position,angle,closure,maxStep].some(v=>!Number.isFinite(v)||v<=0)||[maxSamples,maxDepth,maxEvaluations].some(v=>!Number.isInteger(v)||v<1)||maxSamples>100000||maxDepth>30||maxEvaluations>1000000)
      fail('INVALID_ACTION','Bake tolerances and budgets must be finite, positive and bounded.');
    const groupIds=new Set(action.groupIds),ids=m.definition.groups.filter(g=>groupIds.has(g.id)).flatMap(g=>g.jointIds);
    if(!ids.length||new Set(ids).size!==ids.length||action.groupIds.some(id=>!m.definition.groups.some(g=>g.id===id)))fail('INVALID_ACTION','Bake requires valid nonoverlapping ownership groups.');
    for(const c of m.definition.constraints)if(c.type==='cyclicJoint'&&ids.includes(c.jointId)){
      const curve=action.curves.find(curve=>curve.controlId===c.controlId);
      if(curve&&new Set(curve.keys.map(k=>k.value)).size>1&&curve.keys.some(k=>k.value<0||k.value>c.period))
        fail('INVALID_ACTION','Cyclic joint baking supports one reference cycle [0, period]. Use continuous runtime control speeds for repeated or reverse travel across cycle seams.');
    }
    // glTF samplers cannot mix segment interpolation. STEP preserves authored jumps;
    // simultaneous continuous curves are bounded by additional held samples.
    const interpolation=action.curves.some(c=>c.keys.some((k,i)=>k.easing==='step'&&i<c.keys.length-1))?'STEP':'LINEAR';
    let evaluations=0;
    const cache=new Map<string,Record<string,number>>();
    const heldAction={...action,endBehavior:'hold' as const};
    const evaluate=(t:number,beforeKey=false)=>{
      time=t;
      const key=`${t}:${beforeKey?'left':'right'}`,old=cache.get(key);if(old)return old;
      if(++evaluations>maxEvaluations)fail('BAKE_BUDGET_EXCEEDED','Bake evaluation budget exceeded.');
      const sampled=sampleActionControlsAt(m,heldAction,t,base,beforeKey);
      if(!sampled.ok)throw new MechanismFailure(sampled.diagnostics[0].code,sampled.diagnostics[0].message);
      const solved=solveMechanism(m,sampled.controls,inputPose);
      if(!solved.ok)throw new MechanismFailure(solved.diagnostics[0].code,solved.diagnostics[0].message,solved.diagnostics[0]);
      cache.set(key,solved.jointValues);return solved.jointValues;
    };
    const samples=new Map<number,Record<string,number>>();
    const retain=(t:number)=>{samples.set(t,evaluate(t));if(samples.size>maxSamples)fail('BAKE_BUDGET_EXCEEDED','Bake sample budget exceeded.');};
    const refine=(a:number,b:number,depth:number)=>{
      const av=evaluate(a),bv=evaluate(b);
      let subdivide=b-a>maxStep;
      if(interpolation==='LINEAR')for(const id of ids)if(m.rig.objects[id].joint!.motion==='rotate'&&Math.abs(bv[id]-av[id])>=Math.PI/2)subdivide=true;
      for(const u of interpolation==='STEP'?[0.25,0.5,0.75,1]:[0.25,0.5,0.75]){
        const t=u===1?b:a+(b-a)*u,exact=evaluate(t,interpolation==='STEP'&&u===1),interp={...inputPose,...exact};
        for(const id of ids){
          interp[id]=interpolation==='STEP'?av[id]:av[id]+(bv[id]-av[id])*u;
          const tolerance=m.rig.objects[id].joint!.motion==='rotate'?angle:position;
          if(Math.abs(interp[id]-exact[id])>tolerance)subdivide=true;
        }
        if(poseClosureResidual(m,interp)>closure)subdivide=true;
      }
      if(subdivide){
        if(depth>=maxDepth||b-a<1e-12)fail('BAKE_BUDGET_EXCEEDED','Bake recursion/time resolution budget exceeded.');
        const middle=(a+b)/2;retain(middle);refine(a,middle,depth+1);refine(middle,b,depth+1);
      }
    };
    const times=[...new Set([0,action.duration,...action.curves.flatMap(c=>c.keys.map(k=>k.time))])].sort((a,b)=>a-b);
    times.forEach(retain);
    for(let i=1;i<times.length;i++)refine(times[i-1],times[i],0);
    if(action.endBehavior==='loop'){
      const a=evaluate(0),b=evaluate(action.duration);
      for(const id of ids){
        const continuous=m.continuousJointIds.includes(id),delta=b[id]-a[id];
        if(Math.abs(continuous?Math.atan2(Math.sin(delta),Math.cos(delta)):delta)>(m.rig.objects[id].joint!.motion==='rotate'?angle:position))
          fail('INVALID_ACTION','Loop endpoints have incompatible owned joint orientations.');
      }
    }
    const sorted=[...samples.keys()].sort((a,b)=>a-b);
    return {ok:true,bake:{actionId:action.id,name:action.name,duration:action.duration,groupIds:[...action.groupIds],
      channels:ids.map(jointId=>({jointId,times:[...sorted],values:sorted.map(t=>samples.get(t)![jointId]),interpolation})),
      sampleCount:sorted.length,evaluationCount:evaluations,tolerances:{position,angle,closure}},diagnostics:[]};
  }catch(error){
    if(error instanceof MechanismFailure)return {ok:false,diagnostics:[{...error.diagnostic,actionId:action.id,time,mechanismId:m.definition.id}]};
    throw error;
  }
}
export function validateOperatingEnvelope(m:CompiledMechanism,axes:readonly {controlId:string;min:number;max:number;samples:number}[],base:ControlValues={}){
  const count=axes.reduce((n,a)=>n*a.samples,1);
  if(!axes.length||axes.length>3||count>100000||axes.some(a=>!Number.isInteger(a.samples)||a.samples<2||!Number.isFinite(a.min)||!Number.isFinite(a.max)||a.min>a.max))
    return {ok:false as const,diagnostics:[{code:'INVALID_ACTION' as const,message:'Envelope grid must contain 2+ samples per axis and at most 100000 poses.'}]};
  const failures:Record<string,number>={};let accepted=0,rejected=0;
  const visit=(i:number,controls:Record<string,number>)=>{
    if(i===axes.length){const result=solveMechanism(m,controls);if(result.ok)accepted++;else{rejected++;for(const d of result.diagnostics)failures[d.code]=(failures[d.code]??0)+1;}return;}
    const a=axes[i];for(let n=0;n<a.samples;n++)visit(i+1,{...controls,[a.controlId]:n===0?a.min:n===a.samples-1?a.max:a.min+(a.max-a.min)*n/(a.samples-1)});
  };
  visit(0,{...base});
  return {ok:true as const,accepted,rejected,failures,sampleCount:count,axes:axes.map(a=>({...a})),scope:'Sampled scalar feasibility and authored proxies only; not continuous mesh collision certification.'};
}
