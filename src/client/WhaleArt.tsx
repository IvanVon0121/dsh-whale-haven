import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { characterAssets, characterAssetStore, loadCharacterArt } from './CharacterAssets.js';

export type WhaleMood = 'resting' | 'waiting' | 'thinking' | 'attention' | 'done' | 'error';
export interface FurnitureView { id: string; type: string; x: number; y: number; label?: string; bounds?: { minX: number; maxX: number; minY: number; maxY: number } }
const statusLabel: Record<WhaleMood, string> = { resting: '正在休息', waiting: '在这里等你', thinking: '正在思考', attention: '需要你看看', done: '这次互动已结束', error: '遇到了一点问题' };

/** Source-credited character assets; appearance never changes the selected model or persona. */
export function WhaleAvatar({ mood = 'resting', size = 96, className = '', portrait = size < 125 }: { mood?: WhaleMood; size?: number; className?: string; portrait?: boolean }) {
  const art = characterAssets.deepseek;
  const animated = !portrait;
  const assets=useSyncExternalStore(characterAssetStore.subscribe,characterAssetStore.getSnapshot);
  useEffect(()=>{void loadCharacterArt('still').catch(()=>{});if(animated)void loadCharacterArt(mood==='thinking'?'run':'idle').catch(()=>{});},[animated,mood]);
  const width = 640, height = 640;
  const frame = portrait && assets.localBuild ? '205 155 300 300' : `0 0 ${width} ${height}`;
  const motion = mood === 'thinking' ? characterAssets.deepseek.thinking : characterAssets.deepseek.idle;
  return <svg width={size} height={size} viewBox={frame} preserveAspectRatio="xMidYMid meet" className={'wh-whale wh-character wh-whale-' + mood + (animated && motion ? ' wh-character-motion' : '') + ' ' + className} role="img" aria-label={art.name + '，' + statusLabel[mood]} data-character="deepseek">
    {assets.still ? <image className="wh-character-static" href={art.still} width={width} height={height} /> : <><circle cx="320" cy="320" r="120" fill="#9dbfc9"/><text x="320" y="325" textAnchor="middle" fill="#294752" fontSize="34">大肥鱼</text></>}
    {animated && motion && <image className="wh-character-animated" href={motion} width={640} height={640} />}
  </svg>;
}

function Furniture({ type }: { type: string }) {
  if (type === 'lamp') return <g><path d="M0-76v67" stroke="#ab8161" strokeWidth="6" /><ellipse cy="-8" rx="24" ry="6" fill="#aa8063" /><path d="M-28-76l12-30h32l12 30Z" fill="#e8b978" /><path d="M-18-78H18" stroke="#f5dcb0" strokeWidth="3" /><ellipse cy="-72" rx="43" ry="13" fill="#f6d6a2" opacity=".12" /></g>;
  if (type === 'plant') return <g><path d="M0-28v-51" stroke="#6d8a71" strokeWidth="3" /><path d="M-1-60C-37-92-33-45-1-48M1-72C25-105 39-68 1-59M0-44C-21-61-28-32-1-32" fill="#75947c" /><path d="M-18-30h36l-5 30h-26Z" fill="#ceab8a" /><path d="M-20-30h40v6h-40Z" fill="#b58f70" /></g>;
  if (type === 'books') return <g><rect x="-34" y="-12" width="67" height="12" rx="3" fill="#b88570" /><rect x="-28" y="-25" width="57" height="12" rx="2" fill="#95a89a" /><rect x="-33" y="-38" width="64" height="12" rx="3" fill="#d4b377" /><path d="M-22-32h41M-17-19h36M-25-6h48" stroke="#f7eed9" strokeWidth="2" opacity=".7" /></g>;
  if (type === 'shell') return <g><path d="M-25-10C-31-29-14-40-7-29C-3-47 14-44 16-27C31-37 40-15 24-7L3 4Z" fill="#d8b0a2" /><path d="M3 2l-10-29M4 2l12-29M1 2l-25-15" stroke="#bd9086" strokeWidth="2" /></g>;
  if (type === 'rug') return <g><ellipse cy="-8" rx="94" ry="30" fill="#b7c8bd" /><ellipse cy="-8" rx="80" ry="23" fill="none" stroke="#e2e4d5" strokeWidth="3" /><path d="M-13-29l27 43M13-29l-27 43" stroke="#ced9ca" strokeWidth="3" /></g>;
  return <g><rect x="-24" y="-35" width="48" height="35" rx="8" fill="#c3ac88" /><path d="M-12-25h24M-12-15h24" stroke="#f1e3c9" strokeWidth="3" /></g>;
}

