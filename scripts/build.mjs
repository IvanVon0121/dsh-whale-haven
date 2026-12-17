import { build } from 'esbuild';
import { mkdir, access, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const manifest=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
const includeLocal=process.env.WHALE_LOCAL_ASSETS==='1';
await rm(resolve(root,'lib'),{recursive:true,force:true});
await mkdir(resolve(root,'lib'),{recursive:true});await mkdir(resolve(root,'artifacts'),{recursive:true});
const define={__WHALE_VERSION__:JSON.stringify(manifest.version),__WHALE_LOCAL_ASSETS__:String(includeLocal)};
const entries={index:'src/index.ts','typert.host':'src/typert.ts','typert.remote-client':'src/typert.remote-client.ts',model:'src/host/DshWhaleModel.ts',controller:'src/client/WhaleController.ts',sceneService:'src/host/RoomSceneService.ts',weatherService:'src/host/ShanghaiWeatherService.ts',pdfTextAdapter:'src/host/PdfTextAdapter.ts',bookUploadService:'src/host/BookUploadService.ts','pdf-worker':'src/host/pdf-worker.ts'};
for(const [name,path] of Object.entries(entries))if(await access(resolve(root,path)).then(()=>true,()=>false))await build({absWorkingDir:root,entryPoints:[path],outfile:`lib/${name}.js`,bundle:true,platform:'node',format:'esm',target:'node22',sourcemap:false,define,external:['@deepseek-ai/*','react','react/*']});
// PDF.js is bundled into the dedicated worker; preserve the licences inside the
// installable package rather than depending on the developer's node_modules.
await mkdir(resolve(root,'lib/licenses'),{recursive:true});
for(const [source,destination] of [['LICENSE','unpdf-MIT.txt'],['dist/licenses/LICENSE_PDFJS','PDFJS-Apache-2.0.txt']])await writeFile(resolve(root,'lib/licenses',destination),await readFile(resolve(root,'node_modules/unpdf',source)));
for(const f of await readdir(resolve(root,'src/domain')))if(f.endsWith('.ts')&&f!=='index.ts')await build({absWorkingDir:root,entryPoints:[f === 'Room.ts' ? 'src/Room.ts' : `src/domain/${f}`],outfile:`lib/${f.replace(/\.ts$/,'')}.js`,bundle:true,platform:'node',format:'esm',target:'node22',define,external:['@deepseek-ai/*']});
const wrap=(chunk,code)=>`window.__ModuleLoader__.load({id:"dsh-whale-haven",${chunk?`chunk:${JSON.stringify(chunk)},`:''}factory(require){const module={exports:{}};const exports=module.exports;\n${code}\nreturn module.exports;}});\n`;
const browserOptions={absWorkingDir:root,bundle:true,platform:'browser',format:'cjs',target:'es2022',jsx:'automatic',minify:true,define,external:['@deepseek-ai/*','react','react/*'],write:false};
const client=await build({...browserOptions,entryPoints:['src/client/index.tsx'],plugins:[{name:'native-lazy-scene',setup(b){b.onResolve({filter:/ThreeRuntime(?:\.js|\.ts)$/},args=>args.kind==='dynamic-import'?{path:'whale-native-scene',external:true}:undefined);}}]});
const clientCode=client.outputFiles[0].text.replace(/import\(["']whale-native-scene["']\)/g,'require.async("./client.scene.js")');
await writeFile(resolve(root,'lib/client.js'),wrap('',clientCode));
if(await access(resolve(root,'src/client/scene/ThreeRuntime.ts')).then(()=>true,()=>false)){
 const scene=await build({...browserOptions,entryPoints:['src/client/scene/ThreeRuntime.ts']});await writeFile(resolve(root,'lib/client.scene.js'),wrap('client.scene.js',scene.outputFiles[0].text));
}
const hashes={};
for(const [action,file,mime] of [['still','idle.png','image/png'],['idle','idle.webp','image/webp'],['run','run.webp','image/webp'],['actions','actions-v1.webp','image/webp']]){
 let url='';if(includeLocal){const bytes=await readFile(resolve(root,'assets/characters/dafeiyu',file));if(bytes.length>4*1024*1024)throw new Error('Local character resource exceeds 4 MiB.');hashes[action]=createHash('sha256').update(bytes).digest('hex');url=`data:${mime};base64,${bytes.toString('base64')}`;}
 const name=`client.character-${action}.js`;await writeFile(resolve(root,'lib',name),wrap(name,`module.exports={url:${JSON.stringify(url)}};`));
}
await writeFile(resolve(root,'lib/build-info.json'),JSON.stringify({version:manifest.version,three:manifest.dependencies.three,localCharacterAssets:includeLocal,redistribution:includeLocal?'local-user-preview-only':'source-and-code-only',characterHashes:hashes},null,2)+'\n');
await writeFile(resolve(root,'lib/index.d.ts'),'import type { Context } from "@deepseek-ai/cordis";\nexport declare const name:string;\nexport declare const inject:string[];\nexport declare function apply(ctx:Context,config?:{dataDir?:string}):Promise<void>;\n');
console.log(`Whale Haven ${manifest.version} built; native lazy scene; character assets ${includeLocal?'LOCAL ONLY':'excluded from public build'}.`);
