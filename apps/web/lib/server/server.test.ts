/** Server helpers: rate-limit keys, the attestation memo, which key signs for devnet. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { ipKey, rateLimit, recall, remember } from "./http.ts";
import { verifierFor } from "./keys.ts";

test("IPv6 is rate-limited by its /64, IPv4 by address", () => {
  assert.equal(ipKey("203.0.113.9"), "203.0.113.9");
  assert.equal(ipKey("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(ipKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8:1:2:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(ipKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(ipKey("local"), "local");
});

test("a check without record does not use up the limit", () => {
  const key = `t:${Math.random()}`;
  assert.equal(rateLimit(key, 1, 60_000, false), 0);
  assert.equal(rateLimit(key, 1, 60_000, false), 0);
  assert.equal(rateLimit(key, 1, 60_000), 0);
  assert.ok(rateLimit(key, 1, 60_000, false) > 0);
});

test("a remembered value comes back until it expires", () => {
  remember("k", 100, { tx: "a" }, 50);
  assert.deepEqual(recall("k", 100), { tx: "a" });
  assert.equal(recall("k", 101), null);
  assert.equal(recall("other", 50), null);
});

test("devnet never signs with the mainnet verifier", () => {
  const names = ["VERIFIER_ED25519_SECRET_KEY", "DEVNET_SANDBOX_VERIFIER_SECRET_KEY"] as const;
  const saved = names.map((n) => process.env[n]);
  try {
    const main = Keypair.generate();
    process.env.VERIFIER_ED25519_SECRET_KEY = JSON.stringify([...main.secretKey]);
    delete process.env.DEVNET_SANDBOX_VERIFIER_SECRET_KEY;
    assert.equal(verifierFor("devnet"), null, "no fallback to the mainnet key");
    process.env.DEVNET_SANDBOX_VERIFIER_SECRET_KEY = process.env.VERIFIER_ED25519_SECRET_KEY;
    assert.equal(verifierFor("devnet"), null, "a shared key is refused");
    const sandbox = Keypair.generate();
    process.env.DEVNET_SANDBOX_VERIFIER_SECRET_KEY = JSON.stringify([...sandbox.secretKey]);
    assert.ok(verifierFor("devnet")!.publicKey.equals(sandbox.publicKey));
  } finally {
    names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
  }
});
