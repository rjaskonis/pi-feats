import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { BUILTIN_TOOLS, activeBuiltinTools, updatedBuiltinTools } from "./lib/builtin-tools.ts";
import { packageExtensions, type InstalledPackage } from "./lib/package-resources.ts";
import { extensionCatalog, resolveExtension, updatedExtensionSettings } from "./lib/extension-catalog.ts";
export { updatedExtensionSettings } from "./lib/extension-catalog.ts";
import { withoutTuiModeArgs } from "./lib/cli-tui-mode.ts";
import { manageServices, servicesProfileError } from "./lib/cli-services.ts";
import { piCommand } from "./lib/pi-command.ts";
import { type PulseExecutionSession } from "./pulse/store.ts";
import { listSessionMetadata, type ListedSession } from "./lib/session-list-metadata.ts";
import { sessionFileHasAlias } from "./lib/session-files.ts";
import { sessionListDirectoryEnvironment, sessionsInDirectory } from "./lib/session-list-directory.ts";
import type { ApplicationSessionActivity } from "./lib/session-list-recent.ts";

type ListKind = "tools" | "skills" | "extensions";
type Row = [string, string, string];

const kindFromArgs = (args: string[]): ListKind | undefined => {
  for (let index = 0; index < args.length - 1; index += 1) {
    const kind = args[index];
    if (args[index + 1] === "list" && (kind === "tools" || kind === "skills" || kind === "extensions")) {
      return kind;
    }
  }
  return undefined;
};

type Action = "disable" | "enable";

interface ParsedAction {
  kind: ListKind;
  action: Action;
  target: string;
}

interface SessionRename { id: string; name: string; }
interface PackageAction { action: Action; target: string; }

const packageRequestedFromArgs = (args: string[]) => args.some((arg, index) => arg === "packages" && args[index + 1] === "list");
const packageActionFromArgs = (args: string[]): PackageAction | undefined => {
  for (let index = 0; index < args.length - 2; index += 1) if (args[index] === "packages" && (args[index + 1] === "enable" || args[index + 1] === "disable") && args[index + 2] && !args[index + 2].startsWith("--")) return { action: args[index + 1] as Action, target: args[index + 2] };
  return undefined;
};

const sessionRenameFromArgs = (args: string[]): SessionRename | undefined => {
  for (let index = 0; index < args.length - 3; index += 1) if (args[index] === "sessions" && args[index + 1] === "rename") {
    const [id, name] = [args[index + 2], args[index + 3]];
    if (!id || !name || !/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id)) throw new Error("usage: pi sessions rename <session-id> <name>");
    return { id, name: name.trim() };
  }
  return undefined;
};

const actionFromArgs = (args: string[]): ParsedAction | undefined => {
  for (let index = 0; index < args.length - 2; index += 1) {
    const kind = args[index];
    const action = args[index + 1];
    const target = args[index + 2];
    if ((kind === "tools" || kind === "skills" || kind === "extensions") &&
        (action === "disable" || action === "enable") &&
        target && !target.startsWith("--")) {
      return { kind, action, target };
    }
  }
  return undefined;
};

const clean = (value: string) => value.replaceAll("\n", " ").replaceAll("\t", " ");
const clip = (value: string, width: number) => value.length <= width ? value : `${value.slice(0, Math.max(0, width - 1))}…`;

function ResourceTable({ title, headers, rows }: { title: string; headers: Row; rows: Row[]; highlightStatus?: boolean }): string {
  const available = Math.max(80, process.stdout.columns ?? 80) - 10;
  const widths: [number, number, number] = [Math.max(12, Math.floor(available * 0.23)), Math.max(12, Math.floor(available * 0.18)), 0];
  widths[2] = available - widths[0] - widths[1];
  const cell = (value: string, width: number) => clip(clean(value), width).padEnd(width);
  const line = `┼${"─".repeat(widths[0] + 2)}┼${"─".repeat(widths[1] + 2)}┼${"─".repeat(widths[2] + 2)}┼`;
  const top = line.replaceAll("┼", "┬").replace(/^┬/, "┌").replace(/┬$/, "┐"), bottom = line.replaceAll("┼", "┴").replace(/^┴/, "└").replace(/┴$/, "┘");
  const row = (values: Row) => `│ ${cell(values[0], widths[0])} │ ${cell(values[1], widths[1])} │ ${cell(values[2], widths[2])} │`;
  return [title, top, row(headers), line, ...rows.map(row), bottom].join("\n");
}

type SourceRow = [string, string, string, string];
function SourceTable({ title, detailHeader, rows }: { title: string; detailHeader: string; rows: SourceRow[] }): string {
  const available = Math.max(80, process.stdout.columns ?? 80) - 13, widths: [number, number, number, number] = [Math.max(14, Math.floor(available * .20), ...rows.map((row) => clean(row[0]).length)), 10, Math.max(18, Math.floor(available * .27)), 0];
  widths[3] = Math.max(20, available - widths[0] - widths[1] - widths[2]);
  const cell = (value: string, width: number) => clip(clean(value), width).padEnd(width);
  const line = `┼${"─".repeat(widths[0] + 2)}┼${"─".repeat(widths[1] + 2)}┼${"─".repeat(widths[2] + 2)}┼${"─".repeat(widths[3] + 2)}┼`;
  const top = line.replaceAll("┼", "┬").replace(/^┬/, "┌").replace(/┬$/, "┐"), bottom = line.replaceAll("┼", "┴").replace(/^┴/, "└").replace(/┴$/, "┘");
  const row = (values: SourceRow) => `│ ${cell(values[0], widths[0])} │ ${cell(values[1], widths[1])} │ ${cell(values[2], widths[2])} │ ${cell(values[3], widths[3])} │`;
  return [title, top, row(["NAME", "STATUS", "SOURCE", detailHeader]), line, ...rows.map(row), bottom].join("\n");
}

