# OpenAI-compatible profile API

The API Server exposes existing Pi profiles through Chat Completions and Responses, with text output and text/image/document input. This is independent of Applications, identity keys, handlers and session rollover.

| Method | Direct path | Console proxy path |
| --- | --- | --- |
| GET | `/v1/models` | `/api/pi/v1/models` |
| POST | `/v1/chat/completions` | `/api/pi/v1/chat/completions` |
| POST | `/v1/responses` | `/api/pi/v1/responses` |

Use the existing API token in `Authorization: Bearer <PI_API_TOKEN>`. The Console proxy also preserves its existing session authentication. No extra credential is created. Configure TLS, authentication and network policy before exposing either service. Disable buffering in any external reverse proxy for SSE; the application sends `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` but cannot control infrastructure buffering.

## Profiles and execution

`model` is required and selects an exact Pi profile name, including `default`. It never selects a provider model. Names follow `[A-Za-z][A-Za-z0-9_-]{0,63}`. Missing profiles return HTTP 404 with `model_not_found`. Model discovery publishes only IDs, `object`, `owned_by: "pi"` and `created: 0` (a stable sentinel because profile creation times are not recorded).

The first request for a profile launches a resident SDK worker directly, without an intermediary Pi CLI, loading that profile's environment, credentials, instructions, extensions, Skills and tool policy. Later requests reuse the process, not its conversation. Named-profile Nono settings are enforced without an unsandboxed fallback. Shared packages remain root-owned. Execution requires the modern Pi SDK APIs available in Pi 1.5.2; worker initialization fails closed if the host lacks them. To restore the legacy launcher, set `"workerLauncher": "cli"` in `api-server.json` and restart the API. The default is `"direct"`. Requests are not retried using the other launcher.

The worker creates a new `SessionManager.inMemory()` and executing session for every compatibility request, reloads extension factories and disposes the session before accepting the next job. User and assistant history is restored as native structured messages, not a text transcript. There is no persistent chat transcript and no conversation reuse between calls, including simultaneous calls to one profile. Profile resources remain durable and **tools can have side effects**.

System and developer messages map to ordered request-scoped system-prompt additions. Pi has no distinct developer role: both roles have the same instruction level. Instruction messages are hoisted out of conversational history in their original relative order; Responses top-level `instructions` is appended last. These additions do not replace the profile prompt, SOUL, Guardrails or tool declarations. They are not native system loadout snapshots, which would otherwise change active tools when restoring history.

The final conversational message must contain user text or attachments. Assistant-prefill, instruction-only and assistant-terminal histories are rejected, not repaired with a synthetic prompt. Typical SDK `messages`/string `input` requests and explicit prior output followed by a user message are supported.

## Resident worker lifecycle

Compatibility requests, client-tool continuations, Console chat and Application Direct execution share one serialized lane per profile. Different profiles can execute concurrently in separate processes. Statefulness remains an endpoint/session choice: compatibility and stateless Direct requests receive fresh in-memory transcripts; stateful chats reopen their native session file, including after process expiry. Application identity/context environment is request-scoped and cleared between jobs.

Workers start only when needed; profiles are not preloaded. In the **root agent `.env`**, configure:

```dotenv
PI_API_WORKER_IDLE_TIMEOUT_SECONDS=600
```

The default is 600 seconds. The server rereads this setting every 60 seconds after the first worker use; no restart is required. Removing it restores the default. Invalid, non-positive or unreadable values keep the last valid timeout and produce a safe warning. Expiry is measured after job cleanup and never interrupts active work, queued reservations or a pending client-tool continuation. The next request starts a fresh worker. Shutdown, active cancellation and transport failure terminate the worker process group; actions are never automatically replayed. Cancelling a queued request does not terminate the job ahead of it.

Each profile accepts up to 64 active/queued reservations; excess requests return HTTP 429 (`worker_capacity`). A client-tool exchange holds its profile lane through its continuations, so ordinary requests for that profile wait. Client-tool policy/capacity/lifetime limits below still apply. There is no global worker-count/RAM cap: memory grows with profiles used within the idle window; choose the timeout accordingly.

