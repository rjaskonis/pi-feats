export type ToolPreviewValue = string | number | boolean | null;
export type ToolPreview = { fields?: Record<string, ToolPreviewValue>; omitted?: true; masked?: true; truncated?: true };

export type AgentActivityEvent =
  | { kind: "tool"; at: string; id: string; name: string; parentId?: string; status: "running" | "completed" | "failed" | "interrupted" | "continuing"; durationMs?: number; startedIn?: string; arguments?: { requested: ToolPreview }; result?: ToolPreview }
  | { kind: "skill-read"; at: string; name: string; toolCallId: string }
  | { kind: "client-tool"; at: string; id: string; name: string; status: "requested" | "result-received"; requestedIn?: string; failed?: boolean; arguments?: { sent: ToolPreview }; result?: ToolPreview };

export type AgentActivity = { availableSkills?: string[]; events: AgentActivityEvent[]; truncated: boolean };
export type AgentActivitySink = (event: Record<string, unknown>) => void;
