import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

// Dev-server lifecycle (wayfinder issue #7). Not an agent tool — the CLI
// brackets every Run with these directly, since the target/flow are
// hardcoded for this build (nothing for the agent to decide here).

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const address = server.address();
      if (address && typeof address === "object") {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error("could not determine free port")));
      }
    });
  });
}

async function waitForReady(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${port}/`);
      void res.body?.cancel();
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return false;
}

export interface DevServerHandle {
  port: number;
  url: string;
  logs: () => string;
  stop: () => Promise<void>;
}

export class BootTimeoutError extends Error {
  constructor(public readonly logs: string) {
    super("dev server did not respond within 30s");
    this.name = "BootTimeoutError";
  }
}

export async function devserverStart(cwd: string): Promise<DevServerHandle> {
  const port = await pickFreePort();
  let logBuffer = "";
  const child: ChildProcess = spawn("npx", ["next", "dev", "-p", String(port)], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    logBuffer += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    logBuffer += chunk.toString();
  });

  const ready = await waitForReady(port, 30_000);
  if (!ready) {
    await stopProcess(child);
    throw new BootTimeoutError(logBuffer);
  }

  return {
    port,
    url: `http://localhost:${port}`,
    logs: () => logBuffer,
    stop: () => stopProcess(child),
  };
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const pid = child.pid;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // process may already be gone
  }
  const exited = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!exited) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}