Before reuse, the server fingerprints root/profile configuration and resource metadata, including installed extension entrypoints, extension directories, shared libraries and configured Skill/prompt/theme paths. Changes recycle the worker before its next job. Idle-timeout-only changes do not recycle it. Session transcripts and personal memory are not part of this signature. Extension factories are reloaded for each job rather than retained across identities; extensions must still release their own background resources during session shutdown. Cleanup errors, timed-out custom memory handlers, detected residual resources/process-state changes, and custom provider/virtual-router registration prevent reuse. The response is not replayed: the process group is reaped and a later job boots another worker. Direct Context Memory stays in the request's system prompt, not a native transcript message. See the [isolation audit](../../docs/profile-worker-isolation-audit.md) for extension ownership, checks and exceptions. Arbitrary third-party extension code is trusted executable code, not an additional JavaScript sandbox.

A deterministic localhost-provider HTTP test exercises Nono, both compatibility endpoints and SSE, Direct stateful/stateless execution, session chat, ack/webhooks, process reuse and expiry. With every shipped extension loaded, an illustrative local run measured **3,723 ms cold**, **183 ms warm**, and **3,199 ms after expiry**. These are individual mock-provider measurements, not production latency guarantees or a benchmark of real models.

## JavaScript

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.PI_API_TOKEN,
  baseURL: "http://127.0.0.1:8767/v1",
  // Alternative: https://pi.example.com/api/pi/v1
});

const completion = await client.chat.completions.create({
  model: "support",
  messages: [
    { role: "system", content: "Answer briefly." },
    { role: "user", content: "My name is Ada." },
    { role: "assistant", content: "Hello, Ada." },
    { role: "user", content: "What is my name?" },
  ],
});
console.log(completion.choices[0].message.content);

const stream = client.responses.stream({
  model: "support", input: "Hello", store: false,
});
for await (const event of stream) {
  if (event.type === "response.output_text.delta") process.stdout.write(event.delta);
}
console.log((await stream.finalResponse()).output_text);
```

Chat streaming uses `stream: true`; `stream_options: { include_usage: true }` requests a final usage-only chunk. Chat streams terminate with `[DONE]`. Responses streams use typed lifecycle events with sequential `sequence_number` values and terminate with `response.completed`, `response.incomplete` or `response.failed`, not `[DONE]`.

## Python

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["PI_API_TOKEN"],
    base_url="http://127.0.0.1:8767/v1",
)
response = client.responses.create(model="support", input="Hello", store=False)
print(response.output_text)

with client.responses.stream(model="support", input="Hello", store=False) as stream:
    for event in stream:
        if event.type == "response.output_text.delta":
            print(event.delta, end="", flush=True)
    final_response = stream.get_final_response()
```

## Request-scoped tool choice

Both POST endpoints support these `tool_choice` values:

- Omitted, `null` or `"auto"`: keep the profile's existing tool and Skill behavior.
- `"none"`: no agent tools or Skill catalog. The profile's model, instructions, SOUL and Guardrails remain unchanged.
- `allowed_tools` in `"auto"` mode: intersect exact names with the tools already active for this profile and request. Unknown, inactive and unauthorized names do not activate any tools. An empty list allows none. The model may answer without calling a tool.

Chat Completions request field:

```json
{"tool_choice":{"type":"allowed_tools","allowed_tools":{"mode":"auto","tools":[{"type":"function","function":{"name":"read"}}]}}}
```

Responses request field:

```json
{"tool_choice":{"type":"allowed_tools","mode":"auto","tools":[{"type":"function","name":"read"},{"type":"function","name":"view_file"}]}}
```

