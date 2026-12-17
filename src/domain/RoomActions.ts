import { hotspotsForRoom, isPositionWalkable, type PointXZ, type Room3DState, type RoomInteraction, type RoomHotspot } from './Room3D.js';
import { validateExtraHotspots } from './RoomHotspotExtensions.js';
import { distanceXZ, findRoute, isSegmentWalkable, routeLength } from './Navigation.js';

export type RoomActionStatus = 'requested' | 'moving' | 'completed' | 'failed' | 'cancelled';
export type RoomActionRequest = { kind:'move';target:PointXZ } | { kind:'interact';hotspotId:string } | { kind:'drop';target:PointXZ };
export interface RoomActionState {
  id:string;requestId:string;kind:RoomActionRequest['kind'];status:RoomActionStatus;startedAt:number;updatedAt:number;
  roomRevision:number;target:PointXZ;position:PointXZ;path:PointXZ[];pathIndex:number;speed:number;
  hotspotId?:string;interaction?:RoomInteraction;reason?:string;completedAt?:number;
}
const validId=(id:string)=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(id);
const validTime=(now:number)=>Number.isFinite(now)&&now>=0;
const validPoint=(point:PointXZ)=>!!point&&Number.isFinite(point.x)&&Number.isFinite(point.z);
function validateAction(value:RoomActionState):void{
  if(!value||!validId(value.id)||!validId(value.requestId)||!['move','interact','drop'].includes(value.kind)||!['requested','moving','completed','failed','cancelled'].includes(value.status)||!validTime(value.startedAt)||!validTime(value.updatedAt)||!Number.isFinite(value.speed)||value.speed<=0||!Number.isInteger(value.pathIndex)||!Array.isArray(value.path)||value.path.length>2048||value.pathIndex<0||value.pathIndex>value.path.length||!validPoint(value.position)||!validPoint(value.target)||!value.path.every(validPoint)||!Number.isSafeInteger(value.roomRevision)||value.roomRevision<0)throw new Error('ROOM_ACTION_INVALID: 动作记录无效。');
}
/** Every request has a stable id. Repeating the same id returns its original fact, never executes twice. */
export function requestRoomAction(room:Room3DState,request:RoomActionRequest,requestId:string,now=Date.now(),previous?:RoomActionState,extraHotspots:readonly RoomHotspot[]=[]):RoomActionState {
  if(!validId(requestId)||!validTime(now))throw new Error('ROOM_ACTION_REQUEST_INVALID: 动作编号或时间无效。');
  if((request.kind==='move'||request.kind==='drop')&&!validPoint(request.target))throw new Error('ROOM_ACTION_TARGET_INVALID: 目标必须是有限地面坐标。');
  if(previous?.requestId===requestId){validateAction(previous);const same=previous.kind===request.kind&&(request.kind==='interact'?previous.hotspotId===request.hotspotId:distanceXZ(previous.target,request.target)<1e-9);if(!same)throw new Error('ROOM_ACTION_ID_CONFLICT: 同一动作编号不能改成另一请求。');return structuredClone(previous);}
  const base:RoomActionState={id:requestId,requestId,kind:request.kind,status:'requested',startedAt:now,updatedAt:now,roomRevision:room.revision,target:{...room.character},position:{x:room.character.x,z:room.character.z},path:[],pathIndex:0,speed:1.8};
  if(request.kind==='interact'){
    const hotspot=[...hotspotsForRoom(room),...validateExtraHotspots(room,extraHotspots)].find(h=>h.id===request.hotspotId);
    if(!hotspot)return{...base,status:'failed',hotspotId:request.hotspotId,reason:'互动对象不存在或周围没有可用位置。'};
    base.target={x:hotspot.x,z:hotspot.z};base.hotspotId=hotspot.id;base.interaction=hotspot.interaction;
  }else if(request.kind==='move'||request.kind==='drop')base.target={...request.target};
  else throw new Error('ROOM_ACTION_KIND_INVALID: 未开放的角色动作。');
  if(request.kind==='drop'){
    if(!isPositionWalkable(room,base.target))return{...base,status:'failed',reason:'放下位置越界或与墙、家具相交，角色保持原位。'};
    return{...base,status:'completed',position:{...base.target},path:[{...base.target}],completedAt:now};
  }
  const route=findRoute(room,base.position,base.target);
  if(!route.ok)return{...base,status:'failed',reason:route.reason};
  return{...base,path:route.path,pathIndex:route.path.length>1?1:0,status:route.length<0.03?'completed':'moving',...(route.length<0.03?{completedAt:now}:{}),reason:route.length<0.03?'已在互动位置。':undefined};
}
export const createAction=requestRoomAction;
export function cancelRoomAction(action:RoomActionState,now=Date.now()):RoomActionState{
  validateAction(action);if(!validTime(now)||now<action.updatedAt)throw new Error('ROOM_ACTION_TIME_INVALID: 时间无效或倒退。');
  if(action.status!=='moving'&&action.status!=='requested')return structuredClone(action);
  return{...structuredClone(action),status:'cancelled',updatedAt:now,reason:'动作已取消，保留当前实际位置。'};
}
export function replanRoomAction(room:Room3DState,action:RoomActionState,now=Date.now(),extraHotspots:readonly RoomHotspot[]=[]):RoomActionState{
  validateAction(action);if(!validTime(now)||now<action.updatedAt)throw new Error('ROOM_ACTION_TIME_INVALID: 时间无效或倒退。');if(action.status!=='moving'&&action.status!=='requested')return structuredClone(action);
  let target={...action.target};
  if(action.hotspotId){const hotspot=[...hotspotsForRoom(room),...validateExtraHotspots(room,extraHotspots)].find(h=>h.id===action.hotspotId);if(!hotspot)return{...structuredClone(action),status:'failed',roomRevision:room.revision,updatedAt:now,reason:'互动对象已移除，动作停止。'};target={x:hotspot.x,z:hotspot.z};}
  const route=findRoute(room,action.position,target);
  if(!route.ok)return{...structuredClone(action),status:'failed',roomRevision:room.revision,updatedAt:now,reason:`布局已变化，动作停止：${route.reason}`};
  return{...structuredClone(action),roomRevision:room.revision,target,path:route.path,pathIndex:route.path.length>1?1:0,updatedAt:now,status:route.length<0.03?'completed':'moving',...(route.length<0.03?{completedAt:now}:{}),reason:'布局已变化，已按当前障碍物重新规划。'};
}
/** Renderer can interpolate locally. Host commits completion using its own elapsed distance, not model prose. */
export function advanceRoomAction(room:Room3DState,action:RoomActionState,distance:number,now=Date.now(),extraHotspots:readonly RoomHotspot[]=[]):RoomActionState{
  validateAction(action);if(!Number.isFinite(distance)||distance<0||distance>100||!validTime(now)||now<action.updatedAt)throw new Error('ROOM_ACTION_STEP_INVALID: 动作步长或时间无效。');
  if(action.status!=='moving')return structuredClone(action);
  let next=action.roomRevision===room.revision?structuredClone(action):replanRoomAction(room,action,now,extraHotspots);
  if(next.status!=='moving')return next;
  while(distance>1e-8&&next.pathIndex<next.path.length){
    const target=next.path[next.pathIndex]!,length=distanceXZ(next.position,target);
    if(!isSegmentWalkable(room,next.position,target))return{...next,status:'failed',updatedAt:now,reason:'当前路径出现障碍物，动作停止。'};
    if(length<=distance+1e-8){next.position={...target};distance-=length;next.pathIndex++;}
    else{const portion=distance/length;next.position={x:next.position.x+(target.x-next.position.x)*portion,z:next.position.z+(target.z-next.position.z)*portion};distance=0;}
  }
  next.updatedAt=now;
  if(next.pathIndex>=next.path.length){next.status='completed';next.position={...next.target};next.completedAt=now;next.reason=next.interaction?'已到达互动位置，可以进行本地互动。':'已到达目标。';}
  return next;
}
export function dropCharacter(room:Room3DState,target:PointXZ,requestId:string,now=Date.now()):RoomActionState{return requestRoomAction(room,{kind:'drop',target},requestId,now);}
export function actionPositionAt(room:Room3DState,action:RoomActionState,now=Date.now(),extraHotspots:readonly RoomHotspot[]=[]):RoomActionState{
  validateAction(action);if(now<action.updatedAt)throw new Error('ROOM_ACTION_CLOCK_REWIND: 动作时钟不能倒退。');
  const elapsed=Math.min(60000,now-action.updatedAt)/1000;
  return advanceRoomAction(room,action,Math.min(100,elapsed*action.speed),now,extraHotspots);
}
export function remainingActionDistance(action:RoomActionState):number{
  validateAction(action);return action.status==='moving'?routeLength([action.position,...action.path.slice(action.pathIndex)]):0;
}
