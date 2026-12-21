import { Type, type Static } from "typebox";

import { model, ref, stringEnum, Timestamp } from "./common.js";

export const AuthUser = model(
  "AuthUser",
  Type.Object({
    id: Type.String({ description: "Jellyfin user id." }),
    name: Type.String(),
    isAdmin: Type.Boolean({
      description: "Jellyfin administrator flag; gates profile management in Churn.",
    }),
  }),
);
export type AuthUser = Static<typeof AuthUser>;

export const AuthSessionKind = stringEnum(["admin", "profile", "direct", "device"]);
export type AuthSessionKind = Static<typeof AuthSessionKind>;

export const Session = model(
  "Session",
  Type.Object(
    {
      authenticated: Type.Literal(true),
      user: ref(AuthUser),
      kind: AuthSessionKind,
      profileId: Type.Optional(Type.String()),
      expiresAt: Timestamp,
    },
    { description: "Signed in. The session is kept in a cookie." },
  ),
);
export type Session = Static<typeof Session>;

export const SignedOut = model("SignedOut", Type.Object({ authenticated: Type.Literal(false) }));
export type SignedOut = Static<typeof SignedOut>;

export const ProfileSummary = model(
  "ProfileSummary",
  Type.Object({
    id: Type.String(),
    name: Type.String(),
    passwordSet: Type.Boolean({
      description: "False until the person replaces their one-time PIN.",
    }),
  }),
);
export type ProfileSummary = Static<typeof ProfileSummary>;

export const PasswordSetupRequired = model(
  "PasswordSetupRequired",
  Type.Object(
    { passwordSetupRequired: Type.Literal(true), profile: ref(ProfileSummary) },
    { description: "The PIN was right; sign in again with a `newPassword` to finish." },
  ),
);
export type PasswordSetupRequired = Static<typeof PasswordSetupRequired>;

// Lengths and password rules are checked in the handlers, which trim names
// first and answer with messages meant for the sign-in form.

export const LoginRequest = model(
  "LoginRequest",
  Type.Object({ username: Type.String(), password: Type.String() }),
);
export type LoginRequest = Static<typeof LoginRequest>;

export const ProfileLoginRequest = model(
  "ProfileLoginRequest",
  Type.Object({
    profileId: Type.String(),
    password: Type.String({ description: "The password, or the one-time PIN on first use." }),
    newPassword: Type.Optional(
      Type.String({
        description:
          "Replaces the PIN. At least 12 characters with lower case, upper case, a number and a symbol.",
      }),
    ),
  }),
);
export type ProfileLoginRequest = Static<typeof ProfileLoginRequest>;

export const ChangePasswordRequest = model(
  "ChangePasswordRequest",
  Type.Object({
    currentPassword: Type.String(),
    newPassword: Type.String({
      description: "At least 12 characters with lower case, upper case, a number and a symbol.",
    }),
  }),
);
export type ChangePasswordRequest = Static<typeof ChangePasswordRequest>;

export const ChangePasswordResponse = model(
  "ChangePasswordResponse",
  Type.Object(
    { updated: Type.Literal(true) },
    { description: "The password changed and every session of this person was signed out." },
  ),
);
export type ChangePasswordResponse = Static<typeof ChangePasswordResponse>;

export const ManagedProfile = model(
  "ManagedProfile",
  Type.Object({
    id: Type.String(),
    name: Type.String(),
    initialPin: Type.Union([Type.String(), Type.Null()], {
      description: "One-time PIN, until the person sets a password.",
    }),
    passwordSet: Type.Boolean(),
    createdAt: Type.Number({ description: "Milliseconds since the Unix epoch." }),
  }),
);
export type ManagedProfile = Static<typeof ManagedProfile>;

export const CreateProfileRequest = model(
  "CreateProfileRequest",
  Type.Object({ name: Type.String({ description: "1–32 characters after trimming." }) }),
);
export type CreateProfileRequest = Static<typeof CreateProfileRequest>;

export const ProfilePinResponse = model(
  "ProfilePinResponse",
  Type.Object(
    { profile: ref(ManagedProfile), pin: Type.String() },
    { description: "The person and their new one-time PIN." },
  ),
);
export type ProfilePinResponse = Static<typeof ProfilePinResponse>;
