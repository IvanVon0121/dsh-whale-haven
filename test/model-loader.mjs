import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
export async function loadModelSource(relative='host/DshWhaleModel.ts'){
 const result=await build({entryPoints:[fileURLToPath(new URL('../src/'+relative,import.meta.url))],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',plugins:[{name:'native-sdk-file-boundary',setup(b){b.onResolve({filter:/^@deepseek-ai\//},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
}
