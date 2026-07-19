# pi-agent-core: tool registration, schema, and event/streaming API

Research for wayfinder ticket #3 (child of #1). Answers grounded in the source of
`@earendil-works/pi-agent-core` at `/media/fsdev1/e614d71e-7725-4106-8dd3-fc2301df3ffa/fsdev1/projects/ai-harness/pi`,
package version `0.80.6` (see `packages/agent/package.json`).

All file:line references below are relative to that `pi` checkout.

---

## 1. Tool definition/registration API

**Schema mechanism: yes, TypeBox.** `packages/agent/package.json` depends on `typebox@1.1.38`
directly (not a wrapper). Tool parameter schemas are TypeBox `TSchema` values built with
`Type.Object(...)`.

The base `Tool<TParameters>` shape (name/description/parameters only) is defined in the
lower-level `pi-ai` package and re-exported/extended by `pi-agent-core`:

```ts
// packages/ai/src/types.ts:437-443
import type { TSchema } from "typebox";

export interface Tool<TParameters extends TSchema = TSchema> {
	name: string;
	description: string;
	parameters: TParameters;
}
```

`pi-agent-core` extends this into the runtime-facing `AgentTool`:

```ts
// packages/agent/src/types.ts:372-396
export interface AgentTool<TParameters extends TSchema = TSchema, TDetails = any> extends Tool<TParameters> {
	/** Human-readable label for UI display. */
	label: string;
	/**
	 * Optional compatibility shim for raw tool-call arguments before schema validation.
	 * Must return an object that matches `TParameters`.
	 */
	prepareArguments?: (args: unknown) => Static<TParameters>;
	/** Execute the tool call. Throw on failure instead of encoding errors in `content`. */
	execute: (
		toolCallId: string,
		params: Static<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
	) => Promise<AgentToolResult<TDetails>>;
	/**
	 * Per-tool execution mode override.
	 * - "sequential": this tool must execute one at a time with other tool calls.
	 * - "parallel": this tool can execute concurrently with other tool calls.
	 */
	executionMode?: ToolExecutionMode;
}
```

So a tool object requires: `name`, `description`, `parameters` (TypeBox schema), `label`
(display-only), and `execute`. `prepareArguments` and `executionMode` are optional.

