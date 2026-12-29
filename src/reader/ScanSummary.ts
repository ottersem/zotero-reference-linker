export interface ScanCounts {
  scanned: number;
  matched: number;
  linked: number;
  ambiguous: number;
  unmatched: number;
}

const SHOW_AUTOMATIC = "referenceLinker.showAutomaticSummary";

export class ScanSummary {
  private readonly panel: HTMLElement;
  private readonly status: HTMLElement;
  private readonly automatic: HTMLInputElement;
  private timer?: number;
  private manual?: "counts" | "message";
  private lastResult?: string;

  constructor(private readonly button: HTMLElement, private readonly zotero: ZoteroAPI) {
    const doc = button.ownerDocument;
    this.installStyle(doc);
    const panel = this.panel = doc.createElement("div");
    panel.className = "reference-linker-summary";
    panel.hidden = true;

    const close = doc.createElement("button");
    close.type = "button";
    close.title = "Close scan summary";
    close.setAttribute("aria-label", close.title);
    close.textContent = "×";
    close.addEventListener("click", () => this.hide());
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.hide();
        button.focus();
      }
    });

    this.status = doc.createElement("div");
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");
    const label = doc.createElement("label");
    const automatic = this.automatic = doc.createElement("input");
    automatic.type = "checkbox";
    automatic.addEventListener("change", () => {
      this.zotero.Prefs.set(SHOW_AUTOMATIC, automatic.checked);
      if (!automatic.checked) this.hide();
    });
    label.append(automatic, "Show after automatic scans");
    panel.append(close, this.status, label);
    panel.addEventListener("mouseenter", () => this.cancelTimer());
    panel.addEventListener("mouseleave", () => this.startTimer());
    panel.addEventListener("focusin", () => this.cancelTimer());
    panel.addEventListener("focusout", () => this.startTimer());
    (doc.body || doc.documentElement).append(panel);
  }

  show(result: ScanCounts | string, manual: boolean): void {
    const enabled = this.zotero.Prefs.get(SHOW_AUTOMATIC) !== false;
    const message = typeof result === "string" ? result : Object.entries(result)
      .map(([key, value]) => `${key.padEnd(11)}${value}`).join("\n");
    if (!manual) {
      if (message === this.lastResult) return;
      // A manual result stays visible for its original timeout. As PDF.js
      // renders new pages, only refresh counts, never overwrite an error.
      if (this.manual && !this.panel.hidden) {
        if (this.manual === "counts" && typeof result !== "string") {
          this.status.textContent = this.lastResult = message;
        }
        return;
      }
      if (!enabled) return;
    }
    this.lastResult = message;
    this.manual = manual ? (typeof result === "string" ? "message" : "counts") : undefined;
    this.automatic.checked = enabled;
    this.status.textContent = message;
    this.panel.style.top = `${this.button.getBoundingClientRect().bottom + 6}px`;
    this.panel.hidden = false;
    this.startTimer();
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) this.panel.ownerDocument.defaultView?.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private startTimer(): void {
    this.cancelTimer();
    if (this.panel.hidden) return;
    this.timer = this.panel.ownerDocument.defaultView?.setTimeout(() => this.hide(), this.manual ? 12_000 : 5_000);
  }

  private hide(): void {
    this.cancelTimer();
    this.panel.hidden = true;
  }

  destroy(): void {
    this.hide();
    this.panel.remove();
  }

  private installStyle(doc: Document): void {
    if (doc.getElementById("reference-linker-toolbar-style")) return;
    const style = doc.createElement("style");
    style.id = "reference-linker-toolbar-style";
    style.textContent = `
      .reference-linker-summary {
        position: fixed; right: 6px; z-index: 1000; box-sizing: border-box;
        padding: 10px 12px; border-radius: 7px; max-width: min(270px, 95vw);
        background: rgba(24, 86, 166, .96); color: white; font: 12px/1.5 system-ui, sans-serif;
        box-shadow: 0 2px 8px rgba(0, 0, 0, .18); pointer-events: auto;
      }
      .reference-linker-summary[hidden] { display: none; }
      .reference-linker-summary [role=status] { white-space: pre-wrap; margin-right: 20px; font: 12px/1.5 ui-monospace, monospace; }
      .reference-linker-summary button {
        position: absolute; right: 4px; top: 4px; background: transparent; border: 0;
        border-radius: 4px; width: 24px; height: 24px; padding: 0; color: white; cursor: pointer; font: 18px/1 system-ui;
      }
      .reference-linker-summary button:hover { background: rgba(255,255,255,.18); }
      .reference-linker-summary label { display: flex; align-items: center; gap: 6px; padding-top: 7px;
        margin-top: 7px; border-top: 1px solid rgba(255,255,255,.3); cursor: pointer; }
      .reference-linker-summary input { margin: 0; cursor: pointer; }
    `;
    (doc.head || doc.documentElement).append(style);
  }
}
