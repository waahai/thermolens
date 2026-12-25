/**
 * v1.0 · 散热过孔 what-if：不该加、加了没用、加了有用来多少度
 *
 * 这里刻意**不**给"加了 N 个过孔峰值降到 X℃"这类精确预测。原因是模型本身：
 * 过孔的作用只有一条——把顶层的热送到另一面去散。它到底有多大用，取决于
 *   (1) 那一面有没有铜可以铺开（没有铜，过孔等于把热倒进保温棉里）；
 *   (2) 面外温差本身有多大（如果面外温差只有 1K，过孔最多也只能救 1K）。
 *
 * 所以这里给的是**上界**，而且这个上界被"实测出来的模型不确定度"卡住：
 * 同一工况用 lumped 与 series 两种面外口径各解一次，两者之差就是面外热阻
 * 最多能贡献多少温度——过孔再强也只能把这部分消掉，不会更多。
 *
 * 三类结论：
 *   no-bottom-copper  对侧没有铜（覆盖 < 1%）→ 先铺铜，过孔无意义
 *   negligible        面外上界 < 0.5K → 不值得为它改板
 *   worth-it          对侧有铜且上界 ≥ 0.5K → 给"加几个、最多降多少"
 */
import { solveBoard, type Hotspot, type SolveResult } from '../model/solve.js';
import type { PcbModel } from '../parse/pcb.js';
import type { Scenario } from '../model/scenario.js';
import { MIL_TO_MM } from '../geom/path.js';

export interface ViaOptions {
  /** 每个热点放几个过孔 */
  count: number;
  /** 过孔钻孔直径（mm），按整孔铜填满算（实际电镀铜壁更薄，收益只会更小） */
  drillMm: number;
  /** 看前几个热点 */
  topN: number;
}

export interface ViaRow {
  rank: number;
  tempLumpedC: number;
  tempSeriesC: number;
  /** 面外热阻最多能贡献的温度（series − lumped），即过孔收益上界 */
  capK: number;
  /** 热点所在格的对侧铜覆盖（等效满铜层数，0 表示没铜） */
  farSideCoverage: number;
  /** 过孔把面外热阻并联掉的比例 0~1 */
  bypassFraction: number;
  /** 上界 × 并联比例，单位 K */
  recoverableK: number;
  verdict: 'no-bottom-copper' | 'negligible' | 'worth-it';
  reason: string;
}

export interface ViaReport {
  board: string;
  gridMm: number;
  scenario: string;
  via: { count: number; drillMm: number; singleViaAreaMm2: number };
  farSideLayer: string;
  rows: ViaRow[];
  /** 全板可期的最大降幅 */
  bestRecoverableK: number;
  notes: string[];
}

const K_CU = 390; // W/(m·K)
const K_FR4 = 0.3;

