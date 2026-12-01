const extensionId = "heidjicdbehhgidkhaofophkickmhijo";

type Status = { available?: boolean; pairingPending?: boolean; transport?: "loopback" | "remote"; browsers: { connected: boolean }[] };

// Machine-readable setup hints prevent a saved credential from being mistaken for a live connection.
export function browserStatusGuidance(status: Status, mode: "local" | "console", relayRunning = true) {
  const connected = status.browsers.some(browser => browser.connected);
  const serverUnavailable = mode === "console" && !relayRunning;
  const state = serverUnavailable ? "server_unavailable" : connected ? "connected" : !relayRunning ? "relay_not_running" : status.browsers.length ? "paired_disconnected" : "not_paired";
  const nextStep = serverUnavailable ? "check_server_browser_service" : connected ? "ready" : state === "paired_disconnected" ? "check_chrome_connection" : mode === "local" ? "generate_local_pairing_code" : status.available === false ? "administrator_setup_required" : "generate_profile_pairing_code";
  return {
    ...status,
    connectionState: state,
    setup: {
      mode, nextStep,
      extensionSettingsUrl: `chrome-extension://${extensionId}/settings.html`,
      extensionDetailsUrl: `chrome://extensions/?id=${extensionId}`,
      instruction: serverUnavailable
        ? "The server browser service is unavailable. Check the Pi API and open a new Pi session after it returns. Do not start a local relay or generate another code."
        : connected
        ? "The browser is connected. Continue the requested task without pairing again."
        : state === "paired_disconnected"
          ? "Chrome is already paired but offline. Ask the user to open Pi Agent Browse and activate this saved connection. Do not pair again unless Chrome reports that it needs pairing."
          : mode === "local"
            ? "Pair Chrome once with the shared relay using pi browser pair from the default local terminal. All local Pi Profiles can use it once connected."
          : status.available === false
            ? "Remote pairing is unavailable. Explain that the server administrator must configure HTTPS/WSS; do not generate a local code in an API worker."
            : status.transport === "loopback"
              ? "Chrome must be on the same computer as the Pi API. If this destination is not saved, call pi_browser with action pair. In Pi Agent Browse choose Add connection and paste the returned endpoint and code. The universal ZIP is only needed for installation or upgrade."
              : "If this destination is not saved, call pi_browser with action pair. In Pi Agent Browse choose Add connection and paste the returned endpoint and code. The browser is available only to this Pi Profile. The universal ZIP is only needed for installation or upgrade; do not generate a loopback code.",
    },
  };
}
