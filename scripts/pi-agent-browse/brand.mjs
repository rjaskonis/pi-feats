import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { universal } from './universal.mjs';

export const upstream = '4da08c2582786fdbaf2e8c22bcfa59b58899d9db';
export const port = 20087;
const name = 'Pi Agent Browse';
// Public key only. Unpacked installations use it to derive a stable Chrome ID.
const key = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqVMYckIR0y0pMEJCxj3BUO0BjxjnUiHacWxm86kkXJMKsaYkQUl5rNwhx8+EZLFs6zJTsVQnS4hADwd2XLfd+C4mvo30kOiJB7t2Mn6jk9MYu+kuNwQkAjlHXiJKYBwej+vcjYGyKQ08Bw607MH19jAd2WWbmktOWpRC7El/zn5YZ8MXr2n2LA2cfV0M89CPO+pZeqVBoLiWOGgROmKUItAFRSX6croGxroyiFC4kD+8pWYG7o3nHLnoCZOKtFisik/z+CWm8CBzjqVU8EEoad4ryUfJI1tBQf/uXcZCl54VlDHv7wMDXEACoKCx33i16k9/MCoSehWzBehVMHPKIwIDAQAB';
export const extensionId = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
  .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));

export function brand(root) {
  const read = file => readFileSync(join(root, file), 'utf8');
  const write = (file, value) => writeFileSync(join(root, file), value);
  const replace = (file, from, to) => {
    const text = read(file);
    if (text.split(from).length !== 2) throw new Error(`Unexpected upstream source in ${file}: ${from}`);
    write(file, text.replace(from, () => to));
  };
  const manifest = JSON.parse(read('public/manifest.json'));
  manifest.name = name;
  manifest.version_name = `${manifest.version}-pi.6`;
  manifest.description = 'Manage which Pi agent can work in background Chrome tabs.';
  manifest.action.default_title = name;
  manifest.action.default_popup = 'popup.html';
  manifest.key = key;
  manifest.content_security_policy = {
    extension_pages: `script-src 'self'; object-src 'self'; connect-src 'self' ws://127.0.0.1:* wss:`,
  };
  write('public/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  replace('src/background/index.ts', 'OpenCode Browse · Click to let agents use this tab', name);
  replace('src/content/page-status.ts', '${MARK}browse', '${MARK}Pi Agent Browse');
  const setup = `<!doctype html>\n<html lang="en"><meta charset="utf-8"><title>Setup · ${name}</title>\n<h1>${name}</h1><p>Copy the address and code from Pi Console or <code>pi browser pair</code>. Open <a href="settings.html">Connections</a> and choose <strong>Add connection</strong>.</p></html>\n`;
  for (const page of ['onboarding.html', 'welcome.html']) write(page, setup);
  // Bind Console proofs to the full endpoint; standalone relay proofs remain compatible.
  const handshake = 'src/background/agent-relay/handshake.ts';
  const pairing = 'src/background/pairing.ts';
  replace(pairing, 'port: number, ownNonce: string, peerNonce: string)', 'port: number, ownNonce: string, peerNonce: string, endpoint = pairingEndpoint(port))');
  replace(pairing, '${pairingEndpoint(port)}|${peerNonce}', '${endpoint}|${peerNonce}');
  replace(pairing, 'export type HandshakeTranscript = { port: number;', 'export type HandshakeTranscript = { endpoint?: string; port: number;');
  replace(pairing, '${pairingEndpoint(transcript.port)}', '${transcript.endpoint ?? pairingEndpoint(transcript.port)}');
  replace(handshake, 'port: Number(new URL(current.url).port),', 'port: Number(new URL(current.url).port || (new URL(current.url).protocol === "wss:" ? "443" : "80")),');
  replace(handshake, 'pending.port, relayNonce, pending.nonce)', 'pending.port, relayNonce, pending.nonce, new URL(current.url).pathname === "/api/browser/connect" ? current.url : undefined)');
  replace(handshake, 'pending.port, pending.nonce, relayNonce)', 'pending.port, pending.nonce, relayNonce, new URL(current.url).pathname === "/api/browser/connect" ? current.url : undefined)');
  replace(handshake, 'port: pending.port,', 'port: pending.port,\n          endpoint: new URL(current.url).pathname === "/api/browser/connect" ? current.url : undefined,');
  replace('src/agent-relay/protocol.ts', 'defaultRelayPort = 19988', `defaultRelayPort = ${port}`);
  replace('src/agent-relay/protocol.ts', '[19990, 19991, 19992, 19993, 19994, 19995, 19996, 19997] as const', '[] as const');
  universal({ read, write, replace });

  const origins = 'rust/crates/browse-relay/src/origins.rs';
  const originText = read(origins);
  const next = originText.indexOf('pub fn validate_host_header');
  if (next < 0) throw new Error('Unexpected upstream origin checks');
  write(origins, `use std::collections::HashSet;\n\n/// Only the private unpacked extension may pair.\npub fn allowed_extension_origins() -> HashSet<String> {\n    ["chrome-extension://${extensionId}".into()].into()\n}\n\n` + originText.slice(next));
  const serve = 'rust/crates/browse-relay/src/serve.rs';
  const serveText = read(serve);
  const hostStart = serveText.indexOf('fn relay_host(');
  const hostEnd = serveText.indexOf('/// Binds the relay', hostStart);
  if (hostStart < 0 || hostEnd < 0) throw new Error('Unexpected upstream listener configuration');
  write(serve, serveText.slice(0, hostStart) + serveText.slice(hostEnd));
  replace(serve, 'let host = relay_host(&paths);', 'let host = IpAddr::from([127, 0, 0, 1]);');
  const launcher = 'rust/crates/browse/src/serve.rs';
  replace(launcher, 'auto_update: Some(Arc::new(update::status_json)),', 'auto_update: None,');
  replace(launcher, 'let mut updater = update::Updater::spawn(Arc::new(move || relay.idle(quiet)));', 'let mut updater: Option<update::Updater> = None;');
  replace(launcher, '        let relay = handle.relay.clone();\n', '');
}
