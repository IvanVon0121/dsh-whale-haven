import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import { SessionStore } from '@deepseek-ai/dsh-session';
import { SessionId } from '@deepseek-ai/dsh-session/types';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway';
import * as plugin from '../lib/index.js';
import { TYPERT } from '../lib/typert.host.js';

async function host(t){
  const path=await mkdtemp(join(tmpdir(),'whale-native-'));const ctx=new Context();
  const owner=await ctx.plugin({name:'whale-test-host',async apply(c){await c.plugin(SessionStore);await c.plugin(TypertRegistry);await c.plugin(TypertGatewayService,{});}});
  await ctx.plugin({name:'whale-test-manifest',inject:['typert'],apply(c){c.typert.register(TYPERT);}});
  const programming=ctx.sessions.create(SessionId('programming-main'));
  // Native registration tests never request public forecasts. Seed the durable
  // setting before installing the host, whose ready callback evaluates policy.
  const dataDir=join(path,'private'),seed=new plugin.WhaleEngine(dataDir,{weatherFetcher:async()=>{throw new Error('TEST_WEATHER_NETWORK_FORBIDDEN');}});
  await seed.init();
  try{await seed.act(JSON.stringify({type:'weather.configure',enabled:false,preset:'auto'}));}finally{await seed.dispose();}
  const fiber=await ctx.plugin(plugin,{dataDir});
  t.after(async()=>{await owner.dispose();await rm(path,{recursive:true,force:true});});
  const raw=(method,args={},signal)=>ctx.typertGateway.invoke({namespace:'whaleHaven',method,args,signal});
  const invoke=async(method,args={})=>JSON.parse(await raw(method,args));
  return {ctx,fiber,raw,invoke,programming,path};
}
test('native rc.1 descriptors register an independent companion and release subscriptions/service on unload',async t=>{
  const h=await host(t);const first=await h.invoke('getState');
  assert.equal(TYPERT.invocations.length,8);assert.equal(first.personality.current.version,1);assert.equal(first.model.available,false);
  const result=await h.invoke('sendChat',{text:'虚构测试：我喜欢雨声。',mode:'local'});
  assert.equal(result.chat.messages.length,2);assert.match(result.chat.messages[1].text,/本地演示/);
  assert.equal(h.programming.seq,0,'companion never appends to the programming session');
  await assert.rejects(h.raw('act',{actionJson:JSON.stringify({type:'room.move',id:'lamp-1',x:-20,y:0})}),/ROOM_OUT_OF_BOUNDS/);
  await assert.rejects(h.raw('act',{actionJson:JSON.stringify({type:'not-an-action'})}));
  const controller=new AbortController();const stream=(await h.ctx.typertGateway.stream({namespace:'whaleHaven',method:'events',args:{},signal:controller.signal}))[Symbol.asyncIterator]();
  assert.equal(JSON.parse((await stream.next()).value).chat.messages.length,2);
  const update=stream.next();await h.invoke('act',{actionJson:JSON.stringify({type:'pet',interaction:'wave'})});
  assert.match(JSON.parse((await update).value).notice,/挥/);
  const final=stream.next();await h.fiber.dispose();await final.catch(()=>{});
  await assert.rejects(h.raw('getState'),e=>e.code==='gateway/service-unavailable');controller.abort();
});
test('optional native model is never invoked by load, local interaction, personality preview or backup',async t=>{
  const h=await host(t);const requests=[];let pendingResolve,entered;
  let block=false;const optional=await h.ctx.plugin({name:'whale-native-model-fixture',apply(c){
    const selection=new Service(c,'agentDefaultModel');selection.currentSelection=()=>({provider:'fixture',model:'offline-native'});
    const llm=new Service(c,'llm');llm.stream=async function*(options){requests.push(options);if(block){entered();await new Promise(resolve=>pendingResolve=resolve);}yield{type:'text-delta',index:0,text:'【无网络替身】灯还亮着。'};yield{type:'finish',reason:{kind:'stop'}};};
  }});t.after(()=>optional.dispose());await new Promise(resolve=>setImmediate(resolve));
  await h.raw('getState');await h.raw('sendChat',{text:'你好',mode:'local'});const backup=await h.raw('exportBackup');await h.raw('previewRestore',{backupJson:backup});assert.equal(requests.length,0);
  const answer=await h.invoke('sendChat',{text:'虚构模型测试',mode:'model'});assert.equal(requests.length,1);assert.equal(answer.chat.messages.at(-1).mode,'offline-native');assert.equal(requests[0].tools,undefined);assert.match(requests[0].system,/人格版本：1/);
  block=true;const start=new Promise(resolve=>entered=resolve);const pending=h.raw('sendChat',{text:'请停止这轮',mode:'model'});const rejected=assert.rejects(pending,/停止|CANCELLED|aborted/i);await start;await h.raw('cancelChat');pendingResolve();await rejected;
  const stopped=await h.invoke('getState');assert.equal(stopped.chat.messages.at(-1).role,'system');assert.match(stopped.chat.messages.at(-1).text,/原文已保留/);
});
