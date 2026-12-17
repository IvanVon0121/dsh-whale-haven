import test from 'node:test';
import assert from 'node:assert/strict';
import {loadDomain} from './learning-loader.mjs';
const room=await loadDomain('Room3D'),extension=await loadDomain('RoomHotspotExtensions'),actions=await loadDomain('RoomActions');

test('a local hotspot provider adds an interaction without changing room, navigation, chat or memory implementations',()=>{
 const state=room.createRoom3D(),before=JSON.stringify(state);const provider={id:'fixture-reading',provide:()=>[{id:'hotspot-fixture-reading',label:'测试阅读点',x:-5,z:4,radius:0.45,interaction:'rest'}]};
 const extra=extension.extraRoomHotspots(state,[provider]),all=extension.collectRoomHotspots(state,[provider]);assert.equal(all.length,room.hotspotsForRoom(state).length+1);assert.equal(JSON.stringify(state),before);
 const action=actions.requestRoomAction(state,{kind:'interact',hotspotId:'hotspot-fixture-reading'},'extension-request',1000,undefined,extra);assert.equal(action.status,'moving');const completed=actions.advanceRoomAction(state,action,100,9000,extra);assert.equal(completed.status,'completed');assert.equal(completed.interaction,'rest');
});
test('provider isolation prevents mutation and rejects duplicate, blocked or unregistered interaction contracts',()=>{
 const state=room.createRoom3D(),before=JSON.stringify(state);extension.extraRoomHotspots(state,[{id:'mutating-fixture',provide:copy=>{copy.character.x=99;return[];}}]);assert.equal(JSON.stringify(state),before);
 for(const proposal of [{id:'hotspot-desk-1',label:'重复',x:-5,z:4,radius:0.45,interaction:'rest'},{id:'bad-wall',label:'墙中',x:1,z:-3,radius:0.45,interaction:'rest'},{id:'bad-command',label:'任意命令',x:-5,z:4,radius:0.45,interaction:'run-shell'}])assert.throws(()=>extension.extraRoomHotspots(state,[{id:'invalid-fixture',provide:()=>[proposal]}]),/HOTSPOT_INVALID/);
});
