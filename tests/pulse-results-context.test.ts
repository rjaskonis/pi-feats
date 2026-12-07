import assert from "node:assert/strict";
import test from "node:test";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadPulseResultsContext, queryPulseResults } from "../extensions/pulse/results-context.ts";
import { PulseStore } from "../extensions/pulse/store.ts";

test("the optional Pulse tool does not break worker initialization if its schema package is missing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-pulse-no-schema-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const modulePath = join(root, "results-context.ts");
  await copyFile(new URL("../extensions/pulse/results-context.ts", import.meta.url), modulePath);
  const isolated = await import(modulePath) as typeof import("../extensions/pulse/results-context.ts");
  assert.equal(await isolated.loadPulseResultsContext(root, root, "support"), undefined);
});

test("injects only the latest finished run per Pulse and provides profile-scoped historical lookup by default", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-pulse-context-"));
  const agentDir = join(root, "profiles", "support"), path = join(root, "pulse.db");
  const store = new PulseStore(path);
  try {
    await mkdir(agentDir, { recursive: true });
    const create = (name: string, profile: string) => store.create({ name, description: "Fixture", schedule: "0 0 * * *", prompt: "Fixture", profile, thread_session_id: "" });
    create("support-report", "support");
    const [old] = store.claimDue("2099-01-01T00:00:00.000Z");
    store.complete(old.pulse, old.runId, "HISTORICAL_REPORT");
    const [recent] = store.claimDue("2099-01-02T00:00:00.000Z");
    store.fail(recent.pulse, recent.runId, "LATEST_REPORT_ERROR");
    const [running] = store.claimDue("2099-01-03T00:00:00.000Z");
    assert.ok(running);
    create("private-report", "neighbor");
    const [neighbor] = store.claimDue("2099-01-04T00:00:00.000Z");
    store.complete(neighbor.pulse, neighbor.runId, "NEIGHBOR_SECRET");
    store.setEnabled("private-report", false, "neighbor");
    for (let i = 0; i < 21; i++) {
      create(`other-pulse-${i}`, "support");
      const [other] = store.claimDue("2099-01-05T00:00:00.000Z");
      store.complete(other.pulse, other.runId, "ok");
      store.setEnabled(`other-pulse-${i}`, false, "support");
    }
    // Assert the latest run selection independently of the automatic excerpt cap.
    const latest = await queryPulseResults(path, "support", { name: "SUPPORT-REPORT", limit: 10, excerpt: 100, latestPerPulse: true });
    assert.deepEqual(latest.map(({ status, excerpt }) => [status, excerpt]), [["error", "LATEST_REPORT_ERROR"]]);

    const hooks = new Map<string, (event: any) => any>();
    let tool: { execute(id: string, params: { name?: string; offset?: number }): Promise<{ details: { runs: Array<{ runId: string; excerpt: string }>; nextOffset: number | null } }> } | undefined;
    const factory = await loadPulseResultsContext(root, agentDir, "support");
    assert.ok(factory);
    await factory({ on(event: string, hook: (value: any) => any) { hooks.set(event, hook); }, registerTool(value: typeof tool) { tool = value; } } as unknown as ExtensionAPI);
    assert.ok(tool);
    const messages = [{ role: "system", content: "Original system" }, { role: "user", content: "What happened to the report?" }];
    const transformed = hooks.get("context")!({ messages }).messages;
    assert.equal(messages.length, 2);
    assert.equal(transformed[0], messages[0]);
    assert.equal(transformed[2], messages[1]);
    const snapshot = transformed[1].content;
    assert.ok(snapshot.length <= 3_000);
    assert.match(snapshot, /More Pulse results are available/);
    assert.doesNotMatch(snapshot, /HISTORICAL_REPORT|NEIGHBOR_SECRET/);
    const history = await tool.execute("lookup", { name: "report" });
    assert.deepEqual(new Set(history.details.runs.map(({ excerpt }) => excerpt)), new Set(["LATEST_REPORT_ERROR", "HISTORICAL_REPORT"]));
    const first = await tool.execute("lookup", {});
    assert.equal(first.details.runs.length, 10);
    assert.equal(first.details.nextOffset, 10);
    const second = await tool.execute("lookup", { offset: first.details.nextOffset });
    assert.ok(second.details.runs.every(({ runId }) => !first.details.runs.some((entry) => entry.runId === runId)));
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ pulseContext: { enabled: false } }));
    assert.equal(await loadPulseResultsContext(root, agentDir, "support"), undefined);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("does not create a Pulse database while loading context for a profile with no Pulse history", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-pulse-no-context-"));
  try {
    assert.ok(await loadPulseResultsContext(root, root, "default"));
    await assert.rejects(writeFile(join(root, "pulse.db"), "", { flag: "r+" }), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});
