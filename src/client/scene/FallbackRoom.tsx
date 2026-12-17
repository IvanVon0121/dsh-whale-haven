import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { ROOM_BOUNDS, ROOM_REGIONS, ROOM_WALLS, furniture3DCatalog, type Room3DFurnitureKind } from '../../domain/Room3D.js';
import { loadCharacterArt } from '../CharacterAssets.js';
import { VisibleFrameLoop, browserFrameDriver } from './SceneLifecycle.js';
import { sampleMotion, type GroundPoint, type SceneProps } from './SceneTypes.js';
import { CharacterMotion, restingFeet, type CharacterPose } from './CharacterMotion.js';

/** A real, bounded top-down alternative. It dispatches the same checked actions as WebGL. */
export function FallbackRoom(props: SceneProps) {
  const svg = useRef<SVGSVGElement>(null), timer = useRef<ReturnType<typeof setTimeout>>();
  const skipClick = useRef(false), latest = useRef(props); latest.current = props;
  const gesture = useRef<{ id: number; kind: 'character' | 'furniture'; x: number; y: number; moved: boolean }>();
  const mounted = useRef(true);
  const motionRef = useRef<CharacterMotion>();
  const characterMotion = motionRef.current ?? (motionRef.current = new CharacterMotion());
  const [art, setArt] = useState(''), [position, setPosition] = useState<GroundPoint>(props.room.character);
  const [pose, setPose] = useState<CharacterPose>(() => characterMotion.step({ now: Date.now(), delta: 0, moving: false, grabbed: false, editing: !!props.editing, furniture: props.room.furniture }));
  const dragging = useRef(false);
  const [drag, setDrag] = useState<{ kind: 'character' | 'furniture'; id?: string; point: GroundPoint }>();
  const dragRef = useRef<typeof drag>();
  const logicalPosition = useRef(position); logicalPosition.current = position;
  const changeDrag = (next: typeof drag) => { dragRef.current = next; dragging.current = next?.kind === 'character'; setDrag(next); };
  const clearPress = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined; };
  const releaseCapture = (id: number) => { try { if (svg.current?.hasPointerCapture(id)) svg.current.releasePointerCapture(id); } catch { /* Browsers can release capture before the event is delivered. */ } };
  const cancelGesture = (id?: number) => {
    const current = gesture.current; if (id !== undefined && current && current.id !== id) return;
    clearPress(); gesture.current = undefined; if (current || dragRef.current) skipClick.current = true;
    if (current) releaseCapture(current.id); if (mounted.current) changeDrag(undefined);
  };
  useEffect(() => { mounted.current = true; let active = true; void loadCharacterArt('still').then(source => { if (active) setArt(source); }, () => {}); return () => { active = false; mounted.current = false; clearPress(); gesture.current = undefined; dragRef.current = undefined; dragging.current = false; }; }, []);
  useEffect(() => { const active = gesture.current; if ((props.editing && active?.kind === 'character') || (!props.editing && active?.kind === 'furniture')) cancelGesture(); }, [props.editing]);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') { setPosition(props.room.character); return; }
    let lastAt = 0, ended = '';
    const loop = new VisibleFrameLoop((now, delta) => { if (now - lastAt < 48) return; lastAt = now;
      const current = latest.current;
      const next = sampleMotion(current.motion, current.room.character, Date.now()); setPosition(next.point);
      const reduced = current.reducedMotion ?? (typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      setPose(characterMotion.step({ activity: current.characterActivity, now: Date.now(), delta: Math.max(delta, 0.048), moving: next.moving, grabbed: dragging.current, editing: !!current.editing, furniture: current.room.furniture, reducedMotion: reduced }));
      if (next.ended && current.motion && ended !== current.motion.id) { ended = current.motion.id; current.onMotionEnd?.(current.motion.id); }
    }, browserFrameDriver(svg.current ?? undefined)); return () => loop.dispose();
  }, []);
  const point = (event: { clientX: number; clientY: number }): GroundPoint => {
    const rect = svg.current!.getBoundingClientRect();
    const scale = Math.min(rect.width / 18, rect.height / 12), left = rect.left + (rect.width - scale * 18) / 2, top = rect.top + (rect.height - scale * 12) / 2;
    return { x: Math.round(((event.clientX - left) / scale - 9) * 100) / 100, z: Math.round(((event.clientY - top) / scale - 6) * 100) / 100 };
  };
  const release = (event: ReactPointerEvent<SVGSVGElement>) => {
    const current = gesture.current; if (!current || current.id !== event.pointerId) return;
    clearPress(); gesture.current = undefined; const dropping = dragRef.current;
    if (dropping) {
      skipClick.current = true;
      if (dropping.kind === 'character' && !latest.current.editing) latest.current.onCharacterDrop(dropping.point);
      else if (dropping.kind === 'furniture' && dropping.id && current.moved && latest.current.editing) latest.current.onFurnitureMove(dropping.id, dropping.point);
      changeDrag(undefined);
    } else if (current.moved) skipClick.current = true;
    releaseCapture(event.pointerId);
  };
  const baseActor = drag?.kind === 'character' ? drag.point : position;
  const bedFeet = pose.bed ? restingFeet(pose.bed) : undefined;
  const actor = { x: baseActor.x + ((bedFeet?.x ?? baseActor.x) - baseActor.x) * pose.rest, z: baseActor.z + ((bedFeet?.z ?? baseActor.z) - baseActor.z) * pose.rest };
  return <svg ref={svg} viewBox="-9 -6 18 12" preserveAspectRatio="xMidYMid meet" className="wh-scene-fallback" role="group" aria-label="二维房间回退，点击地面走动，选择家具互动"
    onPointerDown={event => { if (!gesture.current && event.button === 0) skipClick.current = false; }}
    onPointerMove={event => { const current = gesture.current; if (!current || current.id !== event.pointerId) return; if (Math.hypot(event.clientX-current.x,event.clientY-current.y)>6) { current.moved = true; if (!dragRef.current) clearPress(); } if (dragRef.current) changeDrag({ ...dragRef.current, point: point(event) }); }} onPointerUp={release} onPointerCancel={event => cancelGesture(event.pointerId)} onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancelGesture(event.pointerId); }}
    onClick={event => { if (skipClick.current) { skipClick.current = false; return; } const p = point(event); if (p.x >= ROOM_BOUNDS.minX && p.x <= ROOM_BOUNDS.maxX && p.z >= ROOM_BOUNDS.minZ && p.z <= ROOM_BOUNDS.maxZ) props.onWalk(p); }}>
    {ROOM_REGIONS.map(region => <g key={region.id}><rect x={region.bounds.minX} y={region.bounds.minZ} width={region.bounds.maxX - region.bounds.minX} height={region.bounds.maxZ - region.bounds.minZ} fill={region.floorColor} stroke="#aa9c87" strokeWidth=".04" /><text x={region.bounds.minX + 0.4} y={region.bounds.minZ + 0.65} fontSize=".3" fill="#756c5b">{region.label}</text></g>)}
    {(props.walls ?? ROOM_WALLS).map((wall, index) => <rect key={index} x={wall.minX} y={wall.minZ} width={wall.maxX - wall.minX} height={wall.maxZ - wall.minZ} fill="#9a9489" />)}
    {props.motion?.status === 'moving' && <polyline points={props.motion.path.map(p => `${p.x},${p.z}`).join(' ')} fill="none" stroke="#5e9aa7" strokeWidth=".06" strokeDasharray=".12 .12" />}
    {props.room.furniture.map(item => { const spec = furniture3DCatalog[item.kind as Room3DFurnitureKind]; const p = drag?.kind === 'furniture' && drag.id === item.id ? drag.point : item; const hotspot = props.hotspots?.find(h => h.furnitureId === item.id);
      return <g key={item.id} transform={`translate(${p.x} ${p.z}) rotate(${item.rotation})`} role={props.editing || hotspot ? 'button' : undefined} tabIndex={props.editing || hotspot ? 0 : undefined} aria-label={props.editing ? `选择${spec?.label ?? item.kind}` : hotspot?.label}
        onPointerDown={event => { if (!props.editing || event.button !== 0 || gesture.current) return; event.stopPropagation(); skipClick.current = false; gesture.current = { id: event.pointerId, kind: 'furniture', x: event.clientX, y: event.clientY, moved: false }; props.onFurnitureSelect(item.id); svg.current?.setPointerCapture(event.pointerId); changeDrag({ kind: 'furniture', id: item.id, point: p }); }}
        onClick={event => { event.stopPropagation(); if (skipClick.current) { skipClick.current = false; return; } if (props.editing) props.onFurnitureSelect(item.id); else if (hotspot) props.onHotspot(hotspot.id); }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (props.editing) props.onFurnitureSelect(item.id); else if (hotspot) props.onHotspot(hotspot.id); } }}>
        <rect x={-(spec?.width ?? 1) / 2} y={-(spec?.depth ?? 1) / 2} width={spec?.width ?? 1} height={spec?.depth ?? 1} rx=".08" fill={spec?.color ?? '#ae9273'} stroke={props.editing && props.selectedId === item.id ? '#2d7c8a' : '#8d806c'} strokeWidth={props.selectedId === item.id ? '.1' : '.035'} />
        <text textAnchor="middle" y=".08" fontSize=".22" fill="#3d433e" transform={`rotate(${-item.rotation})`}>{spec?.label ?? item.kind}</text>
      </g>;
    })}
    <g transform={`translate(${actor.x} ${actor.z})`} data-character-action={pose.mode} role="button" tabIndex={0} aria-label="大肥鱼互动，轻点摸摸，长按抓起" onClick={event => { event.stopPropagation(); if (skipClick.current) { skipClick.current = false; return; } if (!props.editing) props.onCharacter(); }}
      onKeyDown={event => { if (!props.editing && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); props.onCharacter(); } }} onPointerDown={event => {
        event.stopPropagation(); if (props.editing || event.button !== 0 || gesture.current) return;
        skipClick.current = false; const id = event.pointerId; gesture.current = { id, kind: 'character', x: event.clientX, y: event.clientY, moved: false };
        svg.current?.setPointerCapture(id);
        timer.current = setTimeout(() => { timer.current = undefined; if (!mounted.current || latest.current.editing || gesture.current?.id !== id || gesture.current.moved || dragRef.current) return; changeDrag({ kind: 'character', point: { ...logicalPosition.current } }); latest.current.onCharacterGrab?.(); }, 450);
      }}>
      <ellipse cy=".05" rx=".5" ry=".21" fill="#405f65" opacity=".2" />
      <g transform={`translate(0 ${-pose.lift}) rotate(${pose.tilt * 180 / Math.PI - (pose.bed?.rotation ?? 0) * pose.rest}) scale(${pose.scaleX * (1 - pose.rest * .08)} ${pose.scaleY * (1 - pose.rest * .08)})`}>
        {art ? <image aria-label="大肥鱼位置" href={art} x="-1.3" y="-2.314" width="2.6" height="2.6" /> : <><circle r=".26" fill="#6599a4" /><text y="-.48" textAnchor="middle" fontSize=".25" fill="#315c69">大肥鱼位置</text></>}
        {pose.mode === 'read' && <text x=".12" y="-.55" textAnchor="middle" fontSize=".55" aria-label="正在书架边翻书">📖</text>}
      </g>
      {pose.notes > .01 && <text x=".8" y="-1.65" fontSize=".55" fill="#6495a9" opacity={pose.notes} aria-label="正在窗边唱歌">♪ ♫</text>}
      {pose.rest > .1 && <text x=".65" y="-2.3" fontSize=".4" fill="#8197ab" opacity={pose.rest} aria-label="正在床上休息">z z</text>}
    </g>
  </svg>;
}
