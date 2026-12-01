# Pi Agent Browse

Pi Agent Browse lets Pi operate Chrome in background tabs through a paired extension. It preserves Browser Harness, CDP and Steel as separate, explicitly selectable methods. The extension is an MIT-licensed derivative of [anomalyco/browse](https://github.com/anomalyco/browse), pinned to `4da08c2582786fdbaf2e8c22bcfa59b58899d9db`; the overlay is in `scripts/pi-agent-browse/`. No Chrome Web Store account is required.

## Download and load Chrome

In **Administrative Settings → Pi Agent Browse**, choose **Download ZIP**. Extract the universal ZIP to a stable directory. In Chrome, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the folder containing `manifest.json`. Install it only once; every compatible Console serves the same ZIP. To upgrade an older installation, replace the files in the loaded folder and click **Reload**. The extension attempts to import the last compatible pairing and preserves the old data if a new code is needed.

The public `GET /api/browser/pi-agent-browse-extension.zip` route does not require a login. Only this artifact is public: download metadata, Console, pairing, status and revocation require authentication. The archive contains no API token, pairing code or browser credentials. The extension's stable Chrome ID is `heidjicdbehhgidkhaofophkickmhijo`; its origin is checked, but the ID itself is not an authentication credential.

The ZIP is tracked at `assets/browser-downloads/pi-agent-browse-extension.zip` and ships in Git and npm installations. The archive does not embed a destination. For an interface-only update, reload the same unpacked installation; existing saved connections and pairings stay in Chrome.

## Add and switch connections

Open the toolbar popup and choose **Manage connections → Add connection**. Paste the full **Pi address** and **Pairing code** shown by the Console, agent, or CLI. Optionally name the connection, then click **Pair and activate**. There is no connection-type selector. The placeholder is a WebSocket example; copy the exact address from Pi, including the port and path when shown.

| Pairing source | Example Pi address |
| --- | --- |
| `pi browser pair` on a standalone Pi | `ws://127.0.0.1:20087/extension` |
| Console on the same computer as Chrome | `ws://127.0.0.1:8767/api/browser/connect` |
| Console on another computer | `wss://pi.example.com/api/browser/connect` |

Connections, the toolbar popup, and **Browser preferences** use the Console's light palette even when Chrome follows a dark system theme. The **Connected** badge remains green. **Browser preferences** is separate from pairing and contains controls such as tab placement, grouping, and idle cleanup.

Use **Activate** in the popup or settings to switch to a saved destination without another code. The previous connection stops receiving commands before the next opens; tabs are not transferred. **Disconnect** keeps the pairing saved, **Forget** removes it from this Chrome, and **Revoke all browser access** in a Console invalidates credentials at that destination. Chrome reconnects only the selected destination after a restart. If a new pairing fails, the previous pairing remains saved but is not reactivated automatically.

### When the connection does not show up

- If the extension still asks you to choose **Local relay** or **Local Console**, reload the unpacked installation with the universal ZIP. There is no need for a different ZIP per server.
- If the destination is saved but **Inactive**, click **Activate**. If the extension shows **Pair again**, generate a fresh code for that exact address and profile.
- If Chrome shows **Connected** but the Pi session reports `server_unavailable`, check that the correct destination is active and the Pi API is up. Once the API is available, open a fresh Pi session in the same profile. A running service can still need a fresh session after an API restart; do not generate another code just for this.

## Local Console: the Pi API and Chrome on the same computer

Open Console on `localhost` or `127.0.0.1`. Under **Administrative Settings → Pi Agent Browse → Pair with this Console**, select a Pi Profile and generate a code. Copy the address and code into **Add connection** in the Chrome extension.

The extension connects directly to `127.0.0.1` on the Pi API port, not the Console port. No public URL, TLS, or WebSocket proxy is needed. The listener refuses browser connections from outside loopback when in this mode. `pi browser pair` from the default terminal also generates a code for the default profile when it is connected to the loopback Console broker.

## Standalone Pi: Pi and Chrome on the same computer

Install Pi and the package on the Chrome computer, using the normal installation flow:

```sh
pi install npm:pi-feats
pi browser pair
```

`pair` starts the shared relay if needed. In the extension, choose **Add connection** and paste the printed address and five-minute, single-use code. While this destination is active, all local Pi Profiles on this installation can use it. No Chrome pairing is required per local profile. To check the connection:

```sh
pi browser status
pi profile support browser status
```

The same Chrome can serve multiple profiles at the same time. No profile-specific relay, Chrome address change, or additional pairing is required. Each profile can only operate tabs it created on the current connection. Profiles using the same Chrome profile still share cookies and logged-in accounts.

One loopback Node relay runs under the default runtime using private files in `<agent root>/browser-local/shared/`. A named sandbox gets only a profile-specific worker capability. It cannot administer the relay or use another profile's tabs. `pi browser install` starts or updates the daemon while preserving Chrome credentials; `pi browser stop` stops it for all profiles without deleting state. `pi browser unpair` removes every local Chrome pairing. These commands do not modify remote Console pairing.

On first startup, the shared relay attempts to stop previous Pi Node relays through their authenticated local APIs. It does not import their credentials: pair Chrome once at the shared address. If Chrome is already paired with the shared relay, the existing pairing still works after updating it. The existing Chrome extension can be reused. If a standalone native relay or unrelated process occupies port 20087, stop it yourself or free the port; Pi will not kill it. The shared relay's startup log is `browser-local/shared/relay.log`.

## Remote: Pi on another server

The Chrome computer only needs the extension, not Pi or a native/local relay. The extension initiates an outbound WSS connection to the Pi API.

1. Configure `PI_PUBLIC_BASE_URL` (or `api.publicBaseUrl`) to a public HTTPS origin, without a path, query or credentials.
2. Route `/api/browser/pi-agent-browse-extension.zip` to the Pi API or the Console's fixed artifact proxy. Route WebSocket upgrades for `/api/browser/connect` **to the Pi API**. The Console's generic HTTP API proxy does not proxy WebSockets. Use a trusted TLS reverse proxy; do not expose the loopback local relay.
3. Ask the agent in the intended Pi Profile to connect your browser, or select the profile in Console and generate a pairing code. Copy the returned WSS address and code into **Add connection**. Download the ZIP only if Chrome does not already have the universal extension.
4. Console shows connected/disconnected browsers. Use **Revoke all browser access** to remove the selected profile's pairings and pending code.

Only a validated public HTTPS origin enables remote code generation; otherwise Console explains that remote pairing is unavailable while local pairing remains usable. A working HTTPS download alone does not prove the reverse proxy supports WebSocket upgrades.

Separate profiles on one server can be saved as separate connections. Only the active Console profile can use the browser. People who share a Pi Profile share its access; standalone Pi retains its shared local relay.

## Authentication, isolation and agent access

The server reuses the upstream protocol-3 handshake: short-code PBKDF2 material, ephemeral P-256 ECDH, HMAC transcript proofs, a masked per-browser token, and fresh nonces on reconnection. The branded derivative additionally binds remote proofs and session keys to the complete configured Console endpoint, rather than only its port; local handshake compatibility remains unchanged. Browser tokens are independent of administrative API credentials. Codes expire after five minutes and are consumed atomically after a matching proof. Pending codes are memory-only and disappear on restart. Failed handshakes are bounded by per-peer rate limits, message/queue limits, a connection limit and a handshake timeout. A shared reverse proxy shares its peer budget; untrusted forwarded headers are not used as identity.

Profile-bound remote browser credentials persist in the runtime's private `browser/profile-pairings.json`, outside named profile workspaces. The broker owns live connections; named profiles receive only a random, in-memory worker capability and the loopback API endpoint. Worker environment forwarding preserves this dedicated capability through Nono without exposing the administrative API token, disabling the sandbox or granting write access to runtime code. Worker capabilities are regenerated on API startup. A worker capability can generate a pairing code only for its own profile. It cannot revoke pairings or select another profile.

The `pi_browser` tool supports status, tab listing, background navigation, accessibility snapshots, reference-based click/fill, keyboard input, scrolling, bounded DOM evaluation, screenshots and closing agent-created tabs. It only operates tabs created by its profile during the current browser connection; existing personal tabs are not automatically adopted, and tabs from an old connection are not reclaimed after reconnect. Use a fresh `snapshot` after a navigation or re-render. For DOM data, prefer bounded `evaluate` results; screenshots are for visual verification. The tool does not replace the existing `browser_*` CDP/Steel tools or silently switch their selected connection.

The extension still requires broad browser permissions. Page data can reach the configured model provider through the agent; local transport does not imply local inference. An explicit request to access a site or account authorizes signing in through its normal login flow with credentials already provided by the user or configured for that account. Do not require a separate confirmation or manual login. Use the site's normal verification flow when supported by the available tools. If a CAPTCHA or MFA challenge blocks progress, report the blocker. Ask the user to confirm sensitive transactions separately. Do not bypass authentication or expose credentials in replies. Pair only browsers and profiles intended for the task.

## Extension builds and legacy native distribution

To rebuild the public ZIP, use Node, Git, Bun, ImageMagick (`convert` or `IMAGEMAGICK=magick`), `tar` and `zip`:

```sh
node scripts/pi-agent-browse/build.mjs /absolute/path/to/browse-checkout /absolute/path/to/new-output --extension-only
```

The build exports the pinned Git object, not checkout modifications. Verify the generated ZIP, then replace the tracked public archive. Keep the MIT notice. No tokens, profile state or pairing codes belong in the archive.

The older native relay build is still available for standalone upstream-compatible CLI/MCP use: omit `--extension-only` and provide Rust/Cargo on the target platform. It is not required by `pi browser` or the remote flow. Private native bundles can still use `stage-private.mjs` with a package marked `"private": true`, installing managed files under `~/pi-feats/browse/{extension,relay}`. Do not stage native private assets into the public package. Legacy pairing and state remain separate from the Node relay.

## Validation and current limits

Automated tests cover real WebSocket exchanges, profile routing, persistence, reconnect, revocation, code rejection, worker authorization, signed credential files, and an isolated daemon/CLI lifecycle. The opt-in `tests/browser-extension-chrome.test.ts` loads the bundled ZIP into an isolated Chromium profile, pairs against standalone and Console WS plus two local WSS fixtures, switches between saved destinations and profiles, checks rejection of an obsolete code, restarts Chromium, and verifies the light theme and WebSocket placeholder under a dark system preference. Run it with `PI_BROWSE_TEST_CHROMIUM=/path/to/chromium node --experimental-strip-types --test tests/browser-extension-chrome.test.ts`. The WSS fixtures do not replace validation of an actual remote reverse proxy. No remote server is modified or tested without explicit authorization.

On the Pi server, Console Chat, API workers, and new Pi CLI/TUI sessions (including in Console Terminal) use the existing profile-bound Console pairing, either local or remote. The launcher obtains the selected profile's worker capability through a private local socket before applying Nono. It does not receive the administrative API token. If the server browser service stops, report it as unavailable and open a new Pi session after it returns; do not use the local relay as a fallback. Standalone Pi sessions outside the server use the local relay. The relay is started on demand, not registered as an OS service or automatically started at login.
