import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PulseStore, pulseId, type Pulse } from "../extensions/pulse/store.ts";
import pulseExtension, { createPulseSession, executePulse, profileModelArgs, pulseMessage, pulseSessionId } from "../extensions/pulse/index.ts";

async function withStore(run: (path: string, store: PulseStore) => void | Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "pi-pulse-")), path = join(directory, "pulse.db");
  try { await run(path, new PulseStore(path)); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("Pulse creation returns the authoritative session ID and keeps a separate readable name", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pulse-session-id-"));
  try {
    const date = new Date("2026-10-29T19:00:00Z");
    const first = await createPulseSession("support", "heartbeat", directory, directory, date);
    const header = JSON.parse((await readFile(first.file, "utf8")).split("\n")[0]);
    assert.equal(first.id, header.id);
    const reopened = SessionManager.open(first.file, directory, directory);
    assert.equal(reopened.getSessionId(), first.id);
    assert.equal(reopened.getSessionName(), pulseSessionId("heartbeat", date));
    assert.notEqual(first.id, pulseSessionId("heartbeat", date));
    const second = await createPulseSession("support", "heartbeat", directory, directory, date);
    assert.notEqual(first.id, second.id);
    const entries = (await readFile(second.file, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(entries.some((entry) => entry.type === "session_info" && entry.name === "pulse-heartbeat_2026-10-29-19-00-02"));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("resolves the configured model from the pulse profile", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-pulse-model-"));
  try {
    await writeFile(join(directory, "settings.json"), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-5" }));
    await mkdir(join(directory, "profiles", "support"), { recursive: true });
    await writeFile(join(directory, "profiles", "support", "settings.json"), JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-sonnet" }));
    assert.deepEqual(await profileModelArgs("default", directory), ["--provider", "openai", "--model", "gpt-5"]);
    assert.deepEqual(await profileModelArgs("support", directory), ["--provider", "anthropic", "--model", "claude-sonnet"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("names Pulse records and execution sessions with their type and UTC minute", () => {
  const timestamp = new Date("2026-09-18T01:01:59.999Z");
  assert.equal(pulseId("cron", timestamp), "pulse-cron_2026-09-18-01-01");
  assert.equal(pulseId("heartbeat", timestamp), "pulse-heartbeat_2026-09-18-01-01");
  assert.equal(pulseSessionId("cron", timestamp), "pulse-cron_2026-09-18-01-01");
  assert.equal(pulseSessionId("heartbeat", timestamp), "pulse-heartbeat_2026-09-18-01-01");
});

test("appends an internal non-empty completion contract to every Pulse prompt", () => {
  const message = pulseMessage("send-audio", "Send only an audio to WhatsApp.", "Previous result.");
  assert.match(message, /^\[Pulse: send-audio\]\nSend only an audio to WhatsApp\./);
  assert.match(message, /Previous heartbeat state \(private\):\nPrevious result\./);
  assert.match(message, /always return a non-empty final response/);
  assert.match(message, /do not send it to an external recipient/);
});

test("runs schedules from in-memory sessions without a thread and preserves persistent thread handling", async () => {
  await withStore(async (path, store) => {
    const directory = dirname(path);
    const sessions = join(directory, "profiles", "support", "sessions");
    await mkdir(sessions, { recursive: true });
    const oldRoot = process.env.PI_PROFILE_ROOT, oldProfile = process.env.PI_ACTIVE_PROFILE, oldEntry = process.argv[1];
    process.env.PI_PROFILE_ROOT = directory;
    process.env.PI_ACTIVE_PROFILE = "support";
    try {
      // Keep registration from starting a background Tick; claim and run jobs here instead.
      await writeFile(join(directory, "pulse-tick.state.json"), JSON.stringify({ pid: process.pid }));
      const fakeCli = join(directory, "pulse-cli.cjs");
      await writeFile(fakeCli, 'console.log(process.argv.slice(2, 4).join(" "));');
      process.argv[1] = fakeCli;
      type ScheduleTool = { execute(id: string, params: Record<string, string | boolean>, signal: undefined, update: undefined, context: { sessionManager: SessionManager }): Promise<{ content: { text: string }[]; details: Pulse; isError?: boolean }> };
      let tool: ScheduleTool | undefined;
      await pulseExtension({ on() {}, registerTool(value: ScheduleTool) { tool = value; } } as unknown as ExtensionAPI);
      assert.ok(tool);
      const schedule = tool;
      const runAt = new Date(Date.now() + 60_000).toISOString();
      const params = { action: "create", description: "Test Pulse", schedule: `@once:${runAt}`, prompt: "Test task", insertIntoApiSession: false };
      const create = (name: string, sessionManager: SessionManager) => schedule.execute(name, { ...params, name }, undefined, undefined, { sessionManager });

      const stateless = SessionManager.inMemory(directory);
      assert.ok(stateless.getSessionId());
      const detached = await create("stateless-pulse", stateless);
      assert.equal(detached.isError, undefined);
      assert.equal(detached.details.thread_session_id, "");
      assert.match(detached.content[1].text, /execution history/);

      const persistent = SessionManager.create(directory, sessions);
      const file = persistent.getSessionFile();
      assert.ok(file);
      await assert.rejects(readFile(file), { code: "ENOENT" });
      const linked = await create("persistent-pulse", persistent);
      assert.equal(linked.isError, undefined);
      assert.equal(linked.details.thread_session_id, persistent.getSessionId());
      persistent.appendMessage({ role: "user", content: "Schedule a test", timestamp: Date.now() });

      const missing = SessionManager.create(directory, sessions);
      const orphaned = await create("missing-thread-pulse", missing);
      assert.equal(orphaned.details.thread_session_id, missing.getSessionId());

      const owner = "test-tick";
      const claimed = store.claimDue(runAt, owner);
      assert.equal(claimed.length, 3);
      for (const job of claimed) await executePulse(store, job, owner);

      for (const name of ["stateless-pulse", "persistent-pulse"]) {
        const [run] = store.runs("support", name, runAt, runAt);
        assert.equal(run.status, "success");
        assert.ok(run.sessionId);
        assert.equal(run.response, "profile support");
        assert.equal(store.get(name, "support")?.result, "profile support");
      }
      const entries = SessionManager.open(file, sessions, directory).getEntries();
      assert.ok(entries.some((entry) => entry.type === "custom_message" && entry.customType === "pulse" && entry.content === "[Pulse: persistent-pulse]\nprofile support"));
      const [failed] = store.runs("support", "missing-thread-pulse", runAt, runAt);
      assert.equal(failed.status, "error");
      assert.equal(failed.sessionId, null);
      assert.equal(failed.error, `Thread session '${missing.getSessionId()}' was not found for profile 'support'.`);
    } finally {
      if (oldRoot === undefined) delete process.env.PI_PROFILE_ROOT; else process.env.PI_PROFILE_ROOT = oldRoot;
      if (oldProfile === undefined) delete process.env.PI_ACTIVE_PROFILE; else process.env.PI_ACTIVE_PROFILE = oldProfile;
      process.argv[1] = oldEntry;
      store.close();
    }
  });
});

test("records Pulse results in active API sessions by default unless disabled explicitly", async () => {
  await withStore((_path, store) => {
    const pulse = store.create({ name: "api-report", description: "Report", schedule: "0 9 * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    assert.match(pulse.id, /^pulse-cron_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/);
    assert.equal(pulse.insertIntoApiSession, true);
    const updated = store.update("api-report", "support", { name: "renamed-report", description: "Report", schedule: "0 9 * * *", prompt: "Run", thread_session_id: "session", insertIntoApiSession: false });
    assert.equal(updated.name, "renamed-report");
    assert.equal(updated.insertIntoApiSession, false);
    assert.equal(store.get("api-report", "support"), undefined);
    assert.equal(store.get("renamed-report", "support")?.id, pulse.id);
  });
});

test("claims a due pulse once until its execution completes", async () => {
  await withStore((path, store) => {
    const pulse = store.create({ name: "daily-report", description: "Report", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    const db = new DatabaseSync(path);
    db.prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);

    const first = store.claimDue("2026-01-01T00:00:00.000Z");
    assert.equal(first.length, 1);
    assert.equal(store.claimDue("2026-01-01T00:00:01.000Z").length, 0);
    assert.equal(new PulseStore(path).claimDue("2026-01-01T00:00:01.000Z").length, 0);

    store.complete(first[0].pulse, first[0].runId, "done");
    assert.equal(store.runs("support", "daily-report", "2019-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z")[0].status, "success");
  });
});

test("claims different due Pulses independently while keeping each Pulse exclusive", async () => {
  await withStore((path, store) => {
    const first = store.create({ name: "first-report", description: "First", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    const second = store.create({ name: "second-report", description: "Second", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    const db = new DatabaseSync(path);
    for (const pulse of [first, second]) db.prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);

    const claimed = store.claimDue("2026-01-01T00:00:00.000Z", "tick-a");
    assert.equal(claimed.length, 2);
    assert.deepEqual(new Set(claimed.map((item) => item.pulse.name)), new Set(["first-report", "second-report"]));
    assert.equal(store.claimDue("2026-01-01T00:00:01.000Z", "tick-b").length, 0);
  });
});

test("database rejects a second active run even from a legacy writer", async () => {
  await withStore((path, store) => {
    const pulse = store.create({ name: "exclusive-report", description: "Report", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    new DatabaseSync(path).prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);
    store.claimDue("2026-01-01T00:00:00.000Z", "tick-a");
    assert.throws(() => new DatabaseSync(path).prepare("INSERT INTO pulse_runs (id, pulse_id, session_id, started_at, finished_at, status, response, error) VALUES (?, ?, NULL, ?, NULL, 'running', NULL, NULL)").run("legacy-duplicate", pulse.id, "2026-01-01T00:00:01.000Z"), /UNIQUE constraint failed/);
  });
});

test("only the claiming tick can finish an active run", async () => {
  await withStore((path, store) => {
    const pulse = store.create({ name: "owned-report", description: "Report", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    new DatabaseSync(path).prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);
    const [claimed] = store.claimDue("2026-01-01T00:00:00.000Z", "tick-a");
    store.complete(claimed.pulse, claimed.runId, "stale", undefined, "tick-b");
    assert.equal(store.runs("support", "owned-report", "2019-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z")[0].status, "running");
    store.complete(claimed.pulse, claimed.runId, "done", undefined, "tick-a");
    assert.equal(store.runs("support", "owned-report", "2019-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z")[0].status, "success");
  });
});

test("only one tick daemon can hold the SQLite lease", async () => {
  await withStore((_path, store) => {
    assert.equal(store.claimTickLease("tick-a"), true);
    assert.equal(new PulseStore(_path).claimTickLease("tick-b"), false);
    store.releaseTickLease("tick-a");
    assert.equal(new PulseStore(_path).claimTickLease("tick-b"), true);
  });
});

test("operator recovery releases expired claims without allowing automatic duplicate work", async () => {
  await withStore((path, store) => {
    const pulse = store.create({ name: "stale-report", description: "Report", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    new DatabaseSync(path).prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);
    const [claimed] = store.claimDue("2026-01-01T00:00:00.000Z", "tick-a", 1);
    assert.equal(store.expiredClaims("support", "2026-01-01T00:01:00.000Z"), 1);
    assert.equal(store.claimDue("2026-01-01T00:01:00.000Z", "tick-b").length, 0);
    assert.equal(store.recoverExpiredClaims("support", "2026-01-01T00:01:00.000Z"), 1);
    assert.equal(store.runs("support", "stale-report", "2019-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z")[0].status, "error");
    assert.equal(store.due("2030-01-01T00:00:00.000Z").length, 1);
    void claimed;
  });
});

test("releases a claimed pulse after an execution failure", async () => {
  await withStore((path, store) => {
    const pulse = store.create({ name: "retry-report", description: "Report", schedule: "* * * * *", prompt: "Run", profile: "support", thread_session_id: "session" });
    new DatabaseSync(path).prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);
    const [claimed] = store.claimDue("2026-01-01T00:00:00.000Z");
    store.fail(claimed.pulse, claimed.runId, "child failed");
    assert.equal(store.due("2030-01-01T00:00:00.000Z").length, 1);
  });
});

test("an operator can finalize only an active Pulse run", async () => {
  await withStore((path, store) => {
    const pulse = store.create({ name: "manual-report", description: "Report", schedule: "@once:2030-01-01T00:00:00Z", prompt: "Run", profile: "support", thread_session_id: "session" });
    new DatabaseSync(path).prepare("UPDATE pulse_control SET next_run_at=? WHERE pulse_id=?").run("2020-01-01T00:00:00.000Z", pulse.id);
    const [claimed] = store.claimDue("2026-01-01T00:00:00.000Z", "tick-a");
    const run = store.finalizeRunning("manual-report", "support", claimed.runId, "success");
    assert.equal(run.status, "success");
    assert.equal(run.response, "Manually finalized as successful.");
    assert.equal(store.get("manual-report", "support")?.lastRunAt, run.finishedAt);
    assert.throws(() => store.finalizeRunning("manual-report", "support", claimed.runId, "error"), /not running/);
  });
});
