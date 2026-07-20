import { Type } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Page } from "playwright";
import { fail, ok, toolResult } from "../envelope.ts";
import { RefTracker } from "../ref-tracker.ts";

// M1 tool list (wayfinder issue #6): exactly what the Hardcoded Flow needs.
// Every tool resolves (never throws) for expected outcomes — see ADR 0001.

export function createBrowserTools(page: Page, refs: RefTracker) {
  const browserNavigate = {
    name: "browser_navigate",
    label: "Navigate",
    description: "Navigate the browser to a URL. Clears all existing refs.",
    parameters: Type.Object({
      url: Type.String({ description: "The URL to navigate to" }),
    }),
    async execute(_id: string, { url }: { url: string }) {
      refs.clear();
      try {
        await page.goto(url, { waitUntil: "domcontentloaded" });
      } catch (err) {
        return toolResult(
          fail(
            "NAVIGATION_FAILED",
            err instanceof Error ? err.message : String(err),
            "Check the URL and that the dev server is running.",
          ),
        );
      }
      return toolResult(ok({ url: page.url() }));
    },
  };

  const browserSnapshot = {
    name: "browser_snapshot",
    label: "Snapshot",
    description:
      "Capture a compacted accessibility snapshot of the current page (interactive + landmark elements only), tagged with refs for later browser_click/browser_type calls. Replaces all previously issued refs.",
    parameters: Type.Object({}),
    async execute() {
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
      const nodes = await refs.snapshot(page);
      return toolResult(ok({ url: page.url(), nodes }));
    },
  };

  const browserClick = {
    name: "browser_click",
    label: "Click",
    description: "Click the element identified by ref (from the most recent browser_snapshot).",
    parameters: Type.Object({
      ref: Type.String({ description: "A ref returned by browser_snapshot" }),
    }),
    async execute(_id: string, { ref }: { ref: string }) {
      const handle = refs.resolve(ref);
      if (!handle) {
        return toolResult(
          fail(
            "STALE_REF",
            `ref '${ref}' no longer exists — the page changed after the last snapshot.`,
            "Call browser_snapshot() to get fresh refs, then retry.",
          ),
        );
      }
      try {
        await handle.click();
      } catch (err) {
        return toolResult(
          fail(
            "CLICK_FAILED",
            err instanceof Error ? err.message : String(err),
            "The element may be covered or not interactable. Call browser_snapshot() and retry.",
          ),
        );
      }
      return toolResult(ok({ clicked: ref }));
    },
  };

  const browserType = {
    name: "browser_type",
    label: "Type",
    description: "Fill the input identified by ref (from the most recent browser_snapshot) with text.",
    parameters: Type.Object({
      ref: Type.String({ description: "A ref returned by browser_snapshot" }),
      text: Type.String({ description: "The text to type into the element" }),
    }),
    async execute(_id: string, { ref, text }: { ref: string; text: string }) {
      const handle = refs.resolve(ref);
      if (!handle) {
        return toolResult(
          fail(
            "STALE_REF",
            `ref '${ref}' no longer exists — the page changed after the last snapshot.`,
            "Call browser_snapshot() to get fresh refs, then retry.",
          ),
        );
      }
      try {
        await handle.fill(text);
      } catch (err) {
        return toolResult(
          fail(
            "TYPE_FAILED",
            err instanceof Error ? err.message : String(err),
            "The element may not be a fillable input. Call browser_snapshot() and retry.",
          ),
        );
      }
      return toolResult(ok({ typed: ref }));
    },
  };

  return [browserNavigate, browserSnapshot, browserClick, browserType] as AgentTool<any, any>[];
}
