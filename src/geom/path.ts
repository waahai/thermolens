/**
 * .eprj3 的几何是"紧凑 token 流"，语法（来自官方格式文档 TPcbSinglePolygon）：
 *
 *   起始两点 x y，之后是「指令 + 该指令参数」的重复序列：
 *     L    x y                 直线
 *     ARC  angle x y           圆弧（angle 正为逆时针，负为顺时针，终点 x y）
 *     CARC angle x y           圆心弧
 *     C    ...                 三次贝塞尔（外轮廓读取不支持，遇到即停止）
 *   或者两种独立写法二选一：
 *     ["R", x, y, width, height, rot, cornerRadius]   矩形
 *     ["CIRCLE", cx, cy, r]                           圆
 *
 * 单位：mil（LAYER_PHYS.thickness 除外，它是 0.1mm）。
 * 圆弧按 7.5° 细分成折线，避免"取端点当弦"把圆角面积吃掉。
 */

export type Point = [number, number];

export const MIL_TO_MM = 0.0254;

/** 圆弧细分的最大步长（弧度） */
const ARC_STEP = Math.PI / 24;

function pushArc(from: Point, angleDeg: number, to: Point, out: Point[]): void {
  const theta = (angleDeg * Math.PI) / 180;
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9 || Math.abs(theta) < 1e-6) {
    out.push(to);
    return;
  }
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (from[0] + to[0]) / 2;
  const my = (from[1] + to[1]) / 2;
  const hSq = r * r - (chord / 2) * (chord / 2);
  const h = hSq > 0 ? Math.sqrt(hSq) : 0;
  // 指向圆心的垂线方向
  const ux = -dy / chord;
  const uy = dx / chord;
  const sign = theta > 0 ? 1 : -1;
  const cx = mx + ux * h * sign;
  const cy = my + uy * h * sign;
  const a0 = Math.atan2(from[1] - cy, from[0] - cx);
  const n = Math.max(2, Math.ceil(Math.abs(theta) / ARC_STEP));
  for (let k = 1; k <= n; k++) {
    const a = a0 + (theta * k) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
}

export function decodeSubpath(tokens: any[]): Point[] {
  if (!Array.isArray(tokens) || tokens.length === 0) return [];

  const first = tokens[0];
  if (typeof first === 'string') {
    const head = first.toUpperCase();
    if (head === 'R') {
      const x = Number(tokens[1]);
      const y = Number(tokens[2]);
      const w = Number(tokens[3]);
      const h = Number(tokens[4]);
      if (![x, y, w, h].every(Number.isFinite)) return [];
      return [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ];
    }
    if (head === 'CIRCLE') {
      const cx = Number(tokens[1]);
      const cy = Number(tokens[2]);
      const r = Number(tokens[3]);
      if (![cx, cy, r].every(Number.isFinite)) return [];
      const n = Math.max(12, Math.ceil((2 * Math.PI) / ARC_STEP));
      const pts: Point[] = [];
      for (let k = 0; k < n; k++) {
        const a = (2 * Math.PI * k) / n;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      return pts;
    }
  }

  const pts: Point[] = [];
  let i = 0;
  // 起始点：裸的两个数字
  if (typeof tokens[0] === 'number' && typeof tokens[1] === 'number') {
    pts.push([tokens[0], tokens[1]]);
    i = 2;
  }

  while (i < tokens.length) {
    const t = tokens[i];
    if (typeof t === 'number') {
      // 连续裸点（等价于 L）
      const y = tokens[i + 1];
      if (typeof y === 'number') {
        const prev = pts[pts.length - 1];
        const p: Point = [t, y];
        if (prev) pts.push(p);
        else pts.push(p);
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    const cmd = String(t).toUpperCase();
    const prev = pts[pts.length - 1] ?? [0, 0];

    if (cmd === 'L') {
      const x = Number(tokens[i + 1]);
      const y = Number(tokens[i + 2]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
      i += 3;
      continue;
    }
    if (cmd === 'ARC' || cmd === 'CARC') {
      const angle = Number(tokens[i + 1]);
      const x = Number(tokens[i + 2]);
      const y = Number(tokens[i + 3]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pushArc(prev, Number.isFinite(angle) ? angle : 0, [x, y], pts);
      }
      i += 4;
      continue;
    }
    if (cmd === 'C') {
      // 外轮廓不保证支持贝塞尔，按段停止，保住已解析部分
      break;
    }
    i += 1;
  }

  return pts;
}

/** 有向面积：逆时针为正、顺时针为负。 */
export function signedArea(ring: Point[]): number {
  if (ring.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2; // 坐标单位²（mil²）
}

export function polygonArea(ring: Point[]): number {
  return Math.abs(signedArea(ring));
}

/**
 * TPcbComplexPolygon 的面积。
 *
 * 文档明确区分两种读法：
 *  - 【外轮廓 + 孔洞】（BOARD/POUR/REGION）：只有第一段是外轮廓，后续是孔 → 按有向面积求和。
 *  - 【并排】（TPourFill.path / FILL / IMAGE）：每段都是独立多边形，段间没有包含关系 → 取绝对值再相加。
 */
export type PolygonMode = 'holes' | 'sideBySide';

/**
 * 奇偶规则面积：按"谁包含谁"的层数决定加减。
 * 实测坑：官方示例里 POURED 的一段 path 同时包含外轮廓（5 点，2.155mm²）
 * 和内部的避让孔（504 点，0.447mm²）。按 sideBySide 全都加起来会虚高 21%，
 * 按 holes 只认第一段又会漏掉其它独立铜块。奇偶规则两种都对。
 */
export function evenOddArea(raw: any): number {
  if (!Array.isArray(raw)) return 0;
  const rings = raw
    .filter((s: any) => Array.isArray(s))
    .map((s: any) => decodeSubpath(s))
    .filter((r: Point[]) => r.length >= 3);
  if (rings.length === 0) return 0;
  const areas = rings.map((r) => Math.abs(signedArea(r)));
  let total = 0;
  for (let i = 0; i < rings.length; i++) {
    let depth = 0;
    for (let j = 0; j < rings.length; j++) {
      if (i === j) continue;
      if (areas[j] > areas[i] && pointInRing(rings[i][0], rings[j])) depth++;
    }
    total += depth % 2 === 0 ? areas[i] : -areas[i];
  }
  return total;
}

export function ringArea(ring: Point[]): number {
  return Math.abs(signedArea(ring));
}

export function pointInRing(p: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function complexPolygonArea(raw: any, mode: PolygonMode): number {
  if (!Array.isArray(raw)) return 0;
  if (mode === 'sideBySide') {
    let total = 0;
    for (const sub of raw) {
      if (!Array.isArray(sub)) continue;
      total += Math.abs(signedArea(decodeSubpath(sub)));
    }
    return total;
  }
  if (!Array.isArray(raw) || !Array.isArray(raw[0])) return 0;
  return Math.abs(signedArea(decodeSubpath(raw[0])));
}

export function ringBBox(ring: Point[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function mil2ToMm2(v: number): number {
  return v * MIL_TO_MM * MIL_TO_MM;
}

export function milToMm(v: number): number {
  return v * MIL_TO_MM;
}
