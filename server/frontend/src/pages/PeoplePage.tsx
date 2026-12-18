import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CopyIcon,
  GaugeIcon,
  KeyRoundIcon,
  Loader2Icon,
  Trash2Icon,
  UserRoundPlusIcon,
} from "lucide-react";
import { toast } from "sonner";

import {
  createProfile,
  deleteProfile,
  fetchManagedProfiles,
  resetProfilePin,
  updatePasskeyOrigin,
} from "@/api/client";
import type { ManagedProfile } from "@/api/types";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { usePasskeyAvailability } from "@/features/auth/passkeys";
import {
  DiskShareLimitDialog,
  DiskShareSettings,
} from "@/features/disk-share/DiskShareSettings";
import {
  useDiskShareAdmin,
  useDiskShareSettings,
} from "@/features/disk-share/use-disk-share";
import { formatBytes } from "@/lib/format";
import type { DiskShareUserShare } from "@/api/types";

const PROFILES_QUERY_KEY = ["managed-profiles"] as const;

export function PeoplePage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ManagedProfile | null>(null);
  const [limitTarget, setLimitTarget] = useState<ManagedProfile | null>(null);

  const profilesQuery = useQuery({
    queryKey: PROFILES_QUERY_KEY,
    queryFn: fetchManagedProfiles,
    retry: false,
  });
  const sharesQuery = useDiskShareAdmin();
  const settingsMutation = useDiskShareSettings();
  const shares = sharesQuery.data;
  const limitShare =
    limitTarget && shares
      ? shares.users.find(
          (share) => share.profileId === limitTarget.id,
        )
      : undefined;

  const createMutation = useMutation({
    mutationFn: createProfile,
    onSuccess: (data) => {
      setName("");
      toast.success(`Added ${data.profile.name}`, {
        description: `PIN: ${data.pin}. Give it to ${data.profile.name} for their first sign-in.`,
      });
      void queryClient.invalidateQueries({ queryKey: PROFILES_QUERY_KEY });
    },
    onError: (error) => {
      toast.error("Could not add that person", { description: error.message });
    },
  });

  const resetMutation = useMutation({
    mutationFn: resetProfilePin,
    onSuccess: (data) => {
      toast.success(`New PIN for ${data.profile.name}`, {
        description: `PIN: ${data.pin}. Existing sessions for that person were signed out.`,
      });
      void queryClient.invalidateQueries({ queryKey: PROFILES_QUERY_KEY });
    },
    onError: (error) => {
      toast.error("Could not reset that PIN", { description: error.message });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (profile: ManagedProfile) => deleteProfile(profile.id),
    onSuccess: (_data, profile) => {
      toast.success(`Deleted ${profile.name}`, {
        description: "The Jellyfin account and its watch history were removed.",
      });
      setDeleteTarget(null);
      void queryClient.invalidateQueries({ queryKey: PROFILES_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["auth-profiles"] });
    },
    onError: (error) => {
      toast.error("Could not delete that person", { description: error.message });
    },
  });

  function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    createMutation.mutate(trimmed);
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>People</CardTitle>
          <CardDescription>
            Each person gets their own Jellyfin account, so watch progress stays
            separate. Give the PIN to the person; they will set their own password
            on first sign-in.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={onCreate}>
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="person-name">Name</Label>
              <Input
                id="person-name"
                name="name"
                placeholder="Jacob"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={createMutation.isPending}
              />
            </div>
            <Button type="submit" disabled={createMutation.isPending || !name.trim()}>
              {createMutation.isPending ? (
                <Loader2Icon data-icon="inline-start" className="animate-spin" />
              ) : (
                <UserRoundPlusIcon data-icon="inline-start" />
              )}
              Add person
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Household</CardTitle>
          <CardAction>
            <DiskShareSettings
              enabled={shares?.enabled ?? false}
              pending={!shares || settingsMutation.isPending}
              onEnabledChange={(enabled) => settingsMutation.mutate(enabled)}
            />
          </CardAction>
          <CardDescription>
            PINs stay visible here until that person sets their own password.
            {shares?.enabled ? (
              <span className="mt-2 block">
                {shares.state === "unavailable"
                  ? shares.detail ?? "Storage usage is unavailable right now."
                  : shares.equalShareBytes !== undefined &&
                      shares.totalBytes !== undefined
                    ? `Each person can own up to ${formatBytes(shares.equalShareBytes)} (${formatBytes(shares.totalBytes)} divided between ${shares.userCount} people).`
                    : null}
              </span>
            ) : null}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {profilesQuery.isLoading ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-16 rounded-xl" />
              <Skeleton className="h-16 rounded-xl" />
            </div>
          ) : profilesQuery.isError ? (
            <p className="text-sm text-destructive">Could not load people.</p>
          ) : profilesQuery.data && profilesQuery.data.length > 0 ? (
            <ul className="flex flex-col divide-y">
              {profilesQuery.data.map((profile) => (
                <PersonRow
                  key={profile.id}
                  profile={profile}
                  enabled={shares?.enabled ?? false}
                  share={shares?.users.find(
                    (share) => share.profileId === profile.id,
                  )}
                  resetting={
                    resetMutation.isPending && resetMutation.variables === profile.id
                  }
                  onReset={() => resetMutation.mutate(profile.id)}
                  onDelete={() => setDeleteTarget(profile)}
                  onChangeLimit={() => setLimitTarget(profile)}
                />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No people yet. Add the first person above.
            </p>
          )}
        </CardContent>
      </Card>

      <PasskeyDomainCard />

      {limitTarget && limitShare ? (
        <DiskShareLimitDialog
          profile={limitTarget}
          share={limitShare}
          onClose={() => setLimitTarget(null)}
        />
      ) : null}

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) {
            setDeleteTarget(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleteTarget?.name}?</DialogTitle>
            <DialogDescription>
              This deletes their Jellyfin account, including its watch history and
              playlists, and signs out their active sessions. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={deleteMutation.isPending}>
                Keep person
              </Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() =>
                deleteTarget ? deleteMutation.mutate(deleteTarget) : undefined
              }
            >
              {deleteMutation.isPending ? (
                <Loader2Icon data-icon="inline-start" className="animate-spin" />
              ) : (
                <Trash2Icon data-icon="inline-start" />
              )}
              Delete person
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PasskeyDomainCard() {
  const queryClient = useQueryClient();
  const { configured, isLoading, isError } = usePasskeyAvailability();
  const [origin, setOrigin] = useState("");
  const mutation = useMutation({
    mutationFn: updatePasskeyOrigin,
    onSuccess: (data) => {
      setOrigin(data.origin);
      toast.success("Passkey domain updated", {
        description: `Passkeys now use ${data.origin}. Existing passkeys were kept for the old address.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["passkey-availability"] });
      void queryClient.invalidateQueries({ queryKey: ["passkeys"] });
    },
    onError: (error) => {
      toast.error("Could not update passkey domain", { description: error.message });
    },
  });

  useEffect(() => {
    setOrigin(configured ?? "");
  }, [configured]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = origin.trim();
    if (!trimmed) return;
    mutation.mutate(trimmed);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Passkeys</CardTitle>
        <CardDescription>
          Passkeys work only at the address below. Change it when Churn moves to a
          new URL; existing passkeys are kept, so they work again if you switch
          back. People sign in with their password at the new address and add new
          passkeys there.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-9 w-full" />
        ) : isError ? (
          <p className="text-sm text-destructive">
            Could not load the passkey address. Refresh the page to try again.
          </p>
        ) : (
          <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={onSubmit}>
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="passkey-origin">Passkey domain</Label>
              <Input
                id="passkey-origin"
                name="origin"
                type="url"
                placeholder="https://churn.example.com"
                value={origin}
                onChange={(event) => setOrigin(event.target.value)}
                disabled={mutation.isPending}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <Button
              type="submit"
              disabled={
                mutation.isPending || !origin.trim() || origin.trim() === configured
              }
            >
              {mutation.isPending ? (
                <Loader2Icon data-icon="inline-start" className="animate-spin" />
              ) : null}
              Update passkey domain
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function PersonRow({
  profile,
  enabled,
  share,
  resetting,
  onReset,
  onDelete,
  onChangeLimit,
}: {
  profile: ManagedProfile;
  enabled: boolean;
  share?: DiskShareUserShare;
  resetting: boolean;
  onReset: () => void;
  onDelete: () => void;
  onChangeLimit: () => void;
}) {
  async function copyPin() {
    if (!profile.initialPin) {
      return;
    }
    try {
      await navigator.clipboard.writeText(profile.initialPin);
      toast.success("PIN copied");
    } catch {
      toast.error("Could not copy the PIN");
    }
  }

  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="font-medium">{profile.name}</span>
          {profile.initialPin ? (
            <span className="mt-1 font-mono text-sm tracking-widest text-muted-foreground">
              {profile.initialPin}
              <button
                type="button"
                onClick={() => void copyPin()}
                aria-label={`Copy PIN for ${profile.name}`}
                className="ml-2 inline-flex align-middle text-muted-foreground transition-colors hover:text-foreground"
              >
                <CopyIcon className="size-4" />
              </button>
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">Password set</span>
          )}
        </div>
        {enabled && share ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {formatBytes(share.usedBytes)} used
              </span>
              <span>
                {share.customLimit && share.limitBytes !== null
                  ? `Custom limit: ${formatBytes(share.limitBytes)}`
                  : "Equal share"}
              </span>
            </div>
            <Progress
              value={
                share.limitBytes
                  ? Math.min(100, (share.usedBytes / share.limitBytes) * 100)
                  : 0
              }
              className="h-1 w-40"
            />
          </div>
        ) : enabled ? null : (
          <span className="text-xs text-muted-foreground">Limits off</span>
        )}
      </div>

      <div className="flex gap-2">
        {enabled ? (
          <button
            type="button"
            onClick={onChangeLimit}
            disabled={!share}
            className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors hover:bg-accent disabled:opacity-50"
          >
            <GaugeIcon className="size-4" />
            Change limit
          </button>
        ) : null}
        <button
          type="button"
          onClick={onReset}
          disabled={resetting}
          className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors hover:bg-accent disabled:opacity-50"
        >
          {resetting ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <KeyRoundIcon className="size-4" />
          )}
          Reset PIN
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm text-destructive transition-colors hover:bg-destructive/10"
        >
          <Trash2Icon className="size-4" />
          Delete
        </button>
      </div>
    </li>
  );
}

