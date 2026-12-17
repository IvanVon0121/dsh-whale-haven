import type * as Three from 'three';
import { deformCharacterVertex, restingFeet, type CharacterPose } from './CharacterMotion.js';
import type { GroundPoint, SceneFurniture } from './SceneTypes.js';
import { SceneLifetime } from './SceneLifecycle.js';
import { BedQuilt, ReadingBook } from './CharacterProps.js';

export type CharacterActionArt = 'sleep' | 'read' | 'grab' | 'touch';
export type CharacterActionTextures = Partial<Record<CharacterActionArt, Three.Texture>>;
const clamp = (n: number) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));

/** One local rig owns the visual layers. Textures are borrowed from the page's asset owner. */
export class CharacterRig {
  readonly mesh: Three.Mesh<Three.PlaneGeometry, Three.MeshBasicMaterial>;
  private readonly geometry: Three.PlaneGeometry;
  private readonly base: Float32Array;
  private readonly action: Three.Mesh<Three.PlaneGeometry, Three.MeshBasicMaterial>;
  private readonly notes: Three.Sprite[] = [];
  private readonly sleep: Three.Sprite[] = [];
  private readonly hearts: Three.Sprite[] = [];
  private readonly hum: Three.Sprite[] = [];
  private readonly book: ReadingBook;
  private readonly quilt: BedQuilt;
  private readonly lying: Three.Quaternion;
  private readonly turn: Three.Quaternion;
  private readonly tilt: Three.Quaternion;
  private readonly mattress: Three.Quaternion;
  private readonly axisZ: Three.Vector3;
  private readonly axisX: Three.Vector3;
  private readonly axisY: Three.Vector3;
  private readonly symbolRight: Three.Vector3;
  private readonly symbolUp: Three.Vector3;
  private readonly symbolFront: Three.Vector3;
  private readonly head: Three.Vector3;
  private readonly sleepHead: Three.Vector3;
  private readonly targetPosition: Three.Vector3;
  private readonly targetScale: Three.Vector3;
  private readonly targetQuaternion: Three.Quaternion;
  private readonly targetWorld: Three.Matrix4;
  private readonly relative: Three.Matrix4;
  private readonly localOffset: Three.Matrix4;
  private original?: Three.Texture;
  private actionTextures: CharacterActionTextures = {};
  private actionVisible = false;
  private closed = false;
  constructor(private readonly three: typeof Three, private readonly scene: Three.Scene, private readonly scope: SceneLifetime) {
    this.geometry = scope.own(new three.PlaneGeometry(3.2, 3.2, 18, 24));
    this.geometry.translate(0, 1.248, 0); this.base = new Float32Array(this.geometry.attributes.position!.array);
    const makeMaterial = () => scope.own(new three.MeshBasicMaterial({ color:'#ffffff', transparent:true, alphaTest:.055, depthWrite:false, side:three.DoubleSide }));
    this.mesh = new three.Mesh(this.geometry,makeMaterial()); this.mesh.visible=false;this.mesh.userData.pick={kind:'character'};scene.add(this.mesh);
    const actionGeometry=scope.own(new three.PlaneGeometry(3.2,3.2));actionGeometry.translate(0,1.248,0);
    this.action=new three.Mesh(actionGeometry,makeMaterial());this.action.name='approved-character-action-art';this.action.visible=false;this.action.matrixAutoUpdate=false;this.action.renderOrder=1;this.mesh.add(this.action);
    this.book=new ReadingBook(three,scope);this.mesh.add(this.book.root);
    this.quilt=new BedQuilt(three,scope);this.mesh.add(this.quilt.root);
    this.lying=new three.Quaternion();this.turn=new three.Quaternion();this.tilt=new three.Quaternion();this.mattress=new three.Quaternion();
    this.axisZ=new three.Vector3(0,0,1);this.axisX=new three.Vector3(1,0,0);this.axisY=new three.Vector3(0,1,0);
    // Approved sleeping art faces right: image right points along local -Z
    // toward the pillow, image up spans the mattress, its normal points up.
    const basis=new three.Matrix4().makeBasis(new three.Vector3(0,0,-1),new three.Vector3(-1,0,0),new three.Vector3(0,1,0));this.mattress.setFromRotationMatrix(basis);
    this.symbolRight=new three.Vector3();this.symbolUp=new three.Vector3();this.symbolFront=new three.Vector3();this.head=new three.Vector3();this.sleepHead=new three.Vector3();
    this.targetPosition=new three.Vector3();this.targetScale=new three.Vector3();this.targetQuaternion=new three.Quaternion();this.targetWorld=new three.Matrix4();this.relative=new three.Matrix4();this.localOffset=new three.Matrix4().makeTranslation(0,0,.005);
    this.makeSymbols('♪','#6495a9',this.notes);this.makeSymbols('z','#90a5b6',this.sleep);
    scope.add(()=>{this.closed=true;this.original=undefined;this.actionTextures={};this.actionVisible=false;this.mesh.material.map=null;this.action.material.map=null;scene.remove(this.mesh);for(const sprite of [...this.notes,...this.sleep,...this.hearts,...this.hum])scene.remove(sprite);});
  }
  private makeSymbols(glyph: string,color: string,output: Three.Sprite[],count=3) {
    const canvas=document.createElement('canvas');canvas.width=glyph==='哼～'?192:96;canvas.height=96;
    const context=canvas.getContext('2d');if(!context)return;
    context.font=glyph==='z'?'italic 64px Georgia, serif':glyph==='哼～'?'46px sans-serif':'70px Georgia, serif';context.textAlign='center';context.textBaseline='middle';context.fillStyle=color;
    context.lineWidth=6;context.strokeStyle='#fff9ee';context.strokeText?.(glyph,canvas.width/2,48);context.fillText(glyph,canvas.width/2,48);
    const texture=this.scope.own(new this.three.CanvasTexture(canvas));texture.colorSpace=this.three.SRGBColorSpace;
    for(let i=0;i<count;i++){const material=this.scope.own(new this.three.SpriteMaterial({map:texture,transparent:true,depthWrite:false,depthTest:false,toneMapped:false,opacity:0}));const sprite=new this.three.Sprite(material);sprite.scale.setScalar(.42);sprite.renderOrder=20;sprite.visible=false;output.push(sprite);this.scene.add(sprite);}
    this.scope.add(()=>{canvas.width=canvas.height=1;});
  }
  setTexture(texture?: Three.Texture) {
    if(this.closed)return;this.original=texture;
    if(this.mesh.material.map!==(texture??null)){this.mesh.material.map=texture??null;this.mesh.material.needsUpdate=true;}this.mesh.visible=!!texture||this.action.visible;this.mesh.material.visible=!!texture&&!this.action.visible;
  }
  /** All approved textures use the same 640px canvas and original opaque foot baseline. */
  setActionTextures(textures: CharacterActionTextures) {
    if(this.closed)return;
    for(const key of ['sleep','read','grab','touch'] as const)if(textures[key])this.actionTextures[key]=textures[key];
    if(!this.hearts.length&&Object.values(this.actionTextures).length){this.makeSymbols('♡','#bc8f91',this.hearts);this.makeSymbols('哼～','#668c94',this.hum,1);}
  }
  private placeSleepingFrame(bed:SceneFurniture,rest:number,camera:Three.Camera) {
    const angle=-bed.rotation*Math.PI/180,scale=.9;
    this.turn.setFromAxisAngle(this.axisY,angle);
    this.targetPosition.set(1.05*scale,.80,-.50).applyAxisAngle(this.axisY,angle);this.targetPosition.x+=bed.x;this.targetPosition.z+=bed.z;
    this.targetPosition.lerpVectors(this.mesh.position,this.targetPosition,rest);
    this.targetQuaternion.copy(camera.quaternion).slerp(this.turn.clone().multiply(this.mattress),rest);
    this.targetScale.set(scale,scale,scale);
    this.targetWorld.compose(this.targetPosition,this.targetQuaternion,this.targetScale);
    this.relative.copy(this.mesh.matrixWorld).invert().multiply(this.targetWorld);
    this.action.matrix.copy(this.relative);this.action.matrixWorldNeedsUpdate=true;this.quilt.root.matrix.copy(this.relative);this.quilt.root.matrixWorldNeedsUpdate=true;
  }
  update(pose:CharacterPose,point:GroundPoint,camera:Three.Camera,facing:number,now:number) {
    if(this.closed)return;
    const requested=pose.art??(pose.mode==='rest'?'sleep':pose.mode==='read'?'read':pose.mode==='grab'?'grab':pose.mode==='touch'?'touch':'still');
    const texture=requested==='still'?undefined:this.actionTextures[requested];
    const artBlend=texture?clamp(pose.artBlend??1):0;
    // Two different portraits must never overlap into a double face. Keep one
    // opaque character layer while motion and props retain continuous weights.
    // The separate entry/exit thresholds avoid flickering near a phase boundary.
    this.actionVisible=!!texture&&(this.actionVisible?artBlend>=.04:artBlend>.12);
    const feet=pose.bed?restingFeet(pose.bed):undefined,rest=feet?clamp(pose.rest):0,newSleep=requested==='sleep'&&!!texture&&!!pose.bed;
    this.mesh.visible=!!this.original||!!texture;
    this.mesh.position.set(point.x+((feet?.x??point.x)-point.x)*rest,.09+pose.lift+((feet?.y??.09)-.09)*rest,point.z+((feet?.z??point.z)-point.z)*rest);
    this.mesh.quaternion.copy(camera.quaternion);
    // Old public placeholder fixtures retain their fallback. The actual local
    // sleep transition moves the curled art instead of rotating the standing art flat.
    if(feet&&rest>0&&!newSleep){this.lying.setFromAxisAngle(this.axisX,-Math.PI/2);this.turn.setFromAxisAngle(this.axisY,feet.rotation);this.lying.premultiply(this.turn);this.mesh.quaternion.slerp(this.lying,rest);}
    this.tilt.setFromAxisAngle(this.axisZ,pose.tilt);this.mesh.quaternion.multiply(this.tilt);
    const shrink=1-rest*.08;this.mesh.scale.set(facing*pose.scaleX*shrink,pose.scaleY*shrink,1);
    const position=this.geometry.attributes.position!,uv=this.geometry.attributes.uv!;
    for(let i=0;i<position.count;i++){const vertex=deformCharacterVertex(this.base[i*3]!,this.base[i*3+1]!,uv.getX(i),uv.getY(i),pose);position.setXY(i,vertex.x,vertex.y);}position.needsUpdate=true;
    this.mesh.material.opacity=this.actionVisible?0:1;this.mesh.material.visible=!!this.original&&!this.actionVisible;
    if(this.action.material.map!==(texture??null)){this.action.material.map=texture??null;this.action.material.needsUpdate=true;}this.action.visible=this.actionVisible;this.action.material.opacity=1;
    this.mesh.updateMatrixWorld(true);
    if(newSleep&&pose.bed)this.placeSleepingFrame(pose.bed,rest,camera);else{this.action.matrix.copy(this.localOffset);this.action.matrixWorldNeedsUpdate=true;}
    this.book.update(pose.pageTurn??(pose.reducedMotion?0:(Math.sin(now/1800)+1)/2),pose.mode==='read'&&rest<.02);
    this.quilt.update(pose.cover??rest,newSleep?artBlend:0,pose.breath??0);
    const symbolTime=pose.reducedMotion?1800:now;
    this.symbolRight.set(1,0,0).applyQuaternion(camera.quaternion);this.symbolUp.set(0,1,0).applyQuaternion(camera.quaternion);this.symbolFront.set(0,0,1).applyQuaternion(camera.quaternion);
    this.head.set(.1*this.mesh.scale.x,2.12*this.mesh.scale.y,0).applyQuaternion(this.mesh.quaternion).add(this.mesh.position);this.sleepHead.copy(this.head);
    if(newSleep){this.sleepHead.set(.55,1.05,0).applyMatrix4(this.targetWorld);}else if(feet)this.sleepHead.set(feet.x-Math.sin(feet.rotation)*1.65,feet.y+.16,feet.z-Math.cos(feet.rotation)*1.65);
    this.updateSymbols(this.notes,pose.notes,this.head,symbolTime,false);this.updateSymbols(this.sleep,rest*.85,this.sleepHead,symbolTime,true);
    const affection=clamp(pose.affection??0);this.updateSymbols(this.hearts,affection,this.head,pose.reducedMotion?1800:(pose.ageMs??now),false);
    for(const sprite of this.hearts)sprite.scale.multiplyScalar(.65);
    for(const sprite of this.hum){sprite.visible=this.mesh.visible&&affection>.02;sprite.position.copy(this.head).addScaledVector(this.symbolRight,-.64).addScaledVector(this.symbolUp,.16).addScaledVector(this.symbolFront,.12);sprite.scale.set(.76,.38,1);sprite.material.opacity=affection*.83;}
  }
  private updateSymbols(sprites:Three.Sprite[],strength:number,anchor:Three.Vector3,now:number,sleeping:boolean) {
    sprites.forEach((sprite,index)=>{const phase=((now/(sleeping?2600:2200)+index/3)%1);sprite.visible=this.mesh.visible&&strength>.01;sprite.position.copy(anchor).addScaledVector(this.symbolRight,(sleeping?.25:.42)+Math.sin(phase*3+index)*.12).addScaledVector(this.symbolUp,(sleeping?.22:.30)+phase*(sleeping?.42:.55)).addScaledVector(this.symbolFront,.12);sprite.scale.setScalar((sleeping?.32:.48)+phase*.12);sprite.material.opacity=strength*Math.sin(phase*Math.PI)*.8;sprite.material.rotation=sleeping?0:Math.sin(phase*4)*.18;});
  }
}
