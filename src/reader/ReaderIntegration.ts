import { CitationParser } from "../core/CitationParser";
import { LibraryMatcher } from "../core/LibraryMatcher";
import { PdfSectionExtractor, type PdfDocument } from "../core/PdfSectionExtractor";
import type { ReferenceSection } from "../core/types";
import { ReferenceOverlay } from "./ReferenceOverlay";
import { ScanSummary, type ScanCounts } from "./ScanSummary";

interface ReaderState {
  outerObserver?: MutationObserver;
  outerClickHandler?: () => void;
  viewerObserver?: MutationObserver;
  viewerDocument?: Document;
  overlay?: ReferenceOverlay;
  timer?: number;
  running?: Promise<void>;
  summary: ScanSummary;
  pdf?: PdfDocument;
  section?: ReferenceSection;
  unloadHandler?: () => void;
}

export class ReaderIntegration {
  private readonly states = new WeakMap<ZoteroReader, ReaderState>();
  private readonly readers = new Set<ZoteroReader>();
  private readonly parser = new CitationParser();
  private readonly sectionExtractor = new PdfSectionExtractor();
  private readonly matcherCache = new Map<number, Promise<LibraryMatcher>>();
  private toolbarHandler = (event: ReaderEvent) => this.onToolbar(event);

  constructor(private readonly zotero: ZoteroAPI, private readonly pluginID: string) {}

  start(): void {
    this.zotero.Reader.registerEventListener("renderToolbar", this.toolbarHandler, this.pluginID);
  }

  stop(): void {
    this.zotero.Reader.unregisterEventListener("renderToolbar", this.toolbarHandler);
    for (const reader of this.readers) this.destroyReader(reader);
    this.readers.clear();
    this.matcherCache.clear();
  }

  private onToolbar({ reader, doc, append }: ReaderEvent): void {
    if (!doc || !append) return;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "toolbar-button";
    button.title = "Scan References and link items in your library";
    button.setAttribute("aria-label", "Link library references");
    button.textContent = "Ref ↗";
    button.addEventListener("click", async () => {
      button.textContent = "Scanning…";
      button.disabled = true;
      try {
        await this.scan(reader, true);
      } finally {
        button.textContent = "Ref ↗";
        button.disabled = false;
      }
    });
    append(button);
    const previous = this.states.get(reader);
    previous?.summary.destroy();
    const summary = new ScanSummary(button, this.zotero);
    const state = previous || { summary };
    state.summary = summary;
    this.states.set(reader, state);
    this.attach(reader, state);
  }

  private attach(reader: ZoteroReader, state: ReaderState): void {
    this.readers.add(reader);
    const win = reader._iframeWindow;
    if (!win?.document?.documentElement || state.outerObserver) return;
    const Observer = (win as Window & { MutationObserver: typeof MutationObserver }).MutationObserver;
    const observer = new Observer(() => {
      const viewer = this.getViewerDocument(reader);
      if (viewer && viewer !== state.viewerDocument) {
        this.observeViewer(reader, viewer);
        this.scheduleScan(reader);
      }
    });
    observer.observe(win.document.documentElement, { childList: true, subtree: true });
    state.outerObserver = observer;
    // Toolbar and sidebar clicks are outside the PDF viewer's document.
    state.outerClickHandler = () => state.overlay?.closeMenu();
    win.document.addEventListener("click", state.outerClickHandler, true);
    if (!state.unloadHandler) {
      state.unloadHandler = () => {
        this.destroyReader(reader);
        this.readers.delete(reader);
      };
      win.addEventListener("unload", state.unloadHandler, { once: true });
    }
    this.scheduleScan(reader, 1200);
  }

  private scheduleScan(reader: ZoteroReader, delay = 500): void {
    const state = this.states.get(reader);
    const win = reader._iframeWindow;
    if (!state || !win) return;
    if (state.timer !== undefined) win.clearTimeout(state.timer);
    state.timer = win.setTimeout(() => {
      state.timer = undefined;
      void this.scan(reader, false);
    }, delay);
  }

  private async scan(reader: ZoteroReader, manual: boolean): Promise<void> {
    const state = this.states.get(reader);
    if (!state) return;
    if (manual && state.timer !== undefined) {
      reader._iframeWindow?.clearTimeout(state.timer);
      state.timer = undefined;
    }
    // A toolbar click during an automatic scan must still force a fresh scan.
    const running = (state.running ?? Promise.resolve()).then(async () => {
      if (this.states.get(reader) !== state) return;
      try {
        await this.runScan(reader, state, manual);
      } catch (error) {
        this.zotero.logError(error);
        if (this.states.get(reader) !== state) return;
        state.overlay?.clearHighlights();
        state.section = undefined;
        if (manual) {
          state.summary.show("Scan failed. Try again or check the Zotero error log.", true);
        }
      }
    });
    state.running = running;
    await running;
    if (state.running === running) state.running = undefined;
  }

