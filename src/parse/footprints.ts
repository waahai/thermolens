/**
 * 焊盘落地：把封装里的 PAD 按器件位姿变换到板上。
 *
 * 为什么非要这一步：热从芯片出来，第一站是焊盘。焊盘不进栅格，
 * 热源就悬在 FR4 上，热点会尖锐到失真（示例板实测峰值直接从 ~60℃ 飙到 240℃）。
 *
 * 链路是三段，每段都在文件里：
 *   COMPONENT.attrs.DeviceName(JSON).uuid → DEVICE 文档的 uuid
 *   DEVICE.META.attributes.Footprint      → FOOTPRINT 文档的 uuid
 *   FOOTPRINT 里的 PAD.centerX/centerY    → 局部坐标（mil）
 *
 * 唯一没有文档保证的是**旋转方向与 Y 轴朝向**（EDA 用的是屏幕坐标），
 * 所以这里不猜：拿四种候选约定分别变换，用"焊盘中心到最近走线端点的距离"
 * 打分，取最小者，并把分数写进日志。分数大就告警，说明这块板按此约定对不上。
 */
import type { Doc } from './docs.js';
import type { ComponentInfo, LinePrim, PadPrim } from './pcb.js';

export interface PadResolveResult {
  pads: PadPrim[];
  /** 选中的旋转约定说明，写进 warnings 让用户能复核 */
  notes: string[];
}

interface RawPad {
  layerId: number;
  cx: number;
  cy: number;
  angle: number;
  w: number;
  h: number;
  shape: string;
  radius: number;
}

type Conv = { name: string; rot: (deg: number) => (x: number, y: number) => [number, number] };

const MIL2MM2 = 0.0254 * 0.0254;

/** 四种候选：(屏幕坐标顺时针 / 数学坐标逆时针) × (Y 向上 / 向下) */
function conventions(): Conv[] {
  const mk = (sign: number, yFlip: boolean): ((deg: number) => (x: number, y: number) => [number, number]) => {
    return (deg) => {
      const r = (deg * Math.PI) / 180;
      const c = Math.cos(r);
      const s = Math.sin(r) * sign;
      return (x, y) => {
        const yy = yFlip ? -y : y;
        const xr = x * c - yy * s;
        const yr = x * s + yy * c;
        return [xr, yFlip ? -yr : yr];
      };
    };
  };
  return [
    { name: '顺时针·Y向下', rot: mk(1, true) },
    { name: '顺时针·Y向上', rot: mk(1, false) },
    { name: '逆时针·Y向下', rot: mk(-1, true) },
    { name: '逆时针·Y向上', rot: mk(-1, false) },
  ];
}

export function resolveFootprintPads(
  docs: Doc[],
  components: ComponentInfo[],
  lines: LinePrim[],
): PadResolveResult {
  const notes: string[] = [];
  const byUuid = new Map<string, Doc>();
  for (const d of docs) if (d.docUuid) byUuid.set(d.docUuid, d);

  // 每个器件取出自己的焊盘原始数据（局部坐标）
  const perComp: { comp: ComponentInfo; pads: RawPad[] }[] = [];
  for (const comp of components) {
    const device = byUuid.get(comp.deviceUuid);
    if (!device) continue;
    const meta = device.records.find((r) => r.type === 'META')?.payload ?? {};
    const fpUuid = meta?.attributes?.Footprint;
    if (!fpUuid) continue;
    const fp = byUuid.get(String(fpUuid));
    if (!fp) continue;
    const pads: RawPad[] = [];
    for (const r of fp.records) {
      if (r.type !== 'PAD') continue;
      const p = r.payload ?? {};
      const dp = p.defaultPad ?? {};
      const shape = String(dp.padType ?? 'RECT');
      const w = Number(dp.width ?? 0);
      const h = Number(dp.height ?? 0);
      if (!(w > 0) || !(h > 0)) continue;
      pads.push({
        layerId: Number(p.layerId ?? comp.layerId),
        cx: Number(p.centerX ?? 0),
        cy: Number(p.centerY ?? 0),
        angle: Number(p.relativeAngle ?? 0),
        w,
        h,
        shape,
        radius: Number(dp.radius ?? 0),
      });
    }
    if (pads.length) perComp.push({ comp, pads });
  }

  if (perComp.length === 0) {
    if (components.length) {
      notes.push('器件都找到了，但封装里读不到 PAD —— 焊盘没进栅格，热源按等效面积摊');
    }
    return { pads: [], notes };
  }

  // 端点集合用于打分（走线端点通常压在焊盘上）
  const ends: [number, number][] = [];
  for (const ln of lines) {
    ends.push([ln.x0, ln.y0], [ln.x1, ln.y1]);
  }
  const nearestEnd = (x: number, y: number): number => {
    let best = Infinity;
    for (const [ex, ey] of ends) {
      const d = Math.hypot(ex - x, ey - y);
      if (d < best) best = d;
    }
    return best;
  };

  let best: { conv: Conv; score: number } | null = null;
  for (const conv of conventions()) {
    let sum = 0;
    let cnt = 0;
    for (const { comp, pads } of perComp) {
      const rot = conv.rot(comp.angle);
      for (const pad of pads) {
        const [dx, dy] = rot(pad.cx, pad.cy);
        const x = comp.xMil + dx;
        const y = comp.yMil + dy;
        const d = nearestEnd(x, y);
        if (Number.isFinite(d)) {
          sum += d;
          cnt++;
        }
      }
    }
    if (cnt === 0) continue;
    const score = sum / cnt;
    if (!best || score < best.score) best = { conv, score };
  }

  const conv = best?.conv ?? conventions()[0];
  if (best) {
    notes.push(
      `焊盘旋转约定取「${conv.name}」，焊盘中心到最近走线端点平均 ${best.score.toFixed(1)} mil` +
        (best.score > 20 ? '（偏大，这块板的走线可能没连到焊盘，注意核对）' : ''),
    );
  }

  const pads: PadPrim[] = [];
  for (const { comp, pads: raw } of perComp) {
    const rot = conv.rot(comp.angle);
    let compArea = 0;
    for (const pad of raw) {
      const [dx, dy] = rot(pad.cx, pad.cy);
      const areaMil2 = padAreaMil2(pad);
      compArea += areaMil2 * MIL2MM2;
      pads.push({
        componentId: comp.id,
        layer: pad.layerId,
        x: comp.xMil + dx,
        y: comp.yMil + dy,
        width: pad.w,
        height: pad.h,
        angle: comp.angle + pad.angle,
        shape: pad.shape,
        roundRadius: pad.radius,
        areaMm2: areaMil2 * MIL2MM2,
      });
    }
    comp.padAreaMm2 = compArea;
  }

  return { pads, notes };
}

function padAreaMil2(p: RawPad): number {
  if (p.shape === 'CIRCLE') return Math.PI * (p.w / 2) * (p.h / 2);
  if (p.shape === 'OVAL' || p.shape === 'ELLIPSE') {
    // 圆角矩形近似：中间矩形 + 两端半圆
    const r = Math.min(p.w, p.h) / 2;
    return p.w * p.h - (4 - Math.PI) * r * r;
  }
  return p.w * p.h;
}
