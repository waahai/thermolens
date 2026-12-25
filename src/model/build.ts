/**
 * 把「PCB 模型 + 栅格 + 工况」装配成求解器输入。
 *
 * 这一层是整条工具链最容易被糊弄的地方：铜占比怎么变成导热系数、器件功耗
 * 放在哪、走线自发热怎么摊，全都写死后温度场就是"调出来的"。所以这里的
 * 每条换算都写成可以手算核对的形式，并在输出里带上中间量。
 */
import type { PcbModel } from '../parse/pcb.js';
import type { RasterResult } from '../raster/copper.js';
import { MIL_TO_MM } from '../geom/path.js';
import type { FvmOptions } from '../thermal/fvm.js';
import type { Scenario } from './scenario.js';

export interface SourcePlacement {
  ref: string;
  powerW: number;
  /** 摊到的格数 */
  cells: number;
  areaMm2: number;
  /** 热源中心（mm，网格原点起算） */
  xMm: number;
  yMm: number;
  matched: boolean;
}

export interface BuildResult {
  fvm: FvmOptions;
  /** 板厚（mm）：叠层里所有层厚度之和 */
  boardThicknessMm: number;
  copperThicknessMm: number;
  sources: SourcePlacement[];
  /** 走线焦耳热合计（W） */
  traceJouleW: number;
  /** 厚度方向口径，以及折算后的上下表面等效换热系数 */
  throughThickness: 'lumped' | 'series';
  hEffTop: number;
  hEffBot: number;
  /** series 口径下的面外串联热阻（K·m²/W，半板厚） */
  rZetaM2KPerW: number;
  warnings: string[];
}

