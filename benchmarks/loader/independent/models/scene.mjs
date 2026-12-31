import * as T from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {writeFileSync,readFileSync} from 'node:fs';

export const scene=new T.Scene(),tracks=[];
export const gold=0xf2a91f,steel=0x657282,dark=0x273242;
const materials=new Map(),geometries=new Map();
export function group(parent,name,p){
 const g=new T.Group();g.name=name;g.position.set(...p);parent.add(g);return g;
}
export function part(parent,name,p,size,color,kind='box',roll=0){
 const [x,y,z]=size,key=[kind,...size].join('/');
 if(!geometries.has(key)) geometries.set(key,new T.BufferGeometry().copy(
  kind==='pin'?new T.CylinderGeometry(x/2,x/2,y,12).rotateX(Math.PI/2):
  kind==='tube'?new T.CylinderGeometry(x/2,x/2,y,12):
  kind==='eye'?new T.TorusGeometry((x-z)/2,z/2,8,24):
  kind==='wedge'?new T.ExtrudeGeometry(new T.Shape([new T.Vector2(0,0),new T.Vector2(x,0),new T.Vector2(0,y)]),{depth:z,bevelEnabled:false}).center():
  kind==='round'?new RoundedBoxGeometry(x,y,z,1,.04):new T.BoxGeometry(x,y,z)));
 if(!materials.has(color))materials.set(color,new T.MeshStandardMaterial({color,metalness:.25,roughness:.62}));
 const mesh=new T.Mesh(geometries.get(key),materials.get(color));
 mesh.name=name;mesh.position.set(...p);mesh.rotation.z=roll;parent.add(mesh);return mesh;
}
export function rotate(node,times,angles,axis=[0,0,1]){
 const a=new T.Vector3(...axis);
 tracks.push(new T.QuaternionKeyframeTrack(node.name+'.quaternion',times,angles.flatMap(v=>new T.Quaternion().setFromAxisAngle(a,v).toArray())));
}
export async function save(name,duration){
 if(tracks.length) scene.animations=[new T.AnimationClip(name,duration,tracks)];
 scene.updateMatrixWorld(true);
 const base='output/'+name;
 writeFileSync(base+'.three.json',JSON.stringify(scene.toJSON()));
 const loaded=new T.ObjectLoader().parse(JSON.parse(readFileSync(base+'.three.json')));
 globalThis.FileReader=class{async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend()}};
 const glb=await new GLTFExporter().parseAsync(loaded,{binary:true,animations:loaded.animations});
 writeFileSync(base+'.glb',Buffer.from(glb));
}