function SessionTable({ sessions }: { sessions: ListedSession[] }): string {
  const terminalWidth = Math.max(80, process.stdout.columns ?? 80);
  const available = terminalWidth - 13;
  const widths = {
    id: Math.max(16, Math.floor(available * 0.27)),
    session: Math.max(16, Math.floor(available * 0.22)),
    activity: 20,
    path: 0,
  };
  widths.path = available - widths.id - widths.session - widths.activity;
  const cell = (value: string, width: number) => clip(clean(value), width).padEnd(width);
  const line = `┼${"─".repeat(widths.id + 2)}┼${"─".repeat(widths.session + 2)}┼${"─".repeat(widths.activity + 2)}┼${"─".repeat(widths.path + 2)}┼`;
  const top = line.replaceAll("┼", "┬").replace(/^┬/, "┌").replace(/┬$/, "┐");
  const bottom = line.replaceAll("┼", "┴").replace(/^┴/, "└").replace(/┴$/, "┘");
  const row = (values: [string, string, string, string]) => `│ ${cell(values[0], widths.id)} │ ${cell(values[1], widths.session)} │ ${cell(values[2], widths.activity)} │ ${cell(values[3], widths.path)} │`;
  const formatActivity = (date: Date) => new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "medium",
    hour12: false,
  }).format(date);

  return ["SESSIONS", top, row(["ID", "SESSION", "LAST ACTIVITY", "PATH"]), line, ...sessions.map((session) => row([session.id, session.name ?? session.firstMessage, formatActivity(session.modified), session.path])), bottom].join("\n");
}

type PulseListedSession = ListedSession & { source: "execution" | "injected-result"; pulse?: PulseExecutionSession };
export function partitionPulseSessions(sessions: ListedSession[], executions: Map<string, PulseExecutionSession>): { normal: ListedSession[]; pulses: PulseListedSession[] } {
  const normal: ListedSession[] = [], pulses: PulseListedSession[] = [];
  const runs = [...executions.values()];
  for (const session of sessions) {
    // Old Pulse rows stored a filename alias rather than the header's real ID.
    // Require a database reference: a Pulse-like name or prompt alone is not proof.
    const pulse = executions.get(session.id) ?? runs.find((run) => sessionFileHasAlias(session.path, run.sessionId));
    if (pulse) pulses.push({ ...session, source: "execution", pulse: { ...pulse, sessionId: session.id } });
    else if (session.pulseOnly) pulses.push({ ...session, source: "injected-result" });
    else normal.push(session);
  }
  return { normal, pulses };
}
function PulseSessionTable(sessions: PulseListedSession[]): string { if (!sessions.length) return "PULSE SESSIONS\nNo Pulse sessions found."; return `PULSE SESSIONS\nID  SOURCE  TYPE  PULSE  STATUS  LAST ACTIVITY\n${sessions.map((session) => `${session.id}  ${session.source}  ${session.pulse?.pulseType ?? "—"}  ${session.pulse?.pulseName ?? "Pulse result"}  ${session.pulse?.status ?? "—"}  ${session.modified.toISOString()}`).join("\n")}`; }