A restricted request includes the Skill catalog only if the effective Pi tool list includes a reader (`read` or `bash`). A delegated client function is not a Skill reader. The restriction controls the Pi tool registry and Skill catalog, not instruction text already present in the history or the capabilities of tools explicitly allowed (for example, `bash` still runs under the profile's sandbox policy). Ordinary compatibility requests do not expand `/skill:` commands. No changes persist to the profile or the next request.

Only named function references are supported. `"required"`, `allowed_tools` with mode `"required"`, and forced single-tool choices return HTTP 400. An allowlist never registers new tools; Responses client functions still need declarations and explicit profile approval. A pending client-function exchange inherits its initial choice if the continuation omits it and returns HTTP 409 if the caller tries to change it.

## Other client options are ignored by default

No compatibility header or client-specific setting is required. Both POST endpoints accept and discard additional top-level options rather than returning `unsupported_parameter`. In particular:

- Client-owned `tools` are ignored unless the profile explicitly enables Responses client functions below. Chat Completions always ignores client-owned tool definitions. `parallel_tool_calls`, legacy `functions` and `function_call` are ignored. `tool_choice` can only narrow the applicable tool set, as documented above.
- Generation controls such as `temperature`, `top_p`, `top_k`, token limits (`max_tokens`, `max_completion_tokens`, `max_output_tokens`), penalties, seed, stop sequences and reasoning settings are ignored. The profile's configured provider/model and runtime settings remain unchanged. A caller-supplied token limit is not enforced.
- Output preferences such as structured `response_format` / `text.format`, log probabilities, modalities, audio options and `include` are ignored. The API still returns text without a JSON/schema guarantee or reasoning output.
- `n`, `store`, `background`, `truncation`, service-tier preferences and unknown provider-specific options are ignored. Ordinary calls still produce one synchronous, stateless response without storage, even if the caller asks otherwise. An explicitly enabled client-tool exchange retains only its bounded, temporary execution state until its outstanding calls finish or expire.
- `user` and `safety_identifier` are ignored, including client-specific object values. They do not control identity routing, moderation or policy.

Ignored options are not parsed, validated, forwarded to the worker or applied to profile settings. HTTP body limits still cover the entire request, including ignored options. Core fields and actual conversation content remain validated. Stored-context references, tool-result input and unsupported content types are **not** ignored because doing so would silently lose conversational context.

This allows Open WebUI to send its built-in tool definitions and automatic-task generation settings unchanged. By default Open WebUI tools remain unused, while Pi profile tools stay active. Profiles can opt into delegated Responses functions without modifying Open WebUI. Automatic titles, tags and suggestions still make additional agent calls and consume tokens; accepting their output-format preference does not guarantee JSON output.

## Delegated client functions (opt-in, Responses only)

This feature is **disabled by default**. Existing profiles, Chat Completions, ignored client preferences, and ordinary stateless execution keep their previous behavior. Enable it explicitly in the selected profile's `settings.json` (merge with existing settings):

```json
{
  "profile": {
    "clientTools": {
      "enabled": true,
      "allowedTools": ["view_file"],
      "timeoutMs": 120000,
      "maxCalls": 16
    }
  }
}
```

Only named, approved function definitions are registered for the current execution. Unapproved functions and hosted tool types are not activated. Tool definitions use standard Responses `tools` schemas; nested Chat-style function definitions are accepted on this Responses path too. No special compatibility header is required. Schemas and arguments have complexity/size limits; external schema references are rejected.

Approved tools are model-only tools registered privately as `client__<name>`, preventing invocation from codemode scripts. Names that collide with profile tools are rejected. Profile `tool_call` hooks still validate/block/mutate their arguments before any executable client call is returned. Hook authors can match the private `client__view_file` name. Internal tools and their results stay private; the profile's selected model, settings, credentials, instructions, and persistent tool activation are not replaced.

When the agent requests a client function, `/v1/responses` returns standard `function_call` output items, including `call_id`, `name`, JSON `arguments`, and item IDs. A function-only output is valid and does not contain a fabricated assistant text message. SSE emits standard item/argument events and `response.completed` for that protocol leg. Arguments are exposed only after SDK validation and profile authorization, not directly from unvalidated model deltas.

The client executes its own function and sends the result back, for example:

```json
{
  "model": "support",
  "tools": [{
    "type": "function",
    "name": "view_file",
    "parameters": {
      "type": "object",
      "properties": { "file_id": { "type": "string" } },
      "required": ["file_id"]
    }
  }],
  "input": [{
    "type": "function_call_output",
    "call_id": "<issued-call-id>",
    "output": [{ "type": "input_text", "text": "Extracted document content" }]
  }]
}
```

Explicit full history, as used by the default Open WebUI workflow, is also accepted. Preserve the original request context and issued function names/arguments. Completed historical function exchanges can be replayed before a later user question; they do not execute again. An unknown or expired unfinished exchange never starts a replacement execution. All currently issued results must be returned together; sequential tool execution may require additional standard response/result legs.

Results may be strings or text/image content arrays. Image results retain existing image decoding, size, and profile blocking policies; private/authenticated file URLs are not fetched using Open WebUI credentials. `status: "failed"` becomes a failed SDK tool result so the model can explain the client error. Display-only `files`/`embeds` metadata does not become model instructions. The accepted client function definitions cannot change during an outstanding exchange; they can be omitted on a continuation.

The same Nono/profile worker and in-memory SDK session wait for the result, retaining private internal history and native file bindings. Internal actions are not rerun to reconstruct context. Worker state is scoped to the authenticated installation, profile, and opaque outstanding call IDs—not just the profile name. Concurrent resumes, forged/cross-profile results, changed original context, and conflicting results fail explicitly. This is not general conversation storage: `previous_response_id`, response retrieval, and generic stateful Responses remain unsupported.

Usage is returned as deltas across protocol legs. Their sum matches the authoritative SDK ledger; internal-tool usage recorded after a parallel batch completes appears in a later leg rather than being counted twice. A successful leg handoff retains its worker; disconnect before a successful handoff cancels it. Server shutdown, expiry, or policy changes cancel retained execution. General initial-request idempotency is not provided; do not automatically replay server actions after an expired exchange.

Limits: four retained client-tool exchanges globally, two per profile (with one executing profile lane), a 60-second initialization deadline, and a ten-minute maximum execution lifetime. `timeoutMs` defaults to 120 seconds per active/waiting leg (allowed range 5–300 seconds). `maxCalls` defaults to 16 (allowed range 1–32), bounding delegation rounds as well. Existing request/context/attachment limits remain in force. At most 16 approved tool definitions are accepted, with a 256 KiB aggregate schema budget, 64 KiB arguments, and bounded schema/argument depth. No background worker or policy watcher starts while the feature is unused. Disable the policy to roll back activation; pending executions are cancelled on the next request or within the five-second policy check interval.

### Open WebUI with Docling

Leave Open WebUI unchanged. Docling extracts the document; Open WebUI offers `view_file`, executes the returned call against its own file store, and returns the extracted text to Pi. No Open WebUI key, file URL callback, Pi-side vector store, or new upload endpoint is needed.

For a Slim deployment using **Bypass Embedding and Retrieval**, approve `view_file` first. Query/retrieval functions can require embeddings and vector storage; do not approve them until those prerequisites are configured. This delivers extracted content, not the original PDF's page images; direct native `input_file` support remains a separate input path.

## Images and documents

Images are native Pi image blocks, not base64 dumped into a text prompt. Both current and historical user messages retain images. PNG, JPEG, GIF and WebP are supported. The profile must permit image input; `images.blockImages` still returns `image_input_disabled` before starting the public stream. For non-Codex APIs, the model catalog must declare image support or the API returns `unsupported_image_model`. Codex accepts the native visual input attempt even when catalog metadata says only `text` (or omits image capability), and the backend validates the selected model's actual support. This avoids false rejections from custom model definitions that default to text-only. The Codex bridge uses a request-local copy of the model's capability metadata to prevent the SDK from replacing actual images with text-only placeholders, and verifies that native image parts survive serialization and payload-policy hooks. No model selection or catalog settings are mutated. Pi's image decoder validates the payload, and image resizing follows the profile settings and selected model limits. Attachments are accepted only in user messages; attachment-only user turns are valid.

Chat image example (replace `<base64>` with actual data):

```json
{
  "model": "support",
  "messages": [{ "role": "user", "content": [
    { "type": "text", "text": "Describe this image." },
    { "type": "image_url", "image_url": { "url": "data:image/png;base64,<base64>", "detail": "auto" } }
  ] }]
}
```

Responses image parts use `{ "type": "input_image", "image_url": "data:image/png;base64,<base64>" }`. `detail` is accepted as an advisory field; Pi controls image processing.

### Native files through Codex (preferred for Codex profiles)

When the selected profile uses Pi's `openai-codex-responses` API, documents are sent as **native `input_file` parts with their original bytes** through that same provider. The default destination is `https://chatgpt.com/backend-api/codex/responses`, using the profile's existing Codex authentication. There is no standalone `api.openai.com` client, separate API key, `/v1/files` upload or provider/model switch.

This works for both public protocols: Chat `file` parts and Responses `input_file` parts are normalized into the same Codex-native request. No special header or Open WebUI setting is needed. File `detail: "auto" | "low" | "high"` is preserved when supplied.

Pi 1.5.2's base message union cannot represent a file block. The bridge therefore keeps request-local file bindings alongside authoritative user/assistant history and replaces their internal markers at the final provider-payload boundary. It wraps the existing SDK stream function and exposes the expanded native file parts to existing provider-payload policy hooks, preserving profile instructions, authentication, internal tools, usage and cancellation. It never reattaches original files after a policy hook removes them; filtered-out required files fail explicitly. Text-only input guardrails do not automatically inspect binary document contents: document-content policies must inspect the native file parts or reject them. Files are reattached during tool turns, retries and compaction requests; internal markers and base64-as-text prompts are not sent to the model. Missing file context or a switch to an incompatible transport fails explicitly instead of silently dropping attachments.

On this path, **Python, Poppler, OCR and local Office parsers are not used to read documents**. Codex performs the file processing. A PDF with only page images can be interpreted by the model; it does not require a local text layer. Because PDF processing includes visual input, the profile must permit images for native PDFs too. The same Codex rule applies: catalog modality defaults do not block the request locally; the backend determines whether the selected model can process it. A genuinely unsupported model may still reject the request upstream.

Real end-to-end validation through our local `/v1/responses` endpoint succeeded with PDF, an image-only PDF, XLSX (including caller-supplied history), DOCX and CSV on `gpt-6.1-sol`. The byte-identical native file parts and the `chatgpt.com` destination were checked before transmission; the responses returned the expected file-only values. See [the evidence and reproduction procedure](CODEX-NATIVE-FILES.md).

Other file types are forwarded unchanged on the Codex path, but acceptance, parsing, context limits and fidelity remain model/backend capabilities. Spreadsheet ingestion is not an Excel engine: do not assume exact cell addressing, recalculated formulas or unrestricted full-workbook access. If a native Codex request fails, it is **not** silently retried through local extraction or a standalone OpenAI endpoint.

### Extraction fallback for other profile APIs

For profiles using a different API, documents retain the existing conversion to user-role text inside the selected profile worker, including Nono when enabled. Supported fallback formats:

- PDF: the real text layer, extracted by Poppler (`pdftotext`). Scanned/image-only PDFs fail with `document_text_missing`; perform OCR first or send page images to a vision-capable profile. Embedded diagrams/images are not rendered automatically.
- XLSX: sheet names, cell addresses, text, raw values, formulas and available cached results. Formulas/macros are never executed or recalculated. Styles, charts and date/number formatting are not rendered.
- DOCX: main-body paragraphs and tables. Headers, footers, embedded images and full layout fidelity are outside this extractor's scope.
- PPTX: slide text in presentation order, without slide rendering, notes or embedded images.
- UTF-8 TXT, Markdown, CSV, TSV, JSON and XML: decoded as text, without evaluating embedded content. Legacy binary XLS/DOC and password-protected documents are not supported.

Responses document example:

```json
{
  "model": "support",
  "input": [{ "role": "user", "content": [
    { "type": "input_text", "text": "Summarize this workbook." },
    { "type": "input_file", "filename": "report.xlsx", "file_data": "<base64>" }
  ] }]
}
```

`file_data` accepts raw base64 (provide a filename) or a MIME-qualified base64 data URL. Chat uses `{ "type": "file", "file": { "filename": "report.pdf", "file_data": "data:application/pdf;base64,<base64>" } }`. Images and multiple documents may be combined in one request. On the fallback path, extracted documents are labeled in user context. On the Codex path, original bytes are attached as native file content instead. Pi does not store the originals on disk or stage editable files for agent tools. Attachment failures never silently drop a file; the provider's own data-handling policies still apply.

Image URLs and `file_url` can reference publicly reachable HTTPS content. Downloads reject credentials, nonstandard ports, redirects, compressed HTTP bodies, loopback/private/link-local/reserved addresses and unsafe DNS results. The checked DNS address is pinned to the actual connection. No Pi API token, cookies or other ambient credentials are forwarded to attachment hosts. Each download has a 20-second deadline.

Open WebUI may already extract uploaded PDF/Office documents into retrieval context; that text remains supported without document dependencies in Pi. For direct file input, the UI/client must send the bytes or a public URL. A private Open WebUI `/api/v1/files/...` URL or an OpenAI `file_id` is not an attachment payload the Pi server can access automatically. Send `file_data` or let the client extract its own attachment; IDs are explicitly rejected with `unsupported_file_reference` rather than guessed, ignored or fetched with unrelated credentials.

### Fallback document runtime prerequisites

These prerequisites apply only to the non-Codex extraction fallback, not native Codex file input. Office document extraction requires **Python 3**, using only its standard library. PDF extraction additionally requires **Poppler's `pdftotext`**. These must exist in the Pi runtime/container and be accessible under the named profile's existing Nono policy. On Linux, the worker prefers `/usr/bin/python3` over environment shims. No dependencies are installed automatically and no additional profile sandbox permissions are granted.

For example, an administrator can include `python3` and `poppler-utils` in a Debian/Ubuntu runtime image. A missing executable produces `document_extractor_unavailable` (HTTP 503). This is an operational prerequisite, not permission for the API to install software or modify a container.

The extractor runs as a short-lived subprocess within the request's process group, with a 25-second deadline. On POSIX it also limits address space to 512 MiB and CPU time to 20 seconds. Office archives are bounded by entry count and expanded size; traversal paths, symlinks, encryption, duplicate entries, DTDs and entities are rejected. No archive is extracted to the filesystem, and PDF bytes are piped to Poppler without temporary files.

## Supported input and limits

- Chat `messages`: `system`, `developer`, `user`, `assistant`, with string content or `text` parts; user content also accepts `image_url` and `file` parts.
- Responses `input`: a string or message list. Text parts use `input_text`; user messages also accept `input_image` and `input_file`. Previous assistant output messages can use `output_text` with empty annotations/logprobs. Item IDs, status and phase are caller-owned transport metadata, never server lookup keys.
- `stream` is boolean. Chat `stream_options.include_usage` is a validated boolean when streaming; other stream options are ignored. For non-streaming requests and Responses, `stream_options` is ignored.
- Responses supports top-level string `instructions`. Non-null `previous_response_id` and `conversation` are rejected in both protocols: send explicit history in `messages` or `input` instead.
- `metadata`: at most 16 string entries, keys up to 64 characters, values up to 512 characters. Responses echoes it; Chat accepts it without storage or identity routing.
- At most 100 messages, 1,000 parts per message and 300,000 total text characters, including instructions, fallback-extracted documents and resize notes. Native Codex document content is not locally extracted or counted as text characters; the attachment byte limits and Codex's own context limits apply. Extracted text is never silently truncated.
- At most 10 attachments per request, 10 MiB per attachment and 20 MiB aggregate decoded attachment bytes, including history. Images must be no larger than 16,384 pixels on either axis or 40 megapixels. Encoded image bytes do not count as prompt-text characters.
- Compatibility POST JSON bodies are limited to 32 MiB to accommodate base64 overhead, consistently at the direct API, Console proxy and worker transport. Other existing API routes retain their own limits. External ingress/body limits may still require deployment-specific configuration.
- Visible output is bounded to 16 MiB. Worker frame, transport and writable backlog limits prevent unlimited pending output. Initialization has a 60-second deadline and each blocked SSE drain has a 30-second deadline. A caller disconnect cancels the agent and active profile worker process group; force termination follows a one-second grace period when needed.

Except for explicitly enabled Responses client function exchanges described above, actual tool calls/results in history and non-message Responses input items remain rejected rather than discarded. Audio/video parts and unsupported attachment formats/references remain unsupported. Unknown nested message/content fields and malformed supported fields also remain errors. Response retrieval/storage, server-managed conversations and WebSocket transport are not implemented. Profile-owned internal tools remain available; their calls and results are not exposed as client-owned function calls.

## Output, usage and failures

All assistant text is exposed incrementally, including narration before internal tools. Non-empty assistant turns are separated by two newlines in both JSON and SSE. Responses currently merges these turns into one output message. Reasoning blocks and raw tool results are never part of visible output. Terminal success waits for full Pi settlement, including automatic continuations and retries. During execution, an open SSE stream sends a keepalive comment every 15 seconds when the connection can accept writes. The comments do not add assistant text or protocol events, and do not change client timeouts that limit the total request duration. JSON responses are unchanged.

If an extension rewrites already-streamed text instead of preserving its prefix, the request fails with `output_rewritten`; it never reports a contradictory successful final response. This applies to JSON too so both modes have the same policy. Extensions that require arbitrary completed-message rewrites are not compatible with this incremental-output mode.

Usage is derived from Pi's authoritative execution ledger across model turns, retries, compaction and reported nested tool work. Restored assistant history has zero usage. Mapping: input = uncached input + cache reads + cache writes; cached = cache reads; output includes reasoning; reasoning is a subset, not added again to the total. Nested calls are counted through their already-aggregated parent tool usage, never counted twice. Work not reported by a tool cannot be inferred.

A model output limit maps to Chat `finish_reason: "length"` and Responses `status: "incomplete"` with `max_output_tokens`. Runtime/provider errors and deferred provider responses are failures, not successful completion. Empty/non-text-only results fail outside this text-output scope.

Errors use `{ "error": { "message", "type", "param", "code" } }`. Statuses include 400 (validation), 401 (API bearer authentication), 403 (client policy), 404 (profile), 409 (invalid/stale client continuation), 413 (bounds), 415 (content type), 424 (provider authentication), 429 (provider usage limits or worker/client-exchange capacity), 500 (server) and 502 (execution). SSE headers are delayed until worker initialization succeeds. After headers, Chat emits an error frame followed by `[DONE]`; Responses emits `response.failed`. Neither emits normal terminal success afterward. With the validated SDK versions, JavaScript `finalResponse()` returns the failed object; Python exposes `response.failed` while `get_final_response()` raises because no completed event arrived. Inspect failure events rather than treating partial text as success. Client errors never include subprocess stderr, provider diagnostics, credentials or prompts. Server diagnostics use safe operation/profile/error codes only.

### Direct Compatible API

In the Console, open **Administrative Settings → Direct Compatible API** to inspect authenticated Chat Completions and Responses calls. The default date range is three hours before opening the tab through one hour after, in the browser's local time. Select one or more endpoint and outcome chips, or choose a profile from the dropdown (default: all profiles). The Calls list updates automatically, and the Workflow panel shows the request, validation, Pi execution, and response stages that actually ran. The Details panel shows captured JSON for the selected stage. Streaming logs consolidate output instead of saving every frame, and show available partial text after a disconnect. A stream can fail or disconnect after sending HTTP status `200`.

The latest 5,000 finished or disconnected calls retain metadata across restarts, separately from Application logs. Workflow details are retained for up to 500 recent calls; older records remain available without payloads. These details can include prompts, conversation history, and model output. Capture is bounded and marks omitted or truncated values. Request headers, common credential fields, and attachment bytes and URLs are excluded, but sensitive text in prompts or model output may still be recorded. Requests rejected before reaching the API, failed API-key checks, and `/v1/models` requests are not recorded.

The bearer-authenticated API exposes `GET /api/openai-api-logs` for summaries (the `endpoint` and `outcome` filters accept comma-separated values), `GET /api/openai-api-logs/calls/:id` for details, and `GET /api/openai-api-logs/stream` for live change notifications. The notification stream contains call IDs only.

### Request-scoped latency diagnostics

For an authenticated `POST /v1/chat/completions` or `POST /v1/responses` using ordinary model execution, add `X-Pi-Trace-Latency: 1`. This works with either JSON or SSE output. The response includes `X-Pi-Trace-Id`, which matches the completion/response ID and the `id` in a single `[pi-api-latency]` JSON line in `~/.pi/agent/api-server.log` when running the managed API. No latency record is emitted without the header. Client-tool exchanges are not covered.

- `queueMs`, `dispatchMs`, `untilReadyMs`: actual lane wait, elapsed time to dispatch, and elapsed time to a prepared session. `worker` indicates cold or reused; `launcherPid` identifies the process launched by the gateway, while `execution.workerPid` identifies the worker inside the launcher. `execution.agentInitMs` measures in-worker session preparation; it does not include process boot. `workerBaselineMs`, when present, is the cold worker's post-ready resource fingerprint.
- On a traced first job, `launchPrepMs` covers gateway-side launch preparation (including direct Nono policy validation). Worker-side `nodeToEntryMs` measures Node startup through entry evaluation, `sdkSetupMs` covers SDK resolution and loader setup, `sdkImportMs` measures SDK evaluation, and `workerModulesMs` covers the resident worker and loader imports. `nodeToFirstJobMs` is cumulative from Node startup through receipt of the first job, not an additional duration. These fields do not isolate the Nono wrapper's own runtime; unmeasured time can also include process launch, scheduling, IPC and fingerprinting. No boot timings are attached to later jobs.
- `execution.promptMs` covers the full agent run, including extensions, tool calls and retry waits. `execution.firstModelStartMs` is measured from prompt start. `execution.modelActiveMs` measures wall time with at least one active SDK model stream; `modelStreams` and `modelStreamsCompleted` indicate coverage. SDK auth, transport, retries and provider processing can contribute to this metric: it is **not** pure model inference time. Tool execution or pauses outside model streams can contribute to the difference between prompt and model time.
- `untilFirstTextMs`, `untilResultMs`, `untilIdleMs` and `totalMs` are gateway milestones since trace start (after payload normalization). `execution.sessionCleanupMs` covers non-prompt session bookkeeping and shutdown. Missing fields mean the stage was not observed. `outcome` records success, error, or disconnect/abort; `retired` describes the worker decision at idle, when observed.

The record contains generated IDs, process IDs, fixed labels and numbers only. Prompts, responses, credentials and raw provider diagnostics are not logged.

Explicit provider quota/usage-limit failures (including Codex's `The usage limit has been reached` and SDK quota codes) return HTTP **429 Too Many Requests**, `type: "rate_limit_error"` and `code: "provider_usage_limit_exceeded"`. The fixed public message advises waiting for the provider limit to reset or reviewing the provider's plan/quota. This is distinct from local worker/client-exchange capacity errors and from invalid provider credentials; it does not trigger credential replacement, provider fallback or server-action replay. If SSE has started, HTTP remains 200 and the same safe category appears in its failure event. Provider bodies, private quota details and SDK diagnostic messages are not forwarded. A generic 429 without an explicit quota indication is not assumed to mean an exhausted plan.

If the profile's configured model cannot be selected, execution stops before sending the prompt to a fallback model. The compatibility API reports `profile_model_unavailable` (HTTP 502), and Console chat displays the same actionable message: select a model in the profile's provider catalog or restore the missing entry in `models.json`. Raw worker or provider errors are not shown in the Console chat stream. In synchronous Application requests (`POST /api/message/app/:slug` with result mode), this is a server-side configuration failure: HTTP 500 with `error.code: "profile_model_unavailable"`. Retrying the same request will not fix the configuration. Application ack mode still returns HTTP 202 before execution.

Provider credential failures (including rejected OAuth refreshes and invalid/missing API keys) return HTTP **424 Failed Dependency**, `type: "authentication_error"` and `code: "provider_authentication_failed"`, with guidance to sign in again or update the profile's provider API key. They do not mean the compatibility API's Bearer token is invalid: that remains HTTP 401 with `invalid_api_key`. If SSE has already started, HTTP remains 200 and the same safe error code/type appears in the Chat error frame or Responses `response.failed` event, including client-tool exchanges. Raw SDK/provider messages and OAuth response bodies never cross this boundary. Unknown execution failures retain their generic error, and transient OAuth/network failures are not automatically labeled invalid credentials. No automatic sign-in, cross-profile credential fallback or server-action replay is performed.

## Local validation

No paid model calls are necessary. Contract/SDK/proxy tests use deterministic localhost fixtures:

```bash
npm run test:extensions
npm run build:web
PI_OPENAI_TEST_CLI=/absolute/path/to/pi/dist/cli.js \
PI_OPENAI_TEST_NONO=1 \
node --experimental-strip-types --test tests/openai-worker-integration.test.ts tests/openai-codex-worker.test.ts tests/openai-client-tools-worker.test.ts tests/profile-worker-api.test.ts
```

The Codex worker test uses a deterministic localhost Codex mock, verifies native current/history files through an internal tool loop under Nono, and deliberately removes Poppler from PATH. The extraction-fallback integration test uses a temporary Pi root, tests default/named/Nono execution, verifies native image/text history, PDF/XLSX extraction, image payloads above 1 MiB, vision capability errors, credential separation, concurrent conversation isolation, internal tool turns, usage, cancellation and profile tool policy, rejects failed sandbox startup, runs isolated profile creation/resource commands and checks that no profile-local package trees or persistent transcripts are created. Without `PI_OPENAI_TEST_CLI` it is explicitly skipped. `PI_OPENAI_TEST_NONO=1` requires an already-installed Nono; it never installs it.

Compatibility was validated locally with Pi 1.5.2, JavaScript `openai` 7.15.0 and Python `openai` 2.48.0: discovery, both JSON protocols, both SSE protocols, JavaScript `finalResponse()`, Python `get_final_response()` and image/file request serialization. Attachment tests additionally exercise real PDF/Office extraction, limits and SSRF protections without external network requests. SDKs are optional test-only dependencies; unavailable SDK checks are reported without automatic installation. Proxy tests exercise the same streaming gateway used by the Next route, including downstream body cancellation; external proxy/network buffering requires deployment-specific verification.

Live Codex validation is explicitly opt-in and consumes the existing Codex subscription's quota. It is skipped by ordinary test runs and never uses a standalone OpenAI API key:

```bash
PI_CODEX_LIVE_TESTS=1 \
PI_CODEX_SDK_ENTRY=/absolute/path/to/pi/dist/index.js \
node --experimental-strip-types --test tests/openai-codex-live.test.ts
```

Run this from a repository checkout with local Codex credentials and the supported Pi SDK. `PI_CODEX_LIVE_MODEL` can select an existing Codex model for the validation without mutating profile settings. Only synthetic files are sent; agent tools are disabled and Poppler is deliberately unavailable during the test. Do not treat a mocked transport test alone as evidence of real backend file support.
