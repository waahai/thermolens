/**
 * field.json：一次求解的可复现记录。
 *
 * 刻意不用二进制：温度场就是一个二维数组，评委打开能看懂、能丢进 Python 复算。
 * 数值统一保留有限位小数，这样"同输入两次运行逐字节一致"（验收 B4）才成立。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MIL_TO_MM } from '../geom/path.js';
import type { SolveResult } from './solve.js';
import type { Scenario } from './scenario.js';

export interface FieldFile {
  schema: 'thermolens/field@1';
  scenario: { name: string; ambientC: number; hTop: number; hBot: number; parts: { ref: string; powerW: number }[] };
  grid: { nx: number; ny: number; stepMm: number; originXmm: number; originYmm: number };
  board: { thicknessMm: number; copperThicknessMm: number };
  stats: {
    minC: number;
    maxC: number;
    meanC: number;
    totalPowerW: number;
    traceJouleW: number;
  };
  balance: { sourceW: number; surfaceW: number; dirichletW: number; residualW: number; relativeResidual: number };
  /** 热源落点：xMm/yMm 是器件中心在板坐标中的位置，报告拿它摆器件体块 */
  sources: {
    ref: string;
    powerW: number;
    cells: number;
    areaMm2: number;
    xMm: number;
    yMm: number;
    matched: boolean;
  }[];
  hotspots: {
    rank: number;
    tempC: number;
    riseC: number;
    xMm: number;
    yMm: number;
    nearPart: string | null;
    nearNet: string | null;
    isLocalMax: boolean;
  }[];
  /** 温度场（℃），行优先，j*nx+i */
  tempC: number[];
  /** 每格上/下表面铜占比（等效满铜层数） */
  copper: { top: number[]; bottom: number[] };
}

export function buildFieldFile(r: SolveResult, sc: Scenario): FieldFile {
  const { raster, fvm, build } = r;
  const round = (v: number, d = 3) => Number(v.toFixed(d));
  return {
    schema: 'thermolens/field@1',
    scenario: {
      name: sc.name,
      ambientC: sc.ambientC,
      hTop: sc.hTop,
      hBot: sc.hBot,
      parts: sc.parts.map((p) => ({ ref: p.ref, powerW: p.powerW })),
    },
    grid: {
      nx: raster.nx,
      ny: raster.ny,
      stepMm: raster.stepMm,
      originXmm: round(raster.originX * MIL_TO_MM, 4),
      originYmm: round(raster.originY * MIL_TO_MM, 4),
    },
    board: {
      thicknessMm: round(build.boardThicknessMm, 4),
      copperThicknessMm: round(build.copperThicknessMm, 4),
    },
    stats: {
      minC: round(r.stats.minC, 2),
      maxC: round(r.stats.maxC, 2),
      meanC: round(r.stats.meanC, 3),
      totalPowerW: round(r.stats.totalPowerW, 4),
      traceJouleW: round(build.traceJouleW, 4),
    },
    balance: {
      sourceW: round(fvm.balance.sourceW, 4),
      surfaceW: round(fvm.balance.surfaceW, 4),
      dirichletW: round(fvm.balance.dirichletW, 4),
      residualW: round(fvm.balance.residualW, 4),
      relativeResidual: round(fvm.balance.relativeResidual, 6),
    },
    sources: build.sources.map((s) => ({
      ref: s.ref,
      powerW: s.powerW,
      cells: s.cells,
      areaMm2: round(s.areaMm2, 3),
      xMm: round(s.xMm, 3),
      yMm: round(s.yMm, 3),
      matched: s.matched,
    })),
    hotspots: r.hotspots.map((h) => ({
      rank: h.rank,
      tempC: round(h.tempC, 2),
      riseC: round(h.riseC, 2),
      xMm: round(h.xMm, 3),
      yMm: round(h.yMm, 3),
      nearPart: h.nearPart,
      nearNet: h.nearNet,
      isLocalMax: h.isLocalMax,
    })),
    tempC: Array.from(fvm.t, (v) => round(v, 2)),
    copper: {
      top: Array.from(raster.layers.get(r.model.layers.find((l) => l.type === 'TOP')?.code ?? 1)?.coverage ?? [], (v) => round(v, 3)),
      bottom: Array.from(raster.layers.get(r.model.layers.find((l) => l.type === 'BOTTOM')?.code ?? 2)?.coverage ?? [], (v) => round(v, 3)),
    },
  };
}

export function writeFieldFile(path: string, r: SolveResult, sc: Scenario): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(buildFieldFile(r, sc), null, 1) + '\n', 'utf8');
}
