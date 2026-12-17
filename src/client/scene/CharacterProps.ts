import type * as Three from 'three';
import { SceneLifetime } from './SceneLifecycle.js';

function quad(three: typeof Three, scope: SceneLifetime, points: readonly [number, number, number][]) {
  const geometry = scope.own(new three.BufferGeometry());
  geometry.setAttribute('position', new three.Float32BufferAttribute(points.flat(), 3));
  geometry.setIndex([0, 2, 1, 0, 3, 2]); geometry.computeVertexNormals(); return geometry;
}
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** A book held below the face: upward paper for the reader, outer cover toward the viewer. */
export class ReadingBook {
  readonly root: Three.Group;
  readonly page: Three.Mesh<Three.BufferGeometry, Three.MeshBasicMaterial>;
  private readonly shadow: Three.Mesh<Three.BufferGeometry, Three.MeshBasicMaterial>;
  private readonly segments = 12;
  private readonly half = .39;
  private readonly depth = .45;
  private readonly pageSlope = .60;
  constructor(private readonly three: typeof Three, scope: SceneLifetime) {
    this.root = new three.Group(); this.root.name = 'life-reading-book'; this.root.position.set(.30, .44, .12); this.root.visible = false;
    const cover = scope.own(new three.MeshBasicMaterial({ color: '#527c82', side: three.DoubleSide }));
    const paper = scope.own(new three.MeshBasicMaterial({ color: '#fff7e5', side: three.DoubleSide }));
    const stack = scope.own(new three.MeshBasicMaterial({ color: '#d7c7a5', side: three.DoubleSide }));
    const h = this.half, d = this.depth / 2;
    const p = (x: number, z: number, lift = 0): [number, number, number] => [x, -z * this.pageSlope + lift, z * .94];
    const add = (name: string, points: [number, number, number][], material: Three.MeshBasicMaterial) => { const mesh = new three.Mesh(quad(three, scope, points), material); mesh.name = name; this.root.add(mesh); return mesh; };
    add('book-outer-cover', [p(-h-.03,-d-.02),p(h+.03,-d-.02),p(h+.03,d+.02),p(-h-.03,d+.02)], cover);
    for (const side of [-1,1]) {
      const x = side * (h+.03), a = p(0,d+.02), b = p(x,d+.02);
      add('book-visible-outer-cover-edge', [a,b,[b[0],b[1]-.055,b[2]],[a[0],a[1]-.055,a[2]]], cover);
      add('book-visible-page-stack', [[a[0],a[1]+.009,a[2]+.002],[b[0],b[1]+.009,b[2]+.002],b,a], stack);
      const lo = side < 0 ? -h : 0, hi = side < 0 ? 0 : h;
      add(side < 0 ? 'book-left-upward-page' : 'book-right-upward-page', [p(lo,-d,.018),p(hi,-d,.018),p(hi,d,.018),p(lo,d,.018)], paper);
    }
    const lines: number[] = [];
    for (let side = 0; side < 2; side++) for (let line = 0; line < 4; line++) {
      // The line starts on the reader's left, which is the viewer's right.
      const z = d * .6 - line * d * .38, end = side ? h-.04 : -.035, length = (h-.08) * [.62,.83,.70,.88][line]!;
      const a = p(end,z,.025), b = p(end-length,z,.025); a[2] += .003; b[2] += .003; lines.push(...a,...b);
    }
    const lineGeometry = scope.own(new three.BufferGeometry()); lineGeometry.setAttribute('position',new three.Float32BufferAttribute(lines,3));
    const ink = scope.own(new three.LineBasicMaterial({ color:'#a7a28e', transparent:true, opacity:.55, depthWrite:false })); this.root.add(new three.LineSegments(lineGeometry,ink));
    const pageGeometry = scope.own(new three.BufferGeometry()); pageGeometry.setAttribute('position',new three.Float32BufferAttribute(new Float32Array((this.segments+1)*2*3),3));
    const indices: number[] = [];
    for (let index=0;index<this.segments;index++) { const a=index,b=index+1,c=index+this.segments+1,d=c+1; indices.push(a,c,b,b,c,d); }
    pageGeometry.setIndex(indices); this.page = new three.Mesh(pageGeometry,paper); this.page.name='book-turning-right-to-left-page'; this.root.add(this.page);
    const shadowMaterial = scope.own(new three.MeshBasicMaterial({color:'#3c5b62',side:three.DoubleSide,transparent:true,opacity:0,depthWrite:false}));
    this.shadow = new three.Mesh(quad(three,scope,[p(0,-d,.023),p(h,-d,.023),p(h,d,.023),p(0,d,.023)]),shadowMaterial); this.shadow.name='book-moving-page-shadow'; this.shadow.position.z=.003; this.shadow.renderOrder=3; this.root.add(this.shadow);
    this.update(0,false);
  }
  update(turn: number, visible: boolean) {
    this.root.visible=visible;if(!visible){this.page.visible=false;this.shadow.visible=false;return;} const t=clamp(Number.isFinite(turn)?turn:0), angle=t*Math.PI, sine=Math.sin(angle), cosine=Math.cos(angle);
    const positions=this.page.geometry.getAttribute('position');
    for (let row=0;row<2;row++) for (let column=0;column<=this.segments;column++) {
      const fraction=column/this.segments,u=this.half*fraction,z=(row?1:-1)*this.depth/2,curl=Math.sin(fraction*Math.PI)*sine;
      positions.setXYZ(row*(this.segments+1)+column,u*cosine+curl*.024,-z*this.pageSlope+.021+fraction*sine*.09+curl*.008,z*.94+.004);
    }
    positions.needsUpdate=true; this.page.geometry.computeVertexNormals(); this.page.geometry.computeBoundingSphere(); this.page.visible=visible&&t>0&&t<1;
    this.shadow.visible=this.page.visible; this.shadow.scale.x=cosine; this.shadow.material.opacity=sine*.12;
  }
}

