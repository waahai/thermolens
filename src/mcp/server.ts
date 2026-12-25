#!/usr/bin/env node
/**
 * ThermoLens MCP Server（stdio，JSON-RPC 2.0，逐行 JSON）
 *
 * 为什么不用 SDK：MCP 的 stdio 传输就是一个"一行一条 JSON-RPC"的管道。
 * 自己实现 60 行比拉一个依赖树更适合"别人 git clone 就能跑"的参赛作品。
 *
 * 暴露四个工具，全部围绕"拿到一块板 → 算出热 → 说清烫在哪 → 出报告"：
 *   inspect_project   工程里有什么（层栈、铜、器件、网络、面积对账）
 *   solve_thermal     解一次温度场，返回统计/能量账/热点/建议
 *   explain_hotspots  用人话解释热点（在哪个器件/哪条网络旁、怎么办）
 *   make_report       出单文件 3D 报告，返回路径
 *
 * 启动：  npx tsx src/mcp/server.ts     （或构建后 node dist/mcp/server.js）
 */
import { createInterface } from 'node:readline';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildPcbModel } from '../parse/pcb.js';
import { solveBoard } from '../model/solve.js';
import { buildFieldFile } from '../model/field.js';
import { DEFAULT_SCENARIO, type Scenario } from '../model/scenario.js';
import { buildReportHtml } from '../report/html.js';
import { adviseTraces } from '../report/advise.js';
import { analyzeVias, type ViaReport } from '../report/via.js';

const SERVER_INFO = { name: 'thermolens', version: '0.8.0' };
const PROTOCOL_VERSION = '2024-11-05';

type Json = Record<string, unknown>;

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Json;
}

const PCBPATH = {
  type: 'string',
  description: '工程目录（含 pcb/*.epcb2）或直接给 .epcb2 文件路径',
};

const SCENARIO_PROPS = {
  projectPath: PCBPATH,
  gridMm: { type: 'number', description: '网格边长（mm），默认 0.2；越小越准越慢' },
  ambientC: { type: 'number', description: '环境温度 ℃，默认 25' },
  hTop: { type: 'number', description: '上表面等效换热系数 W/(m²·K)，默认 12' },
  hBot: { type: 'number', description: '下表面等效换热系数 W/(m²·K)，默认 12' },
  parts: {
    type: 'array',
    description: '发热器件：[{ ref: 器件名或 id, powerW: 功耗W, areaMm2?: 等效面积 }]',
    items: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        powerW: { type: 'number' },
        areaMm2: { type: 'number' },
      },
      required: ['ref', 'powerW'],
    },
  },
  traces: {
    type: 'array',
    description: '载流走线：[{ net: 网络名, currentA: 电流 }]，按真实截面算 I²R',
    items: {
      type: 'object',
      properties: { net: { type: 'string' }, currentA: { type: 'number' } },
      required: ['net', 'currentA'],
    },
  },
  throughThickness: {
    type: 'string',
    enum: ['lumped', 'series'],
    description:
      '面外口径：lumped（默认，整板一个温度节点）或 series（把半板厚 FR4 的串联热阻折进 h，峰值通常高 1~3%）',
  },
};

const TOOLS: ToolDef[] = [
  {
    name: 'inspect_project',
    description:
      '读取嘉立创EDA专业版工程（.eprj3 / .epcb2），返回层栈、每层铜面积、器件与网络清单。用来在求解前确认"解析结果和 EDA 里看到的一致"。',
    inputSchema: { type: 'object', properties: { projectPath: PCBPATH }, required: ['projectPath'] },
  },
  {
    name: 'solve_thermal',
    description:
      '解一次板级稳态温度场（2D 面场 + 面外热阻口径可选，默认集总、可切串联；焊盘按器件位姿入栅格，走线按真实截面算焦耳热）。返回最高/均/最低温、能量账、热点表与 IPC-2221 处置建议。',
    inputSchema: {
      type: 'object',
      properties: { ...SCENARIO_PROPS },
      required: ['projectPath'],
    },
  },
  {
    name: 'explain_hotspots',
    description:
      '把热点翻译成人话：第几热、多少度、离哪个器件/哪条网络最近、按 IPC-2221 该怎么改。适合直接把结果念给用户听。',
    inputSchema: {
      type: 'object',
      properties: { ...SCENARIO_PROPS, topN: { type: 'number', description: '取前几名，默认 3' } },
      required: ['projectPath'],
    },
  },
  {
    name: 'make_report',
    description:
      '生成单文件、离线可开的 3D 热 CT 报告（HTML，three.js 内联）。返回文件路径与体积。',
    inputSchema: {
      type: 'object',
      properties: {
        ...SCENARIO_PROPS,
        outPath: { type: 'string', description: '输出路径，默认 out/thermolens-report.html' },
      },
      required: ['projectPath'],
    },
  },
  {
    name: 'via_whatif',
    description:
      '散热过孔 what-if：给热点处加 N 个过孔能救多少温度。返回的是**上界**（被 series−lumped 的实测差卡住），并先检查对侧有没有铜——没铜会直接告你"先铺铜，过孔无意义"。',
    inputSchema: {
      type: 'object',
      properties: {
        ...SCENARIO_PROPS,
        count: { type: 'number', description: '每个热点放几个过孔，默认 4' },
        drillMm: { type: 'number', description: '过孔钻孔直径 mm，默认 0.3（按整孔铜填满算）' },
        topN: { type: 'number', description: '看前几个热点，默认 3' },
      },
      required: ['projectPath'],
    },
  },
];

