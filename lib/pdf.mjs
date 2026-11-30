// Minimal dependency-free PDF writer for text reports: A4 pages, Helvetica, headings,
// wrapped paragraphs, simple tables and a footer with page numbers.
const W = 595, H = 842, M = 50;
const replacements = { "…": "...", "–": "-", "—": "-", "“": '"', "”": '"', "‘": "'", "’": "'", "→": "->", "·": "-", "×": "x", "✓": "v", "•": "-" };

function clean(text) {
  return String(text ?? "")
    .replace(/[…–—“”‘’→·×✓•]/g, (c) => replacements[c])
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
}
const esc = (s) => clean(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const width = (s, size) => clean(s).length * size * 0.5;

function wrap(text, size, max) {
  const out = [];
  for (const para of clean(text).split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const next = line ? line + " " + word : word;
      if (width(next, size) <= max) line = next;
      else {
        if (line) out.push(line);
        let w = word;
        while (width(w, size) > max) {
          const n = Math.floor(max / (size * 0.5));
          out.push(w.slice(0, n));
          w = w.slice(n);
        }
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

export class PdfReport {
  constructor({ title, footer }) {
    this.title = title;
    this.footer = footer;
    this.pages = [];
    this.newPage();
  }
  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = H - M;
  }
  ensure(h) {
    if (this.y - h < M + 20) this.newPage();
  }
  write(text, { size = 10, bold = false, x = M, color = null } = {}) {
    this.ops.push(
      (color ? color.join(" ") + " rg " : "0 0 0 rg ") +
        `BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(1)} ${this.y.toFixed(1)} Td (${esc(text)}) Tj ET`,
    );
  }
  heading(text, level = 1) {
    const size = level === 1 ? 16 : 12;
    this.ensure(size * 2.5);
    this.y -= level === 1 ? 10 : 6;
    this.write(text, { size, bold: true });
    this.y -= size * 1.4;
  }
  paragraph(text, { size = 10, bold = false, color = null } = {}) {
    for (const line of wrap(text, size, W - 2 * M)) {
      this.ensure(size * 1.4);
      this.write(line, { size, bold, color });
      this.y -= size * 1.4;
    }
    this.y -= 3;
  }
  table(headers, rows, widths) {
    const size = 8.5;
    const total = widths.reduce((a, b) => a + b, 0);
    const cols = widths.map((w) => (w / total) * (W - 2 * M));
    const draw = (cells, bold) => {
      const wrapped = cells.map((c, i) => wrap(c, size, cols[i] - 6));
      const height = Math.max(...wrapped.map((l) => l.length)) * size * 1.3 + 4;
      this.ensure(height + (bold ? 0 : 0));
      let x = M;
      wrapped.forEach((lines, i) => {
        const top = this.y;
        lines.forEach((line, j) => {
          this.y = top - j * size * 1.3;
          this.write(line, { size, bold, x });
        });
        this.y = top;
        x += cols[i];
      });
      this.y -= height;
      this.ops.push(`0.8 0.8 0.8 RG ${M} ${(this.y + size).toFixed(1)} m ${W - M} ${(this.y + size).toFixed(1)} l S`);
    };
    draw(headers, true);
    if (!rows.length) draw(["None", ...headers.slice(1).map(() => "")], false);
    for (const row of rows) draw(row.map((c) => String(c ?? "")), false);
    this.y -= 6;
  }
  toBuffer() {
    const n = this.pages.length;
    this.pages.forEach((ops, i) => {
      ops.push(`0.4 0.4 0.4 rg BT /F1 8 Tf ${M} 30 Td (${esc(this.footer + " - page " + (i + 1) + " of " + n)}) Tj ET`);
    });
    const objects = [];
    const add = (body) => objects.push(body) && objects.length;
    const catalog = add(null), pagesId = add(null);
    const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const kids = [];
    for (const ops of this.pages) {
      const stream = Buffer.from(ops.join("\n"), "latin1");
      const content = add(`<< /Length ${stream.length} >>\nstream\n${stream.toString("latin1")}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Count ${kids.length} >>`;
    const info = add(`<< /Title (${esc(this.title)}) /Producer (ComplyOS) >>`);
    let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
    const offsets = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, "latin1"));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, "latin1");
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
}
