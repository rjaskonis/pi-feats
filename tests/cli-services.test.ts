import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { manageServices } from "../extensions/lib/cli-services.ts";

const files = { api: "api-server.state.json", pulse: "pulse-tick.state.json", console: "pi-console-webui.state.json" } as const;

async function fixture(t: import("node:test").TestContext) {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-services-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const living = new Set<number>();
  const calls: string[] = [];
  const put = async (id: keyof typeof files, pid: number, fields: object = {}) => {
    living.add(pid);
    await writeFile(join(agentDir, files[id]), JSON.stringify({ ...fields, pid }));
  };
  const initial = { api: 11, pulse: 12, console: 13 };
  const options: Parameters<typeof manageServices>[1] = {
    agentDir, waitMs: 0, alive: async pid => living.has(pid),
    invoke: async ({ id }, operation) => {
      calls.push(`${operation} ${id}`);
      if (operation === "start") await put(id, initial[id] + 10);
      else { living.delete(initial[id]); await unlink(join(agentDir, files[id])); }
    },
  };
  return { options, put, living, calls, initial };
}

test("status is read-only and reports running, stale and unreadable state independently", async t => {
  const { options, put, living, calls } = await fixture(t);
  assert.deepEqual((await manageServices([], options)).rows.map(row => row[1]), ["stopped", "stopped", "stopped"]);
  assert.deepEqual(await readdir(options.agentDir), []);
  await put("api", 11, { host: "::1", port: 8767 });
  await put("pulse", 12);
  living.delete(12);
  await writeFile(join(options.agentDir, files.console), '{"pid":-1}');
  const result = await manageServices(["status"], options);
  assert.deepEqual(result.rows, [
    ["API", "running", "PID 11 · http://[::1]:8767"],
    ["Pulse", "stopped", "Previous PID 12 is not running"],
    ["Console", "unknown", `Invalid PID in ${files.console}.`],
  ]);
  assert.equal(result.failed, true);
  assert.deepEqual(calls, []);
});

test("restart stops in reverse order, then starts in forward order and reports the new PIDs", async t => {
  const { options, put, initial, calls } = await fixture(t);
  for (const id of Object.keys(initial) as (keyof typeof initial)[]) await put(id, initial[id]);
  const result = await manageServices(["restart"], options);
  assert.deepEqual(calls, ["stop console", "stop pulse", "stop api", "start api", "start pulse", "start console"]);
  assert.deepEqual(result.rows.map(row => row.slice(1)), [["running", "PID 21"], ["running", "PID 22"], ["running", "PID 23"]]);
  assert.equal(result.failed, false);
});

test("failed stops block only their own start; start and stop are idempotent", async t => {
  const { options, put, initial, calls } = await fixture(t);
  await put("pulse", initial.pulse);
  const invoke = options.invoke!;
  options.invoke = async (service, operation) => {
    if (service.id === "pulse" && operation === "stop") { calls.push("stop pulse"); return; }
    if (service.id === "api" && operation === "start") { calls.push("start api"); throw new Error("failed to launch"); }
    await invoke(service, operation);
  };
  const result = await manageServices(["restart"], options);
  assert.equal(result.failed, true);
  assert.deepEqual(calls, ["stop pulse", "start api", "start console"]);
  assert.deepEqual(result.rows.map(row => row[1]), ["failed", "failed (up)", "running"]);
  calls.length = 0;
  await manageServices(["start"], options);
  assert.deepEqual(calls, ["start api"]);
  calls.length = 0;
  await assert.rejects(manageServices(["restart", "anything"], options), /Usage:/);
  assert.deepEqual(calls, []);
});
