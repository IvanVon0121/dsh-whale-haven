import { CHARACTER_RADIUS, NAVIGATION_GRID, ROOM_BOUNDS, ROOM_WALLS, furniture3DCatalog, furnitureBounds, isPositionWalkable, type BoundsXZ, type PointXZ, type Room3DState } from './Room3D.js';

export interface NavigationSuccess { ok: true; path: PointXZ[]; length: number; roomRevision: number; visited: number }
export interface NavigationFailure { ok: false; path: []; length: 0; roomRevision: number; visited: number; code: 'START_BLOCKED' | 'TARGET_BLOCKED' | 'NO_ROUTE' | 'INVALID_INPUT'; reason: string }
export type NavigationResult = NavigationSuccess | NavigationFailure;
export function distanceXZ(a: PointXZ, b: PointXZ): number { return Math.hypot(b.x - a.x, b.z - a.z); }
function segmentHitsBox(a:PointXZ,b:PointXZ,box:BoundsXZ):boolean {
  let lower=0,upper=1;
  for(const [origin,delta,min,max] of [[a.x,b.x-a.x,box.minX,box.maxX],[a.z,b.z-a.z,box.minZ,box.maxZ]]){
    if(Math.abs(delta!)<1e-12){if(origin!<min!||origin!>max!)return false;continue;}
    const t1=(min!-origin!)/delta!,t2=(max!-origin!)/delta!;lower=Math.max(lower,Math.min(t1,t2));upper=Math.min(upper,Math.max(t1,t2));if(lower>upper)return false;
  }
  return true;
}
function pointBoxDistanceSq(p:PointXZ,box:BoundsXZ):number {
  return Math.max(box.minX-p.x,0,p.x-box.maxX)**2+Math.max(box.minZ-p.z,0,p.z-box.maxZ)**2;
}
function pointSegmentDistanceSq(p:PointXZ,a:PointXZ,b:PointXZ):number {
  const dx=b.x-a.x,dz=b.z-a.z,length=dx*dx+dz*dz;
  const t=length?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/length)):0;
  return (p.x-a.x-t*dx)**2+(p.z-a.z-t*dz)**2;
}
function sweptCircleHitsBox(a:PointXZ,b:PointXZ,radius:number,box:BoundsXZ):boolean {
  if(segmentHitsBox(a,b,box))return true;
  const corners=[{x:box.minX,z:box.minZ},{x:box.minX,z:box.maxZ},{x:box.maxX,z:box.minZ},{x:box.maxX,z:box.maxZ}];
  const distance=Math.min(pointBoxDistanceSq(a,box),pointBoxDistanceSq(b,box),...corners.map(p=>pointSegmentDistanceSq(p,a,b)));
  return distance<radius*radius-1e-10;
}
/** Exact segment/rectangle distance prevents clipping even at a barely grazed corner. */
export function isSegmentWalkable(room: Pick<Room3DState,'furniture'>, from: PointXZ, to: PointXZ, radius = CHARACTER_RADIUS): boolean {
  if (!Number.isFinite(from?.x) || !Number.isFinite(from?.z) || !Number.isFinite(to?.x) || !Number.isFinite(to?.z) || !Number.isFinite(radius) || radius < 0) return false;
  if(!isPositionWalkable(room,from,radius)||!isPositionWalkable(room,to,radius))return false;
  const boxes=[...ROOM_WALLS,...room.furniture.filter(item=>furniture3DCatalog[item.kind]?.blocking).map(furnitureBounds)];
  return !boxes.some(box=>sweptCircleHitsBox(from,to,radius,box));
}
export function validateRoute(room: Pick<Room3DState,'furniture'>, path: readonly PointXZ[], radius = CHARACTER_RADIUS): boolean {
  return Array.isArray(path) && path.length>0 && path.length<=2048 && path.every((p,i)=>i===0?isPositionWalkable(room,p,radius):isSegmentWalkable(room,path[i-1]!,p,radius));
}
export function routeLength(path: readonly PointXZ[]): number { return path.slice(1).reduce((sum,p,i)=>sum+distanceXZ(path[i]!,p),0); }
const key = (x:number,z:number):string=>`${x},${z}`;
interface Cell { x:number;z:number;point:PointXZ }
function nearbyCells(room: Pick<Room3DState,'furniture'>, point: PointXZ, radius:number):Cell[] {
  const gx=(point.x-ROOM_BOUNDS.minX)/NAVIGATION_GRID,gz=(point.z-ROOM_BOUNDS.minZ)/NAVIGATION_GRID;
  const cells:Cell[]=[];
  for(let x=Math.floor(gx)-1;x<=Math.ceil(gx)+1;x++)for(let z=Math.floor(gz)-1;z<=Math.ceil(gz)+1;z++){
    const p={x:ROOM_BOUNDS.minX+x*NAVIGATION_GRID,z:ROOM_BOUNDS.minZ+z*NAVIGATION_GRID};
    if(isSegmentWalkable(room,point,p,radius))cells.push({x,z,point:p});
  }
  return cells.sort((a,b)=>distanceXZ(point,a.point)-distanceXZ(point,b.point));
}
/** Bounded grid A* routes around actual walls/furniture. An unreachable click fails rather than teleporting. */
export function findRoute(room: Room3DState, start: PointXZ, target: PointXZ, options: {radius?:number;maxVisited?:number} = {}):NavigationResult {
  const radius=options.radius??CHARACTER_RADIUS,maxVisited=options.maxVisited??5000;
  const fail=(code:NavigationFailure['code'],reason:string,visited=0):NavigationFailure=>({ok:false,path:[],length:0,roomRevision:room.revision,visited,code,reason});
  if(!Number.isFinite(radius)||radius<0||radius>2||!Number.isInteger(maxVisited)||maxVisited<1||maxVisited>20000)return fail('INVALID_INPUT','导航尺寸或搜索预算无效。');
  if(!isPositionWalkable(room,start,radius))return fail('START_BLOCKED','角色当前位置不可通行，请先放到有效地面。');
  if(!isPositionWalkable(room,target,radius))return fail('TARGET_BLOCKED','目标越界或被墙、家具阻挡。');
  if(isSegmentWalkable(room,start,target,radius)){const path=distanceXZ(start,target)<1e-8?[{x:start.x,z:start.z}]:[{x:start.x,z:start.z},{x:target.x,z:target.z}];return{ok:true,path,length:routeLength(path),roomRevision:room.revision,visited:0};}
  const sources=nearbyCells(room,start,radius),goals=nearbyCells(room,target,radius);
  if(!sources.length||!goals.length)return fail('NO_ROUTE','当前位置或目标没有足够宽的通道。');
  const goalKeys=new Set(goals.map(c=>key(c.x,c.z))),cells=new Map<string,Cell>(),scores=new Map<string,number>(),parents=new Map<string,string>(),open=new Set<string>(),closed=new Set<string>();
  for(const cell of sources){const k=key(cell.x,cell.z);cells.set(k,cell);scores.set(k,distanceXZ(start,cell.point));open.add(k);}
  let found:string|undefined;
  const heuristic=(cell:Cell)=>distanceXZ(cell.point,target);
  while(open.size&&closed.size<maxVisited){
    let best:string|undefined,bestScore=Infinity;
    for(const k of open){const value=(scores.get(k)??Infinity)+heuristic(cells.get(k)!);if(value<bestScore){best=k;bestScore=value;}}
    if(!best)break;open.delete(best);closed.add(best);const current=cells.get(best)!;
    if(goalKeys.has(best)&&isSegmentWalkable(room,current.point,target,radius)){found=best;break;}
    for(const [dx,dz] of [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]]){
      const x=current.x+dx!,z=current.z+dz!,k=key(x,z);if(closed.has(k))continue;
      const point={x:ROOM_BOUNDS.minX+x*NAVIGATION_GRID,z:ROOM_BOUNDS.minZ+z*NAVIGATION_GRID};
      if(!isSegmentWalkable(room,current.point,point,radius))continue;
      const score=(scores.get(best)??Infinity)+distanceXZ(current.point,point);
      if(score<(scores.get(k)??Infinity)){cells.set(k,{x,z,point});scores.set(k,score);parents.set(k,best);open.add(k);}
    }
  }
  if(!found)return fail('NO_ROUTE',closed.size>=maxVisited?'路线搜索达到预算，请选择更近的地面。':'没有能避开墙体和家具的路线。',closed.size);
  const raw:PointXZ[]=[{...target}];let cursor:string|undefined=found;
  while(cursor){raw.unshift(cells.get(cursor)!.point);cursor=parents.get(cursor);}
  raw.unshift({x:start.x,z:start.z});
  // Greedy line-of-sight simplification preserves swept-circle collision checks.
  const path:PointXZ[]=[raw[0]!];let anchor=0;
  while(anchor<raw.length-1){let next=raw.length-1;while(next>anchor+1&&!isSegmentWalkable(room,raw[anchor]!,raw[next]!,radius))next--;if(distanceXZ(path.at(-1)!,raw[next]!)>1e-8)path.push({...raw[next]!});anchor=next;}
  if(!validateRoute(room,path,radius))return fail('NO_ROUTE','路线校验失败，角色保持原位。',closed.size);
  return{ok:true,path,length:routeLength(path),roomRevision:room.revision,visited:closed.size};
}
