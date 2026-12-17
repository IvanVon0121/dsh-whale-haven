import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as Three from 'three';

const compiled=await build({stdin:{contents:'export { CharacterRig } from "./src/client/scene/CharacterRig.ts"; export { ReadingBook,BedQuilt } from "./src/client/scene/CharacterProps.ts"; export { SceneLifetime } from "./src/client/scene/SceneLifecycle.ts";',resolveDir:fileURLToPath(new URL('..',import.meta.url)),loader:'ts'},bundle:true,platform:'node',format:'cjs',write:false});
const module={exports:{}};
vm.runInNewContext(compiled.outputFiles[0].text,{module,exports:module.exports,document:{createElement:()=>{const canvas={width:96,height:96,glyph:'',getContext:()=>({fillText(value){canvas.glyph=value;}})};return canvas;}}});
const {CharacterRig,ReadingBook,SceneLifetime}=module.exports;
const base={mode:'idle',lift:0,scaleX:1,scaleY:1,tilt:0,rest:0,notes:0,breath:0,wave:0,reducedMotion:false,art:'still',artBlend:0,ageMs:0,cover:0,pageTurn:0,affection:0,grab:0};
function fixture(t){const scene=new Three.Scene(),scope=new SceneLifetime(),rig=new CharacterRig(Three,scene,scope),original=new Three.Texture(),textures=Object.fromEntries(['sleep','read','grab','touch'].map(name=>[name,Object.assign(new Three.Texture(),{name})]));rig.setTexture(original);rig.setActionTextures(textures);t.after(()=>{scope.dispose();original.dispose();Object.values(textures).forEach(x=>x.dispose());});return{scene,scope,rig,original,textures};}
function camera(x=14,z=14){const value=new Three.OrthographicCamera(-10,10,8,-8,.1,100);value.position.set(x,18,z);value.lookAt(0,0,0);value.updateMatrixWorld(true);return value;}
function update(f,pose,cam=camera(),facing=1){f.rig.update({...base,...pose},{x:0,z:0},cam,facing,3200);f.rig.mesh.updateMatrixWorld(true);return f.rig.mesh.getObjectByName('approved-character-action-art');}

