/// <reference types="@cloudflare/workers-types" />
/**
 * Cloudflare Access check for admin endpoints. Fails closed: without ACCESS_TEAM_DOMAIN + ACCESS_AUD, or without a
 * valid Access JWT (RS256, signed by the team's keys, our AUD, not expired), the request is refused. So a missing or
 * misconfigured Access app, or a preview URL that Access does not cover, never exposes the list.
 */
export interface AccessEnv { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let certs: { at: number; keys: JsonWebKey[] } | undefined;

export async function accessEmail(request: Request, env: AccessEnv): Promise<string | null> {
  const team = env.ACCESS_TEAM_DOMAIN?.replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!team || !env.ACCESS_AUD) return null;
  const jwt = request.headers.get("cf-access-jwt-assertion");
  if (!jwt) return null;
  const [h, p, sig] = jwt.split(".");
  if (!h || !p || !sig) return null;
  const header = JSON.parse(new TextDecoder().decode(b64url(h))) as { kid?: string; alg?: string };
  if (header.alg !== "RS256") return null;
  if (!certs || Date.now() - certs.at > 3600_000) {
    const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!r.ok) return null;
    certs = { at: Date.now(), keys: ((await r.json()) as { keys: JsonWebKey[] }).keys };
  }
  const jwk = certs.keys.find((k) => (k as JsonWebKey & { kid?: string }).kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;
  const claims = JSON.parse(new TextDecoder().decode(b64url(p))) as { aud?: string | string[]; exp?: number; email?: string; iss?: string };
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(env.ACCESS_AUD)) return null;
  if (!claims.exp || claims.exp * 1000 < Date.now()) return null;
  if (claims.iss && claims.iss !== `https://${team}`) return null;
  return claims.email ?? null;
}
