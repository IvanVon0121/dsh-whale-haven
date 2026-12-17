import type * as Three from 'three';
import { SceneLifetime } from './SceneLifecycle.js';

export type WeatherScenery = 'clear' | 'cloudy' | 'rain' | 'snow' | 'thunder';
type Lighting = 'day' | 'evening';
interface WeatherColors { top: string; bottom: string; distant: string; near: string; cloud: string }
interface WindowScenery {
  group: Three.Group;
  sky: Three.BufferGeometry;
  hills: Three.MeshBasicMaterial[];
  clouds: Three.InstancedMesh;
  cloudMaterial: Three.MeshBasicMaterial;
  sunMaterial: Three.MeshBasicMaterial;
  haloMaterial: Three.MeshBasicMaterial;
  rayMaterial: Three.LineBasicMaterial;
  snowCapMaterial: Three.MeshBasicMaterial;
  rain: Three.Mesh;
  rainPositions: Three.BufferAttribute;
  rainMaterial: Three.MeshBasicMaterial;
  snow: Three.InstancedMesh;
  snowMaterial: Three.MeshBasicMaterial;
  bolt: Three.Mesh;
  boltMaterial: Three.MeshBasicMaterial;
  width: number;
  height: number;
  offset: number;
  particleSeeds: readonly number[];
}

/** The main window's existing glass, also suitable as a camera look-at target. */
export const weatherWindowFocus = Object.freeze({ x: -4.2, y: 1.55, z: -5.932 });

const palette: Record<WeatherScenery, WeatherColors> = {
  clear: { top: '#91c5d7', bottom: '#f8eac0', distant: '#b3cab9', near: '#8da995', cloud: '#fff8e9' },
  cloudy: { top: '#a5b5c0', bottom: '#dedfd2', distant: '#a8bbb5', near: '#8da69d', cloud: '#e5e8e2' },
  rain: { top: '#8ca7b8', bottom: '#c8d8d9', distant: '#96afad', near: '#789c95', cloud: '#b8c9ce' },
  snow: { top: '#b3ccd6', bottom: '#eff1e8', distant: '#dce7e2', near: '#c6d9d1', cloud: '#f0f2e9' },
  thunder: { top: '#758b9f', bottom: '#a9bdc4', distant: '#8da5a7', near: '#748f8b', cloud: '#92a7b5' },
};
const presets = Object.keys(palette) as WeatherScenery[];
const cloudCenters = [[-0.28, 0.27], [-0.025, 0.085], [0.18, 0.29], [0.28, 0.015]] as const;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const seed = (index: number) => { const n = Math.sin(index * 127.1 + 31.7) * 43758.5453; return n - Math.floor(n); };
const addWeightedColor = (target: Three.Color, source: Three.Color, weight: number) => { target.r += source.r * weight; target.g += source.g * weight; target.b += source.b * weight; };

/**
 * Warm, painted geometry sits inside the existing windows. Weather has no lights,
 * room-wide overlay, audio, texture download or independent animation loop.
 * Every drop, flake, cloud and soft lightning shape stays inside its glass pane.
 */