export function analyzeVias(
  pcbFile: string,
  sc: Scenario,
  gridMm: number,
  opt: ViaOptions,
): ViaReport {
  const lumped = solveBoard(pcbFile, { ...sc, throughThickness: 'lumped' }, gridMm);
  const series = solveBoard(pcbFile, { ...sc, throughThickness: 'series' }, gridMm);

  const raster = lumped.raster;
  const tBoardMm = lumped.build.boardThicknessMm;
  const cellAreaM2 = (gridMm * 1e-3) ** 2;
  const singleViaAreaMm2 = Math.PI * (opt.drillMm / 2) ** 2;

  // 方向：器件在顶层 → 发热面是 TOP，对侧看 BOTTOM
  const farLayer = farSideLayerOf(lumped.model);
  const farCov = raster.layers.get(farLayer.code)?.coverage;
  const farCoverageExists = !!farCov && farCov.some((v) => v > 0);

  const rZetaM2KPerW = (tBoardMm * 1e-3) / K_FR4; // 整板厚 FR4 的面外热阻
  const viaConductanceWPerK = (K_CU * singleViaAreaMm2 * 1e-6) / (tBoardMm * 1e-3);
  const rZetaVia = viaConductanceWPerK > 0 ? cellAreaM2 / (opt.count * viaConductanceWPerK) : Infinity;
  const bypassFraction = Math.min(1, rZetaVia / rZetaM2KPerW);

  const notes: string[] = [
    `方向：按"器件在顶层、热往 ${farLayer.type} 走"算`,
    `口径：上界 = series − lumped 在同一个热点的温度差（面外热阻最多能贡献多少），再乘过孔并联掉的比例 ${(bypassFraction * 100).toFixed(0)}%`,
    `单个过孔 ${opt.drillMm}mm 按整孔铜填满算（k=${K_CU} W/(m·K)，板厚 ${tBoardMm.toFixed(2)}mm）→ ${viaConductanceWPerK.toFixed(4)} W/K；实际电镀铜壁更薄，收益只会更小`,
    `面外热阻 R''=${(rZetaM2KPerW * 1e3).toFixed(2)}e-3 K·m²/W（整板厚 FR4，${(tBoardMm / K_FR4).toFixed(3)} mm/(W/(m·K))）`,
    '这是"最多能降多少"，不是"会降多少"——对侧铜的铺设形状、散热器与风道都会改变实际值',
  ];
  if (!farCoverageExists) {
    notes.push(`对侧（${farLayer.type} · ${farLayer.name}）整层没有铜：过孔只能把热送到没有铜的介质面，散热面积不会增加`);
  }

  const rows: ViaRow[] = [];
  for (const h of series.hotspots.slice(0, opt.topN)) {
    const lh = sameHotspot(lumped.hotspots, h);
    const capK = Math.max(0, h.tempC - (lh?.tempC ?? h.tempC));
    const idx = cellIndexAt(raster, h.xMm, h.yMm);
    const cov = idx != null && farCov ? farCov[idx] : 0;

    const verdict = decideVerdict(cov, capK);
    let reason: string;
    if (verdict === 'no-bottom-copper') {
      reason = farCoverageExists
        ? `${farLayer.name} 在这格的铜覆盖 ${(cov * 100).toFixed(1)}%（等效满铜层数）——热送过去散不掉，先补铺铜`
        : `对侧（${farLayer.name}）整层没有铜，过孔无处着陆——先补对侧铺铜`;
    } else if (verdict === 'negligible') {
      reason = `面外温差上界只有 ${capK.toFixed(2)}K，过孔最多也就省这么多`;
    } else {
      reason = `对侧有铜（${(cov * 100).toFixed(0)}%），面外上界 ${capK.toFixed(2)}K，过孔并联掉 ${fmtPct(bypassFraction)}`;
    }

    rows.push({
      rank: h.rank,
      tempLumpedC: round(lh?.tempC ?? h.tempC, 2),
      tempSeriesC: round(h.tempC, 2),
      capK: round(capK, 2),
      farSideCoverage: round(cov, 3),
      bypassFraction: Number(bypassFraction.toFixed(6)),
      recoverableK: round(verdict === 'no-bottom-copper' ? 0 : capK * bypassFraction, 2),
      verdict,
      reason,
    });
  }

  const bestRecoverableK = rows.reduce((m, r) => Math.max(m, r.recoverableK), 0);

  return {
    board: pcbFile,
    gridMm,
    scenario: sc.name,
    via: { count: opt.count, drillMm: opt.drillMm, singleViaAreaMm2: round(singleViaAreaMm2, 4) },
    farSideLayer: `${farLayer.type} · ${farLayer.name}`,
    rows,
    bestRecoverableK: round(bestRecoverableK, 2),
    notes,
  };
}

function farSideLayerOf(model: PcbModel): { code: number; type: string; name: string } {
  const want = model.components.length > 0 ? 'BOTTOM' : 'TOP';
  const l = model.layers.find((x) => x.type === want) ?? model.layers.find((x) => x.type === 'TOP');
  return { code: l?.code ?? 2, type: l?.type ?? 'BOTTOM', name: l?.name ?? 'Bottom Layer' };
}

function cellIndexAt(raster: SolveResult['raster'], xMm: number, yMm: number): number | null {
  const stepMil = raster.stepMm / MIL_TO_MM;
  const xMil = xMm / MIL_TO_MM;
  const yMil = yMm / MIL_TO_MM;
  const i = Math.floor((xMil - raster.originX) / stepMil);
  const j = Math.floor((yMil - raster.originY) / stepMil);
  if (i < 0 || j < 0 || i >= raster.nx || j >= raster.ny) return null;
  return j * raster.nx + i;
}

/** 两种口径的热点顺序可能微调，按坐标配对（0.5mm 内视为同一个） */
function sameHotspot(list: Hotspot[], h: Hotspot): Hotspot | undefined {
  let best: Hotspot | undefined;
  let bestD = 0.5;
  for (const x of list) {
    const d = Math.hypot(x.xMm - h.xMm, x.yMm - h.yMm);
    if (d < bestD) {
      bestD = d;
      best = x;
    }
  }
  return best ?? list.find((x) => x.rank === h.rank);
}

function round(v: number, d: number): number {
  return Number(v.toFixed(d));
}

/** 百分比显示：小于 1% 不要显示成 "0%"，那会让人以为过孔完全没用 */
export function fmtPct(v: number): string {
  const p = v * 100;
  if (p === 0) return '0%';
  if (p < 1) return `${p.toFixed(1)}%（可忽略）`;
  return `${p.toFixed(0)}%`;
}

/** 三分类判据（纯函数，方便单测）：对侧无铜 > 面外上界太小 > 值得加 */
export function decideVerdict(
  cov: number,
  capK: number,
): 'no-bottom-copper' | 'negligible' | 'worth-it' {
  if (cov < 0.01) return 'no-bottom-copper';
  if (capK < 0.5) return 'negligible';
  return 'worth-it';
}