export function buildThermalInput(
  model: PcbModel,
  raster: RasterResult,
  sc: Scenario,
): BuildResult {
  const warnings: string[] = [];
  const { nx, ny, stepMm } = raster;
  const n = nx * ny;
  const stepMil = stepMm / MIL_TO_MM;
  const cellAreaMm2 = stepMm * stepMm;
  const cellAreaM2 = cellAreaMm2 * 1e-6;

  // ---- 1. 板厚：叠层求和（这是唯一"整块板"的厚度，不是单层铜厚）
  let boardThicknessMm = 0;
  for (const l of model.layers) {
    if (l.thicknessMm && l.thicknessMm > 0) boardThicknessMm += l.thicknessMm;
  }
  if (boardThicknessMm <= 0) {
    boardThicknessMm = 1.6;
    warnings.push('叠层里读不到厚度，按 1.6mm 双面板假设');
  }

  // ---- 2. 铜厚：只看真正的铜层（TOP/BOTTOM/SIGNAL/PLANE），别被阻焊层骗
  //      踩过的坑：按 /TOP/ 正则匹配，第一个命中的是 TOP_SOLDER_MASK（0.01mm），
  //      铜厚被当成 10µm，面内导热直接掉一个量级，0.25W 能算出 240℃。
  const cuTypes = new Set(['TOP', 'BOTTOM', 'SIGNAL', 'PLANE']);
  const copperLayer = model.layers.find(
    (l) => cuTypes.has(l.type) && l.thicknessMm && l.thicknessMm > 0,
  );
  const copperThicknessMm = sc.copperThicknessMm ?? copperLayer?.thicknessMm ?? 0.035;
  if (!(sc.copperThicknessMm ?? null)) {
    warnings.push(`铜厚取叠层实测 ${copperThicknessMm.toFixed(3)}mm（要改请在工况里写 copperThicknessMm）`);
  }

  // ---- 3. 每格铜占比：上表面 + 下表面（层号按类型找，不写死 1/2）
  const topCode = model.layers.find((l) => l.type === 'TOP')?.code ?? 1;
  const botCode = model.layers.find((l) => l.type === 'BOTTOM')?.code ?? 2;
  const fTop = raster.layers.get(topCode)?.coverage ?? new Float64Array(n);
  const fBot = raster.layers.get(botCode)?.coverage ?? new Float64Array(n);

  // ---- 4. 等效面内导热：铜按各自厚度并联，FR4 按整板厚度
  //      K = Σ f_l·t_cu·k_cu + t_board·k_fr4   [W/K，单位板宽]
  //      求解器要的是 k 和厚度两个量，所以 k_eff = K / t_board。
  const boardM = boardThicknessMm * 1e-3;
  const cuM = copperThicknessMm * 1e-3;
  const kInPlane = new Float64Array(n);
  const thickness = new Float64Array(n).fill(boardM);
  for (let i = 0; i < n; i++) {
    const kCond =
      (fTop[i] + fBot[i]) * cuM * sc.kCu + boardM * sc.kFr4;
    kInPlane[i] = kCond / boardM;
  }

  // ---- 2b. 厚度方向：lumped（整板一个节点）还是 series（板中面节点 + 两侧面外热阻）
  //      面外热阻 R'' = (t_board/2)/k_FR4，串在 h 前面：h_eff = 1/(1/h + R'')。
  //      1.6mm 板、k=0.3 时 R''=2.67e-3 K·m²/W，对 h=12 相当于 6% 的散热损失——
  //      量级不大但不能假装没有，所以做成可选口径，两种都跑一遍就把偏差暴露出来。
  const throughThickness = sc.throughThickness ?? 'lumped';
  let hEffTop = sc.hTop;
  let hEffBot = sc.hBot;
  let rZetaM2KPerW = 0;
  if (throughThickness === 'series') {
    rZetaM2KPerW = boardM / 2 / sc.kFr4;
    hEffTop = 1 / (1 / sc.hTop + rZetaM2KPerW);
    hEffBot = 1 / (1 / sc.hBot + rZetaM2KPerW);
    warnings.push(
      `厚度方向按串联热阻：R''=${(rZetaM2KPerW * 1e3).toFixed(3)}e-3 K·m²/W，` +
        `h ${sc.hTop}→${hEffTop.toFixed(2)} / ${sc.hBot}→${hEffBot.toFixed(2)} W/(m²·K)`,
    );
  }

  const qVol = new Float64Array(n);

  // ---- 5. 器件热源：按封装中心摊到等效面积上
  const sources: SourcePlacement[] = [];
  for (const part of sc.parts) {
    const exact = model.components.find((c) => c.id.toLowerCase() === part.ref.toLowerCase());
    const loose = exact
      ? [exact]
      : model.components.filter((c) =>
          c.deviceName.toLowerCase().includes(part.ref.toLowerCase()),
        );
    const hit = loose[0];
    if (!exact && loose.length > 1) {
      warnings.push(
        `工况里的 ${part.ref} 匹配到 ${loose.length} 个器件，只用了第一个；要精确指定请写器件 id`,
      );
    }
    const powerW = Number(part.powerW) || 0;
    if (!hit) {
      warnings.push(`工况里的 ${part.ref} 在板上没找到同名器件，这部分功耗没算进去`);
      sources.push({
        ref: part.ref,
        powerW,
        cells: 0,
        areaMm2: 0,
        xMm: NaN,
        yMm: NaN,
        matched: false,
      });
      continue;
    }
    const areaMm2 = part.areaMm2 ?? hit.padAreaMm2 ?? 5;
    if (part.areaMm2 == null) {
      warnings.push(
        hit.padAreaMm2
          ? `${part.ref} 没给等效散热面积，按封装焊盘铜面积 ${areaMm2.toFixed(2)}mm² 估`
          : `${part.ref} 没给等效散热面积且封装里没有焊盘，按 5mm² 估（会在报告里标成估计值）`,
      );
    }
    const radiusMil = Math.sqrt(areaMm2 / Math.PI) / MIL_TO_MM;
    const cx = hit.xMil;
    const cy = hit.yMil;
    let count = 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const xc = raster.originX + (i + 0.5) * stepMil;
        const yc = raster.originY + (j + 0.5) * stepMil;
        if (Math.hypot(xc - cx, yc - cy) <= radiusMil) count++;
      }
    }
    if (count === 0) {
      const idx = nearestCell(raster, cx, cy);
      if (idx != null) count = 1;
      sources.push({
        ref: part.ref,
        powerW,
        cells: count,
        areaMm2,
        xMm: cx * MIL_TO_MM,
        yMm: cy * MIL_TO_MM,
        matched: true,
      });
      if (idx != null) qVol[idx] += powerW / cellAreaM2 / boardM;
      continue;
    }
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const xc = raster.originX + (i + 0.5) * stepMil;
        const yc = raster.originY + (j + 0.5) * stepMil;
        if (Math.hypot(xc - cx, yc - cy) <= radiusMil) {
          qVol[j * nx + i] += powerW / count / cellAreaM2 / boardM;
        }
      }
    }
    sources.push({
      ref: part.ref,
      powerW,
      cells: count,
      areaMm2,
      // 统一用板坐标（mil → mm，不做原点平移），和热点表、field.json 保持一致
      xMm: cx * MIL_TO_MM,
      yMm: cy * MIL_TO_MM,
      matched: true,
    });
  }

  // ---- 6. 走线焦耳热：按真实截面算 R = ρL/A，再摊到线段经过的格
  //      用铜的电阻率 1.72e-8 Ω·m（20℃），温升带来的电阻变化忽略不计（<10%）
  let traceJouleW = 0;
  if (sc.traces?.length) {
    const rho = 1.72e-8;
    for (const t of sc.traces) {
      const segs = model.lines.filter((l) => l.netName === t.net);
      if (segs.length === 0) {
        warnings.push(`工况里给了网络 ${t.net} 的电流，但板上没有这个网络的走线`);
        continue;
      }
      const I = Number(t.currentA) || 0;
      for (const ln of segs) {
        const lenMm = Math.hypot(ln.x1 - ln.x0, ln.y1 - ln.y0) * MIL_TO_MM;
        const wM = ln.width * MIL_TO_MM * 1e-3;
        const aM2 = wM * cuM;
        if (aM2 <= 0) continue;
        const R = (rho * lenMm * 1e-3) / aM2;
        const P = I * I * R;
        traceJouleW += P;
        // 沿线摊热：切成 ≤1/4 格，每段把功率按段长分给所在格
        const len = Math.hypot(ln.x1 - ln.x0, ln.y1 - ln.y0);
        const steps = Math.max(1, Math.ceil(len / (stepMil / 4)));
        const perPiece = P / steps;
        for (let s = 0; s < steps; s++) {
          const f = (s + 0.5) / steps;
          const idx = nearestCell(
            raster,
            ln.x0 + (ln.x1 - ln.x0) * f,
            ln.y0 + (ln.y1 - ln.y0) * f,
          );
          if (idx == null) continue;
          qVol[idx] += perPiece / cellAreaM2 / boardM;
        }
      }
    }
  }

  // ---- 7. 固定温度点
  const dirichlet = new Map<number, number>();
  for (const fx of sc.fixedC ?? []) {
    // 工况里的坐标是板坐标（mm），与热点表同一套
    const cx = fx.xMm / MIL_TO_MM;
    const cy = fx.yMm / MIL_TO_MM;
    const radius = fx.radiusMm ?? stepMm;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const xc = raster.originX + (i + 0.5) * stepMil;
        const yc = raster.originY + (j + 0.5) * stepMil;
        if (Math.hypot(xc - cx, yc - cy) <= radius / MIL_TO_MM) {
          dirichlet.set(j * nx + i, fx.tempC);
        }
      }
    }
  }

  return {
    fvm: {
      nx,
      ny,
      dx: stepMm * 1e-3,
      dy: stepMm * 1e-3,
      kInPlane,
      thickness,
      qVol,
      hTop: hEffTop,
      hBot: hEffBot,
      ambientC: sc.ambientC,
      dirichlet,
    },
    boardThicknessMm,
    copperThicknessMm,
    sources,
    traceJouleW,
    throughThickness,
    hEffTop,
    hEffBot,
    rZetaM2KPerW,
    warnings,
  };
}

function nearestCell(raster: RasterResult, xMil: number, yMil: number): number | null {
  const stepMil = raster.stepMm / MIL_TO_MM;
  const i = Math.floor((xMil - raster.originX) / stepMil);
  const j = Math.floor((yMil - raster.originY) / stepMil);
  if (i < 0 || j < 0 || i >= raster.nx || j >= raster.ny) return null;
  return j * raster.nx + i;
}
