import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type {} from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-agent';
import { DshWhaleModel, type LlmPort, type SelectionPort } from './DshWhaleModel.js';
import { WhaleEngine } from './WhaleEngine.js';

declare module '@deepseek-ai/cordis' { interface Context { whaleHaven: WhaleHavenService } }
export interface WhaleConfig { dataDir?: string }

export class WhaleHavenService extends TypertRemoteService {
  static inject = ['sessions'];
  readonly engine: WhaleEngine;
  private readonly ready: Promise<void>;
  private readonly lifetime = new AbortController();
  private readonly turns = new Set<string>();
  private agentBusy = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(ctx: Context, config: WhaleConfig = {}) {
    super(ctx,'whaleHaven');
    const configuredHome = process.env.DSH_HOME?.trim();
    const home = configuredHome ? configuredHome.startsWith('~/') ? join(homedir(),configuredHome.slice(2)) : configuredHome : join(homedir(),'.dsh');
    const root = config.dataDir ?? join(resolve(home),'plugins','whale-haven','private');
    this.engine = new WhaleEngine(root);
    this.ready = this.engine.init();
    // A local timer only evaluates policy; the model remains optional and off by default.
    void this.ready.then(()=>{ if(!this.lifetime.signal.aborted){ void this.engine.checkWeather().catch(()=>{}); void this.engine.checkLife().catch(()=>{}); this.timer=setInterval(()=>{ void this.engine.tick().catch(()=>{}); void this.engine.checkWeather().catch(()=>{}); void this.engine.checkLife().catch(()=>{}); },30000); this.timer.unref?.(); } },()=>{});
    void ctx.inject(['llm','agentDefaultModel'],scope=>{
      const ports=scope as Context & {llm:LlmPort;agentDefaultModel:SelectionPort};
      this.engine.setModel(new DshWhaleModel(ports.llm,ports.agentDefaultModel));
      scope.effect(()=>()=>this.engine.setModel(undefined));
    });
    void ctx.inject(['agents'],scope=>{
      const update=()=>{this.agentBusy=scope.agents.list().some(a=>a.status==='running');this.engine.setHostBusy(this.agentBusy||this.turns.size>0);};
      update();scope.on('agent/status',update);scope.on('agent/disposed',update);
      scope.effect(()=>()=>{this.agentBusy=false;this.engine.setHostBusy(this.turns.size>0);});
    });
    ctx.on('session/event',(session,event)=>{
      // Only event type/identity is consumed. Programming prompts and responses are never copied.
      if(event.type==='turn/start') {this.turns.add(`${session.id}:${event.data.turn}`);this.engine.setHostBusy(true);}
      if(event.type==='turn/end') {this.turns.delete(`${session.id}:${event.data.turn}`);this.engine.setHostBusy(this.agentBusy||this.turns.size>0);this.engine.hostOutcome(event.data.reason.kind);void this.ready.then(()=>this.engine.tick({event:'task-ended',eventId:`${session.id}:${event.data.turn}:${event.seq}`})).catch(()=>{});}
    });
    ctx.on('session/disposed',session=>{for(const key of this.turns)if(key.startsWith(`${session.id}:`))this.turns.delete(key);this.engine.setHostBusy(this.agentBusy||this.turns.size>0);});
    ctx.effect(()=>async()=>{this.lifetime.abort();if(this.timer)clearInterval(this.timer);await this.ready.catch(()=>{});await this.engine.dispose();this.turns.clear();});
  }
  private async use<T>(signal:AbortSignal|undefined,operation:()=>Promise<T>):Promise<T>{ signal?.throwIfAborted();this.lifetime.signal.throwIfAborted();await this.ready;signal?.throwIfAborted();return operation(); }
  getState(signal?:AbortSignal){return this.use(signal,async()=>JSON.stringify(await this.engine.snapshot()));}
  act(actionJson:string,signal?:AbortSignal){return this.use(signal,async()=>JSON.stringify(await this.engine.act(actionJson)));}
  sendChat(text:string,mode:'local'|'model',signal?:AbortSignal){return this.use(signal,async()=>JSON.stringify(await this.engine.chat(text,mode,signal)));}
  cancelChat():null{this.engine.cancel();return null;}
  exportBackup(signal?:AbortSignal){return this.use(signal,()=>this.engine.exportBackup());}
  previewRestore(backupJson:string,signal?:AbortSignal){return this.use(signal,()=>this.engine.previewRestore(backupJson));}
  restoreBackup(backupJson:string,fingerprint:string,signal?:AbortSignal){return this.use(signal,async()=>JSON.stringify(await this.engine.restoreBackup(backupJson,fingerprint)));}
  async *events(signal?:AbortSignal):AsyncIterable<string>{
    await this.ready;const cancelled=AbortSignal.any([this.lifetime.signal,...(signal?[signal]:[])]);
    let latest=JSON.stringify(await this.engine.snapshot());let wake:(()=>void)|undefined;
    const notify=()=>{const w=wake;wake=undefined;w?.();};
    const off=this.engine.subscribe(view=>{latest=JSON.stringify(view);notify();});cancelled.addEventListener('abort',notify);
    try{while(!cancelled.aborted){if(!latest)await new Promise<void>(resolve=>wake=resolve);if(cancelled.aborted)break;if(latest){const next=latest;latest='';yield next;}}}
    finally{off();cancelled.removeEventListener('abort',notify);}
  }
}
