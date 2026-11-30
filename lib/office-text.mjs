// Extracts text from Office Open XML (.docx, .xlsx, .pptx) and OpenDocument files without
// dependencies: a minimal ZIP reader with size limits against zip bombs.
import { inflateRawSync } from "node:zlib";

const wanted = (name) =>
  /^word\/(document|header\d*|footer\d*)\.xml$/.test(name) ||
  /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name) ||
  /^ppt\/slides\/slide\d+\.xml$/.test(name) ||
  name === "content.xml";

export function officeText(buffer, { maxOutput = 20 * 1024 * 1024 } = {}) {
  const buf = Buffer.from(buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Error("Not a ZIP file");
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const parts = [];
  let produced = 0;
  for (let n = 0; n < entries && n < 5000; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw Error("Corrupt ZIP directory");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw Error("Corrupt ZIP entry");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    const remaining = maxOutput - produced;
    if (remaining <= 0) break;
    const xml = method === 0 ? data.subarray(0, remaining) : method === 8 ? inflateRawSync(data, { maxOutputLength: remaining }) : null;
    if (!xml) continue;
    produced += xml.length;
    parts.push(xml.toString("utf8").replace(/<[^>]+>/g, " "));
  }
  return parts.join(" ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ");
}
