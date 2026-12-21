import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { buildServer } from "./support/build-server.js";
import { FakeApns, makeConfig } from "./support/apple-push.js";
import type { ApnsRequest } from "../src/apns.js";
import { createSignInAlertSender, createSignInAlertStore } from "../src/sign-in-alerts.js";
import { createVpnAlerts } from "../src/vpn-alerts.js";
import type { VpnCheckId } from "../src/types.js";

function fixture({ onTestFinished }: { onTestFinished: (cleanup: () => void) => void }) {
  const stateDir = mkdtempSync(path.join(tmpdir(), "vpn-alerts-"));
  onTestFinished(() => rmSync(stateDir, { recursive: true, force: true }));
  const store = createSignInAlertStore({ stateDir });
  const ids: VpnCheckId[] = ["tunnel_exit", "kill_switch", "dns", "ipv6", "firewall_exception"];
  const requests: ApnsRequest[] = [];
  const now = Date.UTC(2026, 11, 20);
  const state = { fail: "" as VpnCheckId | "" | "offline", age: 0, reject: "" };
  for (const [index, deviceId] of ["phone", "computer", "tv", "revoked", "duplicate"].entries()) {
    store.put({
      deviceId,
      vpnOnly: deviceId === "computer",
      registeredAt: now,
      bundleId: "org.example.churn",
      environment: "production",
      token: (index === 4 ? "00" : "0" + index).repeat(32),
    });
  }
  const build = () =>
    createVpnAlerts({
      target: { bundleId: "org.example.churn", environment: "production" },
      stateDir,
      store,
      log: () => {},
      resetSigner: () => {},
      now: () => now,
      deviceKind: (id) => (id === "revoked" ? undefined : id === "duplicate" ? "phone" : id),
      probe: async () => {
        if (state.fail === "offline") throw Error("offline");
        return {
          checkedAt: new Date(now - state.age).toISOString(),
          secure: !state.fail,
          checks: ids.map((id) => ({ id, passed: id !== state.fail, detail: "", label: id })),
        };
      },
      sender: {
        close: () => {},
        send: async (request) => {
          requests.push(request);
          return { status: request.token === state.reject ? 503 : 200 };
        },
      },
    });
  return { stateDir, state, requests, build, store, check: build().check };
}

it.concurrent(
  "pages registered phones and computers once, survives restart and clears only after verification",
  async (ctx) => {
    const { state, requests, check, build } = fixture(ctx);
    await check();
    state.fail = "tunnel_exit";
    await check();
    expect(requests).toHaveLength(0);
    await check();
    expect(requests.map((r) => r.token).sort()).toEqual(["00".repeat(32), "01".repeat(32)]);
    expect(requests[0]?.headers["apns-push-type"]).toBe("alert");
    expect(requests[0]?.payload).toMatchObject({ churnVpn: "unknown" });
    const restarted = build();
    await restarted.check();
    await restarted.check();
    state.fail = "";
    state.age = 500_000;
    await restarted.check();
    expect(requests).toHaveLength(2);
    state.age = 0;
    await restarted.check();
    await restarted.check();
    expect(requests).toHaveLength(4);
    expect(requests[3]?.payload).toMatchObject({ churnVpn: "clear" });
  },
);

it.concurrent(
  "alerts on an unavailable agent and escalates an isolation failure immediately",
  async (ctx) => {
    const { state, requests, check } = fixture(ctx);
    state.fail = "offline";
    await check();
    await check();
    expect(requests).toHaveLength(2);
    state.fail = "kill_switch";
    await check();
    expect(requests[2]?.payload).toMatchObject({ churnVpn: "unsafe" });
    await check();
    expect(requests).toHaveLength(4);
  },
);

it.concurrent("marks VPN warnings time sensitive on both platforms and keeps recovery quiet", async (ctx) => {
  const { state, requests, check } = fixture(ctx);
  state.fail = "tunnel_exit";
  await check();
  expect(requests).toHaveLength(0);
  await check();
  state.fail = "kill_switch";
  await check();
  state.fail = "";
  await check();

  expect(requests).toHaveLength(6);
  for (const token of ["00".repeat(32), "01".repeat(32)]) {
    const pushes = requests.filter((request) => request.token === token);
    expect(pushes.map((request) => request.payload)).toMatchObject([
      { churnVpn: "unknown", aps: { "interruption-level": "time-sensitive", sound: "default" } },
      { churnVpn: "unsafe", aps: { "interruption-level": "time-sensitive", sound: "default" } },
      { churnVpn: "clear" },
    ]);
    expect(pushes[2]?.payload).not.toHaveProperty("aps.interruption-level");
    expect(pushes[2]?.payload).not.toHaveProperty("aps.sound");
  }
});

