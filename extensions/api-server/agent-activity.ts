import type { AgentActivity, AgentActivityEvent, AgentActivitySink } from "../lib/agent-activity-types.ts";

const limit = 128;
const label = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 160 ? value : undefined;

/** One bounded collector per request, never per worker or session. */
export class AgentActivityCapture {
  private value?: AgentActivity;
  private readonly running = new Map<string, { item: Extract<AgentActivityEvent, { kind: "tool" }>; started: number }>();
  private closed = false;

  private add(item: AgentActivityEvent): boolean {
    const value = this.value ??= { events: [], truncated: false };
    if (value.events.length >= limit) { value.truncated = true; return false; }
    value.events.push(item);
    return true;
  }

  readonly record: AgentActivitySink = (event) => {
    if (this.closed || !event || typeof event !== "object") return;
    const at = new Date().toISOString();
    if (event.type === "activity_truncated") {
      (this.value ??= { events: [], truncated: false }).truncated = true;
    } else if (event.type === "agent_start" || event.type === "skills_available") {
      const value = this.value ??= { events: [], truncated: false };
      if (Array.isArray(event.names)) {
        const names = [...new Set(event.names.slice(0, limit).map(label).filter((name): name is string => !!name))];
        value.availableSkills = names;
        if (event.names.length > limit || event.truncated === true) value.truncated = true;
      }
    } else if (event.type === "client_yield") {
      for (const { item } of this.running.values()) item.status = "continuing";
    } else if (event.type === "tool_execution_start") {
      const id = label(event.toolCallId), name = label(event.toolName), parentId = label(event.parentToolCallId), startedIn = label(event.startedIn);
      if (!id || !name || this.running.has(id)) return;
      const item = { kind: "tool", id, name, at, ...(parentId ? { parentId } : {}), ...(startedIn ? { startedIn } : {}), status: "running" } as const;
      if (this.add(item)) this.running.set(id, { item, started: performance.now() });
    } else if (event.type === "tool_execution_end") {
      const id = label(event.toolCallId), entry = id && this.running.get(id);
      if (!id || !entry) return;
      this.running.delete(id);
      entry.item.status = event.isError === true ? "failed" : "completed";
      entry.item.durationMs = Math.round(performance.now() - entry.started);
      const skill = label(event.skillRead);
      if (skill && entry.item.status === "completed") this.add({ kind: "skill-read", at, name: skill, toolCallId: id });
    } else if (event.type === "client_tool_requested" || event.type === "client_tool_result") {
      const id = label(event.toolCallId), name = label(event.toolName), requestedIn = label(event.requestedIn);
      if (!id || !name) return;
      this.add({ kind: "client-tool", id, name, at, status: event.type === "client_tool_requested" ? "requested" : "result-received", ...(requestedIn ? { requestedIn } : {}), ...(event.failed === true ? { failed: true } : {}) });
    }
  };

  finish() {
    this.closed = true;
    for (const { item, started } of this.running.values()) {
      if (item.status === "running") item.status = "interrupted";
      item.durationMs = Math.round(performance.now() - started);
    }
    this.running.clear();
    return this.value;
  }
}
