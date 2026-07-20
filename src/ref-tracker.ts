import type { ElementHandle, Page } from "playwright";

// Home-grown Ref tracking (wayfinder issue #6 / ADR 0002): Playwright has no
// public API for stable-ref accessibility snapshots (playwright-mcp's
// browser_snapshot depends on a private method). Each snapshot assigns fresh
// sequential refs and entirely replaces the previous map, so a ref is stale
// the moment it's absent from the current one — a plain membership check,
// independent of Playwright's own handle-liveness detection.

const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "[role=button]",
  "[role=link]",
].join(", ");

export interface SnapshotNode {
  ref: string;
  role: string;
  name: string;
}

export class RefTracker {
  private map = new Map<string, ElementHandle>();

  clear(): void {
    this.map.clear();
  }

  async snapshot(page: Page): Promise<SnapshotNode[]> {
    this.map.clear();
    const handles = await page.$$(INTERACTIVE_SELECTOR);
    const nodes: SnapshotNode[] = [];
    let i = 0;
    for (const handle of handles) {
      const visible = await handle.isVisible().catch(() => false);
      if (!visible) continue;
      i += 1;
      const ref = `e${i}`;
      this.map.set(ref, handle);
      const [role, name] = await handle.evaluate((el) => {
        const tag = el.tagName.toLowerCase();
        const explicitRole = el.getAttribute("role");
        const role =
          explicitRole ?? (tag === "a" ? "link" : tag === "button" ? "button" : tag);
        const name =
          el.getAttribute("aria-label") ??
          (el as HTMLInputElement).value ??
          el.textContent?.trim() ??
          "";
        return [role, name] as const;
      });
      nodes.push({ ref, role, name: name.slice(0, 120) });
    }
    return nodes;
  }

  resolve(ref: string): ElementHandle | undefined {
    return this.map.get(ref);
  }
}
