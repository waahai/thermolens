# 案例 04 · MCP：让 Agent 自己把板子算一遍

这个案例不是"给模型看的结果"，而是**证明接口真的能被 Agent 调通**：起一个 stdio 子进程，写四条 JSON-RPC 进去，把回包原样打印出来。

```bash
npx tsx examples/04-mcp/probe.ts
```

四条消息分别是 `initialize` → `tools/list` → `inspect_project` → `explain_hotspots`（VCC/GND 各 3A），实测回包：

```
── 回包 #1 ─────────────────────────────
{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"thermolens","version":"0.8.0"}}

── 回包 #2 ─────────────────────────────
· inspect_project  读取嘉立创EDA专业版工程（.eprj3 / .epcb2）…
· solve_thermal  解一次板级稳态温度场（2D 面场 + 面外热阻口径可选，默认集总…
· explain_hotspots  把热点翻译成人话：第几热、多少度、离哪个器件/哪条网络最近、…
· make_report  生成单文件、离线可开的 3D 热 CT 报告（HTML，t…

── 回包 #3 ─────────────────────────────
工程 examples/03-real-board/pcb/PCB1.epcb2
铜层 1 层 · 器件 6 个 · 网络 4 条
  Top Layer: 22.499mm²

── 回包 #4 ─────────────────────────────
这块板在环境 25℃ 下，总发热 0.664W，最高 196.4℃、均温 139.7℃（71×85 格 @ 0.2mm）。
第 1 热：196.4℃（比环境高 171.4K），在 GND 网络走线旁，坐标 (0.3, -10.7)mm，是局部极大。
第 2 热：195.9℃（比环境高 170.9K），在 GND 网络走线旁，坐标 (0.3, -9.9)mm。
处置建议：
· VCC 3A、10mil：需 54mil（放宽到 20℃ 也要 35mil）…
· GND 3A、10mil：需 54mil（放宽到 20℃ 也要 35mil）…
口径：2D 面场解 + 面外集总（忽略面外温差），0.2mm 网格；能量残差 0.0000%。
```

## 接到自己的客户端

仓库根的 `.mcp.json` 就是这份配置，Claude Code / Cursor 一类客户端会自己读：

```json
{
  "mcpServers": {
    "thermolens": {
      "command": "npx",
      "args": ["tsx", "src/mcp/server.ts"]
    }
  }
}
```

构建后也可以直接跑 `node dist/mcp/server.js`（`npm run build` 之后，`thermolens-mcp` 这个 bin 名同理）。

## 为什么这样设计

| 决定 | 理由 |
| --- | --- |
| 手写 60 行 JSON-RPC，不引 SDK | 参赛作品要"git clone 就能跑"，依赖树越短越好审计 |
| 每个工具同时给 `content[].text` 和 `structuredContent` | 前者给模型念，后者给程序算；不让模型去正则解析自己的输出 |
| 最后一行永远是口径 + 能量残差 | 模型可以讲故事，但改不动 `0.0000%` 这五个字符 |
| 温度场不让模型估，只让它读 | 热是算出来的：模型只负责把 `196.4℃ @ GND 走线` 翻译成"这根 10mil 要加宽到 54mil" |
