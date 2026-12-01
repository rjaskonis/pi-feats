export const localPort = 20087
const consolePath = "/api/browser/connect"
const relayPath = "/extension"

/** Normalize a user-supplied address without discovery or network fallback. */
export function parseEndpoint(input: string): string {
  const value = input.trim()
  if (!value || /[\\\s?#@]/.test(value)) throw new Error("Enter a hostname or the address shown with the pairing code.")
  const authority = value.replace(/^[a-z]+:\/\//i, "").split("/")[0]
  const local = /^(localhost|127\.0\.0\.1)(?::[0-9]+)?$/i.test(authority)
  let url: URL
  try { url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `${local ? "ws" : "wss"}://${value}`) }
  catch { throw new Error("That address is invalid. Check the hostname and port.") }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) || url.port === "0")
    throw new Error("Use an HTTP or WebSocket address with a valid port.")
  const secure = url.protocol === "https:" || url.protocol === "wss:"
  if (!secure && !local) throw new Error("Remote addresses must use HTTPS or WSS.")
  if (local) url.hostname = "127.0.0.1"
  // URL removes explicit default ports, so distinguish a typed :80 from an omitted local port.
  const explicitPort = authority.match(/:([0-9]+)$/)?.[1]
  if (!secure && local && !explicitPort && url.pathname !== consolePath) url.port = String(localPort)
  const port = Number(url.port || (secure ? 443 : 80))
  const path = url.pathname === "/" ? (!secure && port === localPort ? relayPath : consolePath) : url.pathname
  if (path !== consolePath && (path !== relayPath || secure || !local))
    throw new Error("Use the Pi address shown with the pairing code.")
  return `${secure ? "wss:" : "ws:"}//${url.host}${path}`
}

export function displayAddress(endpoint: string): string {
  const url = new URL(endpoint)
  return url.protocol === "wss:" ? `https://${url.host}` : url.host
}
