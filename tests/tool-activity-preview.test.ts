import assert from "node:assert/strict";
import test from "node:test";
import { AgentActivityCapture } from "../extensions/api-server/agent-activity.ts";
import { clientResultPreview, ToolPreviewBudget, toolActivityPolicy, toolArgumentPreview, toolResultPreview } from "../extensions/api-server/tool-activity-preview.ts";

const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const defaultPolicy = toolActivityPolicy({});
const diagnostic = toolActivityPolicy({ profile: { agentActivity: { diagnostics: {
  bash: { arguments: ["command"], result: ["output"] },
  read: { result: ["text"] },
  "client:lookup": { arguments: ["query", "api_key", "image"], result: ["text"] },
} } } });

test("built-in defaults retain only approved arguments and result metadata", () => {
  assert.deepEqual(json(toolArgumentPreview("read", { path: "/etc/os-release", offset: 1, limit: 5 }, defaultPolicy)), { fields: { path: "/etc/os-release", offset: 1, limit: 5 } });
  const result = { structuredContent: { output: "PRIVATE_OUTPUT", exit_code: 7, truncated: false, full_output_path: "/private/file" } };
  assert.deepEqual(json(toolResultPreview("bash", result, defaultPolicy)), { omitted: true, fields: { exitCode: 7, outputTruncated: false } });
  assert.deepEqual(json(toolArgumentPreview("bash", { timeout: 5, command: "PRIVATE_COMMAND" }, defaultPolicy)), { omitted: true, fields: { timeout: 5 } });
  assert.deepEqual(json(toolResultPreview("read", { structuredContent: "PRIVATE_CONTENT", details: { truncation: { truncated: true, totalLines: 100, outputLines: 5, outputBytes: 20 } } }, defaultPolicy)), {
    omitted: true, fields: { outputTruncated: true, totalLines: 100, outputLines: 5, outputBytes: 20, contentType: "text" },
  });
  assert.deepEqual(toolArgumentPreview("unknown", { location: "PRIVATE_LOCATION" }, defaultPolicy), { omitted: true });
  assert.deepEqual(toolResultPreview("unknown", { structuredContent: { location: "PRIVATE_RESULT" } }, defaultPolicy), { omitted: true });
});

test("diagnostics are opt-in, mask credentials and never retain image blocks or binary fields", () => {
  assert.equal(toolArgumentPreview("bash", { command: "date -u" }, diagnostic).fields?.command, "date -u");
  assert.equal(toolResultPreview("bash", { structuredContent: { output: "2026-12-01", exit_code: 0 } }, diagnostic).fields?.output, "2026-12-01");
  const secret = "SENSITIVE_TEST_MARKER";
  const previews = [
    toolArgumentPreview("bash", { command: `curl -H 'Authorization: Bearer ${secret}' https://example.invalid` }, diagnostic),
    toolArgumentPreview("read", { path: "/workspace/.env" }, diagnostic),
    toolArgumentPreview("client:lookup", { api_key: secret, image: secret, query: "mint" }, diagnostic),
    clientResultPreview("lookup", `api_key=${secret}`, diagnostic),
    clientResultPreview("lookup", `data:image/png;base64,${secret}`, diagnostic),
    toolResultPreview("read", { structuredContent: secret }, diagnostic, "/workspace/auth.json"),
    toolResultPreview("read", { structuredContent: { type: "image", data: secret } }, diagnostic, "/workspace/image.png"),
  ];
  assert.doesNotMatch(JSON.stringify(previews), /SENSITIVE_TEST_MARKER|\/workspace\/\.env/);
  assert.equal(previews[0].masked, true);
  assert.equal(previews[1].fields?.path, "[masked]");
  assert.deepEqual(json(previews[2]), { fields: { query: "mint" }, omitted: true, masked: true });
  assert.equal(previews[3].fields?.text, "[masked]");
  assert.equal(previews[6].fields?.contentType, "image");
  assert.deepEqual(clientResultPreview("lookup", "safe text", defaultPolicy), { omitted: true });
  assert.equal(clientResultPreview("lookup", "safe text", diagnostic).fields?.text, "safe text");
});

test("long fields, repeated previews and malformed frames cannot bypass limits", () => {
  const large = clientResultPreview("lookup", "word ".repeat(200), diagnostic);
  assert.equal(large.fields?.text?.toString().length, 512);
  assert.equal(large.truncated, true);
  const budget = new ToolPreviewBudget();
  const values = Array.from({ length: 128 }, () => budget.accept(large));
  assert.ok(values.some((value) => value?.truncated && !value.fields));
  assert.ok(Buffer.byteLength(JSON.stringify(values)) < 38 * 1024);
  assert.doesNotMatch(JSON.stringify(budget.accept({ fields: { token: "DONT_PERSIST", object: { value: "DONT_PERSIST" } } })), /DONT_PERSIST/);
});

test("rejections have requested arguments but no claimed effective arguments or raw error", () => {
  const activity = new AgentActivityCapture();
  activity.record({ type: "tool_execution_start", toolName: "read", toolCallId: "child", parentToolCallId: "parent", argumentPreview: toolArgumentPreview("read", { path: "/safe" }, defaultPolicy) });
  activity.record({ type: "tool_execution_end", toolName: "read", toolCallId: "child", isError: true, resultPreview: toolResultPreview("read", { content: [{ type: "text", text: "PRIVATE_ERROR" }] }, defaultPolicy) });
  activity.record({ type: "tool_execution_start", toolName: "read", toolCallId: "cancelled", argumentPreview: toolArgumentPreview("read", { path: "/pending" }, defaultPolicy) });
  const trace = json(activity.finish());
  assert.equal(trace.events[0].parentId, "parent");
  assert.equal(trace.events[0].status, "failed");
  assert.deepEqual(trace.events[0].arguments, { requested: { fields: { path: "/safe" } } });
  assert.deepEqual(trace.events[0].result, { omitted: true });
  assert.equal(trace.events[1].status, "interrupted");
  assert.deepEqual(trace.events[1].arguments.requested.fields, { path: "/pending" });
  assert.equal(trace.events[1].result, undefined);
  assert.doesNotMatch(JSON.stringify(trace), /PRIVATE_ERROR|effective/);
});
