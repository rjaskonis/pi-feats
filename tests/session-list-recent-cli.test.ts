import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const cli = process.env.PI_OPENAI_TEST_CLI;
const run = promisify(execFile);

test("Pi CLI uses the selected profile's model for recent summaries and never appends a transcript", { skip: !cli, timeout: 60_000 }, async (t) => {
  const cache = join(homedir(), ".cache");
  await mkdir(cache, { recursive: true });
  const root = await mkdtemp(join(cache, "pi-session-summaries-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const calls: Array<{ model: string; messages: { content: unknown }[]; tools?: unknown[] }> = [];
  const provider = createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(404).end(); return; }
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    calls.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const frame = (delta: Record<string, unknown>, finish_reason: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.end(frame({ role: "assistant", content: "Reviewed the budget." }, null) + frame({}, "stop") + "data: [DONE]\n\n");
  });
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
  t.after(() => new Promise<void>((done) => provider.close(() => done())));
  const port = (provider.address() as { port: number }).port;
  const named = join(root, "profiles", "support");
  const extensions = [resolve("extensions/profiles.ts"), resolve("extensions/cli-resources.ts")];
  const now = Date.now();
  const paths: Array<[string, string]> = [];
  const profiles = [[root, "default-fixture"], [named, "support-fixture"]];
  await writeFile(join(root, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "fixture-key", api: "openai-completions", models: profiles.map(([, id]) => ({ id, name: id })) } } }));
  for (const [dir, model] of profiles) {
    const sessionDir = dir === root ? join(dir, "sessions", "workspace") : join(dir, "sessions");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: model, ...(dir === root ? { extensions } : { sandbox: process.env.PI_OPENAI_TEST_NONO === "1" }) }));
    const entries = [
      { type: "session", version: 3, id: model, cwd: dir, timestamp: new Date(now - 172_800_000).toISOString() },
      { type: "message", id: "first", parentId: null, timestamp: new Date(now).toISOString(), message: { role: "user", content: `Budget for ${model}`, timestamp: now } },
    ];
    const path = join(sessionDir, `${model}.jsonl`), original = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    await writeFile(path, original);
    paths.push([path, original]);
  }
  const env = { HOME: homedir(), PATH: process.env.PATH, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: root, PI_PROFILE_ROOT: root };
  const invoke = (args: string[]) => run(cli!, args, { cwd: root, env, timeout: 15_000 });

  await invoke(["sessions", "list"]);
  assert.equal(calls.length, 0);
  for (const [prefix, model] of [[[], "default-fixture"], [["profile", "support"], "support-fixture"]] as const) {
    const { stdout } = await invoke([...prefix, "sessions", "list", "last"]);
    assert.match(stdout, /^SESSIONS · LAST 24 HOURS/m);
    assert.match(stdout, /CONTEXT/);
    assert.match(stdout, /Reviewed the budget\./);
    assert.match(stdout, new RegExp(model));
    const last = calls.at(-1)!;
    assert.equal(last.model, model);
    assert.match(JSON.stringify(last.messages), new RegExp(`Budget for ${model}`));
    assert.ok(!last.tools?.length);
  }
  assert.equal(calls.length, 2);
  for (const [path, original] of paths) assert.equal(await readFile(path, "utf8"), original);
  for (const dir of [root, named]) {
    const files = await readdir(join(dir, "sessions"), { recursive: true });
    assert.equal(files.filter((file) => file.endsWith(".jsonl")).length, 1);
  }
});
