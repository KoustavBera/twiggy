"use client";

import Avatar, { ALL_AVATARS, type AvatarId, type AvatarPack } from "@winkfold/avatars";
import { useMemo, useState } from "react";
import {
  AVATAR_PACKS,
  formatAvatarLabel,
  type AvatarPreference,
} from "../backend/contracts/avatar";
import type { AuthUser } from "./auth-screen";
import { RefreshIcon } from "./icons";

export function UserAvatar({
  user,
  avatar,
  size = 30,
  interactive = false,
  className,
}: {
  user: Pick<AuthUser, "id" | "email" | "avatarUrl">;
  avatar: AvatarPreference;
  size?: number;
  interactive?: boolean;
  className?: string;
}) {
  const photoSrc =
    avatar.useOauthAvatar && user.avatarUrl ? user.avatarUrl : undefined;

  return (
    <Avatar
      src={photoSrc}
      name={user.id}
      avatar={avatar.avatarId}
      size={size}
      shape="circle"
      motion="hover"
      interactive={interactive}
      alt={user.email ?? "Profile avatar"}
      imgProps={{ referrerPolicy: "no-referrer" }}
      className={className}
    />
  );
}

function packOfAvatar(avatarId: string): AvatarPack {
  const found = ALL_AVATARS.find((item) => item.id === avatarId);
  return found?.pack ?? "blocks";
}

export function AvatarPicker({
  user,
  value,
  onChange,
}: {
  user: Pick<AuthUser, "id" | "email" | "avatarUrl">;
  value: AvatarPreference;
  onChange: (next: AvatarPreference) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [activePack, setActivePack] = useState<AvatarPack>(() =>
    packOfAvatar(value.avatarId),
  );
  const hasOauthPhoto = Boolean(user.avatarUrl);
  const showingOauthPhoto = hasOauthPhoto && value.useOauthAvatar;

  const packAvatars = useMemo(
    () => ALL_AVATARS.filter((item) => item.pack === activePack),
    [activePack],
  );

  function handleShuffle() {
    const pool = ALL_AVATARS;
    const candidates = pool.filter((item) => item.id !== value.avatarId);
    const pick =
      candidates[Math.floor(Math.random() * candidates.length)] ?? pool[0];
    if (!pick) return;
    setActivePack(pick.pack);
    onChange({
      avatarId: pick.id as AvatarId,
      useOauthAvatar: false,
    });
  }

  return (
    <fieldset className="field-fieldset avatar-fieldset">
      <legend>Profile avatar</legend>
      <div className="avatar-summary-row">
        <div className="avatar-preview-frame">
          <UserAvatar user={user} avatar={value} size={46} interactive />
        </div>
        <div className="avatar-summary-meta">
          <span className="avatar-summary-title">
            {showingOauthPhoto
              ? "Account photo"
              : formatAvatarLabel(value.avatarId)}
          </span>
          <span className="avatar-summary-sub">
            {showingOauthPhoto
              ? "From your sign-in provider (falls back to Winkfold icon)"
              : "Winkfold icon · saved to your profile"}
          </span>
        </div>
      </div>

      <div className="avatar-action-row">
        {hasOauthPhoto && (
          <button
            type="button"
            className={`toggle-chip${showingOauthPhoto ? " is-active" : ""}`}
            aria-pressed={showingOauthPhoto}
            onClick={() =>
              onChange({
                avatarId: value.avatarId,
                useOauthAvatar: true,
              })
            }
          >
            Use account photo
          </button>
        )}
        <button
          type="button"
          className={`toggle-chip${expanded ? " is-active" : ""}`}
          aria-expanded={expanded}
          onClick={() => {
            if (!expanded) setActivePack(packOfAvatar(value.avatarId));
            setExpanded((prev) => !prev);
          }}
        >
          {expanded ? "Hide icons" : "Choose icon"}
        </button>
        <button
          type="button"
          className="toggle-chip avatar-shuffle-btn"
          onClick={handleShuffle}
        >
          <RefreshIcon size={12} />
          <span>Shuffle</span>
        </button>
      </div>

      {expanded && (
        <div className="avatar-drawer">
          <div
            className="avatar-pack-tabs"
            role="tablist"
            aria-label="Winkfold avatar packs"
          >
            {AVATAR_PACKS.map((pack) => (
              <button
                key={pack.id}
                type="button"
                role="tab"
                aria-selected={activePack === pack.id}
                className={`avatar-pack-tab${activePack === pack.id ? " is-active" : ""}`}
                onClick={() => setActivePack(pack.id)}
              >
                {pack.label}
              </button>
            ))}
          </div>
          <div className="avatar-grid" role="listbox" aria-label="Choose icon">
            {packAvatars.map((item) => {
              const selected =
                !showingOauthPhoto && value.avatarId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-label={item.name}
                  title={item.name}
                  className={`avatar-option-btn${selected ? " is-active" : ""}`}
                  onClick={() =>
                    onChange({
                      avatarId: item.id as AvatarId,
                      useOauthAvatar: false,
                    })
                  }
                >
                  <Avatar
                    avatar={item.id as AvatarId}
                    size={36}
                    shape="circle"
                    motion="hover"
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </fieldset>
  );
}
