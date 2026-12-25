/**
 * 从 .epcb2 的 PCB 文档里抽出热分析需要的板级模型：
 * 层栈、每层铜面积、走线/焊盘/铺铜、器件与网络。
 *
 * 单位约定：坐标与线宽 mil；LAYER_PHYS.thickness 规范写的是 0.1mm，
 * 但真实文件里可能是 mil（见后面 thicknessScale 那段），解析时按整板厚度是否合理自动判。
 */
import { readFileSync } from 'node:fs';
import { parseRecordFile, type RawRecord } from './records.js';
import { splitDocuments, pickDoc } from './docs.js';
import { resolveFootprintPads } from './footprints.js';
import {
  MIL_TO_MM,
  complexPolygonArea,
  evenOddArea,
  decodeSubpath,
  ringBBox,
  mil2ToMm2,
  type Point,
} from '../geom/path.js';

export interface LayerInfo {
  code: number;
  name: string;
  type: string;
  enabled: boolean;
  zIndex: number | null;
  /** 芯板/介质厚度（mm） */
  thicknessMm: number | null;
  material: string | null;
  permittivity: number | null;
}

export interface CopperStat {
  /** 铜面积（mm²），含走线、焊盘、实铺铜 */
  areaMm2: number;
  /** 走线总长（mm） */
  traceLengthMm: number;
  traces: number;
  pads: number;
  pours: number;
}

export interface ComponentInfo {
  id: string;
  deviceName: string;
  /** 器件文档 uuid（COMPONENT.attrs.DeviceName 里的 uuid），用来找封装 */
  deviceUuid: string;
  layerId: number;
  xMil: number;
  yMil: number;
  angle: number;
  /** 焊盘铜面积合计（mm²）：热源默认面积用它，比拍脑袋的 5mm² 靠谱 */
  padAreaMm2?: number;
}

/** 焊盘图元（已变换到板坐标，单位 mil） */
export interface PadPrim {
  componentId: string;
  layer: number;
  /** 焊盘中心（板坐标，mil） */
  x: number;
  y: number;
  /** 焊盘外形尺寸（mil，未旋转时的宽高） */
  width: number;
  height: number;
  /** 焊盘自身旋转角（度，含器件旋转） */
  angle: number;
  shape: string;
  roundRadius: number;
  areaMm2: number;
}

/** 走线图元（坐标单位 mil） */
export interface LinePrim {
  layer: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  netName: string;
}

/** 实铺铜的一段结果：path 为 TPourFill.path（并排语义） */
export interface PourFillPrim {
  path: any[];
  /** 描边宽度（mil）；>0 且 fill=false 时是线填充（热焊盘辐条、网格铺铜） */
  strokeWidth: number;
  fill: boolean;
}

export interface PourPrim {
  layer: number;
  netName: string;
  fills: PourFillPrim[];
}

