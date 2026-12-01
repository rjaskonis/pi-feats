import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { piCommand } from "./pi-command.ts";

const services = [
  { id: "api", name: "API", file: "api-server.state.json" },
  { id: "pulse", name: "Pulse", file: "pulse-tick.state.json" },
  { id: "console", name: "Console", file: "pi-console-webui.state.json" },
] as const;
type Service = typeof services[number];
type State = { pid: number; host?: string; port?: number };
type Action = "status" | "start" | "stop" | "restart";
type Operation = "start" | "stop";
export type ServiceRow = [name: string, status: string, details: string];

async function serviceState(directory: string, service: Service): Promise<State | undefined> {
  let raw: string;
  try { raw = await readFile(join(directory, service.file), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Could not read ${service.file}.`);
  }
  let value;
  try { value = JSON.parse(raw); } catch { /* Invalid state is reported below. */ }
  if (!Number.isSafeInteger(value?.pid) || value.pid < 2) throw new Error(`Invalid PID in ${service.file}.`);
  return value;
}

async function processAlive(pid: number): Promise<boolean> {
  try { process.kill(pid, 0); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code !== "EPERM") throw error;
  }
  // A container's PID 1 may leave an exited daemon in the process table.
  if (process.platform === "linux") {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    if (stat && /^(?:Z|X) /.test(stat.slice(stat.lastIndexOf(")") + 2))) return false;
  }
  return true;
}

const exec = promisify(execFile);

async function runService(service: Service, operation: Operation): Promise<void> {
  const pi = piCommand();
  try {
    const child = exec(pi.command, [...pi.args, service.id, operation, "--tui-mode", "regular"], { timeout: 180_000 });
    child.child.stdin?.end();
    await child;
  } catch (error) {
    const result = error as NodeJS.ErrnoException & { signal?: string; killed?: boolean };
    if (result.killed) throw new Error(`pi ${service.id} ${operation} timed out.`);
    throw new Error(`pi ${service.id} ${operation} exited with ${result.signal ?? result.code ?? "an error"}. Check the service log.`);
  }
}

export const servicesUsage = "Usage: pi services status | start | stop | restart";
export const servicesProfileError = "Services belong to the default Pi runtime. Run pi services from the default terminal without a profile.";

export async function manageServices(args: string[], options: {
  agentDir: string;
  pulseDir?: string;
  invoke?: (service: Service, operation: Operation) => Promise<void>;
  alive?: (pid: number) => Promise<boolean>;
  waitMs?: number;
}): Promise<{ action: Action; rows: ServiceRow[]; failed: boolean }> {
  const action = (args[0] ?? "status") as Action;
  if (args.length > 1 || !["status", "start", "stop", "restart"].includes(action)) throw new Error(servicesUsage);
  const invoke = options.invoke ?? runService;
  const alive = options.alive ?? processAlive;
  const state = (service: Service) => serviceState(service.id === "pulse" ? options.pulseDir ?? options.agentDir : options.agentDir, service);
  const failures = new Map<Service, string>();
  const waiting = async (check: () => Promise<boolean>, message: string) => {
    const deadline = Date.now() + (options.waitMs ?? 10_000);
    do {
      if (await check()) return;
      if (Date.now() >= deadline) break;
      await sleep(Math.min(100, deadline - Date.now()));
    } while (true);
    throw new Error(message);
  };
  const perform = async (service: Service, operation: Operation) => {
    try {
      const current = await state(service);
      if (operation === "stop") {
        if (!current || !await alive(current.pid)) return;
        await invoke(service, operation);
        await waiting(async () => !await alive(current.pid), `PID ${current.pid} did not stop.`);
      } else {
        if (current && await alive(current.pid)) return;
        await invoke(service, operation);
        await waiting(async () => {
          const next = await state(service);
          return !!next && await alive(next.pid);
        }, "No running process was recorded. Check the service log.");
      }
    } catch (error) {
      failures.set(service, `${operation}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (action === "stop" || action === "restart") {
    for (const service of [...services].reverse()) await perform(service, "stop");
  }
  if (action === "start" || action === "restart") {
    for (const service of services) if (!failures.has(service)) await perform(service, "start");
  }
  const rows = await Promise.all(services.map(async (service): Promise<ServiceRow> => {
    const failure = failures.get(service);
    try {
      const current = await state(service);
      const running = !!current && await alive(current.pid);
      const expected = action === "status" || running === (action !== "stop");
      const host = typeof current?.host === "string" && /^[a-z0-9.:%_-]+$/i.test(current.host) ? current.host : undefined;
      const port = Number.isInteger(current?.port) && current!.port! >= 1 && current!.port! <= 65535 ? current!.port : undefined;
      const endpoint = running && host && port ? ` · http://${host.includes(":") ? `[${host}]` : host}:${port}` : "";
      if (!expected && !failure) failures.set(service, "Unexpected final process state.");
      const details = running ? `PID ${current.pid}${endpoint}` : current ? `Previous PID ${current.pid} is not running` : "No process recorded";
      const reason = failures.get(service);
      return [service.name, reason ? (running ? "failed (up)" : "failed") : running ? "running" : "stopped", reason ?? details];
    } catch (error) {
      const reason = failure ?? (error instanceof Error ? error.message : String(error));
      failures.set(service, reason);
      return [service.name, "unknown", reason];
    }
  }));
  return { action, rows, failed: failures.size > 0 };
}
