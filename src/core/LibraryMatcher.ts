import { normalizeArxiv, normalizeContainerTitle, normalizeDOI, normalizeLocator, normalizeTitle, normalizeVolume, surname, titleSimilarity } from "./normalize";
import type { LibraryRecord, MatchOutcome, MatchResult, ParsedCitation } from "./types";

interface ScoredCandidate {
  record: LibraryRecord;
  exact: boolean;
  score: number;
}

interface MetadataCheck {
  authorMatch: boolean;
  yearMatch: boolean;
  containerMatch: boolean;
  itemTypeMatch: boolean;
}

export class LibraryMatcher {
  private byDOI = new Map<string, LibraryRecord[]>();
  private byArxiv = new Map<string, LibraryRecord[]>();
  private byTitle = new Map<string, LibraryRecord[]>();
  private byCompactTitle = new Map<string, LibraryRecord[]>();
  private byToken = new Map<string, Set<LibraryRecord>>();
  private byAuthorYear = new Map<string, LibraryRecord[]>();

  constructor(private readonly zotero: Pick<ZoteroAPI, "Items" | "ItemTypes">) {}

  async index(libraryID: number): Promise<void> {
    const items = await this.zotero.Items.getAll(libraryID, true, false);
    this.byDOI.clear();
    this.byArxiv.clear();
    this.byTitle.clear();
    this.byCompactTitle.clear();
    this.byToken.clear();
    this.byAuthorYear.clear();

    for (const item of items) {
      if (!item.isRegularItem()) continue;
      const title = this.field(item, "title");
      if (!title) continue;
      const extra = this.field(item, "extra");
      const doi = normalizeDOI(this.field(item, "DOI") || extra);
      const creators = item.getCreators();
      const containerTitle = this.field(item, "bookTitle")
        || this.field(item, "proceedingsTitle")
        || this.field(item, "publicationTitle")
        || undefined;
      const pdfAttachmentID = item.getAttachments().find(id => {
        const attachment = this.zotero.Items.get(id);
        return attachment && attachment.attachmentContentType === "application/pdf";
      });
      const record: LibraryRecord = {
        item,
        title,
        normalizedTitle: normalizeTitle(title),
        containerTitle,
        normalizedContainerTitle: containerTitle ? normalizeContainerTitle(containerTitle) : undefined,
        doi,
        arxiv: normalizeArxiv(this.field(item, "archiveID")) || normalizeArxiv(doi || "")
          || normalizeArxiv(extra) || normalizeArxiv(this.field(item, "url")),
        year: this.year(this.field(item, "date")),
        firstAuthor: surname(creators[0]?.lastName || creators[0]?.name),
        volume: normalizeVolume(this.field(item, "volume")),
        issue: this.field(item, "issue") || undefined,
        pages: this.field(item, "pages") || undefined,
        articleNumber: this.field(item, "articleNumber") || undefined,
        itemType: this.itemType(item),
        pdfAttachmentID
      };

      for (const token of new Set(this.tokens(record.normalizedTitle))) {
        const records = this.byToken.get(token) || new Set<LibraryRecord>();
        records.add(record);
        this.byToken.set(token, records);
      }
      if (record.doi) this.add(this.byDOI, record.doi, record);
      if (record.arxiv) this.add(this.byArxiv, record.arxiv, record);
      this.add(this.byTitle, record.normalizedTitle, record);
      this.add(this.byCompactTitle, this.compact(record.normalizedTitle), record);
      if (record.firstAuthor && record.year) this.add(this.byAuthorYear, this.authorYearKey(record.firstAuthor, record.year), record);
    }
  }

  match(citation: ParsedCitation): MatchResult | undefined {
    return this.matchWithOutcome(citation).match;
  }

