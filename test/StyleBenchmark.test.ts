import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { benchmark, type Corpus } from "../benchmark/score";

const corpus: Corpus = JSON.parse(readFileSync(new URL("../benchmark/corpus.json", import.meta.url), "utf8"));

describe("offline CSL regression corpus", () => {
  it("covers every independent style once and keeps dependent styles out of the score", () => {
    expect(corpus.skipped).toEqual([]);
    const ids = corpus.styles.flatMap(group => group.ids);
    const aliases = corpus.styles.flatMap(group => group.aliases);
    expect(new Set(ids).size).toBeGreaterThanOrEqual(42);
    expect(new Set([...ids, ...aliases]).size).toBe(ids.length + aliases.length);
    expect(corpus.styles.find(group => group.ids.includes("nature"))?.aliases).toContain("nature-communications");
    expect(new Set(corpus.styles.map(group => JSON.stringify(group.entries))).size).toBe(corpus.styles.length);
  });

  it("recovers complete entries and correct IDs without linking conflicting authors", async () => {
    const rows = await benchmark(corpus);
    expect(rows).toHaveLength(3 * corpus.styles.length);
    for (const row of rows) {
      const context = row.ids.join(", ") + " / " + row.layout;
      expect(row.failures, context).toEqual([]);
      expect(row, context).toMatchObject({
        total: 10, blocks: 10, exact: 10, linked: 10, oracle: 10, wrong: 0, partial: 0, falseLinks: 0
      });
    }
  });
});
