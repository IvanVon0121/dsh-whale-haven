import { useEffect, useRef, useState } from 'react';
import { FallbackRoom } from './FallbackRoom.js';
import type { SceneProps, SceneRuntime, SceneStatus } from './SceneTypes.js';
export type { SceneProps, SceneStatus } from './SceneTypes.js';

const sceneStyle = `.wh-scene{position:relative;isolation:isolate;width:100%;height:min(75dvh,900px);min-height:430px;overflow:hidden;border-radius:22px;background:#e6e1d4;color:#335a64}.wh-scene-canvas{position:absolute;inset:0}.wh-scene-toolbar{position:absolute;z-index:3;right:14px;top:14px;display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;max-width:min(90%,470px)}.wh-scene-toolbar button,.wh-scene-hotspots button,.wh-scene-mode button{border:1px solid #d8d6c7;border-radius:10px;background:#f8f5eae8;color:#365c64;font:inherit;font-size:12px;min-width:36px;min-height:36px;padding:7px 10px;cursor:pointer;box-shadow:0 2px 7px #253e4110}.wh-scene-toolbar button:disabled{opacity:.45;cursor:default}.wh-scene-toolbar button:hover,.wh-scene-hotspots button:hover{background:#fffdf5}.wh-scene-mode{position:absolute;z-index:3;top:14px;left:14px;display:flex;gap:7px;align-items:center;font-size:11px;max-width:calc(100% - 220px)}.wh-scene-mode span{background:#faf6e8d9;padding:8px 10px;border-radius:10px}.wh-scene-bottom{position:absolute;z-index:3;left:14px;right:14px;bottom:13px;pointer-events:none;display:flex;flex-direction:column;gap:8px}.wh-scene-bottom p{align-self:flex-start;max-width:90%;margin:0;padding:7px 10px;border-radius:9px;background:#f8f5eade;color:#5a6b65;font-size:11px;line-height:1.6;backdrop-filter:blur(5px)}.wh-scene-hotspots{display:flex;flex-wrap:wrap;gap:6px;pointer-events:auto;max-width:calc(100% - 10px)}.wh-scene-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#eee8dd;color:#627d7c;font-size:14px}.wh-scene-fallback{display:block;width:100%;height:100%;touch-action:none;background:#e8e2d5;user-select:none}.wh-scene-fallback [role=button]{cursor:pointer;outline:none}.wh-scene-fallback [role=button]:focus-visible rect{stroke:#265f70;stroke-width:.12}.wh-scene-weather{position:absolute;left:14px;top:58px;z-index:2;font-size:11px;color:#48676d;background:#faf6e8df;border-radius:9px;padding:7px 10px;max-width:40%}@media(max-width:620px){.wh-scene-weather{left:10px;top:57px;max-width:90px;font-size:10px;padding:6px}.wh-scene{height:69dvh;min-height:440px;border-radius:15px}.wh-scene-toolbar{top:10px;right:10px;max-width:calc(100% - 110px);gap:3px}.wh-scene-toolbar button{padding:6px 7px;min-width:32px;min-height:34px;font-size:11px}.wh-scene-mode{top:11px;left:10px;max-width:95px}.wh-scene-mode span{padding:7px;font-size:10px}.wh-scene-bottom{left:10px;right:10px;bottom:10px}.wh-scene-bottom p{font-size:10px;max-width:100%}.wh-scene-hotspots button{font-size:11px;padding:6px 8px;min-height:32px}}`;