/** Coordinates use the persisted 840 × 420 room plane; the host owns the persisted commands. */
export function WhaleHouse({ furniture, selectedId, onSelect, onMove, mood = 'resting', editable = false }: { furniture: readonly FurnitureView[]; selectedId?: string; onSelect?: (id: string) => void; onMove?: (id: string, x: number, y: number) => void; mood?: WhaleMood; editable?: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; dx: number; dy: number }>();
  const bounds = (item?: FurnitureView) => item?.bounds ?? { minX: 115, maxX: 725, minY: 210, maxY: 375 };
  const point = (event: ReactPointerEvent) => {
    const area = svg.current?.getBoundingClientRect();
    return area ? { x: (event.clientX - area.left) / area.width * 840, y: (event.clientY - area.top) / area.height * 420 } : { x: 0, y: 0 };
  };
  return <svg ref={svg} viewBox="0 0 840 420" className={'wh-house' + (editable ? ' wh-house-edit' : '')} role="group" aria-label="鲸团的小屋，可选择家具摆放"
    onPointerMove={event => { if (!drag) return; const p = point(event), limit = bounds(furniture.find(item => item.id === drag.id)); setDrag({ ...drag, x: Math.max(limit.minX, Math.min(limit.maxX, p.x - drag.dx)), y: Math.max(limit.minY, Math.min(limit.maxY, p.y - drag.dy)) }); }}
    onPointerUp={event => { if (!drag) return; const original = furniture.find(item => item.id === drag.id); const x = Math.round(drag.x), y = Math.round(drag.y); if (original && (original.x !== x || original.y !== y)) onMove?.(drag.id, x, y); setDrag(undefined); try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* The capture may already be released by the browser. */ } }}
    onPointerCancel={() => setDrag(undefined)}>
    <defs><linearGradient id="wh-wall" x2="0" y2="1"><stop stopColor="#f0e7d5" /><stop offset="1" stopColor="#e2dfce" /></linearGradient><linearGradient id="wh-sky" x2="0" y2="1"><stop stopColor="#a3c4c8" /><stop offset="1" stopColor="#d6e3d8" /></linearGradient><clipPath id="wh-window-clip"><path d="M542 188V79a70 70 0 01140 0v109Z" /></clipPath></defs>
    <rect width="840" height="420" rx="22" fill="url(#wh-wall)" />
    <path d="M0 272H840V420H0Z" fill="#cfcdb5" /><path d="M0 277H840" stroke="#b8b9a3" strokeWidth="3" />
    <path d="M0 345H840M0 395H840M150 278L103 420M414 278v142M670 278l49 142" stroke="#c2c2aa" strokeWidth="1.5" opacity=".6" />
    <path d="M530 193V79a82 82 0 01164 0v114Z" fill="#a59c84" />
    <path d="M542 188V79a70 70 0 01140 0v109Z" fill="url(#wh-sky)" />
    <g clipPath="url(#wh-window-clip)"><circle cx="651" cy="63" r="17" fill="#f7edc9" /><path d="M520 141Q561 123 600 139T700 136V207H520Z" fill="#77a9b2" /><path d="M520 162Q570 142 620 161T700 158V207H520Z" fill="#568e9e" /><path d="M590 143h24m30 20h18m-102-8h15" stroke="#d2e3d9" strokeWidth="2" /></g>
    <path d="M612 13V188M542 100h140" stroke="#aaa28b" strokeWidth="7" /><rect x="523" y="188" width="178" height="9" rx="3" fill="#b3a58b" />
    <rect x="112" y="95" width="119" height="7" rx="3" fill="#b19b7d" /><path d="M132 102v16M213 102v16" stroke="#c2ae91" strokeWidth="4" />
    <g transform="translate(139 95) scale(.55)"><Furniture type="books" /></g><g transform="translate(205 95) scale(.55)"><Furniture type="plant" /></g>
    <path d="M301 34q-9 36 8 49q22-3 27-22q-10-12-35-27Z" fill="#e9e1cd" stroke="#c9bca5" strokeWidth="2" /><path d="M315 45v25" stroke="#c4ad8c" strokeWidth="2" />
    <g transform="translate(225 0)"><WhaleAvatar mood={mood} size={400} portrait={false} /></g>
    {[...furniture].sort((a, b) => a.y - b.y).map(item => {
      const current = drag?.id === item.id ? drag : item;
      return <g key={item.id} transform={`translate(${current.x} ${current.y})`} className={'wh-furniture' + (item.id === selectedId ? ' wh-selected' : '')}
        role={editable ? 'button' : undefined} tabIndex={editable ? 0 : undefined} aria-label={editable ? `摆放${item.label ?? item.type}` : undefined}
        onClick={() => onSelect?.(item.id)}
        onPointerDown={event => { if (!editable) return; event.preventDefault(); const p = point(event); onSelect?.(item.id); svg.current?.setPointerCapture(event.pointerId); setDrag({ id: item.id, x: item.x, y: item.y, dx: p.x - item.x, dy: p.y - item.y }); }}
        onKeyDown={event => { if (!editable || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return; event.preventDefault(); onSelect?.(item.id); onMove?.(item.id, Math.max(bounds(item).minX, Math.min(bounds(item).maxX, item.x + (event.key === 'ArrowRight' ? 8 : event.key === 'ArrowLeft' ? -8 : 0))), Math.max(bounds(item).minY, Math.min(bounds(item).maxY, item.y + (event.key === 'ArrowDown' ? 8 : event.key === 'ArrowUp' ? -8 : 0)))); }}>
        {item.id === selectedId && editable && <ellipse cy="-3" rx={item.type === 'rug' ? 100 : 43} ry="16" fill="#f8f3e3" opacity=".65" stroke="#5b8385" strokeWidth="1.5" strokeDasharray="4 4" />}
        <Furniture type={item.type} />
      </g>;
    })}
  </svg>;
}
