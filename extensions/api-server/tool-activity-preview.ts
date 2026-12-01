import type { ToolPreview, ToolPreviewValue } from "../lib/agent-activity-types.ts";

const fieldLimit = 512;
const fieldCount = 8;
const previewLimit = 2_048;
const traceLimit = 32_768;
const fieldName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const privateField = /authorization|password|passwd|secret|token|cookie|credential|private.?key|api.?key|access.?key|signature|binary|base64|attachment|image|file.?data/i;
const secretPath = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.ssh|auth\.json|credentials?(?:\.[^\\/]*)?|environ)(?:[\\/]|$)|\.(?:pem|key|p12|pfx)$/i;
const privateText = /(?:bearer|basic)\s+\S|(?:password|passwd|passphrase|secret|token|cookie|authorization|credential|api[-_ ]?key|access[-_ ]?key)\s*["']?\s*[:=]|--(?:password|passwd|token|secret|api[-_]?key|cookie)(?:\s|=)|(?:https?:\/\/[^\s/@]+:[^\s/@]+@)|-----BEGIN [^-\n]*PRIVATE KEY-----|\b(?:sk[-_](?:live_|test_|proj-)?[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]{16,}|github_pat_[a-z0-9_]{16,}|xox[baprs]-[a-z0-9-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/i;
const encodedOrBinary = /data:[^,\s]+,|[A-Za-z0-9+/=_-]{96,}|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i;
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const own = (value: Record<string, unknown> | undefined, key: string) => value && Object.hasOwn(value, key) ? value[key] : undefined;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const maskedMarker = "[masked]";

type DiagnosticTool = { arguments?: string[]; result?: string[] };
export type ToolActivityPolicy = ReadonlyMap<string, DiagnosticTool>;

/** Only explicit profile-local configuration can enable text previews. */
export function toolActivityPolicy(settings: unknown): ToolActivityPolicy {
  const profile = object(own(object(settings), "profile"));
  const activity = object(own(profile, "agentActivity"));
  const diagnostics = object(own(activity, "diagnostics"));
  const policy = new Map<string, DiagnosticTool>();
  if (!diagnostics) return policy;
  for (const name of Object.keys(diagnostics).slice(0, 64)) {
    if (!/^(?:client:)?[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)) continue;
    const entry = object(own(diagnostics, name));
    if (!entry) continue;
    const keys = (value: unknown) => Array.isArray(value) ? value.slice(0, fieldCount).filter((key): key is string => typeof key === "string" && fieldName.test(key) && !privateField.test(key)) : [];
    policy.set(name, { arguments: keys(own(entry, "arguments")), result: keys(own(entry, "result")) });
  }
  return policy;
}

/** Keep unsafe or unrecognized values out of the wire format entirely. */
class Preview {
  readonly data: ToolPreview = {};
  omit() { this.data.omitted = true; }
  set(key: string, value: unknown, kind: "number" | "boolean" | "string" | "scalar", path = false) {
    if (value === undefined) return;
    if (!fieldName.test(key) || privateField.test(key)) { this.data.masked = true; this.omit(); return; }
    if (!(kind === "scalar" ? (value === null || ["string", "number", "boolean"].includes(typeof value)) : typeof value === kind) || (typeof value === "number" && !Number.isFinite(value))) { this.omit(); return; }
    const output = this.data.fields ??= Object.create(null) as Record<string, ToolPreviewValue>;
    if (Object.keys(output).length >= fieldCount) { this.data.truncated = true; return; }
    if (typeof value === "string") {
      // Inspect only bounded values. Do not take a prefix of an uninspected body.
      if (value.length > 65_536) { this.omit(); this.data.truncated = true; return; }
      if (privateText.test(value) || encodedOrBinary.test(value) || (path && (secretPath.test(value) || /[:?@#]/.test(value)))) {
        value = maskedMarker;
        this.data.masked = true;
      } else if (value.length > fieldLimit) {
        value = value.slice(0, fieldLimit);
        this.data.truncated = true;
      }
    }
    output[key] = value as ToolPreviewValue;
    if (size(this.data) > previewLimit - 80) { delete output[key]; this.data.truncated = true; }
  }
  finish() {
    if (this.data.fields && Object.keys(this.data.fields).length === 0) delete this.data.fields;
    return Object.keys(this.data).length ? this.data : { omitted: true } as const;
  }
}

export function toolArgumentPreview(name: string, value: unknown, policy: ToolActivityPolicy): ToolPreview {
  const preview = new Preview();
  const args = object(value);
  if (!args) return preview.finish();
  const known = new Set<string>();
  const allow = (key: string, kind: "string" | "number" | "scalar", path = false) => {
    known.add(key);
    preview.set(key, own(args, key), kind, path);
  };
  if (name === "read") {
    allow("path", "string", true);
    allow("offset", "number");
    allow("limit", "number");
  } else if (name === "bash") allow("timeout", "number");
  for (const key of policy.get(name)?.arguments ?? []) {
    if (!known.has(key)) allow(key, "scalar", /path$/i.test(key));
  }
  for (const key of Object.keys(args)) {
    if (!known.has(key)) preview.omit();
    if (privateField.test(key)) preview.data.masked = true;
  }
  return preview.finish();
}

export function toolResultPreview(name: string, value: unknown, policy: ToolActivityPolicy, requestedPath?: unknown): ToolPreview {
  const preview = new Preview();
  preview.omit(); // Raw result envelopes are never retained.
  const result = object(value);
  const structured = own(result, "structuredContent");
  const diagnostics = policy.get(name)?.result ?? [];
  if (name === "bash") {
    const output = object(structured);
    preview.set("exitCode", own(output, "exit_code"), "number");
    preview.set("outputTruncated", own(output, "truncated"), "boolean");
    if (diagnostics.includes("output")) preview.set("output", own(output, "output"), "string");
  } else if (name === "read") {
    const truncation = object(own(object(own(result, "details")), "truncation"));
    preview.set("outputTruncated", own(truncation, "truncated"), "boolean");
    preview.set("outputLines", own(truncation, "outputLines"), "number");
    preview.set("totalLines", own(truncation, "totalLines"), "number");
    preview.set("outputBytes", own(truncation, "outputBytes"), "number");
    if (structured !== undefined) preview.set("contentType", typeof structured === "string" ? "text" : own(object(structured), "type") === "image" ? "image" : "other", "string");
    if (diagnostics.includes("text") && typeof requestedPath === "string" && !secretPath.test(requestedPath) && !privateText.test(requestedPath)) preview.set("text", structured, "string");
  } else {
    const fields = object(structured);
    for (const key of diagnostics) preview.set(key, own(fields, key), "scalar", /path$/i.test(key));
  }
  return preview.finish();
}

export function clientResultPreview(name: string, text: string, policy: ToolActivityPolicy): ToolPreview {
  const preview = new Preview();
  preview.omit(); // Never include attachments or the raw result envelope.
  if (policy.get(`client:${name}`)?.result?.includes("text")) preview.set("text", text, "string");
  return preview.finish();
}

/** Also enforce the transport contract and total byte budget in the collector. */
export class ToolPreviewBudget {
  private remaining = traceLimit;
  accept(value: unknown): ToolPreview | undefined {
    const input = object(value);
    if (!input) return;
    const preview = new Preview();
    for (const flag of ["omitted", "masked", "truncated"] as const) if (own(input, flag) === true) preview.data[flag] = true;
    const fields = object(own(input, "fields"));
    for (const key of Object.keys(fields ?? {}).slice(0, fieldCount)) preview.set(key, own(fields, key), "scalar");
    if (Object.keys(fields ?? {}).length > fieldCount) preview.data.truncated = true;
    const result = preview.finish();
    const bytes = size(result);
    if (bytes > this.remaining) return { omitted: true, truncated: true };
    this.remaining -= bytes;
    return result;
  }
}
