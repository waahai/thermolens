#!/usr/bin/env node
/**
 * thermolens CLI（v0.1）
 *
 *   thermolens inspect <工程目录 | .epcb2 文件> [--json]
 *
 * inspect 回答一个问题：这个工程到底有什么——几层、每层铜多少、器件与网络多少。
 * 它是后续 thermal solve 的前置自检，也是"解析结果与 EDA 所见一致"这条验收的依据。
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildPcbModel, type PcbModel } from './parse/pcb.js';
import { MIL_TO_MM } from './geom/path.js';

const USAGE = `thermolens v0.1

用法:
  thermolens inspect <工程目录|.epcb2> [--json]   解析并打印层栈与每层铜面积
  thermolens --help

示例:
  thermolens inspect ./examples/03-real-board
  thermolens inspect ./pcb/PCB1.epcb2 --json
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

function main(argv: string[]): number {
  const args = argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return args.length === 0 ? 1 : 0;
  }

  const cmd = args[0];
  const rest = args.slice(1);
  const asJson = rest.includes('--json');
  const target = rest.find((a) => !a.startsWith('--'));

  if (cmd !== 'inspect') {
    console.error(`未知命令：${cmd}\n`);
    console.log(USAGE);
    return 1;
  }
  if (!target) {
    console.error('inspect 需要一个工程目录或 .epcb2 文件路径\n');
    return 1;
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
        printHuman(m.model);
        console.log('');
      } else {
        console.error(`${m.file}: ${m.error}`);
      }
    }
  }

  return models.every((m) => m.ok) ? 0 : 2;
}

process.exitCode = main(process.argv);
