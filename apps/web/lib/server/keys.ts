/**
 * Server-side secrets: the attestation verifier and the gasless relayer.
 * Never import this file from a client component.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import type { Cluster } from "../config.ts";
import { registrationMessage } from "../flume/program.ts";
import type { Attestation } from "../types.ts";

/** Accepts a 64-byte secret key as a JSON byte array or as base58. */
function keypairFromEnv(name: string): Keypair | null {
  const raw = process.env[name]?.trim();
  if (!raw || raw === "[...]") return null;
  try {
    const bytes = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : bs58.decode(raw);
    return bytes.length === 64 ? Keypair.fromSecretKey(bytes) : null;
  } catch {
    return null;
  }
}

/**
 * The key whose signature `register_flume_pass` checks. A market has exactly
 * one verifier, so on devnet the sandbox key signs World ID attestations too:
 * create devnet markets with that key's public half as `verifier_pubkey`.
 * Devnet never falls back to the mainnet key: an attestation names no cluster,
 * so a devnet one signed with it would be valid on mainnet.
 */
export const verifierFor = (cluster: Cluster) =>
  cluster === "devnet" ? sandboxVerifier() : keypairFromEnv("VERIFIER_ED25519_SECRET_KEY");

/**
 * The key the devnet sandbox signs with. The sandbox attests for anyone who
 * asks, and an attestation does not name a cluster, so this must never be a
 * key that mainnet markets trust: with a shared key, a sandbox attestation
 * would register a pass on mainnet. null unless a separate key is configured.
 */
export function sandboxVerifier(): Keypair | null {
  const sandbox = keypairFromEnv("DEVNET_SANDBOX_VERIFIER_SECRET_KEY");
  const mainnet = keypairFromEnv("VERIFIER_ED25519_SECRET_KEY");
  return sandbox && !(mainnet && sandbox.publicKey.equals(mainnet.publicKey)) ? sandbox : null;
}

export const relayerFor = (cluster: Cluster) =>
  keypairFromEnv(cluster === "devnet" ? "DEVNET_RELAYER_SECRET_KEY" : "MAINNET_RELAYER_SECRET_KEY");

export const ATTESTATION_TTL_SECS = 60;

/** Sign a 60-second attestation binding `nullifier` to `wallet`. */
export function attest(verifier: Keypair, wallet: PublicKey, nullifier: Uint8Array): Attestation {
  const expiryTs = Math.floor(Date.now() / 1000) + ATTESTATION_TTL_SECS;
  const message = registrationMessage(wallet, nullifier, expiryTs);
  const signature = nacl.sign.detached(message, verifier.secretKey);
  return {
    ok: true,
    nullifierHashHex: Buffer.from(nullifier).toString("hex"),
    expiryTs,
    messageBase64: message.toString("base64"),
    signatureBase64: Buffer.from(signature).toString("base64"),
    verifierPubkey: verifier.publicKey.toBase58(),
  };
}

export function parsePubkey(v: unknown): PublicKey | null {
  if (typeof v !== "string") return null;
  try {
    return new PublicKey(v);
  } catch {
    return null;
  }
}

/** Our own 64-char hex encoding of a nullifier, back to 32 bytes. */
export function hexToBytes32(v: unknown): Uint8Array | null {
  if (typeof v !== "string" || !/^[0-9a-fA-F]{64}$/.test(v)) return null;
  return Uint8Array.from(Buffer.from(v, "hex"));
}

/** A World ID nullifier as World returns it (0x-hex for 3.0 proofs) as 32 big-endian bytes. */
export function worldNullifierBytes(v: unknown): Uint8Array | null {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) return null;
  return Uint8Array.from(Buffer.from(v.slice(2).padStart(64, "0"), "hex"));
}
