"use client";

import { Toast } from "./toast";
import { useState, type FormEvent } from "react";
import {
  defaultAvatarId,
  type AvatarPreference,
} from "../backend/contracts/avatar";
import type { OrderingProfile } from "../backend/contracts/profile";
import type { AuthUser } from "./auth-screen";
import { CloseIcon, GenieMark } from "./icons";
import { AvatarPicker } from "./user-avatar";

export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export const DIET_OPTIONS: Array<{
  value: OrderingProfile["diet"];
  label: string;
}> = [
  { value: "veg", label: "Veg" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-veg" },
];

export const ALLERGENS: Array<{
  value: OrderingProfile["allergens"][number];
  label: string;
}> = [
  { value: "dairy", label: "Dairy" },
  { value: "egg", label: "Egg" },
  { value: "gluten", label: "Gluten" },
  { value: "peanut", label: "Peanut" },
  { value: "shellfish", label: "Shellfish" },
  { value: "soy", label: "Soy" },
  { value: "tree_nut", label: "Tree nut" },
];

export function ProfileForm({
  user,
  initialProfile,
  initialAvatar,
  mode,
  onSaved,
  onCancel,
  onUnauthorized,
}: {
  user: AuthUser;
  initialProfile: OrderingProfile | null;
  initialAvatar: AvatarPreference;
  mode: "onboarding" | "edit";
  onSaved: (profile: OrderingProfile, avatar: AvatarPreference) => void;
  onCancel?: () => void;
  onUnauthorized?: () => void;
}) {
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
  const [avatar, setAvatar] = useState<AvatarPreference>(
    () =>
      initialAvatar ?? {
        avatarId: defaultAvatarId(user.id),
        useOauthAvatar: true,
      },
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  function toggleAllergen(tag: OrderingProfile["allergens"][number]) {
    setAllergens((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }

  const parsedBudget = budget.trim() === "" ? NaN : Number(budget);
  const canSubmit =
    Boolean(city) &&
    Boolean(diet) &&
    Number.isFinite(parsedBudget) &&
    parsedBudget >= 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!city) {
      setNotice("Choose your city to continue.");
      return;
    }
    if (!diet) {
      setNotice("Choose your dietary preference to continue.");
      return;
    }
    if (!Number.isFinite(parsedBudget) || parsedBudget < 0) {
      setNotice("Enter a valid default budget (₹0 or higher).");
      return;
    }
    setNotice("");
    setBusy(true);
    try {
      const payload: OrderingProfile = {
        city,
        diet,
        budget: parsedBudget,
        allergens,
        address: initialProfile?.address ?? null,
      };
      const response = await fetch("/api/profile", {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...payload, avatar }),
      });
      if (response.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (!response.ok) {
        throw new Error(
          "Could not save your preferences. Check the fields or sign in again.",
        );
      }
      const data = (await response.json()) as { profile?: OrderingProfile };
      onSaved(data.profile ?? payload, avatar);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Could not save your preferences.",
      );
    } finally {
      setBusy(false);
    }
  }

  const formContent = (
    <form className="auth-card profile-card" onSubmit={handleSubmit}>
      <div className="profile-header">
        <div className="auth-brand-row">
          {mode === "onboarding" && <GenieMark size={24} />}
          <div>
            <h2>
              {mode === "onboarding"
                ? "Set your ordering preferences"
                : "Ordering preferences"}
            </h2>
            <p className="auth-sub">
              Nothing is pre-selected — Genie applies only the rules you choose
              before ranking dishes.
            </p>
          </div>
        </div>
        {mode === "edit" && onCancel && (
          <button
            type="button"
            className="icon-ghost-btn"
            aria-label="Close preferences"
            onClick={onCancel}
          >
            <CloseIcon size={17} />
          </button>
        )}
      </div>

      <AvatarPicker user={user} value={avatar} onChange={setAvatar} />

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
          Filters using catalogue-listed allergen tags only — not a medical
          guarantee.
        </p>
      </fieldset>

      {initialProfile?.address && (
        <div className="saved-address-note">
          Saved address: <span>{initialProfile.address.label}</span>
        </div>
      )}

      {notice && <Toast persistent message={notice} />}

      <div className="profile-actions">
        {mode === "edit" && onCancel && (
          <button type="button" className="btn-ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="btn-primary"
          disabled={busy || !canSubmit}
        >
          {busy
            ? "Saving…"
            : mode === "onboarding"
              ? "Start chatting"
              : "Save preferences"}
        </button>
      </div>
    </form>
  );

  if (mode === "edit") {
    return (
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Ordering preferences"
        onClick={(event) => {
          if (event.target === event.currentTarget && onCancel) onCancel();
        }}
      >
        {formContent}
      </div>
    );
  }

  return <div className="center-stage">{formContent}</div>;
}