export function optionalSessionMetadata<T>(path: string, fallback: T, query: (db: DatabaseSync) => T, warn: (message: string) => void = console.error): T {
  let db: DatabaseSync | undefined;
  try {
    if (!existsSync(path)) return fallback;
    db = new DatabaseSync(path, { readOnly: true });
    return query(db);
  } catch (error) {
    warn(`Warning: unable to read optional session metadata from ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return fallback;
  } finally {
    db?.close();
  }
}

export function pulseExecutionSessions(root: string, profile: string): Map<string, PulseExecutionSession> {
  return optionalSessionMetadata(join(root, "pulse.db"), new Map<string, PulseExecutionSession>(), (db) => {
    const rows = db.prepare("SELECT r.session_id,p.id AS pulse_id,p.name AS pulse_name,p.type AS pulse_type,r.id AS run_id,r.status,r.started_at,r.finished_at FROM pulse_runs r JOIN pulses p ON p.id=r.pulse_id JOIN pulse_control c ON c.pulse_id=p.id WHERE c.profile=? AND r.session_id IS NOT NULL ORDER BY r.started_at DESC").all(profile) as Array<Record<string, unknown>>;
    return new Map(rows.map((row) => [String(row.session_id), { sessionId: String(row.session_id), pulseId: String(row.pulse_id), pulseName: String(row.pulse_name), pulseType: row.pulse_type as PulseExecutionSession["pulseType"], runId: String(row.run_id), status: row.status as PulseExecutionSession["status"], startedAt: String(row.started_at), finishedAt: row.finished_at == null ? null : String(row.finished_at) }]));
  });
}

export function ApplicationSessionTable(root: string, profile: string, sessionIds?: ReadonlySet<string>): string {
  if (sessionIds?.size === 0) return "";
  return optionalSessionMetadata(join(root, "applications.db"), "", (db) => {
    const rows = (db.prepare("SELECT s.application_slug,s.session_prefix,s.session_id,s.session_type,s.message_count,s.updated_at FROM application_session_state st JOIN application_sessions s ON s.session_id=st.current_session_id WHERE st.profile=? ORDER BY s.updated_at DESC").all(profile) as Array<Record<string, unknown>>).filter((row) => !sessionIds || sessionIds.has(String(row.session_id)));
    if (!rows.length) return "";
    const lines = rows.map((row) => `${String(row.session_id)}  ${String(row.session_type)}  ${Number(row.message_count)} ${String(row.session_type) === "stateless" ? "requests" : "messages"}  ${String(row.application_slug)}/${String(row.session_prefix)}`);
    return `APPLICATION SESSIONS\nID  TYPE  COUNT  ROUTE\n${lines.join("\n")}`;
  });
}

export function applicationSessionActivity(root: string, profile: string): ApplicationSessionActivity[] {
  return optionalSessionMetadata(join(root, "applications.db"), [], (db) => {
    const rows = db.prepare("SELECT session_id, session_type, application_slug, session_prefix, last_message_at FROM application_sessions WHERE profile=? AND last_message_at IS NOT NULL").all(profile);
    return rows.flatMap((row) => {
      const activity = Date.parse(String(row.last_message_at));
      return Number.isFinite(activity) ? [{ id: String(row.session_id), label: `Application (${row.session_type}): ${row.application_slug}/${row.session_prefix}`, activity }] : [];
    });
  });
}

function requestedProfile(): string | undefined {
  const args = process.argv.slice(2);
  const index = args.indexOf("--profile");
  if (index >= 0) return args[index + 1];
  return args.find((arg) => arg.startsWith("--profile="))?.slice("--profile=".length);
}

async function readSettings() {
  const configuredAgentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
  const rootAgentDir = process.env.PI_PROFILE_ROOT ?? configuredAgentDir;
  const profile = process.env.PI_ACTIVE_PROFILE ?? requestedProfile();
  // Sandboxed profiles execute directly in their own persistent directory.
  const agentDir = configuredAgentDir;
  const path = join(agentDir, "settings.json");
  const runtimePath = join(rootAgentDir, "settings.json");
  const settings = existsSync(path) ? JSON.parse(await readFile(path, "utf8")) as Record<string, unknown> : {} as Record<string, unknown>;
  // Extensions and packages are controlled by the default runtime, even when
  // a command is operating on a named profile workspace.
  const runtimeSettings = runtimePath === path ? settings : existsSync(runtimePath) ? JSON.parse(await readFile(runtimePath, "utf8")) as Record<string, unknown> : {} as Record<string, unknown>;
  return { agentDir, resourceRoot: rootAgentDir, settings, runtimeSettings };
}

const isExcluded = (resourcePath: string, exclusions: string[]): boolean =>
  exclusions.includes(`-${resourcePath}`) || exclusions.includes(`!${resourcePath}`);

async function findSkillFiles(path: string): Promise<string[]> {
  if (!existsSync(path)) return [];
  if (basename(path) === "SKILL.md") return [path];

  const files: string[] = [];
  const skillFile = join(path, "SKILL.md");
  if (existsSync(skillFile)) files.push(skillFile);
  try {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) files.push(...await findSkillFiles(join(path, entry.name)));
    }
  } catch {}
  return files;
}

export function skillEnabled(resourcePath: string, sharedSkillRoot: string, profileSkillRoot: string | undefined, settings: Record<string, unknown>, exclusions: string[]): boolean {
  const isProfileSkill = profileSkillRoot !== undefined && isWithin(resourcePath, profileSkillRoot);
  const skillRoot = isProfileSkill ? profileSkillRoot! : sharedSkillRoot;
  const policyKey = isProfileSkill ? "enabledProfileSkills" : "enabledSkills";
  const policy = (settings.profile as Record<string, unknown> | undefined)?.[policyKey];
  const relativeName = relative(skillRoot, resourcePath).replaceAll("\\", "/");
  const name = relativeName.startsWith("../") ? basename(resourcePath) : relativeName;
  if (Array.isArray(policy)) return policy.includes("*") || policy.includes(name);
  return !isExcluded(resourcePath, exclusions);
}

export async function skillRows(paths: string[], sharedSkillRoot: string, profileSkillRoot: string | undefined, settings: Record<string, unknown>, exclusions: string[]): Promise<Row[]> {
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    for (const skillFile of await findSkillFiles(path)) {
      if (seen.has(skillFile)) continue;
      seen.add(skillFile);
      const resourcePath = dirname(skillFile);
      const skillRoot = profileSkillRoot !== undefined && isWithin(resourcePath, profileSkillRoot) ? profileSkillRoot : sharedSkillRoot;
      const name = relative(skillRoot, resourcePath).replaceAll("\\", "/");
      rows.push([name && !name.startsWith("..") ? name : basename(resourcePath), skillEnabled(resourcePath, sharedSkillRoot, profileSkillRoot, settings, exclusions) ? "enabled" : "disabled", skillFile]);
    }
  }
  return rows.sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]));
}

type ExtensionIdentity = { name: string; aliases: string[] };

export async function extensionRows(paths: string[], exclusions: string[], enabledExtensions?: string[], identitiesByPath = new Map<string, ExtensionIdentity>()): Promise<Row[]> {
  const rows: Row[] = [];
  const enabled = (identity: ExtensionIdentity, path: string) => !enabledExtensions || enabledExtensions.includes("*") || identity.aliases.some((name) => enabledExtensions.includes(name)) ? !isExcluded(path, exclusions) : false;
  for (const path of paths) {
    if (!existsSync(path)) continue;
    if ([".ts", ".js"].includes(extname(path))) {
      const identity = identitiesByPath.get(path) ?? { name: basename(path, extname(path)), aliases: [basename(path, extname(path))] };
      rows.push([identity.name, enabled(identity, path) ? "enabled" : "disabled", path]);
      continue;
    }
    // A configured directory with index.ts/index.js is one extension. Its
    // sibling source/config files are implementation details, not extensions.
    if (existsSync(join(path, "index.ts")) || existsSync(join(path, "index.js"))) {
      const identity = identitiesByPath.get(path) ?? { name: basename(path), aliases: [basename(path)] };
      rows.push([identity.name, enabled(identity, path) ? "enabled" : "disabled", path]);
      continue;
    }
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isFile() && [".ts", ".js"].includes(extname(entry.name))) {
        const resourcePath = join(path, entry.name);
        const identity = identitiesByPath.get(resourcePath) ?? { name: basename(entry.name, extname(entry.name)), aliases: [basename(entry.name, extname(entry.name))] };
        rows.push([identity.name, enabled(identity, resourcePath) ? "enabled" : "disabled", resourcePath]);
      } else if (entry.isDirectory() && (existsSync(join(path, entry.name, "index.ts")) || existsSync(join(path, entry.name, "index.js")))) {
        const resourcePath = join(path, entry.name);
        const identity = identitiesByPath.get(resourcePath) ?? { name: entry.name, aliases: [entry.name] };
        rows.push([identity.name, enabled(identity, resourcePath) ? "enabled" : "disabled", resourcePath]);
      }
    }
  }
  return rows.sort((a, b) => a[0].localeCompare(b[0]));
}

type PackageResourceKind = "extensions" | "skills";
type ConfiguredPackage = InstalledPackage & { source: string; manifest?: InstalledPackage["manifest"] & { version?: string; description?: string } };

function packageBase(source: string, resourceRoot: string): string | undefined {
  if (source.startsWith("npm:")) return join(resourceRoot, "npm", "node_modules", source.slice(4));
  if (source.startsWith(".") || source.startsWith("/")) return resolve(resourceRoot, source);
  if (!source.startsWith("git:") && !/^(?:https?|ssh):\/\//.test(source)) return undefined;
  let remote = source.replace(/^git:/, "");
  const ref = remote.lastIndexOf("@");
  if (ref > remote.lastIndexOf("/")) remote = remote.slice(0, ref);
  remote = remote.replace(/^https?:\/\//, "").replace(/^ssh:\/\/git@/, "").replace(/^git@/, "").replace(/^([^/:]+):/, "$1/").replace(/\.git$/, "");
  return join(resourceRoot, "git", remote);
}

async function configuredPackages(resourceRoot: string, settings: Record<string, unknown>): Promise<ConfiguredPackage[]> {
  const sources = Array.isArray(settings.packages) ? settings.packages.filter((value): value is string => typeof value === "string") : [];
  const packages: ConfiguredPackage[] = [];
  for (const source of sources) {
    const base = packageBase(source, resourceRoot);
    if (!base) continue;
    try {
      const manifest = JSON.parse(await readFile(join(base, "package.json"), "utf8")) as ConfiguredPackage["manifest"] & { name?: string };
      packages.push({ source, base, name: manifest?.name ?? source, manifest });
    } catch {
      packages.push({ source, base, name: source.replace(/^npm:/, "") });
    }
  }
  return packages;
}

async function configuredPackageResources(resourceRoot: string, settings: Record<string, unknown>, kind: PackageResourceKind): Promise<Array<{ path: string; packageName: string; name?: string }>> {
  const paths: Array<{ path: string; packageName: string; name?: string }> = [];
  for (const pkg of await configuredPackages(resourceRoot, settings)) {
    const entries = pkg.manifest?.pi?.[kind];
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (typeof entry === "string") paths.push({ path: join(pkg.base, entry), packageName: pkg.name });
    }
  }
  return paths;
}

async function configuredPackageExtensions(resourceRoot: string, settings: Record<string, unknown>) {
  return packageExtensions(await configuredPackages(resourceRoot, settings));
}

async function packageToolSources(resourceRoot: string, settings: Record<string, unknown>, names: string[]): Promise<Map<string, string>> {
  const sources = new Map<string, string>();
  for (const { path, packageName } of await configuredPackageExtensions(resourceRoot, settings)) try { const source = await readFile(path, "utf8"); for (const name of names) if (source.includes(`"${name}"`) || source.includes(`'${name}'`) || source.includes(`\`${name}\``)) sources.set(name, packageName); } catch {}
  return sources;
}

