// Run only for fixture generation. The plugin and normal tests never load citeproc.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { runInNewContext } from "node:vm";

const { values } = parseArgs({ options: {
  styles: { type: "string", multiple: true },
  out: { type: "string", default: "tmp/csl-corpus.json" },
  snapshot: { type: "boolean" },
  papers: { type: "string", default: "benchmark/papers.json" },
  omni: { type: "string", default: "/Applications/Zotero.app/Contents/Resources/app/omni.ja" }
} });
const resource = path => execFileSync("unzip", ["-p", values.omni, "chrome/content/zotero/" + path],
  { encoding: "utf8", maxBuffer: 5_000_000 });
const CSL = runInNewContext(resource("xpcom/citeproc.js") + "\nCSL;", { console });
const locale = resource("locale/csl/locales-en-US.xml");

// Deliberately omit DOI and arXiv IDs so bad segmentation cannot hide behind an identifier match.
function papers(rows) {
  return rows.map(([, , count, title], i) => {
    const conference = i >= rows.length / 2;
    const author = Array.from({ length: count }, (_, j) => {
      const [family, given] = rows[(i + j) % rows.length];
      return { family, given };
    });
    return {
      id: String(i + 1), type: conference ? "paper-conference" : "article-journal",
      title, author, issued: { "date-parts": [[2015 + i]] },
      "container-title": conference ? "Proceedings of the Conference on Robot Learning" : "Journal of Visual Computing",
      publisher: "Example Press", "publisher-place": "London", page: (10 + 10 * i) + "-" + (18 + 10 * i),
      volume: String(i + 2), issue: "1"
    };
  });
}

const samples = JSON.parse(readFileSync(values.papers, "utf8"));
const datasets = { standard: papers(samples.standard), complex: papers(samples.complex) };

function* collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* collect(path);
    if (entry.isFile() && entry.name.endsWith(".csl")) yield path;
  }
}

// CSL dependent styles point directly to an independent style. Resolve by id,
// even if a file has been renamed. Force en-US for a comparable formatting sample.
const styleID = url => url?.trim().replace(/^https?:\/\/www\.zotero\.org\/styles\//, "");
const sources = new Map();
const parents = new Map();
const skipped = [];
const selected = values.snapshot
  ? new Set(JSON.parse(readFileSync("benchmark/corpus.json", "utf8")).styles.flatMap(s => [...s.ids, ...s.aliases]))
  : undefined;
for (const directory of values.styles ?? [join(homedir(), "Zotero", "styles")]) {
  for (const path of [...collect(directory)].sort()) {
    const info = readFileSync(path, "utf8").replace(/<!--[\s\S]*?-->/g, "").match(/<info\b[^>]*>([\s\S]*?)<\/info>/)?.[1];
    const id = styleID(info?.match(/<id>([^<]+)<\/id>/)?.[1]);
    if (!id) {
      skipped.push([path, "Missing CSL style id"]);
      continue;
    }
    if (selected && !selected.has(id)) continue;
    if (sources.has(id) || parents.has(id)) continue;
    const link = info.match(/<link\b[^>]*\brel=["']independent-parent["'][^>]*>/)?.[0];
    if (link) parents.set(id, styleID(link.match(/\bhref=["']([^"']+)["']/)?.[1]));
    else sources.set(id, path);
  }
}
for (const id of selected ?? []) {
  if (!sources.has(id) && !parents.has(id)) skipped.push([id, "Missing style"]);
}

function render(style, items) {
  const byID = new Map(items.map(item => [item.id, item]));
  const engine = new CSL.Engine({
    retrieveLocale: () => locale,
    retrieveItem: id => structuredClone(byID.get(String(id)))
  }, style, "en-US", true);
  engine.setOutputFormat("text");
  engine.updateItems([...byID.keys()]);
  const bib = engine.makeBibliography();
  if (!bib || bib[1].length !== items.length) throw new Error("No complete bibliography");
  // citeproc can sort the entries. Recover the actual ID instead of relying on input order.
  const entries = bib[1].map((line, i) => {
    const ids = bib[0].entry_ids[i];
    if (ids.length !== 1 || !byID.has(String(ids[0]))) throw new Error("Non-unique entry id");
    return [Number(ids[0]), line.trim().replace(/\s+/g, " ")];
  });
  if (new Set(entries.map(e => e[0])).size !== items.length) throw new Error("Repeated entry id");
  return entries;
}

const groups = new Map();
const rendered = new Map();
for (const [id, path] of [...sources].sort(([a], [b]) => a.localeCompare(b, "en"))) {
  try {
    const style = readFileSync(path, "utf8");
    const entries = Object.fromEntries(Object.entries(datasets).map(([key, items]) => [key, render(style, items)]));
    const fingerprint = JSON.stringify(entries);
    if (!groups.has(fingerprint)) groups.set(fingerprint, { ids: [], aliases: [], entries });
    const group = groups.get(fingerprint);
    group.ids.push(id);
    rendered.set(id, group);
  } catch (error) {
    skipped.push([id, String(error)]);
  }
}
for (const [id, parent] of [...parents].sort(([a], [b]) => a.localeCompare(b, "en"))) {
  const group = rendered.get(parent);
  if (group) group.aliases.push(id);
  else skipped.push([id, "Unavailable parent " + parent]);
}
if (!groups.size) throw new Error("No usable CSL styles. " + JSON.stringify(skipped.slice(0, 3)));
const items = Object.fromEntries(Object.entries(datasets).map(([name, rows]) => [name, rows.map(row => ({
  id: Number(row.id), title: row.title, authors: row.author.map(author => author.family),
  year: row.issued["date-parts"][0][0], venue: row["container-title"], conference: row.type === "paper-conference",
  volume: row.volume, issue: row.issue, pages: row.page
}))]));
const result = { items, styles: [...groups.values()], skipped };
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, JSON.stringify(result, null, 2) + "\n");
console.log({ independent: rendered.size, dependent: parents.size, distinct: groups.size, skipped: skipped.length, out: values.out });