it.concurrent("retries only the rejected target", async (ctx) => {
  const { state, requests, check } = fixture(ctx);
  state.fail = "dns";
  state.reject = "00".repeat(32);
  await check();
  expect(requests).toHaveLength(2);
  state.reject = "";
  await check();
  await check();
  expect(requests).toHaveLength(3);
  expect(requests[2]?.token).toBe("00".repeat(32));
});

it.concurrent("the Mac VPN registration does not add a TV pairing prompt", async (ctx) => {
  const { store } = fixture(ctx);
  const sent: string[] = [];
  const alerts = createSignInAlertSender({
    store,
    canApprove: (id) => id === "computer" || id === "phone",
    now: () => 1000,
    sender: {
      close: () => {},
      send: async (r) => {
        sent.push(r.token);
        return { status: 200 };
      },
    },
  });
  await alerts.deviceWaiting({ code: "123", deviceName: "Test", deviceKind: "tv", expiresAt: 5000 });
  expect(sent).toEqual(["00".repeat(32)]);
  expect(store.get("computer")).toBeDefined();
});

it.concurrent("ignores registrations for another app or environment", async (ctx) => {
  const { store, state, requests, check } = fixture(ctx);
  store.put({ ...store.get("computer")!, bundleId: "org.example.other" });
  store.put({ ...store.get("phone")!, environment: "development" });
  store.remove("duplicate");
  state.fail = "dns";
  await check();
  expect(requests).toEqual([]);
});

it.concurrent("does not notify a device revoked while the check was running", async (ctx) => {
  const { store, state, requests, check } = fixture(ctx);
  state.fail = "ipv6";
  const running = check();
  store.remove("computer");
  await running;
  expect(requests.map((request) => request.token)).toEqual(["00".repeat(32)]);
});

it.concurrent("keeps raw device tokens out of incident history", async (ctx) => {
  const { store, state, check, stateDir } = fixture(ctx);
  state.fail = "kill_switch";
  await check();
  const file = path.join(stateDir, "vpn-alerts.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const history = readFileSync(file, "utf8");
  expect(JSON.parse(history)).toHaveLength(2);
  for (const record of store.list()) expect(history).not.toContain(record.token);
});

it("starts only with explicit consent, delivers to the paired Mac and stops on close", async () => {
  const now = Date.UTC(2026, 11, 20);
  const sender = new FakeApns();
  const cancel = vi.fn();
  const schedule = vi.fn((_check: () => Promise<void>, _interval: number) => cancel);
  const probe = vi.fn(async () => ({
    checkedAt: new Date(now).toISOString(),
    secure: false,
    checks: [{ id: "dns" as const, passed: false, label: "DNS", detail: "" }],
  }));
  const options = { push: { sender, now: () => now }, vpnMonitor: { schedule, probe } };
  const disabled = await buildServer(makeConfig(true), options);
  try {
    const meta = await disabled.inject({ method: "GET", url: "/api/v1/meta" });
    expect(meta.json().features).not.toContain("vpn-alerts");
    expect(schedule).not.toHaveBeenCalled();
  } finally {
    await disabled.close();
  }

  const config = makeConfig(true);
  config.apns!.vpnAlerts = true;
  const active = new FakeApns();
  const app = await buildServer(config, { ...options, push: { sender: active, now: () => now } });
  try {
    const meta = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(meta.json().features).toContain("vpn-alerts");
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 120_000);
    expect(probe).not.toHaveBeenCalled();
    const { cookieValue } = app.sessionStore.create({ id: "a", name: "Ada", isAdmin: false }, "fake", {
      kind: "device",
      deviceKind: "computer",
      deviceName: "Mac",
      deviceId: "mac",
    });
    const registered = await app.inject({
      method: "POST",
      url: "/api/v1/sign-in-alerts",
      headers: { authorization: "Bearer " + cookieValue },
      payload: { token: "ab".repeat(32), environment: "production", bundleId: "org.example.churn" },
    });
    expect(registered.statusCode).toBe(204);
    await schedule.mock.calls[0]![0]();
    expect(active.requests).toHaveLength(1);
    expect(active.requests[0]?.payload).toMatchObject({ churnVpn: "unsafe" });
  } finally {
    await app.close();
  }
  expect(cancel).toHaveBeenCalledOnce();
  await schedule.mock.calls[0]![0]();
  expect(probe).toHaveBeenCalledOnce();
});
