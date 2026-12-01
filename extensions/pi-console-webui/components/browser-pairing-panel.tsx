"use client";

import { useEffect, useState } from "react";
import { Check, CircleCheck, CircleMinus, Copy, KeyRound, LoaderCircle, Monitor, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";

type BrowserStatus = { available: boolean; transport?: "loopback" | "remote"; pairingPending: boolean; browsers: { id: string; connected: boolean; tabs: number }[] };
async function request(path: string, method = "GET", signal?: AbortSignal) {
  const response = await fetch(`/api/pi/browser/${path}`, { method, cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? data.error ?? "Browser request failed");
  return data;
}
function CopyPairingValue({ value, label }: { value: string; label: string }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (notice !== "Copied.") return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied.");
    } catch { setNotice(`Could not copy. Select the ${label} above and copy it manually.`); }
  }
  const copied = notice === "Copied.";
  return <>
    <Button type="button" className="inline-flex items-center gap-2" onClick={() => void copy()}>
      {copied ? <Check size={16} aria-hidden="true"/> : <Copy size={16} aria-hidden="true"/>}
      {copied ? "Copied" : `Copy ${label}`}
    </Button>
    <span role="status" className="ml-2 text-sm">{notice}</span>
  </>;
}
function ProfileBrowserPairing({ profile, localConsole }: { profile: string; localConsole: boolean }) {
  const [status, setStatus] = useState<BrowserStatus>();
  const [code, setCode] = useState<{ code: string; expiresAt: number; endpoint?: string }>();
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState<"pair" | "unpair">();
  const [error, setError] = useState("");
  const path = `profiles/${encodeURIComponent(profile)}`;
  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;
    const refresh = async () => {
      if (fetching) return; fetching = true;
      try { setStatus(await request(`${path}/status`, "GET", controller.signal)); setError(""); }
      catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
      finally { fetching = false; }
    };
    void refresh();
    const poll = setInterval(() => { void refresh(); setNow(Date.now()); }, 5000);
    return () => { controller.abort(); clearInterval(poll); };
  }, [path]);
  const act = async (action: "pair" | "unpair") => {
    setBusy(action); setError(""); setCode(undefined);
    try {
      const data = await request(`${path}/${action}`, "POST");
      if (action === "pair") { setCode(data); setNow(Date.now()); }
      setStatus(await request(`${path}/status`));
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(undefined); }
  };
  const canRevoke = !!status && (status.browsers.length > 0 || status.pairingPending);
  const loopback = status?.transport === "loopback";
  return <div className="space-y-4 rounded-lg border border-zinc-200 p-4">
    {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {!status ? <p role="status" className="text-sm text-zinc-500">Checking browser pairing…</p> : !status.available || (loopback && !localConsole) ?
      <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{localConsole ? "Browser pairing is unavailable. Check the Pi API configuration." : "For pairing from another computer, configure the Pi API public HTTPS origin and proxy WebSocket upgrades for /api/browser/connect."}</p> : <>
        <p className="text-sm text-zinc-600">In Pi Agent Browse, choose <strong>Add connection</strong>, paste the address and pairing code, then click <strong>Pair and activate</strong>.</p>
        <Button type="button" disabled={!!busy} className="inline-flex items-center gap-2" onClick={() => void act("pair")}>
          {busy === "pair" ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true"/> : <KeyRound size={16} aria-hidden="true"/>}
          {busy === "pair" ? "Generating code…" : "Generate pairing code"}
        </Button>
        {code && <div role="status" className="space-y-2 rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">
          {now >= code.expiresAt ? <p>Pairing code expired. Generate a new code.</p> : !status.pairingPending ? <p>Pairing code used or invalidated. Check the browser connection below.</p> : <>
            {code.endpoint && <div className="space-y-1"><p>Pi address</p><p className="break-all font-mono">{code.endpoint}</p><CopyPairingValue key={code.endpoint} value={code.endpoint} label="address"/></div>}
            <p>Pairing code</p><p className="font-mono text-2xl">{code.code}</p>
            <p>One use. Expires at {new Date(code.expiresAt).toLocaleTimeString()}. Generating another code replaces this one.</p>
            <CopyPairingValue key={code.code} value={code.code} label="code"/>
          </>}
        </div>}
      </>}
    {status && <section className="space-y-2" aria-label="Paired browsers">
      <h4 className="text-sm font-semibold text-zinc-900">Paired browsers</h4>
      {status.browsers.length === 0 ? <p className="rounded-md border border-dashed border-zinc-200 p-3 text-sm text-zinc-600">No browsers paired with this profile.</p> :
        <ul className="space-y-2">{status.browsers.map(browser => <li key={browser.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 p-3 text-sm">
          <span className="flex min-w-0 items-center gap-2 text-zinc-700"><Monitor size={16} className="shrink-0" aria-hidden="true"/><code className="break-all">{browser.id}</code></span>
          {browser.connected
            ? <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800"><CircleCheck size={14} aria-hidden="true"/>Connected</span>
            : <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700"><CircleMinus size={14} aria-hidden="true"/>Disconnected</span>}
        </li>)}</ul>}
      <p className="text-sm text-zinc-600">Only people using this Pi Profile can operate its browser tabs.</p>
    </section>}
    {canRevoke && <div className="border-t border-zinc-200 pt-3">
      <button type="button" disabled={!!busy} className="inline-flex items-center gap-2 rounded-md border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-50" onClick={() => { if (window.confirm(`Revoke all paired browsers and pending codes for ${profile}?`)) void act("unpair"); }}>
        {busy === "unpair" ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true"/> : <ShieldOff size={16} aria-hidden="true"/>}
        {busy === "unpair" ? "Revoking access…" : "Revoke all browser access"}
      </button>
    </div>}
  </div>;
}
function ConsoleBrowserPairing({ localConsole }: { localConsole: boolean }) {
  const [profiles, setProfiles] = useState<{ name: string }[]>([]);
  const [profile, setProfile] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/pi/profiles", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Could not load Pi Profiles.");
        const data = await response.json();
        setProfiles(data.profiles);
      } catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
    })();
    return () => controller.abort();
  }, []);
  return <div className="space-y-3">
    {error && <p role="alert">{error}</p>}
    <label className="flex items-center gap-2 text-sm">Pi Profile
      <select className="rounded border p-2" value={profile} onChange={event => setProfile(event.target.value)}>
        <option value="">Select a profile</option>
        {profiles.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
      </select>
    </label>
    {profile && <ProfileBrowserPairing key={profile} profile={profile} localConsole={localConsole}/>}
  </div>;
}
export function BrowserPairingPanel() {
  const [localConsole, setLocalConsole] = useState(false);
  useEffect(() => setLocalConsole(["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname)), []);
  return <Card className="space-y-5">
    <CardTitle>Connect Chrome</CardTitle>
    <section className="space-y-2">
      <h3 className="font-medium">Standalone Pi (no Console)</h3>
      <p className="text-sm text-zinc-500">Install Pi on the Chrome computer with <code>npm install -g @earendil-works/pi-coding-agent</code>, then <code>pi install npm:pi-feats</code>. The relay uses Pi&apos;s existing Node runtime; no separate native binary, sudo, or incoming public port is required. Linux is validated; macOS/Windows platform smoke tests are pending.</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>Install the extension using the ZIP above.</li>
        <li>In a terminal outside any named profile, run <code>pi browser pair</code>. This starts the shared relay and prints a code. Skip this step if Chrome is already paired with the shared relay.</li>
        <li>In the extension, choose <strong>Add connection</strong>. Paste the address and code from the CLI, then click <strong>Pair and activate</strong>.</li>
      </ol>
      <p className="text-sm">Once connected, Chrome is ready to use from any local Pi Profile. No profile selection or extra setup is needed. Each profile can operate only the tabs it opens.</p>
    </section>
    <section className="space-y-2 border-t pt-4">
      <h3 className="font-medium">{localConsole ? "Pair with this Console" : "Pi on another server"}</h3>
      <p className="text-sm">Pair Chrome with one Pi Profile. Ask the agent in that profile for a code, or generate one here.</p>
      <ConsoleBrowserPairing localConsole={localConsole}/>
    </section>
  </Card>;
}
