/**
 * Whether an unknown GET should get the web app's page. API paths and
 * `/.well-known/` (where clients look for OAuth discovery) must get a JSON 404
 * instead, so a client never mistakes the page's HTML for a discovery document.
 */
export function servesWebApp(method: string, url: string): boolean {
  return method === "GET" && !url.startsWith("/api/") && !url.startsWith("/.well-known/");
}