export class WeatherBackdrop {
  private readonly lifetime = new SceneLifetime();
  private readonly windows: WindowScenery[] = [];
  private readonly weights: Record<WeatherScenery, number> = { clear: 1, cloudy: 0, rain: 0, snow: 0, thunder: 0 };
  private preset: WeatherScenery = 'clear';
  private lighting: Lighting = 'day';
  private evening = 0;
  private elapsed = 0;
  private frameBudget = 0;
  private dirty = true;
  private readonly count: number;
  private readonly frameInterval: number;
  private reducedMotion: boolean;
  private readonly transform: Three.Object3D;
  private readonly top: Three.Color;
  private readonly bottom: Three.Color;
  private readonly distant: Three.Color;
  private readonly near: Three.Color;
  private readonly cloud: Three.Color;
  private readonly colors: Record<WeatherScenery, { [K in keyof WeatherColors]: Three.Color }>;
  private readonly eveningTop: Three.Color;
  private readonly eveningBottom: Three.Color;
  private readonly moonColor: Three.Color;
  private readonly sunlight: Three.Color;
  constructor(private readonly three: typeof Three, scene: Three.Scene, owner: SceneLifetime, options: { quality?: 'normal' | 'low'; reducedMotion?: boolean } = {}) {
    this.count = options.quality === 'low' ? 22 : 52;
    this.frameInterval = options.quality === 'low' ? 1 / 12 : 1 / 24;
    this.reducedMotion = options.reducedMotion ?? false;
    this.transform = new three.Object3D();
    this.top = new three.Color(); this.bottom = new three.Color(); this.distant = new three.Color(); this.near = new three.Color(); this.cloud = new three.Color();
    this.colors = Object.fromEntries(Object.entries(palette).map(([key, value]) => [key, Object.fromEntries(Object.entries(value).map(([name, color]) => [name, new three.Color(color)]))])) as typeof this.colors;
    this.eveningTop = new three.Color('#687e96'); this.eveningBottom = new three.Color('#b2bdc4'); this.moonColor = new three.Color('#f0e8cc'); this.sunlight = new three.Color('#ffe5a1');
    owner.add(() => this.dispose());
    try {
      this.windows.push(this.createWindow(scene, weatherWindowFocus.x, weatherWindowFocus.y, 3.72, 1.72, 1));
      this.windows.push(this.createWindow(scene, 5, 1.65, 2.52, 1.42, 101));
      this.frame(0, 0);
    } catch (error) { this.dispose(); throw error; }
  }
  private createWindow(scene: Three.Scene, x: number, y: number, width: number, height: number, offset: number): WindowScenery {
    const t = this.three, own = <T extends { dispose(): void }>(resource: T) => this.lifetime.own(resource);
    const group = new t.Group(); group.name = 'whale-weather-window'; group.position.set(x, y, weatherWindowFocus.z); scene.add(group); this.lifetime.add(() => group.removeFromParent());
    const sky = own(new t.PlaneGeometry(width, height)); sky.setAttribute('color', new t.BufferAttribute(new Float32Array(12), 3));
    const skyMaterial = own(new t.MeshBasicMaterial({ vertexColors: true, side: t.DoubleSide, toneMapped: false }));
    const skyMesh = new t.Mesh(sky, skyMaterial); skyMesh.name = 'weather-sky'; group.add(skyMesh);
    const hills: Three.MeshBasicMaterial[] = [];
    const baselines = this.count < 30 ? [-0.21] : [-0.13, -0.27];
    const contour = (shape: Three.Shape, baseline: number) => {
      shape.lineTo(-width / 2, height * baseline);
      shape.quadraticCurveTo(-width * 0.3, height * (baseline + 0.16), -width * 0.12, height * (baseline + 0.025));
      shape.quadraticCurveTo(width * 0.12, height * (baseline - 0.09), width * 0.25, height * (baseline + 0.07));
      shape.quadraticCurveTo(width * 0.4, height * (baseline + 0.14), width / 2, height * baseline);
    };
    for (const [index, baseline] of baselines.entries()) {
      const hill = new t.Shape(); hill.moveTo(-width / 2, -height / 2); contour(hill, baseline); hill.lineTo(width / 2, -height / 2); hill.closePath();
      const material = own(new t.MeshBasicMaterial({ side: t.DoubleSide, toneMapped: false })); hills.push(material);
      const mesh = new t.Mesh(own(new t.ShapeGeometry(hill)), material); mesh.position.z = 0.004 + index * 0.003; group.add(mesh);
    }
    // A thin painted snow cap follows the near hill rather than whitening the room.
    const baseline = baselines.at(-1)!, thickness = 0.055;
    const cap = new t.Shape(); cap.moveTo(-width / 2, height * baseline); contour(cap, baseline);
    cap.lineTo(width / 2, height * (baseline - thickness));
    cap.quadraticCurveTo(width * 0.4, height * (baseline + 0.14 - thickness), width * 0.25, height * (baseline + 0.07 - thickness));
    cap.quadraticCurveTo(width * 0.12, height * (baseline - 0.09 - thickness), -width * 0.12, height * (baseline + 0.025 - thickness));
    cap.quadraticCurveTo(-width * 0.3, height * (baseline + 0.16 - thickness), -width / 2, height * (baseline - thickness)); cap.closePath();
    const snowCapMaterial = own(new t.MeshBasicMaterial({ color: '#fff7e7', transparent: true, opacity: 0, side: t.DoubleSide, toneMapped: false, depthWrite: false }));
    const snowCap = new t.Mesh(own(new t.ShapeGeometry(cap)), snowCapMaterial); snowCap.name = 'weather-snow-cap'; snowCap.position.z = 0.009; group.add(snowCap);
    // Clear-weather clouds occupy the left of the pane, leaving the whole sun visible.
    const sunX = width * 0.3, sunY = height * 0.245;
    const haloMaterial = own(new t.MeshBasicMaterial({ color: '#fff0b9', transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
    const halo = new t.Mesh(own(new t.CircleGeometry(height * 0.195, 32)), haloMaterial); halo.name = 'weather-sun-halo'; halo.position.set(sunX, sunY, 0.01); group.add(halo);
    const sunMaterial = own(new t.MeshBasicMaterial({ color: '#ffe5a1', transparent: true, toneMapped: false, depthWrite: false }));
    const sun = new t.Mesh(own(new t.CircleGeometry(height * 0.13, 32)), sunMaterial); sun.name = 'weather-sun'; sun.position.set(sunX, sunY, 0.011); group.add(sun);
    const rayPoints: Three.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      for (const radius of [height * 0.158, height * 0.19]) rayPoints.push(new t.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0));
    }
    const rayMaterial = own(new t.LineBasicMaterial({ color: '#f9df9e', transparent: true, toneMapped: false, depthWrite: false }));
    const rays = new t.LineSegments(own(new t.BufferGeometry().setFromPoints(rayPoints)), rayMaterial); rays.name = 'weather-sun-rays'; rays.position.set(sunX, sunY, 0.012); group.add(rays);
    const cloudMaterial = own(new t.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false }));
    const clouds = own(new t.InstancedMesh(own(new t.CircleGeometry(1, 16)), cloudMaterial, 12)); clouds.name = 'weather-clouds'; clouds.position.z = 0.016; clouds.instanceMatrix.setUsage(t.DynamicDrawUsage); clouds.frustumCulled = false; group.add(clouds);
    const particleSeeds = Array.from({ length: this.count }, (_, i) => seed(i + offset));
    // Filled narrow quads stay legible on WebGL implementations with one-pixel lines.
    const rainGeometry = own(new t.BufferGeometry()), rainPositions = new t.BufferAttribute(new Float32Array(this.count * 18), 3); rainPositions.setUsage(t.DynamicDrawUsage); rainGeometry.setAttribute('position', rainPositions);
    const rainMaterial = own(new t.MeshBasicMaterial({ color: '#deedf0', transparent: true, opacity: 0, side: t.DoubleSide, depthWrite: false, toneMapped: false }));
    const rain = new t.Mesh(rainGeometry, rainMaterial); rain.name = 'weather-rain'; rain.position.z = 0.022; rain.frustumCulled = false; group.add(rain);
    const snowMaterial = own(new t.MeshBasicMaterial({ color: '#fff9ed', transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
    const snow = own(new t.InstancedMesh(own(new t.CircleGeometry(1, 10)), snowMaterial, this.count)); snow.name = 'weather-snow'; snow.position.z = 0.026; snow.instanceMatrix.setUsage(t.DynamicDrawUsage); snow.frustumCulled = false; group.add(snow);
    const boltShape = new t.Shape();
    [[0.22, 0.32], [0.135, 0.08], [0.21, 0.08], [0.14, -0.16], [0.3, 0.14], [0.225, 0.14], [0.29, 0.32]].forEach(([bx, by], index) => { if (index === 0) boltShape.moveTo(bx! * width, by! * height); else boltShape.lineTo(bx! * width, by! * height); }); boltShape.closePath();
    const boltMaterial = own(new t.MeshBasicMaterial({ color: '#fff0bc', transparent: true, opacity: 0, side: t.DoubleSide, depthWrite: false, toneMapped: false }));
    const bolt = new t.Mesh(own(new t.ShapeGeometry(boltShape)), boltMaterial); bolt.name = 'weather-lightning'; bolt.position.z = 0.02; group.add(bolt);
    return { group, sky, hills, clouds, cloudMaterial, sunMaterial, haloMaterial, rayMaterial, snowCapMaterial, rain, rainPositions, rainMaterial, snow, snowMaterial, bolt, boltMaterial, width, height, offset, particleSeeds };
  }
  update(preset: WeatherScenery, lighting: Lighting): void {
    if (this.lifetime.disposed) return;
    const next = Object.prototype.hasOwnProperty.call(palette, preset) ? preset : 'clear';
    if (this.preset !== next || this.lighting !== lighting) this.dirty = true;
    this.preset = next; this.lighting = lighting;
    if (this.reducedMotion && this.dirty) {
      for (const key of presets) this.weights[key] = key === this.preset ? 1 : 0;
      this.evening = lighting === 'evening' ? 1 : 0; this.paint(); this.dirty = false;
    }
  }
  /** System accessibility changes also apply to an already mounted room. */
  setReducedMotion(reducedMotion: boolean): void {
    if (this.lifetime.disposed || this.reducedMotion === reducedMotion) return;
    this.reducedMotion = reducedMotion; this.dirty = true; this.frameBudget = 0;
    if (reducedMotion) this.update(this.preset, this.lighting);
  }
  frame(_now: number, delta: number): void {
    if (this.lifetime.disposed) return;
    if (this.reducedMotion) { if (this.dirty) { this.paint(); this.dirty = false; } return; }
    const seconds = Number.isFinite(delta) ? clamp(delta, 0, 0.1) : 0;
    this.elapsed += seconds; this.frameBudget += seconds;
    const blend = 1 - Math.exp(-seconds * 2.2);
    for (const key of presets) this.weights[key] += ((key === this.preset ? 1 : 0) - this.weights[key]) * blend;
    this.evening += ((this.lighting === 'evening' ? 1 : 0) - this.evening) * blend;
    // Reuse the room's visible-only loop, with fewer geometry uploads than room frames.
    if (!this.dirty && this.frameBudget < this.frameInterval) return;
    this.frameBudget %= this.frameInterval; this.paint(); this.dirty = false;
  }
  private paint(): void {
    this.top.setRGB(0, 0, 0); this.bottom.setRGB(0, 0, 0); this.distant.setRGB(0, 0, 0); this.near.setRGB(0, 0, 0); this.cloud.setRGB(0, 0, 0);
    for (const key of presets) {
      const colors = this.colors[key], weight = this.weights[key];
      addWeightedColor(this.top, colors.top, weight); addWeightedColor(this.bottom, colors.bottom, weight); addWeightedColor(this.distant, colors.distant, weight); addWeightedColor(this.near, colors.near, weight); addWeightedColor(this.cloud, colors.cloud, weight);
    }
    this.top.lerp(this.eveningTop, this.evening * 0.75); this.bottom.lerp(this.eveningBottom, this.evening * 0.64);
    // One broad, dim pulse every 17 seconds. No rapid flashes or global room flash.
    const phase = this.elapsed % 17, pulse = this.reducedMotion ? 0 : phase > 11 && phase < 13 ? Math.sin((phase - 11) * Math.PI / 2) ** 2 : 0;
    this.top.lerp(this.bottom, this.weights.thunder * pulse * 0.16);
    const rain = this.weights.rain + this.weights.thunder;
    for (const window of this.windows) {
      const colors = window.sky.getAttribute('color') as Three.BufferAttribute;
      colors.setXYZ(0, this.top.r, this.top.g, this.top.b); colors.setXYZ(1, this.top.r, this.top.g, this.top.b);
      colors.setXYZ(2, this.bottom.r, this.bottom.g, this.bottom.b); colors.setXYZ(3, this.bottom.r, this.bottom.g, this.bottom.b); colors.needsUpdate = true;
      window.hills.forEach((material, index) => material.color.copy(index === 0 && window.hills.length > 1 ? this.distant : this.near));
      window.cloudMaterial.color.copy(this.cloud); window.cloudMaterial.opacity = 0.4 + (1 - this.weights.clear) * 0.54;
      this.clouds(window);
      window.sunMaterial.color.copy(this.sunlight).lerp(this.moonColor, this.evening);
      window.sunMaterial.opacity = clamp(this.weights.clear + this.weights.cloudy * 0.14, 0, 1);
      window.haloMaterial.opacity = this.weights.clear * (0.21 - this.evening * 0.09);
      window.rayMaterial.opacity = this.weights.clear * (1 - this.evening) * 0.7;
      window.snowCapMaterial.opacity = this.weights.snow * 0.96;
      window.rainMaterial.opacity = rain * 0.82; window.rain.visible = rain > 0.008;
      window.snowMaterial.opacity = this.weights.snow; window.snow.visible = this.weights.snow > 0.008;
      window.boltMaterial.opacity = this.weights.thunder * (this.reducedMotion ? 0.4 : 0.1 + pulse * 0.63); window.bolt.visible = this.weights.thunder > 0.008;
      if (window.rain.visible || window.snow.visible) this.particles(window);
    }
  }
  private clouds(window: WindowScenery): void {
    const { width, height } = window, cloudiness = 1 - this.weights.clear;
    for (let i = 0; i < 12; i++) {
      const cluster = Math.floor(i / 3), lobe = i % 3, center = cloudCenters[cluster]!;
      const drift = this.reducedMotion ? 0 : Math.sin(this.elapsed * 0.11 + cluster * 0.9 + window.offset) * width * 0.022;
      const growth = cluster < 2 ? 0.7 + cloudiness * 0.3 : cloudiness;
      this.transform.position.set(width * (center[0]! + (lobe - 1) * 0.06) + drift, height * (center[1]! + (lobe === 1 ? 0.025 : 0)), 0);
      this.transform.scale.set(width * (lobe === 1 ? 0.09 : 0.075) * growth, height * (lobe === 1 ? 0.12 : 0.09) * growth, 1); this.transform.updateMatrix(); window.clouds.setMatrixAt(i, this.transform.matrix);
    }
    window.clouds.instanceMatrix.needsUpdate = true;
  }
  private particles(window: WindowScenery): void {
    const { width, height, particleSeeds } = window;
    for (let i = 0; i < this.count; i++) {
      const n = particleSeeds[i]!, x = (seed(i + 31 + window.offset) - 0.5) * width * 0.9;
      if (window.rain.visible) {
        const progress = (n + this.elapsed * (0.4 + seed(i + 5) * 0.22 + this.weights.thunder * 0.14)) % 1;
        const rainX = x + progress * width * 0.055, y = height * (0.47 - progress * 0.94);
        const tailX = rainX - width * 0.022, tailY = y + height * (0.09 + seed(i + 12) * 0.04);
        const halfWidth = width * (0.0028 + seed(i + 18) * 0.0018);
        const left = clamp(rainX - halfWidth, -width * 0.48, width * 0.48), right = clamp(rainX + halfWidth, -width * 0.48, width * 0.48);
        const tailLeft = clamp(tailX - halfWidth, -width * 0.48, width * 0.48), tailRight = clamp(tailX + halfWidth, -width * 0.48, width * 0.48);
        const bottom = clamp(y, -height * 0.48, height * 0.48), top = clamp(tailY, -height * 0.48, height * 0.48), vertex = i * 6;
        window.rainPositions.setXYZ(vertex, left, bottom, 0); window.rainPositions.setXYZ(vertex + 1, right, bottom, 0); window.rainPositions.setXYZ(vertex + 2, tailRight, top, 0);
        window.rainPositions.setXYZ(vertex + 3, left, bottom, 0); window.rainPositions.setXYZ(vertex + 4, tailRight, top, 0); window.rainPositions.setXYZ(vertex + 5, tailLeft, top, 0);
      }
      if (window.snow.visible) {
        const progress = (n + this.elapsed * (0.055 + seed(i + 9) * 0.045)) % 1;
        const radius = height * (0.015 + seed(i + 41) * 0.014), drift = this.reducedMotion ? 0 : Math.sin(this.elapsed * 0.65 + i) * width * 0.035;
        // Include the whole circular flake, not just its center, in the glass bounds.
        this.transform.position.set(clamp(x + drift, -width * 0.48 + radius, width * 0.48 - radius), clamp(height * (0.47 - progress * 0.94), -height * 0.48 + radius, height * 0.48 - radius), 0);
        this.transform.scale.set(radius, radius, 1); this.transform.updateMatrix(); window.snow.setMatrixAt(i, this.transform.matrix);
      }
    }
    if (window.rain.visible) window.rainPositions.needsUpdate = true;
    if (window.snow.visible) window.snow.instanceMatrix.needsUpdate = true;
  }
  dispose(): void { this.lifetime.dispose(); this.windows.length = 0; }
}
