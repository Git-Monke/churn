import { useEffect, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleXIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";

import { fetchVpnStatus } from "@/api/client";
import type { VpnCheck, VpnStatusResponse } from "@/api/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The probe list the agent runs, in order. Only used while a test is in flight,
 * to name what the run is doing before its payload exists. Labels match the
 * agent's own check labels so a row keeps its identity across a run.
 */
const PENDING_CHECKS = [
  { label: "Exit route", proof: "Traffic leaves through the tunnel's public address" },
  { label: "Kill switch", proof: "Direct egress on eth0 is refused" },
  { label: "DNS", proof: "Queries resolve through Gluetun, not your ISP" },
  { label: "IPv6", proof: "No IPv6 path bypasses the tunnel" },
  { label: "Firewall", proof: "Only local addresses are exempt from the firewall" },
];

type CheckState = "pending" | "passed" | "failed";

interface CheckRowModel {
  key: string;
  label: string;
  detail: string;
  state: CheckState;
}

export function VpnStatusPanel() {
  const query = useQuery({
    queryKey: ["vpn"],
    queryFn: fetchVpnStatus,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const run = () => void query.refetch();

  if (query.isError && !query.data) {
    return (
      <section className="flex flex-col gap-3">
        <PanelHeading onRun={run} />
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Could not run the VPN test</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            <p>{query.error.message}</p>
            <p>The test runs inside the torrent stack. Start its agent and run it again:</p>
            <code className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
              cd torrent && docker compose up -d vpn-status
            </code>
            <Button variant="outline" size="sm" onClick={run}>
              <RefreshCwIcon data-icon="inline-start" />
              Run test
            </Button>
          </AlertDescription>
        </Alert>
      </section>
    );
  }

  if (!query.data && !query.isFetching) {
    return null;
  }

  return (
    <section className="flex flex-col gap-3">
      <PanelHeading running={query.isFetching} onRun={run} />
      {query.isError && query.data ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Could not refresh the VPN test</AlertTitle>
          <AlertDescription>
            Showing the result from {formatCheckedAt(query.data.checkedAt)}. {query.error.message}
          </AlertDescription>
        </Alert>
      ) : null}
      <VpnReport data={query.data} running={query.isFetching} />
    </section>
  );
}

function PanelHeading({ running, onRun }: { running?: boolean; onRun?: () => void }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex flex-col gap-1">
        <h2 className="font-heading text-xl font-semibold tracking-tight">VPN</h2>
        <p className="text-sm text-muted-foreground">
          A live leak test, run inside the same network namespace as qBittorrent.
        </p>
      </div>
      {onRun || running ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start sm:self-auto"
          onClick={onRun}
          disabled={running}
        >
          <RefreshCwIcon
            data-icon="inline-start"
            className={running ? "animate-spin motion-reduce:animate-none" : undefined}
          />
          {running ? "Testing…" : "Run test"}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * One report for the whole panel: while a run is in flight the rows keep their
 * identity and tween back to the pending dot, then tween into their verdict
 * when the payload lands.
 */
function VpnReport({ data, running }: { data?: VpnStatusResponse; running: boolean }) {
  const result = running ? undefined : data;
  const checks: VpnCheck[] = result?.checks ?? [];
  const failed = checks.filter((check) => !check.passed);
  const coverage = result?.coverage ?? [];
  const unreachable = coverage.filter((entry) => !entry.reachable);
  const rows: CheckRowModel[] =
    result === undefined
      ? PENDING_CHECKS.map((check) => ({
          key: check.label,
          label: check.label,
          detail: check.proof,
          state: "pending",
        }))
      : result.checks.map((check) => ({
          key: check.label,
          label: check.label,
          detail: check.detail === check.label ? "" : check.detail,
          state: check.passed ? "passed" : "failed",
        }));

  return (
    <Card className="gap-0 py-0 text-sm">
      {result === undefined ? <RunningBanner /> : <ResultBanner data={result} />}

      <div className="flex items-baseline justify-between gap-4 px-5 pt-4 pb-1">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Boundary checks
        </h4>
        {result === undefined ? null : (
          <span
            className={
              failed.length > 0
                ? "text-xs font-medium text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {checks.length - failed.length} of {checks.length} passed
          </span>
        )}
      </div>
      <ul className="motion-vpn-checks divide-y divide-border">
        {rows.map((row, index) => (
          <CheckRow key={row.key} row={row} index={index} />
        ))}
      </ul>

      {result === undefined ? (
        <div className="border-t px-5 py-3 text-xs text-muted-foreground">
          Each probe runs in the same network namespace as qBittorrent.
        </div>
      ) : (
        <>
          {failed.length > 0 ? (
            <div className="border-t px-5 py-4">
              <p>
                Find the failing probe in the tunnel logs:{" "}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
                  docker logs gluetun
                </code>{" "}
                and{" "}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
                  docker logs vpn-check
                </code>
                .
              </p>
            </div>
          ) : null}

          <div className="grid gap-1 border-t px-5 py-4 sm:grid-cols-[minmax(0,22rem)_1fr] sm:gap-4">
            <span className="font-medium">Tunnel coverage</span>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                {result.coverage.map((entry) => (
                  <span key={entry.id} className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 rounded-full transition-colors duration-300 motion-reduce:transition-none",
                        entry.reachable ? "bg-emerald-500" : "bg-destructive",
                      )}
                    />
                    <span
                      className={cn(
                        "transition-colors duration-300 motion-reduce:transition-none",
                        entry.reachable ? undefined : "text-destructive",
                      )}
                    >
                      {entry.name}
                    </span>
                    <span className="sr-only">
                      {entry.reachable ? "is reachable inside the tunnel" : "is not reachable"}
                    </span>
                  </span>
                ))}
              </div>
              {unreachable.length > 0 ? (
                <p className="text-muted-foreground">
                  {unreachable.map((entry) => entry.name).join(", ")} did not answer inside the
                  tunnel. They may be stopped or stuck in an older namespace. Recreate the stack so
                  every app joins Gluetun&apos;s current one:
                  <code className="mt-1 block w-fit rounded-md bg-muted px-2 py-1 font-mono text-xs">
                    cd torrent && docker compose down && docker compose up -d
                  </code>
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
            <span>Checked {formatCheckedAt(result.checkedAt)}</span>
            <span className="tabular-nums">Took {formatDuration(result.durationMs)}</span>
          </div>
        </>
      )}
    </Card>
  );
}

function ResultBanner({ data }: { data: VpnStatusResponse }) {
  return (
    <div
      className={cn(
        "flex items-start gap-4 border-b px-5 py-5 transition-colors duration-500 motion-reduce:transition-none",
        data.secure
          ? "border-emerald-500/20 bg-emerald-500/[0.06]"
          : "border-destructive/25 bg-destructive/[0.06]",
      )}
    >
      <span
        className={cn(
          "rounded-full p-2 transition-colors duration-500 motion-reduce:transition-none",
          data.secure
            ? "bg-emerald-500/15 text-emerald-500"
            : "bg-destructive/15 text-destructive",
        )}
      >
        {data.secure ? (
          <ShieldCheckIcon className="size-6" aria-hidden="true" />
        ) : (
          <ShieldAlertIcon className="size-6" aria-hidden="true" />
        )}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="font-heading text-lg font-semibold">
          {data.secure ? `Torrents are protected by ${providerLabel(data)}` : "A VPN leak was detected"}
        </h3>
        <p className={data.secure ? "text-foreground/70" : "text-foreground/80"}>
          {data.secure
            ? "Traffic can only leave through the tunnel."
            : "qBittorrent traffic can leave the tunnel. Fix the failing probes before you download anything."}
        </p>
        <p className="font-mono text-xs text-foreground/60">
          {[data.exit.ip, data.exit.country, data.exit.organization, formatProtocol(data.protocol)]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </div>
  );
}

function RunningBanner() {
  const elapsed = useElapsedSeconds();

  return (
    <div className="flex flex-col gap-4 border-b bg-muted/40 px-5 py-5">
      <div className="flex items-start gap-4">
        <span className="rounded-full bg-primary/10 p-2 text-primary">
          <ShieldCheckIcon className="size-6" aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="font-heading text-lg font-semibold" role="status">
            Running the leak test
          </h3>
          <p className="text-muted-foreground">
            A real probe inside qBittorrent&apos;s namespace, not a cached read. It takes a few
            seconds.
          </p>
        </div>
      </div>
      <div className="flex items-center gap-3 pl-12">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div className="h-full w-1/3 rounded-full bg-primary animate-test-sweep motion-reduce:w-full motion-reduce:animate-none" />
        </div>
        <span
          className="w-14 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground"
          aria-hidden="true"
        >
          {elapsed.toFixed(1)} s
        </span>
      </div>
    </div>
  );
}

function CheckRow({ row, index }: { row: CheckRowModel; index: number }) {
  return (
    <li
      style={{ "--check-index": index } as CSSProperties}
      className="grid items-start gap-x-4 gap-y-1 px-5 py-3.5 sm:grid-cols-[minmax(0,22rem)_1fr]"
    >
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
        <CheckStatusIcon state={row.state} />
        {row.label}
        <Badge
          variant="destructive"
          aria-hidden={row.state === "failed" ? undefined : true}
          className={cn(
            "ml-1 transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none",
            row.state === "failed" ? "scale-100 opacity-100" : "scale-75 opacity-0",
          )}
        >
          Failed
        </Badge>
      </span>
      <span className="text-muted-foreground transition-colors duration-300 motion-reduce:transition-none">
        {row.detail}
      </span>
    </li>
  );
}

/** Pending dot and verdict icons share one slot, so state changes tween in place. */
function CheckStatusIcon({ state }: { state: CheckState }) {
  const pending = state === "pending";

  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-0 rounded-full border border-muted-foreground/40 transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none",
          pending
            ? "scale-100 animate-pulse opacity-100 motion-reduce:animate-none"
            : "scale-50 opacity-0",
        )}
      />
      <CircleCheckIcon
        aria-hidden="true"
        className={cn(
          "absolute size-4 text-emerald-500 transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none",
          state === "passed" ? "scale-100 rotate-0 opacity-100" : "scale-50 -rotate-45 opacity-0",
        )}
      />
      <CircleXIcon
        aria-hidden="true"
        className={cn(
          "absolute size-4 text-destructive transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none",
          state === "failed" ? "scale-100 rotate-0 opacity-100" : "scale-50 rotate-45 opacity-0",
        )}
      />
      <span className="sr-only">
        {state === "pending" ? "Checking" : state === "passed" ? "Passed" : "Failed"}
      </span>
    </span>
  );
}

/** Seconds since mount, shown while the probe is in flight. */
function useElapsedSeconds() {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const started = performance.now();
    const id = window.setInterval(() => setElapsed((performance.now() - started) / 1000), 100);
    return () => window.clearInterval(id);
  }, []);

  return elapsed;
}

/** Gluetun ids are lowercase, so "private internet access" reads badly as-is. */
function providerLabel(data: VpnStatusResponse): string {
  const known: Record<string, string> = {
    mullvad: "Mullvad",
    ivpn: "IVPN",
    protonvpn: "Proton VPN",
    nordvpn: "NordVPN",
    surfshark: "Surfshark",
    "private internet access": "Private Internet Access",
  };
  return known[data.provider] ?? data.provider;
}

function formatProtocol(protocol: string): string {
  if (protocol === "wireguard") {
    return "WireGuard";
  }
  if (protocol === "openvpn") {
    return "OpenVPN";
  }
  return protocol;
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.round(durationMs)} ms`;
  }
  return `${(durationMs / 1000).toFixed(1)} s`;
}

function formatCheckedAt(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(new Date(value));
}
