---
name: pi-agent-browse
description: Use paired Pi Agent Browse for personal Chrome requests, or guide local Node relay and remote WSS pairing without replacing an explicit CDP/Steel choice.
---

For a generic “use my browser” or “open this in my Chrome” request, prefer **Pi Agent Browse** when available. It uses background tabs after one-time pairing. Honor explicit Browser Harness, CDP or Steel choices instead; follow the browser-harness skill for those methods. Never silently switch providers.

## Guided connection: do the technical work, explain only the next user action

A request to connect authorizes checking status and generating a temporary pairing code for the current server profile (or from the default terminal for a local relay). It does not authorize installing packages, modifying remote configuration, revoking existing credentials or taking control of an existing personal tab. Reply in the user's language; keep the English labels they will see in Chrome. Do not expose browser IDs, JSON, internal paths or implementation terms such as broker/worker unless troubleshooting requires them.

1. Check `pi_browser` with `action: "status"`. Read `connectionState` and `setup.mode/nextStep`. A saved browser with `connected: false` is NOT a live connection, and does not prove the extension is installed or ready on this computer. Never say "connected" until a live status check confirms it.
2. If the intended browser is connected, confirm briefly and perform the requested task. Do not generate a code unless the user explicitly wants to add a different browser.
3. If the user asks to connect and no browser is connected, take the appropriate local/Console branch below immediately. Do not merely tell them to "check the extension and let me know", or wait for them to know they need a pairing code. If they only asked for status, report it without creating a code.

### Local connection

One relay and one Chrome pairing serve all local profiles; no extra setup is required per profile. If `setup.nextStep` is `check_chrome_connection`, ask the user to open Chrome and check extension settings; generate another code only if the extension actually needs pairing.

If Chrome has not been paired or the relay is not running, use `pi browser pair` from the default local terminal to start the shared relay and generate a five-minute single-use code. A named profile cannot administer the relay: ask the user to run that command outside it. If Chrome was already paired before the relay stopped, use `pi browser install` to restart it, then check status before generating another code. Never guess an address, code or expiry; use the command result.

Show a short, complete checklist, using the returned address and code:

1. Open Pi Agent Browse settings in Chrome. Offer the `setup.extensionSettingsUrl` to copy into the Chrome address bar, or `chrome://extensions` → **Pi Agent Browse** → **Details** → **Extension options**. Clicking the toolbar icon is NOT a reliable way to open settings: it may authorize the current personal tab.
2. In **Connect Chrome**, choose **Local relay** under **Connect to**. In older extension builds, the form may be under **advanced**.
3. Give separate clearly labeled **Local relay address** and **Pairing code** values, then say to click **Connect**. Explain in one sentence that the code expires in five minutes and only the latest generated code is valid. Do not describe a loopback address as a public website.

Do not assume the user knows where settings or the pairing form are. If they say the extension is already installed, skip download and installation instructions. If it is not installed, give only the missing installation steps: download ZIP from Console → Administrative Settings → Pi Agent Browse, extract to a stable folder, then `chrome://extensions` → Developer mode → **Load unpacked**, selecting the folder containing `manifest.json`. Generate the code after installation if the initial code would expire. Do not claim a standard folder is installed without checking.

After Chrome connects, verify the connection and continue the user's task. Do not request another pairing when switching local profiles. Recheck status once after a short bounded wait if execution can continue; otherwise check immediately when the user responds. Never end with only "tell me when connected" without verification. Do not poll indefinitely, regenerate codes while waiting, repeat installation instructions, or open an unrelated task. If still disconnected, explain the one next check: exact address from this code generation, correct Local relay mode, or the error shown in the extension. Ask for that error or a screenshot rather than cycling through generic advice. Do not claim there is a **Reconnect** button unless it is actually shown.

### Console connection (same computer or remote)