export interface PcbModel {
  source: string;
  docUuid: string;
  editVersion: string;
  layers: LayerInfo[];
  copperByLayer: Map<number, CopperStat>;
  components: ComponentInfo[];
  nets: string[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  lines: LinePrim[];
  pours: PourPrim[];
  /** 已变换到板坐标的焊盘（封装库 → 器件位姿） */
  pads: PadPrim[];
  warnings: string[];
}

function layerCodeFromId(id: string | undefined): number | null {
  if (!id) return null;
  try {
    const arr = JSON.parse(id);
    if (Array.isArray(arr) && typeof arr[1] === 'number') return arr[1];
  } catch {
    /* ignore */
  }
  return null;
}

/** 取键值型 id 的第二段，例如 ["POURED","bbe7..."] 取 "bbe7..." */
function secondKeyOfId(id: string | undefined): string | null {
  if (!id) return null;
  try {
    const arr = JSON.parse(id);
    if (Array.isArray(arr) && typeof arr[1] === 'string') return arr[1];
  } catch {
    /* ignore */
  }
  return null;
}

function emptyStat(): CopperStat {
  return { areaMm2: 0, traceLengthMm: 0, traces: 0, pads: 0, pours: 0 };
}

function ensure(map: Map<number, CopperStat>, layer: number): CopperStat {
  let s = map.get(layer);
  if (!s) {
    s = emptyStat();
    map.set(layer, s);
  }
  return s;
}

function padAreaMil2(pad: any): number {
  const d = pad?.defaultPad;
  if (!d) return 0;
  const t = String(d.padType ?? '').toUpperCase();
  const w = Number(d.width ?? 0);
  const h = Number(d.height ?? 0);
  if (t.includes('CIRCLE') || t === 'CIRCLE') {
    const r = w / 2;
    return Math.PI * r * r;
  }
  if (t.includes('OBLONG') || t.includes('ELLIPSE')) {
    return Math.PI * (w / 2) * (h / 2);
  }
  return Math.abs(w * h);
}

export function buildPcbModel(filePath: string): PcbModel {
  const text = readFileSync(filePath, 'utf8');
  const records = parseRecordFile(text);
  const docs = splitDocuments(records);
  const pcbDoc = pickDoc(docs, 'PCB');

  if (!pcbDoc) {
    throw new Error(
      `没有找到 PCB 文档（文件里只有：${docs.map((d) => d.docType).join(', ')}）`,
    );
  }

  const layers = new Map<number, LayerInfo>();
  const phys = new Map<number, RawRecord>();
  const copperByLayer = new Map<number, CopperStat>();
  const components: ComponentInfo[] = [];
  const nets = new Set<string>();
  const warnings: string[] = [];
  const rings: Point[][] = [];
  const lines: LinePrim[] = [];
  const pours: PourPrim[] = [];
  const pourMeta = new Map<string, { layer: number; net: string }>();

  // POURED 自身不带 layerId，层号要去父级 POUR 上取，所以先扫一遍 POUR
  for (const r of pcbDoc.records) {
    if (r.type !== 'POUR' || !r.id) continue;
    pourMeta.set(r.id, {
      layer: Number(r.payload?.layerId ?? 1),
      net: String(r.payload?.netName ?? ''),
    });
  }

  for (const r of pcbDoc.records) {
    const p = r.payload ?? {};
    switch (r.type) {
      case 'LAYER': {
        const code = layerCodeFromId(r.id);
        if (code == null) break;
        layers.set(code, {
          code,
          name: String(p.layerName ?? ''),
          type: String(p.layerType ?? ''),
          enabled: p.use !== false,
          zIndex: null,
          thicknessMm: null,
          material: null,
          permittivity: null,
        });
        break;
      }
      case 'LAYER_PHYS': {
        const code = layerCodeFromId(r.id);
        if (code != null) phys.set(code, r);
        break;
      }
      case 'LINE': {
        const layer = Number(p.layerId ?? 1);
        const dx = Number(p.endX ?? 0) - Number(p.startX ?? 0);
        const dy = Number(p.endY ?? 0) - Number(p.startY ?? 0);
        const lenMil = Math.hypot(dx, dy);
        const wMil = Number(p.width ?? 0);
        const st = ensure(copperByLayer, layer);
        st.traces += 1;
        st.traceLengthMm += lenMil * 0.0254;
        st.areaMm2 += mil2ToMm2(lenMil * wMil);
        lines.push({
          layer,
          x0: Number(p.startX ?? 0),
          y0: Number(p.startY ?? 0),
          x1: Number(p.endX ?? 0),
          y1: Number(p.endY ?? 0),
          width: wMil,
          netName: String(p.netName ?? ''),
        });
        rings.push([
          [Number(p.startX ?? 0), Number(p.startY ?? 0)],
          [Number(p.endX ?? 0), Number(p.endY ?? 0)],
        ]);
        if (p.netName) nets.add(String(p.netName));
        break;
      }
      case 'PAD': {
        const layer = Number(p.layerId ?? 1);
        const st = ensure(copperByLayer, layer);
        st.pads += 1;
        st.areaMm2 += mil2ToMm2(padAreaMil2(p));
        if (p.netName) nets.add(String(p.netName));
        break;
      }
      case 'POURED': {
        const fills = Array.isArray(p.pourFill) ? p.pourFill : [];
        const parentId = secondKeyOfId(r.id);
        const meta = parentId ? pourMeta.get(parentId) : undefined;
        const layer = meta?.layer ?? 1;
        let areaMil2 = 0;
        for (const f of fills) {
          const pathArr = Array.isArray(f?.path) ? f.path : [];
          const strokeW = Number(f?.strokeWidth ?? 0);
          if (strokeW > 0 && f?.fill !== true) {
            // 描边型结果（热焊盘辐条、网格铺铜的线填充）：面积 = 折线长 × 线宽
            for (const sub of pathArr) {
              const pts = decodeSubpath(sub);
              let len = 0;
              for (let i = 1; i < pts.length; i++) {
                len += Math.hypot(
                  pts[i][0] - pts[i - 1][0],
                  pts[i][1] - pts[i - 1][1],
                );
              }
              areaMil2 += len * strokeW;
            }
          } else {
            // TPourFill.path 名义上是「并排」语义，但实测存在"外轮廓 + 内部避让孔"
            // 混在一段里的情况，用奇偶规则（谁包含谁）才两边都对
            areaMil2 += evenOddArea(pathArr);
          }
          const first = pathArr[0];
          const ring = Array.isArray(first) ? decodeSubpath(first) : [];
          if (ring.length >= 3) rings.push(ring);
        }
        if (areaMil2 > 0) {
          const st = ensure(copperByLayer, layer);
          st.pours += 1;
          st.areaMm2 += mil2ToMm2(areaMil2);
          if (meta?.net) nets.add(meta.net);
        }
        pours.push({
          layer,
          netName: meta?.net ?? '',
          fills: fills.map((f: any) => ({
            path: Array.isArray(f?.path) ? f.path : [],
            strokeWidth: Number(f?.strokeWidth ?? 0),
            fill: f?.fill === true,
          })),
        });
        break;
      }
      case 'POUR': {
        if (p.netName) nets.add(String(p.netName));
        break;
      }
      case 'COMPONENT': {
        let deviceName = '';
        let deviceUuid = '';
        const raw = p.attrs?.DeviceName;
        if (typeof raw === 'string' && raw.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(raw);
            deviceName = parsed?.name ?? '';
            deviceUuid = parsed?.uuid ?? '';
          } catch {
            deviceName = raw;
          }
        } else if (typeof raw === 'string') {
          deviceName = raw;
        }
        components.push({
          id: String(r.id ?? ''),
          deviceName,
          deviceUuid,
          layerId: Number(p.layerId ?? 1),
          xMil: Number(p.x ?? 0),
          yMil: Number(p.y ?? 0),
          angle: Number(p.angle ?? 0),
        });
        break;
      }
      case 'NET': {
        if (p.netName) nets.add(String(p.netName));
        break;
      }
      case 'PAD_NET': {
        if (p.netName) nets.add(String(p.netName));
        break;
      }
      default:
        break;
    }
  }