function pcbFileOf(projectPath: string): string {
  const p = resolve(projectPath);
  const st = statSync(p);
  if (st.isFile()) return p;
  const dir = resolve(p, 'pcb');
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.epcb2'));
  if (files.length === 0) throw new Error(`${dir} 里没有 .epcb2`);
  return resolve(dir, files.sort()[0]);
}

function scenarioFrom(args: Json, baseName: string): Scenario {
  const parts = Array.isArray(args.parts) ? (args.parts as Json[]) : [];
  const traces = Array.isArray(args.traces) ? (args.traces as Json[]) : [];
  const axial = args.throughThickness === 'series' ? 'series' : 'lumped';
  return {
    ...DEFAULT_SCENARIO,
    name: baseName,
    ambientC: num(args.ambientC, DEFAULT_SCENARIO.ambientC),
    hTop: num(args.hTop, DEFAULT_SCENARIO.hTop),
    hBot: num(args.hBot, DEFAULT_SCENARIO.hBot),
    throughThickness: axial,
    parts: parts.map((p) => ({
      ref: String(p.ref),
      powerW: Number(p.powerW),
      areaMm2: p.areaMm2 == null ? undefined : Number(p.areaMm2),
    })),
    traces: traces.map((t) => ({ net: String(t.net), currentA: Number(t.currentA) })),
  } as Scenario;
}