When `setup.mode` is `console`, local shell commands run on the server, NOT the user's Chrome computer. Never run `pi browser pair` there to supply a supposed local code. If the intended browser is unpaired or the user wants to add another computer, call `pi_browser` with `action: "pair"`. The code belongs only to this session's profile; never pass a profile or ask for an admin credential. If a paired browser is offline, check Chrome and the extension connection first; do not regenerate automatically.

Use the returned values, without guessing:

1. Provide `downloadUrl` as a clickable ZIP download link. Unless already installed, tell the user to extract to a stable folder and open `chrome://extensions` → **Developer mode** → **Load unpacked**, selecting the folder containing `manifest.json`.
2. Open the returned extension settings URL in that Chrome, or use **Details** → **Extension options**. Under **Connect Chrome**, choose **Local Console** if the pairing result is `mode: loopback` and Chrome runs on the Pi API host. Otherwise use **Remote server** for `mode: remote`. Never give a loopback ZIP or address to Chrome on a different machine.
3. Give the returned server `address`, one-time `code`, and expiry. Tell the user to paste the code and click **Connect**. If installation takes longer than the expiry, generate a replacement only when needed.
4. Recheck `status` after the user connects (at most one short bounded check before they reply). Confirm only when connected and then continue the original task.

The administrative Console profile picker is an alternative, not a requirement. If `setup.nextStep` is `check_server_browser_service`, report the service outage; do not generate a local code.

If `setup.nextStep` is `administrator_setup_required`, explain plainly that the server's secure browser connection must be configured by its administrator. The ZIP alone is not sufficient. Do not switch modes, install a local relay, guess a public URL, or attempt remote configuration. Access from another machine requires a public HTTPS origin and WSS routing. Same-machine Console pairing uses loopback directly and does not need either.

Only the ZIP download is public. Pairing management is authenticated. Never put API credentials in the extension or ask the user to paste administrative API tokens. Do not perform remote installation, configuration, restarts or tests without explicit authorization. Do not present a server's loopback endpoint or filesystem paths as the user's local computer.

## Operate

1. Use `pi_browser` with `action: "status"`. If multiple browsers are connected, choose the intended browser ID. This tool receives an already profile-bound capability; never supply another profile, token or endpoint.
2. Use `action: "navigate", url: "https://…"` without `tabId` (or with `tabId: 0`) to create an inactive tab. Retain its returned browser and numeric tab ID. Include `tabId` for later actions. Only tabs created in this profile's current connection are available. Existing personal tabs and tabs from an old connection are not automatically adopted. Do not claim the tool can take over a personal tab.
3. Take `action: "snapshot"` before interacting. Use its `b…` refs with `click` or `fill` (`text` is the desired value). Refresh the snapshot after navigation or re-render, or a stale-ref failure. `press` supports Enter, Tab, Escape, Backspace, Delete and arrow keys. Use `scroll` with `deltaY`.
4. For targeted DOM data use `evaluate` with a bounded `expression`. For lists and chronological answers, verify coverage and actual records rather than treating a truncated snapshot or unrendered data as absent. Use `screenshot` only for visual validation, not routine exploration.
5. Keep the browser in the background. The relay uses page-level focus emulation, not foreground window activation. Do not call `window.focus()`, activate a tab, raise a window, or switch to CDP/another tool merely to make a page load or respond. Report a background-operation failure rather than stealing focus.
6. Verify important actions. Leave a requested page open; use `close` only for an agent-created tab. Do not change extension settings without a request. An explicit request to access a site or account authorizes signing in through its normal login flow with credentials already provided by the user or configured for that account. Do not require a separate confirmation or manual login. Use the site's normal verification flow when supported by the available tools. If a CAPTCHA or MFA challenge blocks progress, report the blocker. Ask the user to confirm sensitive transactions separately. Do not bypass authentication or expose credentials in replies.

The older private native `pi-agent-browse` CLI/MCP installation is a separate legacy method with separate pairing state. Do not assume it exists or fall back to it automatically. CDP/Steel remain available when explicitly selected.
