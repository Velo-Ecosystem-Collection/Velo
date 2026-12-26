"use client";

import { cn } from "@repo/ui/lib/utils";
import { useEffect, useState } from "react";

export const CONTRACT_OPS_SECONDS_PER_LEDGER = 5;
export const CONTRACT_OPS_RING_HORIZON_DAYS = 30;
/**
 * The ring shows TTL runway against a fixed 30-day horizon (~5s per ledger): it is full at
 * 30+ days left and drains toward expiry, so every ring on the page shares one scale.
 */
export const CONTRACT_OPS_RING_MAX_LEDGERS =
  (CONTRACT_OPS_RING_HORIZON_DAYS * 86_400) / CONTRACT_OPS_SECONDS_PER_LEDGER;

const OUTER_DOTS = 96;
const INNER_DOTS = 72;
const SIZE = 200;
const CENTER = SIZE / 2;
const OUTER_RADIUS = 88;
const INNER_RADIUS = 76;

export type ContractOpsRingTone = "live" | "warning" | "muted";

type ContractOpsTtlRingProps = {
  remainingLedgers: number | undefined;
  thresholdLedgers: number | null | undefined;
  tone: ContractOpsRingTone;
  label: string;
  className?: string;
};

function dotPosition(index: number, count: number, radius: number) {
  // Start at 12 o'clock and run clockwise.
  const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
  return { x: CENTER + radius * Math.cos(angle), y: CENTER + radius * Math.sin(angle) };
}

export function formatContractOpsDuration(ledgers: number): string {
  const seconds = ledgers * CONTRACT_OPS_SECONDS_PER_LEDGER;
  const days = seconds / 86_400;
  if (days >= 1) return `${days.toFixed(days >= 10 ? 0 : 1)} days`;
  const hours = seconds / 3_600;
  if (hours >= 1) return `${hours.toFixed(1)} hours`;
  return `${Math.max(0, Math.round(seconds / 60))} minutes`;
}

export function ContractOpsTtlRing({
  remainingLedgers,
  thresholdLedgers,
  tone,
  label,
  className,
}: ContractOpsTtlRingProps) {
  // Animate from empty on mount so the fill "sweeps" in.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setMounted(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const fraction =
    remainingLedgers === undefined
      ? 0
      : Math.min(1, Math.max(0, remainingLedgers / CONTRACT_OPS_RING_MAX_LEDGERS));
  // Keep a visible sliver for any entry that is still alive.
  const filledOuter =
    remainingLedgers === undefined
      ? 0
      : remainingLedgers > 0
        ? Math.max(1, Math.round(fraction * OUTER_DOTS))
        : 0;
  const filledInner = Math.round((filledOuter / OUTER_DOTS) * INNER_DOTS);
  const thresholdIndex =
    thresholdLedgers === null || thresholdLedgers === undefined
      ? null
      : thresholdLedgers >= CONTRACT_OPS_RING_MAX_LEDGERS
        ? null
        : Math.round((thresholdLedgers / CONTRACT_OPS_RING_MAX_LEDGERS) * OUTER_DOTS);

  const toneClass =
    tone === "warning"
      ? "text-amber-400"
      : tone === "muted"
        ? "text-muted-foreground"
        : "text-foreground";

  return (
    <div
      className={cn(
        "group/ring relative aspect-square w-full max-w-[200px] shrink-0 rounded-full",
        "bg-[radial-gradient(circle,color-mix(in_oklab,var(--foreground)_6%,transparent)_0%,transparent_70%)]",
        "transition-transform duration-500 ease-out hover:scale-[1.03]",
        toneClass,
        className,
      )}
      role="img"
      aria-label={label}
    >
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="size-full transition-transform duration-700 ease-out group-hover/ring:rotate-[8deg]"
        aria-hidden="true"
      >
        {Array.from({ length: OUTER_DOTS }, (_, index) => {
          const { x, y } = dotPosition(index, OUTER_DOTS, OUTER_RADIUS);
          const filled = index < filledOuter;
          const isLead = filled && index === filledOuter - 1;
          const isThreshold = index === thresholdIndex;
          return (
            <circle
              key={`o-${index}`}
              cx={x}
              cy={y}
              r={isThreshold ? 2.6 : filled ? 2.2 : 1.4}
              className={cn(
                "fill-current transition-opacity duration-300",
                isThreshold && "fill-amber-400",
                isLead && tone === "live" && "animate-pulse",
              )}
              style={{
                opacity: mounted ? (filled || isThreshold ? 1 : 0.3) : 0.1,
                transitionDelay: `${filled ? index * 9 : 0}ms`,
              }}
            />
          );
        })}
        {Array.from({ length: INNER_DOTS }, (_, index) => {
          const { x, y } = dotPosition(index, INNER_DOTS, INNER_RADIUS);
          const filled = index < filledInner;
          return (
            <circle
              key={`i-${index}`}
              cx={x}
              cy={y}
              r={filled ? 1.4 : 1}
              className="fill-current transition-opacity duration-300"
              style={{
                opacity: mounted ? (filled ? 0.55 : 0.14) : 0.05,
                transitionDelay: `${filled ? 120 + index * 11 : 0}ms`,
              }}
            />
          );
        })}
      </svg>
      <div
        className={cn(
          "pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5",
          "opacity-0 transition-opacity duration-300 group-hover/ring:opacity-100",
        )}
        aria-hidden="true"
      >
        <span className="font-mono text-lg font-semibold tabular-nums">
          {remainingLedgers === undefined ? "—" : `~${formatContractOpsDuration(remainingLedgers)}`}
        </span>
        <span className="text-[11px] text-muted-foreground">
          of {CONTRACT_OPS_RING_HORIZON_DAYS}-day runway
        </span>
      </div>
    </div>
  );
}
