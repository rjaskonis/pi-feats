import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { unzipSync } from "fflate";
import { WebSocket } from "ws";
import { browserAction } from "../extensions/pi-agent-browse/actions.ts";
import { extensionOrigin, registerBrowserRoutes } from "../extensions/pi-agent-browse/routes.ts";

const chromium = process.env.PI_BROWSE_TEST_CHROMIUM;
const pause = () => new Promise(resolve => setTimeout(resolve, 100));
async function wait<T>(read: () => Promise<T> | T, predicate: (value: T) => boolean, label: string, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let latest: T | undefined;
  while (Date.now() < deadline) {
    latest = await read();
    if (predicate(latest)) return latest;
    await pause();
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(latest)}`);
}

// Uses an isolated Chrome profile and only loopback fixtures, including the WSS hostnames.
test("one Chrome installation pairs local and WSS destinations and switches without codes", { skip: !chromium, timeout: 95000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-chrome-connections-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const extension = join(dir, "extension");
  const files = unzipSync(await readFile(new URL("../assets/browser-downloads/pi-agent-browse-extension.zip", import.meta.url)));
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(extension, name);
    await mkdir(dirname(path), { recursive: true });
    if (!name.endsWith("/")) await writeFile(path, bytes);
  }
  const keyPath = join(dir, "key.pem"), certPath = join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=pi-a.test", "-addext", "subjectAltName=DNS:pi-a.test,DNS:pi-b.test", "-keyout", keyPath, "-out", certPath], { stdio: "ignore" });
  const key = await readFile(keyPath), cert = await readFile(certPath);
  const certHash = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ format: "der", type: "spki" })).digest("base64");
  async function fixture(name: string, transport: "standalone" | "loopback" | "wss") {
    const local = transport === "standalone";
    const secure = transport === "wss";
    const reservation = createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address() as { port: number };
    const endpoint = `${secure ? `wss://${name}` : "ws://127.0.0.1"}:${port}${local ? "/extension" : "/api/browser/connect"}`;
    const setup = async (app: ReturnType<typeof Fastify>) => {
      t.after(() => app.close());
      await app.register(websocket);
      const broker = await registerBrowserRoutes(app, {
        available: true, local, loopback: transport === "loopback", endpoint: local ? undefined : endpoint, port,
        file: join(dir, `${name}.json`), guard: () => true, validateProfile: async () => undefined,
      });
      await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
      await app.listen({ host: "127.0.0.1", port });
      return { endpoint, broker };
    };
    return setup(secure ? Fastify({ https: { key, cert } }) as unknown as ReturnType<typeof Fastify> : Fastify());
  }
  const local = await fixture("relay", "standalone");
  const console = await fixture("console", "loopback");
  const a = await fixture("pi-a.test", "wss");
  const b = await fixture("pi-b.test", "wss");
  const chromeProfile = join(dir, "chrome");
  const portFile = join(chromeProfile, "DevToolsActivePort");
  let proc: ChildProcess | undefined;
  let socket: WebSocket | undefined;
  const stop = async () => {
    socket?.terminate(); socket = undefined;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, "exit");
      proc.kill();
      await exited;
    }
    proc = undefined;
    await rm(portFile, { force: true });
  };
  // Register cleanup after fixtures so the Chrome sockets are removed before assertions on teardown.
  async function start() {
    proc = spawn(chromium!, ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--no-proxy-server", "--remote-debugging-port=0", `--user-data-dir=${chromeProfile}`, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--host-resolver-rules=MAP pi-a.test 127.0.0.1, MAP pi-b.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost", `--ignore-certificate-errors-spki-list=${certHash}`, "about:blank"], { stdio: "ignore" });
    const port = await wait(() => readFile(portFile, "utf8").then(s => s.split("\n")[0]).catch(() => ""), Boolean, "Chrome DevTools");
    const tab = await fetch(`http://127.0.0.1:${port}/json/new?${extensionOrigin}/settings.html`, { method: "PUT" }).then(r => r.json()) as { webSocketDebuggerUrl: string };
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await once(socket, "open");
    await wait(() => evaluate<boolean>("!!globalThis.chrome?.runtime?.id && !!document.querySelector('#add')").catch(() => false), Boolean, "extension page");
  }
  let next = 0;
  async function cdp<T>(method: string, params: object): Promise<T> {
    const client = socket!;
    const id = ++next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Chrome evaluation timed out")), 23000);
      const handle = (raw: Buffer) => {
        const reply = JSON.parse(raw.toString());
        if (reply.id !== id) return;
        if (reply.error || reply.result.exceptionDetails) return finish(new Error(reply.result?.exceptionDetails?.exception?.description ?? reply.error?.message));
        finish(undefined, reply.result);
      };
      function finish(error?: Error, result?: T) {
        clearTimeout(timer); client.off("message", handle);
        if (error) reject(error); else resolve(result as T);
      }
      client.on("message", handle);
      client.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate<T>(expression: string): Promise<T> {
    const { result } = await cdp<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return result.value;
  }
  const readUI = () => evaluate<string>("document.body.innerText");
  const show = (label: string) => wait(readUI, text => text.includes(label), label);
  const click = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const connected = (fixture: typeof a, profile: string) => fixture.broker.status(profile).browsers.some(browser => browser.connected);
  async function add(fixture: typeof a, profile: string, name: string, code?: string) {
    const entered = code ?? (await fixture.broker.pair(profile)).code;
    await click("#add");
    await evaluate(`(() => {
      document.querySelector('#address').value = ${JSON.stringify(fixture.endpoint.replace("ws://127.0.0.1:", "ws://localhost:"))};
      document.querySelector('#pair-code').value = ${JSON.stringify(entered)};
      document.querySelector('#name').value = ${JSON.stringify(name)};
      document.querySelector('#submit').click();
    })()`);
  }
  const activeUI = (name: string) => wait(() => evaluate<string>("document.querySelector('#active-entry')?.innerText ?? ''"), text => text.includes(name) && text.includes("Connected"), `${name} connected in the UI`);
  const activate = (name: string) => evaluate(`Array.from(document.querySelectorAll('#entries li')).find(row => row.querySelector('strong').textContent === ${JSON.stringify(name)}).querySelector('button').click()`);
  try {
    await start();
    await show("Connect your first Pi");
    await add(local, "default", "Local relay");
    await activeUI("Local relay");
    assert.ok(connected(local, "default"));
    await add(console, "default", "Console on this computer");
    await activeUI("Console on this computer");
    assert.ok(connected(console, "default"));
    assert.equal(connected(local, "default"), false);
    await add(a, "support", "Support A");
    await activeUI("Support A");
    assert.ok(connected(a, "support"));
    assert.equal(connected(console, "default"), false);
    const owned = await browserAction(a.broker, "support", { action: "navigate", url: console.endpoint.replace("ws:", "http:").replace("/api/browser/connect", "/fixture") }) as { tabId: number };
    await add(a, "default", "Default A");
    await activeUI("Default A");
    assert.ok(connected(a, "default"));
    assert.equal(connected(a, "support"), false);
    await assert.rejects(browserAction(a.broker, "default", { action: "snapshot", tabId: owned.tabId }), /not owned/);
    await add(b, "default", "Server B");
    await activeUI("Server B");
    const screenshotPath = process.env.PI_BROWSE_TEST_SCREENSHOT;
    const capture = async (suffix: string) => {
      if (!screenshotPath) return;
      const { data } = await cdp<{ data: string }>("Page.captureScreenshot", { format: "png" });
      await writeFile(suffix ? `${screenshotPath.replace(/\.png$/, "")}-${suffix}.png` : screenshotPath, Buffer.from(data, "base64"));
    };
    await cdp("Emulation.setDeviceMetricsOverride", { width: 840, height: 720, mobile: false, deviceScaleFactor: 1 });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    const background = () => evaluate("getComputedStyle(document.body).backgroundColor");
    assert.equal(await background(), "rgb(248, 250, 252)");
    await capture("");
    await click("#add");
    assert.equal(await evaluate("document.querySelector('#address').placeholder"), "wss://pi.example.com/api/browser/connect");
    await capture("add");
    await click("#cancel");
    await click("#preferences");
    await show("Browser preferences");
    assert.equal(await background(), "rgb(248, 250, 252)");
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.settings .card')).backgroundColor"), "rgb(255, 255, 255)");
    await capture("preferences");
    await evaluate("location.href = chrome.runtime.getURL('settings.html')");
    await activeUI("Server B");
    assert.ok(connected(b, "default"));
    assert.equal(connected(a, "default"), false);
    await activate("Support A");
    await wait(() => connected(a, "support"), Boolean, "reactivated Support A");
    assert.equal(connected(b, "default"), false);
    await stop();
    await start();
    await show("Connected");
    assert.ok(connected(a, "support"));
    assert.equal(connected(b, "default"), false);
    await evaluate("location.href = chrome.runtime.getURL('popup.html')");
    await show("Manage connections");
    await activeUI("Support A");
    await activate("Server B");
    await wait(() => connected(b, "default"), Boolean, "reactivated Server B in popup");
    assert.equal(connected(a, "support"), false);
    await evaluate("location.href = chrome.runtime.getURL('settings.html')");
    await show("Connected");
    const stale = (await a.broker.pair("unused")).code;
    await a.broker.pair("unused");
    await add(a, "unused", "Invalid pairing", stale);
    await show("Pairing was refused");
    assert.equal(connected(b, "default"), false);
    assert.equal(connected(a, "unused"), false);
    assert.ok((await readUI()).includes("SAVED CONNECTIONS"));
    await click("#cancel");
    await activate("Local relay");
    await activeUI("Local relay");
    await evaluate("Array.from(document.querySelectorAll('#active-entry button')).find(button => button.textContent === 'Disconnect').click()");
    await wait(() => connected(local, "default"), value => !value, "local relay disconnected");
    await stop();
    await start();
    await show("SAVED CONNECTIONS");
    assert.equal(connected(local, "default"), false);
    assert.equal(await evaluate("document.querySelector('#active').hidden"), true);
    await evaluate(`(async () => {
      const key = 'piBrowseConnectionsV1';
      const saved = (await chrome.storage.local.get(key))[key].entries.find(entry => entry.name === 'Support A');
      const address = new URL(saved.endpoint).host;
      await chrome.storage.local.set({agentRelayProfile: {id: saved.id}, agentRelayAddress: address, agentRelayTokens: {[address]: saved.token}});
      await chrome.storage.local.remove(key);
    })()`);
    await stop();
    await start();
    await activeUI(new URL(a.endpoint).host);
    assert.ok(connected(a, "support"));
  } catch (error) {
    const ui = await readUI().catch(() => "Unavailable");
    const diagnostics = await evaluate<{ text: string }>("chrome.runtime.sendMessage({action:'agents.diagnostics'})").catch(() => undefined);
    throw new Error(`${String(error)}\n${ui}\n${diagnostics?.text ?? ""}`);
  } finally { await stop(); }
});
