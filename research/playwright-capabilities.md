# Research: Playwright headed-browser capabilities for snapshot-first driving

Wayfinder ticket: browser-harness#4 (child of #1)

**Question:** Confirm Playwright's actual capabilities against PRD requirements: a11y-tree
snapshot API with stable refs (`browser_snapshot`), persistent browser context/profile per
project (cookies/localStorage reuse), and hooks for console messages, network
requests/responses (4xx/5xx), and uncaught page errors. Output: which Playwright APIs map to
each PRD requirement (BR-6, Tier-1 signals, `browser_snapshot`), and any gaps that need a
workaround.

Sources are primary: playwright.dev API docs and the microsoft/playwright GitHub repo
(playwright-mcp's implementation now lives inside the main monorepo).

---

## 1. Accessibility snapshot with stable refs

**Verdict: yes, but the ref-based, action-ready version is not the public API — it's an
internal method (`_snapshotForAI`) that the Playwright MCP server (`@playwright/mcp`) calls.**
The public, documented API (`page.ariaSnapshot()` / `locator.ariaSnapshot()`) gives you the
tree but not the stable refs.

**What's public:**
- `page.ariaSnapshot()` and `locator.ariaSnapshot()` return a YAML representation of the
  accessibility tree — roles, accessible names, values, and text content — scoped to the whole
  page or a locator. This is documented at
  [playwright.dev/docs/aria-snapshots](https://playwright.dev/docs/aria-snapshots) and is
  primarily framed as a testing/assertion feature (`toMatchAriaSnapshot()`), not an
  automation-ref mechanism. The docs do not describe element refs as part of this output.
- A 2026-era addition adds a `box` option to `ariaSnapshot()` that appends bounding-box
  coordinates (`[box=x,y,width,height]`) to each node — spatially-grounded output aimed at
  AI/visual-grounding use cases (per web search of Playwright's own changelog commentary; not
  independently re-verified against the docs page directly, flagged as secondary-source).

**What playwright-mcp actually uses:** `browser_snapshot` is described in the playwright-mcp
README as capturing "accessibility snapshot of the current page, this is better than
screenshot," and its `target` parameter is "exact target element reference from the page
snapshot, or a unique element selector" — confirming refs are first-class and meant to be
passed back into subsequent tool calls (analogous to our `browser_click(ref)`). The underlying
mechanism is an **internal, underscore-prefixed API, `_snapshotForAI`**, confirmed via two
GitHub issues on the main Playwright repo:
- [microsoft/playwright#36850](https://github.com/microsoft/playwright/issues/36850) — a
  feature request for a `viewportOnly` option on `_snapshotForAI`, explicitly stating refs
  "should have the same `ref=123`" across viewport vs. full-page snapshots, i.e. refs are
  meant to be stable identifiers, not re-derived per call. It also confirms `_snapshotForAI`
  "returns a complete snapshot of the entire page" and is "used in playwright-mcp."
- [microsoft/playwright#37204](https://github.com/microsoft/playwright/issues/37204) — a bug
  report against `snapshotForAI` behavior around `aria-hidden` elements, further confirming
  it's a real, actively-maintained internal code path (not a one-off script).
- [microsoft/playwright#35650](https://github.com/microsoft/playwright/issues/35650) — a
  request to let `ref` attributes be ignored during `toMatchAriaSnapshot()` matching, since
  "since 1.52" the ref attributes leak into the YAML output even when using the public
  snapshot APIs for assertions — corroborating that refs were added to the aria-snapshot
  machinery starting Playwright 1.52 and are visible in the same YAML format.

The playwright-mcp source itself has moved: the `microsoft/playwright-mcp` GitHub repo's
`src/` now only contains a README pointing to
`microsoft/playwright` → `packages/playwright-core/src/tools/mcp`
(https://github.com/microsoft/playwright/tree/main/packages/playwright-core/src/tools/mcp) as
the canonical source location as of this research. I was not able to pull the exact
`tab.ts`/`ariaRef`-resolution code (GitHub's code view/raw endpoints didn't yield content
through the fetch tool available to this research), so the ref-resolution mechanism (e.g. how
`browser_click(ref)` turns a ref back into a live locator) is confirmed **by API contract and
issue-tracker discussion, not by reading the resolver code directly**. This is a residual gap —
worth a follow-up source read before we build our own resolver, but the external contract
(stable refs from a snapshot, passed into action calls, invalidated on page mutation) is
corroborated by multiple independent GitHub issues plus the README's parameter docs.

**Mapping to our `browser_snapshot()` tool:** the PRD's `browser_snapshot() → compacted a11y
tree with refs` is exactly what `_snapshotForAI` already does for playwright-mcp. Two options
for us: (a) call the same internal, underscore-prefixed method Playwright ships (risk: it's
explicitly unstable/private API, could change or be removed without a deprecation cycle), or
(b) build our own ref-tracking layer on top of the *public* `page.ariaSnapshot()` /
`locator.ariaSnapshot()` output — walk the returned tree, assign our own stable IDs per node,
and resolve those IDs back to elements ourselves (e.g. via `page.locator()` built from the
accessible-name/role path, or by tagging elements with a `data-*` attribute via
`page.evaluate()` at snapshot time). Option (b) is more work but doesn't depend on Playwright's
private internals — **recommended path**, flagged as a design decision for the build phase.

---

## 2. Persistent profile per project

**Verdict: confirmed — `browserType.launchPersistentContext(userDataDir, options)` persists
cookies and localStorage to disk across separate process runs, with one hard constraint: only
one process may hold a given `userDataDir` at a time.**

From [playwright.dev/docs/api/class-browsertype](https://playwright.dev/docs/api/class-browsertype)
(`launchPersistentContext`):
- "Launches browser that uses persistent storage located at `userDataDir` and returns the only
  context. Closing this context will automatically close the browser."
- `userDataDir`: "Path to a User Data Directory, which stores browser session data like
  cookies and local storage. Pass an empty string to create a temporary directory." — this is
  disk-backed, not in-memory, so it survives process exit and a later relaunch against the same
  path picks the state back up. This directly satisfies BR-6 ("Authenticated session state
  (cookies, localStorage) is persisted per-project and reused across runs").
- **Concurrency caveat**: "browsers do not allow launching multiple instances with the same
  User Data Directory" — confirms the PRD's stated caveat. Practically: our harness can't run
  two verification processes against the same project's profile dir simultaneously; if Mode A
  (subagent) and Mode B (desktop) both want to drive the same project's browser, they need to
  either share one running browser process (e.g. via CDP attach) or serialize access to the
  profile dir.
- **Don't point at a real Chrome profile**: the docs separately warn that "automating the
  default Chrome user profile is not supported" and using it "may prevent Playwright from
  properly starting the browser" — reinforcing that we should mint a dedicated `userDataDir`
  per project (e.g. under our own app-data directory), never the user's actual Chrome profile.
- `headless` defaults to `true` on `launchPersistentContext`, same option as `launch()` — see
  §4.

**Alternative worth flagging:** [playwright.dev/docs/auth](https://playwright.dev/docs/auth)
documents `browserContext.storageState({ path })` / the `storageState` launch option as a
second, file-based persistence mechanism — explicitly stated to cover "cookies, local storage
and IndexedDB based authentication," with a called-out limitation that **sessionStorage is not
captured automatically** (needs a manual `addInitScript` workaround if a target app relies on
sessionStorage for auth). `storageState` is the pattern Playwright's own test runner uses for
auth reuse across parallel test workers; `launchPersistentContext` is the pattern for a single
long-lived, single-owner profile (closer to "a real Chrome profile persisted across app
launches," which is what BR-6 and the "persistent profile per project" framing in the PRD
architecture diagram actually want). We should use `launchPersistentContext` as primary and
keep `storageState` export/import in mind as a portable snapshot/backup mechanism (e.g. to
seed a fresh profile dir without asking the human to log in again).

---

## 3. Console / network / error hooks

**Verdict: all four PRD-relevant events exist and are documented; each gives enough structured
data to build Tier-1 signals without LLM interpretation.**

| Event | Source | What you get |
|---|---|---|
| `page.on('console')` | [class-consolemessage](https://playwright.dev/docs/api/class-consolemessage) | `ConsoleMessage` with `.text()` (string), `.type()` (`log`\|`debug`\|`info`\|`error`\|`warning`\|`trace`\|... — enumerated set), `.location()` (URL + line + column of the call site), `.args()` (JSHandle[] for inspecting logged objects), `.page()` (owning Page or null), `.timestamp()` (ms since epoch, added v1.59). This is enough to filter for `type() === 'error'`/`'warning'` deterministically. |
| `page.on('response')` | [class-response](https://playwright.dev/docs/api/class-response) | `Response` with `.status()` (numeric code), `.statusText()`, `.url()`, `.headers()`/`.allHeaders()`, and `.ok()` ("status in the range 200-299"). 4xx/5xx detection is `!response.ok()` or `status() >= 400`. |
| `page.on('requestfailed')` | [class-request](https://playwright.dev/docs/api/class-request) | Fires for network-level failures (DNS, connection refused, aborted) as an alternative to `'response'`/`'requestfinished'`. `request.failure()` returns `{ errorText }`, e.g. `'net::ERR_FAILED'` — returns `null` unless the request actually failed via this event. Docs' own example: `page.on('requestfailed', request => console.log(request.url() + ' ' + request.failure().errorText))`. |
| `page.on('pageerror')` | referenced from [class-page](https://playwright.dev/docs/api/class-page) (`page.pageErrors()` — "Returns up to (currently) 200 last page errors from this page") and corroborated by web-search-derived third-party examples | Fires on uncaught exceptions in the page; callback receives an `Error`-like object (`.message`, presumably `.stack` — I could not load the dedicated `page-event-page-error` doc section directly, so the exact property surface is confirmed only indirectly via `pageErrors()`'s cross-reference and third-party guides, not quoted from the primary doc paragraph itself. Flagged as needing a second look, not a blocker.). |
| `browserContext.on('weberror')` | [class-weberror](https://playwright.dev/docs/api/class-weberror) | Context-level alternative/complement to `pageerror`: fires for unhandled exceptions across *all* pages in a context. `webError.error()` returns the `Error`; `webError.location()` gives `{ url, line, column }` (0-based); `webError.page()` gives the owning `Page` or `null`. Docs' example: `context.on('weberror', webError => console.log('Uncaught exception: "' + webError.error() + '"'))`. Because it's context-scoped, `weberror` is arguably the better hook for us since our harness tracks a whole persistent context, not a single page — worth using instead of (or alongside) `page.on('pageerror')`. |

All four map cleanly onto the PRD's Tier-1 list ("Console errors, warnings, unhandled promise
rejections," "Network: 4xx/5xx, requests that never fired," "Uncaught exceptions during
interaction"). Unhandled *promise* rejections specifically: Playwright docs don't call this out
as a distinct event separate from `pageerror`/`weberror` — browsers surface unhandled promise
rejections as uncaught exceptions through the same channel, so no separate hook is needed, but
there is a documented **cross-browser inconsistency**: a linked bug report
([microsoft/playwright#14165](https://github.com/microsoft/playwright/issues/14165), found via
web search, not independently reloaded) states unhandled promise rejections do not reach
`pageerror` on Firefox, while Chromium/WebKit work correctly. Since our harness is
Chromium-only per the architecture diagram, this is not a blocker, just worth remembering if
Firefox is ever added.

---

## 4. Headed mode & action highlighting

**Headed launch: confirmed trivial — `headless: false`.**
From [playwright.dev/docs/api/class-browsertype](https://playwright.dev/docs/api/class-browsertype)
(`launch()`/`launchPersistentContext()` share the option): "Whether to run browser in headless
mode... Defaults to `true`." Setting it to `false` runs a normal, visible browser window. No
further ceremony — satisfies BR-1 directly.

**Action highlighting (BR-4): partially built-in, but explicitly marked "don't ship this."**
`locator.highlight()` exists and does what BR-4 wants — draws a highlight around the matched
element(s), with a customizable `style` option (example from docs:
`locator.highlight({ style: 'outline: 2px dashed red' })`). **However, the official docs
explicitly warn it off for anything but local debugging**: "Highlight the corresponding
element(s) on the screen. Useful for debugging, don't commit the code that uses
`locator.highlight()`." It also returns a `Disposable`, reinforcing it's meant to be a
scoped, throwaway dev-time call, not a persisted production UX affordance.

**Gap:** BR-4 wants highlighting as a permanent, shipped product behavior (so the human watching
the desktop shell can follow the agent's actions), not a debugging convenience the docs tell you
to strip out. Treat `locator.highlight()` as a *reference implementation to study* (it's
presumably just a CDP overlay draw), but plan to **build our own overlay** — inject a small
bit of custom JS (via `page.evaluate()` or `page.addInitScript()`) that draws a positioned
`div`/outline over the target element's bounding box (obtainable via
`locator.boundingBox()`), styled and timed the way we want, and cleaned up after the action.
This is a small, well-understood workaround, not a blocker.

---

## 5. Other gaps vs. the PRD (BR-1–BR-6, Tier-1)

- **BR-2/BR-3 (human takes control, agent requests it back without breaking the session):**
  not directly evaluated in this pass — Playwright's model is "one script drives one browser
  process," it has no first-class notion of a "control lease" being handed to a human and back.
  This will likely need to be built entirely in our harness (e.g. by simply *not issuing
  actions* while a `browser_request_human` lease is out, per the PRD's §6.6 plan), since
  Playwright itself doesn't try to arbitrate between human and script input on the same page —
  it just automates. Confirmed as a gap requiring a harness-level workaround, not a Playwright
  API gap per se (there's nothing to bridge; we simply pause our own automation calls).
- **BR-5 (pause/step/resume):** same story — this is an orchestration-layer concern in our own
  agent loop, not something Playwright's API needs to expose. No gap found, just noting it's
  entirely on us.
- **`browser_snapshot`'s underlying mechanism is a private API** (`_snapshotForAI`), as noted
  in §1 — the single biggest technical risk/gap. If we lean on it directly we inherit an
  unversioned internal surface; if we roll our own on top of public `ariaSnapshot()`, we take on
  the engineering cost of ref-tracking ourselves. Recommend the latter, but this should be a
  named build-phase decision, not silently assumed.
- **Unhandled promise rejection / `pageerror` Firefox gap** (§3) — irrelevant for Chromium-only
  v1, note for the record.
- **`sessionStorage` not captured by `storageState`** (§2) — irrelevant if we standardize on
  `launchPersistentContext` (which persists everything the browser itself persists, including
  sessionStorage's underlying mechanism to the extent Chromium does — sessionStorage is
  normally tab-lifetime-scoped by spec, not disk-persisted by any browser, so this is a
  browser-platform limitation, not a Playwright one; noted for completeness only).
- **Direct source read of playwright-mcp's ref-resolution code was not completed** — the
  fetch tool available for this research could not retrieve raw file contents or GitHub's code
  view for `packages/playwright-core/src/tools/mcp` in the main monorepo (redirects/auth walls
  on `raw.githubusercontent.com` and GitHub code search). The claims in §1 about ref stability
  and the `_snapshotForAI` call are corroborated by multiple GitHub issues describing its
  contract and by the playwright-mcp README's parameter docs, but not by reading the resolver
  implementation line-by-line. Flag this as a follow-up if we want full certainty before
  building our own resolver — a local `git clone` of `microsoft/playwright` and a direct file
  read would close this gap in minutes.

---

## Summary: PRD requirement → Playwright API map

| PRD item | Playwright API | Status |
|---|---|---|
| `browser_snapshot()` (a11y tree, stable refs) | `_snapshotForAI` (private, used by playwright-mcp) or `page.ariaSnapshot()`/`locator.ariaSnapshot()` (public, no refs) | Confirmed capability exists; ref-stable version is private API — build-phase decision needed |
| BR-6, persistent profile per project | `browserType.launchPersistentContext(userDataDir, opts)` | Confirmed, disk-backed, survives process restarts; one process per dir at a time |
| Tier-1: console errors/warnings | `page.on('console')` → `ConsoleMessage.type()`/`.text()`/`.location()` | Confirmed |
| Tier-1: network 4xx/5xx | `page.on('response')` → `Response.status()`/`.ok()` | Confirmed |
| Tier-1: requests that never fired / hang | `page.on('requestfailed')` → `Request.failure().errorText` | Confirmed |
| Tier-1: uncaught exceptions | `page.on('pageerror')` and/or `browserContext.on('weberror')` → `Error`/`webError.error()` | Confirmed (context-level `weberror` recommended over page-level `pageerror`) |
| BR-1, headed by default | `headless: false` on `launch()`/`launchPersistentContext()` | Confirmed, trivial |
| BR-4, visually indicate agent actions | `locator.highlight()` | Exists but docs say never ship it — build custom overlay via `page.evaluate()` + `locator.boundingBox()` |
| BR-2/BR-3, human/agent control handoff | none — harness-level orchestration | Gap, expected, addressed in PRD §6.6 design |
