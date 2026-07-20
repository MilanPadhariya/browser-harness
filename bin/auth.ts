#!/usr/bin/env node
// One-time credential setup: `npm run auth -- openrouter sk-or-...`
// Stores the key at ~/.browser-harness/auth.json (mode 600) so `npm run
// verify` never needs the key in an env var.
import { AUTH_PATH, createFileCredentialStore } from "../src/credential-store.ts";

const [providerId, key] = process.argv.slice(2);

if (!providerId || !key) {
  console.error("Usage: npm run auth -- <provider-id> <api-key>");
  console.error("Example: npm run auth -- openrouter sk-or-v1-...");
  process.exit(1);
}

const store = createFileCredentialStore();
await store.modify(providerId, async () => ({ type: "api_key", key }));
console.log(`Stored credential for '${providerId}' at ${AUTH_PATH}`);
