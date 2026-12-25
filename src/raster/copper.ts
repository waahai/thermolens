/**
 * 铜几何栅格化：把每层的走线与实铺铜打到统一的笛卡尔网格上，
 * 每格记 0~1 的铜占比。这是"密度 → 灰度"那一格的实现，
 * 也是求解器的输入：铜占比决定该格的等效面内导热系数与载流截面。
 *
 * 坐标单位 mil，网格步长用 mm。
 */
import type { PcbModel } from '../parse/pcb.js';
import {
  MIL_TO_MM,
  decodeSubpath,
  evenOddArea,
  ringArea,
  ringBBox,
  pointInRing,
  type Point,
} from '../geom/path.js';

export interface LayerRaster {
  coverage: Float64Array;
  /** 等效铜面积 mm²（Σ coverage × 格面积） */
  coveredAreaMm2: number;
  /** 有铜的格数 */
  cellsWithCopper: number;
}

export interface AreaAccounting {
  /** 走线解析面积 mm²（Σ 长 × 宽） */
  linesModelMm2: number;
  /** 实铺铜解析面积 mm²（实心块用多边形面积，描边结果用折线长 × 线宽） */
  poursModelMm2: number;
  /** 实铺铜单独栅格化后的面积 mm²，用来隔离"填充算法"与"模型重复计数"两类误差 */
  poursRasterMm2: number;
  /** 焊盘解析面积 mm²（各焊盘面积相加） */
  padsModelMm2: number;
  /** 焊盘单独栅格化后的面积 mm² */
  padsRasterMm2: number;
  /**
   * 三类相加 vs 栅格并集的差（mm²）。
   * 焊盘压在走线端点、铺铜压在焊盘上都是物理重叠：相加会算两遍，并集只算一次。
   * 所以整板"模型面积 − 栅格面积"不是误差，是重叠量，必须单独报，不能塞进精度里。
   */
  overlapMm2: number;
}

export interface RasterResult {
  stepMm: number;
  nx: number;
  ny: number;
  /** 网格原点（mil） */
  originX: number;
  originY: number;
  layers: Map<number, LayerRaster>;
  accounting: AreaAccounting;
  warnings: string[];
}

