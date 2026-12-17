import { useEffect, useState } from 'react';
import type { FocusAction, FocusView } from '../domain/Focus.js';

import { focusMinutes as lengths, focusNoteLimit, type FocusMinutes } from '../domain/Focus.js';

function clockLabel(milliseconds: number): string {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

export function FocusCorner({ focus, pending, onAct }: { focus?: FocusView; pending: boolean; onAct: (action: FocusAction) => void }) {
  const savedNote = focus?.note ?? '';
  const [note, setNote] = useState(() => ({ baseline: savedNote, draft: savedNote }));
  const [minutes, setMinutes] = useState<FocusMinutes>(25);
  const [now, setNow] = useState(() => Date.now());
  const session = focus?.session;
  const running = session?.status === 'running';
  const paused = session?.status === 'paused';

  // Snapshots may acknowledge a save after the user has already typed more.
  // Only a clean draft follows the saved value; newer local typing stays put.
  useEffect(() => {
    setNote(previous => previous.baseline === savedNote ? previous : {
      baseline: savedNote,
      draft: previous.draft === previous.baseline ? savedNote : previous.draft,
    });
  }, [savedNote]);

  useEffect(() => {
    if (!running) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const refresh = () => setNow(Date.now());
    const followVisibility = () => {
      if (timer !== undefined) { clearInterval(timer); timer = undefined; }
      refresh();
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') timer = setInterval(refresh, 1000);
    };
    followVisibility();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', followVisibility);
    return () => {
      if (timer !== undefined) clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', followVisibility);
    };
  }, [running, session?.id, session?.deadline]);

  if (!focus) return null;
  const remaining = running && session?.deadline !== undefined ? Math.max(0, session.deadline - now) : session?.remainingMs ?? 0;
  const dirty = note.draft !== savedNote;
  const status = running ? remaining > 0 ? '这一会儿，先安心做眼前的事。' : '时间到了，慢慢收个尾。'
    : paused ? '先歇一会儿，想继续时再回来。'
    : session?.status === 'completed' ? '这一轮到这儿，回来从这句继续。'
    : session?.status === 'cancelled' ? '今天先到这里，想坐坐时再来。'
    : '你做眼前的事，我在书桌边陪着。';

  return <section className="wh-soft-card wh-stack" aria-label="书桌共伴" style={{ marginTop: 12, padding: 12, gap: 6, boxSizing: 'border-box', flex: 'none', minWidth: 0 }}>
    <div className="wh-row wh-spread"><div className="wh-row"><h3 style={{ margin: 0 }}>书桌共伴</h3><p className="wh-note" role="status" style={{ margin: 0 }}>{status}</p></div>{(running || paused) && <span role="timer" aria-label="共伴剩余时间" aria-live="off" style={{ fontVariantNumeric: 'tabular-nums' }}>{clockLabel(remaining)}</span>}</div>
    <div className="wh-row" style={{ flexWrap: 'wrap' }}>
      {running || paused ? <>
        <button disabled={pending} onClick={() => onAct({ type: paused ? 'focus.resume' : 'focus.pause' })}>{paused ? '继续共伴' : '暂停一下'}</button>
        <button className="wh-primary" disabled={pending} onClick={() => onAct({ type: 'focus.finish' })}>结束这一轮</button>
        <button className="wh-link" disabled={pending} onClick={() => onAct({ type: 'focus.cancel' })}>先离开</button>
      </> : <>
        <label className="wh-note">坐一会儿 <select aria-label="共伴时长" value={minutes} disabled={pending} onChange={event => { const next = Number(event.target.value); if (lengths.includes(next as FocusMinutes)) setMinutes(next as FocusMinutes); }}>{lengths.map(value => <option value={value} key={value}>{value} 分钟</option>)}</select></label>
        <button className="wh-primary" disabled={pending} onClick={() => onAct({ type: 'focus.start', minutes })}>开始共伴</button>
      </>}
    </div>
    <details>
      <summary style={{ overflow: 'hidden' }}><span style={{ display: 'inline-block', maxWidth: 'calc(100% - 24px)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }}>{savedNote.trim() ? `接续便笺 · ${savedNote}` : '留一句，下次接着做'}</span></summary>
      <form className="wh-stack" style={{ marginTop: 10 }} onSubmit={event => { event.preventDefault(); if (!pending && dirty) onAct({ type: 'focus.note', note: note.draft }); }}>
        <label className="wh-form-label">下次从这句继续<textarea aria-label="接续便笺" maxLength={focusNoteLimit} rows={2} value={note.draft} placeholder="比如：回来从第 18 页的例子接着看。" onChange={event => setNote(previous => ({ ...previous, draft: event.target.value.slice(0, focusNoteLimit) }))} /></label>
        <div className="wh-row"><button disabled={pending || !dirty} type="submit">保存便笺</button>{dirty && <button className="wh-link" type="button" onClick={() => setNote({ baseline: savedNote, draft: savedNote })}>撤回修改</button>}</div>
      </form>
    </details>
  </section>;
}
