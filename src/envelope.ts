// Tool Envelope (PRD §6.3 / wayfinder issue #6, ADR 0001).
// Rendered into a tool result's `content` as JSON text — pi-agent-core's
// `details` field never reaches the model, so the envelope cannot live there.

export type ToolEnvelope<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; message: string; hint: string; data: null };

export function ok<T>(data: T): ToolEnvelope<T> {
  return { ok: true, data };
}

export function fail(error: string, message: string, hint: string): ToolEnvelope<null> {
  return { ok: false, error, message, hint, data: null };
}

// Every tool's execute() resolves with this — content carries the envelope
// as JSON text (what the model reads), details mirrors it unstringified
// (harness-only: logs, trace, CLI rendering).
export function toolResult<T>(envelope: ToolEnvelope<T>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
    details: envelope,
  };
}
