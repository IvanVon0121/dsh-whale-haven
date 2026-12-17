/** Private, serializable request accounting. This module never calls a model or prices money. */
const scopes = ['manual-chat','proactive','learning','screen-commentary','autonomous-life','weather-reminder'] as const;
export type UsageScope = typeof scopes[number];
export type UsageStatus = 'reserved' | 'running' | 'completed' | 'failed' | 'cancelled' | 'rejected';
export interface UsageEstimate {
  method: string;
  inputTokens: number;
  outputReserveTokens: number;
  /** Transport size is a separate byte unit, never a token counter. */
  transportBytes: number;
}
/** rc.1 input/cache buckets are disjoint; reasoning is part of output, not another summand. */
export interface ActualTokenUsage {
  inputTokens: number; outputTokens: number; totalTokens?: number;
  cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number;
}
export interface UsageContext {
  personalityVersion: number; messageCount: number; memoryCount: number; summaryCount: number; knowledgeCount: number;
  systemHash?: string; messagesHash?: string;
}
export interface UsageReservation {
  requestId: string; scope: UsageScope; at: number; provider: string; model: string;
  estimate: UsageEstimate; context?: UsageContext;
}
export interface UsageEntry extends UsageReservation {
  day: string; timeZone: string; status: UsageStatus; updatedAt: number;
  /** Attempted native dispatch, not proof of provider acceptance or a bill. */
  dispatched: boolean; reservedTokens: number;
  actual?: ActualTokenUsage; failureCode?: string;
}
export interface UsageLedger { version: 1; timeZone: string; entries: UsageEntry[] }
export interface UsageLimit { dailyCalls: number; dailyTokenReservation: number }
export class UsageLedgerError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); this.name = 'UsageLedgerError'; }
}
const statuses: readonly UsageStatus[] = ['reserved','running','completed','failed','cancelled','rejected'];
const integer = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
function instant(at: number) { if(!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime()))throw new UsageLedgerError('USAGE_TIME','请求时间无效。'); }
function dayAt(at: number, timeZone: string): string {
  instant(at); if(typeof timeZone!=='string'||timeZone.length>100)throw new UsageLedgerError('USAGE_TIMEZONE','时区无效。');
  try { const p = new Intl.DateTimeFormat('en-CA',{ timeZone,year:'numeric',month:'2-digit',day:'2-digit' }).formatToParts(at); return ['year','month','day'].map(k=>p.find(x=>x.type===k)!.value).join('-'); }
  catch { throw new UsageLedgerError('USAGE_TIMEZONE','时区无效。'); }
}
export function validateUsageEstimate(value: UsageEstimate): UsageEstimate {
  if(!value || typeof value.method!=='string'||!value.method||value.method.length>100 || !integer(value.inputTokens)||!integer(value.outputReserveTokens)||!integer(value.transportBytes)
    || value.inputTokens>10000000 || value.outputReserveTokens>10000000 || value.transportBytes>100000000)throw new UsageLedgerError('USAGE_ESTIMATE','请求估算字段无效。');
  return {...value};
}
/** Invalid provider counters are rejected; absence of usage remains absence. */
export function validateActualUsage(value: ActualTokenUsage): ActualTokenUsage {
  if(!value || !integer(value.inputTokens)||!integer(value.outputTokens))throw new UsageLedgerError('USAGE_ACTUAL','供应方计量字段无效。');
  if(value.inputTokens>1000000000||value.outputTokens>1000000000)throw new UsageLedgerError('USAGE_ACTUAL','供应方计量超过本地审计范围。');
  for(const key of ['totalTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens'] as const)if(value[key]!==undefined&&!integer(value[key]))throw new UsageLedgerError('USAGE_ACTUAL','供应方计量字段无效。');
  for(const key of ['cacheReadTokens','cacheWriteTokens','reasoningTokens'] as const)if((value[key]??0)>1000000000)throw new UsageLedgerError('USAGE_ACTUAL','供应方计量超过本地审计范围。');
  const sum=value.inputTokens+(value.cacheReadTokens??0)+(value.cacheWriteTokens??0)+value.outputTokens;
  if(!Number.isSafeInteger(sum))throw new UsageLedgerError('USAGE_ACTUAL','供应方计量超出范围。');
  if(value.totalTokens!==undefined&&value.totalTokens!==sum)throw new UsageLedgerError('USAGE_ACTUAL_INCONSISTENT','供应方总量与不重叠计数不一致，不能冒充可靠总量。');
  if(value.reasoningTokens!==undefined&&value.reasoningTokens>value.outputTokens)throw new UsageLedgerError('USAGE_ACTUAL_INCONSISTENT','推理计量不能大于输出计量。');
  return {inputTokens:value.inputTokens,outputTokens:value.outputTokens,
    ...(value.totalTokens!==undefined?{totalTokens:value.totalTokens}:{}),...(value.cacheReadTokens!==undefined?{cacheReadTokens:value.cacheReadTokens}:{}),
    ...(value.cacheWriteTokens!==undefined?{cacheWriteTokens:value.cacheWriteTokens}:{}),...(value.reasoningTokens!==undefined?{reasoningTokens:value.reasoningTokens}:{})};
}
export function actualTokenTotal(value: ActualTokenUsage): number {
  const v=validateActualUsage(value); return v.inputTokens+(v.cacheReadTokens??0)+(v.cacheWriteTokens??0)+v.outputTokens;
}
function context(value: UsageContext | undefined) {
  if(value===undefined)return undefined;
  if(!value||!integer(value.personalityVersion)||value.personalityVersion<1||!['messageCount','memoryCount','summaryCount','knowledgeCount'].every(k=>integer(value[k as keyof UsageContext])))throw new UsageLedgerError('USAGE_CONTEXT','上下文清单无效。');
  for(const key of ['systemHash','messagesHash'] as const)if(value[key]!==undefined&&!/^[a-f0-9]{64}$/.test(value[key]!))throw new UsageLedgerError('USAGE_CONTEXT','上下文指纹无效。');
  return {...value};
}
export function createUsageLedger(timeZone='Asia/Shanghai'): UsageLedger { dayAt(0,timeZone);return{version:1,timeZone,entries:[]}; }
export function validateUsageLedger(value: unknown): UsageLedger {
  const ledger=value as UsageLedger;
  if(!ledger||ledger.version!==1||!Array.isArray(ledger.entries)||ledger.entries.length>5000)throw new UsageLedgerError('USAGE_LEDGER','用量记录格式或容量无效。');
  dayAt(0,ledger.timeZone);const seen=new Set<string>();
  for(const e of ledger.entries){
    if(!e||typeof e.requestId!=='string'||!e.requestId||e.requestId.length>120||seen.has(e.requestId)||!scopes.includes(e.scope)||!statuses.includes(e.status)||typeof e.provider!=='string'||!e.provider||e.provider.length>150||typeof e.model!=='string'||!e.model||e.model.length>150||typeof e.dispatched!=='boolean'||!integer(e.reservedTokens))throw new UsageLedgerError('USAGE_LEDGER','用量记录条目无效或重复。');
    seen.add(e.requestId);instant(e.at);instant(e.updatedAt);validateUsageEstimate(e.estimate);
    if(e.day!==dayAt(e.at,e.timeZone)||e.reservedTokens!==e.estimate.inputTokens+e.estimate.outputReserveTokens)throw new UsageLedgerError('USAGE_LEDGER','用量日期或Token预留不一致。');
    context(e.context);if(e.actual)validateActualUsage(e.actual);
    if(e.failureCode!==undefined&&(typeof e.failureCode!=='string'||e.failureCode.length>100))throw new UsageLedgerError('USAGE_LEDGER','用量故障字段无效。');
    if((e.status==='running'||e.status==='completed'||e.actual)&&!e.dispatched)throw new UsageLedgerError('USAGE_LEDGER','运行/完成或供应方计量必须具有分发尝试记录。');
  }
  return structuredClone(ledger);
}
function charged(e: UsageEntry) { return e.status==='reserved'||e.status==='running'||e.dispatched; }
function budgetTokens(e: UsageEntry) { return charged(e)?Math.max(e.reservedTokens,e.actual?actualTokenTotal(e.actual):0):0; }
export function reserveUsage(previous: UsageLedger, request: UsageReservation, limit: UsageLimit): UsageLedger {
  const ledger=validateUsageLedger(previous);const estimate=validateUsageEstimate(request.estimate);const ctx=context(request.context);
  if(!request.requestId||request.requestId.length>120||!scopes.includes(request.scope)||typeof request.provider!=='string'||!request.provider||request.provider.length>150||typeof request.model!=='string'||!request.model||request.model.length>150)throw new UsageLedgerError('USAGE_REQUEST','请求标识或模型无效。');
  if(!integer(limit.dailyCalls)||!integer(limit.dailyTokenReservation))throw new UsageLedgerError('USAGE_LIMIT','每日预算无效。');
  const old=ledger.entries.find(e=>e.requestId===request.requestId);
  if(old){if(JSON.stringify({scope:old.scope,at:old.at,provider:old.provider,model:old.model,estimate:old.estimate,context:old.context})!==JSON.stringify({scope:request.scope,at:request.at,provider:request.provider,model:request.model,estimate,context:ctx}))throw new UsageLedgerError('USAGE_REQUEST_REUSED','同一请求ID不能绑定不同输入。');return ledger;}
  if(ledger.entries.length>=5000)throw new UsageLedgerError('USAGE_LEDGER_FULL','用量记录达到上限，请先备份整理，未分发新请求。');
  const day=dayAt(request.at,ledger.timeZone);const relevant=ledger.entries.filter(e=>e.scope===request.scope&&dayAt(e.at,ledger.timeZone)===day&&charged(e));
  const reservation=estimate.inputTokens+estimate.outputReserveTokens;
  if(relevant.length+1>limit.dailyCalls||relevant.reduce((n,e)=>n+budgetTokens(e),0)+reservation>limit.dailyTokenReservation)throw new UsageLedgerError('USAGE_BUDGET','本类请求已达到每日次数或Token预留预算，未分发。');
  const entry:UsageEntry={requestId:request.requestId,scope:request.scope,at:request.at,provider:request.provider,model:request.model,estimate,
    ...(ctx?{context:ctx}:{}),day,timeZone:ledger.timeZone,status:'reserved',updatedAt:request.at,dispatched:false,reservedTokens:reservation};
  return{...ledger,entries:[...ledger.entries,entry]};
}
export function markUsageDispatched(previous: UsageLedger, requestId: string, at: number): UsageLedger {
  instant(at);const ledger=validateUsageLedger(previous);const e=ledger.entries.find(e=>e.requestId===requestId);
  if(!e)throw new UsageLedgerError('USAGE_REQUEST_MISSING','找不到已预留的请求。');
  if(e.status==='running')return ledger;
  if(e.status!=='reserved')throw new UsageLedgerError('USAGE_ALREADY_SETTLED','已结束请求不能再次分发。');
  return{...ledger,entries:ledger.entries.map(e=>e.requestId===requestId?{...e,status:'running',dispatched:true,updatedAt:at}:e)};
}
export function settleUsage(previous: UsageLedger, requestId: string, result: {status:'completed'|'failed'|'cancelled'|'rejected';at:number;actual?:ActualTokenUsage;dispatched?:boolean;failureCode?:string}): UsageLedger {
  instant(result.at);const ledger=validateUsageLedger(previous);const e=ledger.entries.find(e=>e.requestId===requestId);
  if(!e)throw new UsageLedgerError('USAGE_REQUEST_MISSING','找不到待结算请求。');
  if(!['completed','failed','cancelled','rejected'].includes(result.status)||result.failureCode!==undefined&&(typeof result.failureCode!=='string'||result.failureCode.length>100))throw new UsageLedgerError('USAGE_RESULT','请求结果无效。');
  const actual=result.actual?validateActualUsage(result.actual):undefined;
  if(e.status!=='reserved'&&e.status!=='running'){
    if(e.status===result.status&&JSON.stringify(e.actual)===JSON.stringify(actual))return ledger;
    throw new UsageLedgerError('USAGE_ALREADY_SETTLED','已结算请求不能被晚到结果覆盖。');
  }
  const dispatched=e.dispatched||result.dispatched===true;
  if((result.status==='completed'||actual)&&!dispatched)throw new UsageLedgerError('USAGE_RESULT','未分发请求不能报告完成或供应方计量。');
  return{...ledger,entries:ledger.entries.map(item=>item.requestId===requestId?{...item,status:result.status,updatedAt:result.at,dispatched,...(actual?{actual}:{}),...(result.failureCode?{failureCode:result.failureCode}:{})}:item)};
}
export function summarizeUsage(previous: UsageLedger, options:{at:number;timeZone?:string}) {
  const ledger=validateUsageLedger(previous),timeZone=options.timeZone??ledger.timeZone,day=dayAt(options.at,timeZone);
  const entries=ledger.entries.filter(e=>dayAt(e.at,timeZone)===day);
  const byScope=Object.fromEntries(scopes.map(scope=>{const rows=entries.filter(e=>e.scope===scope);return[scope,{attempts:rows.length,dispatches:rows.filter(e=>e.dispatched).length,pending:rows.filter(e=>e.status==='reserved'||e.status==='running').length,
    completed:rows.filter(e=>e.status==='completed').length,failed:rows.filter(e=>e.status==='failed').length,cancelled:rows.filter(e=>e.status==='cancelled').length,
    estimatedDispatchedReservationTokens:rows.filter(e=>e.dispatched).reduce((n,e)=>n+e.reservedTokens,0),
    actualMeasuredCalls:rows.filter(e=>!!e.actual).length,actualTokens:rows.reduce((n,e)=>n+(e.actual?actualTokenTotal(e.actual):0),0),
    estimatedReservationTokens:rows.reduce((n,e)=>n+budgetTokens(e),0),estimatedUnmeasuredTokens:rows.filter(e=>charged(e)&&!e.actual).reduce((n,e)=>n+e.reservedTokens,0)}];})) as Record<UsageScope,{attempts:number;dispatches:number;pending:number;completed:number;failed:number;cancelled:number;estimatedDispatchedReservationTokens:number;actualMeasuredCalls:number;actualTokens:number;estimatedReservationTokens:number;estimatedUnmeasuredTokens:number}>;
  return{day,timeZone,byScope,currencyCost:null,notice:'实际Token来自供应方；估算预留单列，推理不重复计数；没有供应方价格与账单接口，金额未计算。'};
}