**Real, minimal example** (from the package's own test suite, `packages/agent/test/agent.test.ts:269-292`):

```ts
import { Type } from "typebox";
import type { AgentTool, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";

const toolSchema = Type.Object({});

const tool: AgentTool<typeof toolSchema, { status: string }> = {
	name: "delayed_tool",
	label: "Delayed Tool",
	description: "Captures progress callbacks",
	parameters: toolSchema,
	async execute(_toolCallId, _params, _signal, onUpdate) {
		onUpdate?.({
			content: [{ type: "text", text: "running" }],
			details: { status: "running" },
		});
		return {
			content: [{ type: "text", text: "ok" }],
			details: { status: "done" },
			terminate: true,
		};
	},
};
```

**Real, non-trivial example** — `packages/coding-agent`'s `read` tool
(`packages/coding-agent/src/core/tools/read.ts:20-24, 203-215`):

```ts
import { type Static, Type } from "typebox";

const readSchema = Type.Object({
	path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

export type ReadToolInput = Static<typeof readSchema>;
```

Note: `coding-agent` layers its own richer `ToolDefinition` type on top (adds `promptSnippet`,
`promptGuidelines`, `renderCall`/`renderResult` for its TUI) and converts down to the plain
`AgentTool` pi-agent-core expects via a thin adapter
(`packages/coding-agent/src/core/tools/tool-definition-wrapper.ts:5-19`):

```ts
export function wrapToolDefinition<TDetails = unknown>(
	definition: ToolDefinition<any, TDetails>,
	ctxFactory?: () => ExtensionContext,
): AgentTool<any, TDetails> {
	return {
		name: definition.name,
		label: definition.label,
		description: definition.description,
		parameters: definition.parameters,
		prepareArguments: definition.prepareArguments,
		executionMode: definition.executionMode,
		execute: (toolCallId, params, signal, onUpdate) =>
			definition.execute(toolCallId, params, signal, onUpdate, ctxFactory?.() as ExtensionContext),
	};
}
```

**Implication for browser-harness:** we do not need `coding-agent`'s extra `ToolDefinition`
layer (that's specific to its TUI rendering needs). The plain `AgentTool` shape above is
sufficient and is what `Agent.state.tools` expects directly.

**Registration:** tools aren't registered via a separate API call — they're just assigned to
agent state:

```ts
// packages/agent/src/types.ts:322-331 (AgentState)
set tools(tools: AgentTool<any>[]);
get tools(): AgentTool<any>[];
```
```ts
agent.state.tools = [toolA, toolB];
```
or passed at construction via `new Agent({ initialState: { tools: [...] } })`
(`packages/agent/src/agent.ts:210-211`, `createMutableAgentState` at `packages/agent/src/agent.ts:67-94`).
Assigning a new array copies the top-level array (`packages/agent/src/agent.ts:80-82`), so
adding/removing tools mid-conversation is just `agent.state.tools = [...agent.state.tools, newTool]`.

---

## 2. How a tool's result becomes a `toolResult` message; error-handling convention

**Return shape from `execute()`** — `AgentToolResult<T>` (`packages/agent/src/types.ts:349-362`):

```ts
export interface AgentToolResult<T> {
	/** Text or image content returned to the model. */
	content: (TextContent | ImageContent)[];
	/** Arbitrary structured details for logs or UI rendering. */
	details: T;
	/** Names of tools introduced by this result and available from this transcript point onward. */
	addedToolNames?: string[];
	/** Hint that the agent should stop after the current tool batch. */
	terminate?: boolean;
}
```

`details` is fully caller-defined generic (`TDetails`) — there is **no prescribed
`{ok, error, message, data}` envelope** for it. Success is conveyed by resolving the
promise with `content`/`details`; nothing about the return shape itself encodes
success/failure.

**Error convention: throw, don't return an error shape.** The loop catches thrown errors
and turns them into a single-text-block `AgentToolResult` with `isError: true`:

```ts
// packages/agent/src/agent-loop.ts:757-762
function createErrorToolResult(message: string): AgentToolResult<any> {
	return {
		content: [{ type: "text", text: message }],
		details: {},
	};
}
```

This is used in `executePreparedToolCall` (`packages/agent/src/agent-loop.ts:668-709`, catch
block at 699-705), in `prepareToolCall` for missing-tool / validation / `beforeToolCall`-block
cases (`packages/agent/src/agent-loop.ts:602-666`), and in `finalizeExecutedToolCall`'s
`afterToolCall` catch (`packages/agent/src/agent-loop.ts:711-755`). The README states this
convention explicitly and matches source (`packages/agent/README.md:416-432`): *"Throw an
error when a tool fails. Do not return error messages as content."*

**Conversion into the wire-level `ToolResultMessage`** happens in
`createToolResultMessage` (`packages/agent/src/agent-loop.ts:774-787`):

```ts
function createToolResultMessage(finalized: FinalizedToolCallOutcome): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: finalized.toolCall.id,
		toolName: finalized.toolCall.name,
		content: finalized.result.content ?? [],
		details: finalized.result.details,
		...(finalized.result.addedToolNames?.length ? { addedToolNames: finalized.result.addedToolNames } : {}),
		isError: finalized.isError,
		timestamp: Date.now(),
	};
}
```

The `ToolResultMessage` shape itself (from `pi-ai`) is:

```ts
// packages/ai/src/types.ts:398-412
export interface ToolResultMessage<TDetails = any> {
	role: "toolResult";
	toolCallId: string;
	toolName: string;
	content: (TextContent | ImageContent)[];
	details?: TDetails;
	addedToolNames?: string[];
	isError: boolean;
	timestamp: number;
}
```

**Argument validation** happens before `execute()` is ever called, via TypeBox, in
`validateToolArguments` (`packages/ai/src/utils/validation.ts:278-...`, called from
`prepareToolCall` at `packages/agent/src/agent-loop.ts:620`):

```ts
export function validateToolArguments(tool: Tool, toolCall: ToolCall): any {
	const args = structuredClone(toolCall.arguments);
	Value.Convert(tool.parameters, args);
	const validator = getValidator(tool.parameters); // typebox Compile(schema) — Ajv-style compiled validator, cached
	// ... throws a formatted Error on validation failure
}
```

If the LLM's raw tool-call arguments fail schema validation, that throw is caught by
`prepareToolCall`'s try/catch (`packages/agent/src/agent-loop.ts:659-665`) and turned into
an `isError: true` tool result automatically — the tool's `execute()` is never invoked in
that case. `tool.prepareArguments` (if present) runs first, as a pre-validation coercion
shim (`packages/agent/src/agent-loop.ts:588-600, 619`).

**A separate `Result<T, E>` convention exists elsewhere in the package**, unrelated to
`AgentToolResult`: `packages/agent/src/harness/types.ts:6-25` defines

```ts
export type Result<TValue, TError> = { ok: true; value: TValue } | { ok: false; error: TError };
export function ok<TValue, TError>(value: TValue): Result<TValue, TError> { ... }
export function err<TValue, TError>(error: TError): Result<TValue, TError> { ... }
```

This `{ok, value}` / `{ok, error}` pattern (plus typed error classes like `FileError`,
`ExecutionError` at `packages/agent/src/harness/types.ts:122-219`) is used internally by the
**`ExecutionEnv` abstraction** (see §5, `NodeExecutionEnv`) for filesystem/process operations
— e.g. `access`, `readFile`, `spawn` results in `packages/agent/src/harness/env/nodejs.ts`.
It is **not** the shape of `AgentToolResult` or `ToolResultMessage`. So: pi-agent-core does
have an established `ok`/`err` `Result<T,E>` convention, but it's scoped to its own
`ExecutionEnv`/harness internals, not to the tool-result wire format. For our own tool
`details` payloads we are free to define our own shape; there is no requirement to match
`{ok, value}` at that layer, though reusing it internally (e.g. for our Playwright/browser
action helpers) would be consistent with how pi-agent-core's own Node env is built.

---

## 3. Full list of Agent event types (confirmed against source)

Defined as the `AgentEvent` discriminated union
(`packages/agent/src/types.ts:415-430`):

```ts
export type AgentEvent =
	// Agent lifecycle
	| { type: "agent_start" }
	| { type: "agent_end"; messages: AgentMessage[] }
	// Turn lifecycle - a turn is one assistant response + any tool calls/results
	| { type: "turn_start" }
	| { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[] }
	// Message lifecycle - emitted for user, assistant, and toolResult messages
	| { type: "message_start"; message: AgentMessage }
	// Only emitted for assistant messages during streaming
	| { type: "message_update"; message: AgentMessage; assistantMessageEvent: AssistantMessageEvent }
	| { type: "message_end"; message: AgentMessage }
	// Tool execution lifecycle
	| { type: "tool_execution_start"; toolCallId: string; toolName: string; args: any }
	| { type: "tool_execution_update"; toolCallId: string; toolName: string; args: any; partialResult: any }
	| { type: "tool_execution_end"; toolCallId: string; toolName: string; result: any; isError: boolean };
```

That's **10 event types** total: `agent_start`, `agent_end`, `turn_start`, `turn_end`,
`message_start`, `message_update`, `message_end`, `tool_execution_start`,
`tool_execution_update`, `tool_execution_end`.

**README cross-check:** `packages/agent/README.md`'s "Event Types" table (lines 142-156) and
its two ASCII event-flow diagrams (lines 58-99) list exactly these 10 types — the README is
accurate and not stale relative to source. No event types were found in source that the
README omits, and no README-only/aspirational event types were found that don't exist in
source.

Emission call sites, for orientation:
- `agent_start` / `turn_start` / prompt-message `message_start`+`message_end`:
  `packages/agent/src/agent-loop.ts:109-114` (`runAgentLoop`) and `:138-139`
  (`runAgentLoopContinue`).
- Assistant streaming (`message_start` → `message_update`* → `message_end`):
  `streamAssistantResponse`, `packages/agent/src/agent-loop.ts:281-374`. Note
  `message_update` is only emitted while `partialMessage` is non-null, i.e. only for
  assistant messages, confirming the "assistant only" note.
- `tool_execution_start` / `tool_execution_update` / `tool_execution_end`:
  `packages/agent/src/agent-loop.ts:389-394` (truncated-message failure path), `447-452`
  and `502-507` (start, sequential/parallel), inside `executePreparedToolCall` at `681-694`
  (update), and via `emitToolExecutionEnd` at `764-772` (end).
- Tool-result message artifacts (`message_start`/`message_end` for the `toolResult`
  message): `emitToolResultMessage`, `packages/agent/src/agent-loop.ts:789-792`.
- `turn_end`: `packages/agent/src/agent-loop.ts:224` (normal) and `:197` (error/aborted
  short-circuit).
- `agent_end`: `packages/agent/src/agent-loop.ts:198, 255, 274`.

**Ordering detail worth flagging for our CLI loop:** in `"parallel"` tool execution mode
(the default — `packages/agent/src/agent.ts:228`, `packages/agent/src/types.ts:257`),
`tool_execution_end` events fire in *tool completion order*, but the `toolResult`
message-artifact events (`message_start`/`message_end`) and `turn_end.toolResults` are
emitted afterward in *assistant source order* (`packages/agent/src/agent-loop.ts:491-556`,
comment at `:36-39`). If our CLI needs deterministic per-tool-call ordering for log output,
prefer keying off `tool_execution_start`/`tool_execution_end` `toolCallId`, or set
`toolExecution: "sequential"`.

The high-level `Agent` class also reduces these events into `Agent.state` (`isStreaming`,
`streamingMessage`, `pendingToolCalls`, `errorMessage`) in `processEvents`
(`packages/agent/src/agent.ts:527-574`) before re-broadcasting to `subscribe()` listeners —
useful if the CLI wants to poll state instead of (or in addition to) subscribing.

---

## 4. Minimal `Agent` construction + `.prompt()` for a single CLI turn, with tools

Grounded directly in `packages/agent/README.md:11-32` (Quick Start, verified against
`Agent` constructor signature `packages/agent/src/agent.ts:96-121, 210-229`) plus the tools
section (`packages/agent/README.md:379-414`, matches `AgentTool` shape from §1):

```ts
import { Agent } from "@earendil-works/pi-agent-core";
import { getModel } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

// --- 1. Define tools (start with 2, add more later by reassigning agent.state.tools) ---

const echoTool: AgentTool = {
	name: "echo",
	label: "Echo",
	description: "Echo back the given text",
	parameters: Type.Object({ text: Type.String({ description: "Text to echo" }) }),
	execute: async (_toolCallId, params) => ({
		content: [{ type: "text", text: params.text }],
		details: { text: params.text },
	}),
};

const nowTool: AgentTool = {
	name: "now",
	label: "Current Time",
	description: "Get the current ISO timestamp",
	parameters: Type.Object({}),
	execute: async () => ({
		content: [{ type: "text", text: new Date().toISOString() }],
		details: {},
	}),
};

// --- 2. Construct the Agent ---

const agent = new Agent({
	initialState: {
		systemPrompt: "You are a minimal browser-verification agent.",
		model: getModel("anthropic", "claude-sonnet-4-20250514"),
		tools: [echoTool, nowTool],
	},
});

// --- 3. Subscribe for CLI streaming output ---

agent.subscribe((event) => {
	if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
		process.stdout.write(event.assistantMessageEvent.delta);
	}
	if (event.type === "tool_execution_start") {
		console.error(`\n[tool] ${event.toolName} start`, event.args);
	}
	if (event.type === "tool_execution_end") {
		console.error(`[tool] ${event.toolName} ${event.isError ? "error" : "ok"}`);
	}
});

// --- 4. Run a single turn ---

await agent.prompt("What time is it, and echo 'hello'?");

// agent.state.messages now holds the full transcript (user, assistant, toolResult messages).
// To add more tools before the next turn: agent.state.tools = [...agent.state.tools, thirdTool];
// For a follow-up turn from a CLI prompt loop: await agent.prompt(nextUserInput);
```

Notes for a CLI loop specifically:
- `agent.prompt()` throws if a run is already active (`packages/agent/src/agent.ts:338-342`)
  — a REPL loop should `await` each `.prompt()` call fully (or use `agent.waitForIdle()`)
  before accepting the next line of input, rather than firing prompts concurrently.
- Growing the tool set is just reassigning `agent.state.tools` (a copying setter,
  `packages/agent/src/agent.ts:80-82`) between turns — no re-registration/rebuild step, and
  no restart of the `Agent` instance needed.
- `getModel(provider, modelId)` is exported by `@earendil-works/pi-ai` (used as-is in the
  README Quick Start, `packages/agent/README.md:14-21`); its own source lives in
  `packages/ai`, out of scope for this pi-agent-core-focused ticket.
- Default `toolExecution` is `"parallel"` (`packages/agent/src/agent.ts:228`); pass
  `toolExecution: "sequential"` to the `Agent` constructor if the CLI wants tool calls
  executed strictly one at a time (relevant once "2-and-then-more tools" grows enough that
  ordering/log-interleaving becomes an issue — see §3's ordering note).

---

## 5. Streaming/subscribing in a Node/CLI context — the `./node` export

`packages/agent/package.json` declares a `./node` subpath export:

```json
"./node": {
	"types": "./dist/node.d.ts",
	"import": "./dist/node.js"
}
```

Its source is trivial — it does **not** add a different streaming/event API for Node:

```ts
// packages/agent/src/node.ts:1-2
export { NodeExecutionEnv } from "./harness/env/nodejs.ts";
export * from "./index.ts";
```

So `import { Agent } from "@earendil-works/pi-agent-core/node"` gives you everything the
root `.` export gives you (`Agent`, `AgentTool`, all event types, `agentLoop`/`agent-loop`
low-level functions, harness/session/compaction utilities — see the barrel at
`packages/agent/src/index.ts:1-46`), **plus** one additional export: `NodeExecutionEnv`.

`NodeExecutionEnv` (`packages/agent/src/harness/env/nodejs.ts`) is a **filesystem/process
execution environment abstraction**, not a streaming primitive — it implements an
`ExecutionEnv` interface (defined in `packages/agent/src/harness/types.ts`) using real
Node APIs: `node:child_process.spawn`, `node:fs/promises` (`access`, `readFile`, `writeFile`,
`mkdir`, `rm`, `readdir`, `realpath`, `lstat`, `appendFile`), `node:crypto.randomUUID`,
`node:readline`, `node:os.tmpdir`. It returns results using the `Result<T,E>` /
`ok`/`err` convention described in §2 (imported at
`packages/agent/src/harness/env/nodejs.ts:19-29` from `../types.ts`) and typed errors like
`FileError`/`ExecutionError`.

This exists so that agent-harness tooling (bash execution, file read/write helpers, etc. —
consumed by `packages/agent/src/harness/agent-harness.ts` and by `coding-agent`'s built-in
tools) can be swapped for a non-Node execution backend (e.g. SSH, a sandbox, a browser
worker) by implementing the same `ExecutionEnv` interface, while `NodeExecutionEnv` is the
concrete "run on this machine via Node" implementation. `coding-agent`'s own `read` tool
shows the same swap-a-backend pattern independently, via its `ReadOperations` interface
with a `defaultReadOperations` using plain `node:fs/promises`
(`packages/coding-agent/src/core/tools/read.ts:43-56`).

**Conclusion for our CLI loop:** there is no Node-specific *event streaming* API to reach
for — `Agent.subscribe()` (root export, works identically from `./node`) is the one and only
event/streaming surface, in both browser and Node contexts; `SimpleStreamOptions.onPayload`/
`onResponse` hooks (`AgentOptions.onPayload`/`onResponse`,
`packages/agent/src/agent.ts:103-104, 181-182`) are the lower-level per-HTTP-request hooks
if we ever need raw provider payload/response inspection. The only thing `./node` adds is
`NodeExecutionEnv`, useful if/when we want our browser-harness tools (e.g. a `bash`-like
tool to shell out to a local Playwright driver process, or file I/O for saving
screenshots/traces) to go through the same `ExecutionEnv` abstraction pi-agent-core's own
harness and `coding-agent` use, rather than hand-rolling Node fs/process calls. It is
optional — plain `AgentTool.execute` functions can call Node APIs directly with no
dependency on `ExecutionEnv` at all, as the two examples in §1 do.

---

## Summary for future tickets (tool layer + CLI loop)

- Define tools as plain `AgentTool` objects (`packages/agent/src/types.ts:372-396`):
  `{ name, label, description, parameters: Type.Object({...}), execute }`. No separate
  registration call — just put them in the `AgentTool[]` array assigned to
  `agent.state.tools` or `new Agent({ initialState: { tools: [...] } })`.
- Schema = TypeBox, always. Argument validation (`Value.Convert` + compiled TypeBox
  validator) happens automatically before `execute()` runs
  (`packages/ai/src/utils/validation.ts:278+`); a validation failure never reaches our
  `execute()` — it's turned into an `isError: true` tool result automatically.
- Success: resolve `execute()` with `{ content, details, terminate? }`. Failure: `throw` —
  do not encode errors in `content`/`details`; the framework converts thrown errors into a
  single-text `content` block with `isError: true` on the `ToolResultMessage`
  (`packages/agent/src/agent-loop.ts:757-762, 699-705`). `details`'s shape is entirely
  ours to define — no `{ok, error, ...}` envelope is imposed at that layer (a distinct
  `Result<T,E>`/`ok`/`err` convention exists but is scoped to pi-agent-core's own
  `ExecutionEnv`/harness code, `packages/agent/src/harness/types.ts:6-25`).
- Events: exactly 10 types, confirmed 1:1 against the README — `agent_start`, `agent_end`,
  `turn_start`, `turn_end`, `message_start`, `message_update` (assistant-only),
  `message_end`, `tool_execution_start`, `tool_execution_update`, `tool_execution_end`.
  Subscribe via `agent.subscribe((event) => ...)`; only `message_update` carries
  provider-level streaming deltas (`assistantMessageEvent`).
- Minimal CLI turn: construct `new Agent({ initialState: { systemPrompt, model, tools } })`,
  `agent.subscribe(...)`, `await agent.prompt(input)`; grow the tool list between turns by
  reassigning `agent.state.tools`.
- `./node` export = root export + `NodeExecutionEnv` only. No Node-specific event/streaming
  API exists or is needed; `Agent.subscribe()` is identical everywhere.
