import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Type, type Static } from "typebox";

import { model, stringEnum } from "./common.js";

export const PasskeyAvailability = model(
  "PasskeyAvailability",
  Type.Object(
    {
      origin: Type.Union([Type.String(), Type.Null()], {
        description: "The only web origin passkeys work on; null when they are not set up.",
      }),
    },
    { description: "Whether passkeys can be used." },
  ),
);
export type PasskeyAvailability = Static<typeof PasskeyAvailability>;

export const PasskeyOrigin = model(
  "PasskeyOrigin",
  Type.Object({ origin: Type.String() }, { description: "The address passkeys now use." }),
);
export type PasskeyOrigin = Static<typeof PasskeyOrigin>;

export const PasskeyOriginRequest = model(
  "PasskeyOriginRequest",
  Type.Object(
    { origin: Type.String({ description: "HTTPS origin, or http://localhost for development." }) },
    { description: "The address people open Churn at." },
  ),
);
export type PasskeyOriginRequest = Static<typeof PasskeyOriginRequest>;

export const Passkey = model(
  "Passkey",
  Type.Object({
    id: Type.String(),
    label: Type.String(),
    createdAt: Type.String(),
    lastUsedAt: Type.Optional(Type.String()),
  }),
);
export type Passkey = Static<typeof Passkey>;

export const PasskeyRegistrationRequest = model(
  "PasskeyRegistrationRequest",
  Type.Object(
    {
      profileId: Type.Optional(Type.String()),
      username: Type.Optional(Type.String()),
      password: Type.String(),
      label: Type.String({ description: "Name for the passkey, 1–50 characters after trimming." }),
    },
    { description: "Send exactly one of `profileId` and `username`." },
  ),
);
export type PasskeyRegistrationRequest = Static<typeof PasskeyRegistrationRequest>;

// The WebAuthn messages below are produced and checked by SimpleWebAuthn. Their
// static types are the library's own; the schemas document them.

const CredentialDescriptor = Type.Object({
  id: Type.String(),
  type: stringEnum(["public-key"]),
  transports: Type.Optional(Type.Array(Type.String())),
});

const OpenObject = Type.Object({}, { additionalProperties: true });

export const PasskeyRegistrationOptions = model(
  "PasskeyRegistrationOptions",
  Type.Unsafe<PublicKeyCredentialCreationOptionsJSON>(
    Type.Object(
      {
        rp: Type.Object({ name: Type.String(), id: Type.Optional(Type.String()) }),
        user: Type.Object({
          id: Type.String(),
          name: Type.String(),
          displayName: Type.String(),
        }),
        challenge: Type.String(),
        pubKeyCredParams: Type.Array(
          Type.Object({ alg: Type.Integer(), type: stringEnum(["public-key"]) }),
        ),
        timeout: Type.Optional(Type.Integer()),
        excludeCredentials: Type.Optional(Type.Array(CredentialDescriptor)),
        authenticatorSelection: Type.Optional(
          Type.Object({
            authenticatorAttachment: Type.Optional(Type.String()),
            requireResidentKey: Type.Optional(Type.Boolean()),
            residentKey: Type.Optional(Type.String()),
            userVerification: Type.Optional(Type.String()),
          }),
        ),
        hints: Type.Optional(Type.Array(Type.String())),
        attestation: Type.Optional(Type.String()),
        extensions: Type.Optional(OpenObject),
      },
      { description: "WebAuthn creation options; pass them to the platform's passkey API." },
    ),
  ),
);

export const PasskeyAuthenticationOptions = model(
  "PasskeyAuthenticationOptions",
  Type.Unsafe<PublicKeyCredentialRequestOptionsJSON>(
    Type.Object(
      {
        challenge: Type.String(),
        timeout: Type.Optional(Type.Integer()),
        rpId: Type.Optional(Type.String()),
        allowCredentials: Type.Optional(Type.Array(CredentialDescriptor)),
        userVerification: Type.Optional(Type.String()),
        hints: Type.Optional(Type.Array(Type.String())),
        extensions: Type.Optional(OpenObject),
      },
      { description: "WebAuthn request options; pass them to the platform's passkey API." },
    ),
  ),
);

export const PasskeyRegistrationResult = model(
  "PasskeyRegistrationResult",
  Type.Unsafe<RegistrationResponseJSON>(
    Type.Object(
      {
        id: Type.String(),
        rawId: Type.String(),
        type: stringEnum(["public-key"]),
        response: Type.Object({
          clientDataJSON: Type.String(),
          attestationObject: Type.String(),
          authenticatorData: Type.Optional(Type.String()),
          transports: Type.Optional(Type.Array(Type.String())),
          publicKeyAlgorithm: Type.Optional(Type.Integer()),
          publicKey: Type.Optional(Type.String()),
        }),
        authenticatorAttachment: Type.Optional(Type.String()),
        clientExtensionResults: OpenObject,
      },
      { description: "The platform's WebAuthn registration response." },
    ),
  ),
);

export const PasskeyAuthenticationResult = model(
  "PasskeyAuthenticationResult",
  Type.Unsafe<AuthenticationResponseJSON>(
    Type.Object(
      {
        id: Type.String(),
        rawId: Type.String(),
        type: stringEnum(["public-key"]),
        response: Type.Object({
          clientDataJSON: Type.String(),
          authenticatorData: Type.String(),
          signature: Type.String(),
          userHandle: Type.Optional(Type.String()),
        }),
        authenticatorAttachment: Type.Optional(Type.String()),
        clientExtensionResults: OpenObject,
      },
      { description: "The platform's WebAuthn authentication response." },
    ),
  ),
);
