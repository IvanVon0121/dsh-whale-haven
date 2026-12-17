import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import type { WhaleView } from '../contracts.js';
import { BUILD_INFO } from '../buildInfo.js';
import { WhaleController } from './WhaleController.js';
import type { WhaleTab } from './WhaleController.js';
import { WhaleAvatar } from './WhaleArt.js';
import { panelIds, panels } from './PanelCatalog.js';
import { friendlyTime } from './WhalePanels.js';
import { SceneHome } from './SceneHome.js';
import { ScreenCompanion } from './ScreenCompanion.js';
import type { ScreenCompanionStatus } from './ScreenCompanion.js';
import type { SceneStatus } from './scene/RoomScene.js';
import { styles } from './styles.js';

const status = { resting: '休息中', waiting: '在这里等你', thinking: '正在思考', attention: '需要你看看', done: '互动已结束', error: '遇到问题' };
const scopeNames = { 'manual-chat': '手动聊天', proactive: '主动问候', learning: '学习整理', 'screen-commentary': '看屏评论', 'weather-reminder': '天气提醒', 'autonomous-life': '小屋生活决策' };
const usageStatusNames = { reserved: '已预留', running: '请求中', completed: '完成', failed: '失败', cancelled: '已取消', rejected: '未发送' };
type ExtraDrawer = 'status' | 'screen';
export function WhaleNavIcon({ tab }: { tab: WhaleTab }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={tab === 'home' ? 'M3 10l9-7 9 7v10H3ZM9 20v-7h6v7' : panels[tab].icon} /></svg>;
}

