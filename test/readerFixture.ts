// Only the reader surface used by the plugin. Each span has its own Y
// coordinate so tests can check badge anchors, not just matched counts.
class FixtureNode extends EventTarget {
  readonly nodeType = 1;
  className = "";
  classList = {
    add: (...names: string[]) => names.forEach(name => this.classes.add(name)),
    remove: (...names: string[]) => names.forEach(name => this.classes.delete(name)),
    contains: (name: string) => this.classes.has(name)
  };
  classes = new Set<string>();
  children: FixtureNode[] = [];
  style: Record<string, string> = {};
  textContent = "";
  title = "";
  id = "";
  checked = false;
  disabled = false;
  hidden = false;
  top = 0;
  clientWidth = 1024;
  clientHeight = 768;
  dataset: Record<string, string> = {};
  parent?: FixtureNode;

  constructor(readonly ownerDocument: FixtureDocument, readonly tagName: string) { super(); }
  setAttribute() {}
  focus() { this.ownerDocument.activeElement = this; }
  getBoundingClientRect() { return { top: this.top, bottom: this.top + 12, left: 0, right: 180, width: 600, height: 12 }; }
  matches(selector: string) {
    return selector.split(", ").some(name => name === "." + this.className || this.classes.has(name.slice(1)));
  }
  closest(selector: string): FixtureNode | null {
    return this.matches(selector) ? this : this.parent?.closest(selector) ?? null;
  }
  querySelector() { return null; }
  querySelectorAll(selector: string) {
    const spans = this.children.filter(node => selector === ".textLayer span" && node.tagName === "span");
    return Object.assign(spans, { item: (index: number) => spans[index] });
  }
  append(...children: (FixtureNode | string)[]) {
    for (const child of children) {
      if (typeof child === "string") continue;
      child.parent = this;
      this.children.push(child);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
  }
  click() {
    // Simulate document capture before the button's own click handler.
    const event = new Event("click", { cancelable: true });
    Object.defineProperty(event, "target", { value: this });
    this.ownerDocument.dispatchEvent(event);
    if (!event.cancelBubble) this.dispatchEvent(event);
  }
}

class FixtureObserver {
  constructor(readonly callback: MutationCallback) {}
  private doc?: FixtureDocument;
  observe(target: FixtureNode) {
    this.doc = target.ownerDocument;
    this.doc.observers.add(this);
  }
  disconnect() { this.doc?.observers.delete(this); }
}

export class FixtureDocument extends EventTarget {
  readonly observers = new Set<FixtureObserver>();
  activeElement?: FixtureNode;
  viewer?: FixtureDocument;
  readonly head = this.createElement("head");
  readonly body = this.createElement("body");
  readonly documentElement = this.body;
  readonly document = this as unknown as Document;
  readonly defaultView = Object.assign(new EventTarget(), {
    document: this.document,
    Element: FixtureNode,
    MutationObserver: FixtureObserver,
    setTimeout, clearTimeout
  });
  readonly pages: FixtureNode[] = [];
  get badges() { return this.pages.flatMap(page => page.children.filter(child => child.className === "reference-linker-badge")); }
  get menu() { return this.body.children.find(child => child.className === "reference-linker-menu"); }
  get panel() { return this.body.children.find(child => child.className === "reference-linker-summary")!; }
  get status() { return this.panel.children[1]!.textContent; }
  get checkbox() { return this.panel.children[2]!.children[0]!; }
  createElement(tag: string) { return new FixtureNode(this, tag); }
  querySelector(selector: string) {
    if (selector.includes("iframe") && this.viewer) return { contentDocument: this.viewer.document };
    return null;
  }
  getElementById(id: string) { return this.head.children.find(node => node.id === id); }
  querySelectorAll(selector: string) {
    if (selector === ".page") return this.pages;
    if (selector === ".reference-linker-badge") return this.badges;
    return this.pages.flatMap(page => page.children.filter(child => child.classes.size));
  }
  addPage(number: number, values: string[]) {
    const page = this.createElement("div");
    page.className = "page";
    page.dataset.pageNumber = String(number);
    const spans = values.map((text, i) => {
      const span = this.createElement("span");
      span.textContent = text;
      span.top = (i + 1) * 20;
      return span;
    });
    page.append(...spans);
    this.pages.push(page);
    const change = { type: "childList", target: this.body, addedNodes: [page], removedNodes: [] };
    for (const observer of this.observers) {
      observer.callback([change as unknown as MutationRecord], observer as unknown as MutationObserver);
    }
    return spans;
  }
}
