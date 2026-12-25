/**
 * 3D 报告：把一次求解的 field.json 渲染成一块"能上手转的 PCB"。
 *
 * 三处刻意的设计：
 * 1. 3D 只做**显影**，不做求解。温度场的每个数字都来自 2D 面场求解器，
 *    这里做的只是把它画在板面上、配一层薄薄的起伏、打光。
 * 2. 先像块真板：黑阻焊 + 白色丝印 + 金色焊盘、器件体块带阴影、棚拍三点光。
 * 3. 三种看法（v1.3）：
 *    - 实物：关掉热场，只看渲染出来的板子本身；
 *    - 叠加热场：半透的热膜压在实物渲染上，浓度可调，能看清"热点压在哪个器件下"；
 *    - 纯场：只有温度数据的 CT 视图，起伏仅作温差的可视放大（平面 / 1× / 3×）。
 *
 * 输出是单个自包含 HTML：three.js 直接内联，断网也能打开、能录屏。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FieldFile } from '../model/field.js';
import type { PartBox } from './parts.js';

export interface ReportMeta {
  /** 工程文件路径（相对或绝对，写进标题栏） */
  sourceFile?: string;
  /** 生成时间（ISO），留空则不写，保证同一份 field 每次生成字节一致 */
  generatedAt?: string;
  /** 色标上限是否按 P99 截断（默认 false，用真实 max） */
  clipP99?: boolean;
  /** 处置建议（IPC-2221 反解），写成一行一条 */
  advice?: string[];
  /**
   * 板上**全部**器件（含这次没发热的）：报告拿它把板子画满。
   * 尺寸来自焊盘包络，形状按封装族（见 report/parts.ts）。
   */
  parts?: PartBox[];
}

const THREE_PATH = fileURLToPath(new URL('../../vendor/three.min.js', import.meta.url));

/** 调色板：与报告里图例的 CSS 渐变必须是同一组停靠点 */
const STOPS: [number, string][] = [
  [0.0, '#30123b'],
  [0.12, '#4145ab'],
  [0.26, '#4675ed'],
  [0.4, '#39a2fc'],
  [0.54, '#1bcfd4'],
  [0.66, '#24eca6'],
  [0.78, '#61fc6c'],
  [0.88, '#c8f53a'],
  [0.95, '#f9ba38'],
  [1.0, '#d93806'],
];

