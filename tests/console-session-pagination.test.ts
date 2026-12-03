import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

test("Console session pages are bounded, searchable and scoped to the profile", { timeout: 15_000 }, async (t) => {
  const { startApiServer } = await createJiti(import.meta.url).import<typeof import("../extensions/api-server/server.ts")>("../extensions/api-server/server.ts");
  const root = await mkdtemp(join(tmpdir(), "pi-chat-pages-"));
  let api: Awaited<ReturnType<typeof startApiServer>> | undefined;
  t.after(async () => {
    await api?.close();
    await rm(root, { recursive: true, force: true });
  });
  const profile = join(root, "profiles", "fixture");
  const sessions = join(profile, "sessions");
  await mkdir(sessions, { recursive: true });
  await writeFile(join(profile, "settings.json"), "{}");
  await writeFile(join(root, "api-server.json"), JSON.stringify({ host: "127.0.0.1", port: 0, apiToken: "fixture-token" }));
  const timestamp = "2026-01-02T03:04:05.000Z";
  const ids = Array.from({ length: 23 }, (_, i) => `chat-${String(i).padStart(2, "0")}`);
  const writeSession = (id: string, entries: unknown[]) => writeFile(join(sessions, `${id}.jsonl`), [
    { type: "session", version: 3, id, cwd: profile, timestamp }, ...entries,
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  await Promise.all(ids.map((id) => writeSession(id, [{
    type: "message", id: "user", parentId: null, timestamp,
    message: { role: "user", content: id === ids.at(-1) ? "Find my archived notes" : "Hello", timestamp: Date.parse(timestamp) },
  }])));
  await writeSession("a-pulse", [{ type: "custom_message", id: "pulse", parentId: null, timestamp, customType: "pulse", content: "Pulse result" }]);
  const otherProfile = join(root, "profiles", "other");
  await mkdir(join(otherProfile, "sessions"), { recursive: true });
  await writeFile(join(otherProfile, "settings.json"), "{}");
  await writeFile(join(otherProfile, "sessions", "a-other.jsonl"), JSON.stringify({ type: "session", version: 3, id: "a-other", cwd: otherProfile, timestamp }) + "\n");

  const server = api = await startApiServer({ agentDir: root, cwd: root });
  const request = (path: string, query = {}) => server.inject({
    method: "GET", url: `/api/profiles/fixture/sessions${path}`, query, headers: { authorization: "Bearer fixture-token" },
  });
  const page = async (query: Record<string, string> = {}, path = "") => {
    const response = await request(path, query);
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const pageIds = (value: { sessions: Array<{ id: string }> }) => value.sessions.map(({ id }) => id);
  const first = await page({ limit: "10" });
  assert.deepEqual(pageIds(first), ids.slice(0, 10));
  assert.equal(first.sessions[0].messageCount, 1);
  assert.equal(first.sessions[0].createdAt, timestamp);
  const legacy = await page();
  assert.deepEqual(pageIds(legacy).filter((id) => id !== "a-pulse").sort(), ids);
  assert.equal("nextCursor" in legacy, false);

  // A deleted cursor row does not shift the boundary or skip the next session.
  await rm(join(sessions, `${ids[9]}.jsonl`));
  const second = await page({ limit: "10", cursor: first.nextCursor });
  assert.deepEqual(pageIds(second), ids.slice(10, 20));
  const last = await page({ limit: "10", cursor: second.nextCursor });
  assert.deepEqual(pageIds(last), ids.slice(20));
  assert.equal(last.nextCursor, null);

  const search = await page({ limit: "10", q: "  ARCHIVED notes  " });
  assert.deepEqual(pageIds(search), ids.slice(-1));
  assert.equal(search.nextCursor, null);
  assert.equal((await page({ limit: "16" }, `/${ids.at(-1)}`)).session.preview, "Find my archived notes");
  const withPulse = await page({ limit: "1", includePulseSessions: "true" });
  assert.equal(withPulse.sessions[0].id, "a-pulse");
  assert.equal(withPulse.sessions[0].kind, "pulse-only");
  assert.equal((await request("", { cursor: "invalid" })).statusCode, 400);
  assert.equal((await request("", { limit: "101" })).statusCode, 400);
});
