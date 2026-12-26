"use client";

import { searchTrace } from "../backend/contracts/search";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, getToolName, isToolUIPart } from "ai";
import { useState, type FormEvent } from "react";

const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const allergens = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
];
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

function Conversation({
  token,
  conversationId,
}: {
  token: string;
  conversationId: string;
}) {
  const [draft, setDraft] = useState("");
  const { messages, sendMessage, status, stop, error } = useChat({ transport });
  const busy = status === "submitted" || status === "streaming";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    void sendMessage(
      { text },
      {
        headers: { Authorization: `Bearer ${token}` },
        body: { conversationId },
      },
    ).catch(() => undefined);
  }

  return (
    <section className="conversation" aria-label="Genie chat">
      <div
        className="transcript"
        role="log"
        aria-label="Conversation"
        aria-live="polite"
        aria-busy={busy}
      >
        {messages.length === 0 && (
          <p className="empty">What are you in the mood for?</p>
        )}
        {messages.map((message) => (
          <article className={`message ${message.role}`} key={message.id}>
            <strong>{message.role === "user" ? "You" : "Genie"}</strong>
            {message.parts.map((part, index) => {
              if (part.type === "text") return <p key={index}>{part.text}</p>;
              if (!isToolUIPart(part)) return null;
              const toolName = getToolName(part);
              const label = toolName.replaceAll("_", " ");
              const returnedError =
                part.state === "output-available" &&
                typeof part.output === "object" &&
                part.output !== null &&
                "isError" in part.output &&
                part.output.isError === true;
              const failed = part.state === "output-error" || returnedError;
              return (
                <details className="tool-activity" key={part.toolCallId}>
                  <summary>
                    {label} ·{" "}
                    {failed
                      ? "failed"
                      : part.state === "output-available"
                        ? "complete"
                        : "running"}
                  </summary>
                  {part.state === "output-available" && !failed && (
                    <pre>
                      {JSON.stringify(
                        toolName === "search_restaurants"
                          ? {
                              filters: searchTrace(part.input),
                              results: part.output,
                            }
                          : part.output,
                        null,
                        2,
                      )}
                    </pre>
                  )}
                  {failed && <p>Tool request failed.</p>}
                </details>
              );
            })}
          </article>
        ))}
        {status === "submitted" && <p role="status">Connecting to Genie…</p>}
        {error && (
          <p role="alert">
            Genie could not respond. Try again, or sign in again if your session
            expired.
          </p>
        )}
      </div>
      <form className="composer" onSubmit={submit}>
        <label className="sr-only" htmlFor="prompt">
          Message Genie
        </label>
        <input
          id="prompt"
          value={draft}
          maxLength={4_000}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask for a dish or a menu"
        />
        {busy ? (
          <button type="button" onClick={() => void stop()}>
            Stop
          </button>
        ) : (
          <button disabled={!draft.trim()} type="submit">
            Send
          </button>
        )}
      </form>
    </section>
  );
}

export function Genie() {
  const [token, setToken] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState("");
  const [needsProfile, setNeedsProfile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setNotice("");
    setBusy(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.get("email"),
          password: form.get("password"),
        }),
      });
      if (!response.ok)
        throw new Error(
          response.status === 401
            ? "Check your email and password."
            : "Sign-in unavailable. Try again.",
        );
      const { token: bearer } = await response.json();
      const profile = await fetch("/api/profile", {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      if (!profile.ok)
        throw new Error("Could not load your ordering profile. Try again.");
      setNeedsProfile(!(await profile.json()).profile);
      setConversationId(crypto.randomUUID());
      setToken(bearer);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Sign-in unavailable.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setNotice("");
    setBusy(true);
    try {
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          city: form.get("city"),
          diet: form.get("diet"),
          budget: Number(form.get("budget")),
          allergens: form.getAll("allergen"),
          address: null,
        }),
      });
      if (!response.ok)
        throw new Error(
          "Could not save your profile. Check the form or sign in again.",
        );
      setNeedsProfile(false);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Could not save your profile.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="workspace">
      <header className="topbar">
        <div>
          <h1>Twiggy Genie</h1>
          <p>Find a dish or explore a menu.</p>
        </div>
        {token && !needsProfile && (
          <button
            className="quiet"
            onClick={() => setConversationId(crypto.randomUUID())}
          >
            New chat
          </button>
        )}
        {token && (
          <button
            className="quiet"
            onClick={() => {
              setToken(null);
              setConversationId("");
              setNotice("");
            }}
          >
            Sign out
          </button>
        )}
      </header>
      {!token ? (
        <form className="panel" onSubmit={signIn}>
          <h2>Sign in</h2>
          <label>
            Email{" "}
            <input type="email" name="email" autoComplete="username" required />
          </label>
          <label>
            Password{" "}
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
            />
          </label>
          {notice && <p role="alert">{notice}</p>}
          <button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      ) : needsProfile ? (
        <form className="panel" onSubmit={saveProfile}>
          <h2>Ordering profile</h2>
          <label>
            City{" "}
            <select name="city">
              {cities.map((city) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          </label>
          <label>
            Diet{" "}
            <select name="diet">
              <option value="nonveg">Non-vegetarian</option>
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
            </select>
          </label>
          <label>
            Default budget (₹){" "}
            <input
              name="budget"
              type="number"
              min={0}
              defaultValue={500}
              required
            />
          </label>
          <fieldset>
            <legend>Exclude listed allergens</legend>
            <div className="allergens">
              {allergens.map((tag) => (
                <label key={tag}>
                  <input type="checkbox" name="allergen" value={tag} />
                  {tag.replaceAll("_", " ")}
                </label>
              ))}
            </div>
          </fieldset>
          {notice && <p role="alert">{notice}</p>}
          <button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Start chatting"}
          </button>
        </form>
      ) : (
        <Conversation
          key={conversationId}
          conversationId={conversationId}
          token={token}
        />
      )}
    </main>
  );
}
