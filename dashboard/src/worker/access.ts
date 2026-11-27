/**
 * Verifies the Cloudflare Access token. Access guards the owner's paths at the edge
 * (/login, /api/ask, /api/questions, /api/mac); this is the second lock, so a
 * misconfigured Access policy never exposes them. The rest of the dashboard is public.
 */

export interface AccessClaims {
  aud: string | string[];
  iss: string;
  exp: number;
  nbf?: number;
  /** Set for a person who signed in. */
  email?: string;
  /** Set for a service token (the Mac bridge): its client id. */
  common_name?: string;
}

interface Jwk extends JsonWebKey {
  kid: string;
}

const KEY_TTL_MS = 3600 * 1000;
let keyCache: { domain: string; at: number; keys: Map<string, CryptoKey> } | null = null;

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64urlJson<T>(s: string): T {
  return JSON.parse(new TextDecoder().decode(b64urlBytes(s))) as T;
}

async function signingKeys(teamDomain: string, refresh: boolean): Promise<Map<string, CryptoKey>> {
  if (!refresh && keyCache && keyCache.domain === teamDomain && Date.now() - keyCache.at < KEY_TTL_MS) {
    return keyCache.keys;
  }
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  const map = new Map<string, CryptoKey>();
  for (const jwk of keys) {
    map.set(jwk.kid, await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  keyCache = { domain: teamDomain, at: Date.now(), keys: map };
  return map;
}

export type Role = "owner" | "viewer";

/** The owner if the verified email matches OWNER_EMAIL (case-insensitive), else a public viewer. */
export function roleFor(email: string | undefined, owner: string): Role {
  const e = (email ?? "").trim().toLowerCase();
  return e && e === owner.trim().toLowerCase() ? "owner" : "viewer";
}

/**
 * The Access token of a request: the header Access adds on the paths it guards, else the
 * CF_Authorization cookie it sets at sign-in, so the owner is recognised on public paths too.
 */
export function accessToken(req: Request): string | null {
  const header = req.headers.get("Cf-Access-Jwt-Assertion");
  if (header) return header;
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(req.headers.get("Cookie") ?? "");
  return m?.[1] ?? null;
}

/** Checks the claims of an already signature-verified token. Pure, for tests. */
export function claimsValid(c: AccessClaims, teamDomain: string, aud: string, nowSec: number): boolean {
  const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
  return (
    auds.includes(aud) &&
    c.iss === `https://${teamDomain}` &&
    typeof c.exp === "number" && c.exp > nowSec &&
    (c.nbf === undefined || c.nbf <= nowSec + 60)
  );
}

/** The verified claims, or null if the token is missing, forged, expired or for another app. */
export async function verifyAccess(token: string | null, teamDomain: string, aud: string): Promise<AccessClaims | null> {
  if (!token || !teamDomain || !aud) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = b64urlJson<{ alg: string; kid: string }>(h);
    if (header.alg !== "RS256") return null;
    let key = (await signingKeys(teamDomain, false)).get(header.kid);
    if (!key) key = (await signingKeys(teamDomain, true)).get(header.kid); // keys rotate
    if (!key) return null;
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const claims = b64urlJson<AccessClaims>(p);
    return claimsValid(claims, teamDomain, aud, Date.now() / 1000) ? claims : null;
  } catch {
    return null;
  }
}

/** SHA-256 hex digest, used to compare the Mac's bearer token with the stored hash. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two equal-length hex strings. */
export function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
