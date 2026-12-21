import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

import type { ApnsRequest, ApnsResult, ApnsSender } from "../../src/apns.js";
import { loadConfig } from "../../src/config.js";

export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "churn-push-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function makeConfig(push: boolean) {
  const config = loadConfig({
    serverDir: tempDir(), readDotEnv: false, detectLan: () => undefined,
    env: { JELLYFIN_URL: "http://jellyfin.test:8096", JELLYFIN_API_KEY: "fake" },
  });
  if (push) {
    config.apns = {
      key: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey,
      keyId: "KEY1234567", teamId: "TEAM123456", bundleId: "org.example.churn", environment: "production",
    };
  }
  return config;
}

/** An APNs that records every push and answers from a script. */
export class FakeApns implements ApnsSender {
  requests: ApnsRequest[] = [];
  answers: Array<ApnsResult | Error> = [];
  closed = false;

  async send(request: ApnsRequest): Promise<ApnsResult> {
    this.requests.push(request);
    const answer = this.answers.shift() ?? { status: 200 };
    if (answer instanceof Error) throw answer;
    return answer;
  }

  close(): void {
    this.closed = true;
  }
}
