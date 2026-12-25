/**
 * MCP server 的冒烟测试：把四条 JSON-RPC 消息喂进去，看回包对不对。
 *
 * 不引 SDK、不引 testing 库——标准库起个子进程就够，和 server 本身一样"零依赖"。
 *
 *   npx tsx test/mcp.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

interface Rpc {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: any;
  error?: { code: number; message: string };
}

function session(requests: Rpc[]): Promise<Rpc[]> {
  return new Promise((resolvePromise, reject) => {
    // 用 tsx 自己的 CLI 入口起进程：比 `node --import tsx` 稳（后者按脚本位置解析包名，会 MISMATCH）
    const tsxCli = resolve(root, 'node_modules/tsx/dist/cli.mjs');
    const child = spawn(process.execPath, [tsxCli, resolve(root, 'src/mcp/server.ts')], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Rpc[] = [];
    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      try {
        out.push(JSON.parse(line) as Rpc);
      } catch {
        /* 忽略非协议行 */
      }
      if (out.length >= requests.length) {
        child.kill();
        resolvePromise(out);
      }
    });
    child.on('error', reject);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`超时，只收到 ${out.length} 条回包`));
    }, 120_000);
    child.on('exit', () => clearTimeout(timer));
    for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n');
  });
}

const init: Rpc = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } };
const list: Rpc = { jsonrpc: '2.0', id: 2, method: 'tools/list' };

test('initialize + tools/list：五个工具都在', async () => {
  const [a, b] = await session([init, list]);
  assert.equal(a.result.serverInfo.name, 'thermolens');
  const names = (b.result.tools as { name: string }[]).map((t) => t.name).sort();
  assert.deepEqual(names, [
    'explain_hotspots',
    'inspect_project',
    'make_report',
    'solve_thermal',
    'via_whatif',
  ]);
});

test('inspect_project：解析出官方示例板的铜面积', async () => {
  const [, res] = await session([
    init,
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'inspect_project', arguments: { projectPath: 'examples/03-real-board' } },
    },
  ]);
  const out = res.result.structuredContent as any;
  const top = out.copper.find((c: any) => c.type === 'TOP');
  assert.ok(top, '应能识别 TOP 铜层');
  assert.ok(Math.abs(top.areaMm2 - 22.5) < 0.2, `TOP 铜面积 ${top.areaMm2}mm² 与 22.50 差太多`);
});

test('solve_thermal：能量账闭合、峰值落在 0603 附近', async () => {
  const [, res] = await session([
    init,
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'solve_thermal',
        arguments: {
          projectPath: 'examples/03-real-board',
          gridMm: 0.2,
          parts: [
            { ref: 'c69a4e4b47817181', powerW: 0.12 },
            { ref: 'b662f9aceeeee033', powerW: 0.06 },
          ],
        },
      },
    },
  ]);
  const out = res.result.structuredContent as any;
  assert.ok(Math.abs(out.balance.relativeResidual) < 1e-3, '能量残差应 <0.1%');
  assert.ok(out.stats.maxC > 90 && out.stats.maxC < 110, `峰值 ${out.stats.maxC}℃ 不在 90~110 之间`);
  assert.equal(out.stats.totalPowerW, 0.18);
});

test('explain_hotspots：给的是人话，不是 JSON 串', async () => {
  const [, res] = await session([
    init,
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'explain_hotspots',
        arguments: { projectPath: 'examples/03-real-board', traces: [{ net: 'GND', currentA: 3 }], topN: 2 },
      },
    },
  ]);
  const text = res.result.content[0].text as string;
  assert.match(text, /最高/);
  assert.match(text, /GND/);
  assert.match(text, /处置建议/);
});
