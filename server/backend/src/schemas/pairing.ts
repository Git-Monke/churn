import { Type, type Static } from "typebox";

import { AuthUser } from "./auth.js";
import { model, ref, stringEnum, Timestamp } from "./common.js";

/** A TV; a phone or tablet; a computer. */
export const DeviceKind = model("DeviceKind", stringEnum(["tv", "phone", "computer"]));
export type DeviceKind = Static<typeof DeviceKind>;

/** `POST /api/tv/pair/start`: a device asks to be paired. */
export const PairingStartRequest = model("PairingStartRequest", Type.Object({
  /** What to call the device in the dashboard, such as "Living Room TV". */
  deviceName: Type.String(),
  /**
  * What sort of device it is; "tv" if left out. Only a phone or a computer
  * may later sign in other devices.
  */
  deviceKind: Type.Optional(ref(DeviceKind)),
  /** Ask paired phones for approval even when the requesting device is not a TV. */
  askPhones: Type.Optional(Type.Boolean()),
}));
export type PairingStartRequest = Static<typeof PairingStartRequest>;

export const PairingStartResponse = model("PairingStartResponse", Type.Object({
  /** Six characters to show on the TV; someone signed in approves it. */
  code: Type.String(),
  /** Keep private: only the device polls with it, in `x-churn-pair-token`. */
  pollToken: Type.String(),
  /** ISO time the code stops working. */
  expiresAt: Timestamp,
  /** Where to approve it, relative to the server: put it in a QR code. */
  approvePath: Type.String(),
  /**
  * A page that signs this same device in, in one step with a passkey: open it
  * in a browser sheet on the device, with `&token=<pollToken>` added (it stays
  * in the address's fragment, so it never reaches the server). The page
  * redirects to `churn://signed-in` when done.
  */
  signInPath: Type.String(),
  /** How often to poll `GET /api/tv/pair/{code}`. */
  pollIntervalSeconds: Type.Number(),
}));
export type PairingStartResponse = Static<typeof PairingStartResponse>;

/**
 * `GET /api/tv/pair/{code}`, polled by the device. `approved` comes exactly
 * once, with the device's token; after that, or after `denied`, the code is
 * gone and polling it returns 404.
 */
export const PairingStatusResponse = model("PairingStatusResponse", Type.Object({
  status: stringEnum(["pending", "approved", "denied"]),
  /** Send as `Authorization: Bearer <token>` on every request. */
  token: Type.Optional(Type.String()),
  user: Type.Optional(ref(AuthUser)),
  /** ISO time the token stops working if the device goes unused. */
  expiresAt: Type.Optional(Type.String()),
}));
export type PairingStatusResponse = Static<typeof PairingStatusResponse>;

export const WaitingPairing = model("WaitingPairing", Type.Object({
  code: Type.String(),
  deviceName: Type.String(),
  expiresAt: Timestamp,
}));
export type WaitingPairing = Static<typeof WaitingPairing>;

/**
 * `GET /api/tv/pairings/waiting`: devices waiting to be signed in, which a
 * signed-in phone or computer may approve.
 */
export const WaitingPairingsResponse = model("WaitingPairingsResponse", Type.Object({
  pairings: Type.Array(ref(WaitingPairing)),
}));
export type WaitingPairingsResponse = Static<typeof WaitingPairingsResponse>;

/** `GET /api/tv/pair/{code}/preview`: what the device's own sign-in page shows. */
export const PairingPreviewResponse = model("PairingPreviewResponse", Type.Object({
  deviceName: Type.String(),
  status: stringEnum(["pending", "approved", "denied"]),
  /** ISO time the code stops working. */
  expiresAt: Timestamp,
}));
export type PairingPreviewResponse = Static<typeof PairingPreviewResponse>;

/** `GET /api/tv/pair/{code}/details`: what a person is about to approve. */
export const PairingDetailsResponse = model("PairingDetailsResponse", Type.Object({
  code: Type.String(),
  deviceName: Type.String(),
  status: stringEnum(["pending", "approved", "denied"]),
  expiresAt: Timestamp,
}));
export type PairingDetailsResponse = Static<typeof PairingDetailsResponse>;

/** A paired device, as listed in the dashboard. */
export const PairedDevice = model("PairedDevice", Type.Object({
  id: Type.String(),
  name: Type.String(),
  user: Type.Object({
    id: Type.String(),
    name: Type.String(),
  }),
  /** ISO times. */
  pairedAt: Timestamp,
  lastSeenAt: Timestamp,
}));
export type PairedDevice = Static<typeof PairedDevice>;

export const PairingApproveResponse = model("PairingApproveResponse", Type.Object({
  status: Type.Literal("approved"),
  device: ref(PairedDevice),
}));
export type PairingApproveResponse = Static<typeof PairingApproveResponse>;

export const PairedDevicesResponse = model("PairedDevicesResponse", Type.Object({
  devices: Type.Array(ref(PairedDevice)),
}));
export type PairedDevicesResponse = Static<typeof PairedDevicesResponse>;
