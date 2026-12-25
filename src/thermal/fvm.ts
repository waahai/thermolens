/**
 * 2D 稳态导热的有限体积求解器。
 *
 * 物理模型（单位面积、厚度方向已被等效掉）：
 *
 *   ∇·(K ∇T) + q‴·t = h_top (T - Ta) + h_bot (T - Ta)
 *
 * 其中 K = k_inplane · t 是单位宽度、整块厚度的面内导热系数（W/K），
 * h 是上下表面的等效换热系数（自然对流 + 辐射），q‴ 是体热源。
 *
 * 为什么用 FVM 而不是差分：FVM 逐单元严格守恒，总输入功率与总散热功率
 * 对不上时能直接算出差额，这条"能量守恒残差"要写进验收表（B2）。
 */

export interface FvmOptions {
  nx: number;
  ny: number;
  /** 网格步长（米） */
  dx: number;
  dy: number;
  /** 每格面内导热系数 W/(m·K)，已按铜占比等效 */
  kInPlane: Float64Array;
  /** 每格总厚度（米），用于体热源与表面积 */
  thickness: Float64Array;
  /** 每格体热源 W/m³ */
  qVol: Float64Array;
  /** 上/下表面等效换热系数 W/(m²·K) */
  hTop: number;
  hBot: number;
  ambientC: number;
  /** 固定温度的格点：cellIndex -> 温度℃ */
  dirichlet?: Map<number, number>;
  /** 初始温度，默认等于环境温度 */
  initialC?: number;
  maxIter?: number;
  tol?: number;
}

export interface FvmResult {
  /** 每格温度（℃） */
  t: Float64Array;
  nx: number;
  ny: number;
  iterations: number;
  /** 最大温度变化量，收敛判据用 */
  lastDelta: number;
  /** 能量账：输入、表面散热、定温边界流入/流出、残差占比 */
  balance: {
    sourceW: number;
    surfaceW: number;
    dirichletW: number;
    residualW: number;
    relativeResidual: number;
  };
}

export function solveSteady2D(opt: FvmOptions): FvmResult {
  const { nx, ny, dx, dy, kInPlane, thickness, qVol, hTop, hBot } = opt;
  const ta = opt.ambientC;
  const dirichlet = opt.dirichlet ?? new Map<number, number>();
  const maxIter = opt.maxIter ?? 200000;
  const tol = opt.tol ?? 1e-8;

  const n = nx * ny;
  const cellArea = dx * dy;
  const t = new Float64Array(n).fill(opt.initialC ?? ta);

  for (const [idx, v] of dirichlet) t[idx] = v;

  // 面导热系数：两格调和平均 × 平均厚度 × 面宽 / 距离
  const gx = new Float64Array(n); // 与 x+1 邻格之间的导热
  const gy = new Float64Array(n); // 与 y+1 邻格之间的导热
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const idx = j * nx + i;
      const k0 = kInPlane[idx];
      const th0 = thickness[idx];
      if (i + 1 < nx) {
        const k1 = kInPlane[idx + 1];
        const th1 = thickness[idx + 1];
        const kf = harmonic(k0, k1);
        gx[idx] = (kf * ((th0 + th1) / 2) * dy) / dx;
      }
      if (j + 1 < ny) {
        const k1 = kInPlane[idx + nx];
        const th1 = thickness[idx + nx];
        const kf = harmonic(k0, k1);
        gy[idx] = (kf * ((th0 + th1) / 2) * dx) / dy;
      }
    }
  }

  const hA = (hTop + hBot) * cellArea;
  const rhs = new Float64Array(n);
  for (let idx = 0; idx < n; idx++) {
    rhs[idx] = qVol[idx] * thickness[idx] * cellArea + hA * ta;
  }

  const omega = 1.7;
  let lastDelta = Number.POSITIVE_INFINITY;
  let iter = 0;

  for (; iter < maxIter; iter++) {
    let maxChange = 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const idx = j * nx + i;
        if (dirichlet.has(idx)) continue;

        let diag = hA;
        let sum = rhs[idx];
        if (i > 0) {
          const g = gx[idx - 1];
          diag += g;
          sum += g * t[idx - 1];
        }
        if (i + 1 < nx) {
          const g = gx[idx];
          diag += g;
          sum += g * t[idx + 1];
        }
        if (j > 0) {
          const g = gy[idx - nx];
          diag += g;
          sum += g * t[idx - nx];
        }
        if (j + 1 < ny) {
          const g = gy[idx];
          diag += g;
          sum += g * t[idx + nx];
        }
        if (diag <= 0) continue;

        const tNew = sum / diag;
        const delta = tNew - t[idx];
        t[idx] += omega * delta;
        const ad = Math.abs(delta);
        if (ad > maxChange) maxChange = ad;
      }
    }
    lastDelta = maxChange;
    if (maxChange < tol) {
      iter++;
      break;
    }
  }

  // 能量账
  let sourceW = 0;
  let surfaceW = 0;
  for (let idx = 0; idx < n; idx++) {
    sourceW += qVol[idx] * thickness[idx] * cellArea;
    surfaceW += hA * (t[idx] - ta);
  }

  // 定温边界注入的功率：相邻格到定温格的导热之和（出为负、入为正）
  let dirichletW = 0;
  for (const [idx] of dirichlet) {
    const j = Math.floor(idx / nx);
    const i = idx - j * nx;
    const ti = t[idx];
    if (i > 0 && !dirichlet.has(idx - 1)) {
      dirichletW += gx[idx - 1] * (ti - t[idx - 1]);
    }
    if (i + 1 < nx && !dirichlet.has(idx + 1)) {
      dirichletW += gx[idx] * (ti - t[idx + 1]);
    }
    if (j > 0 && !dirichlet.has(idx - nx)) {
      dirichletW += gy[idx - nx] * (ti - t[idx - nx]);
    }
    if (j + 1 < ny && !dirichlet.has(idx + nx)) {
      dirichletW += gy[idx] * (ti - t[idx + nx]);
    }
  }

  const residualW = sourceW + dirichletW - surfaceW;
  const scale = Math.max(Math.abs(sourceW) + Math.abs(dirichletW), Math.abs(surfaceW), 1e-12);

  return {
    t,
    nx,
    ny,
    iterations: iter,
    lastDelta,
    balance: {
      sourceW,
      surfaceW,
      dirichletW,
      residualW,
      relativeResidual: Math.abs(residualW) / scale,
    },
  };
}

function harmonic(a: number, b: number): number {
  if (a <= 0 || b <= 0) return 0;
  return (2 * a * b) / (a + b);
}