  private async runScan(reader: ZoteroReader, state: ReaderState, manual: boolean): Promise<void> {
    const doc = this.getViewerDocument(reader);
    if (doc) this.observeViewer(reader, doc);
    const pdf = this.getPdfDocument(reader);
    const attachment = this.getAttachment(reader);
    if (!doc || !pdf || !attachment) {
      state.overlay?.clear();
      state.section = undefined;
      if (manual) state.summary.show("PDF not ready. Wait for it to load and click Ref again.", true);
      return;
    }
    if (manual) this.matcherCache.delete(attachment.libraryID);
    if (manual || state.pdf !== pdf) {
      state.overlay?.closeMenu();
      state.section = undefined;
      state.pdf = pdf;
    }
    const current = () => this.states.get(reader) === state
      && this.getViewerDocument(reader) === doc && this.getPdfDocument(reader) === pdf;
    const section = state.section ?? await this.sectionExtractor.extract(pdf);
    if (!current()) return;
    if (!section?.references.length) {
      state.overlay?.clear();
      if (!section) {
        if (manual) state.summary.show("No reference section found. Check that the PDF has selectable text.", true);
      } else {
        state.summary.show("Scanned 0 references. The list was found, but its entries could not be separated.", manual);
      }
      return;
    }
    state.section = section;
    const matcher = await this.getMatcher(attachment.libraryID);
    if (!current()) return;
    const overlay = state.overlay ??= new ReferenceOverlay(
      doc,
      match => void this.open(match.record.item.id, match.record.pdfAttachmentID),
      url => this.zotero.launchURL(url)
    );
    overlay.clearHighlights();
    overlay.indexPages(section.startPage, section.endPage, section.startHeading, section.endHeading);
    const counts: ScanCounts = { scanned: section.references.length, matched: 0, linked: 0, ambiguous: 0, unmatched: 0 };
    for (const [position, reference] of section.references.entries()) {
      const citation = this.parser.parse(reference);
      const { match, ambiguous } = matcher.matchWithOutcome(citation);
      const key = `reference:${position}`;
      const title = citation.title || reference.raw;
      if (!match) {
        if (ambiguous) counts.ambiguous++;
        else counts.unmatched++;
        if (reference.index != null) overlay.renderIndexedUnmatched(reference.index, citation, key);
        else overlay.renderTitleUnmatched(title, citation, key);
        continue;
      }
      counts.matched++;
      if (match.record.item.id === attachment.parentID) continue;
      if (reference.index != null) overlay.renderIndexed(reference.index, match, key, citation);
      else overlay.renderTitle(title, match, key);
    }
    counts.linked = overlay.linkCount();
    state.summary.show(counts, manual);
    this.zotero.debug(`Reference Linker: ${counts.linked} links rendered; ${counts.matched} library items matched; source=${section.source}`);
  }

  private getPdfDocument(reader: ZoteroReader): PdfDocument | undefined {
    const internal = (reader as ZoteroReader & {
      _internalReader?: { _primaryView?: { _iframeWindow?: Window & { PDFViewerApplication?: { pdfDocument?: PdfDocument } } } };
    })._internalReader;
    return internal?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfDocument;
  }

  private getMatcher(libraryID: number): Promise<LibraryMatcher> {
    let pending = this.matcherCache.get(libraryID);
    if (!pending) {
      pending = (async () => {
        const matcher = new LibraryMatcher(this.zotero);
        await matcher.index(libraryID);
        return matcher;
      })();
      this.matcherCache.set(libraryID, pending);
      pending.catch(() => {
        if (this.matcherCache.get(libraryID) === pending) this.matcherCache.delete(libraryID);
      });
    }
    return pending;
  }

  private getViewerDocument(reader: ZoteroReader): Document | undefined {
    const outer = reader._iframeWindow?.document;
    if (!outer) return undefined;
    const iframe = outer.querySelector<HTMLIFrameElement>("#primary-view > iframe, .primary-view > iframe");
    return iframe?.contentDocument || undefined;
  }

  private observeViewer(reader: ZoteroReader, doc: Document): void {
    const state = this.states.get(reader);
    const win = doc.defaultView;
    if (!state || !win || state.viewerDocument === doc) return;
    state.viewerObserver?.disconnect();
    state.overlay?.destroy();
    state.overlay = undefined;
    state.section = undefined;
    const Observer = (win as Window & { MutationObserver: typeof MutationObserver }).MutationObserver;
    // PDF.js can replace a whole text layer with identical text. The new
    // spans still need their own hit targets. Badge/menu changes don't count.
    state.viewerObserver = new Observer(mutations => {
      if (mutations.some(change => this.changesTextLayer(change))) this.scheduleScan(reader);
    });
    state.viewerObserver.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
    state.viewerDocument = doc;
  }

  private changesTextLayer(change: MutationRecord): boolean {
    const target = change.target.nodeType === 1 ? change.target as Element : change.target.parentElement;
    if (target?.closest(".textLayer")) return true;
    const containsLayer = (node: Node) => node.nodeType === 1 && (
      (node as Element).matches(".page, .textLayer") || (node as Element).querySelector(".textLayer")
    );
    return Array.from(change.addedNodes).some(containsLayer) || Array.from(change.removedNodes).some(containsLayer);
  }

  private getAttachment(reader: ZoteroReader): ZoteroItem | undefined {
    const item = reader._item || (reader.itemID ? this.zotero.Items.get(reader.itemID) : false);
    return item && item.isAttachment() ? item : undefined;
  }

  private async open(itemID: number, pdfAttachmentID?: number): Promise<void> {
    if (pdfAttachmentID) {
      await this.zotero.Reader.open(pdfAttachmentID);
      return;
    }
    const pane = this.zotero.getMainWindow().ZoteroPane;
    await pane?.selectItem(itemID);
  }

  private destroyReader(reader: ZoteroReader): void {
    const state = this.states.get(reader);
    this.states.delete(reader);
    state?.outerObserver?.disconnect();
    state?.viewerObserver?.disconnect();
    state?.overlay?.destroy();
    state?.summary.destroy();
    const win = reader._iframeWindow;
    if (state?.timer !== undefined && win) win.clearTimeout(state.timer);
    if (state?.outerClickHandler) win?.document.removeEventListener("click", state.outerClickHandler, true);
    if (state?.unloadHandler && win) win.removeEventListener("unload", state.unloadHandler);
  }
}
