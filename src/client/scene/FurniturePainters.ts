import type { FurnitureSpec, Room3DFurnitureKind } from '../../domain/Room3D.js';

type Primitive = (color: string, width: number, height: number, depth: number, x: number, y: number, z: number) => void;
export interface FurnitureBrush {
  box: Primitive;
  round: Primitive;
  ball: Primitive;
  lowQuality: boolean;
}
export type FurniturePainter = (brush: FurnitureBrush, spec: FurnitureSpec) => void;

const plain: FurniturePainter = ({ box }, { width, height, depth, color }) => {
  box(color, width, height, depth, 0, height / 2, 0);
};

const table: FurniturePainter = ({ box }, { width: w, height: h, depth: d, color }) => {
  box(color, w, 0.12, d, 0, h - 0.06, 0);
  for (const x of [-w / 2 + 0.12, w / 2 - 0.12]) {
    for (const z of [-d / 2 + 0.1, d / 2 - 0.1]) box('#98724f', 0.1, h - 0.12, 0.1, x, (h - 0.12) / 2, z);
  }
};

/** Optional visual strategies share the same size and color data as collision and layout. */
const painters: Partial<Record<Room3DFurnitureKind, FurniturePainter>> = {
  table,
  desk(brush, spec) {
    table(brush, spec);
    const { box, round } = brush;
    const { height: h } = spec;
    box('#eadfc9', 0.52, 0.035, 0.36, -0.3, h + 0.02, 0);
    box('#537783', 0.56, 0.42, 0.035, 0.4, h + 0.23, -0.2);
    round('#e6c997', 0.17, 0.2, 0.17, -0.78, h + 0.1, -0.12);
  },
  bookshelf({ box }, { width: w, height: h, depth: d, color }) {
    box('#937051', w, h, 0.09, 0, h / 2, -d / 2 + 0.04);
    for (const x of [-w / 2 + 0.045, w / 2 - 0.045]) box(color, 0.09, h, d, x, h / 2, 0);
    const colors = ['#8ba5a2', '#bd9275', '#d5bf8c', '#9da8b8', '#d4b5a4'];
    for (let shelf = 0; shelf < 4; shelf++) {
      const y = 0.12 + shelf * 0.5;
      box(color, w, 0.08, d, 0, y, 0);
      colors.forEach((cover, i) => box(cover, 0.12, 0.24 + (i % 2) * 0.1, 0.29, -0.39 + i * 0.18, y + 0.18, 0.05));
    }
  },
  board({ box }, { width: w, height: h, depth: d }) {
    box('#947453', w, h, d, 0, h / 2, 0);
    box('#d9c5a0', w + 0.015, h * 0.77, d * 0.84, 0, h * 0.58, 0);
    for (let i = 0; i < 3; i++) box(['#fcf2d6','#c5d8cf','#f1d0ba'][i]!, 0.025, 0.28, 0.28, w / 2 + 0.03, 0.8 + (i % 2) * 0.42, -0.34 + i * 0.3);
  },
  bed({ box }, { width: w, depth: d }) {
    box('#a58263', w, 0.28, d, 0, 0.18, 0);
    box('#eadfcf', w - 0.1, 0.22, d - 0.1, 0, 0.42, 0);
    box('#9bb8c5', w - 0.06, 0.16, d * 0.72, 0, 0.6, 0.35);
    box('#f8f1df', w * 0.7, 0.17, 0.55, 0, 0.62, -d / 2 + 0.48);
    box('#ae8b6e', w, 0.9, 0.12, 0, 0.6, -d / 2 + 0.04);
  },
  lamp({ round }, { width: w, height: h, depth: d, color }) {
    round('#a17d51', w, 0.09, d, 0, 0.055, 0);
    round('#ad885b', 0.07, h - 0.3, 0.07, 0, h / 2 - 0.06, 0);
    round(color, w, 0.28, d, 0, h - 0.14, 0);
  },
  plant({ round, ball, lowQuality }, { width: w, height: h, depth: d }) {
    round('#c49d7c', w * 0.66, h * 0.38, d * 0.66, 0, h * 0.19, 0);
    round('#6c856e', 0.05, h * 0.65, 0.05, 0, h * 0.58, 0);
    for (let i = 0; i < (lowQuality ? 3 : 6); i++) ball(i % 2 ? '#789583' : '#8ba48a', w * 0.58, h * 0.42, d * 0.32, Math.sin(i * 2.1) * 0.2, h * 0.63 + i * 0.045, Math.cos(i * 2.1) * 0.2);
  },
  rug({ round }, { width: w, height: h, depth: d, color }) {
    round(color, w, h, d, 0, 0.015, 0);
    round('#d9ded2', w - 0.18, 0.006, d - 0.18, 0, h / 2 + 0.006, 0);
    round(color, w - 0.25, 0.006, d - 0.25, 0, h / 2 + 0.01, 0);
  },
  books({ box }, { width: w, height: h, depth: d }) {
    for (let i = 0; i < 3; i++) box(['#bb8973','#a6b6a4','#d8bc8c'][i]!, w - i * 0.06, h / 3 - 0.015, d, i % 2 ? 0.03 : -0.03, h / 6 + i * h / 3, 0);
  },
  shell({ ball }, { width: w, height: h, depth: d, color }) {
    ball(color, w, h, d, 0, h / 2, 0);
  },
  sofa({ box }, { width: w, height: h, depth: d, color }) {
    box(color, w, h * 0.65, d, 0, h * 0.4, 0);
    box('#a7baa9', w, h * 0.75, 0.2, 0, h * 0.65, -d / 2 + 0.1);
  },
  tv({ box }, { width: w, height: h, depth: d }) {
    box('#344d57', w, h * 0.72, d * 0.38, 0, h * 0.64, 0);
    box('#9cb2b2', w * 0.9, h * 0.6, 0.015, 0, h * 0.64, d * 0.2);
    box('#8c775f', w * 0.72, 0.11, d, 0, 0.09, 0);
  },
};

export function drawFurniture(kind: string, spec: FurnitureSpec, brush: FurnitureBrush): void {
  const paint = Object.hasOwn(painters, kind) ? painters[kind as Room3DFurnitureKind] : undefined;
  (paint ?? plain)(brush, spec);
}
