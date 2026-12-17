import type * as Three from 'three';
import { SceneLifetime } from './SceneLifecycle.js';

export const characterPoseNames = ['sleep', 'read', 'grab', 'touch'] as const;
export type CharacterPoseName = typeof characterPoseNames[number];
export interface PixelBounds { x: number; y: number; width: number; height: number }
export const approvedPoseAtlas = { width: 1261, height: 1247, splitX: 630, splitY: 585 } as const;
export function poseRegions(width: number = approvedPoseAtlas.width, height: number = approvedPoseAtlas.height): PixelBounds[] {
  if (width !== approvedPoseAtlas.width || height !== approvedPoseAtlas.height) throw new Error('动作图集尺寸不匹配。');
  return [{ x: 0, y: 0, width: 630, height: 585 }, { x: 630, y: 0, width: 631, height: 585 },
    { x: 0, y: 585, width: 630, height: 662 }, { x: 630, y: 585, width: 631, height: 662 }];
}
/** Separate alpha islands use their actual bounds, never a guessed equal grid. */
export function opaqueBounds(data: Uint8ClampedArray, width: number, height: number, region: PixelBounds): PixelBounds {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * 4) || data.length !== width * height * 4 || !validBounds(region) || region.x + region.width > width || region.y + region.height > height) throw new Error('动作图集像素范围无效。');
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = region.y; y < region.y + region.height; y++) for (let x = region.x; x < region.x + region.width; x++) {
    if (data[(y * width + x) * 4 + 3]! > 24) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  }
  if (maxX < minX || maxY < minY) throw new Error('动作图集中缺少角色。');
  minX = Math.max(region.x, minX - 2); minY = Math.max(region.y, minY - 2);
  maxX = Math.min(region.x + region.width - 1, maxX + 2); maxY = Math.min(region.y + region.height - 1, maxY + 2);
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}
function validBounds(bounds: PixelBounds): boolean { return !!bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) && bounds.x >= 0 && bounds.y >= 0 && bounds.width > 0 && bounds.height > 0; }
/** Match the original 640px art's baseline at y568 and visible height426. */
export function normalizedPoseRect(bounds: PixelBounds): PixelBounds {
  if (!validBounds(bounds)) throw new Error('角色范围无效。');
  const scale = Math.min(426 / bounds.height, 500 / bounds.width), width = bounds.width * scale, height = bounds.height * scale;
  return { x: 320 - width / 2, y: 568 - height, width, height };
}

/** Owns one local decode and four textures. No URLs, fetches or host records. */
export class CharacterPoseAtlas {
  private closed = false;
  private used = false;
  private image?: HTMLImageElement;
  private reject?: (error: Error) => void;
  private readonly canvases: HTMLCanvasElement[] = [];
  private readonly releaseTextures: (() => void)[] = [];
  constructor(private readonly three: typeof Three, private readonly scope: SceneLifetime) { scope.add(() => this.dispose()); }
  async load(source: string): Promise<Partial<Record<CharacterPoseName, Three.Texture>>> {
    if (this.closed || this.scope.disposed) throw new Error('角色页面已关闭。');
    if (this.used) throw new Error('动作图集已读取或正在读取。');
    const prefix = 'data:image/webp;base64,';
    if (typeof source !== 'string' || !source.startsWith(prefix) || source.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(source.slice(prefix.length)) || (source.length - prefix.length) % 4 !== 0) throw new Error('本机动作素材不可用。');
    // One decoder per atlas: overwriting the pending reject handle would strand
    // the first caller when the page is closed during a second load.
    this.used = true;
    const image = new Image(); this.image = image; image.decoding = 'async';
    let sourceCanvas: HTMLCanvasElement | undefined, complete = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const clean = () => { image.onload = image.onerror = null; this.reject = undefined; };
        this.reject = error => { clean(); reject(error); };
        image.onload = () => { clean(); resolve(); }; image.onerror = () => { clean(); reject(new Error('动作图集无法读取。')); }; image.src = source;
      });
      if (this.closed || this.scope.disposed) throw new Error('角色页面已关闭。');
      const regions = poseRegions(image.naturalWidth, image.naturalHeight);
      sourceCanvas = document.createElement('canvas'); sourceCanvas.width = image.naturalWidth; sourceCanvas.height = image.naturalHeight;
      const context = sourceCanvas.getContext('2d'); if (!context) throw new Error('动作画布不可用。');
      context.drawImage(image, 0, 0); const pixels = context.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height).data;
      const textures: Partial<Record<CharacterPoseName, Three.Texture>> = {};
      characterPoseNames.forEach((name, i) => {
        const bounds = opaqueBounds(pixels, sourceCanvas!.width, sourceCanvas!.height, regions[i]!);
        const target = normalizedPoseRect(bounds), canvas = document.createElement('canvas'); canvas.width = canvas.height = 640;
        this.canvases.push(canvas); const output = canvas.getContext('2d'); if (!output) throw new Error('动作画布不可用。');
        output.drawImage(sourceCanvas!, bounds.x, bounds.y, bounds.width, bounds.height, target.x, target.y, target.width, target.height);
        const texture = new this.three.CanvasTexture(canvas); let released = false;
        const release = this.scope.add(() => { if (!released) { released = true; texture.dispose(); } }); this.releaseTextures.push(release);
        texture.colorSpace = this.three.SRGBColorSpace; texture.minFilter = this.three.LinearFilter; texture.magFilter = this.three.LinearFilter; texture.generateMipmaps = false; textures[name] = texture;
      });
      complete = true; return textures;
    } finally {
      if (!complete) this.clearTextures();
      if (sourceCanvas) sourceCanvas.width = sourceCanvas.height = 1;
      image.onload = image.onerror = null; image.src = ''; if (this.image === image) this.image = undefined; this.reject = undefined;
    }
  }
  private clearTextures() { for (const release of this.releaseTextures.splice(0)) release(); for (const canvas of this.canvases) canvas.width = canvas.height = 1; this.canvases.length = 0; }
  dispose() { if (this.closed) return; this.closed = true; this.reject?.(new Error('角色页面已关闭。')); if (this.image) { this.image.onload = this.image.onerror = null; this.image.src = ''; this.image = undefined; } this.clearTextures(); }
}
