import { describe, expect, it, vi } from "vitest";
import { CitationParser } from "../src/core/CitationParser";
import type { MatchResult } from "../src/core/types";
import { FixtureDocument } from "./readerFixture";
import { findIndexedReferenceMarkers, ReferenceOverlay, unmatchedReferenceActions } from "../src/reader/ReferenceOverlay";

describe("findIndexedReferenceMarkers", () => {
  it("locates parenthesized bibliography markers without matching issues or years", () => {
    const text = "(1) Brown, A. Journal 12 (2), 47–55 (2021). ( 2 ) de Vries, E. Another paper.";
    expect(findIndexedReferenceMarkers(text)).toEqual([{ index: 1, start: 0 }, { index: 2, start: text.indexOf("( 2 )") }]);
  });

  it("finds bracketed and plain numbered reference markers", () => {
    const text = "References 1. Mead, D. J. Paper one. 2) Sepahvand, K. Paper two. [3] Gu, M. Paper three.";
    expect(findIndexedReferenceMarkers(text).map(marker => marker.index)).toEqual([1, 2, 3]);
  });

  it("does not treat years or decimal values as reference markers", () => {
    expect(findIndexedReferenceMarkers("Paper. 1975, 40, 19-39. CFL = 1.1.")).toEqual([]);
  });

  it("uses the same bare, joined, split, and superscript markers as extraction", () => {
    const text = "1.Mead, D. J. 2)Young, A. ³T. Rossing ⁴ H. Fletcher 5 Smith JA, 6\nR. Young ⁷Technical documents. [8] A. Author";
    const markers = findIndexedReferenceMarkers(text);
    expect(markers.map(m => m.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(markers.map(m => text[m.start])).toEqual(["1", "2", "³", "⁴", "5", "6", "⁷", "["]);
  });
});

const match: MatchResult = {
  method: "title-exact", score: 1,
  record: { item: { id: 1 } as ZoteroItem, title: "A useful paper title", normalizedTitle: "a useful paper title", pdfAttachmentID: 101 }
};

describe("ReferenceOverlay", () => {
  it("copies the chosen title and leaves a newly opened menu alone when the clipboard finishes", async () => {
    const doc = new FixtureDocument();
    const titles = ["A study of string vibrations", "Another study of piano acoustics"];
    const [first, second] = doc.addPage(1, titles);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const copy = vi.fn(() => pending);
    const overlay = new ReferenceOverlay(doc.document, vi.fn(), vi.fn(), copy);
    overlay.indexPages(0, 0);
    for (const title of titles) overlay.renderTitleUnmatched(title, { raw: title, title });

    first!.click();
    const copyButton = doc.menu!.children[1]!;
    expect(copyButton.textContent).toBe("Copy title");
    copyButton.click();
    expect(copy).toHaveBeenCalledWith(titles[0]);
    expect(doc.menu).toBeUndefined();

    second!.click();
    const nextMenu = doc.menu;
    expect(nextMenu).toBeDefined();
    finish();
    await pending;
    expect(doc.menu).toBe(nextMenu);
    overlay.destroy();
  });

  it("marks an unmatched indexed reference with the gray-highlight class", () => {
    const doc = new FixtureDocument();
    const spans = doc.addPage(1, ["1.", "Missing library paper."]);
    const overlay = new ReferenceOverlay(doc.document, () => {});
    overlay.indexPages(0, 0);
    expect(overlay.renderIndexedUnmatched(1, { raw: "1. Missing library paper." })).toBe(true);
    expect(spans.every(span => span.classList.contains("reference-linker-unmatched"))).toBe(true);
    expect(doc.getElementById("reference-linker-style")?.textContent).toContain(".reference-linker-unmatched");
    expect(overlay.linkCount()).toBe(0);
    overlay.destroy();
    expect(spans.every(span => !span.classes.size)).toBe(true);
  });

  it("anchors #8-C reference 9 beside the actual entry, not the in-text citation, caption or footer", () => {
    const doc = new FixtureDocument();
    const spans = doc.addPage(15, [
      "See [9] for details.", "9. Results from the experiment.", "⁹", "A. Galembo, “Perceptual rel-",
      "evance of inharmonicity and spectral envelope in the piano bass range,”", "Acta Acust. Acust. 90, 528–536 (2004).",
      "FIG. 9. Spectra", "3201", "https://doi.org/10.1121/10.0039660"
    ]);
    doc.addPage(16, ["¹⁰R. Plomp, “Tonal consonance and critical bandwidth,” Journal 38, 548–560 (1965)."]);
    const open = vi.fn();
    const overlay = new ReferenceOverlay(doc.document, open);
    overlay.indexPages(14, 15);
    const raw = "9 A. Galembo, “Perceptual relevance of inharmonicity and spectral envelope in the piano bass range,” Acta Acust. Acust. 90, 528–536 (2004).";
    const citation = new CitationParser().parse({ raw, fragments: [] });
    expect(overlay.renderIndexed(9, match, "ref:9", citation)).toBe(true);
    expect(overlay.renderIndexed(9, match, "ref:9", citation)).toBe(false);
    expect(spans.filter(s => s.classes.has("reference-linker-hit"))).toEqual(spans.slice(2, 6));
    expect(doc.badges[0]?.style.top).toBe(spans[5]!.top + "px");
    expect(doc.badges[0]?.textContent).toBe("↗ PDF");
    doc.badges[0]!.click();
    expect(open).toHaveBeenCalledWith(match);
    expect(overlay.linkCount()).toBe(1);
  });

  it("uses a unique title if the number is missing and leaves repeated titles unlinked", () => {
    const doc = new FixtureDocument();
    const spans = doc.addPage(1, ["9. Body text", "References", "A. Author,", "A useful paper title", "Footer"]);
    const overlay = new ReferenceOverlay(doc.document, () => {});
    const citation = { raw: "9 A. Author, A useful paper title (2005).", title: "A useful paper title" };
    overlay.indexPages(0, 1, "References");
    expect(overlay.renderIndexed(9, match, "ref:9", citation)).toBe(true);
    expect(doc.badges[0]?.style.top).toBe(spans[3]!.top + "px");
    overlay.clear();
    doc.addPage(2, ["A useful paper title"]);
    overlay.indexPages(0, 1, "References");
    expect(overlay.renderIndexed(9, match, "ref:9", citation)).toBe(false);
    expect(overlay.linkCount()).toBe(0);
  });

  it("keeps a wrong index from claiming other spans when no reference text matches", () => {
    const doc = new FixtureDocument();
    const spans = doc.addPage(1, ["[1] See the experimental setup.", "Fig. 1. A caption.", "Some discussion."]);
    const overlay = new ReferenceOverlay(doc.document, () => {});
    overlay.indexPages(0, 0);
    expect(overlay.renderIndexed(1, match, "ref:1", { raw: "[1] A. Einstein, Ann. Phys. 17, 891 (1905)." })).toBe(false);
    expect(spans.every(s => !s.classes.size)).toBe(true);
  });

  it("limits title fallback to the bibliography even when small-caps headings are split", () => {
    const doc = new FixtureDocument();
    const title = "A useful paper title";
    const spans = doc.addPage(1, [title, "R", "EFERENCES", "A. Author,", title, "A", "PPENDIX", title]);
    const overlay = new ReferenceOverlay(doc.document, () => {});
    overlay.indexPages(0, 0, "References", "Appendix");
    expect(overlay.renderIndexed(1, match, "ref:1", { title, raw: "[1] A. Author, " + title })).toBe(true);
    expect(doc.badges[0]?.style.top).toBe(spans[4]!.top + "px");
  });
});

describe("unmatchedReferenceActions", () => {
  it("offers DOI, Scholar search, and title copy when metadata is available", () => {
    expect(unmatchedReferenceActions({
      raw: "Example reference",
      doi: "10.1234/example",
      title: "A useful paper title"
    })).toEqual([
      { kind: "open", label: "Open DOI", value: "https://doi.org/10.1234/example" },
      { kind: "open", label: "Search", value: "https://scholar.google.com/scholar?q=A%20useful%20paper%20title" },
      { kind: "copy", label: "Copy title", value: "A useful paper title" }
    ]);
  });

  it("falls back to searching and copying the full reference when no title is available", () => {
    expect(unmatchedReferenceActions({ raw: "Author, Journal 10, 20–30 (2024)." })).toEqual([
      { kind: "open", label: "Search", value: "https://scholar.google.com/scholar?q=Author%2C%20Journal%2010%2C%2020%E2%80%9330%20(2024)." },
      { kind: "copy", label: "Copy reference", value: "Author, Journal 10, 20–30 (2024)." }
    ]);
  });

  it("does not offer actions for an empty reference", () => {
    expect(unmatchedReferenceActions({ raw: "  " })).toEqual([]);
  });
});