test('approved textures replace only the active visual layer; idle/walk keep the original borrowed texture',t=>{
 const f=fixture(t);for(const art of ['sleep','read','grab','touch']){const pose={mode:art==='sleep'?'rest':art,art,artBlend:1,...(art==='sleep'?{rest:1,cover:1,bed:{id:'bed',kind:'bed',x:0,z:0,rotation:0}}:{})};const layer=update(f,pose);assert.equal(layer.material.map,f.textures[art]);assert(layer.visible);assert.equal(layer.material.opacity,1);assert.equal(f.rig.mesh.material.map,f.original);assert.equal(f.rig.mesh.material.opacity,0);}
 const layer=update(f,{mode:'walk',art:'still',artBlend:0});assert.equal(layer.visible,false);assert.equal(f.rig.mesh.material.opacity,1);assert.equal(f.rig.mesh.material.map,f.original);
});
test('partial pose weights select a single opaque portrait without changing texture ownership',t=>{
 const f=fixture(t),layer=update(f,{mode:'touch',art:'touch',artBlend:.4,affection:.4});assert.equal(layer.material.opacity,1);assert.equal(f.rig.mesh.material.opacity,0);assert.equal(f.rig.mesh.material.visible,false);assert.equal(f.rig.mesh.visible,true,'the parent remains visible so its action and props still render');let disposed=0;Object.values(f.textures).forEach(tex=>tex.addEventListener('dispose',()=>disposed++));f.scope.dispose();assert.equal(disposed,0,'the page asset owner, not the rig, disposes borrowed images');assert.equal(f.scene.children.length,0);assert.equal(f.rig.mesh.material.map,null);assert.equal(layer.material.map,null);
});
test('all action weights use one full-alpha character layer, with hysteresis across adjacent phases',t=>{
 const f=fixture(t);let active=false;
 for(const art of['sleep','read','grab','touch'])for(const weight of[0,.05,.12,.121,.09,.041,.039,.05,.13,.4,.99,1,.5,.04,.039,0,NaN]){
  const value=Number.isFinite(weight)?weight:0;active=active?value>=.04:value>.12;
  const layer=update(f,{mode:art==='sleep'?'rest':art,art,artBlend:weight,...(art==='sleep'?{rest:value,cover:.6,bed:{id:'bed',kind:'bed',x:0,z:0,rotation:0}}:{})});
  const visible=[f.rig.mesh,layer].filter(node=>node.visible&&node.material.visible&&node.material.opacity>0);assert.equal(visible.length,1,`${art} ${weight} has exactly one face`);assert.equal(visible[0].material.opacity,1);assert.equal(layer.visible,active);assert.equal(f.rig.mesh.visible,true);
 }
 update(f,{art:'grab',mode:'grab',artBlend:.8});const next=update(f,{art:'touch',mode:'touch',artBlend:.08});assert(next.visible,'an adjacent action uses the current hysteresis state');assert.equal(next.material.map,f.textures.touch);assert.equal(f.rig.mesh.material.visible,false);
 const idle=update(f,{art:'still',mode:'idle'});assert.equal(idle.visible,false);assert.equal(f.rig.mesh.material.visible,true);assert.equal(f.rig.mesh.material.opacity,1);
});
test('a sleeping pose keeps its mattress anchor when approved art arrives after the original placeholder',t=>{
 const scene=new Three.Scene(),scope=new SceneLifetime(),rig=new CharacterRig(Three,scene,scope),original=new Three.Texture(),sleep=new Three.Texture(),cam=camera(),bed={id:'late-bed',kind:'bed',x:4,z:-2,rotation:90};
 t.after(()=>{scope.dispose();original.dispose();sleep.dispose();});rig.setTexture(original);
 const pose={...base,mode:'rest',art:'sleep',artBlend:1,rest:1,cover:1,bed};rig.update(pose,{x:3,z:0},cam,-1,3000);const before=rig.mesh.position.clone();assert.equal(rig.mesh.material.visible,true);
 rig.setActionTextures({sleep});rig.update(pose,{x:3,z:0},cam,-1,3016);rig.mesh.updateMatrixWorld(true);const layer=rig.mesh.getObjectByName('approved-character-action-art');assert(rig.mesh.position.distanceTo(before)<1e-9);assert(layer.visible);assert.equal(layer.material.opacity,1);assert.equal(rig.mesh.material.visible,false);
 const head=new Three.Vector3(.55,1.05,0).applyMatrix4(layer.matrixWorld),normal=new Three.Vector3(0,0,1).transformDirection(layer.matrixWorld),local=head.clone().sub(new Three.Vector3(bed.x,0,bed.z)).applyAxisAngle(new Three.Vector3(0,1,0),bed.rotation*Math.PI/180);assert(Math.abs(head.y-.8)<1e-7);assert(normal.y>.999);assert(Math.abs(local.x)<.03&&local.z<-.9&&local.z>-1.2);assert(rig.mesh.getObjectByName('life-bed-quilt').visible);
});
test('the new curled pose lies in the mattress frame with its right-facing head at the pillow for every bed rotation',t=>{
 const f=fixture(t);for(const rotation of[0,90,180,270])for(const cam of[camera(),camera(-14,14),camera(14,-14)]){const bed={id:'bed',kind:'bed',x:4,z:-2,rotation};const layer=update(f,{mode:'rest',art:'sleep',artBlend:1,rest:1,cover:1,bed},cam,-1);const normal=new Three.Vector3(0,0,1).transformDirection(layer.matrixWorld);assert(normal.y>.999,'the new curled art faces up from the actual mattress');const head=new Three.Vector3(.55,1.05,0).applyMatrix4(layer.matrixWorld);assert(Math.abs(head.y-.8)<1e-7);const local=head.clone().sub(new Three.Vector3(bed.x,0,bed.z)).applyAxisAngle(new Three.Vector3(0,1,0),rotation*Math.PI/180);assert(Math.abs(local.x)<.03);assert(local.z<-.9&&local.z>-1.2,'the head follows the pillow, independent of the last walking mirror or camera');}
});
test('the physical quilt covers torso and legs while leaving the approved face and left tail exposed',t=>{
 const f=fixture(t),bed={id:'bed',kind:'bed',x:0,z:0,rotation:90};const layer=update(f,{mode:'rest',art:'sleep',artBlend:1,rest:1,cover:1,bed});const quilt=f.rig.mesh.getObjectByName('life-bed-quilt'),cloth=quilt.getObjectByName('quilt-body-and-leg-cover');assert(quilt.visible);const normal=new Three.Vector3(0,0,1).transformDirection(layer.matrixWorld);
 const hitsAt=(x,y)=>{const at=new Three.Vector3(x,y,0).applyMatrix4(layer.matrixWorld);return new Three.Raycaster(at.clone().addScaledVector(normal,1),normal.clone().negate()).intersectObject(cloth);};
 assert(hitsAt(.1,.38).length>0,'cloth is above the actual body region');assert.equal(hitsAt(.55,1.05).length,0,'the face at the pillow is uncovered');assert.equal(hitsAt(-.95,1.0).length,0,'the tail can peek out beyond the left cloth edge');
 const positions=cloth.geometry.getAttribute('position'),before=Math.max(...Array.from({length:positions.count},(_,i)=>positions.getY(i)));update(f,{mode:'rest',art:'sleep',artBlend:1,rest:1,cover:.2,bed});const lower=Math.max(...Array.from({length:positions.count},(_,i)=>positions.getY(i)));assert(lower<before-.25,'the blanket edge really rises, rather than merely changing a visibility flag');
});
test('new sleeping art and quilt recover together; a normal standing layer remains a billboard during entry',t=>{
 const f=fixture(t),cam=camera(),bed={id:'bed',kind:'bed',x:0,z:0,rotation:0};update(f,{mode:'rest',art:'sleep',artBlend:.5,rest:.5,cover:.3,bed},cam);assert(f.rig.mesh.quaternion.angleTo(cam.quaternion)<1e-8,'the standing original is not rotated flat to fake the curled pose');const quilt=f.rig.mesh.getObjectByName('life-bed-quilt');assert(quilt.visible);update(f,{mode:'grab',art:'grab',artBlend:1,rest:0,cover:0,grab:1,lift:.8},cam);assert.equal(quilt.visible,false);assert.equal(f.rig.mesh.getObjectByName('approved-character-action-art').material.map,f.textures.grab);
});
test('reading pages are visibly open and face upward toward the character, with the exterior cover on the viewer side',t=>{
 const scope=new SceneLifetime(),book=new ReadingBook(Three,scope);t.after(()=>scope.dispose());book.update(0,true);const page=book.root.getObjectByName('book-right-upward-page'),normal=page.geometry.getAttribute('normal');assert(normal.getY(0)>.82);assert(normal.getZ(0)>.5);assert(book.root.children.some(node=>node.name==='book-visible-outer-cover-edge'));assert(book.root.children.some(node=>node.name==='book-visible-page-stack'));const a=page.geometry.getAttribute('position');const yRange=Math.max(...Array.from({length:a.count},(_,i)=>a.getY(i)))-Math.min(...Array.from({length:a.count},(_,i)=>a.getY(i)));assert(yRange>.26&&yRange<.29,'the open interior has readable depth instead of looking like a closed horizontal bar');
 const cover=book.root.getObjectByName('book-visible-outer-cover-edge').geometry.getAttribute('position');assert(cover.getZ(0)>a.getZ(2),'the exterior edge remains in front of the upward page');
 for(let turn=0;turn<=1.001;turn+=.025){book.update(turn,true);book.root.traverse(node=>{const positions=node.geometry?.getAttribute('position');if(!positions)return;for(let i=0;i<positions.count;i++)assert(positions.getY(i)+book.root.position.y<.72,'every static and moving page vertex stays below the actual chin throughout the flip');});}
});
test('a single real paper sheet flips from reader-right to reader-left around its spine and stays below the chin',t=>{
 const f=fixture(t);const values=[];for(const pageTurn of[.01,.5,.99]){update(f,{mode:'read',art:'read',artBlend:1,pageTurn});const page=f.rig.mesh.getObjectByName('book-turning-right-to-left-page');assert(page.visible);const positions=page.geometry.getAttribute('position');values.push(positions.getX(12));let top=-Infinity;page.updateWorldMatrix(true,false);for(let i=0;i<positions.count;i++)top=Math.max(top,new Three.Vector3().fromBufferAttribute(positions,i).applyMatrix4(page.matrixWorld).project(camera()).y);const chin=new Three.Vector3(.60,.72,0).applyMatrix4(f.rig.mesh.matrixWorld).project(camera());assert(top<chin.y-.004);}
 assert(values[0]>.35&&Math.abs(values[1])<.03&&values[2]<-.35,'the outer edge passes through the spine and settles on the left');
 update(f,{mode:'view',art:'still',artBlend:0});assert.equal(f.rig.mesh.getObjectByName('life-reading-book').visible,false);
});
test('touch uses the real closed-eye portrait with transient hearts and hum signs outside its face',t=>{
 const f=fixture(t),cam=camera();update(f,{mode:'touch',art:'touch',artBlend:1,affection:1,ageMs:800},cam);const layer=f.rig.mesh.getObjectByName('approved-character-action-art');assert.equal(layer.material.map,f.textures.touch);const signs=f.scene.children.filter(node=>node.isSprite&&['♡','哼～'].includes(node.material.map.image.glyph));assert.equal(signs.length,4);assert(signs.every(node=>node.visible));const face=new Three.Vector3(.4,1.2,0).applyMatrix4(layer.matrixWorld).project(cam);for(const node of signs){assert(node.position.clone().project(cam).y>face.y+.03,'the actual happy face remains readable');}update(f,{mode:'idle',affection:0,art:'still'});assert(signs.every(node=>!node.visible));
});
test('all new geometry, materials and symbol canvases release once and late texture bindings stay inert',t=>{
 const f=fixture(t);update(f,{mode:'touch',art:'touch',artBlend:1,affection:1});const owned=new Set();f.rig.mesh.traverse(node=>{if(node.geometry)owned.add(node.geometry);if(node.material)owned.add(node.material);});let releases=0;for(const obj of owned)obj.addEventListener('dispose',()=>releases++);f.scope.dispose();f.scope.dispose();assert.equal(releases,owned.size);assert.equal(f.scene.children.length,0);f.rig.setActionTextures(f.textures);f.rig.setTexture(f.original);assert.equal(f.scene.children.length,0);assert.equal(f.rig.mesh.material.map,null);
});
