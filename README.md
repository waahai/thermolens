# ThermoLens · 给 PCB 拍一张热 CT

> 参赛作品 · 嘉立创EDA AI 驱动硬件开发工具生态热身赛 · 工具生态赛道
> 统一参赛话题：`#嘉立创EDA AI生态热身赛`

> **求解器打底，CT 只是显影方式**：温度场是算出来的有限体积解，不是渲染出来的渐变图。
> 报告里每一个色块都能追溯到 `field.json` 里的一个数，`field.json` 能追溯到 `.eprj3` 里的铜几何与工况电流。

给一块还没打样的 PCB 算一遍「满载时会烫在哪」：读 `.eprj3` 工程 → 解稳态温度场 → 定位热点 → 给出「加宽哪段、补几个过孔」的建议 → 出一份可旋转、可切片的离线 3D 报告。

![官方示例板 · VCC/GND 各 3A · 0.1mm 网格](docs/ct-3a-trace.png)

上面这张不是渲染稿：0.664W 的走线焦耳热（手算 `I²R` 一致到 0.000%）解出来的峰值 200.6℃、均温 144.2℃，报告里的每个像素都能追回 `field.json` 里的一个数。

## 为什么叫"热 CT"

医学 CT 不是"拍一张照片"，是把物体切成一层层断面再重建三维。PCB 的热问题恰好也是这样：**俯视图永远看不出热有没有下到内层地平面**，必须一层层切开看。

| CT 里的概念 | ThermoLens 里对应什么 |
| --- | --- |
| 扫描 | 离线读 `.eprj3`，把层栈、铜几何、网络全取出来 |
| 断层切片 | 逐层温度剖面（2D 面场 + 厚度方向串联热阻） |
| 密度 → 灰度 | 每格的铜占比 → 局部导热能力与焦耳热强度 |
| 病灶定位 | 热点 TOP-N，标出网络名与坐标 |
| 诊断报告 | 逐网络电流密度、逐器件结温、可执行建议 |


## 为什么做

电源板、电机驱动板、大电流走线，往往是打样回来发热了才发现，改版重开一轮就是两周工期和一笔钱。

现有工具解决的都是**点**：

- 嘉立创EDA 自带电路计算器：给定电流算**单根走线**的线宽与温升
- 清平调等扩展：给**逐器件**结温表（`Tj = Ta + Pd × RθJA`）

而设计时要回答的是**面**：整块板的温度怎么分布、热点落在哪、热往哪个方向走、铜皮还有没有载流余量。全板温度场过去只有 Ansys Icepak、Cadence Celsius 这类重型 3D 工具能做——装不上、学不起，也读不了 `.eprj3`。

## 现在能做什么（v0.8）

```bash
npm install
npx tsx src/cli.ts inspect <工程目录 | .epcb2> [--json]       # 层栈与铜面积
npx tsx src/cli.ts raster  <工程目录 | .epcb2> [--grid 0.2]   # 栅格化并对账
npx tsx src/cli.ts solve   <工程目录 | .epcb2> --scenario <工况.json> --grid 0.2 [--out field.json]
npx tsx src/cli.ts check   <工程目录 | .epcb2> --scenario <工况.json> --grid 0.2
npx tsx src/cli.ts report  <工程目录 | .epcb2> --scenario <工况.json> --grid 0.2 [--out out/report.html]
npx tsx src/mcp/server.ts                                     # MCP server（stdio），给 Agent 用
```

`inspect` 解析工程并打印层栈与每层铜面积，例如官方示例板：

```
铜几何包围盒 12.98 × 15.78 mm
器件 6 个 · 网络 4 条 · 层 60 层

层码  类型             名称                  介质厚(mm)  铜面积(mm²)
1     TOP              Top Layer             0.035       22.5
361   SUBSTRATE        Dielectric1           1.510  FR4  -
2     BOTTOM           Bottom Layer          0.035       -
```

`raster` 把铜几何打到求解器网格上，并按**图元类别**对账（走线 / 焊盘 / 实铺铜 / 重叠）：