export function rasterizeCopper(model: PcbModel, stepMm = 0.5): RasterResult {
  const warnings: string[] = [];
  const base = model.bbox;
  if (!base) throw new Error('没有铜几何包围盒，无法栅格化');

  // 网格范围要把焊盘一起框进来。焊盘常压在板边，只按铜几何定范围会把它们裁掉一半，
  // 面积凭空少 8~10%，而这是"少算"不是"精度"。
  const b = { ...base };
  for (const pad of model.pads ?? []) {
    const half = Math.hypot(pad.width, pad.height) / 2;
    b.minX = Math.min(b.minX, pad.x - half);
    b.maxX = Math.max(b.maxX, pad.x + half);
    b.minY = Math.min(b.minY, pad.y - half);
    b.maxY = Math.max(b.maxY, pad.y + half);
  }

  const stepMil = stepMm / MIL_TO_MM;
  const margin = stepMil; // 留一格余量，避免边界格被截断
  const originX = b.minX - margin;
  const originY = b.minY - margin;
  const nx = Math.ceil((b.maxX - b.minX + 2 * margin) / stepMil) + 1;
  const ny = Math.ceil((b.maxY - b.minY + 2 * margin) / stepMil) + 1;

  const layers = new Map<number, Float64Array>();
  const cellAreaMm2 = stepMm * stepMm;

  const arrFor = (layer: number): Float64Array => {
    let a = layers.get(layer);
    if (!a) {
      a = new Float64Array(nx * ny);
      layers.set(layer, a);
    }
    return a;
  };

  const cellOf = (xMil: number, yMil: number): number | null => {
    const i = Math.floor((xMil - originX) / stepMil);
    const j = Math.floor((yMil - originY) / stepMil);
    if (i < 0 || j < 0 || i >= nx || j >= ny) return null;
    return j * nx + i;
  };

  // 走线：按"面积守恒"累加。把线切成不超过 1/4 格的短段，
  // 每段把 (段长 × 线宽) 摊进所在格的覆盖率里。
  // 若按"每格记 min(1, 线宽/格宽)"的粗暴做法，斜线的格数会被高估、
  // 细线在小格上又会被低估，0.5mm 与 0.2mm 两档网格算出的面积能差 15%。
  const cellAreaMil2 = stepMil * stepMil;
  let linesModelMil2 = 0;
  for (const ln of model.lines) {
    const arr = arrFor(ln.layer);
    const len = Math.hypot(ln.x1 - ln.x0, ln.y1 - ln.y0);
    if (len <= 0 || ln.width <= 0) continue;
    linesModelMil2 += len * ln.width;
    const steps = Math.max(1, Math.ceil(len / (stepMil / 4)));
    const pieceLen = len / steps;
    const pieceArea = pieceLen * ln.width;
    for (let s = 0; s < steps; s++) {
      const f = (s + 0.5) / steps;
      const idx = cellOf(ln.x0 + (ln.x1 - ln.x0) * f, ln.y0 + (ln.y1 - ln.y0) * f);
      if (idx == null) continue;
      arr[idx] += pieceArea / cellAreaMil2;
    }
  }

  // 焊盘：按外形（矩形/圆形/椭圆/圆角）落格。热从焊盘进板，这一块不能省。
  // 同样单独算一遍再看并集，方便把"重叠"从"误差"里分出来。
  const padLayers = new Map<number, Float64Array>();
  const padArrFor = (layer: number): Float64Array => {
    let a = padLayers.get(layer);
    if (!a) {
      a = new Float64Array(nx * ny);
      padLayers.set(layer, a);
    }
    return a;
  };
  let padsModelMil2 = 0;
  for (const pad of model.pads ?? []) {
    const arr = padArrFor(pad.layer);
    padsModelMil2 += pad.areaMm2 / (MIL_TO_MM * MIL_TO_MM);
    const halfW = pad.width / 2;
    const halfH = pad.height / 2;
    if (pad.shape === 'CIRCLE') {
      fillCircle(pad.x, pad.y, halfW, arr, cellOf, cellAreaMil2, stepMil);
    } else if (pad.shape === 'OVAL' || pad.shape === 'ELLIPSE') {
      fillEllipse(pad, arr, cellOf, cellAreaMil2, stepMil);
    } else {
      // 矩形焊盘：同样用"面积守恒撒点"，不整格点亮。
      // 0603 焊盘只有 0.8×0.86mm，0.2mm 网格整格点亮会虚高 20%（实测 8.45→10.16mm²）。
      fillRotatedRect(pad, arr, cellOf, cellAreaMil2, stepMil);
    }
  }

  const pourLayers = new Map<number, Float64Array>();
  const pourArrFor = (layer: number): Float64Array => {
    let a = pourLayers.get(layer);
    if (!a) {
      a = new Float64Array(nx * ny);
      pourLayers.set(layer, a);
    }
    return a;
  };
  let poursModelMil2 = 0;

  for (const pour of model.pours) {
    const arr = pourArrFor(pour.layer);
    for (const f of pour.fills) {
      const subpaths = f.path.filter((s) => Array.isArray(s));
      if (f.strokeWidth > 0 && !f.fill) {
        for (const sub of subpaths) {
          const pts = decodeSubpath(sub);
          for (let k = 1; k < pts.length; k++) {
            const segLen = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
            poursModelMil2 += segLen * f.strokeWidth;
            rasterizeStroke(
              pts[k - 1],
              pts[k],
              f.strokeWidth,
              arr,
              cellOf,
              cellAreaMil2,
              stepMil,
            );
          }
        }
        continue;
      }
      poursModelMil2 += evenOddArea(f.path);
      const rings = subpaths
        .map((s) => decodeSubpath(s))
        .filter((r) => r.length >= 3);
      const ringAreas = rings.map((r) => ringArea(r));
      // 每段先画到临时层：外轮廓整块填、孔洞再挖掉，最后并回（取 max）。
      // 只填外轮廓不挖孔，会把避让孔也当成铜，实测就是这 0.45mm² 的差。
      const tmp = new Float64Array(nx * ny);
      for (let ri = 0; ri < rings.length; ri++) {
        let depth = 0;
        for (let rj = 0; rj < rings.length; rj++) {
          if (ri === rj) continue;
          if (ringAreas[rj] > ringAreas[ri] && pointInRing(rings[ri][0], rings[rj])) depth++;
        }
        if (depth % 2 === 0) fillPolygon(rings[ri], tmp, nx, ny, originX, originY, stepMil);
        else clearPolygon(rings[ri], tmp, nx, ny, originX, originY, stepMil);
      }
      for (let i = 0; i < tmp.length; i++) if (tmp[i] > arr[i]) arr[i] = tmp[i];
    }
  }

  let poursRasterMil2 = 0;
  for (const [layer, parr] of pourLayers) {
    const arr = arrFor(layer);
    for (let i = 0; i < parr.length; i++) {
      poursRasterMil2 += parr[i];
      if (parr[i] > arr[i]) arr[i] = parr[i];
    }
  }

  let padsRasterMil2 = 0;
  for (const [layer, parr] of padLayers) {
    const arr = arrFor(layer);
    for (let i = 0; i < parr.length; i++) {
      padsRasterMil2 += parr[i];
      if (parr[i] > arr[i]) arr[i] = parr[i];
    }
  }

  const out = new Map<number, LayerRaster>();
  for (const [layer, arr] of layers) {
    let sum = 0;
    let cellsWithCopper = 0;
    for (let i = 0; i < arr.length; i++) {
      // 故意不夹到 1：格内铜占比可以 >1，语义是「等效几层满铜」。
      // 线宽大于格宽时（细网格下很常见）真实截面就是 1 格放不下，
      // 夹掉就会把铜面积和面内导热一起算丢（0.1mm 网格会丢掉一半）。
      sum += arr[i];
      if (arr[i] > 0) cellsWithCopper++;
    }
    out.set(layer, {
      coverage: arr,
      coveredAreaMm2: sum * cellAreaMm2,
      cellsWithCopper,
    });
  }

  if (model.pours.length === 0) {
    warnings.push('工程里没有实铺铜结果（POURED），铜面积只包含走线');
  }

  const mil2ToMm2 = MIL_TO_MM * MIL_TO_MM;
  const linesModelMm2 = linesModelMil2 * mil2ToMm2;
  const poursModelMm2 = poursModelMil2 * mil2ToMm2;
  const padsModelMm2 = padsModelMil2 * mil2ToMm2;
  // 并集面积：coverage 是"等效满铜层数"，要乘格面积才是面积
  let unionCoverageSum = 0;
  for (const arr of layers.values()) for (let i = 0; i < arr.length; i++) unionCoverageSum += arr[i];
  const unionMm2 = unionCoverageSum * cellAreaMil2 * mil2ToMm2;

  return {
    stepMm,
    nx,
    ny,
    originX,
    originY,
    layers: out,
    accounting: {
      linesModelMm2,
      poursModelMm2,
      poursRasterMm2: poursRasterMil2 * cellAreaMil2 * mil2ToMm2,
      padsModelMm2,
      padsRasterMm2: padsRasterMil2 * cellAreaMil2 * mil2ToMm2,
      overlapMm2: Math.max(0, linesModelMm2 + poursModelMm2 + padsModelMm2 - unionMm2),
    },
    warnings,
  };
}

