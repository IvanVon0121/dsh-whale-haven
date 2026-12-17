import { useCallback, useEffect, useRef, useState } from 'react';

export interface ScreenCompanionStatus {
  supported: boolean;
  state: 'idle' | 'choosing' | 'sharing' | 'stopped' | 'failed';
  message: string;
}
const capability = (): boolean => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
function captureFailure(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : 'Error';
  const detail = error instanceof Error ? error.message : String(error);
  if (name === 'NotAllowedError') return '未获得屏幕共享授权，或你已取消选择。没有取得屏幕内容。';
  if (name === 'NotFoundError') return '系统没有提供可共享的窗口或屏幕。';
  if (name === 'NotSupportedError') return '当前 DSH 窗口不支持系统屏幕选择。可以改用字幕或链接共读。';
  if (name === 'NotReadableError') return '系统无法读取选定画面，请检查屏幕录制权限与窗口状态。';
  return `${name}：${detail || '未能开始共享。'}`;
}

/** Local preview only. Opening this panel never requests capture or sends frames to a model. */
export function ScreenCompanion({ active, onOpenLearning, onStatus }: {
  active: boolean;
  onOpenLearning: () => void;
  onStatus?: (status: ScreenCompanionStatus) => void;
}) {
  const supported = capability();
  const [status, setStatus] = useState<ScreenCompanionStatus>({ supported, state: 'idle', message: supported ? '尚未请求屏幕共享。由你选择窗口，画面只在本机预览。' : '当前窗口没有提供系统屏幕共享能力。可使用字幕或链接共读。' });
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream>();
  const request = useRef(0);
  const live = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  const release = useCallback(() => {
    request.current++;
    const current = stream.current;
    stream.current = undefined;
    for (const track of current?.getTracks() ?? []) { track.onended = null; track.stop(); }
    if (video.current) video.current.srcObject = null;
  }, []);
  const stop = useCallback(() => {
    release();
    if (live.current) setStatus(current => current.state === 'choosing' || current.state === 'sharing' ? { supported: capability(), state: 'stopped', message: '共享已停止，屏幕轨道已释放。' } : current);
  }, [release]);
  useEffect(() => { onStatus?.(status); }, [onStatus, status]);
  useEffect(() => { if (!active) stop(); }, [active, stop]);
  useEffect(() => {
    live.current = true;
    const hidden = () => { if (document.visibilityState === 'hidden') stop(); };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', hidden);
    return () => { live.current = false; release(); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', hidden); };
  }, [release, stop]);
  const start = async () => {
    if (!activeRef.current || !capability() || status.state === 'choosing' || status.state === 'sharing') return;
    release();
    const id = request.current;
    setStatus({ supported: true, state: 'choosing', message: '请在系统窗口中自行选择共享来源；也可以取消。' });
    try {
      const captured = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (!live.current || !activeRef.current || id !== request.current) { for (const track of captured.getTracks()) track.stop(); return; }
      if (!captured.getVideoTracks().length) { for (const track of captured.getTracks()) track.stop(); throw new Error('系统没有返回视频轨道。'); }
      stream.current = captured;
      for (const track of captured.getTracks()) track.onended = stop;
      if (video.current) {
        video.current.srcObject = captured;
        await video.current.play();
      }
      if (live.current && id === request.current) setStatus({ supported: true, state: 'sharing', message: '正在本机预览。没有录制、保存或发送画面；离开此面板即停止。' });
    } catch (error) {
      if (live.current && id === request.current) { release(); setStatus({ supported: capability(), state: 'failed', message: captureFailure(error) }); }
    }
  };
  return <section className="wh-screen-companion wh-stack" aria-label="本机屏幕共看">
    <div><div className="wh-caption">LOCAL SCREEN</div><h2>一起看看屏幕</h2><p className="wh-note">这里是本机画面预览。大肥鱼目前不会读取画面或自动发表评论。</p></div>
    <video ref={video} className={'wh-screen-video' + (status.state === 'sharing' ? ' is-sharing' : '')} muted playsInline aria-label="选定屏幕的本机预览" />
    <p className="wh-note" role="status">{status.message}</p>
    <div className="wh-row">{supported && <button className="wh-primary" disabled={!active || status.state === 'choosing' || status.state === 'sharing'} onClick={() => void start()}>选择共享窗口</button>}{(status.state === 'choosing' || status.state === 'sharing') && <button onClick={stop}>停止共享</button>}</div>
    <hr className="wh-rule" /><h3>用文字一起读</h3><p className="wh-note">导入字幕、粘贴文字或保存视频链接，内容会保留来源。视频链接本身不代表已读视频。</p><button onClick={onOpenLearning}>打开学习收件箱 →</button>
  </section>;
}