```
网格       71 × 85 格 @ 0.2mm（约 13.2 × 16.0 mm）

层码  名称                    模型面积(mm²)  栅格面积(mm²)  偏差     有铜格数
1     Top Layer                      22.50         21.32    -5.2%       549

面积自检（按图元类别，避免把"重叠"当"误差"）
  走线   解析 12.32 mm²（按段累加，栅格前后恒等）
  焊盘   解析 8.45 mm² → 单独栅格 8.45 mm²（+0.0%）
  实铺铜 解析 1.73 mm² → 单独栅格 2.18 mm²（+26.2%）
  重叠   三类相加比栅格并集多 1.18 mm²（焊盘压在走线端点、铺铜压在焊盘上，属物理重叠，不是误差）
```

**整板那一行 −5.2% 不是误差**：22.50 是"焊盘 + 走线 + 铺铜"分别相加，21.32 是它们的**并集**。焊盘压在走线端点、铺铜又压在焊盘上，同一平方毫米被数了两遍。所以整板口径只看"并集 ≤ 相加"，差值单列为重叠量；精度按三类图元各自考核——走线 0%、焊盘 0.0%（任意网格）、实铺铜 0.1mm 网格 +4.8%、0.05mm 网格 −0.7%。

`solve` 是最短的那条闭环：给一份工况（环境温度、对流、哪些器件发多少瓦），出整板温度场、能量账和热点表：

```
板级稳态温度场 · 工况「官方示例板 · 两颗 0603 电阻发热（0.12W + 0.06W）」
网格       71 × 85 格 @ 0.2mm · 板厚 1.600mm（铜 0.035mm）
边界       环境 25℃ · 对流 12/12 W/(m²·K) · k_FR4 0.3 / k_Cu 390 W/(m·K)
功耗       器件 0.180W + 走线 0.000W = 0.180W
能量账     输入 0.1800W / 表面散热 0.1800W / 定温注入 0.0000W / 残差 0.00000W（0.000%）
温度       min 34.5℃ · mean 56.1℃ · max 98.9℃ · 收敛 7981 次迭代

热点  温度(℃)  温升(℃)  位置(mm)         最近器件
1        98.85    73.85     5.93, -11.67  Res_0603
2        98.12    73.12     5.93, -10.87  Res_0603
```

注意这里没有隐藏的拟合参数：`k_eff = (f_top + f_bot)·t_cu·k_Cu + t_board·k_FR4`，全部量都在输出里，拿计算器能手算核对。网格从 0.2mm 加密到 0.1mm，峰值 98.9℃ → 104.2℃（+5.4%），这就是"峰值对网格敏感"的量级，报告里必须同时给网格和这个收敛差。

焊盘进来之前（热源悬在 FR4 上）同一工况峰值是 120.5℃，焊盘接入后降到 98.9℃——热量从焊盘进铜、再由铜铺开，这正是"焊盘必须进栅格"的数值证据。

`check` 一条命令把能自证的东西全证一遍。下面是「VCC/GND 各 3A」工况的实测输出（可直接复现）：

```
验收自检 · 官方示例板 · 载流工况（VCC 3A / GND 3A，无器件发热）

结论  项目        判据                             实测
----  ----------  -------------------------------  ----------------------------------
PASS  能量账      残差 < 0.1%                      0.0000%
      进 0.6643W · 表面 0.6643W · 定温 0.0000W
PASS  走线焦耳热  与手算偏差 < 1%                  0.66429W / 手算 0.66429W（0.000%）
      VCC 3A 16.2mm 10mil R=0.03129Ω · GND 3A 22.0mm 10mil R=0.04252Ω
PASS  焊盘面积    |偏差| ≤ 1%                      -0.00%（8.45 → 8.45 mm²）
PASS  铺铜面积    |偏差| ≤ 5%（口径：0.1mm 网格）  +4.8%
PASS  重叠量      ≤ 铜总量 10%（物理重叠）         0.73 mm²（3.3%）
PASS  网格收敛    0.2mm → 0.05mm 峰值变化 ≤ 10%    196.4℃ → 201.7℃，3.1%
PASS  热点判定    第一位热点是局部极大             196.44℃ @ (0.33, -10.67)
```

