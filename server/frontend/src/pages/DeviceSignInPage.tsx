import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, Loader2Icon } from "lucide-react";

import { ApiClientError, approvePairing, previewPairing } from "@/api/client";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/features/auth/AuthProvider";
import {
  canUsePasskeys,
  passkeyErrorMessage,
  signInWithPasskey,
  usePasskeyAvailability,
} from "@/features/auth/passkeys";

/** Where the app's sheet goes back to once the device is signed in. */
export const SIGNED_IN_CALLBACK = "churn://signed-in";

export interface DeviceSignIn {
  code: string;
  token: string;
}

/**
 * `#/sign-in-device?code=…&token=…`: the page an app opens in a browser sheet
 * to sign its own device in. The token is the device's poll token; it stays in
 * the fragment, which browsers never send to the server.
 */
export function parseDeviceSignIn(hash: string): DeviceSignIn | null {
  const [path, search = ""] = hash.replace(/^#\/?/, "").split("?");
  if (path !== "sign-in-device") return null;
  const query = new URLSearchParams(search);
  const code = query.get("code")?.trim();
  const token = query.get("token")?.trim();
  return code && token ? { code, token } : null;
}

function subscribeToHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/** The device sign-in in the address, kept current as the hash changes. */
export function useDeviceSignIn(): DeviceSignIn | null {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash);
  return parseDeviceSignIn(hash);
}

/**
 * Signs in the device that opened this page, in one step: Continue runs the
 * passkey (unless this browser is already signed in), approves the device's
 * code as that person, and sends the sheet back to the app. The page shows
 * which device it is first, since continuing is the approval.
 */
export function DeviceSignInPage({ code, token }: DeviceSignIn) {
  const { session, applySession } = useAuth();
  const passkeys = usePasskeyAvailability();
  const signedIn = session?.authenticated === true && !!session.user;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prompt = useRef<AbortController | null>(null);
  useEffect(() => () => prompt.current?.abort(), []);

  const preview = useQuery({
    queryKey: ["pairing-preview", code],
    queryFn: () => previewPairing(code, token),
    retry: false,
  });
  const pending = preview.data?.status === "pending";

  async function signInDevice() {
    setError(null);
    setBusy(true);
    const controller = new AbortController();
    prompt.current = controller;
    try {
      if (!signedIn) {
        const signed = await signInWithPasskey(controller.signal);
        if (!signed) return;
        applySession(signed);
      }
      await approvePairing(code);
      setDone(true);
      window.location.href = SIGNED_IN_CALLBACK;
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(
        caught instanceof ApiClientError
          ? caught.message
          : passkeyErrorMessage(caught, "Could not sign in with a passkey."),
      );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const usable = signedIn || (passkeys.available && canUsePasskeys());

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center">
        <h1 className="mb-2">
          Churn
        </h1>
        {preview.isLoading ? (
          <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
        ) : !preview.data ? (
          preview.error instanceof ApiClientError && preview.error.status === 404 ? (
            <p className="text-sm text-muted-foreground">
              This sign-in has expired. Close this and start again in the app.
            </p>
          ) : (
            <div className="flex flex-col items-center gap-3">
              <p className="text-sm text-muted-foreground">Couldn't reach Churn.</p>
              <Button variant="outline" onClick={() => void preview.refetch()}>
                Try Again
              </Button>
            </div>
          )
        ) : done || preview.data.status === "approved" ? (
          <p className="flex items-center gap-2 text-sm">
            <CheckIcon className="size-4 text-primary" />
            Signed in. You can go back to the app.
          </p>
        ) : !pending ? (
          <p className="text-sm text-muted-foreground">
            This sign-in was refused. Close this and start again in the app.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <p className="text-lg font-medium">Sign in {preview.data.deviceName}</p>
              <p className="text-sm text-muted-foreground">
                {signedIn
                  ? `As ${session?.user?.name}. Only continue if you started signing in on that device.`
                  : "With your passkey. Only continue if you started signing in on that device."}
              </p>
            </div>
            {usable ? (
              <Button size="lg" className="w-full" disabled={busy} onClick={() => void signInDevice()}>
                {busy ? <Loader2Icon className="size-4 animate-spin" /> : "Continue"}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                Passkeys work only at {passkeys.configured ?? "Churn's usual address"}.
              </p>
            )}
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <a className="text-sm text-muted-foreground underline-offset-4 hover:underline" href={`#/pair?code=${code}`}>
              Sign in another way
            </a>
          </>
        )}
      </div>
    </main>
  );
}
