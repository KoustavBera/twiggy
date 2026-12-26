"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { MoonIcon, SunIcon } from "./icons";

type Theme = "dark" | "light";

type RippleWave = {
  id: number;
  x: number;
  y: number;
  radius: number;
  tone: Theme;
};

type ViewTransitionLike = {
  ready: Promise<void>;
  finished: Promise<void>;
};

type DocWithViewTransition = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

const STORAGE_KEY = "genie-theme";

function applyTheme(next: Theme) {
  document.documentElement.dataset.theme = next;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", next === "light" ? "#f5f7fb" : "#15161a");
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage errors in private browsing.
  }
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");
  const [ripples, setRipples] = useState<RippleWave[]>([]);

  useEffect(() => {
    const current =
      document.documentElement.dataset.theme === "light" ? "light" : "dark";
    setTheme(current);
  }, []);

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    const next: Theme = theme === "dark" ? "light" : "dark";
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX || rect.left + rect.width / 2;
    const y = event.clientY || rect.top + rect.height / 2;
    const radius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    if (!reduceMotion) {
      const id = Date.now() + Math.random();
      setRipples((prev) => [...prev, { id, x, y, radius, tone: next }]);
      window.setTimeout(() => {
        setRipples((prev) => prev.filter((item) => item.id !== id));
      }, 950);
    }

    const doc = document as DocWithViewTransition;
    if (!doc.startViewTransition || reduceMotion) {
      applyTheme(next);
      setTheme(next);
      return;
    }

    document.documentElement.style.setProperty("--ripple-x", `${x}px`);
    document.documentElement.style.setProperty("--ripple-y", `${y}px`);
    document.documentElement.style.setProperty("--ripple-r", `${radius}px`);

    const transition = doc.startViewTransition(() => {
      applyTheme(next);
      setTheme(next);
    });

    transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${radius}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: 700,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            pseudoElement: "::view-transition-new(root)",
          },
        );
      })
      .catch(() => undefined);
  }

  return (
    <>
      <button
        type="button"
        className="icon-pill-btn theme-toggle-btn"
        aria-label={
          theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
        }
        title={theme === "dark" ? "Light mode" : "Dark mode"}
        onClick={toggle}
      >
        <span className="theme-icon-wrap">
          {theme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
        </span>
      </button>

      {ripples.map((wave) => (
        <span
          key={wave.id}
          className={`water-ripple-layer tone-${wave.tone}`}
          aria-hidden="true"
          style={{
            left: wave.x,
            top: wave.y,
            width: wave.radius * 2,
            height: wave.radius * 2,
          }}
        >
          <span className="water-ring ring-1" />
          <span className="water-ring ring-2" />
        </span>
      ))}
    </>
  );
}
