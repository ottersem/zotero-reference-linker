import { AUTHOR_YEAR, authorStarts, CONTINUATION_LINE, looksLikeAuthorStart, VANCOUVER_AUTHOR } from "./referenceAuthors";
import { CITATION_MARKER, markerLabel, normalizeSuperscripts, referenceMarkers } from "./referenceMarkers";
import type { ReferenceBlock, ReferenceSection } from "./types";

interface PdfTextItem { str?: string; hasEOL?: boolean; transform?: ArrayLike<number> }
interface PageLine { text: string; x?: number; y?: number; order: number }
interface PdfPage { getTextContent(): Promise<{ items: PdfTextItem[] }> }
interface OutlineItem {
  title?: string;
  items?: OutlineItem[];
  location?: { position?: { pageIndex?: number } };
}
export interface PdfDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  getOutline2?(): Promise<OutlineItem[] | null>;
}

const REFERENCE_HEADING = /^\s*(?:\d{1,4}[.:]?\s+)?(references|bibliography|works cited|literature cited|references cited)(?:\s+\d{1,4})?\s*$/i;
const STOP_HEADING = /^\s*(?:\d{1,4}[.:]?\s+)?(?:appendix|appendices|supplementary material|supplemental material|acknowledg(?:e)?ments?)\b/i;
const BACK_MATTER = /^\s*(?:\d{1,4}[.:]?\s+)?(?:(?:neurips\s+(?:paper\s+)?)?checklist|table of contents?|authors and affiliations)\s*$/i;
const ACKNOWLEDGEMENT_HEADING = /^\s*(?:\d{1,4}\s+)?acknowledg(?:e)?ments?(?:\s+\d{1,4})?\s*$/i;
const LETTERED_STOP_HEADING = /^\s*(?:\d{1,4}\s+)?A(?:\.\d+)?(?:\.\s*|\s+)(?=[\p{Lu}])[^,.;]{2,100}(?:\.\d+)*\s*$/u;
type ReadPage = (index: number) => Promise<string[]>;
const VANCOUVER_START = new RegExp(String.raw`(?:^|\s)(?:\d{1,3}[.)]?\s+)?${VANCOUVER_AUTHOR}`, "u");
const VANCOUVER_END = /\b(?:19|20)\d{2}\s*;\s*\d+(?:\s*\([^)]{1,30}\))?\s*:\s*[A-Za-z]?\d+(?:[-–—]\d+)?\./g;
// AIP page furniture can follow a complete year-last entry in reading order.
// Keep genuine continuation lines (including a reference's own DOI).
const AFTER_YEAR_FOOTER = /((?:18|19|20)\d{2}[a-z]?\)\.)\s*\n\s*(?:fig(?:ure)?\.?\s+\d+\b|(?:\d+\s+)?J\. [^\n]{1,80}\d+\s*\(\d+\),\s+[A-Za-z]+\s+\d{4}\b)[\s\S]*/i;
const DISCRETIONARY_HYPHEN = /[-\u00ad\u0002]\s*$/;
const PDF_DIACRITIC_ARTIFACT = /[´`^¨ˇ˜˚¸]\s*|(?<=\p{L})[€\u0002](?=\p{L})/gu;
const SPLIT_HEADING_WORDS = [
  "references", "bibliography", "appendix", "appendices",
  "supplementary", "supplemental", "material", "acknowledgement",
  "acknowledgements", "acknowledgment", "acknowledgments"
].map(word => ({ word, pattern: new RegExp(`\\b${word.split("").join("\\s*")}\\b`, "gi") }));

export class PdfSectionExtractor {
  async extract(pdf: PdfDocument): Promise<ReferenceSection | undefined> {
    // Reuse the same text during fallbacks, but never across manual rescans.
    const pages = new Map<number, string[]>();
    const margins = new Set<string>();
    const read: ReadPage = async index => {
      const cached = pages.get(index);
      if (cached) return cached;
      const lines = (await this.pageLines(pdf, index)).filter((line, i, page) => {
        if (i !== 0 && i !== page.length - 1) return true;
        const visible = this.visibleLine(line);
        if (i === 0 && /^preprint$/i.test(visible)) return false;
        if (visible.length < 12 || /https?:|\barxiv\b|\bdoi\b/i.test(visible)
          || CITATION_MARKER.test(visible) || REFERENCE_HEADING.test(visible)) return true;
        // Running titles may alternate between odd and even pages.
        const key = (i === 0 ? "top" : "bottom") + visible.replace(/^\d+(?::\d+)?|\d+$/g, "#").replace(/\s+/g, " ");
        if (margins.has(key)) return false;
        margins.add(key);
        return true;
      });
      pages.set(index, lines);
      return lines;
    };
    let empty: ReferenceSection | undefined;
    const structured = await this.fromOutline(pdf);
    if (structured && structured.startPage >= 0 && structured.endPage < pdf.numPages) {
      const section = await this.extractRange(read, structured.startPage, structured.endPage, "zotero-structure", 0, structured.startHeading, structured.endHeading);
      if (section.references.length) return section;
      empty = section;
    }
    let leading: ReferenceSection | undefined;
    for (let page = 0; page < pdf.numPages; page++) {
      const lines = await read(page);
      const heading = lines.findIndex(line => REFERENCE_HEADING.test(this.visibleLine(line)));
      if (heading < 0) continue;
      // A table of contents can have "Bibliography 49" on its own line.
      if (/\s\d{1,4}$/.test(lines[heading]!)
        && lines.slice(0, heading).filter(line => /\s\d{1,4}$/.test(line)).length >= 2) continue;
      const section = await this.extractRange(read, page, pdf.numPages - 1, "heading-scan", heading + 1);
      section.startHeading = this.visibleLine(lines[heading]!).trim();
      // Scanned journal articles may begin with the previous paper's final
      // column. Prefer a later bibliography that restarts numbering at 1.
      if (page === 0 && section.references[0]?.index === 1 && pdf.numPages > 1) {
        leading = section;
        continue;
      }
      if (leading && section.references[0]?.index !== 1) continue;
      if (section.references.length) return section;
      empty = section;
    }
    if (leading) return leading;
    const start = await this.findWithoutHeading(read, pdf.numPages);
    if (!start) return empty;
    return this.extractRange(read, start.page, pdf.numPages - 1, "heading-scan", start.line);
  }

  private async fromOutline(pdf: PdfDocument): Promise<{ startPage: number; endPage: number; startHeading: string; endHeading?: string } | undefined> {
    if (!pdf.getOutline2) return undefined;
    try {
      const outline = await pdf.getOutline2();
      const flat = this.flatten(outline || []);
      const refIndex = flat.findIndex(entry => REFERENCE_HEADING.test(entry.title));
      if (refIndex < 0) return undefined;
      const ref = flat[refIndex]!;
      const next = flat.slice(refIndex + 1).find(entry => entry.depth <= ref.depth && entry.page > ref.page);
      return { startPage: ref.page, endPage: next ? next.page : pdf.numPages - 1, startHeading: ref.title, endHeading: next?.title };
    } catch {
      return undefined;
    }
  }

  private flatten(items: OutlineItem[], depth = 0): Array<{ title: string; page: number; depth: number }> {
    const result: Array<{ title: string; page: number; depth: number }> = [];
    for (const item of items) {
      const page = item.location?.position?.pageIndex;
      if (item.title && page != null) result.push({ title: item.title.trim(), page, depth });
      result.push(...this.flatten(item.items || [], depth + 1));
    }
    return result;
  }

  private async findWithoutHeading(read: ReadPage, count: number) {
    // JASA also prints unnumbered bibliographies after the appendix. Require
    // a cluster of three formal author/year entries, not isolated citations.
    const cluster: Array<{ page: number; line: number; position: number }> = [];
    let position = 0;
    for (let page = 0; page < count; page++) {
      const lines = await read(page);
      for (let line = 0; line < lines.length; line++, position++) {
        const value = lines[line]!;
        if (this.isStopHeading(value)) cluster.length = 0;
        if (AUTHOR_YEAR.test(value)) {
          cluster.push({ page, line, position });
          while (position - cluster[0]!.position > 18) cluster.shift();
          if (cluster.length >= 3) return cluster[0];
        }
        const marker = value.match(CITATION_MARKER);
        if (markerLabel(marker) !== "1") continue;
        const sample = lines.slice(line);
        for (let next = page + 1; next < Math.min(count, page + 3); next++) sample.push(...await read(next));
        // A line beginning with an in-text [1] can precede the real list.
        // Do not let it borrow entries 2–5 from a later numbering sequence.
        const restart = sample.findIndex((candidate, i) => {
          if (i === 0) return false;
          const next = candidate.match(CITATION_MARKER);
          return markerLabel(next) === "1";
        });
        const first = this.splitReferences(sample.slice(0, restart < 0 ? undefined : restart).join("\n")).slice(0, 5);
        if (first.length === 5 && first.every((reference, i) => reference.index === i + 1)
          && first.filter(reference => /\b(?:18|19|20|21)\d{2}\b/.test(reference.raw)).length >= 3) return { page, line };
      }
    }
    return undefined;
  }

  private async extractRange(
    read: ReadPage,
    startPage: number,
    endPage: number,
    source: ReferenceSection["source"],
    startLine = 0,
    startHeading?: string,
    endHeading?: string
  ): Promise<ReferenceSection> {
    const pages: string[] = [];
    let detectedEndPage = endPage;
    let detectedEndHeading = endHeading;
    for (let pageIndex = startPage; pageIndex <= endPage; pageIndex++) {
      let lines = await read(pageIndex);
      if (pageIndex === startPage && startHeading) {
        const headingLine = lines.findIndex(line => REFERENCE_HEADING.test(this.visibleLine(line)));
        if (headingLine >= 0) {
          startLine = headingLine + 1;
          startHeading = this.visibleLine(lines[headingLine]!).trim();
        }
      }
      if (pageIndex === endPage && endHeading) {
        const headingLine = lines.findIndex(line => this.sameHeading(line, endHeading));
        if (headingLine >= 0) lines = lines.slice(0, headingLine);
      }
      if (pageIndex === startPage) lines = lines.slice(startLine);
      const reorderedAcknowledgement = pageIndex === startPage
        ? lines.findIndex(line => ACKNOWLEDGEMENT_HEADING.test(this.visibleLine(line)))
        : -1;
      if (reorderedAcknowledgement >= 0) {
        pages.push(lines.slice(0, reorderedAcknowledgement).join("\n"));
        continue;
      }
      const stopLine = lines.findIndex(line => this.isStopHeading(line));
      if (stopLine >= 0) {
        detectedEndHeading = this.visibleLine(lines[stopLine]!).trim();
        lines = lines.slice(0, stopLine);
        detectedEndPage = pageIndex;
        if (lines.length) pages.push(lines.join("\n"));
        break;
      }
      pages.push(lines.join("\n"));
    }
    return {
      startPage, endPage: detectedEndPage, references: this.splitReferences(pages.join("\n")),
      source, startHeading, endHeading: detectedEndHeading
    };
  }

  private sameHeading(a: string, b: string): boolean {
    const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return normalize(this.visibleLine(a)) === normalize(this.visibleLine(b));
  }

  private isStopHeading(line: string): boolean {
    const visible = this.visibleLine(line);
    return STOP_HEADING.test(visible) || BACK_MATTER.test(visible) || /^[A-Z]\s+appendix$/i.test(visible)
      || (!line.startsWith(CONTINUATION_LINE) && LETTERED_STOP_HEADING.test(visible));
  }

  private visibleLine(line: string): string {
    let visible = line.replaceAll(CONTINUATION_LINE, "");
    for (const { word, pattern } of SPLIT_HEADING_WORDS) {
      visible = visible.replace(pattern, word);
    }
    return visible;
  }

  private removePageFurniture(lines: PageLine[], pageIndex: number): PageLine[] {
    // A page number can occur between columns in reading order. Check the
    // physical edges before reordering, leaving locators and raised labels alone.
    let top = -Infinity, bottom = Infinity;
    for (const { y } of lines) {
      if (y == null) continue;
      top = Math.max(top, y);
      bottom = Math.min(bottom, y);
    }
    // Some reviewers' copies emit a full column of line numbers as separate
    // spans. Remove only a consecutive run in a narrow outer margin.
    const margin = lines.filter(line => line.x != null && (line.x < 40 || line.x > 500)
      && line.y != null && /^\d{1,4}$/.test(line.text)).sort((a, b) => b.y! - a.y!);
    const lineNumbers = new Set<PageLine>();
    for (let start = 0; start < margin.length;) {
      let end = start + 1;
      while (end < margin.length && Math.abs(margin[end]!.x! - margin[start]!.x!) < 8
        && Number(margin[end]!.text) === Number(margin[end - 1]!.text) + 1) end++;
      if (end - start >= 8 && Number(margin[start]!.text) > 1) {
        for (let i = start; i < end; i++) lineNumbers.add(margin[i]!);
      }
      start = end;
    }
    return lines.filter(line => {
      const { text, y } = line;
      if (lineNumbers.has(line)) return false;
      if (/^(?:Journal Pre-proof$|Authorized licensed use limited to:)/i.test(text)
        || /^(?:[A-Z]?\d{1,4},?\s+)?Page \d+ of \d+(?:\s+\d+)?$/i.test(text)) return false;
      if (y == null) return true;
      if (y < 30 && /^\d\s+\d$/.test(text)) return false;
      if ((y !== top && y !== bottom) || top - bottom < 100) return true;
      const runningAuthor = y === top && text.startsWith(String(pageIndex + 1) + " ")
        && /^\d+\s+[A-Z]\.\s+\p{L}+,\s+.{2,36}\band\s+[A-Z]\.\s+\p{L}+$/u.test(text);
      if (!runningAuthor && !/^\d{1,3}$/.test(text) && !/^\d{1,4}\s+.{2,50}\bet al\.$/i.test(text)) return true;
      return lines.some(other => other !== line && other.y != null && Math.abs(other.y - y) <= 6);
    });
  }

  private async pageLines(pdf: PdfDocument, pageIndex: number): Promise<string[]> {
    const wrappedPage = await pdf.getPage(pageIndex + 1);
    const page = this.unwrap(wrappedPage);
    if (typeof page.getTextContent !== "function") {
      throw new Error(`Reference Linker: PDF page ${pageIndex + 1} does not expose getTextContent()`);
    }
    const content = await page.getTextContent();
    const extracted: PageLine[] = [];
    let line = "";
    let lineX: number | undefined;
    let lineY: number | undefined;
    const flushLine = () => {
      const value = normalizeSuperscripts(line.trim());
      if (value) extracted.push({ text: value, x: lineX, y: lineY, order: extracted.length });
      line = "";
      lineX = undefined;
      lineY = undefined;
    };
    for (const item of content.items) {
      if (item.str) {
        const itemY = typeof item.transform?.[5] === "number" ? item.transform[5] : undefined;
        if (line && lineY != null && itemY != null && Math.abs(itemY - lineY) > 4) flushLine();
        if (!line) {
          lineX = typeof item.transform?.[4] === "number" ? item.transform[4] : undefined;
          lineY = itemY;
        }
        line += (line && !/[-–—\s]$/.test(line) ? " " : "") + item.str;
      }
      if (item.hasEOL) flushLine();
    }
    if (line.trim()) flushLine();
    const lines = this.removePageFurniture(extracted, pageIndex);
    const positionCounts = new Map<number, number>();
    for (const value of lines) {
      if (value.x == null) continue;
      const position = Math.round(value.x);
      positionCounts.set(position, (positionCounts.get(position) || 0) + 1);
    }
    const recurringPositions = [...positionCounts]
      .filter(([, count]) => count >= Math.max(2, lines.length * 0.03))
      .map(([position]) => position);
    const numberedLines = lines.map(value => Number(value.text.match(/\s(\d{1,4})$/)?.[1] || NaN));
    // Remove only the numbered runs. A year or volume at the end of an
    // unrelated wrapped line must survive even on line-numbered pages.
    for (let start = 0; start < lines.length;) {
      let end = start + 1;
      while (end < lines.length && numberedLines[end] === numberedLines[end - 1]! + 1) end++;
      if (end - start >= 4 && !/^(18|19|20|21)\d\d$/.test(String(numberedLines[start]))) {
        for (let i = start; i < end; i++) lines[i]!.text = lines[i]!.text.replace(/\s+\d{1,4}$/, "");
      }
      start = end;
    }
    const columnBases = recurringPositions
      .sort((a, b) => a - b)
      .filter(position => !recurringPositions.some(other => position > other && position - other <= 32));
    const columnLines = columnBases.map(() => [] as number[]);
    for (const value of lines) {
      if (value.x == null || value.y == null || !columnBases.length) continue;
      let best = 0;
      for (let i = 1; i < columnBases.length; i++) {
        if (Math.abs(value.x - columnBases[i]!) < Math.abs(value.x - columnBases[best]!)) best = i;
      }
      columnLines[best]!.push(value.y);
    }
    const alignedColumns = columnLines.some((left, leftIndex) => columnLines.some((right, rightIndex) => {
      if (rightIndex <= leftIndex || columnBases[rightIndex]! - columnBases[leftIndex]! < 100) return false;
      if (columnBases.length > 2 && Math.min(left.length, right.length) < lines.length * 0.2) return false;
      let aligned = 0;
      for (const y of left) {
        if (right.some(otherY => Math.abs(y - otherY) <= 20)) aligned++;
      }
      return aligned >= 2;
    }));
    const hasColumns = columnBases.length >= 2 && alignedColumns;
    const ordered = hasColumns ? (() => {
      const nearestColumn = (value: (typeof lines)[number]) => {
        if (value.x == null) return 0;
        let best = 0;
        for (let i = 1; i < columnBases.length; i++) {
          // An inset chart label in the left column can be closer to the
          // right margin. Allow for labels projecting just outside the text.
          if (value.x >= columnBases[i]! - 20
            && Math.abs(value.x - columnBases[i]!) < Math.abs(value.x - columnBases[best]!)) best = i;
        }
        return best;
      };
      const headingIndex = lines.findIndex(value => REFERENCE_HEADING.test(this.visibleLine(value.text)));
      const afterHeading = headingIndex >= 0 ? lines.slice(headingIndex + 1) : [];
      // A full-width heading can separate two columns of prose from two
      // columns of references on the same page. Keep both prose columns above it.
      const headingY = lines[headingIndex]?.y;
      const headingX = lines[headingIndex]?.x;
      const centered = headingX != null && columnBases.length === 2
        && headingX > (columnBases[0]! + columnBases[1]!) / 2 && headingX < columnBases[1]! - 12;
      const spanning = centered && headingY != null && new Set(afterHeading.filter(value =>
        value.y != null && value.y < headingY && headingY - value.y <= 36 && this.looksLikeReferenceStart(value.text)
      ).map(nearestColumn)).size >= 2;
      // Unnumbered bibliographies often begin in the right column above
      // the left column's acknowledgements. Preserve the heading's own column.
      const firstLabel = afterHeading.find(value => markerLabel(value.text.match(CITATION_MARKER)) === "1");
      const referenceColumn = spanning || headingIndex < 0 ? 0 : nearestColumn(firstLabel ?? lines[headingIndex]!);
      const column = (value: (typeof lines)[number]) =>
        REFERENCE_HEADING.test(this.visibleLine(value.text)) ? referenceColumn : nearestColumn(value);
      return [...lines].sort((a, b) => {
        if (spanning && a.y != null && b.y != null) {
          const region = Number(a.y <= headingY) - Number(b.y <= headingY);
          if (region) return region;
        }
        const columnDifference = column(a) - column(b);
        if (columnDifference) return columnDifference;
        if (a.y != null && b.y != null && Math.abs(a.y - b.y) > 0.5) return b.y - a.y;
        return a.order - b.order;
      });
    })() : lines;
    const result: string[] = [];
    for (let i = 0; i < ordered.length; i++) {
      const value = ordered[i]!;
      let line = value.text;
      // A raised number may get its own baseline or EOL. Rejoin it only
      // when the next line supplies the context required by the marker.
      const next = ordered[i + 1];
      if (next && /^(?:\d{1,4}[.)]?|\(\s*\d{1,4}\s*\))$/.test(line)
        && (value.y == null || next.y == null || Math.abs(value.y - next.y) <= 6)
        && !CITATION_MARKER.test(next.text) && CITATION_MARKER.test(line + " " + next.text)) {
        line += " " + next.text;
        i++;
      }
      // PDF.js may emit alternating rows from two columns. Resolve reading
      // order before joining a word split across physical lines.
      while (DISCRETIONARY_HYPHEN.test(line) && i + 1 < ordered.length) {
        const following = ordered[i + 1]!.text;
        if (REFERENCE_HEADING.test(this.visibleLine(following)) || this.isStopHeading(following)
          || CITATION_MARKER.test(following)) break;
        line = line.replace(DISCRETIONARY_HYPHEN, "") + following;
        i++;
      }
      line = line.replace(PDF_DIACRITIC_ARTIFACT, "").trim();
      if (value.x != null) {
        const indented = columnBases.some(position => value.x! - position >= 5 && value.x! - position <= 36);
        if (indented && !CITATION_MARKER.test(line) && !AUTHOR_YEAR.test(line)) line = `${CONTINUATION_LINE}${line}`;
      }
      result.push(...this.splitInlineReferenceHeading(line));
    }
    return result;
  }

  private splitInlineReferenceHeading(line: string): string[] {
    const visible = this.visibleLine(line);
    const match = visible.match(/^\s*((?:\d{1,4}\s+)?(?:references cited|literature cited|works cited|references|bibliography))\s+(.+)$/i);
    if (match && /^(?:\d{1,3}[.)]?\s+){2,}\d{1,3}[.)]?$/.test(match[2]!)) return [match[1]!];
    if (!match || !this.looksLikeReferenceStart(match[2]!)) return [line];
    return [match[1]!, match[2]!];
  }

  private looksLikeReferenceStart(value: string): boolean {
    return CITATION_MARKER.test(value) || looksLikeAuthorStart(value);
  }

  private unwrap<T>(value: T): T {
    const privileged = globalThis as typeof globalThis & {
      Cu?: { waiveXrays?<V>(target: V): V };
    };
    const withWrapper = value as T & { wrappedJSObject?: T };
    return privileged.Cu?.waiveXrays?.(value) || withWrapper.wrappedJSObject || value;
  }

  private splitReferences(text: string): ReferenceBlock[] {
    const { markers, end } = referenceMarkers(text);
    const vancouver = this.vancouverEntries(text);
    if (markers.length) {
      if (vancouver.length > markers.length && vancouver.every((r, i) => r.index === i + 1)) return vancouver;
      return markers.map(({ start, index }, i) => ({
        raw: this.visibleLine(text.slice(start, markers[i + 1]?.start ?? end))
          .replace(AFTER_YEAR_FOOTER, "$1").trim(),
        fragments: [], index
      })).filter(block => block.raw.length >= 20);
    }
    const authors = authorStarts(text);
    // A separately encoded number column can lose the line breaks between
    // entries. Use journal locators only when normal splitting missed entries.
    if (vancouver.length >= 2 && vancouver.length > authors.length) return vancouver;
    let previousAuthor: string | undefined;
    return authors.map(({ start, author }, i) => {
      const raw = this.visibleLine(text.slice(start, authors[i + 1]?.start ?? text.length)).trim();
      if (author) previousAuthor = author;
      return { raw, fragments: [], firstAuthorHint: previousAuthor };
    }).filter(block => block.raw.length >= 20);
  }

  private vancouverEntries(text: string): ReferenceBlock[] {
    const entries: ReferenceBlock[] = [];
    let previous = 0;
    for (const locator of text.matchAll(VANCOUVER_END)) {
      const end = locator.index! + locator[0].length;
      const chunk = text.slice(previous, end).replaceAll(CONTINUATION_LINE, "");
      previous = end;
      const author = chunk.match(VANCOUVER_START);
      if (!author) continue;
      const raw = chunk.slice(author.index).trim();
      const label = markerLabel(raw.match(CITATION_MARKER));
      entries.push({ raw, fragments: [], index: label ? Number(label) : undefined });
    }
    return entries;
  }
}
