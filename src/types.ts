import type { Signal } from "./signal-collector.ts";

// Verdict (wayfinder issue #5): the loop's final answer, one of these three.
export type Verdict = "PASS" | "FAIL" | "NOT_VERIFIED";

// Report (wayfinder issue #8): a Run's final structured output — the
// Verdict plus the Signals that back it. Persisted as JSON and rendered
// as a short human block on stdout; both are the same object.
export interface Report {
  runId: string;
  verdict: Verdict;
  reason: string;
  signals: Signal[];
  startedAt: number;
  endedAt: number;
  turns: number;
}
