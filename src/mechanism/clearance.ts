import type { CompiledMechanism, JointValues, PlanarClearanceRule, Vec3 } from './types';
import { dot, fail, localPoint, planeFrame, point, worldFrame, unit, cross } from './math';

type P = [number,number];
const orient = (a:P,b:P,c:P) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
function distance(p:P,a:P,b:P): number {
  const dx=b[0]-a[0],dy=b[1]-a[1],d=dx*dx+dy*dy;
  const t=d===0?0:Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/d));
  return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
}
function intersects(a:P,b:P,c:P,d:P): boolean {
  const x=orient(a,b,c),y=orient(a,b,d),z=orient(c,d,a),w=orient(c,d,b);
  if(((x>0&&y<0)||(x<0&&y>0))&&((z>0&&w<0)||(z<0&&w>0)))return true;
  return distance(a,c,d)<1e-12||distance(b,c,d)<1e-12||distance(c,a,b)<1e-12||distance(d,a,b)<1e-12;
}
function inside(p:P,poly:P[]): boolean {
  let result=false;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++){
    const a=poly[i],b=poly[j];
    if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
  }
  return result;
}
/** Exact simple-polygon prism distance with parallel extrusion, not a mesh collision claim. */
export function planarProfileClearance(m:CompiledMechanism,rule:PlanarClearanceRule,pose:JointValues): number {
  const f=planeFrame(m,rule.frame,pose), n=rule.frame.normal;
  const helper:Vec3=Math.abs(n[0])<0.8?[1,0,0]:[0,1,0];
  const u=unit(cross(n,helper)),v=cross(n,u);
  const prisms=[rule.a,rule.b].map(profile=>{
    const pf=worldFrame(m.rig,profile.objectId,pose);
    let height:number|undefined;
    const polygon=profile.vertices.map(vertex=>{
      const p=localPoint(f,point(pf,vertex));
      const h=dot(p,n);
      if(height===undefined)height=h;
      if(Math.abs(h-height)>1e-6)fail('OUT_OF_PLANE',`Clearance ${rule.id} proxy is not parallel to declared plane.`);
      return [dot(p,u),dot(p,v)] as P;
    });
    let area=0;
    for(let i=0;i<polygon.length;i++){
      const a=polygon[i],b=polygon[(i+1)%polygon.length];
      if(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-12)fail('INVALID_SHAPE',`Clearance ${rule.id} has a degenerate polygon edge.`);
      area+=a[0]*b[1]-b[0]*a[1];
      for(let j=i+2;j<polygon.length;j++)if((j+1)%polygon.length!==i&&intersects(a,b,polygon[j],polygon[(j+1)%polygon.length]))
        fail('INVALID_SHAPE',`Clearance ${rule.id} requires simple polygons without self-intersections.`);
    }
    if(Math.abs(area)<1e-12)fail('INVALID_SHAPE',`Clearance ${rule.id} polygon has zero area.`);
    const half=(profile.thickness??0)*pf.s/f.s/2;
    return {polygon,min:height!-half,max:height!+half};
  });
  const [ap,bp]=prisms,[a,b]=prisms.map(p=>p.polygon);
  const lateral=Math.max(0,ap.min-bp.max,bp.min-ap.max);
  if(inside(a[0],b)||inside(b[0],a))return lateral;
  let min=Infinity;
  for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++){
    const x=a[i],y=a[(i+1)%a.length],z=b[j],w=b[(j+1)%b.length];
    if(intersects(x,y,z,w))return lateral;
    min=Math.min(min,distance(x,z,w),distance(y,z,w),distance(z,x,y),distance(w,x,y));
  }
  return Math.hypot(min,lateral);
}
