/**
 * 案例 01 · 一维导热棒对解析解
 *
 * 这是整个项目的地基：如果连一维都算不准，全板温度场没有任何意义。
 * 用 FVM 求解器构造两个有闭式解的情形：
 *   A 两端定温 + 无热源  → 线性分布
 *   B 两端定温 + 均匀热源 → 抛物线分布
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveSteady2D } from '../src/thermal/fvm.ts';

const DX = 1e-3; // 1mm
const DY = 1e-3;
const L = 0.1; // 100mm

function barGrid(nx: number, ny: number) {
  const n = nx * ny;
  return {
    kInPlane: new Float64Array(n).fill(10), // W/(m·K)
    thickness: new Float64Array(n).fill(1e-3), // 1mm
    qVol: new Float64Array(n),
  };
}

function fixedEnds(nx: number, ny: number, tLeft: number, tRight: number) {
  const m = new Map<number, number>();
  for (let j = 0; j < ny; j++) {
    m.set(j * nx, tLeft);
    m.set(j * nx + nx - 1, tRight);
  }
  return m;
}

test('A. 两端定温无热源 → 线性分布，误差 < 0.1%', () => {
  const nx = 101; // 100 格 × 1mm = L
  const ny = 3;
  const g = barGrid(nx, ny);
  const res = solveSteady2D({
    nx,
    ny,
    dx: DX,
    dy: DY,
    ...g,
    hTop: 0,
    hBot: 0,
    ambientC: 0,
    dirichlet: fixedEnds(nx, ny, 100, 0),
    tol: 1e-10,
  });

  let maxErr = 0;
  for (let i = 0; i < nx; i++) {
    const x = i * DX;
    const analytic = 100 * (1 - x / L);
    const got = res.t[1 * nx + i];
    maxErr = Math.max(maxErr, Math.abs(got - analytic) / 100);
  }
  assert.ok(maxErr < 1e-3, `最大相对误差 ${(maxErr * 100).toFixed(4)}% 超过 0.1%`);
});

test('B. 两端定温 + 均匀热源 → 抛物线分布，误差 < 2%', () => {
  const nx = 101;
  const ny = 3;
  const g = barGrid(nx, ny);
  const q = 1e6; // W/m³
  g.qVol.fill(q);

  const res = solveSteady2D({
    nx,
    ny,
    dx: DX,
    dy: DY,
    ...g,
    hTop: 0,
    hBot: 0,
    ambientC: 0,
    dirichlet: fixedEnds(nx, ny, 0, 0),
    tol: 1e-10,
  });

  const k = 10;
  const tMaxAnalytic = (q * L * L) / (8 * k); // 125℃
  let maxErr = 0;
  for (let i = 0; i < nx; i++) {
    const x = i * DX;
    const analytic = (q / (2 * k)) * x * (L - x);
    const got = res.t[1 * nx + i];
    maxErr = Math.max(maxErr, Math.abs(got - analytic));
  }
  assert.ok(
    maxErr / tMaxAnalytic < 0.02,
    `峰值 ${tMaxAnalytic.toFixed(1)}℃，最大偏差 ${maxErr.toFixed(3)}℃（${((maxErr / tMaxAnalytic) * 100).toFixed(2)}%）超过 2%`,
  );
  const peak = Math.max(...res.t);
  assert.ok(Math.abs(peak - tMaxAnalytic) / tMaxAnalytic < 0.02, `峰值 ${peak.toFixed(2)}℃ 与解析 ${tMaxAnalytic}℃ 偏差过大`);
});

test('C. 带表面对流时能量守恒，残差 < 0.5%', () => {
  const nx = 60;
  const ny = 40;
  const n = nx * ny;
  const q = 5e5;
  const res = solveSteady2D({
    nx,
    ny,
    dx: DX,
    dy: DY,
    kInPlane: new Float64Array(n).fill(10),
    thickness: new Float64Array(n).fill(1.6e-3),
    qVol: new Float64Array(n).fill(q),
    hTop: 10,
    hBot: 10,
    ambientC: 25,
    tol: 1e-9,
  });
  assert.ok(
    res.balance.relativeResidual < 0.005,
    `能量守恒残差 ${(res.balance.relativeResidual * 100).toFixed(3)}% 超过 0.5%`,
  );
  assert.ok(res.balance.sourceW > 0, '输入功率应大于 0');
});

test('D. 同输入两次运行结果逐一致（可复现）', () => {
  const nx = 20;
  const ny = 20;
  const n = nx * ny;
  const build = () => ({
    nx,
    ny,
    dx: DX,
    dy: DY,
    kInPlane: new Float64Array(n).fill(8),
    thickness: new Float64Array(n).fill(1.6e-3),
    qVol: new Float64Array(n).fill(2e5),
    hTop: 8,
    hBot: 8,
    ambientC: 25,
    tol: 1e-10,
  });
  const a = solveSteady2D(build());
  const b = solveSteady2D(build());
  assert.equal(a.t.length, b.t.length);
  for (let i = 0; i < a.t.length; i++) {
    assert.equal(a.t[i], b.t[i], `第 ${i} 格不一致`);
  }
});
