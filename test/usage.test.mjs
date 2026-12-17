import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModelSource } from './model-loader.mjs';
const u=await loadModelSource('domain/UsageLedger.ts');
const at=Date.parse('2026-11-29T10:00:00Z');
const request=(id='one',more={})=>({requestId:id,scope:'manual-chat',at,provider:'fixture',model:'offline',estimate:{method:'test-estimate',inputTokens:80,outputReserveTokens:40,transportBytes:900},context:{personalityVersion:2,messageCount:3,memoryCount:1,summaryCount:0,knowledgeCount:1},...more});
const unlimited={dailyCalls:100,dailyTokenReservation:100000};

test('reservations are immutable, same-ID idempotent and refuse changed request contents',()=>{
 const empty=u.createUsageLedger('UTC');const one=u.reserveUsage(empty,request(),unlimited);assert.equal(empty.entries.length,0);assert.equal(one.entries.length,1);assert.equal(one.entries[0].reservedTokens,120);
 const duplicate=u.reserveUsage(one,request(),unlimited);assert.equal(duplicate.entries.length,1);assert.throws(()=>u.reserveUsage(one,request('one',{model:'other'}),unlimited),{code:'USAGE_REQUEST_REUSED'});
 const restored=u.validateUsageLedger(JSON.parse(JSON.stringify(one)));assert.deepEqual(restored,one);
});
test('zero, exhausted and cross-scope budgets do not silently dispatch or consume an unrelated scope',()=>{
 const empty=u.createUsageLedger('UTC');assert.throws(()=>u.reserveUsage(empty,request(),{dailyCalls:0,dailyTokenReservation:1000}),{code:'USAGE_BUDGET'});assert.equal(empty.entries.length,0);
 const one=u.reserveUsage(empty,request(),{dailyCalls:1,dailyTokenReservation:120});assert.throws(()=>u.reserveUsage(one,request('two'),{dailyCalls:1,dailyTokenReservation:1000}),{code:'USAGE_BUDGET'});assert.throws(()=>u.reserveUsage(one,request('two'),{dailyCalls:10,dailyTokenReservation:239}),{code:'USAGE_BUDGET'});
 assert.equal(u.reserveUsage(one,request('proactive',{scope:'proactive'}),{dailyCalls:1,dailyTokenReservation:120}).entries.length,2);
});
test('provider actual totals include disjoint cache input and output once, with reasoning only as a breakdown',()=>{
 let s=u.reserveUsage(u.createUsageLedger('UTC'),request(),unlimited);s=u.markUsageDispatched(s,'one',at+1);s=u.settleUsage(s,'one',{status:'completed',at:at+2,actual:{inputTokens:10,cacheReadTokens:3,cacheWriteTokens:5,outputTokens:20,reasoningTokens:7,totalTokens:38}});
 const day=u.summarizeUsage(s,{at});assert.equal(day.byScope['manual-chat'].actualTokens,38);assert.equal(day.byScope['manual-chat'].estimatedReservationTokens,120);assert.equal(day.byScope['manual-chat'].estimatedUnmeasuredTokens,0);assert.equal(day.currencyCost,null);
});
test('failed/cancelled dispatched calls keep conservative reservations and late terminal results cannot overwrite them',()=>{
 let s=u.reserveUsage(u.createUsageLedger('UTC'),request(),unlimited);s=u.markUsageDispatched(s,'one',at+1);s=u.settleUsage(s,'one',{status:'cancelled',at:at+2,failureCode:'MODEL_CANCELLED'});const replay=u.settleUsage(s,'one',{status:'cancelled',at:at+3,failureCode:'MODEL_CANCELLED'});assert.equal(replay.entries.length,1);
 assert.throws(()=>u.markUsageDispatched(s,'one',at+4),{code:'USAGE_ALREADY_SETTLED'});assert.throws(()=>u.settleUsage(s,'one',{status:'completed',at:at+4}),{code:'USAGE_ALREADY_SETTLED'});
 assert.throws(()=>u.reserveUsage(s,request('two'),{dailyCalls:10,dailyTokenReservation:120}),{code:'USAGE_BUDGET'});assert.equal(u.summarizeUsage(s,{at}).byScope['manual-chat'].estimatedUnmeasuredTokens,120);
});
test('pre-dispatch rejection releases quota while preserving a diagnostic attempt record',()=>{
 let s=u.reserveUsage(u.createUsageLedger('UTC'),request(),unlimited);s=u.settleUsage(s,'one',{status:'rejected',at:at+1,dispatched:false,failureCode:'MODEL_BUDGET'});s=u.reserveUsage(s,request('two'),{dailyCalls:1,dailyTokenReservation:120});
 const sum=u.summarizeUsage(s,{at}).byScope['manual-chat'];assert.equal(sum.attempts,2);assert.equal(sum.dispatches,0);assert.equal(sum.pending,1);assert.equal(sum.estimatedReservationTokens,120);
});
test('day grouping follows the selected timezone across local midnight and retains historical records',()=>{
 const before=Date.parse('2026-11-29T15:59:00Z'),after=Date.parse('2026-11-29T16:01:00Z');let s=u.createUsageLedger('Asia/Shanghai');s=u.reserveUsage(s,request('before',{at:before}),{dailyCalls:1,dailyTokenReservation:120});s=u.reserveUsage(s,request('after',{at:after}),{dailyCalls:1,dailyTokenReservation:120});
 assert.equal(s.entries.length,2);assert.equal(u.summarizeUsage(s,{at:after}).day,'2026-11-30');assert.equal(u.summarizeUsage(s,{at:after}).byScope['manual-chat'].attempts,1);assert.equal(u.summarizeUsage(s,{at:after,timeZone:'UTC'}).byScope['manual-chat'].attempts,2);
});
test('actual usage above the estimate is visible debt, never clipped to pretend the budget was respected',()=>{
 let s=u.reserveUsage(u.createUsageLedger('UTC'),request(),{dailyCalls:10,dailyTokenReservation:120});s=u.markUsageDispatched(s,'one',at+1);s=u.settleUsage(s,'one',{status:'completed',at:at+2,actual:{inputTokens:150,outputTokens:50,totalTokens:200}});
 const sum=u.summarizeUsage(s,{at}).byScope['manual-chat'];assert.equal(sum.actualTokens,200);assert.equal(sum.estimatedReservationTokens,200);assert.throws(()=>u.reserveUsage(s,request('two'),{dailyCalls:10,dailyTokenReservation:120}),{code:'USAGE_BUDGET'});
});
test('invalid counters, timezone, restored statuses and reused identities are rejected before accounting',()=>{
 assert.throws(()=>u.createUsageLedger('Not/AZone'),{code:'USAGE_TIMEZONE'});assert.throws(()=>u.validateActualUsage({inputTokens:2,outputTokens:3,totalTokens:99}),{code:'USAGE_ACTUAL_INCONSISTENT'});assert.throws(()=>u.validateActualUsage({inputTokens:-1,outputTokens:3}),{code:'USAGE_ACTUAL'});assert.throws(()=>u.validateActualUsage({inputTokens:2,outputTokens:3,reasoningTokens:4}),{code:'USAGE_ACTUAL_INCONSISTENT'});
 const s=u.reserveUsage(u.createUsageLedger('UTC'),request(),unlimited);const broken=structuredClone(s);broken.entries[0].status='completed';assert.throws(()=>u.validateUsageLedger(broken),{code:'USAGE_LEDGER'});const bad=structuredClone(s);bad.entries[0].estimate=undefined;assert.throws(()=>u.validateUsageLedger(bad),{code:'USAGE_ESTIMATE'});const nullContext=structuredClone(s);nullContext.entries[0].context=null;assert.throws(()=>u.validateUsageLedger(nullContext),{code:'USAGE_CONTEXT'});assert.throws(()=>u.settleUsage(s,'one',{status:'completed',at:at+1}),{code:'USAGE_RESULT'});assert.throws(()=>u.settleUsage(s,'one',{status:'rejected',at:at+1,actual:{inputTokens:1,outputTokens:1}}),{code:'USAGE_RESULT'});
});