/** Native central page. Scene and draft-bearing panels keep their instances while navigating. */
export function WhalePage({ controller }: { controller: WhaleController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [extraDrawer, setExtraDrawer] = useState<ExtraDrawer | null>(null);
  const [quality, setQuality] = useState<'normal' | 'low'>('normal');
  const [sceneMode, setSceneMode] = useState<'auto' | '2d'>('auto');
  const [sceneStatus, setSceneStatus] = useState<SceneStatus>({ renderer: 'loading', assets: 'loading', message: '场景尚未初始化。' });
  const [screenStatus, setScreenStatus] = useState<ScreenCompanionStatus>();
  const page = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openPanel = useCallback((tab: WhaleTab) => { setExtraDrawer(null); controller.setTab(tab); }, [controller]);
  const openExtra = useCallback((drawer: ExtraDrawer) => { controller.setTab('home'); setExtraDrawer(drawer); }, [controller]);
  const closeDrawer = useCallback(() => { setExtraDrawer(null); controller.setTab('home'); }, [controller]);
  const openScreen = useCallback(() => openExtra('screen'), [openExtra]);
  const openLearning = useCallback(() => openPanel('learning'), [openPanel]);
  const drawer = extraDrawer ?? (state.tab === 'home' ? null : state.tab);
  useEffect(() => { void controller.start(); }, [controller]);
  useEffect(() => {
    const element = page.current;
    let intersecting = false;
    let observing = true;
    const report = () => { if (observing) controller.setPageVisible?.(intersecting && (typeof document === 'undefined' || (!document.hidden && document.visibilityState !== 'hidden'))); };
    // DSH can keep an inactive central page mounted; mounting alone is not visibility.
    const observer = element && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      const entry = entries.find(value => value.target === element);
      if (entry) { intersecting = entry.isIntersecting && entry.intersectionRatio > 0; report(); }
    }) : undefined;
    const measure = () => {
      if (!observer) { const rect = element?.getBoundingClientRect(); intersecting = !!rect && rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && (typeof window === 'undefined' || (rect.left < window.innerWidth && rect.top < window.innerHeight)); }
      report();
    };
    report();
    if (element) observer?.observe(element);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', measure);
    if (!observer && typeof window !== 'undefined') { measure(); window.addEventListener('resize', measure); }
    return () => { observing = false; observer?.disconnect(); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', measure); if (!observer && typeof window !== 'undefined') window.removeEventListener('resize', measure); controller.setPageVisible?.(false); };
  }, [controller]);
  useEffect(() => { if (state.tab !== 'home') setExtraDrawer(null); }, [state.tab]);
  useEffect(() => { if (drawer) closeButton.current?.focus(); }, [drawer]);
  const view = state.view;
  if (!view) return <main ref={page} className="wh-root wh-scene-first"><style>{styles}</style><div className="wh-loading"><WhaleAvatar size={100} /><div>{state.error ?? '正在打开小屋…'}{state.error && <p><button onClick={() => void controller.start()}>重新打开</button></p>}</div></div></main>;
  const pending = state.pending > 0;
  const title = drawer === 'status' ? '小屋状态' : drawer === 'screen' ? '屏幕共看' : drawer ? panels[drawer].title : '';
  return <main ref={page} className="wh-root wh-scene-first" data-whale-haven="page" style={{ colorScheme: 'light' } as CSSProperties} onKeyDown={event => {
    if (event.key === 'Escape' && drawer && !(event.target as HTMLElement).closest?.('[role="dialog"]')) closeDrawer();
  }}>
    <style>{styles}</style>
    <header className="wh-house-header"><button className="wh-house-brand" onClick={closeDrawer} title="回到小屋"><span className="wh-house-mark" aria-hidden="true">⌂</span><span><strong>鲸归</strong><small>WHALE HAVEN</small></span></button>
      <nav className="wh-house-nav" aria-label="鲸归导航">{panelIds.map(tab => <button key={tab} aria-pressed={drawer === tab} onClick={() => openPanel(tab)} title={panels[tab].title}><WhaleNavIcon tab={tab} /><span>{panels[tab].title}</span></button>)}</nav>
      <div className="wh-house-header-end"><span className="wh-house-presence"><span className="wh-state-dot" />{state.connection === 'closed' ? '同步已暂停' : status[view.status]}<span className="wh-status">全局人格 v{view.personality.current.version}</span></span><button className="wh-house-status-button" aria-label="打开小屋状态" aria-pressed={drawer === 'status'} onClick={() => openExtra('status')}>◉<span>状态</span></button></div>
    </header>
    {(state.error || state.notice || view.notice) && <div className={'wh-banner' + (state.error ? ' wh-banner-error' : '')} role={state.error ? 'alert' : 'status'}><span>{state.error ?? state.notice ?? view.notice}</span><button aria-label="关闭提示" onClick={() => controller.clearNotice()}>×</button></div>}
    <div className={'wh-house-workspace' + (drawer ? ' has-drawer' : '')}>
      <SceneHome visible={state.pageVisible} controller={controller} view={view} pending={pending} quality={quality} mode={sceneMode} onPanel={openPanel} onScreen={openScreen} onStatus={setSceneStatus} />
      <aside className="wh-house-drawer" hidden={!drawer} aria-label={title || '小屋工具'}>
        <header className="wh-drawer-heading"><div><span className="wh-caption">小屋一直在这里</span><h2>{title}</h2></div><button ref={closeButton} className="wh-icon-button" aria-label="关闭面板，回到小屋" onClick={closeDrawer}>×</button></header>
        <div className="wh-drawer-scroll">
          {panelIds.map(id => {
            const Panel = panels[id].component;
            return <section key={id} hidden={drawer !== id}>
              <Panel controller={controller} view={view} pending={pending}
                chatting={state.chatting || view.status === 'thinking'} preview={state.preview} />
            </section>;
          })}
          <section hidden={drawer !== 'screen'}><ScreenCompanion active={drawer === 'screen'} onOpenLearning={openLearning} onStatus={setScreenStatus} /></section>
          <section hidden={drawer !== 'status'}><StatusPanel view={view} scene={sceneStatus} screen={screenStatus} quality={quality} mode={sceneMode} onQuality={setQuality} onMode={setSceneMode} onReload={() => void controller.reload()} loading={pending || state.loading} /></section>
        </div>
      </aside>
    </div>
    <footer className="wh-house-foot"><span>{sceneStatus.renderer === 'webgl' ? '3D 小屋' : sceneStatus.renderer === 'fallback' ? '2D 兼容模式' : '正在打开场景'} · {view.personality.current.name}</span><span>{view.scene?.dirty ? '布局有未保存改动' : '私人资料保存在本机'}<button className="wh-link" onClick={() => openExtra('status')}>查看状态</button></span></footer>
  </main>;
}

