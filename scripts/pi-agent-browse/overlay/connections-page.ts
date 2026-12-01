import "./pi-connections.css"

type Entry = { id: string; name: string; address: string; profile?: string }
type View = { entries: Entry[]; active?: string; connecting?: string; status: string }
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id)! as T
const editor = $<HTMLDialogElement>("editor")
const form = $<HTMLFormElement>("edit-form")
const address = $<HTMLInputElement>("address")
const code = $<HTMLInputElement>("pair-code")
const name = $<HTMLInputElement>("name")
const submit = $<HTMLButtonElement>("submit")
let editing: Entry | undefined
let busy = false
let lastView = ""
let refreshId = 0
let current: View | undefined

async function rpc<T = void>(command: string, fields = {}): Promise<T> {
  const result = await chrome.runtime.sendMessage({ action: "pi.connections", command, ...fields })
  if (!result || result.error) throw new Error(result?.error ?? "The extension did not answer. Reopen this page and try again.")
  return result.value
}

function notice(element: HTMLElement, message = "", error = false) {
  element.hidden = !message
  element.dataset.error = String(error)
  element.textContent = message
}

function button(label: string, action: () => void) {
  const el = document.createElement("button")
  el.type = "button"
  el.textContent = label
  el.disabled = busy
  el.addEventListener("click", action)
  return el
}

async function act(command: string, fields = {}) {
  if (busy) return
  busy = true
  notice($("notice"))
  try { await rpc(command, fields) }
  catch (error) { notice($("notice"), (error as Error).message, true) }
  finally { busy = false; void refresh() }
}

function row(entry: Entry, active: boolean, status: string, pairing = false) {
  const el = document.createElement(active ? "div" : "li")
  el.className = "entry"
  const copy = document.createElement("div")
  copy.className = "info"
  const title = document.createElement("strong")
  title.textContent = entry.name
  const description = document.createElement("small")
  description.textContent = [entry.address, entry.profile].filter(Boolean).join(" · ")
  copy.append(title, description)
  const pill = document.createElement("span")
  pill.className = "pill"
  const label = active ? ({ connected: "● Connected", connecting: "Connecting…", offline: "Unreachable", untrusted: "Pair again", incompatible: "Update needed", conflict: "Already connected" } as Record<string, string>)[status] ?? "Disconnected" : "Inactive"
  pill.textContent = label
  pill.dataset.state = active ? (["connected", "connecting"].includes(status) ? status : "failed") : "inactive"
  el.append(copy, pill)
  if (pairing) return el
  if (active) {
    if (["offline", "conflict", "incompatible"].includes(status)) el.append(button("Retry", () => void act("activate", { id: entry.id })))
    if (status === "untrusted") el.append(button("Pair again", () => document.body.classList.contains("compact") ? void chrome.runtime.openOptionsPage() : openEditor(undefined, entry)))
    el.append(button("Disconnect", () => void act("disconnect")))
  } else el.append(button("Activate", () => void act("activate", { id: entry.id })))
  const actions = document.createElement("details")
  const summary = document.createElement("summary")
  summary.textContent = "⋯"
  summary.setAttribute("aria-label", `Actions for ${entry.name}`)
  const menu = document.createElement("div")
  menu.append(button("Rename", () => { actions.open = false; openEditor(entry) }), button("Forget", () => {
    actions.open = false
    if (window.confirm(`Forget ${entry.name}? You will need another pairing code to reconnect.`)) void act("forget", { id: entry.id })
  }))
  actions.append(summary, menu)
  el.append(actions)
  return el
}

async function refresh() {
  const id = ++refreshId
  try {
    const data = await rpc<View>("list")
    if (id !== refreshId) return
    $("loading").hidden = true
    current = data
    const key = JSON.stringify([data, busy])
    if (key === lastView) return
    lastView = key
    const active = data.entries.find(entry => entry.id === data.active)
    const inactive = data.entries.filter(entry => entry !== active)
    const pairing = data.connecting
    $("active").hidden = !active && !pairing
    $("saved").hidden = !inactive.length
    $("empty").hidden = !!data.entries.length || !!pairing
    $("entries").replaceChildren(...inactive.map(entry => row(entry, false, data.status)))
    $("active-entry").replaceChildren(...(pairing ? [row({ id: "", name: pairing, address: "Pairing with Pi" }, true, "connecting", true)] : active ? [row(active, true, data.status)] : []))
  } catch (error) {
    if (id !== refreshId) return
    $("loading").hidden = true
    notice($("notice"), (error as Error).message, true)
  }
}

let replacing: Entry | undefined
function openEditor(entry?: Entry, replace?: Entry) {
  editing = entry
  replacing = replace
  form.reset()
  $("editor-title").textContent = entry ? "Rename connection" : replace ? "Pair again" : "Add connection"
  $("edit-help").textContent = entry ? "Pick a name you will recognize in the toolbar." : current?.active ? "Pairing this connection will disconnect the active Pi. Its pairing will stay saved." : "Get the address and code from the Pi you want to connect."
  $("server-fields").hidden = !!entry
  $("optional").hidden = !!entry
  address.required = code.required = !entry
  address.readOnly = !!replace
  name.required = !!entry
  name.value = entry?.name ?? replace?.name ?? ""
  address.value = replace?.address ?? ""
  submit.textContent = entry ? "Save name" : "Pair and activate"
  notice($("edit-status"))
  editor.showModal()
  ;(entry ? name : replace ? code : address).focus()
}
$("add").addEventListener("click", () => openEditor())
$("add-first").addEventListener("click", () => openEditor())
$("manage").addEventListener("click", () => void chrome.runtime.openOptionsPage())
$("diagnostics").addEventListener("click", async () => {
  try {
    const result = await chrome.runtime.sendMessage({ action: "agents.diagnostics" })
    if (!result?.text) throw new Error("Diagnostics are unavailable.")
    await navigator.clipboard.writeText(result.text)
    notice($("notice"), "Diagnostics copied.")
  } catch { notice($("notice"), "Could not copy diagnostics.", true) }
})
$("cancel").addEventListener("click", () => editor.close())
editor.addEventListener("cancel", event => { if (busy) event.preventDefault() })
form.addEventListener("submit", async event => {
  event.preventDefault()
  if (busy) return
  busy = true
  const fields = { id: editing?.id ?? replacing?.id, address: address.value, code: code.value, name: name.value }
  form.querySelectorAll("input, button").forEach(element => { (element as HTMLInputElement | HTMLButtonElement).disabled = true })
  submit.textContent = editing ? "Saving…" : "Connecting…"
  notice($("edit-status"))
  try { await rpc(editing ? "rename" : "add", fields); editor.close() }
  catch (error) { notice($("edit-status"), (error as Error).message, true) }
  finally {
    code.value = ""
    busy = false
    form.querySelectorAll("input, button").forEach(element => { (element as HTMLInputElement | HTMLButtonElement).disabled = false })
    submit.textContent = editing ? "Save name" : "Pair and activate"
    void refresh()
  }
})
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id === chrome.runtime.id && message?.action === "pi.connections.changed") void refresh()
})
void refresh()
