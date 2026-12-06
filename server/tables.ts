// Análise de tabelas CSV/TSV para o agente: perfil das colunas e agrupamentos, com gráfico de barras em texto.

export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const first = clean.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t", "|"].map((d) => ({ d, n: first.split(d).length })).sort((a, b) => b.n - a.n)[0].d;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

/** Número em formato brasileiro ou internacional ("1.234,56", "1,234.56", "12,5", "-3"). */
export function toNumber(raw: string): number | null {
  let s = raw.trim().replace(/^R\$\s*|^\$\s*|%$/g, "").replace(/\s/g, "");
  if (!s || !/^[-+]?[\d.,]+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (lastComma >= 0) s = /,\d{3}$/.test(s) && (s.match(/,/g) ?? []).length > 1 ? s.replace(/,/g, "") : s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const fmt = (n: number) => (Math.abs(n) >= 1000 || Number.isInteger(n) ? n.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : n.toLocaleString("pt-BR", { maximumFractionDigits: 4 }));

function bar(value: number, max: number, width = 24): string {
  return "█".repeat(Math.max(value > 0 ? 1 : 0, Math.round((value / (max || 1)) * width)));
}

export function analyzeCsv(text: string, opts: { groupBy?: string; value?: string } = {}): string {
  const rows = parseCsv(text);
  if (rows.length < 2) return "A tabela precisa de um cabeçalho e ao menos uma linha.";
  const header = rows[0].map((h, i) => h.trim() || `coluna_${i + 1}`);
  const data = rows.slice(1);
  const col = (name?: string) => (name ? header.findIndex((h) => h.toLowerCase() === name.toLowerCase()) : -1);

  const gi = col(opts.groupBy);
  if (opts.groupBy && gi < 0) return `Coluna "${opts.groupBy}" não existe. Colunas: ${header.join(", ")}.`;
  if (gi >= 0) {
    const vi = col(opts.value);
    if (opts.value && vi < 0) return `Coluna "${opts.value}" não existe. Colunas: ${header.join(", ")}.`;
    const groups = new Map<string, { n: number; sum: number }>();
    for (const r of data) {
      const key = (r[gi] ?? "").trim() || "(vazio)";
      const g = groups.get(key) ?? { n: 0, sum: 0 };
      g.n++;
      if (vi >= 0) g.sum += toNumber(r[vi] ?? "") ?? 0;
      groups.set(key, g);
    }
    const list = [...groups.entries()].sort((a, b) => (vi >= 0 ? b[1].sum - a[1].sum : b[1].n - a[1].n)).slice(0, 15);
    const metric = (g: { n: number; sum: number }) => (vi >= 0 ? g.sum : g.n);
    const max = Math.max(...list.map(([, g]) => metric(g)), 0);
    const title = vi >= 0 ? `Soma de ${header[vi]} por ${header[gi]}` : `Contagem de linhas por ${header[gi]}`;
    return [`${title} (${groups.size} grupos${groups.size > 15 ? ", mostrando os 15 maiores" : ""}):`, "", ...list.map(([k, g]) => `${k.padEnd(24).slice(0, 24)} ${bar(metric(g), max)} ${fmt(metric(g))}${vi >= 0 ? ` (${g.n} linhas)` : ""}`)].join("\n");
  }

  const lines = [`Tabela: ${data.length} linhas, ${header.length} colunas.`, ""];
  header.forEach((name, i) => {
    const vals = data.map((r) => (r[i] ?? "").trim());
    const filled = vals.filter((v) => v !== "");
    const nums = filled.map(toNumber).filter((n): n is number => n !== null);
    const empty = vals.length - filled.length;
    if (filled.length > 0 && nums.length / filled.length >= 0.9) {
      const sorted = [...nums].sort((a, b) => a - b);
      const sum = nums.reduce((s, n) => s + n, 0);
      const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      lines.push(`- **${name}** (numérica): mín ${fmt(sorted[0])}, máx ${fmt(sorted[sorted.length - 1])}, média ${fmt(sum / nums.length)}, mediana ${fmt(median)}, soma ${fmt(sum)}${empty ? `, ${empty} vazios` : ""}`);
    } else {
      const counts = new Map<string, number>();
      for (const v of filled) counts.set(v, (counts.get(v) ?? 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([v, n]) => `${v.slice(0, 30)} (${n})`);
      lines.push(`- **${name}** (texto): ${counts.size} valores distintos${empty ? `, ${empty} vazios` : ""}. Mais comuns: ${top.join(", ")}`);
    }
  });
  lines.push("", "Amostra das primeiras linhas:", "", `| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...data.slice(0, 5).map((r) => `| ${header.map((_, i) => (r[i] ?? "").slice(0, 30)).join(" | ")} |`));
  lines.push("", 'Dica: use group_by e value para agrupar (ex.: group_by="categoria", value="valor").');
  return lines.join("\n");
}