  // 合并 LAYER_PHYS：规范里厚度是 0.1mm 单位（盘值 = mm × 10）。
  // 但真实文件会骗人：官方 KiCad→eprj3 示例板里这一列写的其实是 mil
  // （介质 59.449、铜箔 1.379、阻焊 0.394），按 0.1mm 读出来是 6.3mm 的板 + 0.138mm 铜，
  // 按 mil 读是 1.58mm 板 + 0.035mm 铜（1oz），后者才对得上常见工艺。
  // 所以这里按"读出来的整板厚度是否落在 0.4~3.2mm"来判单位，判不了就按规范走并告警。
  const rawThickness = new Map<number, number>();
  for (const [code, rec] of phys) {
    const v = Number(rec.payload?.thickness);
    if (Number.isFinite(v)) rawThickness.set(code, v);
  }
  let sumPer01mm = 0;
  let sumPerMil = 0;
  for (const v of rawThickness.values()) {
    sumPer01mm += v / 10;
    sumPerMil += v * MIL_TO_MM;
  }
  const plausible = (mm: number) => mm >= 0.4 && mm <= 3.2;
  let thicknessScale = 1 / 10; // 规范：0.1mm
  if (!plausible(sumPer01mm) && plausible(sumPerMil)) {
    thicknessScale = MIL_TO_MM;
    warnings.push(
      `叠层厚度按规范读是 ${sumPer01mm.toFixed(2)}mm（不合理），按 mil 读是 ${sumPerMil.toFixed(2)}mm，` +
        `本文件用的是 mil —— 已按 mil 处理，请在 README「解析坑」里留意`,
    );
  }

