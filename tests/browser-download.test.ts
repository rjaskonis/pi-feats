import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { browserApiOrigin, browserPublicOrigin } from "../extensions/api-server/browser-extension-archive.ts";
import { registerBrowserDownload } from "../extensions/api-server/browser-download.ts";

const request = { method: "GET" as const, url: "/api/browser/pi-agent-browse-extension.zip" };
const metadata = { method: "GET" as const, url: "/api/browser/download-status" };

test("only the unchanged ZIP download is public; metadata requires authorization", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-browser-download-"));
  const archive = join(directory, "extension.zip");
  const zip = Buffer.from(zipSync({ "manifest.json": strToU8('{"name":"Pi Agent Browse"}') }));
  const app = Fastify();
  t.after(async () => { await app.close(); await rm(directory, { force: true, recursive: true }); });
  registerBrowserDownload(app, (incoming, reply) => {
    if (incoming.headers.authorization === "Bearer test-token") return true;
    void reply.code(401).send();
    return false;
  }, { source: pathToFileURL(archive), publicBaseUrl: "https://pi.example.test" });
  const headers = { authorization: "Bearer test-token" };
  assert.equal((await app.inject(request)).statusCode, 404);
  assert.equal((await app.inject(metadata)).statusCode, 401);
  assert.equal((await app.inject({ ...metadata, headers })).json().available, false);
  await writeFile(archive, zip);
  const response = await app.inject(request);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "application/zip");
  assert.equal(response.headers["content-disposition"], 'attachment; filename="pi-agent-browse-extension.zip"');
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.rawPayload, zip);
  assert.deepEqual((await app.inject({ ...metadata, headers })).json(), { available: true, url: `https://pi.example.test${request.url}` });
});

test("standalone, loopback and both public domains serve the same universal ZIP", async (t) => {
  const download = async (relayOrigin?: URL) => {
    const app = Fastify();
    t.after(() => app.close());
    registerBrowserDownload(app, () => true, { relayOrigin });
    const response = await app.inject(request);
    assert.equal(response.statusCode, 200);
    assert.deepEqual((await app.inject(metadata)).json(), { available: true, url: relayOrigin?.protocol === "https:" ? `${relayOrigin.origin}${request.url}` : request.url });
    return response.rawPayload;
  };
  const standalone = await download();
  const destinations = ["http://localhost:3030", "https://pi-a.example.test", "https://pi-b.example.test:8443"];
  for (const origin of destinations) assert.deepEqual(await download(browserApiOrigin(origin, 8767)), standalone);
  const files = unzipSync(standalone);
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  assert.equal(manifest.name, "Pi Agent Browse");
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'self' ws:\/\/127\.0\.0\.1:\* wss:/);
  assert.ok(files["popup.html"]);
  assert.ok(files.LICENSE);
  const scripts = Object.entries(files).filter(([name]) => name.endsWith(".js")).map(([, bytes]) => strFromU8(bytes)).join("\n");
  assert.doesNotMatch(scripts, /pi-agent-browse\.invalid|pi-[ab]\.example\.test/);
});

test("browser API still constrains loopback and public WebSocket configuration", () => {
  const loopback = browserApiOrigin("http://localhost:3030", 8767);
  assert.equal(loopback?.origin, "http://127.0.0.1:8767");
  assert.equal(browserApiOrigin(undefined, 8767)?.origin, loopback?.origin);
  assert.equal(browserApiOrigin("http://127.0.0.1:3030", 8767)?.origin, loopback?.origin);
  assert.equal(browserApiOrigin("http://pi.example.test:3030", 8767), undefined);
  assert.equal(browserApiOrigin("https://pi.example.test:8443", 8767)?.origin, "https://pi.example.test:8443");
  for (const invalid of ["http://pi.example.test", "https://localhost", "https://user:pass@pi.example.test/", "https://pi.example.test/?code=1234"]) {
    assert.throws(() => browserPublicOrigin(invalid), /public HTTPS origin/);
  }
});
