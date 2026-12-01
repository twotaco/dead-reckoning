import { useEffect, useRef } from "react";

/**
 * Cloudflare Turnstile, the bot check Supabase Auth asks for before it signs
 * anyone in or emails a sign-in link. The widget gives a single-use token.
 */
type TurnstileApi = Readonly<{
  render(container: HTMLElement, options: Readonly<{
    sitekey: string;
    callback(token: string): void;
    "expired-callback"(): void;
    "error-callback"(): void;
    theme?: "auto" | "light" | "dark";
  }>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}>;

declare global {
  interface Window { turnstile?: TurnstileApi }
}

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile !== undefined) {
      resolve(window.turnstile);
      return;
    }
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => window.turnstile === undefined ? reject(new Error("Turnstile didn't load.")) : resolve(window.turnstile);
    script.onerror = () => reject(new Error("Turnstile didn't load."));
    document.head.appendChild(script);
  }).catch((failure: unknown) => {
    loading = undefined;
    throw failure;
  });
  return loading;
}

/**
 * Shows the check and reports its token, or undefined when the token expires
 * or the check fails. Change `resetKey` to get a fresh token after one is used.
 */
export function Turnstile({ siteKey, onToken, onError, resetKey }: Readonly<{
  siteKey: string;
  onToken(token: string | undefined): void;
  onError(message: string): void;
  resetKey: number;
}>) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string | undefined>(undefined);
  const callbacks = useRef({ onToken, onError });
  callbacks.current = { onToken, onError };

  useEffect(() => {
    let active = true;
    void loadTurnstile().then((turnstile) => {
      if (!active || container.current === null) return;
      widget.current = turnstile.render(container.current, {
        sitekey: siteKey,
        theme: "auto",
        callback: (token) => callbacks.current.onToken(token),
        "expired-callback": () => callbacks.current.onToken(undefined),
        "error-callback": () => {
          callbacks.current.onToken(undefined);
          callbacks.current.onError("The bot check didn't work. Reload the page and try again.");
        },
      });
    }).catch(() => {
      if (active) callbacks.current.onError("The bot check couldn't load. Check your connection and reload the page.");
    });
    return () => {
      active = false;
      if (widget.current !== undefined) window.turnstile?.remove(widget.current);
      widget.current = undefined;
    };
  }, [siteKey]);

  useEffect(() => {
    if (resetKey === 0 || widget.current === undefined) return;
    callbacks.current.onToken(undefined);
    window.turnstile?.reset(widget.current);
  }, [resetKey]);

  return <div className="pp-captcha" ref={container} />;
}