function num(v: unknown, dflt: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

function runSolve(args: Json) {
  const file = pcbFileOf(String(args.projectPath));
  const grid = num(args.gridMm, 0.2);
  const sc = scenarioFrom(args, 'MCP 工况');
  const r = solveBoard(file, sc, grid);
  const advice = adviseTraces(r.model, sc, r.build.copperThicknessMm);
  return { file, grid, sc, r, advice };
}

function toolInspect(args: Json) {
  const file = pcbFileOf(String(args.projectPath));
  const m = buildPcbModel(file);
  const cu = [...m.copperByLayer.entries()].map(([code, s]) => {
    const layer = m.layers.find((l) => l.code === code);
    return { code, type: layer?.type, name: layer?.name, thicknessMm: layer?.thicknessMm, areaMm2: round(s.areaMm2, 3) };
  });
  return {
    file,
    docUuid: m.docUuid,
    editVersion: m.editVersion,
    bboxMm: m.bbox
      ? { width: round((m.bbox.maxX - m.bbox.minX) * 0.0254, 2), height: round((m.bbox.maxY - m.bbox.minY) * 0.0254, 2) }
      : null,
    layers: m.layers.filter((l) => l.thicknessMm != null).map((l) => ({
      code: l.code,
      type: l.type,
      name: l.name,
      thicknessMm: l.thicknessMm,
      material: l.material,
    })),
    copper: cu,
    components: m.components.map((c) => ({ id: c.id, name: c.deviceName, xMm: round(c.xMil * 0.0254, 2), yMm: round(c.yMil * 0.0254, 2), angle: c.angle })),
    nets: m.nets,
    warnings: m.warnings,
  };
}

function toolSolve(args: Json) {
  const { grid, sc, r, advice } = runSolve(args);
  return {
    grid: { nx: r.raster.nx, ny: r.raster.ny, stepMm: grid },
    board: {
      thicknessMm: round(r.build.boardThicknessMm, 4),
      copperThicknessMm: round(r.build.copperThicknessMm, 4),
      throughThickness: r.build.throughThickness,
      hEffTop: round(r.build.hEffTop, 3),
      hEffBot: round(r.build.hEffBot, 3),
      rZetaM2KPerW: round(r.build.rZetaM2KPerW, 8),
    },
    stats: {
      minC: round(r.stats.minC, 2),
      meanC: round(r.stats.meanC, 2),
      maxC: round(r.stats.maxC, 2),
      ambientC: sc.ambientC,
      totalPowerW: round(r.stats.totalPowerW, 4),
      traceJouleW: round(r.build.traceJouleW, 4),
    },
    balance: {
      sourceW: round(r.fvm.balance.sourceW, 4),
      surfaceW: round(r.fvm.balance.surfaceW, 4),
      dirichletW: round(r.fvm.balance.dirichletW, 4),
      relativeResidual: round(r.fvm.balance.relativeResidual, 6),
    },
    hotspots: r.hotspots.map((h) => ({
      rank: h.rank,
      tempC: round(h.tempC, 2),
      riseC: round(h.riseC, 2),
      xMm: round(h.xMm, 2),
      yMm: round(h.yMm, 2),
      nearPart: h.nearPart,
      nearNet: h.nearNet,
    })),
    advice: advice.map((a) => ({
      net: a.net,
      currentA: a.currentA,
      widthMil: round(a.widthMil, 1),
      widthFor10C: round(a.widthFor10C, 1),
      verdict: a.verdict,
      suggestion: a.suggestion,
    })),
    warnings: [...r.model.warnings, ...r.raster.warnings, ...r.build.warnings],
  };
}

function toolExplain(args: Json) {
  const { sc, r, advice } = runSolve(args);
  const topN = Math.max(1, Math.min(8, num(args.topN, 3)));
  const lines: string[] = [];
  lines.push(
    `这块板在环境 ${sc.ambientC}℃ 下，总发热 ${r.stats.totalPowerW.toFixed(3)}W，` +
      `最高 ${r.stats.maxC.toFixed(1)}℃、均温 ${r.stats.meanC.toFixed(1)}℃（${r.raster.nx}×${r.raster.ny} 格 @ ${r.raster.stepMm}mm）。`,
  );
  for (const h of r.hotspots.slice(0, topN)) {
    const where = h.nearNet ? `${h.nearNet} 网络走线旁` : h.nearPart ? `${h.nearPart} 附近` : '板中部';
    lines.push(
      `第 ${h.rank} 热：${h.tempC.toFixed(1)}℃（比环境高 ${h.riseC.toFixed(1)}K），在 ${where}，` +
        `坐标 (${h.xMm.toFixed(1)}, ${h.yMm.toFixed(1)})mm${h.isLocalMax ? '，是局部极大' : ''}。`,
    );
  }
  if (advice.length) {
    lines.push('处置建议：');
    for (const a of advice) lines.push(`· ${a.net} ${a.currentA}A、${a.widthMil.toFixed(0)}mil：${a.suggestion}`);
  } else {
    lines.push('工况里没有电流，所以没有走线载流建议；若要问载流能力，请在 traces 里给网络电流。');
  }
  lines.push(
    `口径：2D 面场解 + 面外${r.build.throughThickness === 'series' ? `串联热阻（R''=${(r.build.rZetaM2KPerW * 1e3).toFixed(2)}e-3，h_eff ${r.build.hEffTop.toFixed(1)}）` : '集总（忽略面外温差）'}，${r.raster.stepMm}mm 网格；能量残差 ${(r.fvm.balance.relativeResidual * 100).toFixed(4)}%。`,
  );
  return { text: lines.join('\n'), stats: { maxC: round(r.stats.maxC, 2), meanC: round(r.stats.meanC, 2) } };
}

function toolVias(args: Json) {
  const file = pcbFileOf(String(args.projectPath));
  const sc = scenarioFrom(args, 'MCP 工况');
  const rep: ViaReport = analyzeVias(file, sc, num(args.gridMm, 0.2), {
    count: num(args.count, 4),
    drillMm: num(args.drillMm, 0.3),
    topN: num(args.topN, 3),
  });
  const tag: Record<ViaReport['rows'][number]['verdict'], string> = {
    'no-bottom-copper': '先铺铜',
    negligible: '不值得',
    'worth-it': '可以加',
  };
  const lines = rep.rows.map(
    (r) =>
      `#${r.rank} ${r.tempSeriesC.toFixed(1)}℃ · 面外上界 ${r.capK.toFixed(2)}K · ` +
      `对侧铜 ${(r.farSideCoverage * 100).toFixed(1)}% · 可期 ${r.recoverableK.toFixed(2)}K · ${tag[r.verdict]}`,
  );
  if (!lines.length) {
    lines.push('这个工况下没有热点（板子没热起来）。先在 parts / traces 里给出功耗或电流，再看过孔收益。');
  }
  lines.push(`全板可期最大降幅 ${rep.bestRecoverableK.toFixed(2)}K（上界，不是预测值）`);
  for (const r of rep.rows) lines.push(`· #${r.rank} ${r.reason}`);
  return { report: rep, text: lines.join('\n') };
}

function toolReport(args: Json) {
  const { sc, r, advice } = runSolve(args);
  const outPath = resolve(String(args.outPath ?? 'out/thermolens-report.html'));
  const html = buildReportHtml(buildFieldFile(r, sc), {
    advice: advice.map((a) => `${a.net} ${a.currentA}A · ${a.widthMil.toFixed(0)}mil · ${a.suggestion}`),
  });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, 'utf8');
  return {
    path: outPath,
    bytes: Buffer.byteLength(html, 'utf8'),
    maxC: round(r.stats.maxC, 2),
    hint: '单文件 HTML，断网双击即开：拖动旋转、滚轮缩放、可切视角与抬高倍率',
  };
}

