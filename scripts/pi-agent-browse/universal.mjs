import { readFileSync } from 'node:fs';

// Apply the managed-connection overlay to the pinned upstream transport.
export function universal({ read, write, replace }) {
  const install = (name, destination) => write(destination, readFileSync(new URL(`./overlay/${name}`, import.meta.url), 'utf8'));
  install('endpoint.ts', 'src/shared/pi-endpoint.ts');
  install('connections.ts', 'src/shared/pi-connections.ts');
  install('connections-page.ts', 'src/status/pi-connections-page.ts');
  install('connections.css', 'src/status/pi-connections.css');
  install('console-theme.css', 'src/status/pi-console-theme.css');
  install('preferences-theme.css', 'src/status/pi-preferences-theme.css');
  write('preferences.html', read('settings.html').replace('Settings · browse', 'Preferences · Pi Agent Browse'));
  const preferences = 'src/status/settings.tsx';
  replace(preferences, 'import { RelayForm } from "./relay-form"\n', '');
  replace(preferences, 'import { applyColorScheme, Brand', 'import { Brand');
  replace(preferences, 'import "./settings.css"', 'import "./settings.css"\nimport "./pi-preferences-theme.css"');
  replace(preferences, 'applyColorScheme()', 'document.documentElement.dataset.colorScheme = "light"');
  replace(preferences, 'chrome.runtime.getURL("onboarding.html")}>\n            Setup guide', 'chrome.runtime.getURL("settings.html")}>\n            Connections');
  replace(preferences, 'relay address, pairing code, diagnostics', 'tab cleanup and diagnostics');
  const oldPreferences = read(preferences);
  const header = oldPreferences.indexOf('        <header class="card-head"');
  const headerEnd = oldPreferences.indexOf('        </header>', header);
  const advanced = oldPreferences.indexOf('            <Show when={state()}>', oldPreferences.indexOf('<div class="advanced-body">'));
  const advancedEnd = oldPreferences.indexOf('              <Button\n                variant="neutral"', advanced);
  if ([header, headerEnd, advanced, advancedEnd].some(value => value < 0)) throw new Error('Unexpected preferences markup');
  write(preferences, oldPreferences.slice(0, header) + '        <header class="card-head"><h1>Browser preferences</h1></header>' + oldPreferences.slice(headerEnd + '        </header>'.length, advanced) + '            <div class="actions">\n' + oldPreferences.slice(advancedEnd));
  replace('src/status/ui.tsx', '>browse</span>', '>Pi Agent Browse</span>');
  install('connections.html', 'settings.html');
  write('popup.html', read('settings.html').replace('<body>', '<body class="compact">'));
  replace('vite.config.ts', '        settings: fileURLToPath', '        popup: fileURLToPath(new URL("./popup.html", import.meta.url)),\n        preferences: fileURLToPath(new URL("./preferences.html", import.meta.url)),\n        settings: fileURLToPath');

  const worker = 'src/background/agent-relay.ts';
  const handshake = 'src/background/agent-relay/handshake.ts';
  replace(worker, 'export function createAgentRelay(', 'import type { Destination } from "../shared/pi-connections"\n\nexport function createAgentRelay(');
  replace(worker, '  let socket: WebSocket | undefined', `  let socket: WebSocket | undefined
  let destination: Destination | undefined
  const inFlight = new Set<Promise<void>>()
  let confirmation: ReturnType<typeof setTimeout> | undefined`);
  replace(worker, '    relayTabs,\n    currentSocket: () => socket,\n    hostPort:', `    relayTabs,
    currentSocket: () => socket,
    managedId: () => destination?.id,
    managedCredential: () => destination?.token ? { kind: "token", token: destination.token }
      : destination?.code ? { kind: "code", code: destination.code, source: "entered" } : undefined,
    managedToken: (current, token) => {
      if (current === socket && destination) {
        destination.token = token
        delete destination.code
      }
    },
    hostPort:`);
  replace(worker, `      setStatus(skew ? "incompatible" : "connected")
      // Only the newest connection gets this far (verify checks socket === current).
      handshake.settle(generation)
      // Clicks that waited for the relay go now that it can take them.
      void flushPending()`, `      if (skew) setStatus("incompatible")
      else confirmation = setTimeout(() => {
        if (socket === current && status !== "connected") current.close(4006, "Pi did not confirm registration")
      }, CONNECT_TIMEOUT)`);
  replace(worker, '      browser = info.browser', `      browser = info.browser
      if (browser && status === "connecting") {
        clearTimeout(confirmation)
        setStatus("connected")
        void flushPending()
      }`);
  const source = read(worker);
  const begin = source.indexOf('    // An unpacked build\'s pairing file');
  const end = source.indexOf('    const mine = ++generation', begin);
  if (begin < 0 || end < 0) throw new Error('Unexpected upstream relay start');
  write(worker, source.slice(0, begin) + `    if (!destination) { setStatus("unpaired"); return }
    const url = destination.endpoint
    const endpoint = new URL(url)
    host = endpoint.hostname
    port = Number(endpoint.port || (endpoint.protocol === "wss:" ? "443" : "80"))
    automatic = false
    setStatus("connecting")
` + source.slice(end));
  replace(worker, 'params: { protocolVersion: extensionProtocolVersion, ...(presenceOnly ? { unpaired: true } : {}) },', 'params: { protocolVersion: extensionProtocolVersion },');
  replace(worker, `      if (presenceOnly) {
        setTimeout(() => {
          if (current.readyState === WebSocket.OPEN) current.close(1000, "Presence sent")
        }, CONNECT_TIMEOUT)
        return
      }
`, '');
  replace(worker, `      if (presenceOnly || typeof event.data !== "string") return
      if (handshake.trusted.has(current)) void commands.handle(current, event.data)
      else`, `      if (socket !== current || typeof event.data !== "string") return
      if (handshake.trusted.has(current)) {
        const work = commands.handle(current, event.data)
        inFlight.add(work)
        void work.then(() => inFlight.delete(work), () => inFlight.delete(work))
      } else`);
  replace(worker, '      connectedAt = undefined\n      clearInterval(keepalive)', '      connectedAt = undefined\n      clearTimeout(confirmation)\n      clearInterval(keepalive)');
  replace(worker, '      // Only a refusal (4006) during pairing counts; a relay that wasn\'t there yet gets the same try next time.\n      handshake.onCloseRefusal(current, event.code)\n', '');
  replace(worker, '      } else if (presenceOnly) setStatus("unpaired")\n      else if', '      } else if');
  replace(worker, `      // One rate-limited scan may find a relay that moved to a fallback port (cli/src/relay/port.ts).
      const missed = presenceOnly ? () => undefined : () => schedule(quiet && openedAt === undefined, openedAt !== undefined)
      if (discovery.afterClose({ trusted: handshake.trusted.has(current), deliberate: isDeliberateClose(event.code, event.reason), code: event.code }, missed))
        return
      if (!presenceOnly) schedule(quiet && openedAt === undefined, openedAt !== undefined)`, `      if (destination?.token && status !== "untrusted" && status !== "incompatible" && status !== "conflict")
        schedule(quiet && openedAt === undefined, openedAt !== undefined)`);
  replace(worker, 'if (alarm.name === ALARM) void connect("alarm")', 'if (alarm.name === ALARM && destination?.token && !["untrusted", "incompatible", "conflict"].includes(status)) void connect("alarm")');
  replace(worker, '  chrome.storage.onChanged.addListener(handshake.onPairingStorageChanged)\n', '');
  replace(worker, '  void DebuggerHub.restore()', '  const relayReady = DebuggerHub.restore()');
  replace(worker, '    .then(() => connect("startup"))\n\n  return {\n    state: snapshot,', `
  return {
    state: snapshot,
    async useConnection(next?: Destination) {
      // Stop accepting commands before exposing any state or creating the new socket.
      const current = socket
      socket = undefined
      destination = undefined
      current?.close(1000, "Connection changed")
      clearTimeout(retry)
      clearTimeout(confirmation)
      clearInterval(keepalive)
      connectedAt = undefined
      browser = undefined
      overrides = undefined
      autoUpdate = undefined
      setStatus("unpaired")
      await starting
      await Promise.all([relayReady, restored])
      if (await withTimeout(Promise.allSettled(inFlight), 16000) === TIMED_OUT)
        throw new Error("Previous browser work is still finishing. Try again shortly.")
      dropNow("unpaired")
      const attached = Array.from(relayTabs)
      attached.forEach(forget)
      badges.clear()
      input.badgesChanged()
      await Promise.all(attached.map(tabId => DebuggerHub.detach(tabId)))
      destination = next
      attempts = 0
      if (next) await connect("selected connection")
    },`);
  replace(worker, '        `relay: ws://${host}:${port}/extension, protocol ${extensionProtocolVersion}`,', '        `relay: ${destination?.endpoint ?? "none"}, protocol ${extensionProtocolVersion}`,');
  replace(worker, '        `extension: ${manifest.version} (${chrome.runtime.id})`,', '        `extension: ${manifest.version_name ?? manifest.version} (${chrome.runtime.id})`,');
  for (const item of ['  RELAY_ADDRESS_KEY,\n', '  PORT_KEY,\n']) replace(worker, item, '');
  replace(worker, '  type AgentBadge,\n} from "./agent-relay/wire"', '  type AgentBadge,\n  TIMED_OUT,\n  withTimeout,\n} from "./agent-relay/wire"');
  replace(worker, 'createRelayDiscovery, relayTarget', 'createRelayDiscovery');
  replace(worker, 'defaultDiscovered, discoveredKeys, discoveredRelay, isDeliberateClose, provenDiscovered, shownRelayPort', 'defaultDiscovered, provenDiscovered, shownRelayPort');

  replace(handshake, '  readonly currentSocket: () => WebSocket | undefined', `  readonly currentSocket: () => WebSocket | undefined
  readonly managedId: () => string | undefined
  readonly managedCredential: () => Credential | undefined
  readonly managedToken: (socket: WebSocket, token: string) => void`);
  const pairing = read(handshake);
  const credential = pairing.indexOf('  const credential = async');
  const spend = pairing.indexOf('  /** A code that was tried', credential);
  if (credential < 0 || spend < 0) throw new Error('Unexpected upstream credential lookup');
  write(handshake, pairing.slice(0, credential) + `  const credential = async () => {
    const using = deps.managedCredential()
    pairing = using?.kind ?? "none"
    return using
  }

` + pairing.slice(spend));
  replace(handshake, '    const stored = (await chrome.storage.local.get(PROFILE_KEY))[PROFILE_KEY] as { id: string; name?: string } | undefined\n    const profile = stored ?? { id: crypto.randomUUID() }\n    if (!stored) await chrome.storage.local.set({ [PROFILE_KEY]: profile })', '    const id = deps.managedId()\n    if (!id) return current.close(1000, "No active connection")\n    const profile = { id, name: "Pi Agent Browse" }');
  replace(handshake, '    if (using.kind === "code") await adoptToken(token, using.code)\n    else await rememberToken(token)', '    deps.managedToken(current, token)');
  replace(handshake, `    current.send(
      JSON.stringify({
        method: "auth.response",
        params: { proof: await pairingProof(token, "extension", pending.port, pending.nonce, relayNonce, new URL(current.url).pathname === "/api/browser/connect" ? current.url : undefined) },
      }),
    )`, `    const proof = await pairingProof(token, "extension", pending.port, pending.nonce, relayNonce, new URL(current.url).pathname === "/api/browser/connect" ? current.url : undefined)
    if (deps.currentSocket() !== current || current.readyState !== WebSocket.OPEN) return
    current.send(JSON.stringify({ method: "auth.response", params: { proof } }))`);
  replace(handshake, '    current.send(JSON.stringify({ method: "ready" }))', '    if (deps.currentSocket() !== current || current.readyState !== WebSocket.OPEN) return\n    current.send(JSON.stringify({ method: "ready" }))');

  const background = 'src/background/index.ts';
  replace(background, 'import { createAgentRelay }', 'import { manageConnections } from "../shared/pi-connections"\nimport { createAgentRelay }');
  replace(background, 'const agents = createAgentRelay({', `const connectionsChanged = () => { void chrome.runtime.sendMessage({ action: "pi.connections.changed" }).catch(() => undefined) }
const agents = createAgentRelay({`);
  replace(background, 'chrome.action.onClicked.addListener((tab) => {', `const manage = manageConnections(agents, connectionsChanged)

chrome.action.onClicked.addListener((tab) => {`);
  replace(background, '  changed: (state) => broadcast({ type: "agents", state }),', '  changed: (state) => { broadcast({ type: "agents", state }); connectionsChanged() },');
  replace(background, `    if (message.type === "pairing.link")
      void agents.pairLink(message.code, message.port).then((ok) => post(port, { type: "pairing.link.result", ok }))
    if (message.type === "relay.connect")
      void agents.connectTo(message.address, message.code).then((result) => post(port, { type: "relay.result", ...result }))`, '');
  replace(background, '  if (!page || typeof message !== "object" || message?.action !== AGENT_DIAGNOSTICS) return false', `  if (page && message?.action === "pi.connections" && ["/settings.html", "/popup.html"].includes(new URL(sender.url!).pathname)) {
    void manage(message).then(value => sendResponse({ value }), (error: unknown) => sendResponse({ error: error instanceof Error ? error.message : "Connection operation failed." }))
    return true
  }
  if (!page || typeof message !== "object" || message?.action !== AGENT_DIAGNOSTICS) return false`);
  replace(background, 'if (details.reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("onboarding.html?first-run") })', 'if (details.reason === "install") void chrome.runtime.openOptionsPage()');
}
