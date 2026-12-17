import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as Three from 'three';

const compiled = await build({ stdin: { contents: 'export * from "./src/client/scene/CharacterPoseAtlas.ts"; export { SceneLifetime } from "./src/client/scene/SceneLifecycle.ts";', resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false });
const source = 'data:image/webp;base64,UklGRg==';
function fixture(options = {}) {
  const images = [], canvases = [], textures = [];
  const width = options.width ?? 1261, height = options.height ?? 1247;
  const pixels = options.pixels ?? new Uint8ClampedArray(width * height * 4);
  if (!options.pixels) for (const [x,y] of [[20,30],[650,40],[30,600],[670,610]]) if(x<width&&y<height)pixels[(y*width+x)*4+3] = 255;
  class Image {
    naturalWidth = width; naturalHeight = height; onload = null; onerror = null; decoding = ''; value = '';
    constructor() { images.push(this); }
    get src() { return this.value; }
    set src(value) { this.value = value; if (value && options.auto !== false) queueMicrotask(() => options.decodeError ? this.onerror?.() : this.onload?.()); }
  }
  class CanvasTexture extends Three.CanvasTexture {
    constructor(canvas) { super(canvas); this.disposals = 0; this.addEventListener('dispose', () => this.disposals++); textures.push(this); }
  }
  const document = { createElement(tag) {
    assert.equal(tag, 'canvas'); const index=canvases.length, canvas={width:0,height:0,draws:[]}; canvases.push(canvas);
    canvas.getContext=() => options.noContextAt === index ? null : {
      drawImage(...args) { if (options.drawErrorAt === index) throw new Error('draw failed'); canvas.draws.push(args); },
      getImageData() { if (options.pixelError) throw new Error('pixel read failed'); return {data:pixels}; },
    };
    return canvas;
  } };
  const module={exports:{}}; vm.runInNewContext(compiled.outputFiles[0].text,{module,exports:module.exports,Image,document});
  const {CharacterPoseAtlas,SceneLifetime}=module.exports, scope=new SceneLifetime(), atlas=new CharacterPoseAtlas({...Three,CanvasTexture},scope);
  return { ...module.exports, atlas, scope, images, canvases, textures, pixels };
}
const same = value => JSON.parse(JSON.stringify(value));

test('the approved unequal rows cut at y585, preserving the lower poses heads instead of splitting the sheet in half', () => {
  const f=fixture(); const regions=same(f.poseRegions());
  assert.deepEqual(regions,[{x:0,y:0,width:630,height:585},{x:630,y:0,width:631,height:585},{x:0,y:585,width:630,height:662},{x:630,y:585,width:631,height:662}]);
  assert.equal(regions.reduce((n,r)=>n+r.width*r.height,0),1261*1247);
  for(const [width,height] of [[1260,1247],[1261,1248],[0,0],[NaN,1247]])assert.throws(()=>f.poseRegions(width,height),/尺寸/);
  f.scope.dispose();
});

test('alpha trimming ignores faint transparent pixels and never pads across a neighbouring pose boundary', () => {
  const f=fixture(), data=new Uint8ClampedArray(8*6*4), region={x:4,y:1,width:4,height:4};
  data[(0*8+0)*4+3]=255; // Another sprite outside this cell must not affect the result.
  data[(1*8+4)*4+3]=24; // Compression fringe below the threshold is not opaque.
  data[(2*8+7)*4+3]=25;
  assert.deepEqual(same(f.opaqueBounds(data,8,6,region)),{x:5,y:1,width:3,height:4});
  assert.throws(()=>f.opaqueBounds(new Uint8ClampedArray(8*6*4),8,6,region),/缺少角色/);
  f.scope.dispose();
});

test('invalid, empty, fractional or out-of-bounds pixel regions are rejected before scanning', () => {
  const f=fixture(),data=new Uint8ClampedArray(8*6*4);
  const bad=[{x:0,y:0,width:0,height:1},{x:0,y:0,width:-1,height:1},{x:NaN,y:0,width:1,height:1},{x:0,y:.5,width:1,height:1},{x:7,y:0,width:2,height:1},{x:0,y:5,width:1,height:2}];
  for(const region of bad)assert.throws(()=>f.opaqueBounds(data,8,6,region),/像素范围/);
  assert.throws(()=>f.opaqueBounds(new Uint8ClampedArray(1),8,6,{x:0,y:0,width:1,height:1}),/像素范围/);
  assert.throws(()=>f.opaqueBounds(data,8.5,6,{x:0,y:0,width:1,height:1}),/像素范围/); f.scope.dispose();
});

test('normalization keeps every pose on the same 568px baseline and inside the original canvas', () => {
  const f=fixture();
  for(const bounds of [{x:15,y:20,width:200,height:600},{x:2,y:5,width:800,height:250},{x:3,y:8,width:1,height:1}]){
    const r=f.normalizedPoseRect(bounds); assert(Math.abs(r.x+r.width/2-320)<1e-10); assert(Math.abs(r.y+r.height-568)<1e-10);
    assert(r.width<=500&&r.height<=426); assert(r.x>=0&&r.y>=0&&r.x+r.width<=640&&r.y+r.height<=640);
    assert(Math.abs(r.width/r.height-bounds.width/bounds.height)<1e-10,'pose aspect ratio must not be stretched');
  }
  for(const bounds of [{x:0,y:0,width:0,height:3},{x:0,y:0,width:Infinity,height:3},{x:NaN,y:0,width:3,height:3}])assert.throws(()=>f.normalizedPoseRect(bounds),/范围/);
  f.scope.dispose();
});

test('only bounded, nonempty local WebP data is accepted; malformed whitespace does not create a decoder', async () => {
  const f=fixture();
  for(const value of ['', ' ', 'https://example.com/avatar.webp','file:///tmp/avatar.webp','data:image/png;base64,UklGRg==','data:image/webp;base64,','data:image/webp;base64,UklG Rg==','data:image/webp;base64,UklGRg==\n',source+'x'.repeat(4*1024*1024)])await assert.rejects(f.atlas.load(value),/本机动作素材/);
  assert.equal(f.images.length,0); assert.equal(f.canvases.length,0); assert.equal(f.textures.length,0);
  const loaded=await f.atlas.load(source); assert.equal(Object.keys(loaded).length,4,'invalid input does not consume the one valid decode opportunity'); f.scope.dispose();
});

test('one successful decode creates four normalized sRGB textures and clears the temporary source pixels', async () => {
  const f=fixture();const loaded=await f.atlas.load(source);
  assert.deepEqual(Object.keys(loaded),['sleep','read','grab','touch']); assert.equal(f.images.length,1); assert.equal(f.images[0].src,'');assert.equal(f.images[0].onload,null);assert.equal(f.images[0].onerror,null);
  assert.equal(f.canvases.length,5);assert.equal(f.canvases[0].width,1);assert.equal(f.canvases[0].height,1);
  for(const canvas of f.canvases.slice(1)){
    assert.equal(canvas.width,640);assert.equal(canvas.height,640);assert.equal(canvas.draws.length,1);
    const [,sx,sy,sw,sh,x,y,width,height]=canvas.draws[0]; assert(sx>=0&&sy>=0&&sw>0&&sh>0);assert(Math.abs(x+width/2-320)<1e-10);assert(Math.abs(y+height-568)<1e-10);
  }
  for(const texture of f.textures){assert.equal(texture.colorSpace,Three.SRGBColorSpace);assert.equal(texture.minFilter,Three.LinearFilter);assert.equal(texture.magFilter,Three.LinearFilter);assert.equal(texture.generateMipmaps,false);}
  await assert.rejects(f.atlas.load(source),/已读取|正在读取/);assert.equal(f.images.length,1);
  f.atlas.dispose(); f.atlas.dispose(); f.scope.dispose();assert(f.textures.every(texture=>texture.disposals===1));assert(f.canvases.every(canvas=>canvas.width===1&&canvas.height===1));
});

test('closing the page while decoding settles the pending caller and ignores a captured late onload', async () => {
  const f=fixture({auto:false}), pending=f.atlas.load(source), image=f.images[0], late=image.onload;
  f.scope.dispose(); await assert.rejects(pending,/页面已关闭/); assert.equal(image.src,'');assert.equal(image.onload,null);assert.equal(image.onerror,null);
  late(); await Promise.resolve(); assert.equal(f.canvases.length,0);assert.equal(f.textures.length,0);await assert.rejects(f.atlas.load(source),/页面已关闭/);
});

test('a concurrent load is rejected without orphaning the first pending decoder', async () => {
  const f=fixture({auto:false}), first=f.atlas.load(source); await assert.rejects(f.atlas.load(source),/正在读取|已读取/); assert.equal(f.images.length,1);
  f.atlas.dispose();await assert.rejects(first,/页面已关闭/);f.scope.dispose();assert.equal(f.images[0].src,'');
});

test('decode, dimension, canvas and pixel failures clear every temporary image and canvas', async () => {
  for(const options of [{decodeError:true},{width:1260},{noContextAt:0},{pixelError:true},{drawErrorAt:0}]){
    const f=fixture(options);await assert.rejects(f.atlas.load(source));assert.equal(f.images[0].src,'');assert.equal(f.images[0].onload,null);assert.equal(f.images[0].onerror,null);
    assert(f.canvases.every(canvas=>canvas.width===1&&canvas.height===1));assert.equal(f.textures.length,0);f.scope.dispose();
  }
});

test('a blank later cell or failed output canvas releases textures already produced by earlier cells exactly once', async () => {
  const pixels=new Uint8ClampedArray(1261*1247*4);for(const [x,y] of [[20,30],[650,40]])pixels[(y*1261+x)*4+3]=255;
  for(const options of [{pixels},{noContextAt:3},{drawErrorAt:3}]){
    const f=fixture(options);await assert.rejects(f.atlas.load(source));assert.equal(f.textures.length,2);assert(f.textures.every(texture=>texture.disposals===1));
    assert(f.canvases.every(canvas=>canvas.width===1&&canvas.height===1));assert.equal(f.images[0].src,'');f.scope.dispose();assert(f.textures.every(texture=>texture.disposals===1));
  }
});

test('a lifetime already disposed cannot create images, canvases or textures', async () => {
  const f=fixture(); f.scope.dispose();const lateAtlas=new f.CharacterPoseAtlas(Three,f.scope);await assert.rejects(f.atlas.load(source),/页面已关闭/);await assert.rejects(lateAtlas.load(source),/页面已关闭/);assert.equal(f.images.length,0);assert.equal(f.canvases.length,0);assert.equal(f.textures.length,0);
});
