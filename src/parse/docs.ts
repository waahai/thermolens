/**
 * 一个 .epcb2 文件其实是"文档容器"：里面可以同时躺着 SYMBOL / FOOTPRINT /
 * DEVICE / PCB 多个文档，用 DOCHEAD 记录切分。取 PCB 页时必须先按 DOCHEAD 分组，
 * 否则会把封装库里的 PAD、LINE 当成板上的铜。
 */
import type { RawRecord } from './records.js';

export interface Doc {
  docType: string;
  docUuid: string;
  head: RawRecord | null;
  records: RawRecord[];
}

export function splitDocuments(records: RawRecord[]): Doc[] {
  const docs: Doc[] = [];
  let cur: Doc | null = null;

  for (const r of records) {
    if (r.type === 'DOCHEAD') {
      cur = {
        docType: r.payload?.docType ?? 'UNKNOWN',
        docUuid: r.payload?.uuid ?? '',
        head: r,
        records: [],
      };
      docs.push(cur);
      continue;
    }
    if (!cur) {
      cur = { docType: 'UNKNOWN', docUuid: '', head: null, records: [] };
      docs.push(cur);
    }
    cur.records.push(r);
  }
  return docs;
}

export function pickDoc(docs: Doc[], docType: string): Doc | undefined {
  return docs.find((d) => d.docType === docType);
}
