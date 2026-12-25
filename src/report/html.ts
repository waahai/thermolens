/**
 * 3D 报告：把一次求解的 field.json 渲染成一块"能上手转的 PCB"。
 *
 * 两处刻意的设计：
 * 1. 3D 只做**显影**，不做求解。温度场的每个数字都来自 2D 面场求解器，
 *    这里做的只是把它画在板面上、配一层薄薄的起伏、打光。
 * 2. 画的是**真板形**：圆角矩形板身、真实板厚、铺铜走线层、器件体块、热点环。
 *    起伏高度只是温度的可视放大（平面 / 1× / 3×），默认很薄——板子先得像块板。
 *
 * 输出是单个自包含 HTML：three.js 直接内联，断网也能打开、能录屏。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FieldFile } from '../model/field.js';

export interface ReportMeta {
  /** 工程文件路径（相对或绝对，写进标题栏） */
  sourceFile?: string;
  /** 生成时间（ISO），留空则不写，保证同一份 field 每次生成字节一致 */
  generatedAt?: string;
  /** 色标上限是否按 P99 截断（默认 false，用真实 max） */
  clipP99?: boolean;
  /** 处置建议（IPC-2221 反解），写成一行一条 */
  advice?: string[];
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
  #legend { right: 20px; top: 20px; width: 232px; }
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
  #ctrl { right: 20px; bottom: 20px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; width: 232px; }
  button {
    font: inherit; color: #dfe5ee; background: rgba(255,255,255,.07);
    border: 1px solid rgba(255,255,255,.13); border-radius: 8px; padding: 5px 10px; cursor: pointer;
  }
  button:hover { background: rgba(255,255,255,.14); }
  button[aria-pressed="true"] { background: #2b6cf6; border-color: #2b6cf6; color: #fff; }
  .row { display: flex; gap: 6px; width: 100%; }
  .row > button { flex: 1; }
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
  <div class="note">板面颜色即温度，取自求解器输出的每个网格。立体起伏只是把温差放大成可见的薄浮雕（平面 / 1× / 3×），不参与计算。</div>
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
    <button data-ex="0">平面</button>
    <button data-ex="1" aria-pressed="true">1×</button>
    <button data-ex="3">3×</button>
    <button id="btn-copper">走线层</button>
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
  const u = Math.max(w, h) / 55;          // 标注尺度：按板子大小定，换网格不会把标签缩没
  const reliefMax = Math.min(w, h) * 0.055; // 1× 起伏上限 ≈ 板宽的 5.5%，很薄，板还是板
  let reliefK = 1;

  const app = document.getElementById('app');
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x06070a);

  const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, diag * 40);
  const target = new THREE.Vector3(0, 0.1, 0);
  const view = { radius: diag * 1.24, theta: Math.PI * 0.26, phi: Math.PI * 0.36 };

  scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x090b11, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 0.95);
  key.position.set(diag * 0.9, diag * 1.6, diag * 0.7);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x8fb6ff, 0.25);
  rim.position.set(-diag, diag * 0.5, -diag * 0.8);
  scene.add(rim);

  // ---- 调色
  const stops = D.stops.map(([p, hex]) => [p, new THREE.Color(hex)]);
  function colorAt(t) {
    const f = Math.min(1, Math.max(0, (t - scale.min) / range));
    let i = 1;
    while (i < stops.length - 1 && f > stops[i][0]) i++;
    const [p0, c0] = stops[i - 1], [p1, c1] = stops[i];
    const k = p1 === p0 ? 0 : (f - p0) / (p1 - p0);
    return c0.clone().lerp(c1, k);
  }
  // 温度 → 起伏高度（mm）。yEps：把热面抬离板面一根头发丝，否则低温区与板顶共面会 z-fighting
  const yEps = Math.min(w, h) * 0.006;
  function reliefAt(t) { return yEps + reliefK * reliefMax * Math.min(1, Math.max(0, (t - scale.min) / range)); }

  // ---- 板身：圆角矩形按真实板厚挤出，顶面就是 y=0
  const tBoard = Math.max(board.thicknessMm, 0.8);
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
      depth: tBoard, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04,
      bevelSegments: 1, curveSegments: 8,
    });
    g.rotateX(Math.PI / 2); // 挤出方向转为 −Y：顶面落在 y=0，shape 的 y 轴直接对应板的 z 轴
    return g;
  }
  const slabGeo = boardGeometry();
  const slab = new THREE.Mesh(slabGeo, new THREE.MeshStandardMaterial({
    color: 0x0f3527, roughness: 0.82, metalness: 0.12, flatShading: false,
  }));
  scene.add(slab);
  scene.add(new THREE.LineSegments(
    new THREE.EdgesGeometry(slabGeo, 25),
    new THREE.LineBasicMaterial({ color: 0x2d6a51, transparent: true, opacity: 0.75 })
  ));

  // ---- 热面：板面铺一张 nx×ny 的网格，顶点颜色=温度、顶点高度=温度起伏
  const heatGeo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
  const hpos = heatGeo.attributes.position;
  const hcol = new Float32Array(nx * ny * 3);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const vidx = iy * nx + ix;
      const t = tempC[iy * nx + ix];
      hpos.setXYZ(vidx, -w / 2 + (ix + 0.5) * step, reliefAt(t), -h / 2 + (iy + 0.5) * step);
      const c = colorAt(t);
      hcol[vidx * 3] = c.r; hcol[vidx * 3 + 1] = c.g; hcol[vidx * 3 + 2] = c.b;
    }
  }
  heatGeo.setAttribute('color', new THREE.BufferAttribute(hcol, 3));
  heatGeo.computeVertexNormals();
  const heat = new THREE.Mesh(heatGeo, new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1,
  }));
  scene.add(heat);

  // ---- 裙边：起伏与板面之间那一圈侧壁，看起来像"从板里鼓出来"而不是浮着一层皮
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
      const ay = reliefAt(ta), by = reliefAt(tb);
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
    g.setAttribute('color', new THREE.Float32BufferAttribute(verts.length ? cols : [], 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  }
  let skirt = makeSkirt();
  scene.add(skirt);

  // ---- 走线层（可切）：铜按暖金色画，看清"热是顺着铜走的"
  const cuGeo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
  const cuPos = cuGeo.attributes.position;
  const cuCol = new Float32Array(nx * ny * 3);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const vidx = iy * nx + ix;
      const f = Math.min(1, copperTop[iy * nx + ix]);
      cuPos.setXYZ(vidx, -w / 2 + (ix + 0.5) * step, yEps * 0.55, -h / 2 + (iy + 0.5) * step);
      const k = Math.pow(f, 0.55);
      cuCol[vidx * 3] = 0.08 + 0.62 * k;
      cuCol[vidx * 3 + 1] = 0.055 + 0.40 * k;
      cuCol[vidx * 3 + 2] = 0.04 + 0.16 * k;
    }
  }
  cuGeo.setAttribute('color', new THREE.BufferAttribute(cuCol, 3));
  const copperPlane = new THREE.Mesh(cuGeo, new THREE.MeshBasicMaterial({ vertexColors: true }));
  copperPlane.visible = false;
  scene.add(copperPlane);

  // ---- 器件：按工况里匹配到的器件画成体块（尺寸按焊盘面积估，示意用）
  const parts = new THREE.Group();
  scene.add(parts);
  (function buildParts() {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x8f959f, roughness: 0.5, metalness: 0.3 });
    const endMat = new THREE.MeshStandardMaterial({ color: 0x9aa2ad, roughness: 0.6, metalness: 0.4 });
    const padMat = new THREE.MeshStandardMaterial({ color: 0xc07a3c, roughness: 0.45, metalness: 0.6 });
    for (const s of sources) {
      if (!s.matched || !isFinite(s.xMm)) continue;
      const bw = Math.max(0.7, 2 * Math.sqrt(Math.max(s.areaMm2, 0.2) / Math.PI) * 1.35);
      const bh = bw * 0.62;
      const bh2 = 0.55;                      // 体块高度（0603 实高 0.45～0.5mm，示意略放大到 0.55 便于辨认）
      const cx = s.xMm - grid.originXmm - w / 2;
      const cz = s.yMm - grid.originYmm - h / 2;
      const gx = Math.round((s.xMm - grid.originXmm) / step - 0.5);
      const gy = Math.round((s.yMm - grid.originYmm) / step - 0.5);
      const y0 = (gx >= 0 && gx < nx && gy >= 0 && gy < ny) ? reliefAt(tempC[gy * nx + gx]) : 0;
      const bodyGeo = new THREE.BoxGeometry(bw, bh2, bh);
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.set(cx, y0 + bh2 / 2 + 0.01, cz);
      parts.add(body);
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(bodyGeo),
        new THREE.LineBasicMaterial({ color: 0x2a2f38, transparent: true, opacity: 0.9 })
      );
      outline.position.copy(body.position);
      parts.add(outline);
      for (const sx of [-1, 1]) {
        const cap = new THREE.Mesh(new THREE.BoxGeometry(bw * 0.16, bh2 * 0.9, bh * 0.94), endMat);
        cap.position.set(cx + sx * bw * 0.42, y0 + bh2 / 2 + 0.012, cz);
        parts.add(cap);
        const pad = new THREE.Mesh(new THREE.BoxGeometry(bw * 0.26, 0.02, bh * 0.9), padMat);
        pad.position.set(cx + sx * bw * 0.44, y0 - yEps + 0.006, cz);
        parts.add(pad);
      }
    }
  })();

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
    return sp;
  }

  const pins = new THREE.Group();
  scene.add(pins);
  function buildPins() {
    while (pins.children.length) pins.remove(pins.children[0]);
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
      const y0 = reliefAt(hp.tempC);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(u * 1.05, u * 1.55, 40),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthTest: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(cx, y0 + 0.004, cz);
      pins.add(ring);
      const geom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(cx, y0, cz),
        new THREE.Vector3(cx, y0 + u * (2.0 + hp.rank * 0.7), cz),
      ]);
      pins.add(new THREE.Line(geom, new THREE.LineBasicMaterial({ color: 0xffb27a, transparent: true, opacity: 0.9 })));
      const sp = labelSprite(hp.tempC.toFixed(1) + '℃', '#' + hp.rank + ' ' + (hp.nearNet ? hp.nearNet + ' 走线' : (hp.nearPart || '')));
      sp.position.set(cx, y0 + u * (3.0 + hp.rank * 0.7), cz);
      pins.add(sp);
    }
  }
  buildPins();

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
    view.theta = Math.PI * 0.26; view.phi = Math.PI * 0.36; view.radius = diag * 1.32; applyCamera();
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

  // 起伏倍率：只改顶点高度，颜色与温度数据不动
  function applyEx(k) {
    reliefK = k;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        hpos.setY(iy * nx + ix, reliefAt(tempC[iy * nx + ix]));
      }
    }
    hpos.needsUpdate = true;
    heatGeo.computeVertexNormals();
    scene.remove(skirt);
    skirt = makeSkirt();
    skirt.visible = k > 0;
    scene.add(skirt);
    buildPins();
  }
  document.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-ex]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', 'true');
    applyEx(Number(b.dataset.ex));
  }));

  // 走线层：不是叠在图上看，而是两种"底片"切换
  function setCopper(on) {
    copperPlane.visible = on;
    heat.visible = !on;
    if (skirt) skirt.visible = !on && reliefK > 0;
    btnCopper.setAttribute('aria-pressed', String(on));
  }
  const btnCopper = document.getElementById('btn-copper');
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

  // ---- 渲染参数（录视频用）：?ui=0&theta=45&phi=64&ex=1&cap=文字&copper=1
  //      同一份 HTML、同一组参数 → 同一帧，逐帧截出来再拿 ffmpeg 拼，视频就不用手剪。
  const Q = new URLSearchParams(location.search);
  if (Q.get('ui') === '0') {
    document.querySelectorAll('.panel, #hint').forEach((e) => { e.style.display = 'none'; });
  }
  if (Q.get('theta')) view.theta = (Number(Q.get('theta')) * Math.PI) / 180;
  if (Q.get('phi')) view.phi = (Number(Q.get('phi')) * Math.PI) / 180;
  if (Q.get('r')) view.radius = diag * Number(Q.get('r'));
  if (Q.get('ex') != null && Q.get('ex') !== '') {
    const k = Number(Q.get('ex'));
    applyEx(isFinite(k) ? k : 1);
    document.querySelectorAll('[data-ex]').forEach((x) => x.setAttribute('aria-pressed', String(Number(x.dataset.ex) === k)));
  }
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
