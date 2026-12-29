import { normalizeArxiv, normalizeContainerTitle, normalizeDOI, normalizeLocator, normalizeTitle, normalizeVolume, surname } from "./normalize";
import { CITATION_MARKER, normalizeSuperscripts } from "./referenceMarkers";
import { fullNameStart, initialAuthor, INITIALS_FIRST, SURNAME, VANCOUVER_AUTHOR } from "./referenceAuthors";
import type { ParsedCitation, ReferenceBlock } from "./types";

// Page spans such as 1929–1958 can precede the publication year.
const YEAR = /(?<!\d[-–—])\b(19\d{2}|20\d{2})[a-z]?\b(?![-–—]\d{3,})/i;
const VANCOUVER_AUTHORS = new RegExp(String.raw`^${VANCOUVER_AUTHOR}[^.]*\.\s+`, "u");
const FULL_NAME_WORD = `(?:[A-ZÀ-ÖØ-Þ][\\p{L}'’-]+|[A-ZÀ-ÖØ-Þ]\\.?)`;
const FULL_NAME = `[A-ZÀ-ÖØ-Þ][\\p{L}'’-]+(?:\\s+${FULL_NAME_WORD}){1,4}`;
const INITIALS_AUTHOR = new RegExp(String.raw`^${INITIALS_FIRST}${SURNAME}$`, "u");
const SURNAME_FIRST = new RegExp(String.raw`^(${SURNAME})\s*,`, "u");
const TITLE_END = /(?:\.|(?<=[?!]))\s+(?=[\p{Lu}\d]|arXiv\b|doi\b|https?:)/u;
const PROCEEDINGS_START = /[.,]\s+[Ii]n(?::\s+|\s+(?:the\s+)?[Pp]roc(?:eedings)?[.\s])|(?:\.|\s+in)\s+Proceedings\s+of\b/u;
const FULL_NAME_LIST = new RegExp(`^${FULL_NAME}(?:,\\s*${FULL_NAME})*(?:,?\\s+(?:and|&)\\s+${FULL_NAME})?$`, "u");
const CONFERENCE_WORD = /\b(?:conference|workshop|symposium)\b|\bproc(?:eedings)?\.?(?=\s|,|$)/i;
const CONFERENCE_ACRONYM_AFTER_IN = /\bin\s+(?:the\s+)?(?:proc(?:eedings)?\.?\s+(?:of\s+)?(?:the\s+)?)?[A-Z][A-Z0-9&-]{2,}\b/;
const CONFERENCE_ACRONYM_WITH_YEAR = /\b[A-Z][A-Z0-9&/-]{2,}\s+(?:19|20)\d{2}[a-z]?\b/;
const BOOK_SECTION_CONTEXT = /\b(?:chapter|isbn)\b|\b(?:ed|eds|editor|editors)\.?\s*(?:[,;)]|$)|\b(?:academic\s+press|university\s+press|springer|elsevier|wiley|routledge|sage|palgrave|crc\s+press)\b/i;

interface JournalMetadata {
  containerTitle: string;
  volume?: string;
  issue?: string;
  pages?: string;
  articleNumber?: string;
  titleless: boolean;
}

