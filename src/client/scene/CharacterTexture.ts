import type * as Three from 'three';
import { SceneLifetime } from './SceneLifecycle.js';

interface DecodedFrame { image: CanvasImageSource & { duration?: number; close(): void } }
interface ImageDecoderPort { tracks: { ready: Promise<void>; selectedTrack?: { frameCount: number } }; decode(options: { frameIndex: number }): Promise<DecodedFrame>; close(): void }
interface ImageDecoderConstructor { new(options: { data: ArrayBuffer; type: string; preferAnimation: boolean }): ImageDecoderPort; isTypeSupported?(type: string): Promise<boolean> }

/** One canvas/texture per action; animated WebP decoding is optional, bounded and local. */
export class CharacterTexture {
  readonly texture: Three.CanvasTexture;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private decoder?: ImageDecoderPort;
  private image?: HTMLImageElement;
  private rejectImage?: (reason: Error) => void;
  private index = 0;
  private frames = 1;
  private nextAt = 0;
  private decoding = false;
  private closed = false;
  private readonly abort = new AbortController();
  constructor(private readonly three: typeof Three, private readonly scope: SceneLifetime) {
    this.canvas = document.createElement('canvas'); this.canvas.width = 640; this.canvas.height = 640;
    const context = this.canvas.getContext('2d'); if (!context) throw new Error('角色画布不可用。'); this.context = context;
    this.texture = scope.own(new three.CanvasTexture(this.canvas)); this.texture.colorSpace = three.SRGBColorSpace;
    this.texture.minFilter = three.LinearFilter; this.texture.magFilter = three.LinearFilter; this.texture.generateMipmaps = false;
    scope.add(() => this.dispose());
  }
  async load(source: string, animated: boolean): Promise<'animated' | 'static'> {
    if (this.closed) throw new Error('角色页面已关闭。');
    if (!source) throw new Error('角色素材未安装。');
    const Decoder = (globalThis as unknown as { ImageDecoder?: ImageDecoderConstructor }).ImageDecoder;
    if (animated && Decoder && source.startsWith('data:image/webp')) {
      try {
        const supported = !Decoder.isTypeSupported || await Decoder.isTypeSupported('image/webp');
        if (supported && !this.closed) {
          const bytes = await (await fetch(source, { signal: this.abort.signal })).arrayBuffer();
          if (bytes.byteLength > 4 * 1024 * 1024) throw new Error('角色动作资源超过4 MiB。');
          const decoder = new Decoder({ data: bytes, type: 'image/webp', preferAnimation: true });
          if (this.closed) { decoder.close(); throw new Error('角色页面已关闭。'); }
          this.decoder = decoder; await decoder.tracks.ready; this.frames = Math.max(1, Math.min(60, decoder.tracks.selectedTrack?.frameCount ?? 1));
          await this.decode(0, performance.now()); return this.frames > 1 ? 'animated' : 'static';
        }
      } catch (error) { this.decoder?.close(); this.decoder = undefined; if (this.closed) throw error; }
    }
    const image = new Image(); this.image = image; image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      const clean = () => { image.onload = image.onerror = null; this.rejectImage = undefined; };
      this.rejectImage = reason => { clean(); reject(reason); };
      image.onload = () => { clean(); resolve(); }; image.onerror = () => { clean(); reject(new Error('角色图像无法读取。')); }; image.src = source;
    });
    if (this.closed) throw new Error('角色页面已关闭。'); this.draw(image); return 'static';
  }
  update(now: number): void {
    if (this.closed || !this.decoder || this.frames < 2 || this.decoding || now < this.nextAt) return;
    this.decoding = true;
    void this.decode((this.index + 1) % this.frames, now).catch(() => { this.decoder?.close(); this.decoder = undefined; }).finally(() => { this.decoding = false; });
  }
  private async decode(index: number, now: number): Promise<void> {
    if (!this.decoder) return; const { image } = await this.decoder.decode({ frameIndex: index });
    try { if (!this.closed) { this.draw(image); this.index = index; this.nextAt = now + Math.max(60, Math.min(500, (image.duration ?? 125000) / 1000)); } }
    finally { image.close(); }
  }
  private draw(source: CanvasImageSource) { this.context.clearRect(0, 0, 640, 640); this.context.drawImage(source, 0, 0, 640, 640); this.texture.needsUpdate = true; }
  dispose(): void {
    if (this.closed) return; this.closed = true; this.abort.abort(); this.decoder?.close(); this.decoder = undefined;
    this.rejectImage?.(new Error('角色页面已关闭。'));
    if (this.image) { this.image.onload = this.image.onerror = null; this.image.src = ''; this.image = undefined; }
    this.canvas.width = this.canvas.height = 1;
  }
}
