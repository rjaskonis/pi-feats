import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEndpoint } from "../scripts/pi-agent-browse/overlay/endpoint.ts";

test("one address form normalizes standalone, loopback Console and secure remote targets", () => {
  for (const [input, expected] of [
    ["localhost", "ws://127.0.0.1:20087/extension"],
    ["localhost:20087", "ws://127.0.0.1:20087/extension"],
    ["http://localhost:8767", "ws://127.0.0.1:8767/api/browser/connect"],
    ["ws://127.0.0.1/api/browser/connect", "ws://127.0.0.1/api/browser/connect"],
    ["ws://localhost:20087/api/browser/connect", "ws://127.0.0.1:20087/api/browser/connect"],
    ["pi.example.test", "wss://pi.example.test/api/browser/connect"],
    [" https://PI.EXAMPLE.TEST:443/ ", "wss://pi.example.test/api/browser/connect"],
    ["wss://pi.example.test:8443/api/browser/connect", "wss://pi.example.test:8443/api/browser/connect"],
  ]) assert.equal(parseEndpoint(input), expected, input);
});

test("connections never downgrade remote endpoints or accept credentials, query strings or unrelated paths", () => {
  for (const invalid of ["", "ftp://localhost", "ws://pi.example.test", "http://192.168.1.1", "ws://127.1:20087", "ws://0.0.0.0:20087", "wss://user:secret@pi.example.test", "pi.example.test?secret=code", "wss://pi.example.test/extension", "https://pi.example.test/other", "localhost:0", "localhost:65536", "wss://pi.example.test\\localhost"])
    assert.throws(() => parseEndpoint(invalid), undefined, invalid);
});