function StatusPanel({ view, scene, screen, quality, mode, onQuality, onMode, onReload, loading }: {
  view: WhaleView; scene: SceneStatus; screen?: ScreenCompanionStatus;
  quality: 'normal' | 'low'; mode: 'auto' | '2d'; onQuality: (value: 'normal' | 'low') => void; onMode: (value: 'auto' | '2d') => void;
  onReload: () => void; loading: boolean;
}) {
  const environment = view.environment;
  const receipt = view.contextReceipt;
  const versionMismatch = !!environment && BUILD_INFO.version !== environment.pluginVersion;
  return <div className="wh-status-panel wh-stack">
    <section className="wh-status-section"><div className="wh-row wh-spread"><h3>当前环境</h3><button className="wh-link" disabled={loading} onClick={onReload}>重新同步 ↻</button></div><dl className="wh-status-list"><dt>前端版本</dt><dd>{BUILD_INFO.version}</dd><dt>后端版本</dt><dd>{environment?.pluginVersion ?? '宿主未提供'}</dd><dt>Three.js / Node</dt><dd>{environment ? `${environment.threeVersion} / ${environment.nodeVersion}` : '宿主未提供'}</dd><dt>运行环境</dt><dd>{environment?.profile ?? '宿主未提供'}</dd><dt>本机存储</dt><dd>{environment?.storage ?? '宿主未提供'}</dd><dt>版本状态</dt><dd>{!environment ? '后端未提供，无法对照' : versionMismatch ? '前后端版本不同，请退出后重新打开 DSH' : '前后端版本一致'}</dd><dt>最近问候</dt><dd>{view.greeting.lastText ? `${view.greeting.lastMode === 'model' ? '模型问候' : '本地问候'} · ${view.greeting.lastText}` : '尚无问候'}</dd><dt>角色资源</dt><dd>{scene.assets === 'ready' ? '已加载' : scene.assets === 'loading' ? '加载中' : scene.assets === 'static' ? '静态降级' : scene.assets === 'failed' ? '加载失败' : '缺少资源'}{environment && (environment.localCharacterAssets ? ' · 本机资源' : ' · 公共包资源')}</dd></dl></section>
    <section className="wh-status-section wh-stack"><div><h3>画面与性能</h3><p className="wh-note">{scene.message}</p></div><div className="wh-form-grid"><label className="wh-form-label">画面模式<select aria-label="小屋画面模式" value={mode} onChange={event => onMode(event.target.value as 'auto' | '2d')}><option value="auto">自动使用 3D</option><option value="2d">使用 2D 兼容模式</option></select></label><label className="wh-form-label">画面质量<select aria-label="小屋画面质量" value={quality} onChange={event => onQuality(event.target.value as 'normal' | 'low')}><option value="normal">标准</option><option value="low">低功耗</option></select></label></div><dl className="wh-status-list"><dt>实际渲染</dt><dd>{scene.renderer === 'webgl' ? 'WebGL' : scene.renderer === 'fallback' ? '2D 兼容模式' : '初始化中'}</dd><dt>帧率</dt><dd>{scene.fps === undefined ? '尚未测得' : `${scene.fps} fps`}</dd><dt>绘制 / 几何 / 纹理</dt><dd>{[scene.drawCalls, scene.geometries, scene.textures].map(value => value === undefined ? '—' : String(value)).join(' / ')}</dd><dt>屏幕共看</dt><dd>{screen?.message ?? '尚未打开，未请求屏幕共享'}</dd></dl></section>
    <section className="wh-status-section"><h3>模型与请求</h3><dl className="wh-status-list"><dt>当前选择</dt><dd>{view.model.available ? view.model.label : '未配置模型，本地回应可用'}</dd><dt>当前请求</dt><dd>{environment?.modelRequestActive ? '进行中，可在聊天中停止' : '无活动请求'}</dd><dt>最近准备的请求</dt><dd>{receipt?.requestId ?? '尚无请求记录'}</dd><dt>请求使用的模型</dt><dd>{receipt ? `${receipt.provider} / ${receipt.model}` : '尚无请求记录'}</dd></dl><p className="wh-note">{view.model.message}</p></section>
    <section className="wh-status-section"><h3>本次上下文</h3>{receipt ? <><p className="wh-note">{friendlyTime(receipt.startedAt)} · 人格 v{receipt.context.personalityVersion}。准备清单不代表供应方已接受请求。</p><dl className="wh-status-list"><dt>对话 / 摘要</dt><dd>{receipt.context.messageCount} 条 / {receipt.context.summaryCount} 段</dd><dt>确认记忆 / 学习材料</dt><dd>{receipt.context.memoryCount} 条 / {receipt.context.knowledgeCount} 份</dd><dt>估算输入</dt><dd>{receipt.estimate.inputTokens.toLocaleString()} tokens</dd><dt>输出预留上限</dt><dd>{receipt.estimate.outputReserveTokens.toLocaleString()} tokens</dd><dt>传输大小</dt><dd>{receipt.estimate.transportBytes.toLocaleString()} 字节</dd><dt>估算方法</dt><dd>{receipt.estimate.method}</dd></dl><details><summary>查看来源与完整性标识</summary><div className="wh-source"><p>记忆来源：{receipt.sources.memorySourceIds.join('、') || '无'}</p><p>摘要来源：{receipt.sources.summarySourceIds.join('、') || '无'}</p><p>学习来源：{receipt.sources.knowledgeSources.join('、') || '无'}</p><p>人格与指令：{receipt.context.systemHash ?? '未提供'}</p><p>消息：{receipt.context.messagesHash ?? '未提供'}</p></div></details></> : <p className="wh-note">尚未准备模型请求。</p>}<p className="wh-note">{view.chat.contextNotice}</p></section>
    <section className="wh-status-section"><h3>今日用量</h3>{view.usage ? <><p className="wh-note">{view.usage.day} · {view.usage.timeZone}</p><div className="wh-usage-grid">{Object.entries(view.usage.byScope).map(([scope, row]) => <div className="wh-usage-scope" key={scope}><strong>{scopeNames[scope as keyof typeof scopeNames] ?? scope}</strong><small>发送尝试 {row.dispatches} 次 · 待完成 {row.pending} 次</small><span>供应方实际 {row.actualMeasuredCalls ? `${row.actualTokens.toLocaleString()} tokens（${row.actualMeasuredCalls} 次已计量）` : '尚无计量'}</span><small>预算占用 {row.estimatedReservationTokens.toLocaleString()} tokens · 其中未计量预留 {row.estimatedUnmeasuredTokens.toLocaleString()}</small></div>)}</div><p className="wh-note">{view.usage.notice} 金额：未计算。</p><details><summary>最近请求记录</summary>{view.usage.recent.slice(0, 12).map(entry => <div className="wh-usage-entry" key={entry.requestId}><strong>{scopeNames[entry.scope]} · {usageStatusNames[entry.status]}</strong><small>{friendlyTime(entry.at)} · {entry.provider} / {entry.model}</small><code>{entry.requestId}</code><small>估算输入 {entry.estimate.inputTokens} / 输出预留 {entry.estimate.outputReserveTokens} tokens · {entry.estimate.transportBytes} 字节</small>{entry.actual ? <small>实际输入 {entry.actual.inputTokens} · 输出 {entry.actual.outputTokens} · 缓存读 {entry.actual.cacheReadTokens ?? 0} / 写 {entry.actual.cacheWriteTokens ?? 0} · 其中推理 {entry.actual.reasoningTokens ?? 0} tokens</small> : <small>供应方实际计量：未提供</small>}{entry.failureCode && <small>原因：{entry.failureCode}</small>}</div>)}</details></> : <p className="wh-note">宿主尚未提供计量记录。不会根据估算推算账单金额。</p>}</section>
  </div>;
}
