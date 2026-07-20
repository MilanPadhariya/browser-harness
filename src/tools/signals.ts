import { Type } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ok, toolResult } from "../envelope.ts";
import type { SignalCollector } from "../signal-collector.ts";

export function createSignalTools(signals: SignalCollector) {
  const signalsDrain = {
    name: "signals_drain",
    label: "Drain signals",
    description:
      "Return and clear all Tier-1 signals (console errors/warnings, network 4xx/5xx, failed requests, uncaught exceptions) observed since the last drain.",
    parameters: Type.Object({}),
    async execute() {
      const drained = signals.drain();
      return toolResult(ok({ signals: drained }));
    },
  };

  return [signalsDrain] as AgentTool<any, any>[];
}
