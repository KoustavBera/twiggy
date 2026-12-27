import type { AvatarPreference } from "../backend/contracts/avatar";
import type { orderHistorySchema } from "../backend/contracts/order";
import type { OrderingProfile } from "../backend/contracts/profile";
import type { AuthUser } from "./auth-screen";
import type { ChatSession } from "./chat-history";

export type CachedSession = {
  authenticated: boolean;
  user?: AuthUser;
  profile?: OrderingProfile | null;
  avatar?: AvatarPreference;
};

type CachedOrders = ReturnType<typeof orderHistorySchema.parse>["orders"];

let cacheEpoch = 0;
let sessionCache: { data: CachedSession; updatedAt: number } | null = null;
let sessionInflight: { epoch: number; promise: Promise<CachedSession> } | null =
  null;
const ordersByUser = new Map<
  string,
  { orders: CachedOrders; updatedAt: number }
>();
const chatsByUser = new Map<
  string,
  { chats: ChatSession[]; updatedAt: number }
>();

export function getCachedSession(): CachedSession | null {
  return sessionCache?.data ?? null;
}

export function setCachedSession(data: CachedSession): void {
  const prevUserId = sessionCache?.data.authenticated
    ? sessionCache.data.user?.id
    : undefined;
  const nextUserId = data.authenticated ? data.user?.id : undefined;

  if (!nextUserId || (prevUserId && prevUserId !== nextUserId)) {
    ordersByUser.clear();
    chatsByUser.clear();
  }

  sessionCache = { data, updatedAt: Date.now() };
}

export function updateCachedSessionProfile(
  profile: OrderingProfile | null,
  avatar?: AvatarPreference,
): void {
  if (!sessionCache?.data.authenticated || !sessionCache.data.user) return;
  sessionCache = {
    data: {
      ...sessionCache.data,
      profile,
      ...(avatar ? { avatar } : {}),
    },
    updatedAt: Date.now(),
  };
}

export async function fetchSessionCached(): Promise<CachedSession> {
  if (sessionInflight && sessionInflight.epoch === cacheEpoch) {
    return sessionInflight.promise;
  }
  const epoch = cacheEpoch;
  const promise = (async () => {
    const response = await fetch("/api/auth/session", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error("session unavailable");
    }
    const data = (await response.json()) as CachedSession;
    if (epoch === cacheEpoch) {
      setCachedSession(data);
    }
    return data;
  })();

  sessionInflight = { epoch, promise };
  try {
    return await promise;
  } finally {
    if (sessionInflight?.promise === promise) {
      sessionInflight = null;
    }
  }
}

export function getCachedOrders(userId: string): CachedOrders | undefined {
  return ordersByUser.get(userId)?.orders;
}

export function setCachedOrders(userId: string, orders: CachedOrders): void {
  ordersByUser.set(userId, { orders, updatedAt: Date.now() });
}

export function invalidateCachedOrders(userId?: string): void {
  if (userId) {
    ordersByUser.delete(userId);
  } else {
    ordersByUser.clear();
  }
}

export function getCachedChats(userId: string): ChatSession[] | undefined {
  return chatsByUser.get(userId)?.chats;
}

export function setCachedChats(userId: string, chats: ChatSession[]): void {
  chatsByUser.set(userId, { chats, updatedAt: Date.now() });
}

export function invalidateCachedChats(userId?: string): void {
  if (userId) {
    chatsByUser.delete(userId);
  } else {
    chatsByUser.clear();
  }
}

export function clearClientCache(): void {
  cacheEpoch += 1;
  sessionCache = null;
  sessionInflight = null;
  ordersByUser.clear();
  chatsByUser.clear();
}
