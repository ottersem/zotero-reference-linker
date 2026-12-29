import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderIntegration } from "../src/reader/ReaderIntegration";
import { FixtureDocument } from "./readerFixture";

const first = "1. T. Rossing, “A study of string vibrations,” Journal 23, 1–7 (2016).";
const second = "2. R. Young, “Another study of piano acoustics,” Journal 24, 1–8 (1952).";

function libraryItem(id: number, title: string) {
  return {
    id, isRegularItem: () => true,
    getField: (field: string) => field === "title" ? title : "",
    getCreators: () => [], getAttachments: () => [100 + id]
  };
}

function setup(pages: string[][] = [["References", first], [second]]) {
  const outer = new FixtureDocument();
  const viewer = outer.viewer = new FixtureDocument();
  viewer.addPage(1, pages[0]!);
  const getPage = vi.fn(async (n: number) => ({
    getTextContent: async () => ({ items: pages[n - 1]!.map(str => ({ str, hasEOL: true })) })
  }));
  const pdf = { getPage, numPages: pages.length };
  const app: { pdfDocument?: typeof pdf } = { pdfDocument: pdf };
  const reader = {
    _item: { isAttachment: () => true, libraryID: 7 },
    _iframeWindow: outer.defaultView,
    _internalReader: { _primaryView: { _iframeWindow: { PDFViewerApplication: app } } }
  } as unknown as ZoteroReader;
  const items = [libraryItem(1, "A study of string vibrations"), libraryItem(2, "Another study of piano acoustics")];
  const getAll = vi.fn(async () => items);
  const prefs = new Map<string, boolean>();
  const open = vi.fn();
  const launchURL = vi.fn();
  const logError = vi.fn();
  let toolbar: (event: ReaderEvent) => void;
  const integration = new ReaderIntegration({
    Prefs: { get: (key: string) => prefs.get(key), set: (key: string, value: boolean) => prefs.set(key, value) },
    Reader: {
      registerEventListener: (_type: string, handler: typeof toolbar) => { toolbar = handler; },
      unregisterEventListener() {}, open
    },
    Items: { getAll, get: () => ({ attachmentContentType: "application/pdf" }) },
    debug() {}, logError, launchURL
  } as unknown as ZoteroAPI, "test");
  function renderToolbar() {
    let button!: HTMLButtonElement;
    toolbar({ reader, doc: outer.document, append: node => { button = node as HTMLButtonElement; } });
    return button;
  }
  integration.start();
  const button = renderToolbar();
  async function manual() {
    button.click();
    expect(button.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Ref ↗");
  }
  return { integration, outer, viewer, app, pdf, pages, getPage, getAll, items, logError, open, launchURL, renderToolbar, button, manual };
}

describe("ReaderIntegration", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("keeps a gray reference menu usable while PDF.js renders and replaces pages", async () => {
    const { viewer, items, launchURL } = setup();
    items.shift();
    await vi.advanceTimersByTimeAsync(1200);
    viewer.pages[0]!.children[1]!.click();
    const menu = viewer.menu!;
    expect(menu.children.map(button => button.textContent)).toEqual(["Search", "Copy title"]);

    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(viewer.badges).toHaveLength(1);
    expect(viewer.menu).toBe(menu);

    viewer.pages.shift();
    const [, replacement] = viewer.addPage(1, ["References", first]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(viewer.menu).toBe(menu);
    menu.children[0]!.click();
    expect(launchURL).toHaveBeenCalledWith("https://scholar.google.com/scholar?q=A%20study%20of%20string%20vibrations");
    expect(viewer.menu).toBeUndefined();

    replacement!.click();
    expect(viewer.menu).toBeDefined();
    viewer.body.click();
    expect(viewer.menu).toBeUndefined();
  });

  it("dismisses a menu on an outer reader click, PDF change or reader shutdown", async () => {
    const { viewer, outer, app, pdf, items, integration } = setup();
    items.shift();
    await vi.advanceTimersByTimeAsync(1200);
    const span = viewer.pages[0]!.children[1]!;
    span.click();
    expect(viewer.menu).toBeDefined();
    outer.body.click();
    expect(viewer.menu).toBeUndefined();

    span.click();
    expect(viewer.menu).toBeDefined();
    app.pdfDocument = { ...pdf };
    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(viewer.menu).toBeUndefined();

    span.click();
    expect(viewer.menu).toBeDefined();
    integration.stop();
    expect(viewer.menu).toBeUndefined();
  });

  it("counts library matches separately from badges and restores them when PDF.js replaces identical pages", async () => {
    const { outer, viewer, getPage, getAll, open } = setup();
    await vi.advanceTimersByTimeAsync(1200);
    expect(outer.status).toMatch(/scanned\s+2\s+matched\s+2\s+linked\s+1\s+ambiguous\s+0\s+unmatched\s+0/);
    expect(viewer.badges).toHaveLength(1);
    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.status).toMatch(/linked\s+2/);
    expect(viewer.badges).toHaveLength(2);
    viewer.pages.pop();
    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(viewer.badges).toHaveLength(2);
    viewer.badges[1]!.click();
    expect(open).toHaveBeenCalledWith(102);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getPage).toHaveBeenCalledTimes(2);
  });

  it("links all 29 fixture matches in a two-page, 43-entry AIP list (#8-C)", async () => {
    const titles = Array.from({ length: 43 }, (_, i) => i === 8
      ? "Perceptual relevance of inharmonicity and spectral envelope in the piano bass range"
      : "An acoustic measurement of string vibration in experiment " + (i + 1));
    const entries = titles.map((title, i) => [
      String(i + 1), (i === 8 ? "A. Galembo" : "A. Smith") + ", “" + title + ",” Journal 90, 528–536 (2004)."
    ]);
    const pages = [
      ["See also [9].", ...entries.slice(0, 11).flat(), "FIG. 9. Spectra", "https://doi.org/10.1121/10.0039660"],
      entries.slice(11).flat()
    ];
    const { outer, viewer, items, manual, open } = setup(pages);
    items.splice(0, items.length, ...titles.slice(0, 29).map((title, i) => libraryItem(i + 1, title)));
    await manual();
    expect(outer.status).toMatch(/scanned\s+43\s+matched\s+29\s+linked\s+11/);
    viewer.addPage(2, pages[1]!);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.status).toMatch(/matched\s+29\s+linked\s+29\s+ambiguous\s+0\s+unmatched\s+14/);
    expect(viewer.badges).toHaveLength(29);
    viewer.badges[8]!.click();
    expect(open).toHaveBeenCalledWith(109);
    expect(viewer.pages[0]!.children.filter(node => node.classes.size)).toHaveLength(22);
  });

  it("closes the popup, saves the opt-out across toolbars and allows re-enabling it via Ref", async () => {
    const { outer, viewer, renderToolbar } = setup();
    await vi.advanceTimersByTimeAsync(1200);
    expect(outer.panel.hidden).toBe(false);
    expect(outer.checkbox.checked).toBe(true);
    outer.panel.children[0]!.click();
    expect(outer.panel.hidden).toBe(true);
    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.panel.hidden).toBe(false);
    outer.checkbox.checked = false;
    outer.checkbox.dispatchEvent(new Event("change"));
    expect(outer.panel.hidden).toBe(true);
    const button = renderToolbar();
    viewer.pages.pop();
    viewer.addPage(2, []);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.panel.hidden).toBe(true);
    expect(viewer.badges).toHaveLength(1);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(outer.panel.hidden).toBe(false);
    expect(outer.checkbox.checked).toBe(false);
    outer.checkbox.checked = true;
    outer.checkbox.dispatchEvent(new Event("change"));
    outer.panel.children[0]!.click();
    viewer.pages.pop();
    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.panel.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(outer.panel.hidden).toBe(true);
  });

  it("updates the visible manual count as pages render, without extending its lifetime", async () => {
    const { outer, viewer, manual } = setup();
    await manual();
    expect(outer.status).toMatch(/linked\s+1/);
    await vi.advanceTimersByTimeAsync(3000);
    viewer.addPage(2, [second]);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.status).toMatch(/linked\s+2/);
    await vi.advanceTimersByTimeAsync(8000);
    expect(outer.panel.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(outer.panel.hidden).toBe(true);
  });

  it("does not render a late library lookup after the reader was closed", async () => {
    const { outer, viewer, getAll, items, integration } = setup();
    let finish!: () => void;
    getAll.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(items); }));
    await vi.advanceTimersByTimeAsync(1200);
    integration.stop();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(viewer.badges).toHaveLength(0);
    expect(outer.panel).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rereads the PDF and library on manual scans, including after an empty or failed scan", async () => {
    const { outer, viewer, pages, items, getPage, getAll, logError, manual, app, pdf } = setup([["Body"]]);
    app.pdfDocument = undefined;
    await manual();
    expect(outer.status).toContain("PDF not ready");
    app.pdfDocument = pdf;
    await manual();
    expect(outer.status).toContain("No reference section");
    pages[0] = ["References", "Unparseable text."];
    await manual();
    expect(outer.status).toContain("Scanned 0");
    pages[0] = ["References", first, second];
    viewer.pages.pop();
    viewer.addPage(1, pages[0]);
    await manual();
    expect(viewer.badges).toHaveLength(2);
    items.pop();
    await manual();
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(outer.status).toMatch(/matched\s+1\s+linked\s+1\s+ambiguous\s+0\s+unmatched\s+1/);
    getPage.mockRejectedValueOnce(new Error("PDF unavailable"));
    await manual();
    expect(logError).toHaveBeenCalledOnce();
    expect(outer.status).toContain("Scan failed");
    expect(viewer.badges).toHaveLength(0);
    await manual();
    expect(viewer.badges).toHaveLength(1);
  });

  it("runs a fresh manual scan after a pending automatic scan and cleans up on unload", async () => {
    const { outer, viewer, getAll, getPage, button } = setup();
    let finish!: () => void;
    getAll.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]); }));
    await vi.advanceTimersByTimeAsync(1200);
    button.click();
    expect(button.disabled).toBe(true);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.disabled).toBe(false);
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(getPage).toHaveBeenCalledTimes(4);
    expect(outer.status).toMatch(/matched\s+2/);
    expect(viewer.badges).toHaveLength(1);
    outer.defaultView.dispatchEvent(new Event("unload"));
    expect(viewer.badges).toHaveLength(0);
    expect(outer.panel).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(viewer.observers.size + outer.observers.size).toBe(0);
  });
});
