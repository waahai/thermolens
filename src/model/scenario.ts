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
  /**
   * 厚度方向怎么处理（这是 2D 模型唯一"缺一层"的地方）：
   *  - `lumped`（默认）：整块板当成一个温度节点，面外温差忽略。快，但底层散热被高估——
   *    1.6mm FR4 的面外热阻 2.67e-3 K·m²/W 相当于 1/h 的 6%，热点处温升会被低估同等量级。
   *  - `series`：把半板厚的 FR4 串联热阻折进上下表面换热（h_eff = 1/(1/h + t/2/k_FR4)），
   *    也就是"板中面节点 + 两侧面外热阻"。更接近真板，代价是热阻与网格无关、不随铜占比变化。
   */
  throughThickness?: 'lumped' | 'series';
}

export const DEFAULT_SCENARIO: Omit<Scenario, 'name' | 'parts'> = {
  ambientC: 25,
  hTop: 12,
  hBot: 12,
  kFr4: 0.3,
  kCu: 390,
  throughThickness: 'lumped',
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
