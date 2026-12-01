"use client";

import { useState } from "react";
import CodeMirror, { EditorView } from "@uiw/react-codemirror";
import { json as jsonLanguage } from "@codemirror/lang-json";
import { Check, Copy } from "lucide-react";

export const json = (value: unknown) => JSON.stringify(value, null, 2) ?? "No data recorded.";

export function JsonView({ value, expanded = false }: { value: unknown; expanded?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json(value));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch { /* Keep the copy action available for a retry. */ }
  };
  return <div className={`json-view relative overflow-hidden rounded-lg border border-zinc-200${expanded ? " json-view-expanded" : ""}`}><button type="button" className="absolute right-2 top-2 z-10 rounded-md bg-white/90 p-1.5 text-zinc-500 shadow-sm ring-1 ring-zinc-200 hover:bg-zinc-100 hover:text-zinc-900" title="Copy JSON" aria-label="Copy JSON" onClick={() => void copy()}>{copied ? <Check size={15}/> : <Copy size={15}/>}</button><CodeMirror value={json(value)} extensions={expanded ? [jsonLanguage(), EditorView.lineWrapping] : [jsonLanguage()]} editable={false} basicSetup={{ lineNumbers: false, foldGutter: false }} /></div>;
}
