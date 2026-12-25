# ThermoLens · 板级温度场求解与 3D 可视化

> 参赛作品 · 嘉立创EDA AI 驱动硬件开发工具生态热身赛 · 工具生态赛道
> 统一参赛话题：`#嘉立创EDA AI生态热身赛`

给一块还没打样的 PCB 算一遍「满载时会烫在哪」：读 `.eprj3` 工程 → 解稳态温度场 → 定位热点 → 给出「加宽哪段、补几个过孔」的建议 → 出一份可旋转、可切片的离线 3D 报告。

## 为什么做

电源板、电机驱动板、大电流走线，往往是打样回来发热了才发现，改版重开一轮就是两周工期和一笔钱。

现有工具解决的都是**点**：

- 嘉立创EDA 自带电路计算器：给定电流算**单根走线**的线宽与温升
- 清平调等扩展：给**逐器件**结温表（`Tj = Ta + Pd × RθJA`）

而设计时要回答的是**面**：整块板的温度怎么分布、热点落在哪、热往哪个方向走、铜皮还有没有载流余量。全板温度场过去只有 Ansys Icepak、Cadence Celsius 这类重型 3D 工具能做——装不上、学不起，也读不了 `.eprj3`。

## 现在能做什么（v0.1）

```bash
npm install
npx tsx src/cli.ts inspect <工程目录 | .epcb2 文件> [--json]
```

`inspect` 解析工程并打印层栈与每层铜面积，例如官方示例板：

```
铜几何包围盒 12.98 × 15.78 mm
器件 6 个 · 网络 4 条 · 层 60 层

层码  类型             名称                  介质厚(mm)  铜面积(mm²)
1     TOP              Top Layer             0.138       14.9
361   SUBSTRATE        Dielectric1           5.945  FR4  -
2     BOTTOM           Bottom Layer          0.138       -
```

## 路线图

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| v0.1 | `.eprj3` 记录流解析、文档切分、层栈与铜面积 | ✅ 已完成 |
| v0.2 | 铜几何栅格化（0.5mm 网格，每格铜占比与铜厚） | 🚧 开发中 |
| v0.3 | 2D 稳态有限体积求解 + 解析解对账 | ⬜ 计划中 |
| v0.4 | 焦耳热源（按实际铜截面算 I²R）+ 判据与建议 | ⬜ 计划中 |
| v0.5 | 2.5D 层剖面（该不该加散热过孔） | ⬜ 计划中 |
| v0.6 | 离线 3D 报告（three.js 单文件 HTML + PNG + MP4） | ⬜ 计划中 |
| v0.7 | MCP Server（`inspect_project` / `solve_thermal` / `explain_hotspots`） | ⬜ 计划中 |

目标验收标准见 [ACCEPTANCE.md](./ACCEPTANCE.md)。

## 解析 `.eprj3` 时踩到的三个坑

这三个坑都会直接算错铜面积，写下来给后来者省时间：

1. **一个 `.epcb2` 里不止一块板**。它是「文档容器」，可以同时装 SYMBOL / FOOTPRINT / DEVICE / PCB，靠 `DOCHEAD` 记录切分。官方示例文件里有 7 个文档，不切分就会把封装库的焊盘当成板上的铜。
2. **`POURED` 的 path 是「并排」语义**。每段子路径都是独立铜块，段间没有包含关系；而 `POUR` / `BOARD` / `REGION` 是「外轮廓 + 孔洞」，只取第一段。两种读法混用会算错面积。
3. **圆弧 `ARC` 是 3 个参数**：`startX startY ARC angle endX endY`。少读一个参数，整条轮廓之后全部错位，面积会掉到真实值的几分之一。

单位同样有两个体系：坐标与线宽是 **mil**，而 `LAYER_PHYS.thickness` 是 **0.1mm**（`1.4` = 0.14mm 铜箔）。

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
src/geom/path.ts       官方 token 语法（L / ARC / CARC / R / CIRCLE）
src/cli.ts             命令行入口
examples/              可运行的测试案例
```

## 许可

MIT
