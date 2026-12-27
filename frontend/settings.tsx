"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  defaultAvatarId,
  type AvatarPreference,
} from "../backend/contracts/avatar";
import type { OrderingProfile } from "../backend/contracts/profile";
import type { AuthUser } from "./auth-screen";
import {
  clearClientCache,
  fetchSessionCached,
  getCachedSession,
  updateCachedSessionProfile,
  type CachedSession,
} from "./client-cache";
import { GenieMark, LogOutIcon } from "./icons";
import { ALLERGENS, CITIES, DIET_OPTIONS } from "./profile-modal";
import { ThemeToggle } from "./theme-toggle";
import { Toast } from "./toast";
import { AvatarPicker } from "./user-avatar";

function resolveAvatar(user: AuthUser, avatar?: AvatarPreference): AvatarPreference {
  return (
    avatar ?? {
      avatarId: defaultAvatarId(user.id),
      useOauthAvatar: true,
    }
  );
}

function sameAllergens(
  a: OrderingProfile["allergens"],
  b: OrderingProfile["allergens"],
) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
}

export function Settings() {
  const router = useRouter();
  const [initialSession] = useState<CachedSession | null>(() =>
    getCachedSession(),
  );
  const initialUser =
    initialSession?.authenticated && initialSession.user
      ? initialSession.user
      : null;
  const initialProfile = initialUser ? (initialSession?.profile ?? null) : null;
  const initialAvatar = initialUser
    ? resolveAvatar(initialUser, initialSession?.avatar)
    : null;

  const [status, setStatus] = useState<"loading" | "signed_out" | "ready">(
    initialUser ? "ready" : "loading",
  );
  const [user, setUser] = useState<AuthUser | null>(initialUser);
  const [savedProfile, setSavedProfile] = useState<OrderingProfile | null>(
    initialProfile,
  );
  const [savedAvatar, setSavedAvatar] = useState<AvatarPreference | null>(
    initialAvatar,
  );

  const [city, setCity] = useState(initialProfile?.city ?? "");
  const [diet, setDiet] = useState<OrderingProfile["diet"] | "">(
    initialProfile?.diet ?? "",
  );
  const [budget, setBudget] = useState(
    initialProfile ? String(initialProfile.budget) : "",
  );
  const [allergens, setAllergens] = useState<OrderingProfile["allergens"]>(
    initialProfile?.allergens ?? [],
  );
  const [avatar, setAvatar] = useState<AvatarPreference | null>(initialAvatar);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ message: string; time: number }>();

  const parsedBudget = budget.trim() === "" ? NaN : Number(budget);
  const canSubmit =
    Boolean(city) &&
    Boolean(diet) &&
    Number.isFinite(parsedBudget) &&
    parsedBudget >= 0;

  const isDirty = useMemo(() => {
    if (!avatar || !savedAvatar) return false;
    const avatarChanged =
      avatar.avatarId !== savedAvatar.avatarId ||
      avatar.useOauthAvatar !== savedAvatar.useOauthAvatar;
    if (!savedProfile) return true;
    return (
      avatarChanged ||
      city !== savedProfile.city ||
      diet !== savedProfile.diet ||
      parsedBudget !== savedProfile.budget ||
      !sameAllergens(allergens, savedProfile.allergens)
    );
  }, [
    avatar,
    savedAvatar,
    savedProfile,
    city,
    diet,
    parsedBudget,
    allergens,
  ]);

  const isDirtyRef = useRef(isDirty);
  const currentUserIdRef = useRef<string | null>(initialUser?.id ?? null);
  useEffect(() => {
    isDirtyRef.current = isDirty;
  }, [isDirty]);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await fetchSessionCached();
        if (!active) return;
        if (!data.authenticated || !data.user) {
          currentUserIdRef.current = null;
          setStatus("signed_out");
          return;
        }
        const sameUser = currentUserIdRef.current === data.user.id;
        currentUserIdRef.current = data.user.id;
        setUser(data.user);
        if (!sameUser || !isDirtyRef.current) {
          const resolvedAvatar = resolveAvatar(data.user, data.avatar);
          setSavedProfile(data.profile ?? null);
          setSavedAvatar(resolvedAvatar);
          setCity(data.profile?.city ?? "");
          setDiet(data.profile?.diet ?? "");
          setBudget(data.profile ? String(data.profile.budget) : "");
          setAllergens(data.profile?.allergens ?? []);
          setAvatar(resolvedAvatar);
        }
        setStatus("ready");
      } catch {
        if (!active) return;
        if (!currentUserIdRef.current) {
          setError("Could not load your settings. Please refresh.");
          setStatus("signed_out");
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  function toggleAllergen(tag: OrderingProfile["allergens"][number]) {
    setAllergens((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }

  function notifyTabs() {
    try {
      localStorage.setItem("twiggy:session-change", crypto.randomUUID());
    } catch {
      /* Storage disabled */
    }
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    clearClientCache();
    notifyTabs();
    router.push("/");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !avatar) return;
    if (!city) {
      setError("Choose your city to continue.");
      return;
    }
    if (!diet) {
      setError("Choose your dietary preference to continue.");
      return;
    }
    if (!Number.isFinite(parsedBudget) || parsedBudget < 0) {
      setError("Enter a valid default budget (₹0 or higher).");
      return;
    }
    setError("");
    setBusy(true);
    try {
      const payload: OrderingProfile = {
        city,
        diet,
        budget: parsedBudget,
        allergens,
        address: savedProfile?.address ?? null,
      };
      const response = await fetch("/api/profile", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, avatar }),
      });
      if (response.status === 401) {
        clearClientCache();
        currentUserIdRef.current = null;
        setStatus("signed_out");
        return;
      }
      if (!response.ok) {
        throw new Error(
          "Could not save your settings. Check your fields or sign in again.",
        );
      }
      const data = (await response.json()) as { profile?: OrderingProfile };
      const persistedProfile = data.profile ?? payload;
      setSavedProfile(persistedProfile);
      setSavedAvatar(avatar);
      updateCachedSessionProfile(persistedProfile, avatar);
      notifyTabs();
      setToast({ message: "Settings saved", time: Date.now() });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save your settings.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="orders-page">
      <header className="orders-topbar">
        <div className="topbar-left">
          <Link
            href="/"
            className="brand-icon-btn"
            aria-label="Twiggy Genie home"
            title="Twiggy Genie"
          >
            <GenieMark size={22} />
          </Link>
          <div className="floating-pill-nav">
            <Link href="/" className="pill-nav-btn orders-back-link">
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="19" y1="12" x2="5" y2="12" />
                <polyline points="12 19 5 12 12 5" />
              </svg>
              <span>Back to Genie</span>
            </Link>
          </div>
        </div>

        <div className="topbar-right">
          <ThemeToggle />
          {status === "ready" && (
            <button
              type="button"
              className="icon-pill-btn"
              aria-label="Sign out"
              title="Sign out"
              onClick={() => void handleSignOut()}
            >
              <LogOutIcon size={15} />
            </button>
          )}
        </div>
      </header>

      <div className="orders-content settings-content">
        <div className="orders-head">
          <div>
            <h1>Settings</h1>
            <p className="orders-subtitle">
              Choose your profile avatar and the ordering rules Genie applies
              before ranking dishes.
            </p>
          </div>
        </div>

        {error && <Toast persistent message={error} />}
        {toast && <Toast key={toast.time} message={toast.message} />}

        {status === "loading" && (
          <div className="settings-form" role="status" aria-busy="true">
            <span className="sr-only">Loading settings…</span>
            <section className="settings-card" aria-hidden="true">
              <div className="settings-card-head">
                <div className="skeleton skeleton-line is-title" style={{ width: 132 }} />
                <div className="skeleton skeleton-line" style={{ width: "68%", marginTop: 8 }} />
              </div>
              <div className="skeleton-avatar-row">
                <div className="skeleton skeleton-circle" />
                <div className="skeleton-stack">
                  <div className="skeleton skeleton-line is-title" style={{ width: 150 }} />
                  <div className="skeleton skeleton-line" style={{ width: 220 }} />
                </div>
                <div className="skeleton skeleton-chip" />
              </div>
              <div className="skeleton-icon-grid">
                {Array.from({ length: 10 }, (_, index) => (
                  <div key={index} className="skeleton skeleton-icon-tile" />
                ))}
              </div>
            </section>

            <section className="settings-card" aria-hidden="true">
              <div className="settings-card-head">
                <div className="skeleton skeleton-line is-title" style={{ width: 170 }} />
                <div className="skeleton skeleton-line" style={{ width: "74%", marginTop: 8 }} />
              </div>
              <div className="field-row">
                <div className="skeleton-stack">
                  <div className="skeleton skeleton-line" style={{ width: 48 }} />
                  <div className="skeleton skeleton-input" />
                </div>
                <div className="skeleton-stack">
                  <div className="skeleton skeleton-line" style={{ width: 120 }} />
                  <div className="skeleton skeleton-input" />
                </div>
              </div>
              <div className="skeleton-stack">
                <div className="skeleton skeleton-line" style={{ width: 42 }} />
                <div className="skeleton-grid-4">
                  <div className="skeleton skeleton-pill" />
                  <div className="skeleton skeleton-pill" />
                  <div className="skeleton skeleton-pill" />
                  <div className="skeleton skeleton-pill" />
                </div>
              </div>
              <div className="skeleton-stack">
                <div className="skeleton skeleton-line" style={{ width: 185 }} />
                <div className="skeleton-chip-row">
                  {Array.from({ length: 6 }, (_, index) => (
                    <div key={index} className="skeleton skeleton-chip" />
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}

        {status === "signed_out" && (
          <section className="orders-state-card" aria-live="polite">
            <p>Sign in to manage your avatar and ordering preferences.</p>
            <Link href="/" className="btn-primary orders-link-btn">
              Go to sign in
            </Link>
          </section>
        )}

        {status === "ready" && user && avatar && (
          <form className="settings-form" onSubmit={handleSubmit}>
            <section className="settings-card">
              <div className="settings-card-head">
                <h2>Profile avatar</h2>
                <p>
                  {user.email ?? "Signed-in account"} · OAuth photos appear by
                  default when available. Switch to any Winkfold icon anytime.
                </p>
              </div>
              <AvatarPicker
                user={user}
                value={avatar}
                onChange={setAvatar}
                alwaysOpen
                iconSize={42}
              />
            </section>

            <section className="settings-card">
              <div className="settings-card-head">
                <h2>Ordering preferences</h2>
                <p>
                  Nothing is pre-selected — Genie enforces your saved rules on
                  every search, menu, and cart check.
                </p>
              </div>

              <div className="field-row">
                <label className="field-group">
                  <span>City</span>
                  <select
                    value={city}
                    onChange={(event) => setCity(event.target.value)}
                    required
                  >
                    <option value="" disabled>
                      Select your city
                    </option>
                    {CITIES.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field-group">
                  <span>Default budget (₹)</span>
                  <input
                    type="number"
                    min={0}
                    step={10}
                    placeholder="e.g. 500"
                    value={budget}
                    onChange={(event) => setBudget(event.target.value)}
                    required
                  />
                </label>
              </div>

              <fieldset className="field-fieldset">
                <legend>Diet</legend>
                <div className="segmented-grid">
                  {DIET_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={`seg-pill${diet === option.value ? " is-active" : ""}`}
                      aria-pressed={diet === option.value}
                      onClick={() => setDiet(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <fieldset className="field-fieldset">
                <legend>Exclude listed allergens (optional)</legend>
                <div className="chip-grid">
                  {ALLERGENS.map((item) => {
                    const active = allergens.includes(item.value);
                    return (
                      <button
                        key={item.value}
                        type="button"
                        className={`toggle-chip${active ? " is-active" : ""}`}
                        aria-pressed={active}
                        onClick={() => toggleAllergen(item.value)}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
                <p className="field-hint">
                  Filters using catalogue-listed allergen tags only — not a
                  medical guarantee.
                </p>
              </fieldset>

              {savedProfile?.address && (
                <div className="saved-address-note">
                  Saved address: <span>{savedProfile.address.label}</span>
                </div>
              )}
            </section>

            <div className="settings-actions-bar">
              <span
                className={`settings-dirty-note${isDirty ? " is-dirty" : ""}`}
                role="status"
              >
                {isDirty ? "Unsaved changes" : "All changes saved"}
              </span>
              <div className="settings-action-buttons">
                <Link href="/" className="btn-ghost orders-link-btn">
                  Back to Genie
                </Link>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={busy || !canSubmit || (!isDirty && Boolean(savedProfile))}
                >
                  {busy ? "Saving…" : "Save settings"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