  matchWithOutcome(citation: ParsedCitation): MatchOutcome {
    if (citation.doi) {
      const record = this.preferredIdentifierRecord(this.byDOI.get(citation.doi) || [], citation);
      if (record) return { match: { record, method: "doi", score: 1 }, ambiguous: false };
    }
    if (citation.arxiv) {
      const record = this.preferredIdentifierRecord(this.byArxiv.get(citation.arxiv) || [], citation);
      if (record) return { match: { record, method: "arxiv", score: 1 }, ambiguous: false };
    }
    const bibliographic = this.matchBibliographic(citation);
    if (bibliographic) return bibliographic;
    if (!citation.normalizedTitle || citation.normalizedTitle.length < 12) return { ambiguous: false };

    const exact = (this.byTitle.get(citation.normalizedTitle) || [])
      .map(record => this.scoreCandidate(record, citation, true))
      .filter((candidate): candidate is ScoredCandidate => Boolean(candidate));
    if (exact.length) return this.resolve(exact, "title-exact")!;

    const compactExact = (this.byCompactTitle.get(this.compact(citation.normalizedTitle)) || [])
      .filter(record => record.normalizedTitle !== citation.normalizedTitle)
      .map(record => this.scoreCandidate(record, citation, true))
      .filter((candidate): candidate is ScoredCandidate => Boolean(candidate));
    if (compactExact.length) return this.resolve(compactExact, "title-exact")!;

    const records = new Set<LibraryRecord>();
    for (const token of this.tokens(citation.normalizedTitle)) {
      for (const record of this.byToken.get(token) || []) records.add(record);
    }
    const fuzzy = [...records]
      .filter(record => record.normalizedTitle !== citation.normalizedTitle)
      .map(record => this.scoreCandidate(record, citation, false))
      .filter((candidate): candidate is ScoredCandidate => Boolean(candidate));
    return this.resolve(fuzzy, "title-fuzzy") || { ambiguous: false };
  }

  private matchBibliographic(citation: ParsedCitation): MatchOutcome | undefined {
    if (citation.normalizedTitle || !citation.firstAuthor || !citation.year) return undefined;
    const candidates = this.byAuthorYear.get(this.authorYearKey(citation.firstAuthor, citation.year)) || [];
    const scored = candidates.flatMap(record => {
      let matches = 0;
      let score = 0.45;
      const citationLocator = normalizeLocator(citation.articleNumber || citation.pages);
      const recordLocator = normalizeLocator(record.articleNumber || record.pages);

      if (citation.normalizedContainerTitle && record.normalizedContainerTitle) {
        if (citation.normalizedContainerTitle !== record.normalizedContainerTitle) return [];
        matches++;
        score += 0.18;
      }
      if (citation.volume && record.volume) {
        if (normalizeVolume(citation.volume) !== normalizeVolume(record.volume)) return [];
        matches++;
        score += 0.16;
      }
      if (citationLocator && recordLocator) {
        if (citationLocator !== recordLocator) return [];
        matches++;
        score += 0.2;
      }
      const strongEnough = matches >= 2 && Boolean(citationLocator || (citation.normalizedContainerTitle && citation.volume));
      return strongEnough ? [{ record, exact: true, score }] : [];
    });
    return this.resolve(scored, "bibliographic");
  }

  private scoreCandidate(record: LibraryRecord, citation: ParsedCitation, exact: boolean): ScoredCandidate | undefined {
    const metadata = this.checkMetadata(record, citation, exact);
    if (!metadata) return undefined;

    let titleScore = 1;
    if (!exact) {
      titleScore = titleSimilarity(citation.normalizedTitle!, record.normalizedTitle) || 0;
      if (!titleScore && metadata.authorMatch && metadata.yearMatch) {
        titleScore = titleSimilarity(citation.normalizedTitle!, record.normalizedTitle, true) || 0;
        if (!titleScore && this.sameNetworkTitle(citation, record)) titleScore = 0.9;
      }
      if (!titleScore) return undefined;
      if (!metadata.authorMatch && !metadata.yearMatch && !metadata.containerMatch && !metadata.itemTypeMatch) return undefined;
    }

    return {
      record,
      exact,
      score: titleScore
        + Number(metadata.authorMatch) * 0.08
        + Number(metadata.yearMatch) * 0.04
        + Number(metadata.containerMatch) * 0.05
        + Number(metadata.itemTypeMatch) * 0.03
    };
  }

  // Short titles cannot use general token similarity. Accept the common
  // nets/networks abbreviation only with another named author in the byline.
  private sameNetworkTitle(citation: ParsedCitation, record: LibraryRecord): boolean {
    const title = citation.normalizedTitle!;
    if (title.split(" ").length < 3 || (citation.doi && record.doi && citation.doi !== record.doi)
      || (citation.arxiv && record.arxiv && citation.arxiv !== record.arxiv)) return false;
    const expand = (value: string) => value.replace(/\bnets\b/g, "networks");
    if (expand(title) !== expand(record.normalizedTitle)) return false;
    const raw = normalizeTitle(citation.raw);
    const start = raw.indexOf(title);
    if (start < 1) return false;
    const byline = " " + raw.slice(0, start);
    return record.item.getCreators().slice(1).some(creator => {
      const name = normalizeTitle(creator.lastName || creator.name || "");
      return name.length >= 4 && byline.includes(" " + name + " ");
    });
  }

