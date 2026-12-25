# ThermoLens 参考：口径、公式、坑

## 1. 数值口径

| 量 | 定义 | 备注 |
| --- | --- | --- |
| `k_eff` | `(f_top + f_bot)·t_cu·k_Cu + t_board·k_FR4` | `f` = 该格铜占比（可 >1，语义是"等效几层满铜"） |
| `k_Cu` / `k_FR4` | 390 / 0.3 W/(m·K) | 板面内主导项是铜，别用 FR4 的 0.3 去算面内 |
| 面外 | 二选一：`lumped`（默认，整板一个节点，忽略面外温差）或 `series`（`h_eff = 1/(1/h + t/2/k_FR4)`） | 实测差值：器件工况 +1.2K、3A 工况 +4.3K，即模型不确定度下界 |
| 走线电阻 | `R = ρL/A`，`ρ = 1.72e-8 Ω·m`（20℃） | 分段累加，与手算一致到 5 位小数 |
| 焦耳热 | `Σ I²R` 逐段 → 落到对应格 | 与 `check` 的手算对账 |
| 边界 | 上下面第三类边界（h），四周或指定区域第一类（定温） | 定温注入功率会单独记进能量账 |
| 收敛 | SOR，ω = 1.7，判据为残差或迭代上限 | 输出迭代次数与能量账单 |

**每次必须一起报的四个数**：网格边长、环境温度、`h_top/h_bot`、能量残差。少一个别人就无法复核。

## 2. IPC-2221 载流（外层）

\[
I = 0.048 \cdot \Delta T^{0.44} \cdot A^{0.725}
\]

- `I` 单位 A，`ΔT` 单位 ℃（允许温升），`A` 单位 mil²（截面积 = 线宽 mil × 铜厚 mil，1oz = 1.378 mil）
- 内层系数换成 0.024（散热差）
- 反解线宽：给定 `I` 与 `ΔT` → `A = (I / (0.048·ΔT^0.44))^(1/0.725)` → `width = A / t`
- 判定：现线宽 `≥ w10` 为 ok，`≥ 0.9·w10` 为 tight（注意），`< 0.5·w10` 为 over（超限）——阈值与 `src/report/advise.ts` 一致

示例（1oz 外层）：3A、允许 10℃ → 需 54mil；放宽到 20℃ → 35mil。10mil 走 3A 的电流密度是 337 A/mm²，已经远超任何铜箔的合理范围。

## 3. `.eprj3` 解析的六个坑（都会直接算错）

1. **一个 `.epcb2` 是文档容器**，同文件里可以装 SYMBOL / FOOTPRINT / DEVICE / PCB，按 `DOCHEAD` 记录切分。不切分会把封装库的焊盘当板上的铜。
2. **`POURED` 的 path 混着内部避让孔**：按"每段相加"会虚高 21%，按"只取第一段"会漏掉独立铜块。**按奇偶规则**（谁包住谁）才对；栅格化要先填外轮廓再挖孔。
3. **`ARC` 是 3 参数**：`startX startY ARC angle endX endY`。少读一个，之后整条轮廓错位。
4. **格内铜占比不要夹到 1**：线宽 > 格宽时（细网格常见），夹掉会把铜面积和面内导热一起算丢，0.1mm 网格能丢一半铜。
5. **`LAYER_PHYS.thickness` 单位可能是 mil**：规范写 `mm×10`，但 KiCad 转换来的示例板填的是 mil（介质 59.449、铜 1.379）。判据：整板厚度是否落在 0.4~3.2mm，且必须告警，不许偷偷改。
6. **焊盘不在 PCB 文档里**：`PAD` 记录数为 0，焊盘在 FOOTPRINT 文档，链路是 `COMPONENT.attrs.DeviceName(JSON).uuid → DEVICE → DEVICE.META.attributes.Footprint → FOOTPRINT.PAD`。旋转/Y 朝向有四种约定，不要猜：四种各变换一遍，用"焊盘中心到最近走线端点距离"打分取最小（示例板选中「顺时针·Y向下」，平均 0.0 mil）。

补充坑：**按 `/TOP/` 正则挑铜层会命中 `TOP_SOLDER_MASK`（0.01mm）**，铜厚被当 10µm，面内导热掉一个量级。必须按 `type ∈ {TOP, BOTTOM, SIGNAL, PLANE}` 精确匹配。

## 4. 面积对账的正确口径

不要拿"三类相加"去比"栅格并集"然后叫它误差。正确做法：

- 走线：解析值 vs 栅格值，**恒等**（面积守恒切段）
- 焊盘：单独栅格，任意网格 ±0.1%
- 实铺铜：0.1mm 网格 +5% 以内
- 差值单列为**重叠**（焊盘压走线端点、铺铜压焊盘，物理重叠不是误差）
- `check` 的面积判据固定用 0.1mm 栅格，不跟求解网格漂

## 5. 已知限制

- 只稳态；无瞬态、无强制风冷 CFD
- 2D 面场解，非 3D 体求解；面外只有 lumped / series 两种口径（差值 1~2%，是模型不确定度下界）
- 器件功耗外部给定，不从原理图反推
- 焦耳热按 20℃ 电阻率，未迭代温升带来的 +10~20%
- 焊盘只支持矩形/圆/椭圆，异形按外接矩形
- 圆弧按 7.5° 折线近似

## 6. 复现命令

```bash
npx tsx examples/01-bar-1d/verify.ts                                   # 一维对闭式解，收敛阶 2.00
npx tsx src/cli.ts check examples/03-real-board --scenario examples/02-trace-current/scenario.json --grid 0.2
npx tsx src/cli.ts report examples/03-real-board --scenario examples/03-real-board/scenario.json --grid 0.2
npx tsx src/cli.ts vias  examples/03-real-board --scenario examples/03-real-board/scenario.json --grid 0.2   # 过孔 what-if（给上界）
npx tsx examples/04-mcp/probe.ts                                       # MCP 四条消息的真实回包
npx tsx --test test/*.test.ts                                          # 15 条（含 MCP 冒烟与过孔判据）
```
