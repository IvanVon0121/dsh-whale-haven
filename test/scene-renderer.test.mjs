import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';

const result=await build({stdin:{contents:'export { SceneLifetime, VisibleFrameLoop, browserFrameDriver } from "./src/client/scene/SceneLifecycle.ts"; export { sampleMotion } from "./src/client/scene/SceneTypes.ts"; export { FallbackRoom } from "./src/client/scene/FallbackRoom.tsx"; export { CharacterTexture } from "./src/client/scene/CharacterTexture.ts";',resolveDir:fileURLToPath(new URL('..',import.meta.url)),loader:'tsx'},bundle:true,platform:'node',format:'cjs',jsx:'automatic',write:false,external:['react','react/*']});
const module={exports:{}};
const environment={module,exports:module.exports,require:createRequire(import.meta.url),console,setTimeout,clearTimeout,performance,URL,Buffer,AbortController};
vm.runInNewContext(result.outputFiles[0].text,environment);
const {SceneLifetime,VisibleFrameLoop,browserFrameDriver,sampleMotion,FallbackRoom,CharacterTexture}=module.exports;

test('scene close releases every owned resource once, even after a disposal error or late asynchronous resource',()=>{
 const scope=new SceneLifetime();let geometry=0,texture=0,late=0,events=0;const target=new EventTarget();
 scope.own({dispose(){geometry++;}});scope.add(()=>{throw new Error('fixture GPU disposal failure');});scope.own({dispose(){texture++;}});
 scope.listen(target,'change',()=>events++);target.dispatchEvent(new Event('change'));assert.equal(events,1);
 scope.dispose();scope.dispose();target.dispatchEvent(new Event('change'));scope.own({dispose(){late++;}});
 assert.equal(geometry,1);assert.equal(texture,1);assert.equal(late,1);assert.equal(events,1);assert.equal(scope.disposed,true);
});
test('hidden scenes retain no animation request; resume resets the delta and final close releases the listener',()=>{
 let visible=true,next=0,visibility;const pending=new Map();let detached=0;const frames=[];
 const driver={visible:()=>visible,request:callback=>{pending.set(++next,callback);return next;},cancel:id=>pending.delete(id),onVisibility:callback=>{visibility=callback;return()=>detached++;}};
 const loop=new VisibleFrameLoop((now,delta)=>frames.push({now,delta}),driver);
 const step=now=>{const [id,callback]=[...pending][0];pending.delete(id);callback(now);};
 assert.equal(pending.size,1);step(1000);step(1050);assert.equal(frames[0].delta,0);assert.equal(frames[1].delta,.05);
 visible=false;visibility();assert.equal(pending.size,0);visible=true;visibility();assert.equal(pending.size,1);step(9000);assert.equal(frames.at(-1).delta,0);
 loop.dispose();loop.dispose();assert.equal(pending.size,0);assert.equal(detached,1);
});
test('a native page hidden within a visible document also pauses and releases its visibility observer',()=>{
 const events=new EventTarget();let intersect,disconnected=0,changes=0;const element={};
 environment.document={visibilityState:'visible',addEventListener:(...args)=>events.addEventListener(...args),removeEventListener:(...args)=>events.removeEventListener(...args)};
 environment.IntersectionObserver=class{constructor(callback){intersect=callback;}observe(value){assert.equal(value,element);}disconnect(){disconnected++;}};
 const driver=browserFrameDriver(element),off=driver.onVisibility(()=>changes++);assert.equal(driver.visible(),true);
 intersect([{isIntersecting:false,intersectionRect:{width:0,height:0}}]);assert.equal(driver.visible(),false);assert.equal(changes,1);
 intersect([{isIntersecting:true,intersectionRect:{width:600,height:400}}]);assert.equal(driver.visible(),true);assert.equal(changes,2);
 environment.document.visibilityState='hidden';events.dispatchEvent(new Event('visibilitychange'));assert.equal(driver.visible(),false);assert.equal(changes,3);
 off();events.dispatchEvent(new Event('visibilitychange'));assert.equal(changes,3);assert.equal(disconnected,1);
});
test('closing a scene during static character loading rejects the pending load and releases its texture',async()=>{
 let disposed=0;const images=[];const canvas={width:0,height:0,getContext:()=>({clearRect(){},drawImage(){}})};
 environment.document={createElement:()=>canvas};environment.Image=class {constructor(){images.push(this);}set src(value){this.source=value;}};
 const three={CanvasTexture:class{dispose(){disposed++;}},SRGBColorSpace:'srgb',LinearFilter:'linear'};const lifetime=new SceneLifetime(),texture=new CharacterTexture(three,lifetime);
 const loading=texture.load('data:image/png;base64,fixture',false),rejected=assert.rejects(loading,/角色页面已关闭/);
 lifetime.dispose();await rejected;assert.equal(disposed,1);assert.equal(images[0].onload,null);assert.equal(images[0].onerror,null);assert.equal(images[0].source,'');assert.equal(canvas.width,1);
 await assert.rejects(texture.load('data:image/png;base64,fixture',false),/角色页面已关闭/);
});
test('render interpolation follows a checked path and never treats failed or requested actions as movement',()=>{
 const motion={id:'route',status:'moving',startedAt:1000,speed:2,path:[{x:0,z:0},{x:4,z:0},{x:4,z:3}]};
 let sampled=sampleMotion(motion,{x:-1,z:-1},2500);assert.equal(sampled.point.x,3);assert.equal(sampled.point.z,0);assert.equal(sampled.ended,false);
 sampled=sampleMotion(motion,{x:0,z:0},3500);assert.equal(sampled.point.x,4);assert.equal(sampled.point.z,1);
 sampled=sampleMotion(motion,{x:0,z:0},10000);assert.equal(sampled.point.x,4);assert.equal(sampled.point.z,3);assert.equal(sampled.ended,true);
 for(const status of ['requested','failed','cancelled']){const stopped=sampleMotion({...motion,status},{x:1,z:2},10000);assert.equal(stopped.point.x,1);assert.equal(stopped.point.z,2);assert.equal(stopped.moving,false);}
});
test('the 2D fallback keeps actual object interaction and ground coordinates without inventing a television action',async()=>{
 const walk=[],hotspots=[],character=[];let tree;
 const props={room:{revision:1,lighting:'day',character:{x:-3,z:1},furniture:[{id:'desk',kind:'desk',x:-5,z:-3,rotation:0},{id:'tv',kind:'tv',x:6,z:-4,rotation:0}]},hotspots:[{id:'desk-hotspot',furnitureId:'desk',label:'书桌',x:-5,z:-2}],onWalk:p=>walk.push(p),onHotspot:id=>hotspots.push(id),onCharacter:()=>character.push(true),onCharacterDrop(){},onFurnitureSelect(){},onFurnitureMove(){}};
 await act(async()=>{tree=Renderer.create(React.createElement(FallbackRoom,props),{createNodeMock:element=>element.type==='svg'?{getBoundingClientRect:()=>({left:0,top:0,width:900,height:600})}:null});});
 const desk=tree.root.findByProps({'aria-label':'书桌'});await act(async()=>desk.props.onClick({stopPropagation(){}}));assert.equal(hotspots[0],'desk-hotspot');assert.equal(walk.length,0);
 const tv=tree.root.findAll(node=>node.type==='g'&&node.props['aria-label']==='电视（布景）');assert.equal(tv.length,0,'television is scenery without an advertised click capability');
 const svg=tree.root.findByType('svg');await act(async()=>svg.props.onClick({clientX:450,clientY:300}));assert.equal(walk[0].x,0);assert.equal(walk[0].z,0);
 await act(async()=>svg.props.onClick({clientX:-100,clientY:300}));assert.equal(walk.length,1,'clicks outside the room never dispatch navigation');
 const actor=tree.root.findByProps({'aria-label':'大肥鱼互动，轻点摸摸，长按抓起'});await act(async()=>actor.props.onClick({stopPropagation(){}}));assert.equal(character.length,1);
 assert.match(JSON.stringify(tree.toJSON()),/大肥鱼位置/);await act(async()=>tree.unmount());
});
