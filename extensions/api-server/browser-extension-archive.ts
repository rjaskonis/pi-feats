export function browserPublicOrigin(publicBaseUrl: string): URL {
  const url = new URL(publicBaseUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      !/^[a-z0-9.-]+$/i.test(url.hostname) || /^(localhost|.*\.localhost|127\..*|0\.0\.0\.0)$/i.test(url.hostname) ||
      url.hostname === "pi-agent-browse.invalid") {
    throw new Error("Pi Agent Browse requires a public HTTPS origin in PI_PUBLIC_BASE_URL or api.publicBaseUrl.");
  }
  return url;
}

export function browserApiOrigin(publicBaseUrl: string | undefined, apiPort: number): URL | undefined {
  if (publicBaseUrl) {
    try { return browserPublicOrigin(publicBaseUrl); } catch { /* Accept an explicitly local Console address below. */ }
    const url = URL.parse(publicBaseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash || url.pathname !== "/") return undefined;
  }
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) return undefined;
  // The Console proxies HTTP downloads, but Chrome connects directly to the Pi API.
  return new URL(`http://127.0.0.1:${apiPort}`);
}

export function browserWebSocketOrigin(url: URL): string {
  return `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
}
