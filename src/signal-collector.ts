import type { BrowserContext, Page } from "playwright";

// Signal (wayfinder issue #6): a single Tier-1 observation collected
// passively while the browser runs — console errors, 4xx/5xx responses,
// failed requests, uncaught exceptions. `buffer` is what signals_drain()
// hands over and clears (destructive, incremental — the agent's view).
// `history` never clears — it's the complete cumulative log the final
// Report is built from, independent of how many times the agent drained.

export interface Signal {
  type: "console" | "network" | "request_failed" | "uncaught_exception";
  detail: string;
  timestamp: number;
}

export class SignalCollector {
  private buffer: Signal[] = [];
  private history: Signal[] = [];

  private record(signal: Signal): void {
    this.buffer.push(signal);
    this.history.push(signal);
  }

  attach(page: Page, context: BrowserContext): void {
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        this.record({
          type: "console",
          detail: `[${msg.type()}] ${msg.text()}`,
          timestamp: Date.now(),
        });
      }
    });

    page.on("response", (res) => {
      if (res.status() >= 400) {
        this.record({
          type: "network",
          detail: `${res.status()} ${res.request().method()} ${res.url()}`,
          timestamp: Date.now(),
        });
      }
    });

    page.on("requestfailed", (req) => {
      this.record({
        type: "request_failed",
        detail: `${req.method()} ${req.url()} — ${req.failure()?.errorText ?? "unknown failure"}`,
        timestamp: Date.now(),
      });
    });

    context.on("weberror", (webError) => {
      this.record({
        type: "uncaught_exception",
        detail: webError.error().message,
        timestamp: Date.now(),
      });
    });
  }

  drain(): Signal[] {
    const drained = this.buffer;
    this.buffer = [];
    return drained;
  }

  getHistory(): Signal[] {
    return [...this.history];
  }
}
