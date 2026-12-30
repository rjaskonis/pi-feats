import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { CLIENT_PREFIX } from "./openai-client-contract.ts";
import { CompatibilityError, permitsTool, type ToolChoice } from "./openai-contract.ts";

/** Freeze the intersection of the startup loadout and the request's exact names. */
export function restrictOpenAITools(session: AgentSession, choice: Exclude<ToolChoice, "auto">, setSkillsVisible: (visible: boolean) => void): void {
  const allowed = new Set(session.getActiveToolNames().filter((name) => permitsTool(choice, name.startsWith(CLIENT_PREFIX) ? name.slice(CLIENT_PREFIX.length) : name)));
  // The SDK constructor's `tools` option activates even normally inactive tools.
  // Narrow the initialized session at the registry instead, using the same
  // exclusion hook as SDK excludeTools. This covers late registration, loadout
  // changes and nested calls (codemode/deferred tools can otherwise stay callable).
  const registry = session as unknown as { _excludedTools?: (name: string) => boolean; _refreshToolRegistry?: () => void };
  if (!("_excludedTools" in registry) || typeof registry._refreshToolRegistry !== "function") {
    throw new CompatibilityError("The Pi SDK cannot enforce this tool choice.", "tool_choice", 502, "worker_configuration_error");
  }
  const isExcluded = registry._excludedTools;
  registry._excludedTools = (name) => !allowed.has(name) || !!isExcluded?.(name);
  setSkillsVisible(allowed.has("read") || allowed.has("bash"));
  registry._refreshToolRegistry();
}
