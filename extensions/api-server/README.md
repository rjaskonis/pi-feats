# Pi API Server Extension

HTTP server for pi with CLI-compatible persistent sessions.

## Control

```bash
pi api start
pi api stop
pi api status
pi api restart
```

Use [`pi services status` or `pi services restart`](../../README.md#guardrails-and-service-management) to manage the API, Console, and Pulse together from the default Pi runtime. Use `GET /api/health` to check HTTP readiness; the CLI status table only reports process state.

`start` creates `~/.pi/agent/api-server.json` when absent and generates its `apiToken`. Existing `api` settings are migrated automatically from `settings.json`. Runtime state and logs are stored at:

```text
~/.pi/agent/api-server.state.json
~/.pi/agent/api-server.log
```

## Configuration

```json
{
  "host": "0.0.0.0",
  "port": 8767,
  "apiToken": "automatically-generated-token",
  "cors": { "origin": "*" }
}
```

Restart with `pi api restart` after changing host, port, or CORS. If Chrome still shows **Connected** but an existing Pi session can no longer use Pi Agent Browse after the API restart, start a fresh session in the same profile rather than pairing again.

## Authentication

Every endpoint except health requires:

```http
Authorization: Bearer <apiToken>
```

### Console proxy access

A standard Docker deployment exposes the Console proxy at `/api/pi`. It accepts either an authenticated Console session or the same API bearer token, then forwards the request to the local API Server. This makes the complete management API available without exposing the API Server port directly:

```text
https://pi.example.com/api/pi/profiles
https://pi.example.com/api/pi/applications
```

Use the proxy base URL as the remote client base:

```dotenv
PI_FEATS_API_URL=https://pi.example.com/api/pi
PI_FEATS_API_TOKEN=...
```

Management endpoints use `/api/...` paths when accessed directly. The [OpenAI-compatible profile API](OPENAI.md) uses `/v1/...` directly or `/api/pi/v1/...` through the Console proxy.

## OpenAI-compatible profile API

`GET /v1/models`, `POST /v1/chat/completions` and `POST /v1/responses` expose profiles as model IDs, using the existing bearer token. Both POST endpoints support complete JSON and incremental SSE, caller-owned text/image/file history, real usage and stateless execution with profile isolation and Nono. Codex-backed profiles send documents as native `input_file` parts through the existing Codex transport, without a standalone OpenAI API or local document extraction. Other profile APIs retain the PDF/Office/text extraction fallback. Images and native PDFs require a vision-capable profile; only the extraction fallback requires the documented Python/Poppler prerequisites. See [the contract, SDK examples and limitations](OPENAI.md).

## Endpoints

```text
GET  /api/health
POST /api/sessions/:sessionId/chat
POST /api/sessions/:sessionId/chat/stream
POST /profile/:profileName/api/sessions/:sessionId/chat
POST /profile/:profileName/api/sessions/:sessionId/chat/stream
```

Request body:

```json
{ "message": "Explain this project" }
```

`/chat` returns the complete response:

```json
{ "profile": "default", "sessionId": "abc", "response": "..." }
```

`/chat/stream` uses Server-Sent Events: `session`, `token`, and `done`.

## Agent activity in call logs

In Pi Console, open **Applications → Logs** or **Compatible API Calls**, select a call, then choose **View agent activity** at the end of its Workflow. The dialog shows a copyable JSON trace for that request, including Pi tool outcomes, the loaded skill catalog, and observable skill reads. A loaded skill is not evidence that the agent consulted it. For client tools on `/v1/responses`, the trace distinguishes a tool requested from the client from a result accepted in a later call.

Tool events include bounded previews. `arguments.requested` records the arguments observed before validation and tool hooks, not necessarily the effective arguments. `result` summarizes the final result delivered to the agent, which can be a runtime rejection rather than an executed tool's output. By default, `read` shows the requested path and read metadata, and `bash` shows the requested timeout and exit code when available. Raw commands, file contents, and terminal output are not captured by default. Client-tool previews distinguish `arguments.sent` from the result received on a later call.

To enable text previews for a controlled diagnostic, add an explicit allowlist to the selected profile's `settings.json`:

```json
{
  "profile": {
    "agentActivity": {
      "diagnostics": {
        "bash": { "arguments": ["command"], "result": ["output"] },
        "client:view_file": { "arguments": ["file_id"], "result": ["text"] }
      }
    }
  }
}
```

For `read`, the opt-in result field is `text`; for `bash`, `output` is combined terminal output. Other Pi tools can allowlist scalar fields from their structured result. The trace marks omissions, masking, and truncation. Binary data, attachment bodies, credential fields, and recognizable secrets are excluded or masked. Free-form text can still contain sensitive values with no recognizable format: enable it only for controlled inputs and outputs, then remove the allowlist to stop new text captures.

Activity follows the existing call-detail retention. The diagnostics policy affects the activity trace, not existing request and response snapshots. Traces are not added to inference responses or streams. Older calls do not gain the new fields retroactively.

## Application Direct Mode

`POST /api/message/app/:slug` supports Direct Mode for integrations that supply an Identity Key and a message. It resolves the Application's Identity Key mapping and bypasses application handlers.

```json
{
  "identityKey": "customer@example.com",
  "sessionType": "stateless",
  "history": [
    { "role": "user", "content": "My name is Ada." },
    { "role": "assistant", "content": "Hello, Ada." }
  ],
  "message": "What is my name?"
}
```

`sessionType` defaults to `stateful`, which creates or resumes a persistent Pi JSONL session. With `sessionType: "stateless"`, the server creates an in-memory Pi session for the request only and disposes it after responding. The optional caller-owned `history` becomes temporary prompt context, followed by the current user message; omitting it starts with no conversational context. A client-supplied `sessionId` is ignored in stateless mode; the server uses the active logical session for the resolved Application route. For sandboxed profiles, stateless calls run in an ephemeral Pi process under Nono with the same prompt context and no session transcript.

The Application message endpoint accepts complete HTTP request bodies up to 200 MiB. Account for base64 expansion when embedding file data in JSON.

## Sessions and profiles

Sessions are created in the same persistent location used by the CLI. For example, a session created through the API can be resumed with:

```bash
pi --session abc
pi profile n1 --session abc
```

Profiles follow the `profiles.ts` convention: `default` uses `~/.pi/agent`, while `n1` uses `~/.pi/agent/profiles/n1`.

Different sessions run in parallel. Concurrent requests to one session return `409 SESSION_BUSY`.

## Profile management

All routes below require Bearer authentication. Resource responses expose only metadata and status; they never return the contents of skills, tools, or extensions.

```text
GET    /api/profiles
POST   /api/profiles                         { "name": "work", "cloneFrom": "existing-profile" }
GET    /api/profiles/:profile
DELETE /api/profiles/:profile                 { "force": true }

GET    /api/profiles/:profile/settings
PUT    /api/profiles/:profile/settings        <settings JSON object>

GET    /api/profiles/:profile/soul
PUT    /api/profiles/:profile/soul            { "content": "..." }
GET    /api/profiles/:profile/refine
PUT    /api/profiles/:profile/refine          { "content": "..." }

GET    /api/profiles/:profile/resources/tools
GET    /api/profiles/:profile/resources/skills
GET    /api/profiles/:profile/resources/extensions
GET    /api/profiles/:profile/resources/:kind/:name
PATCH  /api/profiles/:profile/resources/:kind/:name  { "enabled": false }
```

`kind` is `tools`, `skills`, or `extensions`. Changes to resource state are persisted in the profile settings and apply when a profile runtime is loaded again. The `profiles` and `api-server` extensions are protected because they are required for profile and API operation.