/** Cloth follows the approved curled silhouette in its mattress frame, not the screen. */
export class BedQuilt {
  readonly root: Three.Group;
  readonly cloth: Three.Mesh<Three.BufferGeometry, Three.MeshStandardMaterial>;
  private readonly fold: Three.Mesh<Three.BufferGeometry, Three.MeshStandardMaterial>;
  private readonly columns=18;
  private readonly rows=10;
  constructor(private readonly three: typeof Three, scope: SceneLifetime) {
    this.root=new three.Group(); this.root.name='life-bed-quilt'; this.root.visible=false; this.root.matrixAutoUpdate=false;
    const makeGeometry=()=>{const geometry=scope.own(new three.BufferGeometry());geometry.setAttribute('position',new three.Float32BufferAttribute(new Float32Array((this.columns+1)*(this.rows+1)*3),3)); const indices:number[]=[];for(let row=0;row<this.rows;row++)for(let col=0;col<this.columns;col++){const a=row*(this.columns+1)+col,b=a+1,c=a+this.columns+1,d=c+1;indices.push(a,b,c,b,d,c);}geometry.setIndex(indices);return geometry;};
    const material=scope.own(new three.MeshStandardMaterial({color:'#87aaa8',roughness:1,side:three.DoubleSide,transparent:true,opacity:1,depthWrite:true}));
    const foldMaterial=scope.own(new three.MeshStandardMaterial({color:'#628985',roughness:1,side:three.DoubleSide,transparent:true,opacity:1,depthWrite:true}));
    this.cloth=new three.Mesh(makeGeometry(),material);this.cloth.name='quilt-body-and-leg-cover';this.cloth.renderOrder=3;this.root.add(this.cloth);
    this.fold=new three.Mesh(makeGeometry(),foldMaterial);this.fold.name='quilt-soft-fold';this.fold.renderOrder=4;this.root.add(this.fold);
  }
  update(amount: number, strength: number, breath: number) {
    const pull=clamp(Number.isFinite(amount)?amount:0),alpha=clamp(strength);this.root.visible=pull>.001&&alpha>.001;this.cloth.material.opacity=alpha;this.fold.material.opacity=alpha;if(!this.root.visible)return;
    const deform=(geometry:Three.BufferGeometry,fold:boolean)=>{const positions=geometry.getAttribute('position');
      for(let row=0;row<=this.rows;row++)for(let col=0;col<=this.columns;col++){
        const u=col/this.columns,v0=row/this.rows,v=fold?.88+v0*.12:v0,x=-.66+u*1.84;
        // The near left tail lies outside x=-.66. The neckline remains below
        // the face at roughly (.55,.98), even at maximum pull.
        const neckline=.70-.16*Math.pow((u-.52)*1.7,2),top=.13+(neckline-.13)*pull,y=-.11+v*(top+.11);
        const lift=.045+Math.sin(v*Math.PI)*.075*pull+Math.sin(u*Math.PI)*.014+breath*.35+(fold?.007:0);
        positions.setXYZ(row*(this.columns+1)+col,x,y,lift);
      }
      positions.needsUpdate=true;geometry.computeVertexNormals();geometry.computeBoundingSphere();
    };deform(this.cloth.geometry,false);deform(this.fold.geometry,true);
  }
}