async function packageRows(resourceRoot: string, settings: Record<string, unknown>): Promise<Row[]> {
  return (await configuredPackages(resourceRoot, settings))
    .map((pkg) => [pkg.name, existsSync(join(pkg.base, "package.json")) ? "enabled" : "disabled", pkg.manifest ? `${pkg.manifest.version ?? "unknown version"}${pkg.manifest.description ? ` · ${pkg.manifest.description}` : ""}` : "package metadata unavailable"] as Row)
    .sort((left, right) => left[0].localeCompare(right[0]));
}

async function applyPackageAction(action: PackageAction) {
  const { resourceRoot, runtimeSettings } = await readSettings();
  const agentDir = resourceRoot, settings = runtimeSettings;
  const name = action.target.replace(/^npm:/, "");
  if (!existsSync(join(resourceRoot, "npm", "node_modules", name, "package.json"))) throw new Error(`Package "${name}" is not installed in ${join(resourceRoot, "npm")}.`);
  const entry = `npm:${name}`, configured = Array.isArray(settings.packages) ? settings.packages.filter((value): value is string => typeof value === "string") : [];
  const packages = action.action === "enable" ? [...new Set([...configured.filter((value) => value !== name), entry])] : configured.filter((value) => value !== entry && value !== name);
  const updated = { ...settings, packages } as Record<string, unknown>; if (packages.length === 0) delete updated.packages;
  await writeFile(join(agentDir, "settings.json"), `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  console.log(`Package "${name}" ${action.action === "enable" ? "enabled" : "disabled"} in ${join(agentDir, "settings.json")}. Use /reload to apply.`);
}

async function writeTable(table: string, rawStdout = false) {
  // Pi redirects extension output to stderr in print mode; this table is the CLI result.
  const write = rawStdout ? Writable.prototype.write : process.stdout.write;
  await new Promise<void>((resolveWrite, reject) => write.call(process.stdout, `${table}\n`, (error?: Error | null) => error ? reject(error) : resolveWrite()));
}

function setExclusion(entries: string[], resourcePath: string, disable: boolean) {
  // Pi applies exact exclusions (`-path`) to resources discovered through a
  // package manifest. `!path` is a glob exclusion and is retained only as a
  // legacy value when reading existing settings.
  const exactExclusion = `-${resourcePath}`;
  const legacyGlobExclusion = `!${resourcePath}`;
  if (disable) return [...entries.filter((entry) => entry !== legacyGlobExclusion && entry !== exactExclusion), exactExclusion];
  return entries.filter((entry) => entry !== exactExclusion && entry !== legacyGlobExclusion);
}

export async function findResource(kind: "extensions" | "skills", target: string, settings: Record<string, unknown>, agentDir: string, resourceRoot: string) {
  if (kind === "extensions") {
    const catalog = await extensionCatalog(resourceRoot, settings);
    return resolveExtension(catalog, target)?.path ?? (existsSync(target) ? resolveExtension(catalog, resolve(target))?.path : undefined);
  }
  if (existsSync(target)) {
    if (kind === "skills" && (basename(target) === "SKILL.md" || existsSync(join(target, "SKILL.md")))) {
      return basename(target) === "SKILL.md" ? dirname(target) : target;
    }
  }

  const rawEntries = Array.isArray(settings[kind]) ? settings[kind].filter((entry): entry is string => typeof entry === "string") : [];
  const roots = [join(agentDir, kind), ...(kind === "skills" ? [join(resourceRoot, "skills")] : []), ...rawEntries.filter((entry) => !/^[!+\-]/.test(entry)), join(process.cwd(), ".pi", kind)];
  const name = target.replace(/^[!+\-]+/, "");
  for (const entry of await configuredPackageResources(resourceRoot, settings, "skills")) {
    for (const skillFile of await findSkillFiles(entry.path)) {
      if (basename(dirname(skillFile)) === name) return dirname(skillFile);
    }
  }

  for (const root of [...new Set(roots)]) {
    if (!existsSync(root)) continue;
    for (const skillFile of await findSkillFiles(root)) {
      const resourcePath = dirname(skillFile);
      if (basename(resourcePath) === name) return resourcePath;
    }
  }
  return undefined;
}

function isWithin(path: string, root: string) {
  const value = relative(root, path);
  return value !== "" && !value.startsWith("../") && value !== ".." && !value.startsWith("..\\");
}

async function applyProfileSkillAction(action: ParsedAction, resourcePath: string, settings: Record<string, unknown>, agentDir: string, resourceRoot: string, settingsPath: string): Promise<boolean> {
  const profile = settings.profile;
  if (!profile || typeof profile !== "object" || agentDir === resourceRoot) return false;
  const sharedRoot = join(resourceRoot, "skills");
  const profileRoot = join(agentDir, "skills");
  const source = isWithin(resourcePath, sharedRoot) ? { root: sharedRoot, key: "enabledSkills" } : isWithin(resourcePath, profileRoot) ? { root: profileRoot, key: "enabledProfileSkills" } : undefined;
  if (!source) return false;

  const name = relative(source.root, resourcePath).replaceAll("\\", "/");
  const profileSettings = profile as Record<string, unknown>;
  const configuredValue = profileSettings[source.key];
  const configured = Array.isArray(configuredValue)
    ? configuredValue.filter((value): value is string => typeof value === "string")
    : undefined;
  let updated: string[];
  if (action.action === "enable") {
    updated = !configured || configured.includes("*") ? (configured ?? ["*"]) : [...new Set([...configured, name])];
  } else if (!configured || configured.includes("*")) {
    const names = [...new Set((await findSkillFiles(source.root)).map((file) => relative(source.root, dirname(file)).replaceAll("\\", "/")))];
    updated = names.filter((entry) => entry !== name);
  } else {
    updated = configured.filter((entry) => entry !== name);
  }

  if (configured && configured.length === updated.length && configured.every((entry, index) => entry === updated[index])) {
    console.log(`Skill "${name}" is already ${action.action}d for this profile.`);
    return true;
  }
  const updatedProfile = { ...(profile as Record<string, unknown>), [source.key]: updated };
  await writeFile(settingsPath, `${JSON.stringify({ ...settings, profile: updatedProfile }, null, 2)}\n`, "utf8");
  console.log(`Skill "${name}" ${action.action}d for this profile. Use /reload to apply.`);
  return true;
}

async function applyAction(action: ParsedAction) {
  const loaded = await readSettings();
  const resourceRoot = loaded.resourceRoot;
  // An extension is runtime-wide. Tools and Skills remain profile-scoped.
  const agentDir = action.kind === "extensions" ? resourceRoot : loaded.agentDir;
  const settings = action.kind === "extensions" ? loaded.runtimeSettings : loaded.settings;
  const settingsPath = join(agentDir, "settings.json");
  const enable = action.action === "enable";

  if (action.kind === "tools") {
    if (!(BUILTIN_TOOLS as readonly string[]).includes(action.target)) {
      throw new Error(`\"${action.target}\" não é uma tool nativa. Desabilite a extension que fornece essa tool.`);
    }
    const configured = activeBuiltinTools(settings);
    const updatedTools = updatedBuiltinTools(settings, action.target, enable);
    const effectiveUpdatedTools = updatedTools ?? activeBuiltinTools({});
    if (configured.length === effectiveUpdatedTools.length && configured.every((tool, index) => tool === effectiveUpdatedTools[index])) {
      console.log(`Tool \"${action.target}\" já está ${enable ? "habilitada" : "desabilitada"}.`);
      return;
    }
    const updatedSettings: Record<string, unknown> = { ...settings };
    if (updatedTools) updatedSettings.defaultTools = updatedTools;
    else delete updatedSettings.defaultTools;
    await writeFile(settingsPath, `${JSON.stringify(updatedSettings, null, 2)}\n`, "utf8");
    console.log(`Tool \"${action.target}\" ${enable ? "habilitada" : "desabilitada"} em ${settingsPath}. Use /reload para aplicar.`);
    return;
  }

  const resourcePath = await findResource(action.kind, action.target, settings, agentDir, resourceRoot);
  if (!resourcePath) throw new Error(`${action.kind.slice(0, -1)} \"${action.target}\" não encontrada.`);
  if (action.kind === "skills" && await applyProfileSkillAction(action, resourcePath, settings, agentDir, resourceRoot, settingsPath)) return;
  if (action.kind === "extensions") {
    const catalog = await extensionCatalog(resourceRoot, settings);
    const identity = resolveExtension(catalog, resourcePath)!;
    const updatedSettings = updatedExtensionSettings(settings, resourcePath, identity, enable, resourceRoot, catalog);
    if (JSON.stringify(settings) === JSON.stringify(updatedSettings)) {
      console.log(`Extension \"${action.target}\" is already ${enable ? "enabled" : "disabled"}.`);
      return;
    }
    await writeFile(settingsPath, `${JSON.stringify(updatedSettings, null, 2)}\n`, "utf8");
    console.log(`Extension \"${identity.name}\" ${enable ? "enabled" : "disabled"} in ${settingsPath}. Use /reload to apply.`);
    return;
  }
  const configuredEntries = settings[action.kind];
  const entries = Array.isArray(configuredEntries)
    ? configuredEntries.filter((entry): entry is string => typeof entry === "string")
    : [];
  const updatedEntries = setExclusion(entries, resourcePath, !enable);
  if (entries.length === updatedEntries.length && entries.every((entry, index) => entry === updatedEntries[index])) {
    console.log(`${action.kind.slice(0, -1)} \"${action.target}\" já está ${enable ? "habilitada" : "desabilitada"}.`);
    return;
  }
  const updatedSettings: Record<string, unknown> = { ...settings, [action.kind]: updatedEntries };
  if (updatedEntries.length === 0) delete updatedSettings[action.kind];
  await writeFile(settingsPath, `${JSON.stringify(updatedSettings, null, 2)}\n`, "utf8");
  console.log(`${action.kind.slice(0, -1)} \"${action.target}\" ${enable ? "habilitada" : "desabilitada"} em ${settingsPath}. Use /reload para aplicar.`);
}