  private checkMetadata(record: LibraryRecord, citation: ParsedCitation, exact: boolean): MetadataCheck | undefined {
    const yearMatch = Boolean(citation.year && record.year && citation.year === record.year);
    const authorMatch = Boolean(citation.firstAuthor && record.firstAuthor && citation.firstAuthor === record.firstAuthor);
    if (citation.firstAuthor && record.firstAuthor && !authorMatch) {
      // A team preprint and the proceedings version may reorder authors.
      // Require one unique, complete title, the same year and a named coauthor.
      const key = this.compact(record.normalizedTitle);
      if (!exact || !yearMatch || citation.firstAuthor.length < 4 || key.length < 32
        || this.byCompactTitle.get(key)?.length !== 1
        || (citation.doi && record.doi && citation.doi !== record.doi)
        || (citation.arxiv && record.arxiv && citation.arxiv !== record.arxiv)
        || !record.item.getCreators().slice(1).some(c => surname(c.lastName || c.name) === citation.firstAuthor)) return undefined;
    }

    if (citation.year && record.year && Math.abs(citation.year - record.year) > 1) return undefined;

    const itemTypeMatch = Boolean(citation.itemTypeHint && record.itemType && citation.itemTypeHint === record.itemType);

    let containerMatch = false;
    if (citation.normalizedContainerTitle && record.normalizedContainerTitle) {
      containerMatch = citation.normalizedContainerTitle === record.normalizedContainerTitle
        || titleSimilarity(citation.normalizedContainerTitle, record.normalizedContainerTitle) != null;
      if (citation.itemTypeHint === "bookSection" && record.itemType === "bookSection" && !containerMatch) return undefined;
    }
    return { authorMatch, yearMatch, containerMatch, itemTypeMatch };
  }

  private resolve(candidates: ScoredCandidate[], method: MatchResult["method"]): MatchOutcome | undefined {
    candidates.sort((a, b) => b.score - a.score || a.record.item.id - b.record.item.id);
    let first = candidates[0];
    if (!first) return undefined;
    const second = candidates[1];
    if (second && first.score - second.score < 0.06) {
      const tied = candidates.filter(candidate => first!.score - candidate.score < 0.06);
      const sameDOI = first.record.doi && tied.every(candidate => candidate.record.doi === first!.record.doi);
      const sameArxiv = first.record.arxiv && tied.every(candidate => candidate.record.arxiv === first!.record.arxiv);
      if (!sameDOI && !sameArxiv) return { ambiguous: true };
      first = tied.sort((a, b) =>
        Number(Boolean(b.record.pdfAttachmentID)) - Number(Boolean(a.record.pdfAttachmentID))
        || a.record.item.id - b.record.item.id
      )[0]!;
    }
    return { match: { record: first.record, method, score: Math.min(first.score, 0.99) }, ambiguous: false };
  }

  private preferredIdentifierRecord(records: LibraryRecord[], citation: ParsedCitation): LibraryRecord | undefined {
    return [...records].sort((a, b) => {
      const pdf = Number(Boolean(b.pdfAttachmentID)) - Number(Boolean(a.pdfAttachmentID));
      if (pdf) return pdf;
      const metadata = this.identifierMetadataScore(b, citation) - this.identifierMetadataScore(a, citation);
      return metadata || a.item.id - b.item.id;
    })[0];
  }

  private identifierMetadataScore(record: LibraryRecord, citation: ParsedCitation): number {
    return Number(Boolean(citation.firstAuthor && record.firstAuthor === citation.firstAuthor))
      + Number(Boolean(citation.year && record.year === citation.year));
  }

  private itemType(item: ZoteroItem): string | undefined {
    try {
      return this.zotero.ItemTypes?.getName(item.itemTypeID) || (this.field(item, "bookTitle") ? "bookSection" : undefined);
    } catch {
      return this.field(item, "bookTitle") ? "bookSection" : undefined;
    }
  }

  private field(item: ZoteroItem, name: string): string {
    try {
      return item.getField(name) || "";
    } catch {
      return "";
    }
  }

  private tokens(value: string): string[] {
    return value.split(" ").filter(word => word.length > 2);
  }

  private compact(value: string): string {
    return value.replace(/\s+/g, "");
  }

  private add(map: Map<string, LibraryRecord[]>, key: string, record: LibraryRecord): void {
    const records = map.get(key) || [];
    records.push(record);
    map.set(key, records);
  }

  private authorYearKey(author: string, year: number): string {
    return `${author}\u0000${year}`;
  }

  private year(value: string): number | undefined {
    const match = value.match(/\b(19\d{2}|20\d{2})\b/);
    return match ? Number(match[1]) : undefined;
  }
}
