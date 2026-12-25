/**
 * v1.0 散热过孔 what-if 的测试。
 *
 * 这里只钉两件能被证伪的事：
 *   1. 三分类判据的边界（对侧无铜 / 面外上界太小 / 值得加）——纯函数，直接断言；
 *   2. 官方示例板底层没有铜，所以它的结论必须是"先铺铜"、可期降幅必须是 0。
 * 第二条很重要：如果哪天它给出"加 4 个过孔能降 5℃"，说明模型在骗人。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { analyzeVias, decideVerdict, fmtPct } from '../src/report/via.js';
import { loadScenario } from '../src/model/scenario.js';

const root = resolve(import.meta.dirname, '..');
const board = resolve(root, 'examples/03-real-board/pcb/PCB1.epcb2');
const scenarioPath = resolve(root, 'examples/03-real-board/scenario.json');

test('三分类判据：对侧无铜优先于"上界太小"', () => {
  assert.equal(decideVerdict(0, 10), 'no-bottom-copper');
  assert.equal(decideVerdict(0.004, 10), 'no-bottom-copper'); // 0.4% 覆盖仍算没铜
  assert.equal(decideVerdict(0.2, 0.1), 'negligible');
  assert.equal(decideVerdict(0.2, 0.5), 'worth-it');
  assert.equal(decideVerdict(0.2, 3.0), 'worth-it');
});

test('百分比显示不会把小比例说成 0', () => {
  assert.equal(fmtPct(0), '0%');
  assert.match(fmtPct(0.0001), /可忽略/);
  assert.match(fmtPct(0.35), /35%/);
});

test('示例板底层无铜 → 结论必须是"先铺铜"、可期降幅为 0', () => {
  const sc = loadScenario(scenarioPath);
  const rep = analyzeVias(board, sc, 0.4, { count: 4, drillMm: 0.3, topN: 3 });

  assert.ok(rep.rows.length > 0, '没有热点，测试前提不成立');
  for (const r of rep.rows) {
    assert.equal(r.verdict, 'no-bottom-copper', `#${r.rank} 在没有底层铜的板上判成了 ${r.verdict}`);
    assert.equal(r.recoverableK, 0, `#${r.rank} 在没有底层铜的板上给出了非零收益`);
    // 上界必须等于 series − lumped，且是正的小量
    assert.ok(r.capK > 0 && r.capK < 10, `#${r.rank} 面外上界 ${r.capK}K 不合理`);
  }
  assert.equal(rep.bestRecoverableK, 0);
  assert.ok(rep.notes.some((n) => n.includes('没有铜')), '应当明确告知对侧整层无铜');
});