function rasterizeStroke(
  a: Point,
  b: Point,
  widthMil: number,
  arr: Float64Array,
  cellOf: (x: number, y: number) => number | null,
  cellAreaMil2: number,
  stepMil: number,
): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len <= 0 || widthMil <= 0) return;
  const steps = Math.max(1, Math.ceil(len / (stepMil / 4)));
  const pieceArea = (len / steps) * widthMil;
  for (let s = 0; s < steps; s++) {
    const f = (s + 0.5) / steps;
    const idx = cellOf(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f);
    if (idx == null) continue;
    arr[idx] += pieceArea / cellAreaMil2;
  }
}

function clearPolygon(
  ring: Point[],
  arr: Float64Array,
  nx: number,
  ny: number,
  originX: number,
  originY: number,
  stepMil: number,
): void {
  const b = ringBBox(ring);
  const i0 = Math.max(0, Math.floor((b.minX - originX) / stepMil));
  const i1 = Math.min(nx - 1, Math.ceil((b.maxX - originX) / stepMil));
  const j0 = Math.max(0, Math.floor((b.minY - originY) / stepMil));
  const j1 = Math.min(ny - 1, Math.ceil((b.maxY - originY) / stepMil));
  for (let j = j0; j <= j1; j++) {
    const yc = originY + (j + 0.5) * stepMil;
    for (let i = i0; i <= i1; i++) {
      const xc = originX + (i + 0.5) * stepMil;
      if (pointInRing([xc, yc], ring)) arr[j * nx + i] = 0;
    }
  }
}

