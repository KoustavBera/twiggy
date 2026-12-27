"use client";

import { useSyncExternalStore, type MouseEvent } from "react";
import { MoonIcon, SunIcon } from "./icons";

type Theme = "dark" | "light";

const STORAGE_KEY = "genie-theme";
const listeners = new Set<() => void>();

function subscribeTheme(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

function getThemeSnapshot(): Theme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function getServerThemeSnapshot(): Theme {
  return "dark";
}

export function toggleTheme() {
  const next = getThemeSnapshot() === "dark" ? "light" : "dark";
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
  listeners.forEach((listener) => listener());
}

export function toggleThemeWithTransition(x: number, y: number) {
  const root = document.documentElement;
  const radius = rippleRadius(x, y, window.innerWidth, window.innerHeight);
  root.style.setProperty("--theme-transition-x", `${x}px`);
  root.style.setProperty("--theme-transition-y", `${y}px`);
  root.style.setProperty("--theme-transition-radius", `${radius}px`);

  const startViewTransition = (
    document as Document & {
      startViewTransition?: (callback: () => void) => unknown;
    }
  ).startViewTransition;
  if (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    typeof startViewTransition !== "function"
  ) {
    toggleTheme();
    return;
  }

  startViewTransition.call(document, toggleTheme);
}

export function rippleRadius(
  x: number,
  y: number,
  width: number,
  height: number,
) {
  return Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
}

function handleToggle(event: MouseEvent<HTMLButtonElement>) {
  let { clientX: x, clientY: y } = event;
  if (event.detail === 0) {
    const rect = event.currentTarget.getBoundingClientRect();
    x = rect.left + rect.width / 2;
    y = rect.top + rect.height / 2;
  }
  toggleThemeWithTransition(x, y);
}

export function ThemeToggle() {
  const theme = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getServerThemeSnapshot,
  );

  return (
    <button
      type="button"
      className="icon-pill-btn theme-toggle-btn"
      aria-label={
        theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
      }
      title={theme === "dark" ? "Light mode" : "Dark mode"}
      onClick={handleToggle}
    >
      <span className="theme-icon-wrap">
        {theme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
      </span>
    </button>
  );
}
