import { parseEndpoint, displayAddress } from "./pi-endpoint"
import { normalizePairingCode, type PairingCode } from "../background/pairing"
import type { AgentRelayStatus } from "./protocol"

export const connectionsKey = "piBrowseConnectionsV1"
export type Destination = { id: string; name: string; endpoint: string; token?: string; code?: PairingCode }
type Saved = Omit<Destination, "code"> & { token: string; profile?: string }
type Registry = { entries: Saved[]; active?: string }
type Relay = {
  state(): { status: AgentRelayStatus; browser?: { name: string } }
  useConnection(destination?: Destination): Promise<void>
}

export function manageConnections(relay: Relay, changed: () => void) {
  let queue: Promise<unknown> = Promise.resolve()
  let pending: Destination | undefined
  const read = async (): Promise<Registry> => {
    const stored = await chrome.storage.local.get(connectionsKey)
    return (stored[connectionsKey] as Registry | undefined) ?? { entries: [] }
  }
  const save = async (data: Registry) => {
    await chrome.storage.local.set({ [connectionsKey]: data })
    changed()
  }
  const initialized = (async () => {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
    const legacy = await chrome.storage.local.get([connectionsKey, "agentRelayAddress", "agentRelayTokens", "piPairingAddress", "agentRelayProfile"])
    if (!legacy[connectionsKey]) {
      const address = legacy.agentRelayAddress || legacy.piPairingAddress
      const token = typeof address === "string" && legacy.agentRelayTokens?.[address]
      const id = legacy.agentRelayProfile?.id
      if (typeof address === "string" && typeof token === "string" && typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        try {
          const endpoint = parseEndpoint(address)
          const entry = { id, name: displayAddress(endpoint), endpoint, token }
          await save({ active: entry.id, entries: [entry] })
        } catch { /* Preserve the old data; a new pairing can be added manually. */ }
      }
    }
    const data = await read()
    const active = data.entries.find(entry => entry.id === data.active)
    if (active) await relay.useConnection({ ...active })
  })()

  const list = async () => {
    const data = await read()
    const status = relay.state().status
    return {
      entries: data.entries.map(({ id, name, endpoint, profile }) => ({ id, name, address: displayAddress(endpoint), profile })),
      active: data.active,
      connecting: pending?.name,
      status,
    }
  }
  const run = (operate: () => Promise<unknown>) => {
    const operation = queue.then(() => initialized).then(operate)
    queue = operation.catch(() => undefined)
    return operation
  }
  return (message: { command: string; id?: string; name?: string; address?: string; code?: string }) => {
    if (message.command === "list") return initialized.then(list)
    return run(async () => {
      const data = await read()
      const entry = data.entries.find(item => item.id === message.id)
      switch (message.command) {
        case "add": {
          if (message.id && !entry) throw new Error("This connection no longer exists.")
          const endpoint = entry?.endpoint ?? parseEndpoint(message.address ?? "")
          const code = normalizePairingCode(message.code)
          if (!code || code.legacy) throw new Error("Enter the pairing code shown by Pi (for example, XXXX-XXXX).")
          pending = { id: entry?.id ?? crypto.randomUUID(), name: message.name?.trim().slice(0, 80) || displayAddress(endpoint), endpoint, code }
          try {
            await save({ entries: data.entries })
            await relay.useConnection(pending)
            const deadline = Date.now() + 18000
            while (Date.now() < deadline) {
              const status = relay.state().status
              if (status === "connected" && pending.token) {
                const { id, name, endpoint, token } = pending
                const profile = new URL(endpoint).pathname === "/extension" ? undefined : relay.state().browser?.name
                await save({ active: id, entries: [...data.entries.filter(item => item.id !== id), { id, name, endpoint, token, profile }] })
                return
              }
              if (status === "untrusted") throw new Error("Pairing was refused. Check the address and generate a fresh code in Pi.")
              if (status === "incompatible") throw new Error("This Pi installation uses an incompatible browser protocol. Update Pi or the extension.")
              if (status === "conflict") throw new Error("This browser is already connected. Disconnect it at the destination and retry.")
              if (status === "offline") throw new Error("Pi did not answer. Check the address and whether Pi is running.")
              await new Promise(resolve => setTimeout(resolve, 120))
            }
            throw new Error("The connection timed out. Check that this address accepts Pi browser connections and try a fresh code.")
          } catch (error) {
            await relay.useConnection()
            throw error
          } finally {
            pending = undefined
            changed()
          }
        }
        case "activate":
          if (!entry) throw new Error("This connection no longer exists.")
          await Promise.all([relay.useConnection({ ...entry }), save({ ...data, active: entry.id })])
          return
        case "disconnect":
          await Promise.all([relay.useConnection(), save({ entries: data.entries })])
          return
        case "forget":
          if (!entry) return
          await Promise.all([
            data.active === entry.id ? relay.useConnection() : undefined,
            save({ active: data.active === entry.id ? undefined : data.active, entries: data.entries.filter(item => item.id !== entry.id) }),
          ])
          return
        case "rename": {
          if (!entry) throw new Error("This connection no longer exists.")
          const name = message.name?.trim().slice(0, 80)
          if (!name) throw new Error("Enter a name for this connection.")
          await save({ ...data, entries: data.entries.map(item => item.id === entry.id ? { ...item, name } : item) })
          return
        }
        default: throw new Error("Unknown connection action.")
      }
    })
  }
}