/** The room stays mounted while the parent opens a chat or management drawer. */
export function RoomScene(props: SceneProps) {
  const container = useRef<HTMLDivElement>(null), runtime = useRef<SceneRuntime>(); const latest = useRef(props); latest.current = props;
  const [fallback, setFallback] = useState(props.mode === '2d'), [attempt, setAttempt] = useState(0), [ready, setReady] = useState(false);
  const [outside, setOutside] = useState(false);
  const [status, setStatus] = useState<SceneStatus>({ renderer: 'loading', assets: 'loading', message: '正在打开生活小屋。' });
  const statusCallback = useRef((value: SceneStatus) => { setStatus(value); latest.current.onStatus?.(value); if (value.renderer === 'fallback') setFallback(true); });
  const currentProps = (): SceneProps => ({ ...latest.current, onStatus: statusCallback.current });
  useEffect(() => { if (props.mode === '2d') setFallback(true); }, [props.mode]);
  useEffect(() => {
    if (fallback) { const next: SceneStatus = { renderer: 'fallback', assets: 'static', message: status.message && status.renderer === 'fallback' ? status.message : '二维房间模式；聊天、存档和经过校验的房间动作仍可使用。' }; setStatus(next); latest.current.onStatus?.(next); return; }
    let closed = false; setOutside(false); setReady(false); setStatus({ renderer: 'loading', assets: 'loading', message: '正在加载房间渲染器。' });
    void import('./ThreeRuntime.js').then(async module => {
      if (closed || !container.current) return; const created = await module.createThreeRoom(container.current, currentProps());
      if (closed) { created.dispose(); return; } runtime.current = created; setReady(true);
    }).catch(error => { if (!closed) { const next: SceneStatus = { renderer: 'fallback', assets: 'static', message: `三维视图不可用：${error instanceof Error ? error.message : String(error)}。已保留二维操作。` }; statusCallback.current(next); } });
    return () => { closed = true; runtime.current?.dispose(); runtime.current = undefined; };
  }, [fallback, attempt, props.quality]);
  useEffect(() => { runtime.current?.update(currentProps()); }, [props]);
  useEffect(() => { if (props.editing) { setOutside(false); runtime.current?.setWindowView?.(false); } }, [props.editing]);
  const retry = () => { setReady(false); setFallback(false); setAttempt(attempt + 1); };
  return <section className={'wh-scene ' + (props.className ?? '')} data-room-renderer={fallback ? 'fallback' : ready ? 'webgl' : 'loading'} aria-label="大肥鱼生活小屋"
    onKeyDown={event => { if (!props.editing || !props.selectedId || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key) || ['INPUT','TEXTAREA','SELECT'].includes((event.target as HTMLElement).tagName)) return; const item = props.room.furniture.find(f => f.id === props.selectedId); if (!item) return; event.preventDefault(); props.onFurnitureMove(item.id, { x: item.x + (event.key === 'ArrowRight' ? 0.25 : event.key === 'ArrowLeft' ? -0.25 : 0), z: item.z + (event.key === 'ArrowDown' ? 0.25 : event.key === 'ArrowUp' ? -0.25 : 0) }); }}>
    <style>{sceneStyle}</style>
    {!fallback && <div ref={container} className="wh-scene-canvas" />}
    {fallback && <FallbackRoom {...props} />}
    {!fallback && !ready && <div className="wh-scene-loading" role="status">正在打开房间…</div>}
    <div className="wh-scene-mode"><span>{fallback ? '二维回退' : ready ? props.quality === 'low' ? '3D · 低画质' : '3D 生活小屋' : '准备中'}</span></div>
    <div className="wh-scene-toolbar" aria-label="房间镜头">
      {fallback ? <button onClick={retry}>重试 3D</button> : <>
        <button disabled={!ready} aria-label="镜头向左旋转" title="向左旋转镜头" onClick={() => runtime.current?.rotate(-1)}>↶</button>
        <button disabled={!ready} aria-label="镜头向右旋转" title="向右旋转镜头" onClick={() => runtime.current?.rotate(1)}>↷</button>
        <button disabled={!ready} aria-label="拉近镜头" onClick={() => runtime.current?.zoom(1)}>＋</button>
        <button disabled={!ready} aria-label="拉远镜头" onClick={() => runtime.current?.zoom(-1)}>−</button>
        <button disabled={!ready || !!props.editing} aria-pressed={outside} onClick={() => { runtime.current?.setWindowView?.(!outside); setOutside(!outside); }}>{outside ? '回到小屋' : '看窗外'}</button>
        <button disabled={!ready} onClick={() => { setOutside(false); runtime.current?.focusCharacter(); }}>回到大肥鱼</button>
        <button disabled={!ready} onClick={() => { setOutside(false); runtime.current?.resetCamera(); }}>重置镜头</button>
      </>}
    </div>
    {props.weather?.label && <div className="wh-scene-weather" aria-label="窗景依据">{props.weather.label}</div>}
    <div className="wh-scene-bottom">
      {!props.editing && !!props.hotspots?.length && <div className="wh-scene-hotspots" aria-label="可用的房间对象">{props.hotspots.map(hotspot => <button key={hotspot.id} onClick={() => props.onHotspot(hotspot.id)}>去{hotspot.label}</button>)}</div>}
      <p>{props.editing ? '布置模式：拖动或选中家具后按方向键移动。旋转、撤销、保存与取消由布置面板操作。' : fallback ? '点击地面走动 · 轻点角色摸摸 · 长按角色后抓起移动' : '点击地面走动 · 轻点角色摸摸 · 拖动镜头 · 长按角色后抓起'}</p>
      {(fallback || status.assets === 'missing' || status.assets === 'failed' || status.assets === 'static') && <p role="status">{status.message}</p>}
    </div>
  </section>;
}
