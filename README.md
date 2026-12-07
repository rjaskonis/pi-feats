# Pi Feats

> Production-oriented extensions for [Mario Zechner's Pi Coding Agent](https://github.com/badlogic/pi-mono): profiles, Nono sandboxing, guardrails, HTTP/API access, scheduling, Skills, remote runtimes, and a WebUI.

`pi-feats` turns the lightweight, extensible Pi Coding Agent into an operational workspace without replacing Pi's native configuration model. It adds persistent profiles, a policy-controlled sandbox, HTTP and browser interfaces, application runtimes, scheduled work, Git-backed Skill discovery, and command-line administration.

![Pi Feats: production features for Pi Coding Agent](assets/pi-feats-preview.png)

## Contents

- [Glossary](#glossary)
- [Features](#features)
- [Context Memory](#context-memory)
- [Command cookbook](#command-cookbook)
- [Included extensions](#included-extensions)
- [Installation](#installation)
- [Custom Docker deployment](#custom-docker-deployment)
- [Development](#development)
- [Security](#security)
- [Package layout](#package-layout)

## Glossary

| Term | Meaning |
| --- | --- |
| **Profile** | An isolated Pi workspace with its own settings, credentials, model state, sessions, `SOUL.md`, and optional local Skills. Extensions and packages remain in the shared default runtime. |
| **Sandbox** | A Nono policy that constrains a named profile's process, filesystem, network, and credentials. |
| **Application** | An integration runtime that accepts external payloads, routes them into Pi sessions, and can return an integration-specific response. |
| **Handler** | TypeScript code owned by one Application. Inbound handlers normalize payloads; outbound handlers shape responses; transforms enrich or modify data. |
| **Identity Key mapping** | A rule that maps an external identity to an Application profile and session strategy. A single `*` mapping can be an explicit fallback. |
| **Handoff** | Private context retained when an Application rolls a conversation into a replacement session. |
| **Guardrail** | An ordered policy instruction executed at an input, tool, or output lifecycle stage. |
| **Context Memory** | Bounded persistent operational and personal context loaded when a new session starts. |
| **Shared Skill** | A Skill stored in the main Pi agent directory and selectively exposed to profiles. |
| **Profile Skill** | A Skill stored in one profile directory and unavailable to other profiles unless explicitly copied or imported. |
| **Skill Source** | A Git-backed staging catalog. Synchronizing it discovers Skills but does not activate them. |
| **Pulse** | A persistent scheduled prompt, reminder, cron job, one-time job, or heartbeat bound to a profile and session. |
| **Remote Host** | A registered SSH target that runs its own Pi command, profiles, packages, and resources. |
| **Pi Console WebUI** | The authenticated browser operations cockpit for the API Server, profiles, Applications, Skills, Pulses, logs, and terminal. |

## Why Pi Feats?

Pi Coding Agent intentionally keeps its core lightweight and extensible. Pi Feats is a distributable extension package for operational and server-side deployments that need capabilities such as:

- isolated Pi Agent profiles and policy-controlled Nono sandboxing;
- guardrails across input, tool, and output stages;
- an HTTP API and authenticated operations WebUI;
- scheduled agents, Git-backed Skill distribution, and remote Pi runtimes;
- application routing for multi-user and integration workloads.

## Features

### Profiles and sandboxing

- Create, delete, list, open, and resume named Pi profiles.
- Keep profile-scoped settings, credentials, model catalogs, sessions, `SOUL.md`, Skills, and environment variables under `~/.pi/agent/profiles/<profile>/`.
- The default profile loads `~/.pi/agent/.env`; named profiles load only their own `.env`. `/reload` rereads the active profile's file before replacement extensions load, updating added/changed variables and removing previously injected variables deleted from the file. `/new` does not reread it. Invalid or unreadable files preserve the previous environment and report an error. Existing child processes are unaffected.
- Run named profiles through a [Nono](https://github.com/Anthropic/nono) policy while the default profile remains unsandboxed.
- Preserve native Pi state directly in the profile directory; profiles do not use a disposable credential runtime.
- Limit profile tools, shared Skills, and profile Skills through profile policy.
- Keep extensions and packages in the default runtime; named profiles load those shared resources read-only and never clone or install them.
- Load a profile-specific `SOUL.md` into every agent turn.
- Select the default provider and model for each profile from the Console. After changing it, administrators can roll over active Application sessions so subsequent conversations use the new model.

### Profile SSH

Profile SSH is an optional, isolated host-registration mechanism. It complements normal SSH rather than replacing a user's global `~/.ssh/config`, agent, or keys.

- Register, list, and delete SSH hosts for the active profile with `pi ssh add|list|delete <alias>`, or target a named profile with `pi profile <profile> ssh ...`.
- Store aliases, keys, and known-host entries under `<PI_CODING_AGENT_DIR>/.ssh/`, keeping profile credentials separate from the host user's SSH configuration.
- Require a hostname and IP address, display the scanned server fingerprint for explicit confirmation, and keep strict host-key verification enabled.
- Generate Ed25519 keys for modern servers and RSA-4096 keys with legacy compatibility settings for older OpenSSH servers. The setup validates key-based access before saving; when needed, it invokes `ssh-copy-id` interactively once with a profile-isolated home directory.
- Connect to a registered host explicitly through its profile configuration:

  ```bash
  ssh -F "$PI_CODING_AGENT_DIR/.ssh/config" <alias>
  ```

### Remote Hosts

Operate another Pi installation as if its CLI were local. `pi-feats` opens an SSH connection with a remote PTY, then forwards the requested arguments without attempting to resolve remote profiles, packages, models, Skills, or sessions locally. The remote Pi remains authoritative for its own state.

- Register host or Docker-container runtimes interactively, including the remote user, SSH authentication, runtime, container, and Pi agent directory.
- Store the remote agent directory explicitly, avoiding ambiguity between Pi's parent data directory and native `~/.pi/agent` directory.
- Validate SSH access and the remote Pi command during registration.
- Use every normal Pi command remotely, including profiles, Skills, resource management, sessions, packages, and an interactive shell.

```bash
# Register, inspect, and remove a remote host
pi remote add production
pi remote list
pi remote delete production --force

# Start the remote default profile or a named profile
pi remote:production
pi remote:production profile support

# Forward ordinary Pi commands to the remote runtime
pi remote:production profile support skills list
pi remote:production profile support skills enable incident-response
pi remote:production profile support sessions list
pi remote:production packages list

# Open a shell in the selected remote host or container runtime
pi remote:production bash
```

This makes a central workstation useful for operating multiple Pi environments without copying their credentials or resource catalogs to the local machine.

### Applications and handlers

Applications are the integration boundary between Pi and external systems. Use one when a webhook, chat platform, business system, queue consumer, or custom service needs to turn inbound data into a durable Pi conversation and optionally return a response. An Application owns its routing and code; it does not depend structurally on an adapter.

- Create independent Applications with their own settings, identity-key mappings, active sessions, logs, rollover, and handoff state.
- Store each Application separately at:

  ```text
  ~/.pi/agent/applications/<application-slug>/
  ```

- Create an `inbound.ts` handler automatically with every new Application.
- Keep application handlers isolated per Application:

  ```text
  handlers/inbound.ts
  handlers/outbound.ts
  handlers/transforms/<name>.ts
  ```

- Normalize provider-specific payloads in an inbound handler, enrich or redact data through transforms, and shape integration responses in an outbound handler.
- Route each external identity to a profile and session strategy through explicit Identity Key mappings. Mappings may use automatic sessions or fixed prefixes, or intentionally ignore an identity (`None` in the Console) after inbound handling without calling Pi. Exact mappings take precedence, so an ignore mapping can exclude an identity even when a single `*` wildcard fallback exists.
- Choose acknowledgement mode for asynchronous webhook-style work or result mode when an integration needs the completed response.
- Use **Direct Mode** (enabled by default) for integrations that already provide an Identity Key and message. Direct requests bypass transform, inbound, and outbound handlers and route exclusively through the configured Identity Key mapping.
- When a Direct Mode request omits `sessionId`, Pi reuses the active Application session for the resolved profile and session prefix; if none exists, it creates one. This is scoped to the Application route, profile, and identity-derived prefix—not the Application's globally most recent session.
- For stateful Direct Mode, provide `sessionId` to explicitly create or adopt that session for the resolved route. A session cannot be associated with another Application route.
- Pass transient `contextMemory` in a Direct Mode request to supply personal context only when initializing that request's session. It is not persisted in profile or identity memory.
- In `ack` response mode, Direct Mode requires `responseWebhookUrl`; Pi immediately acknowledges the request and POSTs the completed response to that URL. In `result` mode, Pi returns the completed response synchronously and ignores `responseWebhookUrl`.
- Direct Mode defaults to `sessionType: "stateful"`. Use `sessionType: "stateless"` with an optional client-supplied `history` array. The history is temporary prompt context, followed by the current user message; no Pi session transcript is written or reused. The client owns the full conversational history in stateless mode. Sandboxed profiles use the same ephemeral prompt context under Nono.
- `POST /api/message/app/:slug` accepts request bodies up to 200 MiB. This limit applies to the complete HTTP body, so base64-encoded file content is larger than the original file.
- Inspect active sessions, roll over a conversation, preserve private handoff context, test handlers with a JSON payload, and stream or clear application logs from the Console or API.
- Include an Evolution API adapter implementation while keeping Applications structurally independent from adapters.

Create and operate Applications from the **Applications** workspace in the Console, or automate them through the API:

```bash
# Create an integration boundary
curl -X POST \
  -H "Authorization: Bearer $PI_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Support Inbox","slug":"support-inbox","defaultProfile":"support","responseMode":"ack"}' \
  http://127.0.0.1:8767/api/applications

# Inspect its generated handlers
curl -H "Authorization: Bearer $PI_API_TOKEN" \
  http://127.0.0.1:8767/api/applications/support-inbox/handlers

# Deliver a conventional integration payload to an enabled Application
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"message":"A customer needs help with an order."}' \
  http://127.0.0.1:8767/api/message/app/support-inbox

# Direct Mode: route through the Identity Key mapping and return the result.
# Omit sessionId to use/create the active session for that identity route.
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"identityKey":"customer@example.com","message":"Where is my order?"}' \
  http://127.0.0.1:8767/api/message/app/support-inbox

# Stateless Direct Mode: history belongs entirely to the caller. Omit history for an empty context.
curl -X POST -H "Content-Type: application/json" \
  -d '{"identityKey":"customer@example.com","sessionType":"stateless","history":[{"role":"user","content":"Hello"},{"role":"assistant","content":"How can I help?"}],"message":"Continue."}' \
  http://127.0.0.1:8767/api/message/app/support-inbox

# Stateless requests ignore a client-supplied sessionId and use the active
# logical session for the resolved Application route.
curl -X POST -H "Content-Type: application/json" \
  -d '{"identityKey":"customer@example.com","sessionType":"stateless","message":"Start without prior context."}' \
  http://127.0.0.1:8767/api/message/app/support-inbox

# In ack mode, provide a webhook for the completed response.
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"identityKey":"customer@example.com","message":"Where is my order?","responseWebhookUrl":"https://integration.example.com/pi-response"}' \
  http://127.0.0.1:8767/api/message/app/support-inbox
```

### API Server

The API Server is the automation and integration surface for Pi. It turns the same persistent profiles and sessions used in the terminal into an authenticated HTTP service, enabling WebUI administration, external applications, webhooks, and programmatic chat without inventing a second state model.

The [OpenAI-compatible API](extensions/api-server/OPENAI.md) exposes profiles as model IDs through `/v1/models`, `/v1/chat/completions` and `/v1/responses`, with JSON, incremental SSE, caller-owned history and isolated stateless execution. It uses the existing API bearer token and is also available through the Console proxy at `/api/pi/v1`.

API execution reuses one on-demand worker process per used profile, with a fresh session per job and the existing named-profile Nono boundary. Compatibility requests, client-tool continuations, Console chat and Direct Mode share that profile's serialized execution lane; stateful transcripts remain on disk and stateless transcripts remain request-local. Set `PI_API_WORKER_IDLE_TIMEOUT_SECONDS=600` in the root agent `.env` to control idle expiry. The setting is reread every 60 seconds; removal restores 600 seconds and invalid values keep the last valid value. Active jobs, queued requests and client-tool continuations do not expire. There is no global RAM/worker cap; each profile admits at most 64 active/queued reservations. See the API documentation for lifecycle, cancellation and memory considerations, and the [worker isolation audit](docs/profile-worker-isolation-audit.md) for cleanup ownership and conservative retirement rules.

```bash
# Start, inspect, restart, and stop the service
pi api start
pi api status
pi api restart
pi api stop

# Read the generated bearer token
export PI_API_TOKEN="$(jq -r '.apiToken' ~/.pi/agent/api-server.json)"

# Check service health
curl http://127.0.0.1:8767/api/health

# Send an authenticated message to a persistent session
curl \
  -H "Authorization: Bearer $PI_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message":"Summarize the current incident."}' \
  http://127.0.0.1:8767/api/sessions/incident/chat
```

What the API exposes:

- Persistent chat and streaming chat sessions, including profile-specific sessions. Streaming chat reports real-time agent activity such as tool execution, thinking state, completion, and failures alongside response tokens.
- Profile lifecycle, settings, default model selection, `SOUL.md`, environment variables, Guardrails, Context Memory, tools, Skills, and sessions.
- Runtime-wide extension and package inventory and configuration.
- Pulse schedules and execution history.
- Git-backed Skill Sources, document preview, synchronization, and explicit profile imports.
- Applications, handler source files, transform tests, identity-key mappings, active sessions, rollover, handoff, and live logs.
- Secure terminal and application-log WebSocket tickets that expire quickly and are consumed once.

The service generates and stores its bearer token in `api-server.json`, supports host, port, CORS, and public-base-URL configuration, rejects concurrent work on the same session, and keeps process state and logs in the Pi agent directory.

### Pi Console WebUI and terminal

The Pi Console WebUI is an operations cockpit, not merely a settings page. It gives administrators a visual way to operate the same runtime exposed by the CLI and API: inspect activity, configure profiles, edit application handlers, manage schedules, examine logs, and open a real terminal when direct command-line access is needed. During a chat response, it renders the agent's live tool and work activity before the final answer is complete.

```bash
# Start, inspect, restart, and stop the WebUI
pi console start
pi console status
pi console restart
pi console stop

# Default local address
# http://127.0.0.1:3030
```

The console provides dedicated workspaces for:

- **Profiles:** settings, default model selection, environment, `SOUL.md`, Guardrails, tools, Skills, and sessions. Extensions and packages are shown and managed as shared runtime resources.
- **Context Memory:** personal-context source selection, persistent Markdown memory editing, and Application handler creation and testing.
- **Applications:** configuration, identity mappings (including `None`/ignore rules), active sessions, handler editor, transform testing, rollover, handoff, and live logs.
- **Skill Sources:** source registration, Git synchronization, Skill preview, and deliberate import into a profile.
- **Pulse:** schedules, enablement, run history, and profile/session association.
- **Operations:** API Server and Console configuration, service controls, and resource visibility.
- **Terminal:** an authenticated browser terminal connected to a server-side PTY. A short-lived, single-use ticket protects the WebSocket; closing the browser session terminates its PTY.

The Console uses visible form labels, modal editing, explicit destructive-action confirmation, and temporary toast feedback so administrative changes remain understandable and deliberate.

### Guardrails

Guardrails apply model-driven policy at defined points in the Pi lifecycle. They can normalize unsafe input, block a risky tool action, inspect tool output, or ensure a final answer meets an operational or compliance requirement. Guardrail instructions are reusable Markdown documents, while each profile chooses which ordered rules are enabled.

- Define ordered Guardrails for the `input`, `pre_tool`, `post_tool`, and `output` stages.
- Use **transform** to rewrite content, **evaluate** to allow or deny it, and **reflect** to ask Pi to continue with corrective instructions.
- Apply profile-specific configuration from `guardrails.json`, with shared instruction documents stored in `~/.pi/agent/guardrails/`.
- Preserve ordering within a stage, allowing small focused policies to compose predictably.
- Manage rules from the Console or validate, inspect, enable, and disable them from the CLI.

```json
{
  "guardrails": [
    {
      "name": "sensitive-output",
      "stage": "output",
      "mode": "evaluate",
      "order": 10,
      "file": "sensitive-output.md",
      "enabled": true
    }
  ]
}
```

```bash
pi guardrails list
pi guardrails validate
pi profile support guardrails disable sensitive-output
pi profile support guardrails enable sensitive-output
```

### Shared Skills, profile Skills, and Skill Sources

Skills remain explicit resources rather than hidden package behavior. A profile can use shared Skills from the main Pi agent directory, Skills stored only within that profile, or both. This lets teams provide a curated common capability set while letting a restricted profile expose only the instructions it needs.

```text
~/.pi/agent/skills/<skill>/SKILL.md
~/.pi/agent/profiles/<profile>/skills/<skill>/SKILL.md
```

- **Shared Skills** are centrally maintained under `~/.pi/agent/skills/` and can be selectively exposed to each profile. Skills declared by installed shared-runtime packages are also discovered for named profiles and follow the same shared-Skill policy and allowlist.
- **Profile Skills** live under `~/.pi/agent/profiles/<profile>/skills/` and remain isolated from other profiles.
- Profile policy controls whether shared and profile-local sources are available and can allow all Skills or a named allowlist.
- List and enable or disable Skills from the CLI and Console without editing settings by hand.

```bash
# Inspect the default or a selected profile
pi skills list
pi profile support skills list

# Control a profile-local or shared Skill according to profile policy
pi profile support skills enable incident-response
pi profile support skills disable experimental-tooling
```

**Skill Sources** are Git-backed catalogs, intentionally separated from active Skills. Synchronizing a source only downloads and indexes its available `SKILL.md` documents; it does not give new instructions to any profile. An administrator must preview a Skill and explicitly import it into the selected profile through the Console or API. This staging model prevents a repository update from silently changing agent behavior.

A Skill Source records its repository URL, branch, optional base path, and optional credentials. The Console provides the complete workflow: register source, synchronize it, browse and preview documents, import a selected Skill, or publish a local Skill to a writable source. Publishing copies the complete Skill directory, commits and pushes it, then synchronizes the catalog. Imported Skills retain their source-relative path; a same-name Skill at a different path is rejected rather than overwritten.

```text
POST /api/profiles/:profile/skills/from-source/:identifier/:name
POST /api/profiles/:profile/skills/:name/publish?source=shared|profile
```

Publishing requires an enabled Skill Source with a write credential. Shared Skills can only be published through the default profile; profile-local Skills can only be published through their owning profile. An installed Skill can also be refreshed from its recorded source through:

```text
POST /api/profiles/:profile/skills/:name/sync?source=shared|profile
```

Refreshing synchronizes the source and atomically replaces the complete installed Skill directory; local changes to that Skill are discarded.

### Pulse scheduling

- Create and manage persistent scheduled prompts, reminders, cron jobs, one-time jobs, and heartbeat jobs.
- Bind scheduled work to the active profile. The `schedule` tool links a persistent origin conversation when available. From a stateless conversation, the Pulse runs without an origin thread and its result is available in Pulse execution history.
- Stateless Application calls and OpenAI-compatible completions receive a bounded snapshot of the latest finished run per Pulse for the requested profile, including failures. The read-only `pulse_results` tool can look up further runs by name. This is enabled by default; turn off **Include Pulse results in stateless requests** on the Console's **Pulses** page, or set `"pulseContext": { "enabled": false }` in the profile settings to disable both. Authorized stateless requests to the same profile share this context, regardless of Application or identity.
- Pulse results are recorded in every active Application session for the same profile by default. Set `insertIntoApiSession: false` only when that recording is not wanted. This adds context only: it does not invoke an outbound handler or send a message through an Application channel.
- Persist schedules and execution history in SQLite with WAL support.
- Start and inspect the scheduler:

  ```bash
  pi pulse start
  pi pulse status
  pi pulse list
  # After confirming an interrupted worker is no longer running:
  pi pulse recover
  ```

### Context Memory

Context Memory keeps compact, durable facts separate from a session transcript and injects them when a new session starts. It is intended for stable operational context and personal context, not an unbounded conversation archive.

- Each profile can maintain shared operational context in `context-memory/OPERATIONAL.md` (maximum 2,750 characters).
- Personal context is configurable as a profile-wide `context-memory/PROFILE.md`, an Application-identity-specific `applications/<application>/context-memory/identities/<identity>/USER.md`, or a TypeScript Application handler that resolves it dynamically. Profile and identity memory are limited to 1,375 characters.
- Identity memory is available only in an Application session and is isolated by Application and Identity Key.
- The `context_memory` tool supports `read`, `insert`, `update`, `remove`, and `replace` actions against `operational` or `personal` memory without exposing file paths to the agent. Personal memory writes to the configured profile or identity target; storing sensitive values requires explicit confirmation.
- Dynamic handlers must return Markdown, run only for Application sessions, have a three-second timeout, and can be created, edited, and tested from the Console. Handler execution is recorded in Application logs.
- Stored memory is presented to the model as data rather than instructions. Changes apply to newly started sessions.

### CLI resource management

- Inspect tools, Skills, extensions, sessions, packages, and profile resources from the terminal.
- Enable and disable resources without editing JSON by hand.
- Manage named profiles consistently with `pi profile <name> [pi arguments]`.
- Preserve profile session isolation while supporting session listing, opening, renaming, and resume workflows.

### Sequential Workflow

- Create persistent workflows made of strictly ordered **Action**, **Collect**, **Evaluate**, and subworkflow tasks.
- Run multiple workflows per profile, independently or in parent/child hierarchies, with execution ownership and persisted focus isolated by Pi session ID.
- Enforce current-task IDs, ownership, phase gates, and one tool call per model turn in the harness. External tools are allowed only during running Action tasks. Collect requires a subsequent user message. These controls enforce ordering, not the semantic truth of agent-reported results.
- Restore focus on same-session resume/reload, never automatically on new/forked sessions. `/workflow-suspend`, `/workflow-focus <id>`, and `/workflow-adopt <rootId>` provide explicit user control; adoption transfers the entire tree and revokes the former owner's access. Legacy executions remain unowned until adopted.
- Cancel any active workflow in the current profile with `sequential_workflow_cancel`, including one created by another session; cancellation does not require adoption and does not cascade to descendants. A cancelled child is returned to its parent for evaluation. `/workflow-cancel <id>` remains available for direct user control.
- Resolve `ative o sequential workflow basic` to `sequential_workflow_templates/basic.json` without inventing a new definition. Each activation creates a new execution. Missing templates fail closed.
- Refresh task context before every model request and request at most two automatic continuations per unchanged unfinished phase. Failure to progress leaves the task pending with a warning; it never auto-accepts a task.
- Let a subworkflow task wait for its linked child while unrelated workflows continue independently.
- Prevent advancement until the current task result has been recorded and accepted.
- Persist workflow state in SQLite for auditable retries and continuation.
- Validate reusable JSON definitions against [`schemas/sequential-workflow-template.schema.json`](schemas/sequential-workflow-template.schema.json), then create and start a workflow directly from the template.
- Include separate Skills for executing named Sequential Workflows and authoring their JSON templates. Templates created without an explicitly requested output path default to `<PI_CODING_AGENT_DIR>/sequential_workflow_templates/` (or `~/.pi/agent/sequential_workflow_templates/`); template tools resolve relative paths in that same directory.

## Command cookbook

The following commands are the operational entry points added by `pi-feats`. Commands can target the default profile, a named local profile, or a remote host.

Finite `pi-feats` CLI commands run with Pi's regular TUI mode so their output remains in the terminal scrollback. This does not change profile settings or affect interactive launches; pass `--tui-mode fullscreen` explicitly to override it for one command.

### Profiles

```bash
# Inspect and manage profiles
pi profile list
pi profile create support
pi profile delete support --force

# Start a profile interactively
pi profile support

# Run a normal Pi command inside a profile
pi profile support tools list
pi profile support skills list
pi profile support skills enable incident-response
pi profile support tools disable bash
pi profile support extensions list
pi profile support sessions list
pi profile support packages list

# Register, list, or delete hosts scoped to this profile
pi profile support ssh add production-db
pi profile support ssh list
pi profile support ssh delete production-db

# Resume the latest session or open a specific one
pi profile resume support
pi profile open support <session-id>
# Equivalent profile-first forms, convenient after `sessions list`
pi profile support resume
pi profile support resume <session-id>
```

### Resources, packages, and sessions

```bash
# Inspect default-profile resources
pi tools list
pi skills list
pi extensions list
pi packages list
# Ordinary conversations (Pulse executions are hidden)
pi sessions list
# Sessions active in the last 24 hours, with a short conversation summary
pi sessions list last
pi profile support sessions list last
# Only conversations whose workspace is exactly the caller's current directory
pi sessions list .
pi profile support sessions list .
# Pulse execution sessions and sessions containing only injected Pulse results
pi sessions list pulses
# The same filters work for named profiles
pi profile support sessions list pulses

# Change resource availability and reload an active interactive Pi session
pi tools disable bash
pi tools enable bash
pi skills disable my-skill
pi skills enable my-skill
pi extensions disable my-extension
pi extensions enable my-extension
# Generic entrypoints (index, pi, dist, extension) use their owning package's
# name, including local paths with an ancestor package.json.
pi extensions disable hindsight-coding-agents
pi extensions enable @vectorize-io/hindsight-coding-agents
pi extensions disable pi-mcp-adapter
pi extensions enable pi-mcp-adapter

# Enable or disable an installed package for the selected profile
pi packages disable npm:some-package
pi packages enable npm:some-package

# Rename a saved session
pi sessions rename <session-id> "Incident investigation"
```

Extension names are shared by the CLI, API/Console, and profile runtime. Scoped package names are accepted as aliases; legacy entrypoint aliases remain valid only when unambiguous. Name collisions require an explicit path and never silently select the first match. The NAME column is not truncated. Disable/enable updates the default runtime, preserves the original resource declaration for re-enabling, and applies to named profiles after reload or restart. Required runtime extensions cannot be disabled through these commands.

`sessions list` reads each new or changed transcript once and reuses metadata for unchanged files. The disposable `.session-list-index.json` lives in the active agent directory (the named profile directory for named profiles). It contains listing metadata and a bounded first-message preview, not full transcripts; it is written with owner-only permissions. Deleting it forces a fresh scan. Listing does not migrate or rewrite transcripts.

`pi sessions list last` uses a rolling 24-hour window for the selected profile and lists conversations, Pulse sessions, and Application sessions in newest-first order. The `CONTEXT` column summarizes up to 20 user and assistant messages from each saved conversation's current branch. The CLI sends text from those messages to the profile's default model in a separate request per conversation, with up to four requests in flight. It sends no tool outputs or attachments and does not persist the summaries. Sessions without saved conversation text are still listed, and a failed or timed-out request does not hide the session. Other list modes do not call the model.

### Guardrails and service management

```bash
# Validate and inspect Guardrails
pi guardrails list
pi guardrails validate
pi guardrails disable sensitive-output
pi guardrails enable sensitive-output

# Operate the API, Console, and Pulse together from the default runtime
pi services status
pi services start
pi services restart
pi services stop

# Operate the persistent scheduler
pi pulse start
pi pulse status
pi pulse list
pi pulse disable daily-report
pi pulse enable daily-report
pi pulse stop

# Operate the HTTP API
pi api start
pi api status
pi api restart
pi api stop

# Operate the browser console
pi console start
pi console status
pi console restart
pi console stop
```

`pi services status` (or just `pi services`) prints one row per service with its process state, PID when running, and the recorded API or Console address. It does not start services or make HTTP health checks. `start` skips running services; `stop` skips services that are already down. `restart` stops Console → Pulse → API, then starts API → Pulse → Console. If a service fails to stop, it is not started again; the other services are still processed. Check the final table for per-service results. A command failure returns a nonzero exit code, but stopped services are normal in a `status` listing.

Run these commands from the default runtime's terminal, without a profile selector. `pi services` manages only the API, Console, and Pulse on that installation; it does not update the package, restart a container, or manage the standalone Chrome relay.

### Remote operation

```bash
# Register and inspect remote Pi installations
pi remote add production
pi remote list

# Use remote Pi exactly as a local Pi
pi remote:production profile support
pi remote:production profile support tools list
pi remote:production profile support skills list
pi remote:production profile support skills enable incident-response
pi remote:production profile support sessions list
pi remote:production packages list
pi remote:production services status
pi remote:production bash

# Remove a remote registration and its locally stored password, if any
pi remote delete production --force
```

The `remote:<name>` form forwards the rest of the command to the selected remote host or container. It never reinterprets the remote profile or resources locally.

If Pi exits with `ENOTCONN` from `uv_cwd` when launched from a disconnected SSHFS mount, the local Pi CLI could not read its working directory. This happens before remote command dispatch. Run the command from a healthy local directory, for example `(cd "$HOME" && pi remote:production bash)`. If the mount has recovered but the original terminal is still attached to the old mount, leave the directory and enter it again by its absolute path.

## Included extensions

| Extension | Responsibility |
| --- | --- |
| API Server | HTTP API, Applications, profile administration, sessions, logs, and terminal tickets. |
| Browser Harness | Profile-scoped Steel automation by default, with explicit external CDP connections. |
| CLI Resources | Resource, package, session, profile, and service management commands. |
| Context Memory | Persistent operational and personal context for new sessions. |
| Guardrails | Input, tool, and output policy stages. |
| Pi Console WebUI | Browser-based operations console and terminal client. |
| Profiles | Profile lifecycle, policy, sandbox, and remote routing. |
| Pulse | Persistent schedule and heartbeat execution. |
| Sequential Workflow | Ordered Action, Collect, and Evaluate workflows. |
| Skill Sources | Git-backed Skill source catalog and explicit imports. |

### Browser Harness

The Browser Harness maps each Pi Profile to a persisted Steel SessionContext. The Steel API creates and releases live browser sessions; the profile-local context restores cookies and storage for the next session. Configure the Steel endpoint and credential in each profile's `.env`:

```dotenv
STEEL_API_URL=http://127.0.0.1:3000
STEEL_API_KEY=...
```

On first browser use, the harness creates a Steel Session through the API. `browser_setup` and `/browser-setup` return Steel's interactive live viewer URL, so a person can observe and interact with the same browser and tabs while the agent works through CDP. When the session is released, the harness stores the SessionContext in `steel.json` inside that Pi Profile directory. Steel Session identifiers are never persisted. Use `/browser-viewer` to show the current viewer URL, `/browser-status` to inspect the active connection, and `/browser-release` to release it.

Steel remains the default for every new Pi session. To use an already prepared external Chromium browser instead, call `browser_setup({endpoint: "http://127.0.0.1:9222"})` or run `/browser-setup http://127.0.0.1:9222`. HTTP(S) base URLs resolve through `/json/version`; browser WebSocket URLs (`ws://` or `wss://`) connect directly. The endpoint must be reachable from the Pi process, including its sandbox when applicable. The harness does not discover or launch local browsers, enable debugging, or integrate with browser-manager APIs automatically. A DICloak-provided browser CDP endpoint uses the same connection path.

When the user asks to use their own Chrome without naming a method, the agent recommends Pi Agent Browse first. A request to use this Browser Harness or CDP with an already-open Chrome selects external CDP without requiring the user to supply a URL. The browser-harness skill instructs the agent to read only that explicitly requested local browser's `DevToolsActivePort` metadata and construct its current WebSocket endpoint. It does not authorize broad profile/port discovery, credential access, remote diagnostics, or changes to browser settings. Chrome debugging enabled through `chrome://inspect/#remote-debugging` may return HTTP 404 for `/json/version` while its WebSocket works; use the live metadata instead of assuming debugging is disabled or requiring a restart. This is an agent-guided connection workflow, not automatic browser discovery in the runtime.

The selected connection lasts only for the current Pi session. Empty `browser_setup()` or `/browser-setup` calls reconnect that selection. Use `browser_setup({provider: "steel"})` or `/browser-setup steel` to return explicitly to Steel. Failed external connections never fall back silently. `/browser-status` shows the selected provider even after a failed connection. External connections have no Steel viewer and do not export their cookies or storage to Pi.

The harness opens dedicated agent tabs. To control an existing external tab explicitly requested by the user, list tabs with `browser_list_tabs({scope: "all"})`, then call `browser_switch_tab({targetId: "...", authorizeExisting: true})`. Authorization permits interaction, not closing that tab. The default tab list includes both created and authorized tabs, marked separately. Release, connection changes, and shutdown close only agent-created tabs; they never terminate an external browser. Switching waits for active tools and discards prior references and connection state. Treat CDP endpoints as sensitive access to logged-in accounts; keep them local or otherwise protected.

### Pi Agent Browse (private Chrome extension)

Pi Agent Browse opens agent-controlled Chrome tabs in the background after one-time extension pairing. It does not replace Browser Harness or change an explicit Steel/CDP selection. Pi recommends it first for a generic request to use the user's own Chrome, using the profile-bound `pi_browser` tool.

Install the universal ZIP once from **Administrative Settings → Pi Agent Browse**. In Chrome, open **Manage connections → Add connection**, then paste the full WebSocket address and one-time code from the Console, the current Console agent, or `pi browser pair`. The form is the same for `ws://` loopback and `wss://` remote connections. Use the toolbar popup to switch between saved servers or Console profiles. Only one saved connection is active, and switching does not require a new download or code.

Standalone `pi browser pair` starts one shared loopback relay for all local Pi Profiles. A Console pairing grants access only to the selected Pi Profile. Remote Chrome connects outbound over WSS and needs no local relay; the Pi API must have a configured public HTTPS origin and receive WebSocket upgrades on `/api/browser/connect`.

See [the installation, pairing and security guide](docs/pi-agent-browse.md). The public package includes the extension ZIP and shared Node relay source. The optional legacy native relay/private distribution remains separate. Tab access is profile-scoped; Console pairing management stays authenticated even though the ZIP download is public.

## Installation

Install the latest published package:

```bash
pi install npm:pi-feats
pi list
```

Git installation remains available when you need the current default branch or an unreleased commit:

```bash
pi install git:github.com/rjaskonis/pi-feats
pi list
```

For local development:

```bash
pi install /absolute/path/to/pi-feats
```

Package operations follow normal Pi commands:

```bash
pi list
pi config
pi update --extensions
pi remove npm:pi-feats
```

Pi records installed packages in `~/.pi/agent/settings.json`. To pin a production installation, select an exact npm version or a Git ref:

```bash
pi install npm:pi-feats@<version>
pi install git:github.com/rjaskonis/pi-feats@<tag-or-commit>
```

Pi does not advance a pinned version or Git ref during a generic package update.

## Custom Docker deployment

This repository owns the custom Pi Agent container setup in [`pi/`](pi/README.md). The base image (`pi-agent-core`) is built and published from `pi/base/`. The final image, Compose configuration, and startup scripts live directly in `pi/` and install `pi-feats` from the same repository at the configured Git ref. This setup is separate from the normal `pi install npm:pi-feats` workflow.

See the [Docker deployment guide](pi/README.md) for publishing the base image, building and deploying the final image with Compose or Dokploy, and preserving runtime state across updates.

## Development

Requirements:

- Node.js 22 or later
- Pi 1.5.2 or later
- `curl` when Nono is not already installed

The package `postinstall` script installs Nono automatically when it is missing. Nono is required only for sandboxed Profiles. If a Profile operation still finds Nono unavailable, it asks for confirmation before downloading the official installer; non-interactive runs instead show the manual installation command.

Install dependencies and build the WebUI:

```bash
npm install
npm run build:web
```

The root `package.json` is the package manifest. Its `pi.extensions` and `pi.themes` fields explicitly export every extension and theme; the package does not rely on directory auto-discovery.

### Themes

The package includes `legacy-dark`, which preserves Pi's pre-`bf8e4b95` dark palette. After updating or installing `pi-feats`, select it in `/settings` → **Theme**, or set `"theme": "legacy-dark"` in `<agent-dir>/settings.json` and run `/reload`.

## Security

This package executes code with the permissions of the Pi process. Review and pin the source before installing it in production.

- The API Server and Console use bearer-token authentication; do not expose them publicly without an appropriate reverse proxy, TLS, network policy, and restrictive CORS configuration.
- Remote Hosts use SSH. Configure host authentication outside of sandboxed profiles; profile sandboxes intentionally exclude the host SSH agent and private SSH credentials.
- Applications, handlers, extensions, and imported Skills are executable code or agent instructions. Treat them as trusted administrative resources.
- Skill Source synchronization is intentionally separated from import so a Git update cannot silently activate new Skills.

## Package layout

```text
pi-feats/
├── package.json                 # Pi package manifest and runtime dependencies
├── extensions/
│   ├── api-server/              # API, Applications, terminal, and profile services
│   ├── guardrails/              # Guardrail extension
│   ├── pi-console-webui/        # Next.js Console WebUI
│   ├── pulse/                   # Scheduler and SQLite store
│   ├── skill-sources/           # Skill Source extension and store
│   ├── cli-resources.ts
│   ├── profiles.ts
│   └── sequential-workflow.ts
├── pi/                          # Custom Pi Agent Docker deployment
│   └── base/                    # pi-agent-core Dockerfile and publish script
├── themes/
│   └── legacy-dark.json          # Pre-bf8e4b95 Pi dark palette
└── README.md
```

## License

MIT
