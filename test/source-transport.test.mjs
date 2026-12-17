import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';

test('native HTTPS lookup honors Node single and all-address callback contracts while pinning the verified address',async()=>{
 let all=false;const observed=[];
 const transportRequest=(url,options,receive)=>{
  const request=new EventEmitter();request.end=()=>queueMicrotask(()=>{
   options.lookup(url.hostname,{all},(error,address,family)=>{
    try{
     assert.equal(error,null);observed.push({all,address,family});
     if(all){assert.equal(Array.isArray(address),true);assert.equal(address.length,1);assert.equal(address[0].address,'93.184.216.34');assert.equal(address[0].family,4);}else{assert.equal(address,'93.184.216.34');assert.equal(family,4);}
     const response=new EventEmitter();response.statusCode=200;response.headers={'content-type':'text/plain;charset=utf-8'};response.destroy=err=>response.emit('error',err);receive(response);queueMicrotask(()=>{response.emit('data',Buffer.from('Actual fixture body'));response.emit('end');});
    }catch(cause){request.emit('error',cause);}
   });
  });request.destroy=error=>request.emit('error',error);return request;
 };
 const result=await build({entryPoints:[fileURLToPath(new URL('../src/domain/Learning.ts',import.meta.url))],bundle:true,platform:'node',format:'cjs',write:false,plugins:[{name:'native-transport-boundary',setup(b){b.onResolve({filter:/^node:(https|dns\/promises)$/},args=>({path:args.path,namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='node:https'?'exports.request=(...args)=>transportRequest(...args);':'exports.lookup=async()=>[{address:"93.184.216.34",family:4}];'}));}}]});
 const module={exports:{}};vm.runInNewContext(result.outputFiles[0].text,{module,exports:module.exports,require:createRequire(import.meta.url),transportRequest,URL,Buffer,AbortController,console,setTimeout,clearTimeout});
 for(const mode of [false,true]){all=mode;const result=await module.exports.publicSourceFetcher('https://example.com');assert.equal(result.body,'Actual fixture body');}
 assert.equal(observed.length,2);
});
