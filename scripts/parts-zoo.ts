import { readFileSync, writeFileSync } from 'node:fs';
import { buildReportHtml } from '../src/report/html.js';
import type { FieldFile } from '../src/model/field.js';
import type { PartBox } from '../src/report/parts.js';

const field = JSON.parse(readFileSync('out/field.json', 'utf8')) as FieldFile;
const P = (x: number, y: number, kind: PartBox['kind'], w: number, h: number, heightMm: number, pads: number, name = '', angle = 0): PartBox =>
  ({ xMm: x, yMm: y, angle, name: name || kind, kind, wMm: w, hMm: h, heightMm, oxMm: 0, ozMm: 0, pads, powerW: 0 });

// 尺寸按真实封装取值，摆成三排：无源件 / 有引脚封装 / 带壳件
const parts: PartBox[] = [
  P(1.6, -4.2, 'chip', 1.5, 0.8, 0.5, 2, 'Res_0603'),
  P(3.6, -4.2, 'chip', 1.5, 0.8, 0.5, 2, 'CAP_0603', 90),
  P(5.6, -4.2, 'led', 1.6, 0.8, 0.6, 2, 'LED_0603'),
  P(8.6, -4.2, 'crystal', 3.2, 2.5, 0.9, 4, 'XTAL_3225'),
  P(12.0, -4.2, 'sot', 2.9, 1.6, 1.0, 3, 'SOT-23'),

  P(3.2, -8.0, 'soic', 4.9, 3.9, 1.5, 8, 'SOIC-8'),
  P(7.4, -8.0, 'qfn', 3.0, 3.0, 0.85, 16, 'QFN-16'),
  P(10.8, -8.0, 'qfp', 5.0, 5.0, 1.4, 32, 'LQFP-32'),

  P(2.2, -12.6, 'electrolytic', 4.0, 4.0, 5.4, 2, 'CAP_AL_4x5.4'),
  P(6.0, -12.6, 'switch', 3.5, 3.0, 1.6, 2, 'SW_TACT'),
  P(9.8, -12.6, 'header', 5.0, 2.5, 2.5, 2, 'Header_1x2'),
  P(12.2, -12.6, 'connector', 4.0, 2.6, 1.6, 4, 'USB_Micro'),
];
writeFileSync('out/parts-lab.html', buildReportHtml(field, { parts }), 'utf8');
console.log('zoo ok', parts.length);
