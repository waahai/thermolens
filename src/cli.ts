#!/usr/bin/env node
/**
 * thermolens CLI（v0.1）
 *
 *   thermolens inspect <工程目录 | .epcb2 文件> [--json]
 *
 * inspect 回答一个问题：这个工程到底有什么——几层、每层铜多少、器件与网络多少。
 * 它是后续 thermal solve 的前置自检，也是"解析结果与 EDA 所见一致"这条验收的依据。
 */
import { readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { buildPcbModel, type PcbModel } from './parse/pcb.js';
import { MIL_TO_MM } from './geom/path.js';
import { rasterizeCopper } from './raster/copper.js';
import { loadScenario, type Scenario } from './model/scenario.js';
import { solveBoard, type SolveResult } from './model/solve.js';
import { buildFieldFile, writeFieldFile } from './model/field.js';
import { buildReportHtml } from './report/html.js';
import { runChecks, printChecks } from './report/check.js';
import { adviseTraces, formatAdvice } from './report/advise.js';
import { analyzeVias, fmtPct, type ViaReport } from './report/via.js';

const USAGE = `thermolens v0.4

用法:
  thermolens inspect <工程目录|.epcb2> [--json]      解析并打印层栈与每层铜面积
  thermolens raster  <工程目录|.epcb2> [--grid 0.5]  栅格化铜几何并核对面积
  thermolens solve   <工程目录|.epcb2> --scenario <工况.json> [--grid 0.2] [--out field.json] [--json]
                                                     求解板级稳态温度场并定位热点
  thermolens report  <工程目录|.epcb2> --scenario <工况.json> [--grid 0.2] [--out report.html] [--clip-p99]
                                                     出单文件 3D 热 CT 报告（离线可看）
  thermolens check   <工程目录|.epcb2> --scenario <工况.json> [--grid 0.2]
                                                     一条命令跑完能量账/焦耳热/面积/网格收敛/热点判定
  thermolens vias    <工程目录|.epcb2> --scenario <工况.json> [--grid 0.2] [--count 4] [--drill 0.3] [--top 3]
                                                     散热过孔 what-if：该不该加、加了最多降多少（给上界）
  thermolens --help

示例:
  thermolens inspect ./examples/03-real-board
  thermolens raster  ./examples/03-real-board --grid 0.2
  thermolens solve   ./examples/03-real-board --scenario ./examples/03-real-board/scenario.json --grid 0.2
  thermolens report  ./examples/03-real-board --scenario ./examples/03-real-board/scenario.json --grid 0.2
  thermolens check   ./examples/02-trace-current --scenario ./examples/02-trace-current/scenario.json --grid 0.2
  thermolens vias    ./examples/03-real-board --scenario ./examples/03-real-board/scenario.json --grid 0.2
`;

function findPcbFiles(target: string): string[] {
  const st = statSync(target);
  if (st.isFile()) return [target];

  const pcbDir = join(target, 'pcb');
  const scanDir = (() => {
    try {
      return statSync(pcbDir).isDirectory() ? pcbDir : target;
    } catch {
      return target;
    }
  })();

  const out: string[] = [];
  for (const name of readdirSync(scanDir)) {
    if (name.toLowerCase().endsWith('.epcb2')) out.push(join(scanDir, name));
  }
  if (out.length === 0) {
    throw new Error(`在 ${scanDir} 里没有找到 .epcb2 文件`);
  }
  return out.sort();
}

function fmt(n: number, digits = 2): string {
  return n.toFixed(digits);
}

function printHuman(model: PcbModel): void {
  const b = model.bbox;
  const w = b ? (b.maxX - b.minX) * MIL_TO_MM : 0;
  const h = b ? (b.maxY - b.minY) * MIL_TO_MM : 0;

  console.log(`工程文件   ${model.source}`);
  console.log(`PCB 文档   uuid=${model.docUuid || '-'}  editVersion=${model.editVersion || '-'}`);
  if (b) {
    console.log(`铜几何包围盒 ${fmt(w, 2)} × ${fmt(h, 2)} mm`);
  }
  console.log(
    `器件 ${model.components.length} 个 · 网络 ${model.nets.length} 条 · 层 ${model.layers.length} 层`,
  );
  console.log('');

  const head = ['层码', '类型', '名称', '介质厚(mm)', '材料', '铜面积(mm²)'];
  const rows: string[][] = [];
  let totalArea = 0;
  for (const l of model.layers) {
    const c = model.copperByLayer.get(l.code);
    const area = c?.areaMm2 ?? 0;
    totalArea += area;
    if (!c && l.thicknessMm == null) continue; // 纯机械层不占版面
    rows.push([
      String(l.code),
      l.type,
      l.name,
      l.thicknessMm != null ? fmt(l.thicknessMm, 3) : '-',
      l.material ?? '-',
      c ? fmt(area, 1) : '-',
    ]);
  }

  const widths = head.map((h2, i) =>
    Math.max(strWidth(h2), ...rows.map((r) => strWidth(r[i] ?? ''))),
  );
  const pad = (s: string, w2: number) => s + ' '.repeat(Math.max(0, w2 - strWidth(s)));

  console.log(head.map((h2, i) => pad(h2, widths[i])).join('  '));
  console.log(widths.map((w2) => '-'.repeat(w2)).join('  '));
  for (const r of rows) {
    console.log(r.map((c, i) => pad(c, widths[i])).join('  '));
  }
  console.log('');
  console.log(`铜面积合计 ${fmt(totalArea, 1)} mm²`);

  if (model.warnings.length) {
    console.log('');
    for (const w2 of model.warnings) console.log(`! ${w2}`);
  }
}

/** 粗略的终端显示宽度：CJK 记 2 */
function strWidth(s: string): number {
  let n = 0;
  for (const ch of s) {
    n += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  }
  return n;
}

function printRaster(model: PcbModel, stepMm: number): void {
  const r = rasterizeCopper(model, stepMm);
  const boardW = (r.nx - 2) * stepMm;
  const boardH = (r.ny - 2) * stepMm;
  console.log(`工程文件   ${model.source}`);
  console.log(`网格       ${r.nx} × ${r.ny} 格 @ ${stepMm}mm（约 ${boardW.toFixed(1)} × ${boardH.toFixed(1)} mm）`);
  console.log('');
  console.log('层码  名称                    模型面积(mm²)  栅格面积(mm²)  偏差     有铜格数');
  console.log('----  ----------------------  ------------  ------------  -------  --------');
  for (const l of model.layers) {
    const stat = model.copperByLayer.get(l.code);
    const ras = r.layers.get(l.code);
    if (!stat && !ras) continue;
    const modelArea = stat?.areaMm2 ?? 0;
    const rasterArea = ras?.coveredAreaMm2 ?? 0;
    const diff = modelArea > 0 ? ((rasterArea - modelArea) / modelArea) * 100 : 0;
    console.log(
      [
        String(l.code).padEnd(4),
        (l.name || '-').padEnd(22),
        modelArea.toFixed(2).padStart(12),
        rasterArea.toFixed(2).padStart(12),
        `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}%`.padStart(7),
        String(ras?.cellsWithCopper ?? 0).padStart(8),
      ].join('  '),
    );
  }
  const a = r.accounting;
  const pct = (model: number, raster: number) =>
    model > 0 ? `${raster >= model ? '+' : ''}${(((raster - model) / model) * 100).toFixed(1)}%` : '-';
  console.log('');
  console.log('面积自检（按图元类别，避免把"重叠"当"误差"）');
  console.log(
    `  走线   解析 ${a.linesModelMm2.toFixed(2)} mm²（按段累加，栅格前后恒等）`,
  );
  console.log(
    `  焊盘   解析 ${a.padsModelMm2.toFixed(2)} mm² → 单独栅格 ${a.padsRasterMm2.toFixed(2)} mm²（${pct(a.padsModelMm2, a.padsRasterMm2)}）`,
  );
  console.log(
    `  实铺铜 解析 ${a.poursModelMm2.toFixed(2)} mm² → 单独栅格 ${a.poursRasterMm2.toFixed(2)} mm²（${pct(a.poursModelMm2, a.poursRasterMm2)}）`,
  );
  console.log(
    `  重叠   三类相加比栅格并集多 ${a.overlapMm2.toFixed(2)} mm²` +
      `（焊盘压在走线端点、铺铜压在焊盘上，属物理重叠，不是误差）`,
  );
  if (r.warnings.length) {
    console.log('');
    for (const w of r.warnings) console.log(`! ${w}`);
  }
}

function printVias(rep: ViaReport): void {
  console.log(`散热过孔 what-if · 「${rep.scenario}」`);
  console.log(`工程文件   ${rep.board}`);
  console.log(`网格       ${rep.gridMm}mm · 对侧层 ${rep.farSideLayer} · 每点 ${rep.via.count} 个 ${rep.via.drillMm}mm 过孔（单孔 ${rep.via.singleViaAreaMm2}mm²）`);
  console.log('');
  console.log('热点  集总(℃)  串联(℃)  上界(K)  对侧铜覆盖  并联掉  可期(K)  结论');
  console.log('----  --------  --------  -------  ----------  ------  -------  ----');
  const tag = {
    'no-bottom-copper': '先铺铜',
    negligible: '不值得',
    'worth-it': '可以加',
  } as const;
  for (const r of rep.rows) {
    console.log(
      [
        String(r.rank).padEnd(4),
        r.tempLumpedC.toFixed(2).padStart(8),
        r.tempSeriesC.toFixed(2).padStart(8),
        r.capK.toFixed(2).padStart(7),
        `${(r.farSideCoverage * 100).toFixed(1)}%`.padStart(10),
        fmtPct(r.bypassFraction).split('（')[0].padStart(6),
        r.recoverableK.toFixed(2).padStart(7),
        tag[r.verdict],
      ].join('  '),
    );
  }
  console.log('');
  for (const r of rep.rows) console.log(`#${r.rank} ${r.reason}`);
  console.log('');
  console.log(`全板可期最大降幅  ${rep.bestRecoverableK.toFixed(2)}K（上界，不是预测值）`);
  console.log('');
  for (const n of rep.notes) console.log(`· ${n}`);
}

function printSolve(r: SolveResult, sc: Scenario, outPath?: string): void {
  const b = r.build;
  const bal = r.fvm.balance;
  console.log(`板级稳态温度场 · 工况「${sc.name}」`);
  console.log(`工程文件   ${r.model.source}`);
  console.log(
    `网格       ${r.raster.nx} × ${r.raster.ny} 格 @ ${r.raster.stepMm}mm · ` +
      `板厚 ${b.boardThicknessMm.toFixed(3)}mm（铜 ${b.copperThicknessMm.toFixed(3)}mm）`,
  );
  console.log(
    `边界       环境 ${sc.ambientC}℃ · 对流 ${sc.hTop}/${sc.hBot} W/(m²·K) · ` +
      `k_FR4 ${sc.kFr4} / k_Cu ${sc.kCu} W/(m·K)`,
  );
  if (b.throughThickness === 'series') {
    console.log(
      `面外       串联热阻 R''=${(b.rZetaM2KPerW * 1e3).toFixed(3)}e-3 K·m²/W（半板厚 FR4）· ` +
        `等效对流 ${b.hEffTop.toFixed(2)}/${b.hEffBot.toFixed(2)} W/(m²·K)`,
    );
  } else {
    console.log(`面外       集总（整板一个温度节点，忽略面外温差；加 --axial series 可看偏差）`);
  }
  const devicePower = b.sources.reduce((s, x) => s + x.powerW, 0);
  console.log(
    `功耗       器件 ${devicePower.toFixed(3)}W + 走线 ${b.traceJouleW.toFixed(3)}W = ` +
      `${(devicePower + b.traceJouleW).toFixed(3)}W`,
  );
  console.log(
    `能量账     输入 ${bal.sourceW.toFixed(4)}W / 表面散热 ${bal.surfaceW.toFixed(4)}W / ` +
      `定温注入 ${bal.dirichletW.toFixed(4)}W / 残差 ${bal.residualW.toFixed(5)}W` +
      `（${(bal.relativeResidual * 100).toFixed(3)}%）`,
  );
  console.log(
    `温度       min ${r.stats.minC.toFixed(1)}℃ · mean ${r.stats.meanC.toFixed(1)}℃ · ` +
      `max ${r.stats.maxC.toFixed(1)}℃ · 收敛 ${r.fvm.iterations} 次迭代`,
  );
  console.log('');
  console.log('热点  温度(℃)  温升(℃)  位置(mm)         最近');
  console.log('----  --------  -------  ---------------  --------');
  for (const h of r.hotspots) {
    console.log(
      [
        String(h.rank).padEnd(4),
        h.tempC.toFixed(2).padStart(8),
        h.riseC.toFixed(2).padStart(7),
        `${h.xMm.toFixed(2)}, ${h.yMm.toFixed(2)}`.padStart(15),
        (h.nearNet ? `${h.nearNet} 走线` : (h.nearPart ?? '-')).slice(0, 24),
      ].join('  '),
    );
  }
  const advice = formatAdvice(adviseTraces(r.model, sc, b.copperThicknessMm));
  if (advice.length) {
    console.log('');
    console.log('建议');
    for (const line of advice) console.log(`  ${line}`);
  }
  if (outPath) console.log(`\n已写出 ${outPath}`);
  const warns = [...r.model.warnings, ...r.raster.warnings, ...b.warnings];
  if (warns.length) {
    console.log('');
    for (const w of warns) console.log(`! ${w}`);
  }
}

function main(argv: string[]): number {
  const args = argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return args.length === 0 ? 1 : 0;
  }

  const cmd = args[0];
  const rest = args.slice(1);
  const asJson = rest.includes('--json');

  // --grid 0.5 / --grid=0.5，两种写法都吃
  let stepMm = 0.5;
  let gridSkipIndex = -1;
  const gi = rest.findIndex((a) => a === '--grid' || a.startsWith('--grid='));
  if (gi >= 0) {
    const token = rest[gi];
    const value = token.includes('=') ? token.slice(token.indexOf('=') + 1) : rest[gi + 1];
    if (!token.includes('=')) gridSkipIndex = gi + 1;
    const v = Number(value);
    if (Number.isFinite(v) && v > 0) stepMm = v;
    else {
      console.error(`--grid 需要一个正数（单位 mm），收到：${value}\n`);
      return 1;
    }
  }

  const optSkipIndex = (flag: string): number => {
    const k = rest.findIndex((a) => a === flag);
    return k >= 0 ? k + 1 : -1;
  };
  const optValue = (flag: string): string | undefined => {
    const k = rest.findIndex((a) => a === flag || a.startsWith(flag + '='));
    if (k < 0) return undefined;
    const token = rest[k];
    return token.includes('=') ? token.slice(token.indexOf('=') + 1) : rest[k + 1];
  };

  const axial = optValue('--axial');
  if (axial && axial !== 'lumped' && axial !== 'series') {
    console.error(`--axial 只接受 lumped 或 series，收到：${axial}\n`);
    return 1;
  }
  const withAxial = (s: Scenario): Scenario =>
    axial ? { ...s, throughThickness: axial as 'lumped' | 'series' } : s;

  const target = rest.find(
    (a, i) =>
      !a.startsWith('--') &&
      i !== gridSkipIndex &&
      i !== optSkipIndex('--scenario') &&
      i !== optSkipIndex('--out') &&
      i !== optSkipIndex('--axial'),
  );

  if (cmd !== 'inspect' && cmd !== 'raster' && cmd !== 'solve' && cmd !== 'report' && cmd !== 'check' && cmd !== 'vias') {
    console.error(`未知命令：${cmd}\n`);
    console.log(USAGE);
    return 1;
  }
  if (!target) {
    console.error(`${cmd} 需要一个工程目录或 .epcb2 文件路径\n`);
    return 1;
  }

  if (cmd === 'check') {
    const scenarioPath = optValue('--scenario');
    if (!scenarioPath) {
      console.error('check 需要一个工况文件：--scenario <path.json>\n');
      console.log(USAGE);
      return 1;
    }
    let sc;
    try {
      sc = withAxial(loadScenario(scenarioPath));
    } catch (e) {
      console.error(`工况文件读不了：${(e as Error).message}`);
      return 1;
    }
    const file = findPcbFiles(target)[0];
    try {
      const rep = runChecks(file, sc, stepMm);
      console.log(`验收自检 · ${sc.name}`);
      console.log(`工程文件   ${file}`);
      console.log('');
      printChecks(rep);
      return rep.passed ? 0 : 3;
    } catch (e) {
      console.error(`${file}: ${(e as Error).message}`);
      return 2;
    }
  }

  if (cmd === 'vias') {
    const scenarioPath = optValue('--scenario');
    if (!scenarioPath) {
      console.error('vias 需要一个工况文件：--scenario <path.json>\n');
      console.log(USAGE);
      return 1;
    }
    let sc;
    try {
      sc = loadScenario(scenarioPath);
    } catch (e) {
      console.error(`工况文件读不了：${(e as Error).message}`);
      return 1;
    }
    const file = findPcbFiles(target)[0];
    const count = Number(optValue('--count') ?? 4);
    const drill = Number(optValue('--drill') ?? 0.3);
    const topN = Number(optValue('--top') ?? 3);
    try {
      const rep = analyzeVias(file, sc, stepMm, { count, drillMm: drill, topN });
      printVias(rep);
      return 0;
    } catch (e) {
      console.error(`${file}: ${(e as Error).message}`);
      return 2;
    }
  }

  if (cmd === 'report') {
    const scenarioPath = optValue('--scenario');
    if (!scenarioPath) {
      console.error('report 需要一个工况文件：--scenario <path.json>\n');
      console.log(USAGE);
      return 1;
    }
    const outPath = optValue('--out') ?? join('out', 'thermolens-report.html');
    let sc;
    try {
      sc = withAxial(loadScenario(scenarioPath));
    } catch (e) {
      console.error(`工况文件读不了：${(e as Error).message}`);
      return 1;
    }
    const files = findPcbFiles(target);
    const file = files[0];
    try {
      const r = solveBoard(file, sc, stepMm);
      const advice = adviseTraces(r.model, sc, r.build.copperThicknessMm).map(
        (a) => `${a.net} ${a.currentA}A · ${a.widthMil.toFixed(0)}mil · ${a.suggestion}`,
      );
      const html = buildReportHtml(buildFieldFile(r, sc), {
        sourceFile: file,
        clipP99: rest.includes('--clip-p99'),
        advice,
        // 板上所有器件都画出来（不只是这次发热的），否则板子看起来是空的
        parts: r.model.components.map((c) => ({
          xMm: c.xMil * MIL_TO_MM,
          yMm: c.yMil * MIL_TO_MM,
          angle: c.angle,
          name: c.deviceName,
          areaMm2: c.padAreaMm2 ?? 1,
          powerW: sc.parts.find((p) => p.ref === c.id)?.powerW ?? 0,
        })),
      });
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, html, 'utf8');
      const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(0);
      console.log(`3D 热 CT 报告 · ${sc.name}`);
      console.log(
        `温度       min ${r.stats.minC.toFixed(1)}℃ · mean ${r.stats.meanC.toFixed(1)}℃ · max ${r.stats.maxC.toFixed(1)}℃`,
      );
      console.log(`已写出 ${outPath}（${kb} KB，单文件、离线可开）`);
      if (files.length > 1) console.log(`! 工程里有 ${files.length} 个 .epcb2，只画了 ${file}`);
    } catch (e) {
      console.error(`${file}: ${(e as Error).message}`);
      return 2;
    }
    return 0;
  }

  if (cmd === 'solve') {
    const scenarioPath = optValue('--scenario');
    if (!scenarioPath) {
      console.error('solve 需要一个工况文件：--scenario <path.json>\n');
      console.log(USAGE);
      return 1;
    }
    const outPath = optValue('--out');
    let sc;
    try {
      sc = withAxial(loadScenario(scenarioPath));
    } catch (e) {
      console.error(`工况文件读不了：${(e as Error).message}`);
      return 1;
    }
    let failed = false;
    for (const f of findPcbFiles(target)) {
      try {
        const r = solveBoard(f, sc, stepMm);
        if (asJson || outPath) {
          if (outPath) {
            writeFieldFile(outPath, r, sc);
          }
        }
        if (asJson) {
          console.log(JSON.stringify(buildFieldFile(r, sc), null, 2));
        } else {
          printSolve(r, sc, outPath);
        }
      } catch (e) {
        console.error(`${f}: ${(e as Error).message}`);
        failed = true;
      }
    }
    return failed ? 2 : 0;
  }

  const files = findPcbFiles(target);
  const models = files.map((f) => {
    try {
      return { ok: true as const, file: f, model: buildPcbModel(f) };
    } catch (e) {
      return { ok: false as const, file: f, error: (e as Error).message };
    }
  });

  if (asJson) {
    const out = models.map((m) =>
      m.ok
        ? {
            file: m.file,
            docUuid: m.model.docUuid,
            editVersion: m.model.editVersion,
            layers: m.model.layers,
            copperByLayer: Object.fromEntries(m.model.copperByLayer),
            components: m.model.components,
            nets: m.model.nets,
            bbox: m.model.bbox,
            warnings: m.model.warnings,
          }
        : { file: m.file, error: m.error },
    );
    console.log(JSON.stringify(out, null, 2));
  } else {
    for (const m of models) {
      if (m.ok) {
        if (cmd === 'raster') printRaster(m.model, stepMm);
        else printHuman(m.model);
        console.log('');
      } else {
        console.error(`${m.file}: ${m.error}`);
      }
    }
  }

  return models.every((m) => m.ok) ? 0 : 2;
}

process.exitCode = main(process.argv);
