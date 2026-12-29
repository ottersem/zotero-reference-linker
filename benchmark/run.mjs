import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  corpus: { type: "string", default: "benchmark/corpus.json" },
  json: { type: "boolean" }
} });
const corpus = JSON.parse(readFileSync(values.corpus, "utf8"));
const bundle = await build({ entryPoints: ["benchmark/score.ts"], platform: "node", format: "esm", bundle: true, write: false });
const { benchmark } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const rows = await benchmark(corpus);
if (values.json) {
  console.log(JSON.stringify({ rows, skipped: corpus.skipped }, null, 2));
} else {
  const totals = [];
  for (const layout of new Set(rows.map(row => row.layout))) {
    const sample = rows.filter(row => row.layout === layout);
    for (const weighting of ["distinct", "independent"]) {
      const summary = { layout, weighting };
      for (const field of ["total", "blocks", "exact", "linked", "oracle", "wrong", "partial", "falseLinks"]) {
        summary[field] = sample.reduce((sum, row) => sum + row[field] * (weighting === "distinct" ? 1 : row.ids.length), 0);
      }
      totals.push(summary);
    }
  }
  console.table(corpus.styles.map(({ ids }) => ({
    style: ids.join(" / "),
    ...Object.fromEntries(rows.filter(row => row.ids === ids).map(row => [row.layout, row.linked + "/" + row.total]))
  })));
  console.table(totals);
  console.log("Skipped", corpus.skipped.length, "Dependent aliases", corpus.styles.reduce((a, s) => a + s.aliases.length, 0));
}