export class CitationParser {
  parse(reference: ReferenceBlock): ParsedCitation {
    const raw = normalizeSuperscripts(reference.raw)
      .replace(/[´`^¨ˇ˜˚¸]\s*/g, "")
      .replace(/(\d)\s+\.\s+(?=\d\s*:)/g, "$1.")
      .replace(/\s+/g, " ").trim();
    const yearMatch = raw.match(YEAR);
    const journal = this.extractJournalMetadata(raw, yearMatch);
    const title = journal?.titleless ? undefined : this.extractTitle(raw)?.replace(/,\s+(?:19|20)\d{2}[a-z]?$/, "");
    const containerTitle = journal?.containerTitle || this.extractContainerTitle(raw, title);
    return {
      raw,
      doi: normalizeDOI(raw),
      arxiv: normalizeArxiv(raw),
      title,
      normalizedTitle: title ? normalizeTitle(title) : undefined,
      containerTitle,
      normalizedContainerTitle: containerTitle ? normalizeContainerTitle(containerTitle) : undefined,
      year: yearMatch ? Number(yearMatch[1]) : undefined,
      firstAuthor: this.extractFirstAuthor(raw) || reference.firstAuthorHint,
      volume: journal?.volume,
      issue: journal?.issue,
      pages: journal?.pages,
      articleNumber: journal?.articleNumber,
      itemTypeHint: this.itemTypeHint(raw, title, containerTitle)
    };
  }

  private extractFirstAuthor(raw: string): string | undefined {
    const citation = raw.replace(CITATION_MARKER, "");
    const middleInitial = citation.match(/^\p{Lu}[\p{L}'’-]+\s+(?:[A-Z]\.\s+){1,2}(\p{Lu}[\p{L}'’-]+),/u);
    if (middleInitial) return surname(middleInitial[1]);
    const author = initialAuthor(citation) || fullNameStart(citation);
    if (author) return surname(author);
    const surnameFirst = citation.match(SURNAME_FIRST);
    if (surnameFirst?.[1]) return surname(surnameFirst[1]);
    const organization = citation.match(/^([^,]{1,80}\b(?:Collaboration|Partnership)\b)/i);
    if (organization?.[1]) return surname(organization[1]);
    const initialsFirst = citation.match(/^(?:[A-ZÀ-ÖØ-Þ](?:[-.\s]+)){1,4}([A-ZÀ-ÖØ-Þ][\p{L}'’-]+)/u);
    if (initialsFirst?.[1]) return surname(initialsFirst[1]);
    const etAl = citation.match(/^([A-ZÀ-ÖØ-Þ][\p{L}'’-]+)\s+et\s+al\b/u);
    if (etAl?.[1]) return surname(etAl[1]);
    const fullNameFirst = citation.match(new RegExp(`^(${FULL_NAME})\\s*,`, "u"));
    if (fullNameFirst?.[1]) return surname(fullNameFirst[1]);
    const fullNameBeforeAnd = citation.match(new RegExp(`^(${FULL_NAME})\\s+(?:and|&)\\s+`, "u"));
    if (fullNameBeforeAnd?.[1]) return surname(fullNameBeforeAnd[1]);
    if (CITATION_MARKER.test(raw) || /\.\s+(?:19|20)\d{2}\./.test(citation)) {
      const fullNameBeforePeriod = citation.match(new RegExp(`^(${FULL_NAME})\\.\\s+`, "u"));
      if (fullNameBeforePeriod?.[1]) return surname(fullNameBeforePeriod[1]);
    }
    return undefined;
  }

  private extractTitle(raw: string): string | undefined {
    const quoted = raw.match(/[“"]([^”"]{6,300})[”"]/);
    if (quoted?.[1]) return this.clean(quoted[1]);

    // Proceedings and publisher details can otherwise look like a book
    // title plus parenthetical publisher. Keep the full raw text for metadata.
    const body = raw.replace(CITATION_MARKER, "");
    const venue = body.search(PROCEEDINGS_START);
    const citation = venue < 0 ? body : body.slice(0, venue).replace(/,\s*pp?\.\s*\d+(?:[-–—]\d+)?$/i, "");
    const colon = citation.match(/^[^:]{2,400}(?:\b[A-Z]|et al)\.\s*:\s+(.+)/u);
    if (colon && initialAuthor(citation)) {
      const title = colon[1]!.split(TITLE_END)[0]!.replace(/,\s*[^,]{2,130},\s*\d+,\s*\d+(?:[-–—]\d+)?,\s*(?:19|20)\d{2}\.?$/, "");
      if (title.length >= 12) return this.clean(title);
    }
    const authors = citation.match(VANCOUVER_AUTHORS);
    if (authors && /\b(?:19|20)\d{2}\s*;\s*\d+/.test(citation)) {
      const title = citation.slice(authors[0].length).split(TITLE_END)[0];
      if (title && title.length >= 12) return this.clean(title);
    }
    // Compact author-date styles omit the period after the parenthesized year.
    const dated = citation.match(/^[^()“":]{2,260}\s+\((?:19|20)\d{2}[a-z]?\)\s+((?:\p{Lu}|\d+\p{Lu}).+)/u);
    if (dated && initialAuthor(citation)) {
      const title = dated[1]!.split(TITLE_END)[0]!;
      if (title.length >= 12) return this.clean(title);
    }
    const book = citation.match(/\((?:19|20)\d{2}[a-z]?\)\.\s+(.{12,240}?)\s+\([^)]{3,160}\)(?:,?\s+pp?\.|\.)/);
    if (book) return this.clean(book[1]!);
    const commaTitle = this.extractCommaDelimitedTitle(citation, venue >= 0);
    if (commaTitle) return commaTitle;
    const afterAuthors = this.extractAfterAuthors(citation);
    if (afterAuthors) return afterAuthors;
    const protectedCitation = citation.replace(/\b([A-Z])\.\s*/g, "$1\u0000");
    const segments = protectedCitation
      .split(TITLE_END)
      .map(value => this.clean(value.replace(/\u0000/g, ". ")))
      .filter(Boolean);
    const candidate = segments.find((segment, index) => {
      const words = segment.split(/\s+/).length;
      if (words < 3 || words > 40 || /^(doi|arxiv|vol|pp|https?|in\s+(proceedings|proc\.|conference|journal))/i.test(segment)) return false;
      if (index === 0 && this.looksLikeAuthors(segment)) return false;
      return !/^\(?\s*(?:19|20)\d{2}[a-z]?\s*\)?$/i.test(segment);
    });
    if (candidate) return candidate;

    const afterYear = citation.slice(citation.match(YEAR)?.index ?? 0).replace(YEAR, "");
    const commaSegments = afterYear.split(/,\s+/).map(this.clean).filter(Boolean);
    return commaSegments.find(segment => segment.split(/\s+/).length >= 4);
  }

  private extractCommaDelimitedTitle(citation: string, endsAtVenue: boolean): string | undefined {
    const parts = citation.split(/\s*,\s*/).map(value => value.trim()).filter(Boolean);
    let authorEnd = 0;
    while (authorEnd < parts.length && this.looksLikeInitialsAuthorSegment(parts[authorEnd]!)) authorEnd++;
    if (!authorEnd) return undefined;
    if (/^et al\.?$/i.test(parts[authorEnd] || "")) authorEnd++;
    // "and A. Last. Title" still contains an author. Let the sentence
    // parser locate the title instead of keeping the last coauthor.
    if (/^(?:and|&)\s+(?:[A-Z]\.)/u.test(parts[authorEnd] || "")) return undefined;
    // A known venue boundary is stronger than punctuation inside a title.
    if (endsAtVenue) {
      const title = this.clean(parts.slice(authorEnd).join(", "));
      if (title.length >= 12 && !/^[A-Z]\.\s+/u.test(title)) return title;
    }
    const venueIndex = parts.findIndex((value, index) => index > authorEnd && /\.\s*[A-Za-z]?\d+\s*(?:\(|$)/.test(value));
    if (venueIndex <= authorEnd) {
      // Initials-first lists can have a comma before the title and either
      // a comma or a full stop before the venue.
      const first = parts[authorEnd]?.split(TITLE_END)[0];
      if (!first || first.length < 12 || first.split(/\s+/).length < 3) return undefined;
      return this.clean(first);
    }
    const candidate = this.clean(parts.slice(authorEnd, venueIndex).join(", "));
    return candidate.split(/\s+/).length >= 3 ? candidate : undefined;
  }

  private looksLikeInitialsAuthorSegment(value: string): boolean {
    return value.replace(/^and\s+/i, "").split(/\s+(?:and|&)\s+/i)
      .every(author => INITIALS_AUTHOR.test(author.trim()));
  }

  private extractJournalMetadata(raw: string, yearMatch?: RegExpMatchArray | null): JournalMetadata | undefined {
    if (!yearMatch || yearMatch.index == null) return undefined;
    const citation = raw.replace(CITATION_MARKER, "");
    const adjustedYearIndex = Math.max(0, yearMatch.index - (raw.length - citation.length));
    const authorArea = citation.slice(0, adjustedYearIndex).replace(/[,(\s.]+$/g, "");
    const proceedings = this.titlelessProceedings(citation);
    if (proceedings) return proceedings;
    const afterYear = citation.slice(adjustedYearIndex).match(
      /^(?:19\d{2}|20\d{2})[a-z]?\)?\s*,\s*([^,]{2,100}),\s*(?:vol\.?\s*)?([A-Za-z]?\d+[A-Za-z]?)(?:\s*\((\d+)\))?\s*,\s*(?:pp?\.?\s*)?([A-Za-z]?\d+(?:[-–—][A-Za-z]?\d+)?)\b/i
    );
    if (afterYear && (this.looksLikeAuthors(authorArea) || /\b(?:Collaboration|Partnership)\b/i.test(authorArea) || /^[—–-]/.test(authorArea))) {
      const locator = normalizeLocator(afterYear[4]);
      return {
        containerTitle: this.clean(afterYear[1]!),
        volume: normalizeVolume(afterYear[2]),
        issue: afterYear[3],
        pages: afterYear[4],
        articleNumber: locator && /^[a-z]/i.test(locator) ? locator.toUpperCase() : undefined,
        titleless: true
      };
    }

    const beforeYear = citation.slice(0, adjustedYearIndex);
    // Titleless chemistry references put the journal before the year.
    const journal = beforeYear.match(/,\s*([^,]{2,100}),\s*$/);
    const locatorAfterYear = citation.slice(adjustedYearIndex).match(
      /^(?:19|20)\d{2}[a-z]?,\s*(\d+),\s*([A-Za-z]?\d+(?:[-–—]\d+)?)\b/
    );
    if (journal && locatorAfterYear && this.looksLikeInitialsAuthorList(beforeYear.slice(0, journal.index))) {
      return {
        containerTitle: this.clean(journal[1]!), volume: locatorAfterYear[1],
        pages: locatorAfterYear[2], titleless: true
      };
    }
    const yearLast = beforeYear.match(/,\s*([^,]{2,80}?)\s*,?\s+([A-Za-z]?\d+[A-Za-z]?)\s*,\s*([A-Za-z]?\d+(?:[-–—][A-Za-z]?\d+)?)\s*\($/i);
    // In Science-like entries the comma after the authors introduces a full
    // title sentence. Do not absorb it into the name of a year-last journal.
    if (!yearLast || /\p{Ll}{4,}[.!?]\s+\p{Lu}/u.test(yearLast[1]!)) return undefined;
    const authors = beforeYear.slice(0, yearLast.index);
    if (!this.looksLikeInitialsAuthorList(authors)) return undefined;
    const locator = normalizeLocator(yearLast[3]);
    return {
      containerTitle: this.clean(yearLast[1]!),
      volume: normalizeVolume(yearLast[2]),
      pages: yearLast[3],
      articleNumber: locator && /^[a-z]/i.test(locator) ? locator.toUpperCase() : undefined,
      titleless: true
    };
  }

  private titlelessProceedings(citation: string): JournalMetadata | undefined {
    // A proceedings title can stand in for a paper title only when the
    // entire preceding string consists of authors and a volume and page follow.
    const venue = citation.match(/,\s+in\s+((?:the\s+)?proc(?:eedings)?[.\s][^,]{2,140}),/i);
    if (!venue) return undefined;
    const prefix = citation.slice(0, venue.index);
    const details = citation.slice(venue.index! + venue[0].length);
    if (this.looksLikeInitialsAuthorList(prefix)) {
      const locator = details.match(/\bvol\.?\s*(\d+)(?:\s*\([^)]{1,120}\))?,\s*pp?\.?\s*([A-Za-z]?\d+(?:[-–—]\d+)?)\b/i);
      if (locator) return {
        containerTitle: this.clean(venue[1]!), volume: locator[1], pages: locator[2], titleless: true
      };
    }
    if (initialAuthor(prefix) && /\b(?:19|20)\d{2}[a-z]?$/.test(prefix)) {
      const series = details.match(/,\s*([^,]{3,140}\b(?:conference series|proceedings)),\s*(\d+),\s*(\d+(?:[-–—]\d+)?)\.?$/i);
      if (series) return {
        containerTitle: this.clean(series[1]!), volume: series[2], pages: series[3], titleless: true
      };
    }
    return undefined;
  }

  private looksLikeInitialsAuthorList(value: string): boolean {
    const authors = value.split(/\s*,\s*/).filter(Boolean);
    return authors.length > 0 && authors.every(author => this.looksLikeInitialsAuthorSegment(author));
  }

  private extractAfterAuthors(citation: string): string | undefined {
    for (const boundary of citation.matchAll(/\.\s+(?=[A-ZÀ-ÖØ-Þ\d]|\p{Script=Greek}\s*\d)/gu)) {
      const prefix = citation.slice(0, boundary.index);
      const remainder = citation.slice(boundary.index! + boundary[0].length);
      if (/\b[A-ZÀ-ÖØ-Þ]\s*$/u.test(prefix)
        && /^[A-ZÀ-ÖØ-Þ][\p{L}'’-]+(?:\s*,|\s+(?:and|&)\b|\.\s+(?=\p{Script=Greek}\s*\d))/u.test(remainder)) continue;
      if (!this.looksLikeAuthors(prefix) && !initialAuthor(prefix + ".") && !fullNameStart(prefix + ". ")) continue;
      const segments = remainder.split(TITLE_END);
      let title = segments[0] || "";
      if (/:\s*[IVXLCDM]+$/i.test(title) && segments[1]) title += `. ${segments[1]}`;
      const candidate = this.clean(title);
      const words = candidate.split(/\s+/).filter(Boolean).length;
      if (/,\s+(?:and|&)\s+\p{Lu}/u.test(candidate) && FULL_NAME_LIST.test(candidate)) continue;
      if (words < 2 || words > 40 || (words === 2 && normalizeTitle(candidate).length < 12) || this.looksLikeAuthors(candidate, false)) continue;
      if (/^(?:[A-ZÀ-ÖØ-Þ]\.\s*|\(?\s*(?:19|20)\d{2})/u.test(candidate)) continue;
      if (/\b(?:and|&)\s+[A-ZÀ-ÖØ-Þ]\.?$/u.test(candidate)) continue;
      return candidate;
    }
    return undefined;
  }

  private extractContainerTitle(raw: string, title?: string): string | undefined {
    const titleIndex = title ? raw.toLowerCase().indexOf(title.toLowerCase()) : -1;
    const searchFrom = titleIndex >= 0 && title ? titleIndex + title.length : 0;
    const remainder = raw.slice(searchFrom);
    const match = remainder.match(/(?:^|[,.;][”"]?)\s*[Ii]n\s*:?[\s]+(.{3,180}?)(?=,\s*(?:pp?\.?|vol\.?|no\.?|(?:19|20)\d{2})|\.\s*(?:doi|https?)|$)/);
    if (!match?.[1]) return undefined;
    const value = this.clean(match[1]
      .replace(/^(?:[^,]{1,80}\b(?:ed|eds|editor|editors)\.?\s*,\s*)/i, "")
      .replace(/\s*\((?:pp?\.?|pages?)\s*[^)]+\)\s*$/i, ""));
    return value.split(/,\s*(?=[A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+)*\s*$)/u)[0] || undefined;
  }

  private itemTypeHint(raw: string, title?: string, containerTitle?: string): ParsedCitation["itemTypeHint"] {
    if (containerTitle) {
      if (CONFERENCE_WORD.test(containerTitle) || CONFERENCE_WORD.test(raw)
        || CONFERENCE_ACRONYM_AFTER_IN.test(raw) || CONFERENCE_ACRONYM_WITH_YEAR.test(containerTitle)) {
        return "conferencePaper";
      }
      // Quoted titles and page ranges are common in both proceedings and books.
      // Only label a citation as a book section when the surrounding citation
      // contains evidence that is specific to a book or edited volume.
      if (BOOK_SECTION_CONTEXT.test(raw)) return "bookSection";
    }
    if (!containerTitle && /\b(?:edition|publisher|press|isbn)\b/i.test(raw)) return "book";
    if (title && /\b(?:vol\.?|issue|journal)\b/i.test(raw)) return "journalArticle";
    return undefined;
  }

  private looksLikeAuthors(value: string, allowCommaList = true): boolean {
    return /\bet\s+al\b/i.test(value)
      || /(?:^|,\s*)[A-ZÀ-ÖØ-Þ][\p{L}'’-]+,?\s+[A-Z]{1,4}(?:\.|(?=\s*[,;]|$))/u.test(value)
      || /^(?:[A-Z]\.\s*){1,3}[\p{L}'’-]+(?:\s+(?:and|&)\s+(?:[A-Z]\.\s*){1,3}[\p{L}'’-]+)?$/u.test(value)
      || ((allowCommaList || value.split(/\s+/).length <= 2) && FULL_NAME_LIST.test(value))
      || (allowCommaList && (value.match(/,/g)?.length || 0) >= 2);
  }

  private clean(value: string): string {
    return value.replace(/^[:;,.\s]+|[.;,\s]+$/g, "").trim();
  }
}
