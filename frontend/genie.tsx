"use client";

import {
  genieChatErrorMessage,
  genieRateLimitMessage,
} from "../backend/genie/chat-errors";
import { useChat } from "@ai-sdk/react";
import Link from "next/link";
import {
  DefaultChatTransport,
  getToolName,
  isToolUIPart,
  type UIMessage,
} from "ai";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  defaultAvatarId,
  type AvatarPreference,
} from "../backend/contracts/avatar";
import type { OrderingProfile } from "../backend/contracts/profile";
import { groqQuotaSchema, type GroqQuota } from "../backend/genie/quota";
import { AuthScreen, type AuthUser } from "./auth-screen";
import { CartPanel, useCartPanel } from "./cart-panel";
import {
  clearClientCache,
  fetchSessionCached,
  getCachedChats,
  getCachedSession,
  invalidateCachedOrders,
  setCachedChats,
  setCachedSession,
  updateCachedSessionProfile,
  type CachedSession,
} from "./client-cache";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  GenieMark,
  LogOutIcon,
  MessageIcon,
  PlusCircleIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SidebarIcon,
  SlidersIcon,
  StopIcon,
} from "./icons";
import { MarkdownText } from "./markdown";
import { DIET_OPTIONS, ProfileForm } from "./profile-modal";
import { QuotaRing } from "./quota-ring";
import {
  type ChatSession,
  recentChats,
  readChat,
  editChat,
} from "./chat-history";
import { Toast } from "./toast";
import { ThemeToggle } from "./theme-toggle";
import { MemoryTracePill, ToolActivityPill } from "./tool-activity";
import { UserAvatar } from "./user-avatar";

const transport = new DefaultChatTransport({
  api: "/api/chat",
  prepareSendMessagesRequest: ({ messages, body }) => ({
    body: {
      conversationId: body?.conversationId,
      messages: messages.slice(-1).map(({ role, parts }) => ({
        role,
        parts: parts.flatMap((part) =>
          part.type === "text" ? [{ type: "text", text: part.text }] : [],
        ),
      })),
    },
  }),
});

const PROMPT_TEMPLATES: Array<{ label: string; prompt: string }> = [
  {
    label: "Top rated near me",
    prompt: "Find the highest-rated dishes near me",
  },
  {
    label: "Dinner under ₹300",
    prompt: "Suggest a filling dinner under ₹300",
  },
  {
    label: "Spicy in 30 min",
    prompt: "Something spicy delivered within 30 minutes",
  },
  {
    label: "Explore a menu",
    prompt: "Show me a great restaurant menu to browse",
  },
  {
    label: "What's in my cart?",
    prompt: "What's in my cart right now?",
  },
];

function dietLabel(diet: OrderingProfile["diet"]) {
  return DIET_OPTIONS.find((item) => item.value === diet)?.label ?? diet;
}

