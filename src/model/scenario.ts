/**
 * 工况（scenario）：把"这块板在什么条件下工作"写成一份 JSON。
 *
 * 求解器只认物理量，不认 EDA 的器件语义；温度场准不准，一半取决于工况填得对不对。
 * 所以工况独立成文件、进 git、可复现，评委改一个数字就能重算。
 */
import { readFileSync } from 'node:fs';

export interface PartPower {
  /** 器件位号或器件名（匹配 COMPONENT 的 DeviceName 中的 name，或位号 Designator） */
  ref: string;
  /** 功耗（W） */
  powerW: number;
  /**
   * 热源等效面积（mm²）。芯片从结到板的热量基本从封装底部/散热焊盘出，
   * 不填就按封装在板上占的实际面积估；填小了温度会更尖，这是**保守**方向。
   */
  areaMm2?: number;
}

export interface Scenario {
  name: string;
  ambientC: number;
  /** 上表面等效换热系数 W/(m²·K)，自然对流 + 辐射线性化后一般 8~20 */
  hTop: number;
  hBot: number;
  /** 铜箔厚度（mm），默认取叠层 LAYER_PHYS 值 */
  copperThicknessMm?: number;
  /** FR4 面内导热 W/(m·K) */
  kFr4: number;
  /** 铜面内导热 W/(m·K) */
  kCu: number;
  parts: PartPower[];
  /** 走线电流（A），用于按实际铜截面算 I²R 焦耳热；不填则不算走线自发热 */
  traces?: { net: string; currentA: number }[];
  /** 固定温度点（℃）：把某处钉死，例如接插件焊在大铜排上 */
  fixedC?: { xMm: number; yMm: number; tempC: number; radiusMm?: number }[];
}

export const DEFAULT_SCENARIO: Omit<Scenario, 'name' | 'parts'> = {
  ambientC: 25,
  hTop: 12,
  hBot: 12,
  kFr4: 0.3,
  kCu: 390,
};

export function loadScenario(path: string): Scenario {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Scenario>;
  if (!raw.name) throw new Error(`工况文件缺少 name：${path}`);
  if (!Array.isArray(raw.parts)) throw new Error(`工况文件缺少 parts 数组：${path}`);
  for (const p of raw.parts) {
    if (!p?.ref) throw new Error(`parts 里有条目缺 ref：${path}`);
    if (!(Number(p.powerW) >= 0)) throw new Error(`器件 ${p.ref} 的 powerW 必须是非负数`);
  }
  return {
    ...DEFAULT_SCENARIO,
    ...raw,
    name: raw.name,
    parts: raw.parts,
  } as Scenario;
}
