import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { applicationSessionActivity, partitionPulseSessions } from "../extensions/cli-resources.ts";
import { listSessionMetadata, type ListedSession } from "../extensions/lib/session-list-metadata.ts";
import { recentConversation, recentSessions, recentSessionTable, summarizeRecentSessions } from "../extensions/lib/session-list-recent.ts";
import type { PulseExecutionSession } from "../extensions/pulse/store.ts";

const now = Date.parse("2026-02-02T10:30:00.000Z");
const cutoff = now - 86_400_000;
const iso = (time: number) => new Date(time).toISOString();
function listed(id: string, time: number, pulseOnly = false): ListedSession {
  return { id, cwd: tmpdir(), path: join(tmpdir(), `${id}.jsonl`), firstMessage: "Do not expose raw preview", messageCount: pulseOnly ? 0 : 1, created: new Date(time), modified: new Date(time), conversationActivity: pulseOnly ? undefined : time, pulseOnly };
}

test("rolling window includes the exact cutoff, Pulse activity and Application history for the selected profile", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "session-activity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new DatabaseSync(join(root, "applications.db"));
  db.exec(`CREATE TABLE application_sessions (session_id TEXT, session_type TEXT, application_slug TEXT, session_prefix TEXT, profile TEXT, last_message_at TEXT);`);
  const insert = db.prepare("INSERT INTO application_sessions VALUES (?, ?, 'fixture', 'route', ?, ?)");
  insert.run("stateless-history", "stateless", "support", iso(now - 2));
  insert.run("other-profile", "stateless", "default", iso(now - 1));
  insert.run("resumed", "stateful", "support", iso(now - 3));
  insert.run("inactive", "stateful", "support", null);
  db.close();

  const resumed = listed("resumed", now - 4);
  const pulse = { ...listed("injected-pulse", cutoff - 100, true), pulseActivity: now - 5 };
  const run: PulseExecutionSession = { sessionId: "run", runId: "run-id", pulseId: "pulse-id", pulseName: "Fixture", pulseType: "cron", status: "running", startedAt: iso(now - 6), finishedAt: null };
  const executions = new Map([[run.sessionId, run]]);
  const { normal, pulses } = partitionPulseSessions([listed("future", now + 1), listed("old", cutoff - 1), { ...listed("metadata-only", now), conversationActivity: undefined }, listed("boundary", cutoff), resumed, pulse], executions);
  const result = recentSessions(normal, pulses, executions.values(), applicationSessionActivity(root, "support"), now);
  assert.deepEqual(result.map(({ id }) => id), ["stateless-history", "resumed", "injected-pulse", "run", "boundary"]);
  assert.equal(result[1].transcript, resumed);
  assert.doesNotMatch(recentSessionTable(result, []), /Do not expose raw preview/);
  assert.match(recentSessionTable([], []), /No sessions active in the last 24 hours/);
});

test("extracts the last 20 user and assistant messages from the active branch without changing the file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "session-conversation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const transcript = { ...listed("recent", now), path: join(root, "recent.jsonl") };
  const entries: unknown[] = [{ type: "session", version: 3, id: transcript.id, timestamp: iso(cutoff - 1000), cwd: root }];
  for (let i = 0; i < 23; i++) entries.push({ type: "message", id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp: iso(now), message: { role: i % 2 ? "assistant" : "user", timestamp: now, content: [{ type: "text", text: `Active ${i}` }, { type: "toolCall", arguments: { text: "HIDDEN_ARGS" } }] } });
  entries.push({ type: "message", id: "branch", parentId: "m21", timestamp: iso(now), message: { role: "assistant", timestamp: now, content: "Abandoned branch" } },
    { type: "message", id: "tool", parentId: "m22", timestamp: iso(now), message: { role: "toolResult", content: "HIDDEN_TOOL" } },
    { type: "custom_message", id: "pulse", parentId: "tool", timestamp: iso(now + 100), customType: "pulse", content: "Injected result" });
  const original = entries.map((entry) => JSON.stringify(entry)).join("\n");
  await writeFile(transcript.path, original);
  const messages = await recentConversation(transcript);
  assert.deepEqual(messages.map(({ text }) => text), Array.from({ length: 20 }, (_, i) => `Active ${i + 3}`));
  const [metadata] = await listSessionMetadata(root, root);
  assert.equal(+metadata.modified, now);
  assert.equal(metadata.conversationActivity, now);
  assert.equal(metadata.pulseActivity, now + 100);
  assert.equal(await readFile(transcript.path, "utf8"), original);
});

test("bounds concurrency at four, preserves row order, and isolates request and transcript failures", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "session-summaries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessions = await Promise.all(Array.from({ length: 7 }, async (_, i) => {
    const id = `session-${i}`;
    const transcript = { ...listed(id, now), path: join(root, `${id}.jsonl`) };
    if (i < 6) await writeFile(transcript.path, [{ type: "session", version: 3, id, timestamp: iso(now), cwd: root }, { type: "message", id: "message", parentId: null, timestamp: iso(now), message: { role: "user", content: id, timestamp: now } }].map((entry) => JSON.stringify(entry)).join("\n"));
    return { id, label: "", activity: now, transcript };
  }));
  let active = 0, peak = 0, started = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const summary = await summarizeRecentSessions([...sessions, { id: "no-transcript", label: "", activity: now }], async ([message]) => {
    started++;
    peak = Math.max(peak, ++active);
    if (active === 4) release();
    try {
      await gate;
      if (message.text === "session-1") throw new Error("Provider failure");
      return `Summary for ${message.text}`;
    } finally { active--; }
  }, { timeoutMs: 500 });
  assert.equal(peak, 4);
  assert.equal(started, 6);
  assert.deepEqual(summary, ["Summary for session-0", "Summary unavailable", "Summary for session-2", "Summary for session-3", "Summary for session-4", "Summary for session-5", "Summary unavailable", "No conversation history"]);

  let aborted = false;
  const timedOut = await summarizeRecentSessions(sessions.slice(0, 1), async (_, signal) => new Promise<string>(() => {
    signal.addEventListener("abort", () => { aborted = true; });
  }), { timeoutMs: 10 });
  assert.deepEqual(timedOut, ["Summary unavailable"]);
  assert.ok(aborted);
});
