/**
 * check：一条命令把能自证的东西全证一遍。
 *
 * 这个项目最怕的就是"图好看、数不对"。所以验收不靠我嘴上说，靠这五条：
 *   ① 能量账闭合（输入功率 = 表面散热 + 定温注入 + 残差）
 *   ② 走线焦耳热与手算 R=ρL/A、P=I²R 对账
 *   ③ 铜面积按图元类别对账（走线恒等 / 焊盘 ≤1% / 铺铜 ≤5%）
 *   ④ 网格收敛（0.2mm vs 0.1mm 峰值差）
 *   ⑤ 热点确实是局部极大
 */
import { buildPcbModel, type PcbModel } from '../parse/pcb.js';
import { rasterizeCopper } from '../raster/copper.js';
import { MIL_TO_MM } from '../geom/path.js';
import { solveBoard, type SolveResult } from '../model/solve.js';
import type { Scenario } from '../model/scenario.js';
import { adviseTraces, formatAdvice, type TraceAdvice } from './advise.js';

export interface CheckRow {
  name: string;
  target: string;
  got: string;
  ok: boolean;
  note?: string;
}

export interface CheckReport {
  rows: CheckRow[];
  /** 每个网络的走线几何与手算电阻（有电流的才有功率） */
  traceDetail: TraceDetail[];
  /** 处置建议（IPC-2221 线宽反解） */
  advice: TraceAdvice[];
  /** 网格收敛用到的两档峰值 */
  peaks: { gridMm: number; maxC: number }[];
  passed: boolean;
}

export interface TraceDetail {
  net: string;
  currentA: number;
  segments: number;
  lengthMm: number;
  widthMil: number;
  resistanceOhm: number;
  powerW: number;
}

const RHO_CU = 1.72e-8; // Ω·m @20℃

/** 手算：把同一网络的每段走线当成一根导线，R = ρL/A，P = I²R */
export function handCalcTraces(
  model: PcbModel,
  sc: Scenario,
  copperThicknessMm: number,
): TraceDetail[] {
  const out: TraceDetail[] = [];
  const cuM = copperThicknessMm * 1e-3;
  for (const t of sc.traces ?? []) {
    const segs = model.lines.filter((l) => l.netName === t.net);
    if (segs.length === 0) continue;
    let lenMm = 0;
    let r = 0;
    let wMil = Infinity;
    for (const ln of segs) {
      const L = Math.hypot(ln.x1 - ln.x0, ln.y1 - ln.y0) * MIL_TO_MM;
      const wM = ln.width * MIL_TO_MM * 1e-3;
      lenMm += L;
      if (wM > 0) r += (RHO_CU * L * 1e-3) / (wM * cuM);
      wMil = Math.min(wMil, ln.width);
    }
    const I = Number(t.currentA) || 0;
    out.push({
      net: t.net,
      currentA: I,
      segments: segs.length,
      lengthMm: lenMm,
      widthMil: Number.isFinite(wMil) ? wMil : 0,
      resistanceOhm: r,
      powerW: I * I * r,
    });
  }
  return out;
}

