import { EventEmitter } from "node:events";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ContextMemoryExecutionLog } from "../lib/application-context.ts";
import type { AgentActivity } from "../lib/agent-activity-types.ts";
export type CallStage = { activity?: AgentActivity; id: string; type: string; label: string; startedAt: string; finishedAt?: string; input?: unknown; output?: unknown; payload?: unknown; stdout: string[]; stderr: string[]; error?: string };
export type ApplicationCall = { id: string; application: string; origin: string; receivedAt: string; finishedAt?: string; status: "running" | "success" | "ignored" | "error"; outcome?: "ignored"; headers: Record<string, unknown>; stages: CallStage[]; error?: string };
export class ApplicationLogStore {
  private calls = new Map<string, ApplicationCall>(); private events = new EventEmitter(); private directory: string;
  readonly application: string;
  constructor(applicationDirectory: string, application: string) { this.application = application; this.directory = join(applicationDirectory, "logs", "calls"); }
  async initialize() { await mkdir(this.directory, { recursive: true }); const cutoff = Date.now() - 7 * 86400000; for (const entry of await readdir(this.directory)) { const path = join(this.directory, entry); try { const call = JSON.parse(await readFile(path, "utf8")) as ApplicationCall; if (new Date(call.receivedAt).getTime() < cutoff) await rm(path); else this.calls.set(call.id, call); } catch {} } }
  private writes = new WeakMap<ApplicationCall, Promise<void>>();
  private save(call: ApplicationCall) {
    const write = (this.writes.get(call) ?? Promise.resolve()).then(async () => {
      if (this.calls.get(call.id) !== call) return;
      await mkdir(this.directory, { recursive: true });
      await writeFile(join(this.directory, `${call.id}.json`), JSON.stringify(call), "utf8");
      this.events.emit("event", { type: "call.updated", call });
    }).catch(() => { /* Logging failures are independent of execution. */ });
    this.writes.set(call, write);
    return write;
  }
  start(payload: unknown, headers: Record<string, unknown>) { const call: ApplicationCall = { id: randomUUID(), application: this.application, origin: String(headers["x-forwarded-for"] ?? headers.origin ?? headers.host ?? "unknown"), receivedAt: new Date().toISOString(), status: "running", headers, stages: [{ id: randomUUID(), type: "request", label: "Request", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), payload, stdout: [], stderr: [] }] }; this.calls.set(call.id, call); void this.save(call); return call; }
  stage(call: ApplicationCall, type: string, label: string, input: unknown) { const stage: CallStage = { id: randomUUID(), type, label, startedAt: new Date().toISOString(), input, stdout: [], stderr: [] }; call.stages.push(stage); void this.save(call); return stage; }
  complete(call: ApplicationCall, stage: CallStage, output: unknown) { stage.output = output; stage.finishedAt = new Date().toISOString(); void this.save(call); }
  annotate(call: ApplicationCall, stage: CallStage, output: unknown) { stage.output = output; void this.save(call); }
  fail(call: ApplicationCall, stage: CallStage | undefined, error: unknown) { const message = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error); if (stage) { stage.error = message; stage.finishedAt = new Date().toISOString(); } call.error = message; call.status = "error"; call.finishedAt = new Date().toISOString(); void this.save(call); }
  finish(call: ApplicationCall, output: unknown) { call.status = "success"; call.finishedAt = new Date().toISOString(); const stage = this.stage(call, "final-response", "Final response", output); this.complete(call, stage, output); }
  ignore(call: ApplicationCall, identityKey: string, reason: "identity_miss" | "identity_mapping_none" = "identity_miss") { const mappingIgnore = reason === "identity_mapping_none", output = { status: "ignored", reason, identityKey }; call.status = "success"; call.outcome = "ignored"; call.finishedAt = new Date().toISOString(); const stage = this.stage(call, mappingIgnore ? "identity-ignored" : "identity-miss", mappingIgnore ? "Ignored by identity mapping" : "Identity miss", { identityKey, reason }); this.complete(call, stage, output); return output; }
  recordContextMemory(input: { profile: string; identityKey: string; sessionId: string; execution: ContextMemoryExecutionLog }) {
    const { execution } = input;
    const stage: CallStage = {
      id: randomUUID(),
      type: "context-memory",
      label: `Context Memory: ${execution.handler}`,
      startedAt: execution.startedAt,
      finishedAt: new Date(new Date(execution.startedAt).getTime() + execution.durationMs).toISOString(),
      input: { profile: input.profile, identityKey: input.identityKey, sessionId: input.sessionId, handler: execution.handler },
      output: { injected: execution.status === "success" && execution.outputCharacters > 0, outputCharacters: execution.outputCharacters },
      stdout: execution.stdout,
      stderr: execution.stderr,
      ...(execution.error ? { error: execution.error } : {}),
    };
    const call: ApplicationCall = {
      id: randomUUID(), application: this.application, origin: "Pi Console session", receivedAt: execution.startedAt,
      finishedAt: stage.finishedAt, status: execution.status === "success" ? "success" : "error", headers: {}, stages: [stage], ...(execution.error ? { error: execution.error } : {}),
    };
    this.calls.set(call.id, call); void this.save(call);
  }
  list() { return [...this.calls.values()].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)); }
  listSummaries(limit = 100, start?: Date, end?: Date) {
    return this.list().filter((call) => {
      const receivedAt = new Date(call.receivedAt);
      return (!start || receivedAt >= start) && (!end || receivedAt <= end);
    }).slice(0, limit).map((call) => ({
      id: call.id, application: call.application, origin: call.origin, receivedAt: call.receivedAt, finishedAt: call.finishedAt, status: call.status, error: call.error,
      stages: call.stages.map((stage) => ({ id: stage.id, type: stage.type, label: stage.label, startedAt: stage.startedAt, finishedAt: stage.finishedAt, error: stage.error, completed: Boolean(stage.finishedAt) })),
    }));
  }
  get(id: string) { return this.calls.get(id); }
  async clear() { this.calls.clear(); await rm(this.directory, { recursive: true, force: true }); await mkdir(this.directory, { recursive: true }); this.events.emit("event", { type: "logs.cleared" }); }
  on(listener: (event: unknown) => void) { this.events.on("event", listener); return () => this.events.off("event", listener); }
}