七条全绿才叫"算出来了"。注意 `走线焦耳热` 那行的口径：`R = ρL/A` 是拿每段走线的长、宽、铜厚手算的，求解器的 `I²R` 与它一致到 5 位小数——**这条对得上，温度场才谈得上可信**。

表下面还会接一段处置建议，把温度场翻译成"改哪"（IPC-2221 外层载流曲线反解所需线宽，不掺私货）：

```
建议（IPC-2221 外层载流曲线反解所需线宽）
  [超限] VCC 3A · 10mil · J=337.2A/mm² · P=0.2816W → 需 54mil（放宽到 20℃ 也要 35mil），现 10mil；可选：加宽 / 换 2oz 铜 / 双面并联 / 沿该网络铺铜
  [超限] GND 3A · 10mil · J=337.2A/mm² · P=0.3827W → 需 54mil（放宽到 20℃ 也要 35mil），现 10mil；…
```

求解器回答"现在多热"，IPC 曲线回答"按标准该多宽"——两句话合起来才是设计意见。

`report` 出 3D 热 CT：单文件 HTML，three.js 内联，断网双击即开，可拖动旋转、滚轮缩放、切俯视/侧视、1×/2×/4× 抬高倍率、叠看铺铜底图。

![两颗 0603 发热：0.12W + 0.06W](docs/ct-0603.png)

同一块板换一份工况就是另一个故事：`examples/02-trace-current` 里 3A 走线烧到 200℃，`examples/03-real-board` 里两颗 0603 只到 98.9℃。**工况是文件，不是参数面板**——改一个数字，重算一遍，报告自动跟着变。

演示视频（16 秒，无声）：[docs/thermolens-demo.mp4](docs/thermolens-demo.mp4)。它不是录屏——每一帧都是同一份 HTML 在确定参数（`?ui=0&theta=..&phi=..&ex=..`）下渲染的，片子里那张自检表贴的是 `thermolens check` 的真实 stdout，跑一条命令就能重出一版：

```bash
pwsh scripts/render-video.ps1     # 逐帧渲染 → ffmpeg 拼接
```

## 给 Agent 用：MCP Server

CLI 是给人敲的，MCP 是给 Agent 调的。`src/mcp/server.ts` 是一个 **stdio 上的 JSON-RPC 2.0 服务**，手写 60 行传输层，不拉 SDK——`git clone` 后 `npm install` 就能连。四个工具按"拿到板 → 算热 → 说清烫在哪 → 出报告"排：

| 工具 | 输入 | 返回 |
| --- | --- | --- |
| `inspect_project` | `projectPath` | 层栈、每层铜面积、器件与网络清单、解析告警 |
| `solve_thermal` | `projectPath` + `gridMm` / `ambientC` / `hTop` / `hBot` / `parts` / `traces` | 最高/均/最低温、能量账、热点表（含最近器件与网络）、IPC-2221 处置建议 |
| `explain_hotspots` | 同上 + `topN` | **人话**：第几热、多少度、在哪条网络旁、改到多少 mil |
| `make_report` | 同上 + `outPath` | 单文件 3D 报告的路径与体积 |

怎么接（Claude Code / Cursor 一类支持 `.mcp.json` 的客户端，仓库根已带一份）：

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

接上之后，一句话就能走完整条链（这是 `explain_hotspots` 的真实回包）：

```
这块板在环境 25℃ 下，总发热 0.664W，最高 196.4℃、均温 139.7℃（71×85 格 @ 0.2mm）。
第 1 热：196.4℃（比环境高 171.4K），在 GND 网络走线旁，坐标 (0.3, -10.7)mm，是局部极大。
第 2 热：195.9℃（比环境高 170.9K），在 GND 网络走线旁，坐标 (0.3, -9.9)mm。
处置建议：
· VCC 3A、10mil：需 54mil（放宽到 20℃ 也要 35mil），现 10mil；可选：加宽 / 换 2oz 铜 / 双面并联 / 沿该网络铺铜
· GND 3A、10mil：需 54mil（放宽到 20℃ 也要 35mil），现 10mil；可选：加宽 / 换 2oz 铜 / 双面并联 / 沿该网络铺铜
口径：2D 面场解 + 厚度方向串联热阻，0.2mm 网格；能量残差 0.0000%。
```