function fillCircle(
  cx: number,
  cy: number,
  radius: number,
  arr: Float64Array,
  cellOf: (x: number, y: number) => number | null,
  cellAreaMil2: number,
  stepMil: number,
): void {
  const area = Math.PI * radius * radius;
  const steps = Math.max(1, Math.ceil(radius / (stepMil / 4)));
  // 沿同心环均匀撒点，每点代表 area/steps 的铜，比逐格判内外更省事也更稳
  for (let s = 0; s < steps; s++) {
    const rr = radius * Math.sqrt((s + 0.5) / steps);
    const nSeg = Math.max(8, Math.ceil((2 * Math.PI * rr) / (stepMil / 2)));
    for (let k = 0; k < nSeg; k++) {
      const a = (2 * Math.PI * k) / nSeg;
      const idx = cellOf(cx + rr * Math.cos(a), cy + rr * Math.sin(a));
      if (idx == null) continue;
      arr[idx] += area / (steps * nSeg) / cellAreaMil2;
    }
  }
}

function fillEllipse(
  pad: { x: number; y: number; width: number; height: number; angle: number },
  arr: Float64Array,
  cellOf: (x: number, y: number) => number | null,
  cellAreaMil2: number,
  stepMil: number,
): void {
  const a = pad.width / 2;
  const b = pad.height / 2;
  const area = Math.PI * a * b;
  const r = (pad.angle * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const steps = Math.max(4, Math.ceil(Math.max(a, b) / (stepMil / 4)));
  for (let i = 0; i < steps; i++) {
    const fr = Math.sqrt((i + 0.5) / steps);
    const nSeg = Math.max(8, Math.ceil((2 * Math.PI * fr * Math.max(a, b)) / (stepMil / 2)));
    for (let k = 0; k < nSeg; k++) {
      const t = (2 * Math.PI * k) / nSeg;
      const lx = fr * a * Math.cos(t);
      const ly = fr * b * Math.sin(t);
      const idx = cellOf(pad.x + lx * c - ly * s, pad.y + lx * s + ly * c);
      if (idx == null) continue;
      arr[idx] += area / (steps * nSeg) / cellAreaMil2;
    }
  }
}

function fillRotatedRect(
  pad: { x: number; y: number; width: number; height: number; angle: number },
  arr: Float64Array,
  cellOf: (x: number, y: number) => number | null,
  cellAreaMil2: number,
  stepMil: number,
): void {
  const w = pad.width;
  const h = pad.height;
  const area = w * h;
  const nxS = Math.max(1, Math.ceil(w / (stepMil / 2)));
  const nyS = Math.max(1, Math.ceil(h / (stepMil / 2)));
  const total = nxS * nyS;
  const r = (pad.angle * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  for (let j = 0; j < nyS; j++) {
    const ly = -h / 2 + ((j + 0.5) / nyS) * h;
    for (let i = 0; i < nxS; i++) {
      const lx = -w / 2 + ((i + 0.5) / nxS) * w;
      const idx = cellOf(pad.x + lx * c - ly * s, pad.y + lx * s + ly * c);
      if (idx == null) continue;
      arr[idx] += area / total / cellAreaMil2;
    }
  }
}

function fillPolygon(
  ring: Point[],
  arr: Float64Array,
  nx: number,
  ny: number,
  originX: number,
  originY: number,
  stepMil: number,
): void {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of ring) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const j0 = Math.max(0, Math.floor((minY - originY) / stepMil));
  const j1 = Math.min(ny - 1, Math.ceil((maxY - originY) / stepMil));

  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const yc = originY + (j + 0.5) * stepMil;
    xs.length = 0;

    for (let k = 0; k < ring.length; k++) {
      const [x1, y1] = ring[k];
      const [x2, y2] = ring[(k + 1) % ring.length];
      if (y1 === y2) continue;
      if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) {
        xs.push(x1 + ((yc - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);

    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = xs[k];
      const xb = xs[k + 1];
      const i0 = Math.max(0, Math.floor((xa - originX) / stepMil));
      const i1 = Math.min(nx - 1, Math.floor((xb - originX) / stepMil));
      for (let i = i0; i <= i1; i++) arr[j * nx + i] = 1;
    }
  }
}
