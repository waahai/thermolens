/**
 * 一次完整的求解：解析 → 栅格 → 装配 → 稳态解 → 热点与判据。
 *
 * 输出刻意包含中间量（铜占比、等效导热、每个热源落了几格），
 * 因为"温度场可信"靠的不是一张好看的图，而是每一步都能反过来手算。
 */
import { buildPcbModel, type PcbModel } from '../parse/pcb.js';
import { rasterizeCopper, type RasterResult } from '../raster/copper.js';
import { solveSteady2D, type FvmResult } from '../thermal/fvm.js';
import { MIL_TO_MM } from '../geom/path.js';
import { buildThermalInput, type BuildResult } from './build.js';
import type { Scenario } from './scenario.js';

export interface Hotspot {
  rank: number;
  tempC: number;
  riseC: number;
  xMm: number;
  yMm: number;
  /** 该点最近的器件（若 3mm 内） */
  nearPart: string | null;
  /** 该点最近的走线网络（若 0.5mm 内）——载流工况下热点多半躺在走线上，不是器件上 */
  nearNet: string | null;
  /** 局部极大值（周围 8 格都更冷）——"热点"这个词的严格用法 */
  isLocalMax: boolean;
}

export interface SolveResult {
  model: PcbModel;
  raster: RasterResult;
  build: BuildResult;
  fvm: FvmResult;
  hotspots: Hotspot[];
  stats: {
    minC: number;
    maxC: number;
    meanC: number;
    /** 高于判据（默认 85℃）的格数 */
    overLimitCells: number;
    totalPowerW: number;
  };
}

export function solveBoard(
  pcbFile: string,
  sc: Scenario,
  stepMm: number,
): SolveResult {
  const model = buildPcbModel(pcbFile);
  const raster = rasterizeCopper(model, stepMm);
  const build = buildThermalInput(model, raster, sc);
  const fvm = solveSteady2D(build.fvm);

  const { nx, ny } = raster;
  const stepMil = stepMm / MIL_TO_MM;
  let minC = Infinity;
  let maxC = -Infinity;
  let sum = 0;
  let over = 0;
  for (let i = 0; i < fvm.t.length; i++) {
    const v = fvm.t[i];
    if (v < minC) minC = v;
    if (v > maxC) maxC = v;
    sum += v;
    if (v > 85) over++;
  }

  const hotspots = findHotspots(fvm, raster, model, sc, 6);

  let totalPowerW = 0;
  for (const s of build.sources) totalPowerW += s.powerW;
  totalPowerW += build.traceJouleW;

  return {
    model,
    raster,
    build,
    fvm,
    hotspots,
    stats: {
      minC,
      maxC,
      meanC: sum / fvm.t.length,
      overLimitCells: over,
      totalPowerW,
    },
  };
}

/** 找热点：先按温度降序，再要求彼此至少隔 3 格，避免同一个峰报成一串 */
function findHotspots(
  fvm: FvmResult,
  raster: RasterResult,
  model: PcbModel,
  sc: Scenario,
  limit: number,
): Hotspot[] {
  const { nx, ny } = raster;
  const stepMm = raster.stepMm;
  const stepMil = stepMm / MIL_TO_MM;
  const idxs = Array.from(fvm.t.keys()).sort((a, b) => fvm.t[b] - fvm.t[a]);
  const picked: { idx: number; t: number }[] = [];
  for (const idx of idxs) {
    if (fvm.t[idx] < sc.ambientC + 0.05) break;
    const i = idx % nx;
    const j = Math.floor(idx / nx);
    let tooClose = false;
    for (const p of picked) {
      const pi = p.idx % nx;
      const pj = Math.floor(p.idx / nx);
      if (Math.abs(pi - i) <= 3 && Math.abs(pj - j) <= 3) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    picked.push({ idx, t: fvm.t[idx] });
    if (picked.length >= limit) break;
  }

  return picked.map((p, k) => {
    const i = p.idx % nx;
    const j = Math.floor(p.idx / nx);
    const xMil = raster.originX + (i + 0.5) * stepMil;
    const yMil = raster.originY + (j + 0.5) * stepMil;
    let localMax = true;
    for (let dj = -1; dj <= 1 && localMax; dj++) {
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue;
        const ii = i + di;
        const jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        if (fvm.t[jj * nx + ii] > p.t + 1e-9) {
          localMax = false;
          break;
        }
      }
    }
    let nearPart: string | null = null;
    let bestD = 3 / MIL_TO_MM;
    for (const c of model.components) {
      const d = Math.hypot(c.xMil - xMil, c.yMil - yMil);
      if (d < bestD) {
        bestD = d;
        nearPart = c.deviceName || c.id;
      }
    }
    // 最近走线：点到线段距离，阈值 0.5mm（≈20mil）
    let nearNet: string | null = null;
    let bestLineD = 0.5 / MIL_TO_MM;
    for (const ln of model.lines) {
      const d = pointSegDist(xMil, yMil, ln.x0, ln.y0, ln.x1, ln.y1);
      if (d < bestLineD && ln.netName) {
        bestLineD = d;
        nearNet = ln.netName;
      }
    }
    return {
      rank: k + 1,
      tempC: p.t,
      riseC: p.t - sc.ambientC,
      xMm: xMil * MIL_TO_MM,
      yMm: yMil * MIL_TO_MM,
      nearPart,
      nearNet,
      isLocalMax: localMax,
    };
  });
}

/** 点到线段的距离（与走线同一套 mil 坐标） */
function pointSegDist(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x0, py - y0);
  let t = ((px - x0) * dx + (py - y0) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}