function round(v: number, d: number): number {
  return Number(v.toFixed(d));
}

function textResult(text: string, extra?: Json) {
  return { content: [{ type: 'text', text }], structuredContent: extra ?? { text } };
}

function handle(method: string, params: Json): Json {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      };
    case 'tools/list':
      return { tools: TOOLS };
    case 'tools/call': {
      const name = String(params.name);
      const args = (params.arguments ?? {}) as Json;
      try {
        if (name === 'inspect_project') {
          const out = toolInspect(args);
          return textResult(
            `工程 ${out.file}\n铜层 ${out.copper.length} 层 · 器件 ${out.components.length} 个 · 网络 ${out.nets.length} 条\n` +
              out.copper.map((c) => `  ${c.name}: ${c.areaMm2}mm²`).join('\n'),
            out,
          );
        }
        if (name === 'solve_thermal') {
          const out = toolSolve(args);
          return textResult(
            `最高 ${out.stats.maxC}℃ · 均温 ${out.stats.meanC}℃ · 总发热 ${out.stats.totalPowerW}W · ` +
              `能量残差 ${(out.balance.relativeResidual * 100).toFixed(4)}%\n` +
              out.hotspots.slice(0, 3).map((h) => `  #${h.rank} ${h.tempC}℃ @ (${h.xMm}, ${h.yMm}) ${h.nearNet ?? h.nearPart ?? ''}`).join('\n'),
            out,
          );
        }
        if (name === 'explain_hotspots') {
          const out = toolExplain(args);
          return textResult(out.text, out);
        }
        if (name === 'make_report') {
          const out = toolReport(args);
          return textResult(`已写出 ${out.path}（${(out.bytes / 1024).toFixed(0)}KB），最高 ${out.maxC}℃`, out);
        }
        if (name === 'via_whatif') {
          const out = toolVias(args);
          return textResult(out.text, out.report as unknown as Json);
        }
        return { isError: true, content: [{ type: 'text', text: `未知工具：${name}` }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: `执行失败：${(e as Error).message}` }], structuredContent: { error: (e as Error).message } };
      }
    }
    case 'ping':
      return {};
    default:
      throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
  }
}

function send(msg: Json): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: Json;
  try {
    req = JSON.parse(trimmed) as Json;
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    return;
  }
  const id = (req.id ?? null) as string | number | null;
  const method = String(req.method ?? '');

  // 通知（没有 id）不回包
  if (id === null && method.startsWith('notifications/')) return;

  try {
    const result = handle(method, (req.params ?? {}) as Json);
    send({ jsonrpc: '2.0', id, result });
  } catch (e) {
    const err = e as Error & { code?: number };
    send({ jsonrpc: '2.0', id, error: { code: err.code ?? -32603, message: err.message } });
  }
});

// 启动提示写到 stderr，stdout 只留协议数据
process.stderr.write(`thermolens MCP server ready · ${PROTOCOL_VERSION} · 4 tools\n`);
