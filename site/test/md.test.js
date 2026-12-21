import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, esc } from "../public/md.js";

test("nomes com HTML sao escapados em tabelas, listas, titulos e citacoes", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const md = [
    `# ${evil}`,
    "",
    `> aviso ${evil}`,
    "",
    "| Jogador | Tag |",
    "|---|---|",
    `| ${evil} | #A |`,
    "",
    `- ${evil}`,
    "",
    `texto ${evil}`,
  ].join("\n");
  const html = renderMarkdown(md);
  assert.equal(/<img/i.test(html), false);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /<table>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<ul>/);
});

test("tabelas: barra escapada dentro do nome e separadores", () => {
  const html = renderMarkdown("| A | B |\n|---|---|\n| x\\|y | 2 |\n");
  assert.match(html, /<td>x\|y<\/td>/);
  assert.match(html, /<th>A<\/th><th>B<\/th>/);
});

test("titulos, regua e paragrafos", () => {
  const html = renderMarkdown("# T\n\n## S\n\nlinha 1\nlinha 2\n\n---\nfim");
  assert.match(html, /<h1>T<\/h1>/);
  assert.match(html, /<h2>S<\/h2>/);
  assert.match(html, /<p>linha 1 linha 2<\/p>/);
  assert.match(html, /<hr>/);
});

test("renderiza um relatorio real gerado pelo reports.py", () => {
  const md = [
    "# Relatório diário — 2026-12-21", "",
    "Período: 2026-12-20 06:10 → 2026-12-21 06:10 (America/Sao_Paulo)", "",
    "## Resumo", "", "- Membros atuais: 6", "- Entradas: 1 · Saídas: 1", "",
    "> Reset de temporada detectado (2026-12-15 05:00).", "",
    "## Entradas e saídas", "",
    "| Quando | Evento | Jogador | Tag | Cargo | Troféus |", "|---|---|---|---|---|---|",
    "| 2026-12-20 12:00 | Saiu | Edu | #E | Membro | 880 |", "",
    "---", "Atividade = mudança de troféus.",
  ].join("\n");
  const html = renderMarkdown(md);
  assert.match(html, /<li>Membros atuais: 6<\/li>/);
  assert.match(html, /<td>Edu<\/td>/);
  assert.equal(html.includes("|---"), false);
});

test("esc cuida de null e aspas", () => {
  assert.equal(esc(null), "");
  assert.equal(esc(`"'<>&`), "&quot;&#39;&lt;&gt;&amp;");
});

test("negrito, código e lista numerada são renderizados sem abrir brecha de HTML", async () => {
  const { renderMarkdown } = await import("../public/md.js");
  const out = renderMarkdown("**Ana** <img src=x onerror=1> `#A`\n\n1. um **dois**\n2. três");
  assert.match(out, /<strong>Ana<\/strong> &lt;img src=x onerror=1&gt; <code>#A<\/code>/);
  assert.match(out, /<ol><li>um <strong>dois<\/strong><\/li><li>três<\/li><\/ol>/);
  assert.doesNotMatch(out, /<img/);
});
