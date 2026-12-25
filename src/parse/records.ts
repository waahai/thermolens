/**
 * .eprj3 源码文件的记录层解析。
 *
 * 文件形态：一行一条记录，形如
 *   {"type":"LINE","ticket":936,"id":"..."}||{"netName":"VCC",...}|
 * 即 head + "||" + payload + "|"。head 里带 type/id，payload 是业务字段。
 * payload 允许为空（形如 `...}|||`），此时按 null 处理。
 */

export type Json = any;

export interface RawRecord {
  /** 记录在文件中的物理行号，从 1 开始，报错定位用 */
  line: number;
  type: string;
  id?: string;
  head: Json;
  payload: Json;
}

export function parseRecordFile(text: string): RawRecord[] {
  const out: RawRecord[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw || !raw.trim()) continue;
    const sep = raw.indexOf('||');
    if (sep < 0) continue;

    let head: Json;
    try {
      head = JSON.parse(raw.slice(0, sep));
    } catch {
      continue; // 非记录行（如末尾残片），跳过而不是整文件失败
    }
    if (!head || typeof head.type !== 'string') continue;

    let tail = raw.slice(sep + 2);
    if (tail.endsWith('|')) tail = tail.slice(0, -1);

    let payload: Json = null;
    if (tail.trim().length > 0) {
      try {
        payload = JSON.parse(tail);
      } catch {
        payload = null;
      }
    }
    out.push({ line: i + 1, type: head.type, id: head.id, head, payload });
  }
  return out;
}
