import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";

import { beginRequest } from "./press-feedback.js";

/**
 * Supabase Auth in the browser. The public URL and publishable key come from
 * the API at runtime, so one build works for every deployment.
 */
export type SessionState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "signed_out" }>
  | Readonly<{ kind: "signed_in"; email: string }>;

type AuthConfig = Readonly<{ supabaseUrl: string; supabasePublishableKey: string; captchaSiteKey?: string }>;

let config: Promise<AuthConfig | null> | undefined;
let client: Promise<SupabaseClient | null> | undefined;
let currentSession: Session | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function authConfig(): Promise<AuthConfig | null> {
  config ??= (async () => {
    const response = await fetch("/api/config");
    if (!response.ok) return null;
    return (await response.json() as { auth: AuthConfig | null }).auth;
  })().catch(() => null);
  return config;
}

/** The Cloudflare Turnstile site key, when this server asks for a captcha before sign-in. */
export async function captchaSiteKey(): Promise<string | undefined> {
  return (await authConfig())?.captchaSiteKey;
}

export function supabaseClient(): Promise<SupabaseClient | null> {
  client ??= (async () => {
    const auth = await authConfig();
    if (auth === null) return null;
    const supabase = createClient(auth.supabaseUrl, auth.supabasePublishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    currentSession = (await supabase.auth.getSession()).data.session;
    supabase.auth.onAuthStateChange((_event, session) => {
      currentSession = session;
      notify();
    });
    return supabase;
  })().catch(() => null);
  return client;
}

/** The current access token, if signed in. Synchronous for request helpers. */
export function currentAccessToken(): string | undefined {
  return currentSession?.access_token;
}

export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ kind: "loading" });
  useEffect(() => {
    let active = true;
    const update = (available: boolean) => {
      if (!active) return;
      if (!available) setState({ kind: "unavailable" });
      else if (currentSession === null) setState({ kind: "signed_out" });
      else setState({ kind: "signed_in", email: currentSession.user.email ?? "Signed in" });
    };
    void supabaseClient().then((supabase) => {
      update(supabase !== null);
      if (supabase !== null) listeners.add(listener);
    });
    const listener = () => update(true);
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, []);
  return state;
}

export async function sendSignInLink(email: string, returnPath: string, captchaToken?: string): Promise<void> {
  const supabase = await supabaseClient();
  if (supabase === null) throw new Error("Sign-in isn't available on this server.");
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: new URL(returnPath, window.location.origin).href,
      ...(captchaToken === undefined ? {} : { captchaToken }),
    },
  });
  if (error) throw new Error(error.message);
}

/** Signs in an account that was given a password, such as one made for a judge or a tester. */
export async function signInWithPassword(email: string, password: string, captchaToken?: string): Promise<void> {
  const supabase = await supabaseClient();
  if (supabase === null) throw new Error("Sign-in isn't available on this server.");
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
    ...(captchaToken === undefined ? {} : { options: { captchaToken } }),
  });
  if (error) throw new Error(error.message === "Invalid login credentials" ? "That email and password don't match." : error.message);
}

export async function signOut(): Promise<void> {
  const supabase = await supabaseClient();
  await supabase?.auth.signOut();
}

/** A failed API call; `fields` holds field-safe messages when the server sent them. */
export class ApiError extends Error {
  constructor(message: string, readonly fields: Readonly<Record<string, string>> = {}, /** The HTTP status, when the server answered. */ readonly status?: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** JSON request to the Animates API with the session token attached. */
export async function apiRequest<T>(path: string, init?: Readonly<{ method?: string; body?: unknown }>): Promise<T> {
  return send<T>(path, init?.method ?? "GET", init?.body === undefined ? undefined : { type: "application/json", body: JSON.stringify(init.body) });
}

/** A picture to the Animates API as the raw request body, with the session token attached. */
export async function apiUpload<T>(path: string, picture: Blob, method = "POST"): Promise<T> {
  return send<T>(path, method, { type: picture.type || "image/jpeg", body: picture });
}

async function send<T>(path: string, method: string, content?: Readonly<{ type: string; body: BodyInit }>): Promise<T> {
  // A button pressed just before a save shows it is working until the save ends (press-feedback.ts).
  const ended = beginRequest(method);
  try {
    const result = await sendNow<T>(path, method, content);
    ended?.(true);
    return result;
  } catch (failure) {
    ended?.(false);
    throw failure;
  }
}

async function sendNow<T>(path: string, method: string, content?: Readonly<{ type: string; body: BodyInit }>): Promise<T> {
  await supabaseClient();
  const token = currentAccessToken();
  const response = await fetch(path, {
    method,
    headers: {
      ...(content === undefined ? {} : { "content-type": content.type }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(content === undefined ? {} : { body: content.body }),
  });
  if (!response.ok) {
    let message = "Request failed.";
    let fields: Record<string, string> = {};
    try {
      const body = await response.json() as { message?: unknown; fields?: unknown };
      if (typeof body.message === "string") message = body.message;
      if (typeof body.fields === "object" && body.fields !== null) fields = body.fields as Record<string, string>;
    } catch {
      // Keep the generic message.
    }
    throw new ApiError(message, fields, response.status);
  }
  return response.json() as Promise<T>;
}
