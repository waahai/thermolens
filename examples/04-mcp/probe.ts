/**
 * 案例 04 · MCP 探针
 *
 * 不连任何客户端，直接把四条 JSON-RPC 消息写进 server 的 stdin，
 * 把 stdout 的回包原样打出来——用来证明"Agent 能调的接口"是真的能调。
 *
 *   npx tsx examples/04-mcp/probe.ts            # 默认集总口径
 *   npx tsx examples/04-mcp/probe.ts series     # 面外串联热阻（峰值通常高 1~3%）
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const axial = process.argv[2] === 'series' ? 'series' : 'lumped';

const requests = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'inspect_project', arguments: { projectPath: 'examples/03-real-board' } },
  },
  {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'explain_hotspots',
      arguments: {
        projectPath: 'examples/03-real-board',
        throughThickness: axial,
        traces: [
          { net: 'VCC', currentA: 3 },
          { net: 'GND', currentA: 3 },
        ],
        topN: 2,
      },
    },
  },
];

const child = spawn(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), resolve(root, 'src/mcp/server.ts')], {
  cwd: root,
  stdio: ['pipe', 'pipe', 'inherit'],
});

let seen = 0;
createInterface({ input: child.stdout }).on('line', (line) => {
  seen += 1;
  const msg = JSON.parse(line) as any;
  const id = msg.id as number;
  console.log(`\n── 回包 #${id} ─────────────────────────────`);
  if (msg.result?.content) {
    console.log(msg.result.content[0].text);
  } else if (msg.result?.tools) {
    console.log(msg.result.tools.map((t: any) => `· ${t.name}  ${t.description.slice(0, 30)}…`).join('\n'));
  } else {
    console.log(JSON.stringify(msg.result));
  }
  if (seen === requests.length) child.kill();
});

for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n');
