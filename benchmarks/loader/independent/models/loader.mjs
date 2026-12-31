import {scene,part,group,rotate,tracks,save,gold,steel,dark} from './scene.mjs';
import {Mesh,MeshStandardMaterial,SphereGeometry,VectorKeyframeTrack} from 'three';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
execFileSync('openscad',['--export-format','binstl','-o','output/tire.stl','models/tire.scad']);
const tire=new STLLoader().parse(Uint8Array.from(readFileSync('output/tire.stl')).buffer);
const rad=Math.PI/180;
function joint(parent,id,p,angles,axis){
 const j=group(parent,id,p);
 rotate(j,[0,1.5,3,4.5,6],[0,...angles,0].map(a=>a*rad),axis);
 return j;
}
const steer=joint(scene,'steer',[0,0,0],[22,22,0],[0,1,0]);
const boom=joint(steer,'boom',[.45,1.72,0],[26,52,26]);
const bucket=joint(boom,'curl',[2.2,-1.28,0],[-14,-84,-26]);
part(scene,'rear',[-1.25,.98,0],[2.6,.52,1.38],gold);
part(scene,'counter',[-2.49,1.19,0],[.52,.81,1.58],dark);
part(scene,'engine',[-2,1.59,0],[1.32,.8,1.34],gold);
part(scene,'glass',[-.89,2.08,0],[1.15,1.65,1.29],0x397490);
part(scene,'roof',[-.89,2.94,0],[1.35,.14,1.49],dark);
part(scene,'stack',[-1.68,2.21,-.43],[.13,.67,.13],dark,'tube');
part(scene,'hinge',[0,1.08,0],[.41,.71,.41],steel,'tube');
part(steer,'nose',[.95,.96,0],[1.82,.46,1.32],gold);
part(steer,'tower',[.46,1.36,0],[.44,.8,1.05],gold);
part(boom,'pivot',[0,0,0],[.21,1.45,.21],steel,'pin');
part(boom,'cross',[1.34,-.58,0],[.17,1.4,.17],steel,'pin');
part(bucket,'wrist',[0,0,0],[.17,1.48,.17],steel,'pin');
part(bucket,'back',[.13,.11,0],[.11,.93,2.56],dark);
part(bucket,'floor',[.68,-.34,0],[1.21,.1,2.56],dark);
part(bucket,'edge',[1.29,-.34,0],[.21,.08,2.59],steel);
for(let k=0;k<7;k++)part(bucket,'tooth'+k,[1.42,-.33,(k-3)*.36],[.27,.09,.12],steel);
for(const [parent,x,id] of [[scene,-1.57,'rearUnit'],[steer,1.57,'frontUnit']]){
 part(parent,id+'Ashaft',[x,.74,0],[.14,2.08,.14],steel,'pin');
 const diff=new Mesh(new SphereGeometry(.21,12,8),new MeshStandardMaterial({color:dark}));
 diff.name=id+'Adiff';diff.position.set(x,.74,0);parent.add(diff);
 for(const [j,s] of [-1,1].entries()){
  const n=id+'W'+j,w=joint(parent,n,[x,.74,s*1.04],[-100,-100,0]);
  const t=new Mesh(tire,new MeshStandardMaterial({color:0x23272e}));t.name=n+'Trubber';w.add(t);
  part(w,n+'Trim',[0,0,0],[.606,.391,.606],steel,'pin');
  part(w,n+'Thub',[0,0,0],[.2424,.46,.2424],dark,'pin');
  part(w,n+'stripe',[.18,0,0],[.22,.055,.48],gold);
 }
}
for(const [i,s] of [-1,1].entries()){
 part(bucket,'side'+i,[.7,.11,s*1.24],[1.16,.89,.08],dark,'wedge');
 part(scene,'post'+i,[-.42,2.08,s*.65],[.083,1.62,.08],gold);
 part(scene,'postBack'+i,[-1.4,2.08,s*.65],[.083,1.62,.08],dark);
 for(let k=0;k<7;k++)part(scene,'vent'+i+k,[-2.43+.12*k,1.62,s*.674],[.055,.43,.03],dark);
 for(const [j,[x,y,u,v]] of [[0,0,1.34,-.58],[1.34,-.58,2.2,-1.28]].entries())
 part(boom,'arm'+i+j,[(x+u)/2,(y+v)/2,s*.61],[Math.hypot(u-x,v-y)+.08,.21,.15],gold,'box',Math.atan2(v-y,u-x));
 const n='ram'+i,r=group(steer,n,[.45,.86,s*.42]),p=group(r,n+'slide',[0,0,0]);
 const times=[],angles=[],lengths=[];
 for(let k=0;k<=24;k++){
  const a=(12-Math.abs(k-12))*52*rad/12;
  const x=1.34*Math.cos(a)+.58*Math.sin(a),y=.86+1.34*Math.sin(a)-.58*Math.cos(a);
  times.push(k/4);angles.push(Math.atan2(y,x));lengths.push(Math.hypot(x,y));
 }
 const point=d=>[d*Math.cos(angles[0]),d*Math.sin(angles[0]),0];
 rotate(r,times,angles.map(a=>a-angles[0]));
 tracks.push(new VectorKeyframeTrack(p.name+'.position',times,lengths.flatMap(l=>point(l-lengths[0]))));
 part(r,n+'base',[0,0,0],[.19,.24,.19],steel,'pin');
 part(r,n+'barrel',point(.58),[.15,1.16,.15],gold,'tube',angles[0]-Math.PI/2);
 part(p,n+'rod',point(lengths[0]-.56),[.084,1.12,.084],0xc9d4db,'tube',angles[0]-Math.PI/2);
 part(p,n+'eye',point(lengths[0]),[.19,.22,.19],dark,'pin');
}
await save('loader',6);