两个刻意的设计：**每个工具都同时返回 `content[].text`（给模型念）和 `structuredContent`（给程序算）**，不要让模型去正则解析自己的输出；最后一行永远带口径与能量残差，模型再怎么"讲故事"也改不动这个数。

冒烟测试直接起子进程喂 JSON-RPC，四条全过：

```bash
npx tsx --test test/mcp.test.ts    # initialize/tools/list + 三个工具的真实回包断言
```

## 三个可运行案例

| 案例 | 干什么 | 一条命令 |
| --- | --- | --- |
| `examples/01-bar-1d` | 一维散热棒对闭式解，出二阶收敛表（实测收敛阶 2.00） | `npx tsx examples/01-bar-1d/verify.ts` |
| `examples/02-trace-current` | 载流工况：3A 走线的 `I²R` 与手算对账、热点落在哪条网络上 | `npx tsx src/cli.ts check examples/03-real-board --scenario examples/02-trace-current/scenario.json --grid 0.2` |
| `examples/03-real-board` | 官方 KiCad→EasyEDA 示例板，两颗 0603 发热，出 3D 报告 | `npx tsx src/cli.ts report examples/03-real-board --scenario examples/03-real-board/scenario.json --grid 0.2` |
| `examples/04-mcp` | MCP 探针：四条 JSON-RPC 喂给 server，打印真实回包 | `npx tsx examples/04-mcp/probe.ts` |

案例 02 借用案例 03 的板子，只换一份工况 JSON——这正好说明"板是输入、工况是变量"。

## 路线图

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| v0.1 | `.eprj3` 记录流解析、文档切分、层栈与铜面积 | ✅ |
| v0.2 | 铜几何栅格化（走线按面积守恒、铺铜含孔洞、辐条按线宽） | ✅ |
| v0.3 | 2D 稳态有限体积求解 + 解析解对账 + 工况 JSON + `field.json` | ✅ |
| v0.4 | 焊盘按器件位姿入栅格、焦耳热源、`check` 自检、热点标网络名、IPC-2221 处置建议 | ✅ |
| v0.5 | 2.5D 层剖面（该不该加散热过孔） | 🚧 |
| v0.6 | 离线 3D 报告（单文件 HTML） | ✅ |
| v0.7 | 演示视频（同一份 HTML 逐帧渲染 + ffmpeg） | ✅ |
| v0.8 | MCP Server（`inspect_project` / `solve_thermal` / `explain_hotspots` / `make_report`） | ✅ |
| v0.9 | Agent Skill（把"先 inspect 对账、再 solve、最后 explain"的用法写成技能，随仓库发） | ⬜ |

目标验收标准见 [ACCEPTANCE.md](./ACCEPTANCE.md)。

## 解析 `.eprj3` 时踩到的五个坑

这几个坑都会直接算错铜面积或板厚，写下来给后来者省时间：

1. **一个 `.epcb2` 里不止一块板**。它是「文档容器」，可以同时装 SYMBOL / FOOTPRINT / DEVICE / PCB，靠 `DOCHEAD` 记录切分。官方示例文件里有 7 个文档，不切分就会把封装库的焊盘当成板上的铜。
2. **`POURED` 的 path 名义上是「并排」语义，但实测混着内部避让孔**。示例板的一段 fill 里同时有一个 5 点的外轮廓（2.155mm²）和一个 504 点的内部孔（0.447mm²）；按"每段独立、全部相加"会虚高 21%，按"只取第一段"又会漏掉其它独立铜块。**按奇偶规则（谁包住谁）才两边都对**——栅格化时也要先填外轮廓再挖孔，只填不挖同样会多算这 0.45mm²。而 `POUR` / `BOARD` / `REGION` 仍是「外轮廓 + 孔洞」。
3. **圆弧 `ARC` 是 3 个参数**：`startX startY ARC angle endX endY`。少读一个参数，整条轮廓之后全部错位，面积会掉到真实值的几分之一。
4. **格内铜占比不要夹到 1**。线宽大于格宽时（细网格下很常见），真实截面本来就一格放不下；夹掉会把铜面积和面内导热一起算丢——0.1mm 网格下只这一条就能丢掉一半铜。
5. **`LAYER_PHYS.thickness` 的单位，规范说一套、文件可能是另一套**。规范写的是 `mm × 10`（0.1mm 单位）；但官方 KiCad 转换来的示例板这一列填的是 **mil**：介质 59.449、铜箔 1.379、阻焊 0.394。按 0.1mm 读出来是 6.3mm 厚的板配 0.138mm 铜（5.4oz），按 mil 读是 1.60mm 板配 0.035mm 铜（1oz）——后者才对得上常见工艺。程序按"整板厚度是否落在 0.4~3.2mm"自动判单位并告警，**这个判据写进日志，不偷偷改**。

