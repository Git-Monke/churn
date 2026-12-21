import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

import { createApnsTokenSigner, createHttp2ApnsSender, matchesTarget } from "../src/apns.js";
import { parseApnsCredentials } from "../src/config.js";

function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const settings = {
    CHURN_APNS_TEAM_ID: "TEAM123456", CHURN_APNS_KEY_ID: "KEY1234567",
    CHURN_APNS_ENVIRONMENT: "production", CHURN_APNS_BUNDLE_ID: "org.example.churn",
  };
  return { pem, publicKey, settings };
}

it("reads a mounted key or escaped PEM, keeping the secret out of serialized config", ({ onTestFinished }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "churn-apns-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const { pem, settings } = fixture();
  const file = path.join(dir, "key.p8");
  writeFileSync(file, pem, { mode: 0o600 });
  for (const source of [{ CHURN_APNS_KEY_FILE: file }, { CHURN_APNS_KEY: pem.replace(/\n/g, "\\n") }]) {
    const config = parseApnsCredentials({ ...settings, ...source });
    expect(config?.key.asymmetricKeyType).toBe("ec");
    expect(JSON.stringify(config)).not.toContain("PRIVATE KEY");
  }
});

it("disables incomplete, ambiguous or invalid settings without logging values", () => {
  const { pem, settings } = fixture();
  const warn = vi.fn();
  expect(parseApnsCredentials({}, warn)).toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
  const wrongCurve = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey;
  for (const override of [
    { CHURN_APNS_KEY: "" }, { CHURN_APNS_KEY_ID: "" }, { CHURN_APNS_TEAM_ID: "" },
    { CHURN_APNS_BUNDLE_ID: "*" }, { CHURN_APNS_ENVIRONMENT: "sandbox" },
    { CHURN_APNS_KEY: "bad-secret" }, { CHURN_APNS_KEY_FILE: "also-set" },
    { CHURN_APNS_KEY: wrongCurve.export({ format: "pem", type: "pkcs8" }).toString() },
  ]) {
    expect(parseApnsCredentials({ ...settings, CHURN_APNS_KEY: pem, ...override }, warn)).toBeUndefined();
  }
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/bad-secret|PRIVATE KEY|also-set/);
});

it("signs verifiable ES256 provider tokens and renews them early or on rejection", () => {
  const { pem, settings, publicKey } = fixture();
  let now = Date.UTC(2026, 0, 1);
  const config = parseApnsCredentials({ ...settings, CHURN_APNS_KEY: pem })!;
  const signer = createApnsTokenSigner(config, { now: () => now });
  const first = signer.token();
  const [header, payload, signature] = first.split(".");
  expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "ES256", kid: config.keyId });
  expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toEqual({ iss: config.teamId, iat: now / 1000 });
  expect(verify("sha256", Buffer.from(header + "." + payload), {
    key: publicKey, dsaEncoding: "ieee-p1363",
  }, Buffer.from(signature!, "base64url"))).toBe(true);
  now += 49 * 60_000;
  expect(signer.token()).toBe(first);
  now += 2 * 60_000;
  const next = signer.token();
  expect(next).not.toBe(first);
  signer.reset();
  expect(signer.token()).not.toBe(next);
});

it("rejects a different app or environment before signing or connecting", async () => {
  const target = { bundleId: "org.example.churn", environment: "production" as const };
  const signer = { token: vi.fn(), reset: vi.fn() };
  const sender = createHttp2ApnsSender(signer, target);
  for (const other of [{ ...target, environment: "development" as const }, { ...target, bundleId: "org.example.other" }]) {
    expect(matchesTarget(target, other)).toBe(false);
    await expect(sender.send({
      token: "ab".repeat(32), environment: other.environment, payload: {},
      headers: { "apns-topic": other.bundleId, "apns-push-type": "alert" },
    })).rejects.toThrow("destination");
  }
  expect(signer.token).not.toHaveBeenCalled();
});

it("requires explicit VPN opt-in in addition to the signing configuration", () => {
  const { pem, settings } = fixture();
  const env = { ...settings, CHURN_APNS_KEY: pem };
  expect(parseApnsCredentials({ CHURN_APNS_VPN_ALERTS: "true" })).toBeUndefined();
  expect(parseApnsCredentials(env)?.vpnAlerts).toBe(false);
  expect(parseApnsCredentials({ ...env, CHURN_APNS_VPN_ALERTS: "false" })?.vpnAlerts).toBe(false);
  expect(parseApnsCredentials({ ...env, CHURN_APNS_VPN_ALERTS: "true" })?.vpnAlerts).toBe(true);
});
