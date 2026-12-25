/**
 * 3D 报告：把一次求解的 field.json 渲染成一张可以转的「热 CT」。
 *
 * 一处刻意的设计：3D 只做**显影**，不做求解。
 * 温度场的每个数字都来自 2D 面场求解器，这里做的只是把它沿厚度方向
 * 立起来、上色、打光。所以报告里写着"像素来自求解器，不是模型画的"。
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
  html, body { margin: 0; height: 100%; overflow: hidden; background: #07080c; }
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
  <div class="note">高度同样按温度抬升（可切换倍率），像素全部来自求解器输出，不是模型生成。</div>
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
    <button data-ex="1" aria-pressed="true">1×</button>
    <button data-ex="2">2×</button>
    <button data-ex="4">4×</button>
    <button id="btn-copper" aria-pressed="true">铺铜</button>
    <button id="btn-spin" aria-pressed="false">自转</button>
  </div>
</div>

<div id="hint">拖动旋转 · 滚轮缩放 · 双击复位</div>

<script>${three}</script>
<script>
const D = ${JSON.stringify(payload)};
(function () {
  const { grid, tempC, copperTop, scale, board } = D;
  const nx = grid.nx, ny = grid.ny, step = grid.stepMm;
  const w = nx * step, h = ny * step;
  const range = Math.max(0.01, scale.max - scale.min);
  const maxRise = Math.max(0.01, scale.max - D.scenario.ambientC);
  const diag = Math.hypot(w, h);
  const u = Math.max(w, h) / 55; // 标注尺度按板子大小定，不能按格宽定（换网格会把标签缩没）
  const baseEx = 0.42 * diag / maxRise; // mm 抬升 / ℃
  let ex = baseEx;

  const app = document.getElementById('app');
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x07080c);

  const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.5, diag * 40);
  const target = new THREE.Vector3(0, diag * 0.13, 0);
  const view = { radius: diag * 1.46, theta: Math.PI * 0.25, phi: Math.PI * 0.34 };

  scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x0a0c12, 0.5));
  const key = new THREE.DirectionalLight(0xffffff, 0.85);
  key.position.set(diag, diag * 1.8, diag * 0.8);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x9fd0ff, 0.18);
  fill.position.set(-diag, diag * 0.6, -diag);
  scene.add(fill);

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

  // ---- 板基（沉金黑绿，仅作空间参照）
  const slabH = Math.max(board.thicknessMm, 0.6) * 1.2;
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(w, slabH, h),
    new THREE.MeshStandardMaterial({ color: 0x123a2c, roughness: 0.75, metalness: 0.15 })
  );
  slab.position.y = -slabH / 2;
  scene.add(slab);

  const wire = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(w, slabH, h)),
    new THREE.LineBasicMaterial({ color: 0x2f6b52 })
  );
  wire.position.y = -slabH / 2;
  scene.add(wire);

  // ---- 热面：一张 nx×ny 的平面网格，顶点高度 = 温度
  const geo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
  const pos = geo.attributes.position;
  const colors = new Float32Array(nx * ny * 3);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const vidx = iy * nx + ix;
      // PlaneGeometry 的顶点按行从 +h/2 往 -h/2 排；这里改成和 field.json 同一套索引
      const t = tempC[iy * nx + ix];
      pos.setXYZ(vidx, -w / 2 + (ix + 0.5) * step, (t - scale.min) * ex, -h / 2 + (iy + 0.5) * step);
      const c = colorAt(t);
      colors[vidx * 3] = c.r; colors[vidx * 3 + 1] = c.g; colors[vidx * 3 + 2] = c.b;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const heat = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, flatShading: false,
  }));
  scene.add(heat);

  // ---- 侧面裙边：把热面和基板之间封起来，看起来像一块"被切开"的板
  function makeSkirt() {
    const segs = [];
    const edge = (idxFn, n) => {
      for (let k = 0; k < n - 1; k++) {
        const a = idxFn(k), b = idxFn(k + 1);
        const t1 = tempC[a], t2 = tempC[b];
        segs.push({ a, b, t1, t2 });
      }
    };
    edge((k) => k, nx);
    edge((k) => (ny - 1) * nx + k, nx);
    edge((k) => k * nx, ny);
    edge((k) => k * nx + nx - 1, ny);
    const verts = [], cols = [];
    for (const s of segs) {
      const ax = -w / 2 + (s.a % nx + 0.5) * step, az = -h / 2 + (Math.floor(s.a / nx) + 0.5) * step;
      const bx = -w / 2 + (s.b % nx + 0.5) * step, bz = -h / 2 + (Math.floor(s.b / nx) + 0.5) * step;
      const ay = (s.t1 - scale.min) * ex, by = (s.t2 - scale.min) * ex;
      const c1 = colorAt(s.t1).multiplyScalar(0.55), c2 = colorAt(s.t2).multiplyScalar(0.55);
      verts.push(ax, ay, az, ax, 0, az, bx, by, bz);
      cols.push(c1.r, c1.g, c1.b, c1.r * 0.6, c1.g * 0.6, c1.b * 0.6, c2.r, c2.g, c2.b);
      verts.push(bx, by, bz, ax, 0, az, bx, 0, bz);
      cols.push(c2.r, c2.g, c2.b, c1.r * 0.6, c1.g * 0.6, c1.b * 0.6, c2.r * 0.6, c2.g * 0.6, c2.b * 0.6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  }
  let skirt = makeSkirt();
  scene.add(skirt);

  // ---- 铺铜底图（可关）：灰度表示该格铜占比
  const cuGeo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
  const cuPos = cuGeo.attributes.position;
  const cuCol = new Float32Array(nx * ny * 3);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const vidx = iy * nx + ix;
      const f = Math.min(1, copperTop[iy * nx + ix]);
      cuPos.setXYZ(vidx, -w / 2 + (ix + 0.5) * step, 0.001, -h / 2 + (iy + 0.5) * step);
      const g2 = 0.05 + 0.62 * Math.pow(f, 0.6);
      cuCol[vidx * 3] = g2; cuCol[vidx * 3 + 1] = g2 * 1.02; cuCol[vidx * 3 + 2] = g2 * 0.92;
    }
  }
  cuGeo.setAttribute('color', new THREE.BufferAttribute(cuCol, 3));
  const copperPlane = new THREE.Mesh(cuGeo, new THREE.MeshBasicMaterial({ vertexColors: true }));
  copperPlane.visible = false;
  scene.add(copperPlane);

  // ---- 热点：一根竖针 + 一个温度标签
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
    sp.scale.set(u * 9, u * 3.4, 1);
    return sp;
  }

  const pins = new THREE.Group();
  scene.add(pins);
  function buildPins() {
    while (pins.children.length) pins.remove(pins.children[0]);
    // 只标"互不相邻"的前几名：两个 0603 相隔 0.8mm，逐条标会糊成一团
    const picked = [];
    for (const hp of D.hotspots) {
      if (picked.length >= 3) break;
      if (picked.every((q) => Math.hypot(q.xMm - hp.xMm, q.yMm - hp.yMm) > u * 12)) picked.push(hp);
    }
    const top = picked;
    const mat = new THREE.LineBasicMaterial({ color: 0xffb27a, transparent: true, opacity: 0.85 });
    for (const hp of top) {
      // field.json 里热点坐标是板坐标(mm)；换算到网格下标：下标 = (坐标 - 原点)/格宽 - 0.5
      const gx = Math.round((hp.xMm - grid.originXmm) / step - 0.5);
      const gy = Math.round((hp.yMm - grid.originYmm) / step - 0.5);
      const cx = -w / 2 + (gx + 0.5) * step;
      const cz = -h / 2 + (gy + 0.5) * step;
      const yTop = (hp.tempC - scale.min) * ex;
      const geom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(cx, yTop, cz),
        new THREE.Vector3(cx, yTop + u * (1.2 + hp.rank * 0.6), cz),
      ]);
      pins.add(new THREE.Line(geom, mat));
      const sp = labelSprite(hp.tempC.toFixed(1) + '℃', '#' + hp.rank + ' ' + (hp.nearNet ? hp.nearNet + ' 走线' : (hp.nearPart || '')));
      sp.position.set(cx, yTop + u * (2.2 + hp.rank * 0.6), cz);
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
    view.theta = Math.PI * 0.25; view.phi = Math.PI * 0.34; view.radius = diag * 1.46; applyCamera();
  });

  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-view]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', 'true');
    const v = b.dataset.view;
    if (v === 'top') { view.phi = 0.03; view.theta = Math.PI * 0.5; }
    if (v === 'iso') { view.phi = Math.PI * 0.32; view.theta = Math.PI * 0.25; }
    if (v === 'side') { view.phi = Math.PI * 0.42; view.theta = Math.PI * 0.02; }
    applyCamera();
  }));

  // 倍率：改高度属性，几何和颜色不动
  function applyEx(k) {
    ex = baseEx * k;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const vidx = iy * nx + ix;
        pos.setY(vidx, (tempC[iy * nx + ix] - scale.min) * ex);
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    scene.remove(skirt);
    skirt = makeSkirt();
    scene.add(skirt);
    buildPins();
  }
  document.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-ex]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', 'true');
    applyEx(Number(b.dataset.ex));
  }));

  const btnCopper = document.getElementById('btn-copper');
  btnCopper.addEventListener('click', () => {
    copperPlane.visible = !copperPlane.visible;
    btnCopper.setAttribute('aria-pressed', String(copperPlane.visible));
  });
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

  // ---- 渲染参数（录视频用）：?ui=0&theta=45&phi=58&ex=2&cap=文字
  //      同一份 HTML、同一组参数 → 同一帧，逐帧截出来再拿 ffmpeg 拼，视频就不用手剪。
  const Q = new URLSearchParams(location.search);
  if (Q.get('ui') === '0') {
    document.querySelectorAll('.panel, #hint').forEach((e) => { e.style.display = 'none'; });
  }
  if (Q.get('theta')) view.theta = (Number(Q.get('theta')) * Math.PI) / 180;
  if (Q.get('phi')) view.phi = (Number(Q.get('phi')) * Math.PI) / 180;
  if (Q.get('r')) view.radius = diag * Number(Q.get('r'));
  if (Q.get('ex')) applyEx(Number(Q.get('ex')));
  if (Q.get('copper') === '1') { copperPlane.visible = true; btnCopper.setAttribute('aria-pressed', 'true'); }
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
