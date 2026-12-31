export function solve(rig,u){
 if(!(u>=0&&u<=1))throw RangeError('lift control');
 const angle=rig.angle*u,x=rig.pin*Math.cos(angle)-rig.baseX,y=rig.height+rig.pin*Math.sin(angle);
 const travel=Math.hypot(x,y)-rig.offset;
 if(travel<0||travel>rig.stroke)throw RangeError('travel');
 return {angle,swivel:-Math.atan2(x,y),travel};
}
export function apply(root,rig,u){
 const {angle,swivel,travel}=solve(rig,u);
 root.getObjectByName('arm').rotation.z=angle;
 root.getObjectByName('swivel').rotation.z=swivel;
 root.getObjectByName('slider').position.y=travel;
 root.updateMatrixWorld(true);
}
