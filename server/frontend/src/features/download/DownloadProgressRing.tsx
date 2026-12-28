import { cn } from "@/lib/utils";

const RADIUS = 26;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * Pie-chart download progress: a circular gauge with the percentage centered.
 * Drawn in SVG so it scales with the poster and needs no chart library. The
 * colors assume a darkened thumbnail underneath.
 */
export function DownloadProgressRing({
  progress,
  label,
  className,
}: {
  progress: number;
  label: string;
  className?: string;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(progress)));

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      className={cn("relative inline-flex items-center justify-center", className)}
    >
      <svg viewBox="0 0 64 64" aria-hidden="true" className="size-full -rotate-90">
        <circle
          cx="32"
          cy="32"
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
          className="text-white/25"
        />
        <circle
          cx="32"
          cy="32"
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - clamped / 100)}
          className="text-primary transition-[stroke-dashoffset] duration-300 ease-out"
        />
      </svg>
      <span className="absolute text-base font-semibold text-white tabular-nums">
        {clamped}%
      </span>
    </div>
  );
}