export function buildReportHtml(field: FieldFile, meta: ReportMeta = {}): string {
  const three = readFileSync(THREE_PATH, 'utf8');
  const temps = field.tempC;
  const p99 = quantile(temps, 0.99);
  const tMin = field.stats.minC;
  const tMax = meta.clipP99 ? Math.min(field.stats.maxC, p99) : field.stats.maxC;

  const payload = {
    scenario: field.scenario,
    grid: field.grid,
    board: field.board,
    stats: field.stats,
    balance: field.balance,
    sources: field.sources,
    parts: meta.parts ?? [],
    hotspots: field.hotspots,
    tempC: field.tempC,
    copperTop: field.copper.top,
    scale: { min: tMin, max: tMax, p99: Number(p99.toFixed(2)) },
    stops: STOPS,
  };

  const legend = STOPS.map(([p, c]) => `${c} ${(p * 100).toFixed(0)}%`).join(', ');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ThermoLens · ${esc(field.scenario.name)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: #06070a; }
  body { font: 13px/1.55 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #e8ecf3; }
  #app { position: fixed; inset: 0; }
  canvas { display: block; }
  .panel {
    position: fixed; backdrop-filter: blur(10px);
    background: rgba(15,18,26,.82); border: 1px solid rgba(255,255,255,.09);
    border-radius: 12px; padding: 14px 16px; box-shadow: 0 12px 40px rgba(0,0,0,.5);
  }
  #head { left: 20px; top: 20px; max-width: 340px; }
  #head h1 { margin: 0 0 2px; font-size: 15px; letter-spacing: .3px; }
  #head .sub { color: #8d97a8; font-size: 12px; }
  #head .metrics { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 14px; margin-top: 12px; }
  .m .k { color: #7f8899; font-size: 11px; }
  .m .v { font-size: 17px; font-variant-numeric: tabular-nums; }
  .m .v small { font-size: 11px; color: #8d97a8; margin-left: 2px; }
  .warm { color: #ff9a54; } .ok { color: #6ee7a8; }
  #legend { right: 20px; top: 20px; width: 246px; }
  #legend .bar { height: 12px; border-radius: 6px; margin: 8px 0 6px;
    background: linear-gradient(90deg, ${legend}); }
  #legend .ticks { display: flex; justify-content: space-between; color: #8d97a8; font-size: 11px; }
  #legend .note { margin-top: 10px; color: #6f7787; font-size: 11px; }
  #hot { left: 20px; bottom: 20px; width: 340px; }
  #hot table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  #hot th { text-align: left; color: #7f8899; font-weight: 500; font-size: 11px; padding-bottom: 4px; }
  #hot td { padding: 1px 0; }
  #hot td.n { color: #8d97a8; }
  #hot .adv { margin-top: 10px; padding-top: 9px; border-top: 1px solid rgba(255,255,255,.08); }
  #hot .adv-h { color: #ffb27a; font-size: 11px; margin-bottom: 4px; letter-spacing: .5px; }
  #hot .adv-line { color: #cbd4e2; font-size: 11.5px; line-height: 1.5; }
  #hot .adv-empty { margin-top: 9px; color: #6f7787; font-size: 11px; }
  #ctrl { right: 20px; bottom: 20px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; width: 250px; }
  button {
    font: inherit; color: #dfe5ee; background: rgba(255,255,255,.07);
    border: 1px solid rgba(255,255,255,.13); border-radius: 8px; padding: 5px 8px; cursor: pointer;
  }
  button:hover { background: rgba(255,255,255,.14); }
  button[aria-pressed="true"] { background: #2b6cf6; border-color: #2b6cf6; color: #fff; }
  button:disabled { opacity: .35; cursor: default; }
  .row { display: flex; gap: 6px; width: 100%; align-items: center; }
  .row > button { flex: 1; }
  #oparow { display: none; }
  #oparow.on { display: flex; }
  #oparow span { font-size: 11px; color: #7f8899; min-width: 52px; }
  input[type=range] { -webkit-appearance: none; appearance: none; flex: 1; height: 4px;
    border-radius: 2px; background: rgba(255,255,255,.2); outline: none; }
  input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 12px; height: 12px;
    border-radius: 50%; background: #2b6cf6; border: 0; cursor: pointer; }
  #hint { position: fixed; left: 50%; top: 12px; transform: translateX(-50%);
    color: #5f6878; font-size: 11px; pointer-events: none; }
  @media (max-width: 900px) {
    #legend, #ctrl { display: none; }
    #hot { width: auto; right: 20px; }
  }
</style>
</head>
<body>
<div id="app"></div>

<div class="panel" id="head">
  <h1>ThermoLens · 热 CT</h1>
  <div class="sub">${esc(field.scenario.name)}</div>
  <div class="metrics">
    <div class="m"><div class="k">最高温</div><div class="v warm" id="m-max">${field.stats.maxC.toFixed(1)}<small>℃</small></div></div>
    <div class="m"><div class="k">均温</div><div class="v">${field.stats.meanC.toFixed(1)}<small>℃</small></div></div>
    <div class="m"><div class="k">最低温</div><div class="v">${field.stats.minC.toFixed(1)}<small>℃</small></div></div>
    <div class="m"><div class="k">温升</div><div class="v">+${(field.stats.maxC - field.scenario.ambientC).toFixed(1)}<small>℃</small></div></div>
    <div class="m"><div class="k">总功耗</div><div class="v">${field.stats.totalPowerW.toFixed(3)}<small>W</small></div></div>
    <div class="m"><div class="k">能量残差</div><div class="v ok">${(field.balance.relativeResidual * 100).toFixed(3)}<small>%</small></div></div>
  </div>
  <div class="sub" style="margin-top:10px">
    ${field.grid.nx}×${field.grid.ny} 格 @ ${field.grid.stepMm}mm · 板厚 ${field.board.thicknessMm.toFixed(2)}mm<br>
    环境 ${field.scenario.ambientC}℃ · 对流 ${field.scenario.hTop}/${field.scenario.hBot} W/(m²·K)
  </div>
</div>

<div class="panel" id="legend">
  <div style="font-size:12px;color:#9aa4b5">温度色标</div>
  <div class="bar"></div>
  <div class="ticks"><span>${tMin.toFixed(1)}℃</span><span>${((tMin + tMax) / 2).toFixed(1)}℃</span><span>${tMax.toFixed(1)}℃</span></div>
  <div class="note">颜色逐格取自求解器输出，板身、器件、丝印是工程文件里的几何。<b style="color:#9aa4b5">热面贴在板上固体（板 + 器件）的外壳上</b>：器件有多高，热面就爬多高，器件包在热场里，不是贴在热场外面。器件顶面显示的是它焊盘下方的板面温度——结温要看右下表的 Tj（RθJA 口径）。<b style="color:#9aa4b5">纯场</b>只留数据，起伏仅把温差放大成薄浮雕（平面 / 1× / 3×），不参与计算。</div>
</div>

<div class="panel" id="hot">
  <table>
    <thead><tr><th>#</th><th>温度</th><th>温升</th><th>位置 (mm)</th><th>附近</th></tr></thead>
    <tbody>
      ${field.hotspots
        .slice(0, 5)
        .map(
          (h) => `<tr><td class="n">${h.rank}</td><td>${h.tempC.toFixed(1)}℃</td><td>+${h.riseC.toFixed(1)}</td><td class="n">${h.xMm.toFixed(2)}, ${h.yMm.toFixed(2)}</td><td class="n">${esc(h.nearNet ? `${h.nearNet} 走线` : (h.nearPart ?? '-'))}</td></tr>`,
        )
        .join('\n      ')}
    </tbody>
  </table>
  ${(meta.advice ?? []).length === 0
    ? '<div class="adv-empty">工况里没有电流，本次没有走线处置建议。</div>'
    : `<div class="adv"><div class="adv-h">处置建议</div>${(meta.advice ?? [])
        .map((a) => `<div class="adv-line">${esc(a)}</div>`)
        .join('')}</div>`}
</div>

<div class="panel" id="ctrl">
  <div class="row">
    <button data-view="iso" aria-pressed="true">等轴</button>
    <button data-view="top">俯视</button>
    <button data-view="side">侧视</button>
  </div>
  <div class="row">
    <button data-mode="solid">实物</button>
    <button data-mode="overlay" aria-pressed="true">叠加热场</button>
    <button data-mode="ct">纯场</button>
  </div>
  <div class="row" id="oparow">
    <span>叠加浓度</span>
    <input id="opa" type="range" min="0.15" max="0.9" step="0.05" value="0.55">
  </div>
  <div class="row">
    <button data-ex="0">平面</button>
    <button data-ex="1" aria-pressed="true">1×</button>
    <button data-ex="3">3×</button>
    <button id="btn-copper">走线层</button>
  </div>
  <div class="row">
    <button id="btn-spin" aria-pressed="false">自转</button>
  </div>
</div>

<div id="hint">拖动旋转 · 滚轮缩放 · 双击复位</div>

<script>${three}</script>
<script>
const D = ${JSON.stringify(payload)};
(function () {
  const { grid, tempC, copperTop, scale, board, sources } = D;
  const nx = grid.nx, ny = grid.ny, step = grid.stepMm;
  const w = nx * step, h = ny * step;
  const range = Math.max(0.01, scale.max - scale.min);
  const diag = Math.hypot(w, h);
  const u = Math.max(w, h) / 55;            // 标注尺度：按板子大小定，换网格不会把标签缩没
  const reliefMax = Math.min(w, h) * 0.055; // 1× 起伏上限 ≈ 板宽的 5.5%，很薄，板还是板
  const tBoard = Math.max(board.thicknessMm, 0.8);
  const yEps = Math.min(w, h) * 0.006;      // 热膜抬离板面一根头发丝，否则与板顶 z-fighting

  let reliefK = 1;
  let mode = 'overlay';                     // solid | overlay | ct
  let flatMode = true;                      // 叠加热场 / 实物：热膜贴平，不鼓起
  let opacity = 0.55;

  const app = document.getElementById('app');
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  // 影片感：板身与器件走 ACES 色调映射，高光会收着落；热膜/铜层 toneMapped:false，
  // 保证色标上的温度颜色与图例一模一样，不被"照片味"改数值。
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = studioBackdrop();
  // 环境反射：黑阻焊板靠"天光"才像板——一张自造的影棚等高线图交给 PMREM，
  // 板面上的清漆才会浮出一层薄高光，而不是靠加灯把整张脸照白
  (function studioEnv() {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, '#0a0b0e');
    grad.addColorStop(0.4, '#232a37');
    grad.addColorStop(0.5, '#4d596d');
    grad.addColorStop(0.62, '#1b2028');
    grad.addColorStop(1, '#05060a');
    g.fillStyle = grad; g.fillRect(0, 0, 256, 128);
    g.fillStyle = 'rgba(255,255,255,.85)';
    g.fillRect(24, 8, 78, 16);
    g.fillRect(150, 16, 66, 12);
    const t = new THREE.CanvasTexture(c);
    t.mapping = THREE.EquirectangularReflectionMapping;
    t.encoding = THREE.sRGBEncoding;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(t).texture;
    pmrem.dispose();
  })();

  // 棚拍背景：中心偏上一点点暖白灰，四周压暗，板子有"浮在影棚里"的体积感
  function studioBackdrop() {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    const rad = g.createRadialGradient(256, 196, 30, 256, 256, 392);
    rad.addColorStop(0, '#39404c');
    rad.addColorStop(0.45, '#1d222b');
    rad.addColorStop(1, '#07080a');
    g.fillStyle = rad;
    g.fillRect(0, 0, 512, 512);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  const camera = new THREE.PerspectiveCamera(34, innerWidth / innerHeight, 0.05, diag * 40);
  const target = new THREE.Vector3(0, tBoard * 0.3, 0);
  const view = { radius: diag * 1.34, theta: Math.PI * 0.26, phi: Math.PI * 0.36 };

  // ---- 光：主光带阴影、冷色补光、背面轮廓光（黑阻焊板靠轮廓光才能看出边）
  scene.add(new THREE.HemisphereLight(0xd6e2f4, 0x080a0d, 0.22));
  const key = new THREE.DirectionalLight(0xfff6ec, 1.7);
  key.position.set(diag * 0.72, diag * 1.3, diag * 0.86);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  const sc = key.shadow.camera;
  sc.left = -diag * 0.75; sc.right = diag * 0.75; sc.top = diag * 0.75; sc.bottom = -diag * 0.75;
  sc.near = diag * 0.05; sc.far = diag * 5;
  sc.updateProjectionMatrix();
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xa8c2ff, 0.32);
  fill.position.set(-diag * 1.0, diag * 0.42, diag * 0.55);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 0.75);
  rim.position.set(-diag * 0.45, diag * 0.75, -diag * 1.15);
  scene.add(rim);

  // ---- 颜色：一律按 sRGB 写、再转线性交给材质/顶点色。
  //      three r147 默认把十六进制当线性值用，直接用 0x0c0e11 这种"近黑"会被渲染成中灰，
  //      温度色标也会整体发白——这两处都必须转，色才和图例一致。
  const C = (hex) => new THREE.Color(hex).convertSRGBToLinear();

  // ---- 调色
  const stops = D.stops.map(([p, hex]) => [p, C(hex)]);
  function norm(t) { return Math.min(1, Math.max(0, (t - scale.min) / range)); }
  function colorAt(t) {
    const f = norm(t);
    let i = 1;
    while (i < stops.length - 1 && f > stops[i][0]) i++;
    const [p0, c0] = stops[i - 1], [p1, c1] = stops[i];
    const k = p1 === p0 ? 0 : (f - p0) / (p1 - p0);
    return c0.clone().lerp(c1, k);
  }
  // 温度 → 高度：叠加热场/实物模式贴平（yEps），纯场模式才把温差放大成浮雕
  function edgeY(t) { return flatMode ? yEps : yEps + reliefK * reliefMax * norm(t); }

  // ---- 固体高度场：热面不只贴板面，还要爬上器件顶面。
  //      热量是"包着整块组件"的，热面就该是这堆固体（板 + 器件）的外壳；
  //      否则器物件会像贴在热场外面。这里逐格记下覆盖该格的最高器件高度。
  const solidH = new Float32Array(nx * ny);
  function buildSolidH() {
    solidH.fill(0);
    for (const p of (D.parts || [])) {
      if (!isFinite(p.xMm) || !isFinite(p.yMm)) continue;
      // 壳体要比器件本身高出一线、宽出半格：否则器件顶面/侧面和热面正好共面，会打架出花纹
      const hh = (p.heightMm || 0) + Math.max(0.04, step * 0.35);
      if (!(p.heightMm > 0)) continue;
      const hw = Math.max(p.wMm || 0, step) / 2 + step * 0.25;
      const hd = Math.max(p.hMm || 0, step) / 2 + step * 0.25;
      const ang = -(Number(p.angle) || 0) * Math.PI / 180;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const ix0 = Math.max(0, Math.floor((p.xMm - hw - hd - grid.originXmm) / step) - 1);
      const ix1 = Math.min(nx - 1, Math.ceil((p.xMm + hw + hd - grid.originXmm) / step) + 1);
      const iy0 = Math.max(0, Math.floor((p.yMm - hw - hd - grid.originYmm) / step) - 1);
      const iy1 = Math.min(ny - 1, Math.ceil((p.yMm + hw + hd - grid.originYmm) / step) + 1);
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const dx = grid.originXmm + (ix + 0.5) * step - p.xMm - (p.oxMm || 0);
          const dy = grid.originYmm + (iy + 0.5) * step - p.yMm - (p.ozMm || 0);
          const lx = dx * ca - dy * sa, lz = dx * sa + dy * ca;
          if (Math.abs(lx) <= hw && Math.abs(lz) <= hd) {
            const k = iy * nx + ix;
            if (solidH[k] < hh) solidH[k] = hh;
          }
        }
      }
    }
  }
  buildSolidH();
  // 把高度场轻度模糊两遍：热面就从"每个器件一个方盒子"变成沿着器件拱起来的连续外壳，
  // 同时也把器件顶面/侧面与热面共面导致的打架彻底躲开。
  (function smoothSolidH() {
    const raw = solidH.slice();
    const tmp = new Float32Array(nx * ny);
    const pass = () => {
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          let s = 0, wsum = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const jx = ix + dx, jy = iy + dy;
              if (jx < 0 || jx >= nx || jy < 0 || jy >= ny) continue;
              const wgt = dx === 0 && dy === 0 ? 4 : (dx === 0 || dy === 0 ? 2 : 1);
              s += solidH[jy * nx + jx] * wgt; wsum += wgt;
            }
          }
          tmp[iy * nx + ix] = s / wsum;
        }
      }
      solidH.set(tmp);
    };
    for (let i = 0; i < 5; i++) pass();
    // 模糊会把器件边沿压到器件顶面以下，器件就会"穿壳"露出薄边；
    // 所以模糊后再与原高度取大——器件顶上保持平台，肩膀在外圈变圆。
    for (let i = 0; i < solidH.length; i++) if (solidH[i] < raw[i]) solidH[i] = raw[i];
  })();
  function solidAt(gx, gy) {
    return (gx >= 0 && gx < nx && gy >= 0 && gy < ny) ? solidH[gy * nx + gx] : 0;
  }

  // ---- 板身：圆角矩形按真实板厚挤出，顶面就是 y=0
  function boardGeometry() {
    const r = Math.min(w, h) * 0.022;
    const s = new THREE.Shape();
    const x0 = -w / 2, z0 = -h / 2, x1 = w / 2, z1 = h / 2;
    s.moveTo(x0 + r, z0);
    s.lineTo(x1 - r, z0); s.quadraticCurveTo(x1, z0, x1, z0 + r);
    s.lineTo(x1, z1 - r); s.quadraticCurveTo(x1, z1, x1 - r, z1);
    s.lineTo(x0 + r, z1); s.quadraticCurveTo(x0, z1, x0, z1 - r);
    s.lineTo(x0, z0 + r); s.quadraticCurveTo(x0, z0, x0 + r, z0);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: tBoard, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03,
      bevelSegments: 1, curveSegments: 12,
    });
    g.rotateX(Math.PI / 2); // 挤出方向转为 −Y：顶面落在 y=0，shape 的 y 轴直接对应板的 z 轴
    return g;
  }
  const slabGeo = boardGeometry();
  // 真板的两张皮：板面是黑阻焊（近黑 + 一层清漆，光掠过去才亮一下），
  // 板边露出 FR4 的暗黄绿层压料——这两点比任何贴图都更像一块真板
  const slab = new THREE.Mesh(slabGeo, [
    new THREE.MeshPhysicalMaterial({
      color: C(0x0c0e11), roughness: 0.82, metalness: 0.0,
      clearcoat: 0.18, clearcoatRoughness: 0.7, envMapIntensity: 0.35, specularIntensity: 0.45,
    }),
    new THREE.MeshStandardMaterial({ color: C(0x1e1b12), roughness: 0.92, metalness: 0.06, envMapIntensity: 0.4 }),
  ]);
  slab.receiveShadow = true;
  scene.add(slab);
  scene.add(new THREE.LineSegments(
    new THREE.EdgesGeometry(slabGeo, 25),
    new THREE.LineBasicMaterial({ color: 0x93a0b1, transparent: true, opacity: 0.22 })
  ));

  // ---- 热膜：板面铺一张 nx×ny 的网格，顶点颜色=温度、顶点高度=edgeY
  const heatGeo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
  const hpos = heatGeo.attributes.position;
  const hcol = new Float32Array(nx * ny * 3);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const vidx = iy * nx + ix;
      const t = tempC[iy * nx + ix];
      hpos.setXYZ(vidx, -w / 2 + (ix + 0.5) * step, edgeY(t), -h / 2 + (iy + 0.5) * step);
      const c = colorAt(t);
      hcol[vidx * 3] = c.r; hcol[vidx * 3 + 1] = c.g; hcol[vidx * 3 + 2] = c.b;
    }
  }
  heatGeo.setAttribute('color', new THREE.BufferAttribute(hcol, 3));
  heatGeo.computeVertexNormals();
  // 纯场：受光的实心热面，只有温度数据；叠加：半透热膜，看得见底下的板与器件
  const matCT = new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1,
  });
  const matVeil = new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: opacity,
    depthWrite: false, toneMapped: false,
  });
  const heat = new THREE.Mesh(heatGeo, matVeil);
  heat.renderOrder = 2;
  scene.add(heat);

  // ---- 裙边：纯场模式下起伏与板面之间那一圈侧壁，像"从板里鼓出来"
  let skirt = null;
  function makeSkirt() {
    const segs = [];
    const edge = (idxFn, n) => {
      for (let k = 0; k < n - 1; k++) segs.push([idxFn(k), idxFn(k + 1)]);
    };
    edge((k) => k, nx);
    edge((k) => (ny - 1) * nx + k, nx);
    edge((k) => k * nx, ny);
    edge((k) => k * nx + nx - 1, ny);
    const verts = [], cols = [];
    const px = (a) => -w / 2 + ((a % nx) + 0.5) * step;
    const pz = (a) => -h / 2 + (Math.floor(a / nx) + 0.5) * step;
    for (const [a, b] of segs) {
      const ta = tempC[a], tb = tempC[b];
      const ca = colorAt(ta).multiplyScalar(0.72), cb = colorAt(tb).multiplyScalar(0.72);
      const ay = edgeY(ta), by = edgeY(tb);
      const p = [
        [px(a), ay, pz(a)], [px(a), yEps, pz(a)], [px(b), by, pz(b)],
        [px(b), by, pz(b)], [px(a), yEps, pz(a)], [px(b), yEps, pz(b)],
      ];
      const cc = [ca, ca, cb, cb, ca, cb];
      for (let i = 0; i < 6; i++) {
        verts.push(p[i][0], p[i][1], p[i][2]);
        cols.push(cc[i].r, cc[i].g, cc[i].b);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  }

  // ---- 走线层（可切）：铜按暖金色画，看清"热是顺着铜走的"
  const cuGeo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
  const cuPos = cuGeo.attributes.position;
  const cuCol = new Float32Array(nx * ny * 3);
  const cuLo = C(0x171009), cuHi = C(0xbe8a4a), cuTmp = new THREE.Color();
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const vidx = iy * nx + ix;
      const f = Math.min(1, copperTop[iy * nx + ix]);
      cuPos.setXYZ(vidx, -w / 2 + (ix + 0.5) * step, yEps * 0.55, -h / 2 + (iy + 0.5) * step);
      cuTmp.copy(cuLo).lerp(cuHi, Math.pow(f, 0.55));
      cuCol[vidx * 3] = cuTmp.r;
      cuCol[vidx * 3 + 1] = cuTmp.g;
      cuCol[vidx * 3 + 2] = cuTmp.b;
    }
  }
  cuGeo.setAttribute('color', new THREE.BufferAttribute(cuCol, 3));
  const copperPlane = new THREE.Mesh(cuGeo, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  copperPlane.renderOrder = 1;
  copperPlane.visible = false;
  scene.add(copperPlane);

  // ---- 器件：形状按封装族画标准件，尺寸量自焊盘包络（工程文件里没有 3D 模型，也没有器件高度）
  const parts = new THREE.Group();
  scene.add(parts);

  const M = (hex, rough, metal, envI) => {
    const m = new THREE.MeshStandardMaterial({ color: C(hex), roughness: rough, metalness: metal || 0 });
    m.envMapIntensity = envI === undefined ? 0.5 : envI; // 器件不抢镜：反射压低，免得金属壳过曝成白块
    return m;
  };
  const tinted = [];   // 每帧重建的"吃温度色"材质，重建前统一 dispose
  let tintK = 0;       // 0=不染色（实物/纯场），>0=按温度给器件上色（叠加热场）
  const MAT = {
    mold: M(0x2b2f36, 0.54),        // 黑塑封 IC
    ceramic: M(0xa9855c, 0.74),     // 瓷介电容体
    resistive: M(0x3a3d45, 0.52),   // 电阻体
    metal: M(0x8f979f, 0.5, 0.35, 0.42), // 金属壳 / 屏蔽罩
    tin: M(0xb6bdc6, 0.34, 0.7, 0.35),    // 镀锡引脚、端头
    gold: M(0xc79a44, 0.3, 0.72, 0.45),  // 金焊盘
    plastic: M(0xe3e6ea, 0.62),     // 白塑壳座子
    blackPlastic: M(0x1b1d21, 0.72),
    silk: new THREE.LineBasicMaterial({ color: C(0xeef3f9), transparent: true, opacity: 0.5 }),
  };

  function disposeGroup(g) {
    while (g.children.length) {
      const c = g.children[0];
      g.remove(c);
      if (c.geometry) c.geometry.dispose();
    }
  }

  function box(g, sx, sy, sz, mat, x, y, z) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x || 0, y, z || 0);
    m.castShadow = true;
    g.add(m);
    return m;
  }
  function cyl(g, r, hgt, mat, x, y, z, seg) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, hgt, seg || 20), mat);
    m.position.set(x || 0, y || 0, z || 0);
    m.castShadow = true;
    g.add(m);
    return m;
  }

  // 每种封装一个画法。约定：span 沿本地 X（引脚之间最长的那个方向），rowLen 沿 Z。
  function drawChip(g, span, row, hgt, p) {
    const isCap = /cap|电容/i.test(p.name || '');
    box(g, span * 0.62, hgt, row * 0.88, isCap ? MAT.ceramic : MAT.resistive, 0, hgt / 2, 0);
    for (const s of [-1, 1]) {
      box(g, span * 0.2, hgt * 0.9, row * 0.88, MAT.tin, s * span * 0.41, hgt * 0.45, 0);
      box(g, span * 0.24, 0.02, row * 0.94, MAT.gold, s * span * 0.38, 0.012, 0);
    }
  }

  function drawLed(g, span, row, hgt, p) {
    box(g, span * 0.62, hgt * 0.7, row * 0.8, MAT.ceramic, 0, hgt * 0.35, 0);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(Math.min(span, row) * 0.34, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), M(0xf1f4f8, 0.3));
    dome.position.set(0, hgt * 0.7, 0);
    dome.castShadow = true;
    g.add(dome);
    for (const s of [-1, 1]) box(g, span * 0.3, 0.02, row * 0.95, MAT.gold, s * span * 0.34, 0.012, 0);
  }

  function drawSot(g, span, row, hgt, p) {
    box(g, span * 0.56, hgt, row * 0.8, MAT.mold, 0, hgt / 2, 0);
    const pinH = Math.max(0.1, hgt * 0.12);
    const pinD = span * 0.22;
    for (const s of [-1, 1]) {
      for (const t of [-0.28, 0.28]) {
        if (s < 0 && t > 0) continue; // SOT-23 三脚：两个在一侧，一个在另一侧中间
        box(g, pinD, pinH, row * 0.22, MAT.tin, s * span * 0.4, pinH / 2 + 0.01, t * row);
      }
    }
    box(g, pinD, pinH, row * 0.22, MAT.tin, -span * 0.4, pinH / 2 + 0.01, 0);
  }

  function drawIc(g, span, row, hgt, p) {
    box(g, span * 0.6, hgt, row * 0.86, MAT.mold, 0, hgt / 2, 0);
    const qfp = p.kind === 'qfp';
    const pinH = Math.max(0.1, hgt * 0.16);
    if (p.kind === 'qfn') {
      // 无引脚封装：本体压得低，四周只露一截焊盘，拐角切一角当一脚标记
      const per = Math.max(2, Math.round(p.pads / 4));
      for (const s of [-1, 1]) {
        for (let i = 0; i < per; i++) {
          const t = per === 1 ? 0 : (i / (per - 1) - 0.5) * 0.82;
          box(g, span * 0.12, 0.015, row * 0.05, MAT.tin, s * span * 0.34, 0.008, t * row);
          box(g, span * 0.05, 0.015, row * 0.12, MAT.tin, t * span, 0.008, s * row * 0.34);
        }
      }
      return;
    }
    if (qfp) {
      const per = Math.max(2, Math.round(p.pads / 4));
      for (const s of [-1, 1]) {
        for (let i = 0; i < per; i++) {
          const t = per === 1 ? 0 : (i / (per - 1) - 0.5) * 0.86;
          box(g, span * 0.16, pinH, row * 0.055, MAT.tin, s * span * 0.46, pinH / 2 + 0.01, t * row);
          box(g, span * 0.055, pinH, row * 0.16, MAT.tin, t * span, pinH / 2 + 0.01, s * row * 0.46);
        }
      }
    } else {
      const per = Math.max(1, Math.round(p.pads / 2));
      for (const s of [-1, 1]) {
        for (let i = 0; i < per; i++) {
          const t = per === 1 ? 0 : (i / (per - 1) - 0.5) * 0.84;
          box(g, span * 0.26, pinH, row * 0.06, MAT.tin, s * span * 0.4, pinH / 2 + 0.01, t * row);
        }
      }
    }
    // 一引脚标记
    cyl(g, Math.min(span, row) * 0.055, 0.02, MAT.tin, -span * 0.22, hgt + 0.011, -row * 0.32, 14);
  }

  function drawElectrolytic(g, span, row, hgt, p) {
    const r = Math.min(span, row) * 0.46;
    cyl(g, r, hgt * 0.92, MAT.metal, 0, hgt * 0.46, 0, 28);
    cyl(g, r * 0.94, 0.06, M(0x9aa3ab, 0.4, 0.7), 0, hgt * 0.93, 0, 28);
    // 极性色带
    const stripe = box(g, r * 0.5, hgt * 0.9, r * 0.16, M(0x2f3a52, 0.7), -r * 0.62, hgt * 0.46, 0);
    stripe.castShadow = false;
    for (const s of [-1, 1]) box(g, span * 0.34, 0.02, row * 0.55, MAT.gold, s * span * 0.36, 0.012, 0);
  }

  function drawCrystal(g, span, row, hgt, p) {
    box(g, span * 0.8, hgt * 0.9, row * 0.66, MAT.metal, 0, hgt * 0.45, 0);
    box(g, span * 0.62, hgt * 0.22, row * 0.5, M(0xa8b0b8, 0.28, 0.9), 0, hgt * 0.9, 0);
    for (const s of [-1, 1]) box(g, span * 0.26, 0.02, row * 0.9, MAT.gold, s * span * 0.37, 0.012, 0);
  }

  function drawHeader(g, span, row, hgt, p) {
    const barW = Math.max(row * 0.9, 2.2);
    box(g, span, hgt * 0.82, barW, MAT.blackPlastic, 0, hgt * 0.41, 0);
    const n = Math.max(1, p.pads);
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : (i / (n - 1) - 0.5);
      box(g, span / (n + 1) * 0.5, hgt * 0.94, span / (n + 1) * 0.5, MAT.gold, t * span * 0.86, hgt * 0.47, 0);
    }
  }

  function drawConnector(g, span, row, hgt, p) {
    const isMetal = /usb|hdmi|rj45|type-?c|dc-?jack/i.test(p.name || '');
    box(g, span * 0.94, hgt, row * 0.94, isMetal ? MAT.metal : MAT.plastic, 0, hgt / 2, 0);
    // 开口
    box(g, span * 0.5, hgt * 0.42, row * 0.62, MAT.blackPlastic, -span * 0.12, hgt * 0.52, 0);
    for (const s of [-1, 1]) box(g, span * 0.2, 0.02, row * 0.7, MAT.gold, s * span * 0.28, 0.012, 0);
  }

  function drawSwitch(g, span, row, hgt, p) {
    box(g, span * 0.86, hgt * 0.6, row * 0.86, MAT.blackPlastic, 0, hgt * 0.3, 0);
    cyl(g, Math.min(span, row) * 0.2, hgt * 0.4, M(0xc9ced4, 0.5), 0, hgt * 0.8, 0, 20);
  }

  function drawModule(g, span, row, hgt, p) {
    box(g, span * 0.96, hgt * 0.9, row * 0.96, MAT.metal, 0, hgt * 0.45, 0);
    box(g, span * 0.9, hgt * 0.12, row * 0.9, M(0xa2aab2, 0.32, 0.9), 0, hgt * 0.9, 0);
  }

  function drawRound(g, span, row, hgt, p) {
    cyl(g, Math.min(span, row) * 0.45, hgt, MAT.blackPlastic, 0, hgt / 2, 0, 28);
    cyl(g, Math.min(span, row) * 0.18, hgt * 0.12, MAT.tin, 0, hgt + 0.006, 0, 16);
  }

  const DRAW = {
    chip: drawChip, led: drawLed, sot: drawSot, soic: drawIc, qfn: drawIc, qfp: drawIc,
    electrolytic: drawElectrolytic, crystal: drawCrystal, header: drawHeader,
    connector: drawConnector, switch: drawSwitch, module: drawModule, round: drawRound,
  };

  function buildParts() {
    disposeGroup(parts);
    for (const m of tinted) m.dispose();
    tinted.length = 0;
    const list = (D.parts && D.parts.length)
      ? D.parts
      : sources.map((s) => ({
          xMm: s.xMm, yMm: s.yMm, angle: 0, name: '', kind: 'chip',
          wMm: 1.4, hMm: 0.8, heightMm: 0.5, oxMm: 0, ozMm: 0, pads: 2, powerW: s.powerW,
        }));
    for (const p of list) {
      if (!isFinite(p.xMm) || !isFinite(p.yMm)) continue;
      const span = Math.max(p.wMm, p.hMm) || 1.4;
      const rowLen = Math.min(p.wMm, p.hMm) || 0.8;
      const hgt = p.heightMm || 0.6;
      const cx = p.xMm - grid.originXmm - w / 2;
      const cz = p.yMm - grid.originYmm - h / 2;
      const gx = Math.round((p.xMm - grid.originXmm) / step - 0.5);
      const gy = Math.round((p.yMm - grid.originYmm) / step - 0.5);
      const y0 = (gx >= 0 && gx < nx && gy >= 0 && gy < ny) ? edgeY(tempC[gy * nx + gx]) : yEps;

      const g = new THREE.Group();
      g.position.set(cx, y0, cz);
      g.rotation.y = -(Number(p.angle) || 0) * Math.PI / 180;
      parts.add(g);

      // 包络若是竖的（w<h），把内部几何转 90°，画法就永远按"span 沿 X"写
      const inner = new THREE.Group();
      inner.rotation.y = p.wMm >= p.hMm ? 0 : Math.PI / 2;
      inner.position.set(p.oxMm || 0, 0, p.ozMm || 0);
      g.add(inner);

      (DRAW[p.kind] || drawChip)(inner, span, rowLen, hgt, p);

      // 热场是"包在固体表面上"的：器件自己的皮肤也要吃温度色，
      // 否则热膜只铺在板面，器件就像贴在热场外面。这里按该器件脚下的板面温度给它上色。
      if (tintK > 0) {
        const kk = (gx >= 0 && gx < nx && gy >= 0 && gy < ny) ? gy * nx + gx : -1;
        if (kk >= 0) {
          const tint = colorAt(tempC[kk]);
          inner.traverse((o) => {
            if (!o.isMesh) return;
            const base = o.material;
            if (!base || !base.color) return;
            const m = base.clone();
            // 温度色按比例混进器件自身的材质色：色相跟图例走，明暗和金属对比还留在器件自己身上
            const lit = tint.clone().multiplyScalar(0.86);
            m.color = base.color.clone().lerp(lit, tintK);
            tinted.push(m);
            o.material = m;
          });
        }
      }

      // 丝印外框：小器件才画，大件周围一圈线会像围栏
      if (span < 6) {
        const ex = span * 0.5 + span * 0.1, ez = rowLen * 0.5 + span * 0.1;
        inner.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-ex, 0.014, -ez),
          new THREE.Vector3(ex, 0.014, -ez),
          new THREE.Vector3(ex, 0.014, ez),
          new THREE.Vector3(-ex, 0.014, ez),
        ]), MAT.silk));
      }
    }
  }

  // ---- 热点：板面上的环 + 引到标签的细杆
  function labelSprite(text, sub) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 96;
    const g2 = c.getContext('2d');
    g2.fillStyle = 'rgba(10,12,18,.82)';
    g2.roundRect ? g2.roundRect(4, 4, 248, 88, 14) : g2.rect(4, 4, 248, 88);
    g2.fill();
    g2.strokeStyle = 'rgba(255,255,255,.25)'; g2.lineWidth = 2; g2.stroke();
    g2.fillStyle = '#fff'; g2.font = 'bold 42px -apple-system,Segoe UI,sans-serif';
    g2.textAlign = 'center'; g2.fillText(text, 128, 52);
    g2.fillStyle = '#8d97a8'; g2.font = '22px -apple-system,Segoe UI,sans-serif';
    g2.fillText(sub, 128, 80);
    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sp.scale.set(u * 10, u * 3.75, 1);
    sp.renderOrder = 5;
    return sp;
  }

  const pins = new THREE.Group();
  scene.add(pins);
  function buildPins() {
    disposeGroup(pins);
    const picked = [];
    for (const hp of D.hotspots) {
      if (picked.length >= 3) break;
      if (picked.every((q) => Math.hypot(q.xMm - hp.xMm, q.yMm - hp.yMm) > u * 12)) picked.push(hp);
    }
    for (const hp of picked) {
      const gx = Math.round((hp.xMm - grid.originXmm) / step - 0.5);
      const gy = Math.round((hp.yMm - grid.originYmm) / step - 0.5);
      const cx = -w / 2 + (gx + 0.5) * step;
      const cz = -h / 2 + (gy + 0.5) * step;
      const y0 = edgeY(hp.tempC);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(u * 1.05, u * 1.55, 40),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
      );
      // 热点正好压在某颗器件上时，把环抬到那颗器件的顶面——不然环会被器件挡住看不见
      const ry = mode === 'ct' ? y0 : y0 + solidAt(gx, gy);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(cx, ry + 0.004, cz);
      ring.renderOrder = 4;
      pins.add(ring);
      const geom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(cx, ry, cz),
        new THREE.Vector3(cx, ry + u * (2.0 + hp.rank * 0.7), cz),
      ]);
      pins.add(new THREE.Line(geom, new THREE.LineBasicMaterial({ color: 0xffb27a, transparent: true, opacity: 0.9 })));
      const sp = labelSprite(hp.tempC.toFixed(1) + '℃', '#' + hp.rank + ' ' + (hp.nearNet ? hp.nearNet + ' 走线' : (hp.nearPart || '')));
      sp.position.set(cx, ry + u * (3.0 + hp.rank * 0.7), cz);
      pins.add(sp);
    }
  }

  // ---- 重画与高度相关的一切（起伏倍率、显示模式都走这里）
  function repaint() {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        hpos.setY(iy * nx + ix, edgeY(tempC[iy * nx + ix]));
      }
    }
    hpos.needsUpdate = true;
    heatGeo.computeVertexNormals();

    if (skirt) { scene.remove(skirt); skirt.geometry.dispose(); skirt = null; }
    if (mode === 'ct' && reliefK > 0) {
      skirt = makeSkirt();
      scene.add(skirt);
    }
    buildParts();
    buildPins();
  }

  // ---- 显示模式：实物 / 叠加热场 / 纯场
  const row = document.getElementById('oparow');
  function setMode(m) {
    mode = m;
    flatMode = m !== 'ct';
    heat.material = m === 'ct' ? matCT : matVeil;
    heat.visible = m !== 'solid';
    // 叠加热场：器件自己也吃温度色（热场是包在固体表面上的，不是只铺板面）；
    // 纯场：只留温度数据，器件收起来，热面就是唯一实体。
    // 叠加热场：器件自己也吃温度色（热场是包在固体表面上的，不是只铺板面）；
    // 纯场：只留温度数据，器件收起来，热面就是唯一实体。
    tintK = m === 'overlay' ? 0.62 : 0;
    parts.visible = m !== 'ct';
    document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    row.classList.toggle('on', m === 'overlay');
    document.querySelectorAll('[data-ex]').forEach((b) => { b.disabled = flatMode; });
    repaint();
  }
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  const opa = document.getElementById('opa');
  opa.addEventListener('input', () => {
    opacity = Number(opa.value);
    matVeil.opacity = opacity;
  });

  // ---- 相机与交互
  function applyCamera() {
    const r = view.radius;
    const sinPhi = Math.sin(view.phi);
    camera.position.set(
      target.x + r * sinPhi * Math.cos(view.theta),
      target.y + r * Math.cos(view.phi),
      target.z + r * sinPhi * Math.sin(view.theta)
    );
    camera.lookAt(target);
  }
  applyCamera();

  let dragging = false, lastX = 0, lastY = 0, spin = false;
  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; dom.setPointerCapture(e.pointerId); });
  dom.addEventListener('pointerup', (e) => { dragging = false; try { dom.releasePointerCapture(e.pointerId); } catch (_) {} });
  dom.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    view.theta -= (e.clientX - lastX) * 0.008;
    view.phi = Math.min(Math.PI * 0.495, Math.max(0.02, view.phi - (e.clientY - lastY) * 0.006));
    lastX = e.clientX; lastY = e.clientY;
    applyCamera();
  });
  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    view.radius = Math.min(diag * 5, Math.max(diag * 0.45, view.radius * (1 + Math.sign(e.deltaY) * 0.08)));
    applyCamera();
  }, { passive: false });
  dom.addEventListener('dblclick', () => {
    view.theta = Math.PI * 0.26; view.phi = Math.PI * 0.36; view.radius = diag * 1.34; applyCamera();
  });

  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-view]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', 'true');
    const v = b.dataset.view;
    if (v === 'top') { view.phi = 0.03; view.theta = Math.PI * 0.5; }
    if (v === 'iso') { view.phi = Math.PI * 0.34; view.theta = Math.PI * 0.26; }
    if (v === 'side') { view.phi = Math.PI * 0.46; view.theta = Math.PI * 0.02; }
    applyCamera();
  }));

  // 起伏倍率：只改顶点高度，颜色与温度数据不动（只在纯场模式下生效）
  document.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-ex]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', 'true');
    reliefK = Number(b.dataset.ex);
    flatMode = false;
    repaint();
  }));

  // 走线层：不是叠在图上看，而是两种"底片"切换
  const btnCopper = document.getElementById('btn-copper');
  function setCopper(on) {
    copperPlane.visible = on;
    heat.visible = !on && mode !== 'solid';
    if (skirt) skirt.visible = !on;
    btnCopper.setAttribute('aria-pressed', String(on));
  }
  btnCopper.addEventListener('click', () => setCopper(!copperPlane.visible));

  const btnSpin = document.getElementById('btn-spin');
  btnSpin.addEventListener('click', () => {
    spin = !spin;
    btnSpin.setAttribute('aria-pressed', String(spin));
  });

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // ---- 渲染参数（录视频用）：?ui=0&theta=42&phi=62&mode=overlay&opa=0.55&copper=1&cap=文字
  //      同一份 HTML、同一组参数 → 同一帧，逐帧截出来再拿 ffmpeg 拼，视频就不用手剪。
  const Q = new URLSearchParams(location.search);
  if (Q.get('ui') === '0') {
    document.querySelectorAll('.panel, #hint').forEach((e) => { e.style.display = 'none'; });
  }
  if (Q.get('theta')) view.theta = (Number(Q.get('theta')) * Math.PI) / 180;
  if (Q.get('phi')) view.phi = (Number(Q.get('phi')) * Math.PI) / 180;
  if (Q.get('r')) view.radius = diag * Number(Q.get('r'));
  if (Q.get('opa')) {
    const v = Number(Q.get('opa'));
    if (isFinite(v)) { opacity = Math.min(0.9, Math.max(0.15, v)); opa.value = String(opacity); matVeil.opacity = opacity; }
  }
  if (Q.get('ex') != null && Q.get('ex') !== '') {
    const k = Number(Q.get('ex'));
    reliefK = isFinite(k) ? k : 1;
    document.querySelectorAll('[data-ex]').forEach((x) => x.setAttribute('aria-pressed', String(Number(x.dataset.ex) === reliefK)));
  }
  setMode(['solid', 'overlay', 'ct'].indexOf(Q.get('mode')) >= 0 ? Q.get('mode') : 'overlay');
  if (Q.get('copper') === '1') setCopper(true);
  if (Q.get('cap')) {
    const cap = document.createElement('div');
    cap.id = 'cap';
    cap.textContent = Q.get('cap');
    cap.style.cssText = 'position:fixed;left:0;right:0;bottom:8%;text-align:center;font-size:26px;' +
      'letter-spacing:1px;color:#eaf0fa;text-shadow:0 2px 18px rgba(0,0,0,.85);pointer-events:none';
    document.body.appendChild(cap);
  }
  applyCamera();

  (function tick() {
    requestAnimationFrame(tick);
    if (spin) { view.theta += 0.0035; applyCamera(); }
    renderer.render(scene, camera);
  })();
})();
</script>
</body>
</html>
`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function quantile(arr: number[], q: number): number {
  const s = [...arr].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))));
  return s[i];
}
