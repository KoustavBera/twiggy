"use client";

import { useEffect, useRef, useState } from "react";
import type { GroqQuota } from "../backend/genie/quota";

function ratioOf(remaining: number | null, limit: number | null): number | null {
  if (remaining === null || limit === null || limit <= 0) return null;
  return Math.max(0, Math.min(1, remaining / limit));
}

function toneForRatio(ratio: number | null): "idle" | "ok" | "warn" | "low" {
  if (ratio === null) return "idle";
  if (ratio <= 0.15) return "low";
  if (ratio <= 0.4) return "warn";
  return "ok";
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("en-IN").format(value);
}

export function QuotaRing({ quota }: { quota: GroqQuota | null }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const reqRatio = ratioOf(
    quota?.remainingRequests ?? null,
    quota?.limitRequests ?? null,
  );
  const tokRatio = ratioOf(
    quota?.remainingTokens ?? null,
    quota?.limitTokens ?? null,
  );
  const primaryRatio = reqRatio ?? tokRatio;
  const tone = toneForRatio(primaryRatio);

  const radius = 10;
  const circumference = 2 * Math.PI * radius;
  const offset =
    primaryRatio === null ? circumference : circumference * (1 - primaryRatio);
  const percentText =
    primaryRatio === null ? "—" : `${Math.round(primaryRatio * 100)}%`;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (
        wrapRef.current &&
        !wrapRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  return (
    <div
      ref={wrapRef}
      className="quota-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className={`quota-ring-btn tone-${tone}`}
        aria-label={
          primaryRatio === null
            ? "Groq quota updates after your first Genie reply"
            : `Groq quota: ${percentText} remaining`
        }
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <svg viewBox="0 0 26 26" width={26} height={26} aria-hidden="true">
          <circle
            className="quota-track"
            cx="13"
            cy="13"
            r={radius}
            strokeWidth="2.4"
            fill="none"
          />
          {primaryRatio !== null && (
            <circle
              className="quota-progress"
              cx="13"
              cy="13"
              r={radius}
              strokeWidth="2.4"
              fill="none"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              transform="rotate(-90 13 13)"
            />
          )}
        </svg>
        <span className="quota-center-label">
          {primaryRatio === null ? "–" : Math.round(primaryRatio * 100)}
        </span>
      </button>

      {open && (
        <div className="quota-popover" role="tooltip">
          <div className="quota-popover-head">
            <span>Groq quota</span>
            <span className="quota-badge">Genie only</span>
          </div>

          {!quota ? (
            <p className="quota-empty">
              Updates after your first Genie message. No extra API calls are
              made.
            </p>
          ) : (
            <div className="quota-rows">
              {quota.remainingRequests !== null &&
                quota.limitRequests !== null && (
                  <div className="quota-row">
                    <div className="quota-row-top">
                      <span>Daily requests</span>
                      <span>
                        {formatNumber(quota.remainingRequests)} /{" "}
                        {formatNumber(quota.limitRequests)}
                      </span>
                    </div>
                    <div className="quota-bar">
                      <span
                        className={`quota-bar-fill tone-${toneForRatio(reqRatio)}`}
                        style={{ width: `${(reqRatio ?? 0) * 100}%` }}
                      />
                    </div>
                    {quota.resetRequests && (
                      <span className="quota-reset">
                        Resets in {quota.resetRequests}
                      </span>
                    )}
                  </div>
                )}

              {quota.remainingTokens !== null &&
                quota.limitTokens !== null && (
                  <div className="quota-row">
                    <div className="quota-row-top">
                      <span>Tokens / min</span>
                      <span>
                        {formatNumber(quota.remainingTokens)} /{" "}
                        {formatNumber(quota.limitTokens)}
                      </span>
                    </div>
                    <div className="quota-bar">
                      <span
                        className={`quota-bar-fill tone-${toneForRatio(tokRatio)}`}
                        style={{ width: `${(tokRatio ?? 0) * 100}%` }}
                      />
                    </div>
                    {quota.resetTokens && (
                      <span className="quota-reset">
                        Resets in {quota.resetTokens}
                      </span>
                    )}
                  </div>
                )}
            </div>
          )}

          <p className="quota-note">
            Live rate-limit quota from Groq headers. Dollar credits are only
            shown in Groq Console.
          </p>
        </div>
      )}
    </div>
  );
}
