/**
 * 把工程里的 COMPONENT 位姿 + 焊盘外形，翻译成"这颗器件长什么样"。
 *
 * 只做两件事：
 * 1. 在**器件本地坐标系**里量出引脚包络（宽 × 深），而不是用焊盘面积硬猜；
 * 2. 按封装名 + 引脚数判一个外形类别（贴片阻容 / SOIC / QFP / 电解 / 排针 / 连接器 …），
 *    渲染端照着类别摆几何。工程文件里没有 3D 模型，也没有器件高度，
 *    所以外形是"按封装族画的标准件"，尺寸是量出来的，形状是分类出来的——这一条写进验收表。
 */
import { MIL_TO_MM } from '../geom/path.js';
import type { PcbModel } from '../parse/pcb.js';

export type PartKind =
  | 'chip'
  | 'led'
  | 'sot'
  | 'soic'
  | 'qfn'
  | 'qfp'
  | 'electrolytic'
  | 'crystal'
  | 'header'
  | 'connector'
  | 'switch'
  | 'module'
  | 'round';

export interface PartBox {
  /** 器件中心（板坐标 mm） */
  xMm: number;
  yMm: number;
  /** 旋转角（度），与 COMPONENT.angle 同向 */
  angle: number;
  name: string;
  kind: PartKind;
  /** 本地坐标下的引脚包络：w 沿引脚排布方向，h 垂直于它 */
  wMm: number;
  hMm: number;
  /** 包络中心相对器件原点的本地偏移（器件原点不一定在几何中心） */
  oxMm: number;
  ozMm: number;
  /** 器件高度（mm）：按封装族给的常见值，纯示意 */
  heightMm: number;
  pads: number;
  powerW: number;
}

const DEG = Math.PI / 180;

/**
 * 与渲染端完全一致的一步：器件组绕 Y 转 −angle，本地 (lx, lz) 落到板面 (dx, dz)。
 * 这里做它的逆变换，把焊盘角点搬进本地坐标。
 */
function toLocal(dx: number, dz: number, angle: number): [number, number] {
  const t = -angle * DEG;
  const c = Math.cos(t), s = Math.sin(t);
  return [dx * c - dz * s, dx * s + dz * c];
}

export function classify(name: string, pads: number): PartKind {
  const n = name.toLowerCase();
  if (/electrolytic|cap_?al|alum|\bcp_|钽|铝电解/.test(n)) return 'electrolytic';
  if (/buzzer|speaker|蜂鸣|喇叭/.test(n)) return 'round';
  if (/crystal|xtal|osc|晶振/.test(n)) return 'crystal';
  if (/usb|hdmi|rj45|type-?c|micro|dc-?jack|端子|接线|socket|conn|header|排针|排母|fpc/.test(n)) {
    return /header|排针|排母/.test(n) || pads > 8 ? 'header' : 'connector';
  }
  if (/\bled\b|发光/.test(n)) return 'led';
  if (/qfn|dfn/.test(n)) return 'qfn';
  if (/qfp|lqfp|tqfp/.test(n)) return 'qfp';
  if (/bga/.test(n)) return 'qfp';
  if (/soic|sop|tssop|ssop|msop/.test(n)) return 'soic';
  if (/sot|sc-?70|smd-?3/.test(n)) return 'sot';
  if (/sw|button|tact|按键|开关/.test(n)) return 'switch';
  if (/module|shield|esp|屏蔽|模组/.test(n)) return 'module';
  return 'chip';
}

/** 高度（mm）：工程文件里没有，按封装族给一个常见值，纯示意 */
export function nominalHeightMm(kind: PartKind, w: number, h: number): number {
  const small = Math.min(w, h);
  switch (kind) {
    case 'chip':
      return small > 2.2 ? 0.9 : small > 1.2 ? 0.55 : 0.4;
    case 'led':
      return 0.6;
    case 'sot':
      return 1.0;
    case 'soic':
      return 1.5;
    case 'qfn':
      return 0.85;
    case 'qfp':
      return 1.4;
    case 'crystal':
      return 0.9;
    case 'switch':
      return 1.6;
    case 'header':
      return 2.5;
    case 'connector':
      return Math.max(3, small * 0.9);
    case 'module':
      return 2.2;
    case 'electrolytic':
      return Math.max(4, small * 1.25);
    case 'round':
      return Math.max(3, small * 1.1);
  }
}

export function describeParts(
  model: PcbModel,
  powerByRef: Map<string, number>,
): PartBox[] {
  const byComp = new Map<string, typeof model.pads>();
  for (const p of model.pads) {
    const list = byComp.get(p.componentId);
    if (list) list.push(p);
    else byComp.set(p.componentId, [p]);
  }

  const out: PartBox[] = [];
  for (const c of model.components) {
    const pads = byComp.get(c.id) ?? [];
    const cx = c.xMil * MIL_TO_MM;
    const cy = c.yMil * MIL_TO_MM;

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pads) {
      const px = p.x * MIL_TO_MM, py = p.y * MIL_TO_MM;
      const pw = p.width * MIL_TO_MM, ph = p.height * MIL_TO_MM;
      const t = p.angle * DEG;
      const ct = Math.cos(t), st = Math.sin(t);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const ox = (sx * pw) / 2, oy = (sy * ph) / 2;
        const dx = px + ox * ct - oy * st - cx;
        const dz = py + ox * st + oy * ct - cy;
        const [lx, lz] = toLocal(dx, dz, c.angle);
        if (lx < minX) minX = lx;
        if (lx > maxX) maxX = lx;
        if (lz < minZ) minZ = lz;
        if (lz > maxZ) maxZ = lz;
      }
    }

    // 没有焊盘的器件（例如只放了丝印/安装孔）按 1.5mm 见方的占位
    let w = maxX - minX;
    let h = maxZ - minZ;
    if (!isFinite(w) || w <= 0) { w = 1.5; h = 1.5; }

    const kind = classify(c.deviceName ?? '', pads.length);
    out.push({
      heightMm: Number(nominalHeightMm(kind, w, h).toFixed(2)),
      xMm: cx,
      yMm: cy,
      oxMm: Number(((minX + maxX) / 2).toFixed(3)),
      ozMm: Number(((minZ + maxZ) / 2).toFixed(3)),
      angle: c.angle,
      name: c.deviceName ?? '',
      kind,
      wMm: Number(w.toFixed(3)),
      hMm: Number(h.toFixed(3)),
      pads: pads.length,
      powerW: powerByRef.get(c.id) ?? 0,
    });
  }
  return out;
}
