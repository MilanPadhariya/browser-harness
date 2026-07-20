#!/usr/bin/env node
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { run } from "../src/run.ts";
import type { Report, Verdict } from "../src/types.ts";

// CLI entry point + output shape (wayfinder issue #8). stdout is a lossy
// *projection* of the raw event stream (the Trace) — never a redefinition
// of it, so adding a UI consumer later never requires touching this format.

const VERBOSE = process.argv.includes("--verbose");
const EXIT_CODES: Record<Verdict, number> = { PASS: 0, FAIL: 1, NOT_VERIFIED: 2 };

async function main() {
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(process.cwd(), ".verifier", "runs", runId);
  await mkdir(runDir, { recursive: true });
  const tracePath = path.join(runDir, "trace.jsonl");

  const onEvent = (event: AgentEvent) => {
    void appendFile(tracePath, JSON.stringify(event) + "\n");
    projectToStdout(event);
  };

  const report: Report = await run({ runId, verbose: VERBOSE, onEvent });

  await writeFile(path.join(runDir, "report.json"), JSON.stringify(report, null, 2));

  printReport(report);
  process.exit(EXIT_CODES[report.verdict]);
}

function projectToStdout(event: AgentEvent): void {
  switch (event.type) {
    case "tool_execution_start":
      console.log(`→ ${event.toolName}(${JSON.stringify(event.args ?? {})})`);
      break;
    case "tool_execution_end": {
      const mark = event.isError ? "✗" : "✓";
      let detail = "";
      if (event.isError) {
        const text = event.result.content?.[0];
        detail = text && "text" in text ? ` ${text.text}` : "";
      }
      console.log(`${mark} ${event.toolName}${detail}`);
      break;
    }
    case "message_update":
      if (VERBOSE && event.assistantMessageEvent.type === "text_delta") {
        process.stdout.write(event.assistantMessageEvent.delta);
      }
      break;
    default:
      break;
  }
}

function printReport(report: Report): void {
  console.log("");
  console.log(`VERDICT: ${report.verdict}${report.reason ? " " + report.reason : ""}`);
  if (report.signals.length > 0) {
    console.log(`Signals (${report.signals.length}):`);
    for (const s of report.signals) {
      console.log(`  [${s.type}] ${s.detail}`);
    }
  } else {
    console.log("Signals: none");
  }
  console.log(`Turns: ${report.turns}`);
  console.log(`Report: ${path.join(".verifier", "runs", report.runId, "report.json")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
