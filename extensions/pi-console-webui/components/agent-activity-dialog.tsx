"use client";

import { useId, useRef, useState } from "react";
import { Activity, X } from "lucide-react";
import { JsonView } from "@/components/json-view";
import type { AgentActivity } from "../../lib/agent-activity-types";

export function AgentActivityDialog({ callId, activity, running, onSelectCall }: {
  callId: string;
  activity?: AgentActivity;
  running?: boolean;
  onSelectCall?: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const heading = useId();
  const tools = activity?.events.filter((event) => event.kind === "tool" || (event.kind === "client-tool" && event.status === "requested")).length ?? 0;
  const errors = activity?.events.filter((event) => (event.kind === "tool" && event.status === "failed") || (event.kind === "client-tool" && event.failed)).length ?? 0;
  const reads = activity?.events.filter((event) => event.kind === "skill-read").length ?? 0;
  const related = [...new Set(activity?.events.flatMap((event) => {
    const id = event.kind === "client-tool" ? event.requestedIn : event.kind === "tool" ? event.startedIn : undefined;
    return id && id !== callId ? [id] : [];
  }))];
  const summary = activity && [
    `${tools} ${tools === 1 ? "tool call" : "tool calls"}`,
    ...(errors ? [`${errors} ${errors === 1 ? "error" : "errors"}`] : []),
    ...(reads ? [`${reads} ${reads === 1 ? "skill read" : "skill reads"}`] : []),
  ].join(" · ");

  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => { dialog.current?.showModal(); setOpen(true); }} className="flex w-full items-center gap-2 rounded-lg border border-zinc-200 bg-white p-3 text-left text-sm hover:bg-zinc-50">
      <Activity size={16} aria-hidden="true"/>
      <span><b>View agent activity</b>{summary && <span className="block text-xs text-zinc-500">{summary}</span>}</span>
    </button>
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby={heading} className="m-auto w-[min(52rem,calc(100%_-_2rem))] max-w-none rounded-xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-xl backdrop:bg-zinc-950/45">
      <header className="flex items-start justify-between gap-4 border-b border-zinc-200 p-4">
        <div><h2 id={heading} className="font-semibold">Agent activity</h2><p className="break-all text-xs text-zinc-500">Call {callId}</p></div>
        <button type="button" aria-label="Close" onClick={() => dialog.current?.close()} className="rounded-md p-2 hover:bg-zinc-100"><X size={18}/></button>
      </header>
      {open && <div className="max-h-[65vh] space-y-3 overflow-auto p-4">
        {!activity && <p className="text-sm text-zinc-600">{running ? "Activity is available after the call finishes." : "Activity was not recorded for this call or is no longer available."}</p>}
        {activity?.truncated && <p className="text-sm text-amber-700">Activity was truncated.</p>}
        {activity && activity.events.length === 0 && <p className="text-sm text-zinc-600">No tool calls or skill reads were recorded.</p>}
        {onSelectCall && related.map((id) => <button key={id} type="button" className="block break-all text-left text-xs text-sky-700 underline" onClick={() => { dialog.current?.close(); onSelectCall(id); }}>Open tool request {id}</button>)}
        {activity && <JsonView value={activity}/>}
      </div>}
    </dialog>
  </>;
}
