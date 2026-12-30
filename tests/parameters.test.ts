import { expect, it } from 'vitest';
import { AgentSession } from '../src/agent/api';
import { bracketFeature } from '../src/agent/mechanicalRecipes';
import { createProject } from '../src/model/document';
import { EditorStore } from '../src/model/store';
import { registerHeadlessNodeKernels } from '../scripts/headless-kernels';
import { decodeProject, encodeProject } from '../src/io/project';
import { resolveEngineering } from '../src/model/engineering';
import { sketchConstraintInput } from '../src/engineering/schema';

const length = (text:string, value=0) => ({ text, dimension:'length' as const, value, references:[] });
async function fixture() {
  registerHeadlessNodeKernels();
  const store = new EditorStore(createProject()), api = new AgentSession(store);
  const feature = bracketFeature({ width:.12,height:.08,armWidth:.03,thickness:.006,holeDiameter:.01 });
  if (feature.kind !== 'extrude' || !feature.sketch) throw Error();
  const point = {entityId:'horizontal-lower',point:'center' as const};
  feature.sketch.constraints = [
    {id:'center',kind:'fixed',point,position:[.105,.015]},
    {id:'radius',kind:'radius',entityId:point.entityId,expression:length('5 mm',.005)}
  ];
  expect(sketchConstraintInput.safeParse({ ...feature.sketch.constraints[0],position:['pitch',.015] }).success).toBe(false);
  const made = await api.applyCadFeature(feature,0);
  if (!made.ok) throw Error(made.error);
  const {objectId,exportRootId:ownerId} = made.result;
  const p = store.getSnapshot().project;
  const source = p.geometrySourcesById[p.objectsById[objectId].sourceId!];
  if(source.type!=='cad'||!ownerId) throw Error();
  const parameter = {version:1 as const,id:'a',ownerId,name:'stock',expression:length('3 mm')};
  const definition = resolveEngineering({version:1,parametersById:{
    a:parameter,b:{...parameter,id:'b',name:'extra',expression:length('3 mm')},
    c:{...parameter,id:'c',name:'total',expression:length('stock + extra')}
  },bindings:[{id:'depth',objectId,featureId:source.history[0].id,property:'depth',expression:length('total')}]});
  expect(()=>resolveEngineering({...definition,parametersById:{a:parameter,b:{...parameter,id:'b',ownerId:'other'}}})).toThrow(/globally/);
  const bound = await api.editEngineering(definition,1);
  if(!bound.ok) throw Error(bound.error);
  const reopened = new EditorStore(await decodeProject(await encodeProject(store.getSnapshot().project)));
  return {store:reopened,api:new AgentSession(reopened),objectId,definition};
}
it('round trips fixed arc centers, radius and bound extrusion depth',async()=>{
  const {api,objectId,definition,store}=await fixture();
  definition.parametersById.a.expression.text='4 mm';
  const revision=store.getSnapshot().revision;
  const start=performance.now();
  const result=await api.editEngineering(definition,revision);
  const bytes=(x:unknown)=>Buffer.byteLength(JSON.stringify(x));
  console.log({calls:1,ms:performance.now()-start,request:bytes({definition,expectedRevision:revision}),response:bytes(result)});
  if(!result.ok) throw Error(result.error);
  expect(result.result.rebuiltBodies).toBe(1);
  const measured=await api.measureBody({objectId});
  if(!measured.ok) throw Error(measured.error);
  expect((measured.result as {volume:number}).volume).toBeCloseTo((.03*.17-2*Math.PI*.005**2)*.007,11);
  const p=store.getSnapshot().project, s=p.geometrySourcesById[p.objectsById[objectId].sourceId!];
  if(s.type!=='cad'||s.history[0].feature.kind!=='extrude') throw Error();
  expect(s.history[0].feature.sketch?.constraints?.map(c=>c.id)).toEqual(['center','radius']);
},60000);