  for (const [code, rec] of phys) {
    const p = rec.payload ?? {};
    const info = layers.get(code);
    const thicknessMm = rawThickness.has(code) ? (rawThickness.get(code) as number) * thicknessScale : null;
    if (info) {
      info.thicknessMm = thicknessMm;
      info.material = p.material ?? null;
      info.permittivity = p.permittivity ?? null;
      info.zIndex = Number.isFinite(Number(p.zIndex)) ? Number(p.zIndex) : null;
    } else {
      layers.set(code, {
        code,
        name: `layer-${code}`,
        type: 'UNKNOWN',
        enabled: true,
        zIndex: Number.isFinite(Number(p.zIndex)) ? Number(p.zIndex) : null,
        thicknessMm,
        material: p.material ?? null,
        permittivity: p.permittivity ?? null,
      });
    }
  }

  const layerList = [...layers.values()].sort((a, b) => {
    const za = a.zIndex ?? 999;
    const zb = b.zIndex ?? 999;
    if (za !== zb) return za - zb;
    return a.code - b.code;
  });

  let bbox: PcbModel['bbox'] = null;
  for (const ring of rings) {
    if (ring.length < 2) continue;
    const b = ringBBox(ring);
    if (!bbox) bbox = { ...b };
    else {
      bbox.minX = Math.min(bbox.minX, b.minX);
      bbox.minY = Math.min(bbox.minY, b.minY);
      bbox.maxX = Math.max(bbox.maxX, b.maxX);
      bbox.maxY = Math.max(bbox.maxY, b.maxY);
    }
  }
  if (!bbox) warnings.push('没有取到任何铜几何，板框与铜面积都不可用');

  const copperLayers = layerList.filter((l) => {
    const t = l.type.toUpperCase();
    return t === 'TOP' || t === 'BOTTOM' || t.includes('INNER') || t.includes('SIGNAL') || t.includes('PLANE');
  });
  if (copperLayers.length === 0) warnings.push('层表里没有识别出铜层（TOP/BOTTOM/INNER）');

  // 焊盘：从封装库按器件位姿变换落板。这一步失败不致命，但热源会失真，必须明说
  const padRes = resolveFootprintPads(docs, components, lines);
  warnings.push(...padRes.notes);
  // 焊盘铜面积要进每层统计，否则 A4 的"模型面积 vs 栅格面积"会因为一边有焊盘一边没有而对不上
  for (const pad of padRes.pads) {
    const st = copperByLayer.get(pad.layer);
    if (st) {
      st.pads += 1;
      st.areaMm2 += pad.areaMm2;
    } else {
      copperByLayer.set(pad.layer, {
        areaMm2: pad.areaMm2,
        traceLengthMm: 0,
        traces: 0,
        pads: 1,
        pours: 0,
      });
    }
  }

  return {
    source: filePath,
    docUuid: pcbDoc.docUuid,
    editVersion: String(pcbDoc.head?.payload?.editVersion ?? ''),
    layers: layerList,
    copperByLayer,
    components,
    nets: [...nets].filter((n) => n.length > 0).sort(),
    bbox,
    lines,
    pours,
    pads: padRes.pads,
    warnings,
  };
}