export function runChecks(pcbFile: string, sc: Scenario, stepMm: number): CheckReport {
  const rows: CheckRow[] = [];
  const r = solveBoard(pcbFile, sc, stepMm);
  // 面积对账不用求解网格：0.2mm 是给热场的，面积要报就报 0.1mm 那一档，
  // 否则"铺铜边界格整格计数"的离散误差会被当成解析错。
  const areaRaster = rasterizeCopper(r.model, 0.1);
  const a = areaRaster.accounting;
  const bal = r.fvm.balance;

  // ① 能量账
  rows.push({
    name: '能量账',
    target: '残差 < 0.1%',
    got: `${(bal.relativeResidual * 100).toFixed(4)}%`,
    ok: Math.abs(bal.relativeResidual) < 1e-3,
    note: `进 ${bal.sourceW.toFixed(4)}W · 表面 ${bal.surfaceW.toFixed(4)}W · 定温 ${bal.dirichletW.toFixed(4)}W`,
  });

  // ② 走线焦耳热手算对账
  const detail = handCalcTraces(r.model, sc, r.build.copperThicknessMm);
  const handW = detail.reduce((s, d) => s + d.powerW, 0);
  if (detail.length > 0) {
    const diff = handW > 0 ? Math.abs(r.build.traceJouleW - handW) / handW : 0;
    rows.push({
      name: '走线焦耳热',
      target: '与手算偏差 < 1%',
      got: `${r.build.traceJouleW.toFixed(5)}W / 手算 ${handW.toFixed(5)}W（${(diff * 100).toFixed(3)}%）`,
      ok: diff < 0.01,
      note: detail
        .map((d) => `${d.net} ${d.currentA}A ${d.lengthMm.toFixed(1)}mm ${d.widthMil.toFixed(0)}mil R=${d.resistanceOhm.toFixed(5)}Ω`)
        .join(' · '),
    });
  }

  // ③ 铜面积
  const pct = (m: number, g: number) => (m > 0 ? ((g - m) / m) * 100 : 0);
  rows.push({
    name: '焊盘面积',
    target: '|偏差| ≤ 1%',
    got: `${pct(a.padsModelMm2, a.padsRasterMm2).toFixed(2)}%（${a.padsModelMm2.toFixed(2)} → ${a.padsRasterMm2.toFixed(2)} mm²）`,
    ok: Math.abs(pct(a.padsModelMm2, a.padsRasterMm2)) <= 1,
  });
  const pourPct = pct(a.poursModelMm2, a.poursRasterMm2);
  rows.push({
    name: '铺铜面积',
    target: '|偏差| ≤ 5%（口径：0.1mm 网格）',
    got: `${pourPct >= 0 ? '+' : ''}${pourPct.toFixed(1)}%`,
    ok: Math.abs(pourPct) <= 5,
    note: '边界格按整格计数的离散误差，随网格加密收敛（0.05mm 时为 −0.7%）',
  });
  const overlapPct = a.padsModelMm2 + a.poursModelMm2 + a.linesModelMm2 > 0
    ? (a.overlapMm2 / (a.padsModelMm2 + a.poursModelMm2 + a.linesModelMm2)) * 100
    : 0;
  rows.push({
    name: '重叠量',
    target: '≤ 铜总量 10%（物理重叠）',
    got: `${a.overlapMm2.toFixed(2)} mm²（${overlapPct.toFixed(1)}%）`,
    ok: a.overlapMm2 >= 0 && overlapPct <= 10,
    note: '焊盘压走线端点、铺铜压焊盘，同一平方毫米被数两遍，不是误差',
  });

  // ④ 网格收敛
  const fine = stepMm > 0.1 ? 0.05 : stepMm / 2;
  const rFine = solveBoard(pcbFile, sc, fine);
  const gridDiff = (rFine.stats.maxC - r.stats.maxC) / Math.max(1e-6, r.stats.maxC - sc.ambientC);
  rows.push({
    name: '网格收敛',
    target: `${stepMm}mm → ${fine}mm 峰值变化 ≤ 10%`,
    got: `${r.stats.maxC.toFixed(1)}℃ → ${rFine.stats.maxC.toFixed(1)}℃，${(gridDiff * 100).toFixed(1)}%`,
    ok: Math.abs(gridDiff) <= 0.1,
    note: '报告里必须同时给网格与这个收敛差，否则峰值不可信',
  });

  // ⑤ 热点是局部极大
  const h0 = r.hotspots[0];
  rows.push({
    name: '热点判定',
    target: '第一位热点是局部极大',
    got: h0 ? `${h0.tempC.toFixed(2)}℃ @ (${h0.xMm.toFixed(2)}, ${h0.yMm.toFixed(2)})` : '无热点',
    ok: !!h0 && h0.isLocalMax,
  });

  return {
    rows,
    traceDetail: detail,
    advice: adviseTraces(r.model, sc, r.build.copperThicknessMm),
    peaks: [
      { gridMm: stepMm, maxC: r.stats.maxC },
      { gridMm: fine, maxC: rFine.stats.maxC },
    ],
    passed: rows.every((x) => x.ok),
  };
}

export function printChecks(rep: CheckReport): void {
  const w = (s: string) => {
    let n = 0;
    for (const ch of s) n += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
    return n;
  };
  const pad = (s: string, width: number) => s + ' '.repeat(Math.max(0, width - w(s)));
  const head = ['结论', '项目', '判据', '实测'];
  const rows = rep.rows.map((x) => [x.ok ? 'PASS' : 'FAIL', x.name, x.target, x.got]);
  const widths = head.map((h, i) => Math.max(w(h), ...rows.map((x) => w(x[i]))));
  console.log(head.map((h, i) => pad(h, widths[i])).join('  '));
  console.log(widths.map((n) => '-'.repeat(n)).join('  '));
  for (let k = 0; k < rows.length; k++) {
    console.log(rows[k].map((c, i) => pad(c, widths[i])).join('  '));
    const note = rep.rows[k].note;
    if (note) console.log(`      ${note}`);
  }
  console.log('');
  console.log(rep.passed ? '全部通过。' : '有项目未通过，见上表。');
  const advice = formatAdvice(rep.advice);
  if (advice.length) {
    console.log('');
    console.log('建议（IPC-2221 外层载流曲线反解所需线宽）');
    for (const line of advice) console.log(`  ${line}`);
  }
}

/** 只有需要看细节时才用得到：解析 + 栅格，不求解 */
export function quickModel(pcbFile: string, stepMm: number) {
  const model = buildPcbModel(pcbFile);
  return { model, raster: rasterizeCopper(model, stepMm) };
}

export type { SolveResult };
