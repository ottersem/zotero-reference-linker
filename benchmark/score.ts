import { CitationParser } from "../src/core/CitationParser";
import { LibraryMatcher } from "../src/core/LibraryMatcher";
import { PdfSectionExtractor, type PdfDocument } from "../src/core/PdfSectionExtractor";

interface Paper {
  id: number;
  title: string;
  authors: string[];
  year: number;
  venue: string;
  conference: boolean;
  volume: string;
  issue: string;
  pages: string;
}

type Entry = [id: number, raw: string];
type Dataset = "standard" | "complex";
export interface Corpus {
  items: Record<Dataset, Paper[]>;
  styles: { ids: string[]; aliases: string[]; entries: Record<Dataset, Entry[]> }[];
  skipped: [string, string][];
}

async function library(papers: Paper[]) {
  const items = papers.map(paper => {
    const fields: Record<string, string> = {
      title: paper.title, date: String(paper.year), volume: paper.volume, issue: paper.issue,
      pages: paper.pages, [paper.conference ? "proceedingsTitle" : "publicationTitle"]: paper.venue
    };
    return {
      id: paper.id, key: String(paper.id), libraryID: 1, itemTypeID: paper.conference ? 2 : 1,
      isRegularItem: () => true, isAttachment: () => false,
      getField: (name: string) => fields[name] || "",
      getCreators: () => paper.authors.map(lastName => ({ lastName })),
      getAttachments: () => []
    };
  });
  const matcher = new LibraryMatcher({
    Items: { getAll: async () => items, get: () => false },
    ItemTypes: { getName: (id: number) => id === 1 ? "journalArticle" : "conferencePaper" }
  });
  await matcher.index(1);
  return matcher;
}

function wrap(line: string, width: number) {
  const rows: string[] = [];
  let row = "";
  for (const word of line.split(" ")) {
    if (row && row.length + 1 + word.length > width) {
      rows.push(row);
      row = "";
    }
    row += (row ? " " : "") + word;
  }
  return [...rows, row];
}

type Layout = "clean" | "wrapped" | "columns";
function pdf(entries: Entry[], layout: Layout): PdfDocument {
  const items: { str: string; hasEOL: boolean; transform?: number[] }[] = [{ str: "References", hasEOL: true }];
  if (layout === "columns") {
    // Interleave rows in PDF content order. Indent continuations and insert
    // discretionary hyphens inside words, but keep the original ground truth.
    const heights = [0, 0];
    entries.forEach(([, raw], index) => {
      const column = index < entries.length / 2 ? 0 : 1;
      const rows = wrap(raw, 42).flatMap(row => row.replace(/(\p{Ll}{5})(\p{Ll}{5})/u, "$1-\n$2").split("\n"));
      for (const [i, str] of rows.entries()) {
        const x = 50 + column * 280 + (i ? 12 : 0);
        const y = 760 - 10 * heights[column]!;
        heights[column] = heights[column]! + 1;
        items.push({ str, hasEOL: true, transform: [1, 0, 0, 1, x, y] });
      }
    });
    items[0]!.transform = [1, 0, 0, 1, 50, 780];
    items.sort((a, b) => b.transform![5]! - a.transform![5]!);
  } else {
    for (const [, raw] of entries) {
      for (const str of layout === "clean" ? [raw] : wrap(raw, 45)) items.push({ str, hasEOL: true });
    }
  }
  return { numPages: 1, async getPage() { return { async getTextContent() { return { items }; } }; } };
}

const scenarios = [
  ["standard", "clean"], ["complex", "wrapped"], ["complex", "columns"]
] as const;

export async function benchmark(corpus: Corpus) {
  const parser = new CitationParser();
  const extractor = new PdfSectionExtractor();
  const rows = [];
  for (const [dataset, layout] of scenarios) {
    const papers = corpus.items[dataset];
    const matcher = await library(papers);
    // Same title, venue and year, but a conflicting first author. Never
    // count an abstention here as an additional successful positive match.
    const absent = await library(papers.map(paper => ({ ...paper, authors: ["Different"], id: paper.id + 1000 })));
    for (const { ids, aliases, entries } of corpus.styles) {
      const expected = entries[dataset];
      const remaining = new Map(expected.map(([id, raw]) => [raw, id]));
      const refs = (await extractor.extract(pdf(expected, layout)))?.references ?? [];
      const failures = [];
      let oracle = 0, exact = 0, linked = 0, wrong = 0, partial = 0, falseLinks = 0;
      for (const [id, raw] of expected) {
        const parsed = parser.parse({ raw, fragments: [] });
        if (matcher.match(parsed)?.record.item.id === id) oracle++;
        else failures.push({ problem: "parse", id, raw, title: parsed.title, author: parsed.firstAuthor });
      }
      for (const ref of refs) {
        const raw = ref.raw.replace(/\s+/g, " ").trim();
        const id = remaining.get(raw);
        const parsed = parser.parse(ref);
        const actual = matcher.match(parsed)?.record.item.id;
        if (absent.match(parsed)) {
          falseLinks++;
          failures.push({ problem: "conflicting author", raw });
        }
        if (id === undefined) {
          if (actual !== undefined) partial++;
          failures.push({ problem: "boundary", raw, actual });
          continue;
        }
        remaining.delete(raw);
        exact++;
        if (actual === id) linked++;
        else {
          if (actual !== undefined) wrong++;
          failures.push({ problem: "match", id, actual, raw });
        }
      }
      for (const id of remaining.values()) failures.push({ problem: "missing", id });
      rows.push({ layout, ids, aliases, total: expected.length, blocks: refs.length,
        exact, linked, oracle, wrong, partial, falseLinks, failures });
    }
  }
  return rows;
}
