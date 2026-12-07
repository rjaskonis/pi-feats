import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

test("Pulse context settings default to enabled and update only the selected profile", { timeout: 20_000 }, async (t) => {
  const { startApiServer } = await createJiti(import.meta.url).import<typeof import("../extensions/api-server/server.ts")>("../extensions/api-server/server.ts");
  const root = await mkdtemp(join(tmpdir(), "pi-pulse-settings-"));
  let api: Awaited<ReturnType<typeof startApiServer>> | undefined;
  t.after(async () => { await api?.close(); await rm(root, { recursive: true, force: true }); });
  const profile = join(root, "profiles", "fixture");
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "settings.json"), JSON.stringify({ sandbox: false, pulseContext: { otherSetting: "preserved" } }));
  await writeFile(join(root, "api-server.json"), JSON.stringify({ host: "127.0.0.1", port: 0, apiToken: "fixture-token" }));
  const server = api = await startApiServer({ agentDir: root, cwd: root });
  const request = (payload?: { enabled: unknown }, name = "fixture", authorized = true) => server.inject({
    method: payload ? "PUT" : "GET",
    url: `/api/profiles/${name}/settings/pulse-context`,
    headers: authorized ? { authorization: "Bearer fixture-token" } : {},
    payload,
  });
  assert.equal((await request({ enabled: false }, "fixture", false)).statusCode, 401);
  assert.equal((await request({ enabled: "false" })).statusCode, 400);
  assert.deepEqual((await request()).json(), { enabled: true });
  assert.deepEqual((await request({ enabled: false })).json(), { enabled: false });
  assert.deepEqual((await request()).json(), { enabled: false });
  assert.deepEqual((await request(undefined, "default")).json(), { enabled: true });
  const stored = JSON.parse(await readFile(join(profile, "settings.json"), "utf8"));
  assert.equal(stored.sandbox, false);
  assert.deepEqual(stored.pulseContext, { otherSetting: "preserved", enabled: false });
  assert.deepEqual((await request({ enabled: true })).json(), { enabled: true });
});
