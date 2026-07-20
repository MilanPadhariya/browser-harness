import { fileURLToPath } from "node:url";
import path from "node:path";
import { Agent, type AgentEvent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { chromium } from "playwright";
import { createFileCredentialStore } from "./credential-store.ts";
import { BootTimeoutError, devserverStart } from "./devserver.ts";
import { RefTracker } from "./ref-tracker.ts";
import { SignalCollector } from "./signal-collector.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { createBrowserTools } from "./tools/browser.ts";
import { createSignalTools } from "./tools/signals.ts";
import type { Report, Verdict } from "./types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VERIFICATION_TARGET_DIR = path.join(__dirname, "..", "verification-target");
const MODEL_ID = "deepseek/deepseek-v4-flash";
const MAX_TURNS = 12;
const HEADLESS = process.env.HEADLESS === "1";

const VERDICT_RE = /VERDICT:\s*(PASS|FAIL|NOT_VERIFIED)\b\s*(.*)/;

export interface RunOptions {
  runId: string;
  verbose: boolean;
  onEvent: (event: AgentEvent) => void;
}

export async function run(opts: RunOptions): Promise<Report> {
  const startedAt = Date.now();
  const signals = new SignalCollector();

  const models = createModels({ credentials: createFileCredentialStore() });
  models.setProvider(openrouterProvider());
  await models.refresh({ allowNetwork: true, force: true });
  const model = models.getModel("openrouter", MODEL_ID);
  if (!model) {
    throw new Error(
      `Model 'openrouter/${MODEL_ID}' not found after refresh — check OPENROUTER_API_KEY and the model id.`,
    );
  }

  const devserver = await devserverStart(VERIFICATION_TARGET_DIR).catch((err) => {
    if (err instanceof BootTimeoutError) {
      return null;
    }
    throw err;
  });

  if (!devserver) {
    return {
      runId: opts.runId,
      verdict: "NOT_VERIFIED",
      reason: "dev server did not respond within 30s (BOOT_TIMEOUT)",
      signals: [],
      startedAt,
      endedAt: Date.now(),
      turns: 0,
    };
  }

  const browser = await chromium.launch({ headless: HEADLESS });
  const context = await browser.newContext();
  const page = await context.newPage();
  signals.attach(page, context);
  const refs = new RefTracker();

  let turns = 0;
  let verdict: Verdict = "NOT_VERIFIED";
  let reason = "the agent loop did not produce a VERDICT line";

  try {
    const agent = new Agent({
      streamFn: models.streamSimple.bind(models),
      initialState: {
        systemPrompt: buildSystemPrompt(devserver.url),
        model,
        tools: [...createBrowserTools(page, refs), ...createSignalTools(signals)],
      },
    });

    agent.subscribe((event) => {
      if (event.type === "turn_start") turns += 1;
      opts.onEvent(event);
    });

    const unsubscribeBudget = agent.subscribe((event) => {
      if (event.type === "turn_start" && turns > MAX_TURNS) {
        agent.abort();
      }
    });

    await agent.prompt("Begin.");
    unsubscribeBudget();

    if (turns > MAX_TURNS) {
      verdict = "NOT_VERIFIED";
      reason = "turn budget exhausted (12 turns)";
    } else {
      const finalText = lastAssistantText(agent);
      const match = finalText.match(VERDICT_RE);
      if (match) {
        verdict = match[1] as Verdict;
        reason = match[2]?.replace(/[*_`]+$/g, "").trim() ?? "";
      }
    }
  } finally {
    await context.close();
    await browser.close();
    await devserver.stop();
  }

  return {
    runId: opts.runId,
    verdict,
    reason,
    signals: signals.getHistory(),
    startedAt,
    endedAt: Date.now(),
    turns,
  };
}

function lastAssistantText(agent: Agent): string {
  const messages = agent.state.messages;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === "assistant") {
      return msg.content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text)
        .join("\n");
    }
  }
  return "";
}
