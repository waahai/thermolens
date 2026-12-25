/**
 * advise：把温度场翻译成"下一步改哪"。
 *
 * 温度场本身只是诊断；工程师要的是处置。这里只用一条公开标准，不掺私货：
 * IPC-2221 外层走线载流曲线 I = k·ΔT^0.44·A^0.725（A 用 mil²，k=0.048 外层）。
 * 反解出「在允许温升 ΔT 下需要多宽」，再和实际线宽比。
 *
 * 它和求解器的关系是互补的：求解器给"现在多热"，IPC 曲线给"按标准该多宽"。
 */
import type { PcbModel } from '../parse/pcb.js';
import { MIL_TO_MM } from '../geom/path.js';
import type { Scenario } from '../model/scenario.js';

export interface TraceAdvice {
  net: string;
  currentA: number;
  lengthMm: number;
  /** 该网络上最窄的一段线宽（mil） */
  widthMil: number;
  resistanceOhm: number;
  powerW: number;
  /** 实际电流密度 A/mm² */
  currentDensityAmm2: number;
  /** IPC-2221 外层：温升 10℃ / 20℃ 所需线宽（mil） */
  widthFor10C: number;
  widthFor20C: number;
  verdict: 'ok' | 'tight' | 'over';
  suggestion: string;
}

const RHO_CU = 1.72e-8; // Ω·m @20℃
const K_EXTERNAL = 0.048; // IPC-2221 外层

/** IPC-2221：给定电流与允许温升，反解所需截面积（mil²）→ 线宽（mil） */
export function ipc2221WidthMil(currentA: number, deltaTC: number, copperMil: number): number {
  if (currentA <= 0 || copperMil <= 0) return 0;
  const areaMil2 = Math.pow(currentA / (K_EXTERNAL * Math.pow(deltaTC, 0.44)), 1 / 0.725);
  return areaMil2 / copperMil;
}

export function adviseTraces(
  model: PcbModel,
  sc: Scenario,
  copperThicknessMm: number,
): TraceAdvice[] {
  const cuMil = copperThicknessMm / 0.0254;
  const cuM = copperThicknessMm * 1e-3;
  const out: TraceAdvice[] = [];

  for (const t of sc.traces ?? []) {
    const segs = model.lines.filter((l) => l.netName === t.net);
    if (segs.length === 0) continue;
    const I = Number(t.currentA) || 0;
    let lenMm = 0;
    let r = 0;
    let widthMil = Infinity;
    for (const ln of segs) {
      const L = Math.hypot(ln.x1 - ln.x0, ln.y1 - ln.y0) * MIL_TO_MM;
      const wM = ln.width * MIL_TO_MM * 1e-3;
      lenMm += L;
      if (wM > 0) r += (RHO_CU * L * 1e-3) / (wM * cuM);
      widthMil = Math.min(widthMil, ln.width);
    }
    const w10 = ipc2221WidthMil(I, 10, cuMil);
    const w20 = ipc2221WidthMil(I, 20, cuMil);
    const wActual = Number.isFinite(widthMil) ? widthMil : 0;

    // 判据只用一条线：达到 10℃ 规则所需宽度的 90% 算"刚好"，低于一半算"明显偏窄"
    let verdict: TraceAdvice['verdict'] = 'ok';
    if (wActual < w10 * 0.5) verdict = 'over';
    else if (wActual < w10 * 0.9) verdict = 'tight';

    const suggestion =
      verdict === 'ok'
        ? `${wActual.toFixed(0)}mil 满足 10℃ 规则（需 ${w10.toFixed(0)}mil）`
        : verdict === 'tight'
          ? `加宽到 ${w10.toFixed(0)}mil 可回到 10℃ 规则；或在下方补铜/加并行走线`
          : `需 ${w10.toFixed(0)}mil（放宽到 20℃ 也要 ${w20.toFixed(0)}mil），现 ${wActual.toFixed(0)}mil；` +
            `可选：加宽 / 换 2oz 铜 / 双面并联 / 沿该网络铺铜`;

    out.push({
      net: t.net,
      currentA: I,
      lengthMm: lenMm,
      widthMil: wActual,
      resistanceOhm: r,
      powerW: I * I * r,
      currentDensityAmm2: wActual > 0 ? I / (wActual * MIL_TO_MM * copperThicknessMm) : 0,
      widthFor10C: w10,
      widthFor20C: w20,
      verdict,
      suggestion,
    });
  }
  return out;
}

export function formatAdvice(list: TraceAdvice[]): string[] {
  if (list.length === 0) return [];
  return list.map((a) => {
    const tag = a.verdict === 'ok' ? 'OK  ' : a.verdict === 'tight' ? '注意' : '超限';
    return `[${tag}] ${a.net} ${a.currentA}A · ${a.widthMil.toFixed(0)}mil · ` +
      `J=${a.currentDensityAmm2.toFixed(1)}A/mm² · P=${a.powerW.toFixed(4)}W → ${a.suggestion}`;
  });
}