顺带一个不是格式、但同样会毁掉结果的坑：**按 `/TOP/` 这类正则挑铜层，第一个命中的往往是 `TOP_SOLDER_MASK`（0.01mm）**。铜厚被当成 10µm，面内导热掉一个量级，同一块板 0.25W 能从 60℃ 算出 240℃。必须按 `type ∈ {TOP, BOTTOM, SIGNAL, PLANE}` 精确匹配。

最后一个坑最隐蔽：**板上的焊盘不在 PCB 文档里**。`PAD` 记录数为 0，焊盘全长在 FOOTPRINT 文档里，得走 `COMPONENT.attrs.DeviceName(JSON).uuid → DEVICE → DEVICE.META.attributes.Footprint → FOOTPRINT.PAD` 这条四跳链路，再按器件位姿变换到板坐标。而且**旋转方向与 Y 轴朝向有四种约定**（顺/逆时针 × Y 上/下），猜错一次全板焊盘镜像。我们的做法是不猜：四种候选各变换一遍，用"焊盘中心到最近走线端点的距离"打分取最小——示例板选中「顺时针·Y向下」，**平均偏差 0.0 mil**，也就是焊盘正好压在走线端点上。这条既是校准，也是验证。

## 边界（明确不做）

- 不做瞬态热分析（只解稳态）
- 不做 3D 体求解（2D 面场 + 2.5D 厚度方向串联热阻）
- 不做强制对流 CFD（只做自然对流 + 辐射的等效换热系数）
- 不替代 Icepak/Celsius 这类专业工具
- 不读旧版 `.epro2`，只读 `.eprj3`

边界清楚，才谈得上"已完成"。

## 目录

```
src/parse/records.ts   head||payload 记录流解析
src/parse/docs.ts      按 DOCHEAD 切分文档
src/parse/pcb.ts       层栈、走线/焊盘/铺铜面积、器件与网络
src/parse/footprints.ts  封装焊盘 + 四种旋转约定打分（不猜朝向）
src/geom/path.ts       官方 token 语法（L / ARC / CARC / R / CIRCLE）
src/raster/copper.ts   铜几何 → 求解器网格（面积守恒撒点、按类别对账）
src/thermal/fvm.ts     稳态有限体积（SOR），同时输出能量账单
src/model/scenario.ts  工况 JSON
src/model/build.ts     栅格 → 等效导热 + 体热源 + 焦耳热 + 定温
src/model/solve.ts     求解 → 热点（标最近器件与网络）
src/model/field.ts     field.json（定小数位，逐字节可复现）
src/report/check.ts    一条命令七项自检
src/report/advise.ts   IPC-2221 载流处置建议
src/report/html.ts     单文件离线 3D 热 CT
src/mcp/server.ts      MCP server（stdio JSON-RPC，四个工具）
src/cli.ts             命令行入口
test/                  解析解对账、能量账、复现性、MCP 冒烟（11 条）
.mcp.json              给 Claude Code / Cursor 的接入样例
vendor/three.min.js    three.js 0.147（MIT）离线副本，构建时内联
examples/              三个可运行案例
docs/                  README 配图
```

## 许可

MIT