function getMessageText(message: UIMessage) {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      className="msg-action-btn"
      onClick={() => void handleCopy()}
      aria-label={copied ? "Copied" : "Copy response"}
      title={copied ? "Copied" : "Copy"}
    >
      {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function Conversation({
  conversationId,
  initialMessages,
  onComplete,
  onCartMutated,
  focusSignal,
  prefillRequest,
  onPrefillApplied,
  quota,
  onQuota,
  cooldownSeconds,
  onAddToCart,
}: {
  conversationId: string;
  initialMessages: UIMessage[];
  onComplete: () => void;
  onCartMutated: (placedOrder: boolean) => void;
  focusSignal: number;
  prefillRequest: { text: string; seq: number } | null;
  onPrefillApplied: () => void;
  quota: GroqQuota | null;
  onQuota: (next: GroqQuota) => void;
  cooldownSeconds: number;
  onAddToCart: (dishId: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [showScrollDown, setShowScrollDown] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const { messages, sendMessage, status, stop, error, clearError, regenerate } =
    useChat({
      id: conversationId,
      messages: initialMessages,
      transport,
      onFinish: ({ message }) => {
        onComplete();
        const parts = message.parts ?? [];
        const mutated = parts.some(
          (part) =>
            isToolUIPart(part) &&
            (getToolName(part) === "add_to_cart" ||
              getToolName(part) === "update_cart" ||
              getToolName(part) === "place_order"),
        );
        if (mutated) {
          const placed = parts.some(
            (part) =>
              isToolUIPart(part) && getToolName(part) === "place_order",
          );
          onCartMutated(placed);
        }
      },
      onData(part) {
        if (part.type === "data-quota") {
          const parsed = groqQuotaSchema.safeParse(part.data);
          if (parsed.success) onQuota(parsed.data);
        }
      },
    });

  const busy = status === "submitted" || status === "streaming";
  const coolingDown = cooldownSeconds > 0;
  const cooldownLabel = cooldownSeconds >= 60
    ? `${Math.floor(cooldownSeconds / 60)}m ${cooldownSeconds % 60}s`
    : `${cooldownSeconds}s`;
  const hasMessages = messages.length > 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft, hasMessages]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [focusSignal, conversationId]);

  useEffect(() => {
    if (!prefillRequest) return;
    // Deferring state update avoids synchronous setState inside effect lint warning
    const timer = window.setTimeout(() => {
      setDraft(prefillRequest.text);
      onPrefillApplied();
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(
          prefillRequest.text.length,
          prefillRequest.text.length,
        );
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [prefillRequest, onPrefillApplied]);

  useEffect(() => {
    if (!hasMessages) return;
    const container = scrollContainerRef.current;
    if (!container || !stickToBottomRef.current) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: busy ? "auto" : "smooth",
    });
  }, [messages, status, hasMessages, busy]);

  function handleScroll() {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distance =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    const nearBottom = distance < 100;
    stickToBottomRef.current = nearBottom;
    setShowScrollDown(!nearBottom);
  }

  function scrollToBottom() {
    const container = scrollContainerRef.current;
    if (!container) return;
    stickToBottomRef.current = true;
    setShowScrollDown(false);
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }

  function applyTemplate(template: string) {
    setDraft(template);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(template.length, template.length);
    });
  }

  function sendText(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed || busy || coolingDown) return;

    setDraft("");
    stickToBottomRef.current = true;
    setShowScrollDown(false);
    if (error) clearError();

    void sendMessage(
      { text: trimmed },
      {
        body: { conversationId },
      },
    ).catch(() => undefined);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendText(draft);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      sendText(draft);
    }
  }

  const composerElement = (
    <form
      className="composer-card"
      onSubmit={handleSubmit}
      aria-label="Send a message to Genie"
    >
      <label className="sr-only" htmlFor="genie-prompt">
        Message Genie
      </label>
      <textarea
        ref={textareaRef}
        id="genie-prompt"
        rows={1}
        value={draft}
        maxLength={4_000}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Message Genie"
        aria-label="Message Genie"
      />
      <div className="composer-footer">
        <span className="composer-kbd-hint" aria-hidden="true">
          <kbd>Enter</kbd> to send · <kbd>Ctrl</kbd>+<kbd>K</kbd> search
        </span>

        <div className="composer-actions">
          {coolingDown && (
            <span className="composer-cooldown" id="genie-cooldown">
              Send in {cooldownLabel}
            </span>
          )}
          <QuotaRing quota={quota} />
          {busy ? (
            <button
              type="button"
              className="send-circle is-stop"
              onClick={() => void stop()}
              aria-label="Stop generating"
              title="Stop"
            >
              <StopIcon size={13} />
            </button>
          ) : (
            <button
              type="submit"
              className="send-circle"
              disabled={!draft.trim() || coolingDown}
              aria-describedby={coolingDown ? "genie-cooldown" : undefined}
              aria-label="Send message"
              title={coolingDown ? `Send in ${cooldownLabel}` : "Send"}
            >
              <ArrowUpIcon size={17} />
            </button>
          )}
        </div>
      </div>
    </form>
  );

  if (!hasMessages) {
    return (
      <section className="welcome-stage" aria-label="Start a conversation">
        <div className="welcome-inner">
          <div className="welcome-heading">
            <GenieMark size={30} className="welcome-mark" />
            <h1>What are you craving today?</h1>
          </div>

          <div className="cloud-thoughts" aria-label="Prompt templates">
            {PROMPT_TEMPLATES.map((tpl, idx) => (
              <button
                key={tpl.label}
                type="button"
                className={`thought-cloud cloud-${idx + 1}`}
                title={tpl.prompt}
                onClick={() => applyTemplate(tpl.prompt)}
              >
                <span className="thought-cloud-text">{tpl.label}</span>
              </button>
            ))}
          </div>

          {composerElement}
        </div>
      </section>
    );
  }

  return (
    <section className="chat-stage" aria-label="Genie chat">
      <div
        ref={scrollContainerRef}
        className="chat-scroll"
        onScroll={handleScroll}
        role="log"
        aria-label="Conversation"
        aria-live="polite"
        aria-busy={busy}
      >
        <div className="chat-column">
          {messages.map((message) => {
            const isUser = message.role === "user";
            const copyableText = !isUser ? getMessageText(message) : "";

            if (isUser) {
              return (
                <article className="msg-row is-user" key={message.id}>
                  <div className="user-bubble">
                    {message.parts.map((part, index) =>
                      part.type === "text" ? (
                        <p key={index}>{part.text}</p>
                      ) : null,
                    )}
                  </div>
                </article>
              );
            }

            return (
              <article className="msg-row is-assistant" key={message.id}>
                <div className="assistant-avatar" aria-hidden="true">
                  <GenieMark size={20} />
                </div>
                <div className="assistant-content">
                  {message.parts.map((part, index) => {
                    if (isToolUIPart(part)) {
                      const toolName = getToolName(part);
                      const output =
                        part.state === "output-available"
                          ? part.output
                          : undefined;
                      const errorText =
                        part.state === "output-error"
                          ? part.errorText
                          : undefined;
                      return (
                        <ToolActivityPill
                          key={part.toolCallId}
                          toolName={toolName}
                          state={part.state}
                          input={part.input}
                          output={output}
                          errorText={errorText}
                          onAddToCart={onAddToCart}
                        />
                      );
                    }
                    if (part.type === "data-memory") {
                      return (
                        <div className="memory-row" key={`mem-${index}`}>
                          <MemoryTracePill data={part.data} />
                        </div>
                      );
                    }
                    if (part.type === "text") {
                      return (
                        <MarkdownText
                          key={`txt-${index}`}
                          content={part.text}
                        />
                      );
                    }
                    return null;
                  })}
                  {copyableText && !busy && (
                    <div className="msg-actions">
                      <CopyButton text={copyableText} />
                    </div>
                  )}
                </div>
              </article>
            );
          })}

          {status === "submitted" && (
            <div className="msg-row is-assistant" role="status">
              <div className="assistant-avatar" aria-hidden="true">
                <GenieMark size={20} className="is-thinking" />
              </div>
              <div className="thinking-line">
                <span className="pulse-dot" aria-hidden="true" />
                <span>Genie is thinking…</span>
              </div>
            </div>
          )}

          {error && (
            <div className="genie-toast warning" role="alert">
              <span>
                {error.message === genieRateLimitMessage ||
                error.message === genieChatErrorMessage
                  ? error.message
                  : "Genie could not respond. Try again, or sign in again if your session expired."}
              </span>
              <button
                type="button"
                className="retry-btn"
                disabled={busy || coolingDown}
                onClick={() => {
                  if (busy || coolingDown) return;
                  void regenerate({
                    body: { conversationId },
                  }).catch(() => undefined);
                }}
              >
                <RefreshIcon size={13} />
                <span>Retry</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="composer-dock">
        {showScrollDown && (
          <button
            type="button"
            className="scroll-bottom-btn"
            aria-label="Scroll to latest message"
            onClick={scrollToBottom}
          >
            <ArrowDownIcon size={15} />
          </button>
        )}
        <div className="composer-dock-inner">
          {composerElement}
          <p className="composer-disclaimer">
            Allergen tags reflect catalogue listings only — verify before
            ordering for severe allergies.
          </p>
        </div>
      </div>
    </section>
  );
}

export function Genie() {
  const [initialSession] = useState<CachedSession | null>(() =>
    getCachedSession(),
  );
  const initialUser =
    initialSession?.authenticated && initialSession.user
      ? initialSession.user
      : null;
  const initialAvatar: AvatarPreference | null = initialUser
    ? (initialSession?.avatar ?? {
        avatarId: defaultAvatarId(initialUser.id),
        useOauthAvatar: true,
      })
    : null;

  const [authStatus, setAuthStatus] = useState<
    "loading" | "signed_out" | "signed_in"
  >(initialUser ? "signed_in" : "loading");
  const [user, setUser] = useState<AuthUser | null>(initialUser);
  const [feedback, setFeedback] = useState<{ message: string; time: number }>();
  const [authNotice, setAuthNotice] = useState("");
  const [profile, setProfile] = useState<OrderingProfile | null>(
    initialUser ? (initialSession?.profile ?? null) : null,
  );
  const [avatar, setAvatar] = useState<AvatarPreference | null>(initialAvatar);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [conversationId, setConversationId] = useState(() =>
    initialUser ? crypto.randomUUID() : "",
  );
  const [sessions, setSessions] = useState<ChatSession[]>(() =>
    initialUser ? (getCachedChats(initialUser.id) ?? []) : [],
  );
  const [chatMenu, setChatMenu] = useState<{
    item: ChatSession;
    x: number;
    y: number;
  } | null>(null);
  const chatMenuRef = useRef<HTMLDivElement>(null);
  const [activeMessages, setActiveMessages] = useState<UIMessage[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const selection = useRef(0);
  const historyChannel = useRef<BroadcastChannel | null>(null);
  function historyChanged() {
    setHistoryVersion((n) => n + 1);
    historyChannel.current?.postMessage("refresh");
  }
  const [focusSignal, setFocusSignal] = useState(0);
  const [quota, setQuota] = useState<GroqQuota | null>(null);
  const [cooldown, setCooldown] = useState<{
    until: number;
    seconds: number;
  } | null>(null);
  const cooldownUntil = cooldown?.until;
  useEffect(() => {
    if (cooldownUntil === undefined) return;
    const timer = window.setInterval(() => {
      const seconds = Math.ceil((cooldownUntil - Date.now()) / 1000);
      setCooldown((current) => {
        if (current?.until !== cooldownUntil) return current;
        return seconds > 0 ? { until: cooldownUntil, seconds } : null;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  function receiveQuota(next: GroqQuota) {
    setQuota(next);
    const seconds = next.retryAfterSeconds;
    if (seconds !== undefined && seconds > 0) {
      const until = Date.now() + seconds * 1000;
      setCooldown({ seconds, until });
    }
  }
  const [prefillRequest, setPrefillRequest] = useState<{
    text: string;
    seq: number;
  } | null>(null);

  const owner = user?.id;
  useEffect(() => {
    if (!owner) return;
    let active = true;
    let sequence = 0;
    async function restore() {
      const request = ++sequence;
      try {
        const chats = await recentChats();
        if (active && request === sequence) {
          setCachedChats(owner!, chats);
          setSessions(chats);
        }
      } catch {
        if (active && request === sequence)
          setFeedback({
            message: "Couldn’t load chats. Try refreshing.",
            time: Date.now(),
          });
      }
    }
    function sync(event: StorageEvent) {
      if (event.key === "twiggy:session-change") {
        void fetchSessionCached()
          .then((session) => {
            if (!active) return;
            if (!session.authenticated || session.user?.id !== owner) {
              clearClientCache();
              window.location.reload();
            } else {
              setProfile(session.profile ?? null);
              if (session.avatar) setAvatar(session.avatar);
            }
          })
          .catch(() =>
            setFeedback({
              message: "Refresh to check your profile",
              time: Date.now(),
            }),
          );
      }
    }
    const channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("twiggy-history-" + owner)
        : null;
    historyChannel.current = channel;
    if (channel) channel.onmessage = restore;
    window.addEventListener("focus", restore);
    void restore();
    window.addEventListener("storage", sync);
    return () => {
      active = false;
      channel?.close();
      historyChannel.current = null;
      window.removeEventListener("focus", restore);
      window.removeEventListener("storage", sync);
    };
  }, [owner, historyVersion]);
  function notifyTabs() {
    try {
      localStorage.setItem("twiggy:session-change", crypto.randomUUID());
    } catch {
      /* Storage disabled */
    }
  }
  function profileSaved(
    saved: OrderingProfile,
    savedAvatar: AvatarPreference,
  ) {
    setProfile(saved);
    setAvatar(savedAvatar);
    updateCachedSessionProfile(saved, savedAvatar);
    setFeedback({ message: "Preferences saved", time: Date.now() });
    notifyTabs();
  }
  const searchInputRef = useRef<HTMLInputElement>(null);

  const clearClientSession = useCallback(
    (resetCart: () => void, notice = "") => {
      clearClientCache();
      resetCart();
      setFeedback(undefined);
      setUser(null);
      setProfile(null);
      setAvatar(null);
      setConversationId("");
      setSessions([]);
      selection.current++;
      setActiveMessages([]);
      setSidebarOpen(false);
      setSearchOpen(false);
      setAuthNotice(notice);
      setAuthStatus("signed_out");
    },
    [],
  );

  const resetCartRef = useRef<() => void>(() => undefined);
  const handleUnauthorized = useCallback(() => {
    clearClientSession(
      resetCartRef.current,
      "Your session expired. Sign in again to continue.",
    );
  }, [clearClientSession]);

  const cartPanel = useCartPanel(
    authStatus === "signed_in" && Boolean(user),
    conversationId,
    handleUnauthorized,
  );
  useEffect(() => {
    resetCartRef.current = cartPanel.reset;
  }, [cartPanel.reset]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const oauthError = params.get("auth_error");
    if (oauthError) {
      params.delete("auth_error");
      const query = params.toString();
      const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
    }

    async function hydrateSession() {
      try {
        const data = await fetchSessionCached();
        if (cancelled) return;
        if (data.authenticated && data.user) {
          setUser(data.user);
          setProfile(data.profile ?? null);
          setAvatar(
            data.avatar ?? {
              avatarId: defaultAvatarId(data.user.id),
              useOauthAvatar: true,
            },
          );
          setConversationId((prev) => prev || crypto.randomUUID());
          setAuthNotice("");
          setAuthStatus("signed_in");
        } else {
          clearClientCache();
          setUser(null);
          setProfile(null);
          setAvatar(null);
          setConversationId("");
          setSessions([]);
          setAuthNotice(
            oauthError
              ? "Social sign-in could not be completed. Please try again."
              : "",
          );
          setAuthStatus("signed_out");
        }
      } catch {
        if (cancelled) return;
        if (!initialUser) {
          setAuthNotice(
            oauthError
              ? "Social sign-in could not be completed. Please try again."
              : "",
          );
          setAuthStatus("signed_out");
        }
      }
    }

    void hydrateSession();
    return () => {
      cancelled = true;
    };
  }, [initialUser]);

  const startNewChat = useCallback(() => {
    const id = crypto.randomUUID();
    selection.current++;
    setActiveMessages([]);
    setConversationId(id);
    setSearchOpen(false);
    setSearchQuery("");
    setFocusSignal((prev) => prev + 1);
  }, []);

  const clearPrefill = useCallback(() => {
    setPrefillRequest(null);
  }, []);

  async function selectChat(id: string) {
    const version = ++selection.current;
    setSearchOpen(false);
    if (window.innerWidth < 860) setSidebarOpen(false);
    try {
      const messages = await readChat(id);
      if (version !== selection.current) return;
      setActiveMessages(messages);
      setConversationId(id);
      setChatVersion((n) => n + 1);
    } catch {
      if (version === selection.current)
        setFeedback({ message: "Couldn’t open this chat.", time: version });
    }
  }
  const [chatVersion, setChatVersion] = useState(0);
  async function changeChat(item: ChatSession, remove: boolean) {
    let title: string | undefined;
    if (remove) {
      if (
        !window.confirm(
          "Delete “" +
            item.title +
            "” and all its messages? This cannot be undone.",
        )
      )
        return;
    } else {
      title = window.prompt("Rename chat", item.title)?.trim();
      if (!title || title === item.title) return;
      if (title.length > 100) {
        setFeedback({
          message: "Use a title of up to 100 characters.",
          time: Date.now(),
        });
        return;
      }
    }
    try {
      await editChat(item.id, title);
      if (remove && item.id === conversationId) startNewChat();
      historyChanged();
      setFeedback({
        message: remove ? "Chat deleted" : "Chat renamed",
        time: Date.now(),
      });
    } catch {
      setFeedback({
        message: "Couldn’t update the chat. Try again.",
        time: Date.now(),
      });
    }
  }

  function handleAuthenticated(
    signedInUser: AuthUser,
    loadedProfile: OrderingProfile | null,
    loadedAvatar?: AvatarPreference,
  ) {
    const id = crypto.randomUUID();
    const resolvedAvatar = loadedAvatar ?? {
      avatarId: defaultAvatarId(signedInUser.id),
      useOauthAvatar: true,
    };
    setCachedSession({
      authenticated: true,
      user: signedInUser,
      profile: loadedProfile,
      avatar: resolvedAvatar,
    });
    notifyTabs();
    setUser(signedInUser);
    setProfile(loadedProfile);
    setAvatar(resolvedAvatar);
    setConversationId(id);
    setSessions([]);
    selection.current++;
    setActiveMessages([]);
    setSidebarOpen(false);
    setAuthNotice("");
    setAuthStatus("signed_in");
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    clearClientSession(cartPanel.reset);
    notifyTabs();
  }

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (authStatus !== "signed_in" || !profile) return;
        event.preventDefault();
        event.stopPropagation();
        setSearchOpen((prev) => !prev);
      } else if (event.key === "Escape") {
        setChatMenu(null);
        setSearchOpen(false);
        if (window.innerWidth < 860) setSidebarOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [authStatus, profile]);

  useEffect(() => {
    if (!chatMenu) return;
    function closeMenu(event: Event) {
      if (
        event instanceof PointerEvent &&
        chatMenuRef.current?.contains(event.target as Node)
      ) {
        return;
      }
      setChatMenu(null);
    }
    window.addEventListener("pointerdown", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
    };
  }, [chatMenu]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((item) => item.title.toLowerCase().includes(q));
  }, [sessions, searchQuery]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return PROMPT_TEMPLATES;
    return PROMPT_TEMPLATES.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.prompt.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  if (authStatus === "loading") {
    return (
      <main className="app-shell">
        <div className="floating-top-right">
          <ThemeToggle />
        </div>
        <div className="center-stage auth-loading" role="status">
          <GenieMark size={30} className="is-thinking" />
          <span className="sr-only">Checking session…</span>
        </div>
      </main>
    );
  }

  if (authStatus !== "signed_in" || !user) {
    return (
      <main className="app-shell">
        <div className="floating-top-right">
          <ThemeToggle />
        </div>
        <AuthScreen
          onAuthenticated={handleAuthenticated}
          initialNotice={authNotice}
        />
      </main>
    );
  }

  if (!profile) {
    const activeAvatar: AvatarPreference = avatar ?? {
      avatarId: defaultAvatarId(user.id),
      useOauthAvatar: true,
    };
    return (
      <main className="app-shell">
        <div className="floating-top-right topbar-right">
          <ThemeToggle />
          <button
            type="button"
            className="quiet-pill-btn"
            onClick={() => void handleSignOut()}
          >
            <LogOutIcon size={14} />
            <span>Sign out</span>
          </button>
        </div>
        <ProfileForm
          user={user}
          initialProfile={null}
          initialAvatar={activeAvatar}
          mode="onboarding"
          onSaved={profileSaved}
          onUnauthorized={handleUnauthorized}
        />
      </main>
    );
  }

  const activeAvatar: AvatarPreference = avatar ?? {
    avatarId: defaultAvatarId(user.id),
    useOauthAvatar: true,
  };
  const activeSession = sessions.find((item) => item.id === conversationId);

  return (
    <main className={`app-shell${sidebarOpen ? " has-sidebar" : ""}`}>
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <aside
        className={`sidebar${sidebarOpen ? " is-open" : ""}`}
        aria-label="Chat history and profile"
        aria-hidden={!sidebarOpen}
      >
        <div className="sidebar-head">
          <div className="sidebar-brand">
            <GenieMark size={20} />
            <span>Twiggy Genie</span>
          </div>
          <button
            type="button"
            className="icon-ghost-btn"
            aria-label="Close sidebar"
            onClick={() => setSidebarOpen(false)}
          >
            <SidebarIcon size={17} />
          </button>
        </div>

        <button
          type="button"
          className="new-chat-sidebar-btn"
          onClick={() => {
            startNewChat();
            if (window.innerWidth < 860) setSidebarOpen(false);
          }}
        >
          <PlusIcon size={15} />
          <span>New chat</span>
        </button>

        <div className="sidebar-list">
          <p className="sidebar-section-label">Recent chats</p>
          {sessions.length === 0 ? (
            <p className="sidebar-empty">
              Your conversations will appear here.
            </p>
          ) : (
            sessions.map((item) => (
              <div
                className="history-row"
                key={item.id}
                onContextMenu={(event) => {
                  event.preventDefault();
                  const x = Math.min(event.clientX, window.innerWidth - 156);
                  const y = Math.min(event.clientY, window.innerHeight - 52);
                  setChatMenu({
                    item,
                    x: Math.max(8, x),
                    y: Math.max(8, y),
                  });
                }}
              >
                <button
                  type="button"
                  className={`sidebar-chat-item${item.id === conversationId ? " is-active" : ""}`}
                  onClick={() => {
                    setChatMenu(null);
                    void selectChat(item.id);
                    if (window.innerWidth < 860) setSidebarOpen(false);
                  }}
                >
                  <MessageIcon size={13} />
                  <span>{item.title}</span>
                </button>
                <button
                  type="button"
                  className="history-action history-edit-btn"
                  title="Rename chat"
                  aria-label={"Rename " + item.title}
                  onClick={(event) => {
                    event.stopPropagation();
                    setChatMenu(null);
                    void changeChat(item, false);
                  }}
                >
                  <EditIcon size={13} />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="sidebar-foot">
          <Link
            href="/settings"
            className="sidebar-profile-card"
            aria-label="Open settings"
          >
            <div className="profile-avatar" aria-hidden="true">
              <UserAvatar user={user} avatar={activeAvatar} size={32} />
            </div>
            <div className="profile-meta">
              <span className="profile-title" title={user?.email ?? undefined}>
                {user?.email || "My profile"}
              </span>
              <span className="profile-sub">
                {profile.city} · {dietLabel(profile.diet)} · ₹{profile.budget}
                {profile.allergens.length > 0
                  ? ` · ${profile.allergens.length} excl.`
                  : ""}
              </span>
            </div>
            <SlidersIcon size={14} className="profile-edit-icon" />
          </Link>

          <Link href="/orders" className="sidebar-signout-btn">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M5 3h14v18l-4-2-3 2-3-2-4 2zM8 8h8M8 13h6" />
            </svg>
            <span>View orders</span>
          </Link>
          <button
            type="button"
            className="sidebar-signout-btn"
            onClick={() => void handleSignOut()}
          >
            <LogOutIcon size={14} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      <div className="main-pane">
        <header className="floating-topbar">
          <div className="topbar-left">
            {!sidebarOpen && (
              <>
                <button
                  type="button"
                  className="brand-icon-btn"
                  aria-label="Twiggy Genie new chat"
                  title="New chat"
                  onClick={startNewChat}
                >
                  <GenieMark size={22} />
                </button>
                <div
                  className="floating-pill-nav"
                  role="toolbar"
                  aria-label="Chat controls"
                >
                  <button
                    type="button"
                    className="pill-nav-btn"
                    aria-label="Toggle chat sidebar"
                    title="Sidebar"
                    onClick={() => setSidebarOpen(true)}
                  >
                    <SidebarIcon size={16} />
                  </button>
                  <button
                    type="button"
                    className="pill-nav-btn search-shortcut-btn"
                    aria-label="Search chats and templates (Ctrl+K)"
                    title="Search (Ctrl+K)"
                    onClick={() => setSearchOpen(true)}
                  >
                    <SearchIcon size={15} />
                    <span className="shortcut-kbd">Ctrl K</span>
                  </button>
                  <button
                    type="button"
                    className="pill-nav-btn"
                    aria-label="New chat"
                    title="New chat"
                    onClick={startNewChat}
                  >
                    <PlusCircleIcon size={16} />
                  </button>
                </div>
              </>
            )}
          </div>

          {activeSession && (
            <div className="topbar-center" title={activeSession.title}>
              {activeSession.title}
            </div>
          )}

          <div className="topbar-right">
            <button
              type="button"
              className="quiet-pill-btn cart-chip"
              onClick={cartPanel.refresh}
            >
              Cart
              {cartPanel.cart?.items.length
                ? ` · ₹${cartPanel.cart.total}`
                : ""}
            </button>
            <Link
              href="/settings"
              className="profile-chip-btn profile-chip-with-avatar"
              aria-label="Open settings"
            >
              <UserAvatar user={user} avatar={activeAvatar} size={22} />
              <span>{profile.city}</span>
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <span>{dietLabel(profile.diet)}</span>
            </Link>
            <ThemeToggle />
            <button
              type="button"
              className="icon-pill-btn"
              aria-label="Sign out"
              title="Sign out"
              onClick={() => void handleSignOut()}
            >
              <LogOutIcon size={15} />
            </button>
          </div>
        </header>

        <Conversation
          key={conversationId + ":" + chatVersion}
          conversationId={conversationId}
          initialMessages={activeMessages}
          onComplete={historyChanged}
          onCartMutated={(placed) => {
            if (placed) invalidateCachedOrders();
            cartPanel.sync();
          }}
          focusSignal={focusSignal}
          prefillRequest={prefillRequest}
          onPrefillApplied={clearPrefill}
          quota={quota}
          onQuota={receiveQuota}
          cooldownSeconds={cooldown?.seconds ?? 0}
          onAddToCart={cartPanel.add}
        />
      </div>

      {feedback && <Toast key={feedback.time} message={feedback.message} />}
      <CartPanel panel={cartPanel} />

      {chatMenu && (
        <div
          ref={chatMenuRef}
          className="chat-context-menu"
          role="menu"
          aria-label={`Actions for ${chatMenu.item.title}`}
          style={{ left: chatMenu.x, top: chatMenu.y }}
        >
          <button
            type="button"
            className="chat-context-item is-danger"
            role="menuitem"
            onClick={() => {
              const target = chatMenu.item;
              setChatMenu(null);
              void changeChat(target, true);
            }}
          >
            <CloseIcon size={13} />
            <span>Remove</span>
          </button>
        </div>
      )}

      {searchOpen && (
        <div
          className="modal-backdrop search-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Search chats and prompt templates"
          onClick={(event) => {
            if (event.target === event.currentTarget) setSearchOpen(false);
          }}
        >
          <div className="palette-card">
            <div className="palette-input-row">
              <SearchIcon size={16} className="palette-icon" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && filteredSessions.length > 0) {
                    const first = filteredSessions[0];
                    void selectChat(first.id);
                    setSearchOpen(false);
                    setSearchQuery("");
                  }
                }}
                placeholder="Search chats or prompt templates…"
                aria-label="Search chats or prompt templates"
              />
              <kbd className="palette-esc">Esc</kbd>
              <button
                type="button"
                className="icon-ghost-btn"
                aria-label="Close search"
                onClick={() => setSearchOpen(false)}
              >
                <CloseIcon size={15} />
              </button>
            </div>
            <div className="palette-results">
              <button
                type="button"
                className="palette-item"
                onClick={startNewChat}
              >
                <PlusIcon size={14} />
                <span>Start a new chat</span>
              </button>

              {filteredSessions.length > 0 && (
                <>
                  <p className="palette-group-label">Recent chats</p>
                  {filteredSessions.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="palette-item"
                      onClick={() => {
                        void selectChat(item.id);
                        setSearchOpen(false);
                        setSearchQuery("");
                      }}
                    >
                      <MessageIcon size={14} />
                      <span>{item.title}</span>
                    </button>
                  ))}
                </>
              )}

              {filteredTemplates.length > 0 && (
                <>
                  <p className="palette-group-label">Prompt templates</p>
                  {filteredTemplates.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      className="palette-item"
                      onClick={() => {
                        setPrefillRequest({
                          text: tpl.prompt,
                          seq: Date.now(),
                        });
                        setSearchOpen(false);
                        setSearchQuery("");
                      }}
                    >
                      <GenieMark size={13} />
                      <span>{tpl.label}</span>
                      <span className="palette-item-hint">{tpl.prompt}</span>
                    </button>
                  ))}
                </>
              )}

              {filteredSessions.length === 0 &&
                filteredTemplates.length === 0 && (
                  <p className="palette-empty">
                    No matching chats or templates.
                  </p>
                )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
