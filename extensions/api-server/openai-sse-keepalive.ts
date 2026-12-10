import type { ServerResponse } from "node:http";

const intervalMs = 15_000;

/** SSE comments keep proxies reading during tool work without adding protocol events. */
export function startSseKeepalive(response: ServerResponse, signal: AbortSignal): () => void {
  const tick = () => {
    if (response.destroyed || response.writableEnded) return stop();
    // If a real frame is blocked on drain, do not add to the writable backlog.
    if (!response.writableNeedDrain) response.write(": keepalive\n\n");
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  const stop = () => {
    clearInterval(timer);
    signal.removeEventListener("abort", stop);
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return stop;
}
