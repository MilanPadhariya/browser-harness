import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";

// File-backed credential storage, same shape/spirit as pi-coding-agent's own
// auth.json (~/.pi/agent/auth.json — one type-tagged credential per
// provider), so a key entered once doesn't need to live in shell env vars.
// Namespaced separately under ~/.browser-harness since this is a different
// tool from pi-coding-agent, not sharing its store.

const AUTH_DIR = path.join(homedir(), ".browser-harness");
const AUTH_PATH = path.join(AUTH_DIR, "auth.json");

type AuthFile = Record<string, Credential>;

async function readAuthFile(): Promise<AuthFile> {
  if (!existsSync(AUTH_PATH)) return {};
  const raw = await readFile(AUTH_PATH, "utf-8");
  return raw.trim() ? JSON.parse(raw) : {};
}

async function writeAuthFile(data: AuthFile): Promise<void> {
  await mkdir(AUTH_DIR, { recursive: true, mode: 0o700 });
  await writeFile(AUTH_PATH, JSON.stringify(data, null, 2), { encoding: "utf-8", mode: 0o600 });
  await chmod(AUTH_PATH, 0o600);
}

export function createFileCredentialStore(): CredentialStore {
  return {
    async read(providerId) {
      const data = await readAuthFile();
      return data[providerId];
    },
    async list(): Promise<readonly CredentialInfo[]> {
      const data = await readAuthFile();
      return Object.entries(data).map(([providerId, credential]) => ({
        providerId,
        type: credential.type,
      }));
    },
    async modify(providerId, fn) {
      const data = await readAuthFile();
      const next = await fn(data[providerId]);
      if (next === undefined) return data[providerId];
      data[providerId] = next;
      await writeAuthFile(data);
      return next;
    },
    async delete(providerId) {
      const data = await readAuthFile();
      delete data[providerId];
      await writeAuthFile(data);
    },
  };
}

export { AUTH_PATH };
