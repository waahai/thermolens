/**
 * 案例 01 · 一维散热棒对闭式解（网格收敛表）
 *
 * 板级温度场再复杂，退回一维也得对得上闭式解。这里不打印"我算对了"，
 * 而是打印一张收敛表：网格越细，误差按二阶往下掉。看表比看结论可靠。
 *
 *   npx tsx examples/01-bar-1d/verify.ts
 *
 * 为什么不用"两端定温 + 均匀热源"当基准：那个解是二次函数，中心差分对
 * 二次函数本来就是精确的，误差会停在舍入级别（表里会是 0.0000），
 * 看不出收敛阶。所以这里加了表面对流，解变成双曲余弦，才有真实离散误差。
 */
import { solveSteady2D } from '../../src/thermal/fvm.js';

const L = 0.1; // 100mm 长的棒
const K = 10; // W/(m·K)，故意选一个"既不像铜也不像 FR4"的值，避免巧合
const THICK = 1e-3; // 1mm 厚
const Q = 1e6; // W/m³ 均匀体热源
const H = 10; // W/(m²·K)，上下两面

/** 一维散热肋：m² = 2h/(k·t)（板条只有上下两面，忽略侧棱） */
const M = Math.sqrt((2 * H) / (K * THICK));
/** T(x) = q/(k m²)·[1 − cosh(m(x−L/2))/cosh(mL/2)]，两端定温 0 */
const analytic = (x: number) =>
  (Q / (K * M * M)) * (1 - Math.cosh(M * (x - L / 2)) / Math.cosh((M * L) / 2));
const peakAnalytic = analytic(L / 2);

function run(nx: number) {
  const ny = 3;
  const n = nx * ny;
  const dx = L / (nx - 1);
  const dirichlet = new Map<number, number>();
  for (let j = 0; j < ny; j++) {
    dirichlet.set(j * nx, 0);
    dirichlet.set(j * nx + nx - 1, 0);
  }
  const res = solveSteady2D({
    nx,
    ny,
    dx,
    dy: dx,
    kInPlane: new Float64Array(n).fill(K),
    thickness: new Float64Array(n).fill(THICK),
    qVol: new Float64Array(n).fill(Q),
    hTop: H,
    hBot: H,
    ambientC: 0,
    dirichlet,
    tol: 1e-12,
  });
  let maxErr = 0;
  for (let i = 0; i < nx; i++) {
    maxErr = Math.max(maxErr, Math.abs(res.t[1 * nx + i] - analytic(i * dx)));
  }
  return { maxErr, peakGot: Math.max(...res.t), iters: res.iterations, bal: res.balance };
}

console.log(
  `一维散热棒：L=${L * 1000}mm · k=${K}W/(m·K) · t=${THICK * 1000}mm · q=${Q}W/m³ · h=${H}W/(m²·K)（上下两面）`,
);
console.log(`m = √(2h/kt) = ${M.toFixed(2)} 1/m · mL = ${(M * L).toFixed(2)}`);
console.log(`闭式解中心温度 = ${peakAnalytic.toFixed(4)}℃`);
console.log('');
console.log('  格数    峰值(℃)     峰值偏差    全场最大误差   误差比(h减半)  能量残差');
console.log('  -------  ----------  -----------  --------------  -------------  ---------');
let prevErr: number | null = null;
const rows: { h: number; err: number }[] = [];
for (const nx of [11, 21, 41, 81, 161]) {
  const r = run(nx);
  const ratio = prevErr != null ? prevErr / r.maxErr : NaN;
  console.log(
    [
      String(nx - 1).padStart(7),
      r.peakGot.toFixed(4).padStart(10),
      `${((r.peakGot - peakAnalytic) / peakAnalytic * 100).toFixed(3)}%`.padStart(12),
      `${r.maxErr.toFixed(5)}℃`.padStart(14),
      (prevErr != null ? ratio.toFixed(2) : '-').padStart(13),
      `${(r.bal.relativeResidual * 100).toFixed(4)}%`.padStart(9),
    ].join('  '),
  );
  prevErr = r.maxErr;
  rows.push({ h: L / (nx - 1), err: r.maxErr });
}
console.log('');
const orders = rows.slice(1).map((r, i) => Math.log2(rows[i].err / r.err));
console.log(`实测收敛阶（最后三档）：${orders.slice(-3).map((o) => o.toFixed(2)).join(' / ')} —— 二阶中心差分的理论值是 2.00`);
