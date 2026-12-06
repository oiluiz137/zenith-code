// Leitura de documentos: PDF (texto, com marcação de página), DOCX e XLSX. Tudo local, sem enviar nada para fora.
// DOCX e XLSX são arquivos ZIP com XML; o leitor de ZIP abaixo usa só o node:zlib. PDF usa a biblioteca unpdf (pdf.js).
// Limites: PDF escaneado (só imagem) não tem texto e precisaria de OCR, que não está incluído; fórmulas do XLSX mostram o valor guardado.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const DOCUMENT_EXT = new Set([".pdf", ".docx", ".xlsx"]);
export const isDocument = (file: string) => DOCUMENT_EXT.has(path.extname(file).toLowerCase());

const MAX_DOC_BYTES = 40_000_000;
const MAX_ENTRY_BYTES = 60_000_000;

// ---------- ZIP ----------

export function readZip(buf: Buffer): Map<string, () => Buffer> {
  const entries = new Map<string, () => Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Arquivo ZIP inválido ou corrompido.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Diretório do ZIP corrompido.");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    entries.set(name, () => {
      if (usize > MAX_ENTRY_BYTES) throw new Error(`${name} é grande demais.`);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + csize);
      if (method === 0) return Buffer.from(raw);
      if (method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
      throw new Error(`Compressão do ZIP não suportada (método ${method}).`);
    });
  }
  return entries;
}

// ---------- XML ----------

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");

/** Texto dos trechos <w:t> de um parágrafo, com tabulações e quebras de linha. */
function paragraphText(xml: string): string {
  let out = "";
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out += m[1] !== undefined ? decodeXml(m[1]) : m[0].startsWith("<w:tab") ? "\t" : "\n";
  return out;
}

export function docxText(buf: Buffer): string {
  const zip = readZip(buf);
  const doc = zip.get("word/document.xml");
  if (!doc) throw new Error("Não achei word/document.xml: este arquivo não parece um DOCX.");
  const xml = doc().toString("utf8");
  const lines: string[] = [];
  // Tabelas viram linhas com células separadas por " | "; o resto são parágrafos (títulos ganham #).
  const body = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (tbl) => {
    const rows = [...tbl.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((x) => paragraphText(x[0])).join(" ").trim()).join(" | "));
    return `<w:p><w:t>${rows.join("\n").replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:p>`;
  });
  for (const m of body.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const text = paragraphText(m[0]);
    if (!text.trim()) continue;
    const h = /<w:pStyle w:val="(?:Heading|Titulo|Título)(\d)"/i.exec(m[0]);
    lines.push(h ? `${"#".repeat(Math.min(6, Number(h[1])))} ${text.trim()}` : text.trimEnd());
  }
  return lines.join("\n");
}

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "") n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

export function xlsxText(buf: Buffer, maxRows = 500): string {
  const zip = readZip(buf);
  const shared: string[] = [];
  const ss = zip.get("xl/sharedStrings.xml");
  if (ss) for (const si of ss().toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(decodeXml([...si[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const names: string[] = [];
  const wb = zip.get("xl/workbook.xml");
  if (wb) for (const s of wb().toString("utf8").matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)) names.push(decodeXml(s[1]));
  const sheets = [...zip.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  if (sheets.length === 0) throw new Error("Não achei planilhas: este arquivo não parece um XLSX.");
  const out: string[] = [];
  sheets.forEach((file, i) => {
    out.push(`## ${names[i] ?? `Planilha ${i + 1}`}`);
    let rows = 0;
    for (const r of zip.get(file)!().toString("utf8").matchAll(/<row\b[\s\S]*?<\/row>/g)) {
      if (rows >= maxRows) {
        out.push(`… (mostrando só as ${maxRows} primeiras linhas)`);
        break;
      }
      const cells: string[] = [];
      for (const c of r[0].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\br="([A-Z]+\d+)"/.exec(c[1])?.[1];
        const type = /\bt="(\w+)"/.exec(c[1])?.[1];
        const inner = c[2] ?? "";
        let v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
        if (type === "s") v = shared[Number(v)] ?? "";
        else if (type === "inlineStr") v = decodeXml([...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""));
        else v = decodeXml(v);
        if (ref) cells[colIndex(ref)] = v;
      }
      if (cells.some((x) => x)) {
        out.push(Array.from(cells, (x) => x ?? "").join(" | "));
        rows++;
      }
    }
  });
  return out.join("\n");
}

export async function pdfText(buf: Buffer): Promise<string> {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text, totalPages } = await extractText(pdf, { mergePages: false });
  const pages = (Array.isArray(text) ? text : [text]).map((t, i) => `[página ${i + 1} de ${totalPages}]\n${t.trim()}`);
  const all = pages.join("\n\n");
  if (all.replace(/\[página \d+ de \d+\]/g, "").trim().length === 0) throw new Error("Este PDF não tem texto (parece escaneado, só imagens). Seria preciso OCR, que não está incluído.");
  return all;
}

/** Extrai o texto de um PDF, DOCX ou XLSX a partir dos bytes. */
export async function extractDocument(name: string, buf: Buffer): Promise<string> {
  if (buf.length > MAX_DOC_BYTES) throw new Error(`Documento grande demais (limite de ${MAX_DOC_BYTES / 1_000_000} MB).`);
  switch (path.extname(name).toLowerCase()) {
    case ".pdf": return pdfText(buf);
    case ".docx": return docxText(buf);
    case ".xlsx": return xlsxText(buf);
    default: throw new Error("Formato de documento não suportado.");
  }
}

export async function extractDocumentFile(file: string): Promise<string> {
  return extractDocument(file, fs.readFileSync(file));
}
