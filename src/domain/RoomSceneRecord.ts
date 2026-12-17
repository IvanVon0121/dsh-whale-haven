import { roomInteractions, validateRoom3D, type PointXZ, type Room3DState } from './Room3D.js';
import type { RoomActionRequest, RoomActionState } from './RoomActions.js';

export interface OperationReceipt {requestId:string;key:string;action:RoomActionState}
export interface RoomSceneRecord extends Room3DState {operationReceipts?:OperationReceipt[]}

const idPattern=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;
const point=(value:unknown):value is PointXZ=>!!value&&typeof value==='object'&&Number.isFinite((value as PointXZ).x)&&Number.isFinite((value as PointXZ).z);
const clone=<T>(value:T):T=>structuredClone(value);
export function requestKey(request:RoomActionRequest):string{return request.kind==='interact'?JSON.stringify({kind:request.kind,hotspotId:request.hotspotId}):JSON.stringify({kind:request.kind,x:request.target.x,z:request.target.z});}
export function keyFromAction(action:RoomActionState):string{return action.kind==='interact'?requestKey({kind:'interact',hotspotId:action.hotspotId!}):requestKey({kind:action.kind,target:action.target});}
function validateReceipt(value:OperationReceipt):OperationReceipt {
  const a=value?.action;
  if(!value||typeof value.requestId!=='string'||!idPattern.test(value.requestId)||typeof value.key!=='string'||value.key.length>1000||!a||a.id!==value.requestId||a.requestId!==value.requestId||!['move','interact','drop'].includes(a.kind)||!['requested','moving','completed','failed','cancelled'].includes(a.status)
    ||!Number.isFinite(a.startedAt)||a.startedAt<0||!Number.isFinite(a.updatedAt)||a.updatedAt<a.startedAt||!Number.isSafeInteger(a.roomRevision)||a.roomRevision<0||!Number.isFinite(a.speed)||a.speed<=0||a.speed>10||!point(a.position)||!point(a.target)||!Array.isArray(a.path)||a.path.length>128||!a.path.every(point)||!Number.isInteger(a.pathIndex)||a.pathIndex<0||a.pathIndex>a.path.length
    ||(a.kind==='interact'&&(typeof a.hotspotId!=='string'||!a.hotspotId||a.hotspotId.length>120||(a.interaction!==undefined&&!roomInteractions.includes(a.interaction))||(['moving','completed'].includes(a.status)&&a.interaction===undefined)))||(a.reason!==undefined&&(typeof a.reason!=='string'||a.reason.length>1000))
    ||(a.completedAt!==undefined&&(!Number.isFinite(a.completedAt)||a.completedAt<a.startedAt))||value.key!==keyFromAction(a))throw new Error('ROOM_SCENE_RECEIPT_INVALID: 房间操作收据无效。');
  return clone(value);
}
/** One atomic record contains the durable layout/position and bounded operation receipts. */
export function validateRoomSceneRecord(input:unknown):RoomSceneRecord {
  const room=validateRoom3D(input) as RoomSceneRecord,receipts=room.operationReceipts??[];
  if(!Array.isArray(receipts)||receipts.length>100)throw new Error('ROOM_SCENE_RECEIPTS_INVALID: 操作收据超过上限。');
  const seen=new Set<string>();let points=0;
  for(const value of receipts){const r=validateReceipt(value);if(seen.has(r.requestId))throw new Error('ROOM_SCENE_RECEIPTS_INVALID: 操作编号重复。');seen.add(r.requestId);points+=r.action.path.length;}
  if(points>6000)throw new Error('ROOM_SCENE_RECEIPTS_INVALID: 操作路线记录过大。');
  return {...room,operationReceipts:clone(receipts)};
}