export default async function (pi: ExtensionAPI) {
  pi.registerFlag("list-sessions", {
    description: "List saved Pi sessions",
    type: "boolean",
    default: false,
  });

  const rawArgs = process.argv.slice(2);
  const args = withoutTuiModeArgs(rawArgs);
  // Remote commands must reach the profiles extension before this extension
  // creates its local --no-session helper process. The remote Pi will process
  // resource commands on its own host/runtime.
  if (args[0] === "profile" || args.some((arg) => /^remote:[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(arg))) return;
  if (args[0] === "services") {
    try {
      if (requestedProfile() || (process.env.PI_ACTIVE_PROFILE && process.env.PI_ACTIVE_PROFILE !== "default")) throw new Error(servicesProfileError);
      const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
      const { action, rows, failed } = await manageServices(args.slice(1), { agentDir, pulseDir: process.env.PI_PROFILE_ROOT });
      await writeTable(ResourceTable({ title: `SERVICES${action === "status" ? "" : ` · ${action.toUpperCase()}`}`, headers: ["SERVICE", "STATUS", "DETAILS"], rows }));
      process.exit(failed ? 1 : 0);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }
  const kind = kindFromArgs(args);
  const action = actionFromArgs(args);
  const packageRequested = packageRequestedFromArgs(args);
  const packageAction = packageActionFromArgs(args);
  const sessionRename = sessionRenameFromArgs(args);
  const sessionListIndex = args.findIndex((arg, index) => arg === "sessions" && args[index + 1] === "list");
  const sessionFilterCandidate = sessionListIndex >= 0 ? args[sessionListIndex + 2] : undefined;
  const sessionFilter = sessionFilterCandidate?.startsWith("--") ? undefined : sessionFilterCandidate;
  if (sessionFilter !== undefined && sessionFilter !== "pulses" && sessionFilter !== "." && sessionFilter !== "last") throw new Error(`Unknown sessions list filter: ${sessionFilter}`);
  const sessionRequested = args.some((arg) => arg === "--list-sessions" || arg === "--list-sessions=true") || sessionListIndex >= 0;
  if (!kind && !action && !packageRequested && !packageAction && !sessionRequested && !sessionRename) return;

  // These listings finish during extension initialization, before Pi creates a
  // session. An explicit --profile still needs the existing profile dispatch.
  const staticList = !action && !packageAction && !sessionRequested && !sessionRename && (packageRequested || kind === "skills" || kind === "extensions");
  const inline = !requestedProfile() && (staticList || sessionRequested);
  if (!inline && process.env.PI_CLI_RESOURCES !== "1" && !sessionRename) {
    const profile = requestedProfile();
    const root = process.env.PI_PROFILE_ROOT ?? process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
    const target = profile ? join(root, "profiles", profile) : process.env.PI_CODING_AGENT_DIR;
    const pi = piCommand();
    const child = spawn(pi.command, [...pi.args, "--no-session", ...rawArgs], {
      stdio: "inherit",
      env: { ...process.env, ...await sessionListDirectoryEnvironment(args), PI_CLI_RESOURCES: "1", PI_CODING_AGENT_DIR: target, PI_PROFILE_ROOT: root, ...(profile ? { PI_ACTIVE_PROFILE: profile } : {}) },
    });
    const code = await new Promise<number>((resolveExit, reject) => {
      child.once("error", reject);
      child.once("exit", (exitCode) => resolveExit(exitCode ?? 1));
    });
    process.exit(code);
  }

  if (sessionRequested) {
    const sessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
    const sessions = await listSessionMetadata(agentDir, sessionDir);
    const profile = process.env.PI_ACTIVE_PROFILE ?? requestedProfile() ?? "default", root = process.env.PI_PROFILE_ROOT ?? process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
    const pulseExecutions = pulseExecutionSessions(root, profile);
    const directory = sessionFilter === "." ? process.env.PI_SESSION_LIST_CWD ?? process.cwd() : undefined;
    const selected = directory === undefined ? sessions : await sessionsInDirectory(sessions, directory);
    const listed = partitionPulseSessions(selected, pulseExecutions);
    if (sessionFilter === "last") {
      const { recentSessions, recentSessionTable, sessionSummarizer, summarizeRecentSessions } = await import("./lib/session-list-recent.ts");
      const recent = recentSessions(listed.normal, listed.pulses, pulseExecutions.values(), applicationSessionActivity(root, profile), Date.now());
      if (recent.some((session) => session.transcript)) {
        if (process.env.PI_SESSION_LIST_RECENT_WORKER !== "1") {
          // Use Pi's native model registry without entering the TUI or waiting for piped input.
          const command = piCommand();
          const child = spawn(command.command, [...command.args, "--print", "--no-session", ...rawArgs], {
            stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, PI_SESSION_LIST_RECENT_WORKER: "1" },
          });
          const code = await new Promise<number>((resolveExit, reject) => {
            child.once("error", reject);
            child.once("exit", (exitCode) => resolveExit(exitCode ?? 1));
          });
          process.exit(code);
        }
        const { settings } = await readSettings();
        // Native model selection and extension-provided models are ready at session_start.
        // Call the registry directly so no agent prompt, tools, or persisted turn is created.
        pi.on("session_start", async (_event, ctx) => {
          try {
            const summaries = await summarizeRecentSessions(recent, sessionSummarizer(ctx, settings));
            await writeTable(recentSessionTable(recent, summaries, process.stdout.columns), true);
            process.exit(0);
          } catch (error) {
            console.error(error instanceof Error ? error.message : String(error));
            process.exit(1);
          }
        });
        return;
      }
      const summaries = await summarizeRecentSessions(recent, undefined);
      await writeTable(recentSessionTable(recent, summaries, process.stdout.columns), true);
    } else if (sessionFilter === "pulses") await writeTable(PulseSessionTable(listed.pulses));
    else await writeTable([SessionTable({ sessions: listed.normal }), ApplicationSessionTable(root, profile, directory === undefined ? undefined : new Set(listed.normal.map((session) => session.id)))].filter(Boolean).join("\n\n"));
    process.exit(0);
  }

  if (sessionRename) {
    try {
      if (!sessionRename.name) throw new Error("Session name cannot be empty.");
      const profile = process.env.PI_ACTIVE_PROFILE ?? requestedProfile();
      const root = process.env.PI_PROFILE_ROOT ?? process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
      const sessionDir = profile && profile !== "default" ? join(root, "profiles", profile, "sessions") : process.env.PI_CODING_AGENT_SESSION_DIR;
      const sessions = sessionDir ? await SessionManager.listAll(sessionDir) : await SessionManager.listAll();
      const existing = sessions.find((session) => session.id === sessionRename.id);
      if (!existing) throw new Error(`Session '${sessionRename.id}' not found.`);
      SessionManager.open(existing.path, sessionDir, process.cwd()).appendSessionInfo(sessionRename.name);
      console.log(`Session '${sessionRename.id}' renamed to '${sessionRename.name}'.`);
      process.exit(0);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }

  if (packageAction) {
    try {
      await applyPackageAction(packageAction);
      process.exit(0);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }

  if (action) {
    try {
      await applyAction(action);
      process.exit(0);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }

  const list = async () => {
    if (packageRequested) {
      const { resourceRoot, runtimeSettings } = await readSettings();
      await writeTable(ResourceTable({ title: "PACKAGES", headers: ["NAME", "STATUS", "VERSION / DESCRIPTION"], rows: await packageRows(resourceRoot, runtimeSettings), highlightStatus: true }));
    } else if (kind === "tools") {
      const active = new Set(pi.getActiveTools());
      const { resourceRoot, runtimeSettings } = await readSettings();
      const sources = await packageToolSources(resourceRoot, runtimeSettings, pi.getAllTools().map((tool) => tool.name).filter((name) => !(BUILTIN_TOOLS as readonly string[]).includes(name)));
      const rows: SourceRow[] = pi.getAllTools()
        .map((tool) => [tool.name, active.has(tool.name) ? "enabled" : "disabled", (BUILTIN_TOOLS as readonly string[]).includes(tool.name) ? "Built-in" : sources.has(tool.name) ? `npm: ${sources.get(tool.name)}` : "Extension", tool.description] as SourceRow)
        .sort((a, b) => a[0].localeCompare(b[0]));
      await writeTable(SourceTable({ title: "TOOLS", detailHeader: "DESCRIPTION", rows }));
    } else if (kind) {
      const loaded = await readSettings();
      const resourceRoot = loaded.resourceRoot;
      if (kind === "extensions") {
        const rows: SourceRow[] = (await extensionCatalog(resourceRoot, loaded.runtimeSettings)).map((entry) => [entry.name, entry.enabled ? "enabled" : "disabled", entry.packageName ? `Package: ${entry.packageName}` : "Local", entry.path]);
        await writeTable(SourceTable({ title: "EXTENSIONS", detailHeader: "PATH", rows }));
        process.exit(0);
      }
      const agentDir = loaded.agentDir;
      const settings = loaded.settings;
      const configuredEntries = settings[kind];
      const rawEntries = Array.isArray(configuredEntries) ? configuredEntries.filter((value): value is string => typeof value === "string") : [];
      const configuredPaths = rawEntries.filter((value) => !/^[!+\-]/.test(value));
      const exclusions = rawEntries.filter((value) => value.startsWith("!") || value.startsWith("-"));
      const catalogRoot = join(resourceRoot, kind);
      const packageResources = await configuredPackageResources(resourceRoot, loaded.runtimeSettings, "skills");
      const paths = [...new Set([catalogRoot, ...configuredPaths, ...packageResources.map(({ path }) => path)])];
      const profileSkillRoot = loaded.agentDir !== resourceRoot ? join(loaded.agentDir, "skills") : undefined;
      const rows: SourceRow[] = (await skillRows(paths, catalogRoot, profileSkillRoot, settings, exclusions)).map((row) => {
        const packageName = packageResources.find(({ path }) => row[2] === path || isWithin(row[2], path))?.packageName;
        const source = packageName ? `Package: ${packageName}` : (row[2].startsWith(join(resourceRoot, "skills")) ? "Shared" : row[2].includes("/profiles/") ? "Profile" : "Local");
        return [row[0], row[1], source, row[2]];
      });
      await writeTable(SourceTable({ title: kind.toUpperCase(), detailHeader: "PATH", rows }));
    }
    process.exit(0);
  };
  if (inline && staticList) await list();
  else pi.on("session_start", list);
}
