declare const require: { async?: (file: string) => Promise<{ url: string }> };
declare const __WHALE_LOCAL_ASSETS__: boolean;
export type CharacterArt = 'still' | 'idle' | 'run' | 'actions';
const localBuild = typeof __WHALE_LOCAL_ASSETS__ !== 'undefined' && __WHALE_LOCAL_ASSETS__;
// Reuse the bundled sidebar icon as a static texture in the standalone edition.
const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640"><g transform="translate(32 64) scale(24)" fill="#82bece" stroke="#285565" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12c0-4 3-7 8-7s8 3 8 8c0 4-4 6-9 6S3 17 3 12ZM19 11l3-4v7l-3 1M11 14l3 4M5 20c3 1 10 1 14 0" /><circle cx="7" cy="11" r=".8" fill="#214656" stroke="none"/></g></svg>';
const builtIn = localBuild ? '' : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(icon);
export const characterAssets = { deepseek: { name: 'DeepSeek 小鲸鱼', still: builtIn, idle: '', run: '', actions: '', thinking: '' } };
export interface CharacterAssetSnapshot { still: string; idle: string; run: string; actions: string; localBuild: boolean; status: 'missing'|'loading'|'ready'|'failed'; message: string }
let state: CharacterAssetSnapshot = { still:builtIn,idle:'',run:'',actions:'',localBuild,status:localBuild?'loading':'ready',message:localBuild?'正在读取本机角色素材':'使用随插件提供的小鲸鱼图标。' };
const listeners=new Set<()=>void>();const pending=new Map<CharacterArt,Promise<string>>();
export const characterAssetStore={getSnapshot:()=>state,subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>listeners.delete(fn);}};
const emit=(patch:Partial<CharacterAssetSnapshot>)=>{state={...state,...patch};for(const fn of listeners)fn();};
/** Native lazy CJS chunks, verified against the installed rc.1 public module contract. */
export async function loadCharacterArt(action:CharacterArt):Promise<string>{
  if(!localBuild)return action === 'actions' ? '' : builtIn;
  const existing=pending.get(action);if(existing)return existing;
  const operation=(async()=>{
    try{
      if(typeof require==='undefined'||!require.async)throw new Error('当前模块加载器不支持角色资源块。');
      const result=await require.async(`./client.character-${action}.js`);
      if(!result.url?.startsWith('data:image/'))throw new Error('本机素材块缺失或格式不兼容。');
      characterAssets.deepseek[action]=result.url;if(action==='run')characterAssets.deepseek.thinking=result.url;
      emit({[action]:result.url,status:'ready',message:'大肥鱼本机素材已加载；资源仅供本机预览。'});return result.url;
    }catch(error){emit({status:'failed',message:(error as Error).message});throw error;}
  })();pending.set(action,operation);return operation;
}
