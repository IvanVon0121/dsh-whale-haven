import { useSyncExternalStore } from 'react';
import { WhaleAvatar } from './WhaleArt.js';
import { WhaleController } from './WhaleController.js';
import { styles } from './styles.js';

/** Small native shell overlay; opening, feeding and greeting controls are local actions. */
export function WhaleWidget({ controller, openPage }: { controller: WhaleController; openPage: () => void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  if (!state.view || state.pageVisible) return null;
  const view = state.view;
  return <aside className="wh-widget" aria-label="鲸归角落伙伴" data-whale-haven="widget">
    <style>{styles}</style>
    {state.widgetOpen && <section className="wh-widget-card" aria-label="鲸归小窗口"><div className="wh-widget-top"><strong>{view.personality.current.name}的小角落</strong><button className="wh-widget-close" aria-label="收起鲸归小窗口" onClick={() => controller.setWidgetOpen(false)}>×</button></div><p>{view.greeting.lastText ?? '小屋的灯还亮着。\n想聊天的话，我在这里。'}</p><small>{view.greeting.lastText ? (view.greeting.lastMode === 'model' ? '模型问候' : '本地问候') + ' · ' + view.greeting.reason : '本地模板气泡 · 不调用模型'}</small><div className="wh-widget-actions" style={{ marginTop: 13 }}><button className="wh-primary" onClick={() => { controller.setTab('home'); controller.setWidgetOpen(false); openPage(); }}>回小屋 ↗</button><button onClick={() => { controller.setTab('chat'); controller.setWidgetOpen(false); openPage(); }}>聊一会儿</button><button onClick={() => void controller.act({ type: 'pet', interaction: 'wave' })}>挥手</button></div><div className="wh-widget-actions" style={{ marginTop: 8 }}><button onClick={() => { void controller.act({ type: 'greeting.pause', until: Date.now() + 3600000 }); controller.setWidgetOpen(false); }}>安静一小时</button>{view.greeting.lastId && <button onClick={() => { void controller.act({ type: 'greeting.ack', ignored: true }); controller.setWidgetOpen(false); }}>少打扰一点</button>}</div></section>}
    <button className="wh-widget-pet" aria-label={state.widgetOpen ? '收起鲸归伙伴' : '召唤鲸归伙伴'} aria-expanded={state.widgetOpen} onClick={() => controller.setWidgetOpen(!state.widgetOpen)}><span className="wh-widget-open-label">{view.personality.current.name}</span><WhaleAvatar size={115} mood={view.status} portrait={false} /></button>
  </aside>;
}
