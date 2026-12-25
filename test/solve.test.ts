/**
 * 验收 B4：同输入两次运行，field.json 逐字节一致。
 *
 * 这条比"温度看起来对不对"更硬：它证明求解过程里没有随机初值、没有遍历顺序
 * 依赖、没有把 Map 的插入顺序漏进输出。做不到这条，前面所有对账都在流沙上。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { solveBoard } from '../src/model/solve.js';
import { buildFieldFile } from '../src/model/field.js';
import { loadScenario } from '../src/model/scenario.js';

const root = resolve(import.meta.dirname, '..');
const board = resolve(root, 'examples/03-real-board/pcb/PCB1.epcb2');
const scenarioPath = resolve(root, 'examples/03-real-board/scenario.json');

test('B4 同输入两次求解，field.json 逐字节一致', () => {
  const sc = loadScenario(scenarioPath);
  const a = JSON.stringify(buildFieldFile(solveBoard(board, sc, 0.4), sc));
  const b = JSON.stringify(buildFieldFile(solveBoard(board, sc, 0.4), sc));
  assert.equal(a, b, '两次运行输出不一致，说明求解里混进了非确定性');
});

test('B2 能量守恒：输入功率与表面散热残差 < 0.5%', () => {
  const sc = loadScenario(scenarioPath);
  const r = solveBoard(board, sc, 0.4);
  assert.ok(
    r.fvm.balance.relativeResidual < 0.005,
    `残差 ${(r.fvm.balance.relativeResidual * 100).toFixed(3)}% 超过 0.5%`,
  );
});

test('温度场有合理热点：最高温高于环境、且高于板平均', () => {
  const sc = loadScenario(scenarioPath);
  const r = solveBoard(board, sc, 0.4);
  assert.ok(r.stats.maxC > sc.ambientC + 5, '两颗电阻发热后板子居然没升温');
  assert.ok(r.stats.maxC > r.stats.meanC + 5, '最高温与平均温几乎相同，热源可能没落在板上');
  assert.ok(r.hotspots.length > 0, '没有识别到热点');
});

test('v0.5 面外口径：series 比 lumped 更热，且两种都能量闭合', () => {
  const base = loadScenario(scenarioPath);
  const lumped = solveBoard(board, { ...base, throughThickness: 'lumped' }, 0.4);
  const series = solveBoard(board, { ...base, throughThickness: 'series' }, 0.4);

  // 串联热阻会把面外温差补回来 → 散热变差 → 温度只升不降
  assert.ok(
    series.stats.maxC > lumped.stats.maxC,
    `series 峰值 ${series.stats.maxC.toFixed(2)}℃ 没有高于 lumped ${lumped.stats.maxC.toFixed(2)}℃`,
  );
  // 修正量应当是"几个百分点"的量级，不是翻倍——翻倍说明折算公式写错了
  const delta = series.stats.maxC - lumped.stats.maxC;
  assert.ok(delta < 15, `修正量 ${delta.toFixed(2)}K 太大，检查 h_eff = 1/(1/h + t/2/k) 的写法`);
  // 两种口径都不能把能量算漏
  for (const [tag, r] of [
    ['lumped', lumped],
    ['series', series],
  ] as const) {
    assert.ok(r.fvm.balance.relativeResidual < 0.005, `${tag} 能量残差超过 0.5%`);
  }
  // 等效 h 必须真的比原始 h 小
  assert.ok(series.build.hEffTop < base.hTop, 'series 口径下等效换热系数没有降低，折算公式可能没生效');
});
