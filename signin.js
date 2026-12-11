// What the site's pages share (ADR 0081, 0086): signing in with Google through Supabase Auth (PKCE,
// no SDK), calling Supabase with the person's token, and what a tab keeps across the trip to
// Google and back. Every function takes what it needs, so tools/site-test runs them in Node.

import { SUPABASE_KEY, SUPABASE_URL } from "./config.js";

/** [bytes] as base64url without padding. */
export function base64url(bytes) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A new PKCE code verifier: 32 random bytes as base64url (43 characters). */
export function newVerifier(random) {
  return base64url(random(new Uint8Array(32)));
}

/** The S256 challenge for [verifier]: base64url of its SHA-256. */
export async function challengeFor(verifier, subtle) {
  return base64url(new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/** [address] if it is an https address to go to, else null: never a javascript: or data: one. */
export function safeAddress(address) {
  try {
    const url = new URL(address);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The host [address] goes to; "" if it is not an address. */
export function hostOf(address) {
  try {
    return new URL(address).host;
  } catch {
    return "";
  }
}

/** One call to Supabase at [path]: its status, and its JSON body ({} when there is none). Throws without an answer. */
export async function call(fetchFn, method, path, token, body) {
  const headers = { apikey: SUPABASE_KEY, Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetchFn(`${SUPABASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed = {};
  try {
    const value = await response.json();
    if (value !== null && typeof value === "object") parsed = value;
  } catch {
    // Not JSON, or nothing: the status says enough.
  }
  return { status: response.status, body: parsed };
}

/** The access token for a sign-in's [code] and its [verifier], or null. */
export async function exchange(fetchFn, code, verifier) {
  try {
    const response = await call(fetchFn, "POST", "/auth/v1/token?grant_type=pkce", null, { auth_code: code, code_verifier: verifier });
    const token = response.status === 200 ? response.body.access_token : null;
    return typeof token === "string" && token.length > 0 && token.length < 8192 ? token : null;
  } catch {
    return null;
  }
}

/** What the tab kept under [key] (the page's own name), or {}. */
export function readKept(storage, key) {
  try {
    const value = JSON.parse(storage.get(key) ?? "{}");
    return value !== null && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** Keeps [value] for this tab under [key]. */
export function writeKept(storage, key, value) {
  storage.set(key, JSON.stringify(value));
}

/**
 * Starts a sign-in with Google: keeps a new verifier with [kept] under [key], then goes to Supabase
 * Auth, which sends the browser back to [page] with ?code=… (or ?error=…).
 */
export async function goToGoogle(env, key, kept, page) {
  const verifier = newVerifier(env.random);
  writeKept(env.storage, key, { ...kept, verifier });
  const params = new URLSearchParams({
    provider: "google",
    redirect_to: page,
    code_challenge: await challengeFor(verifier, env.subtle),
    code_challenge_method: "s256",
  });
  env.navigate(`${SUPABASE_URL}/auth/v1/authorize?${params}`);
}

/**
 * Back from Google, if the address says so: {back: false} when it does not; else {back: true} with
 * the token, or the error to show. The code leaves the address at once ([env].replaceAddress), and
 * the token is kept under [key] with [kept].
 */
export async function backFromGoogle(env, url, key, kept, page) {
  const code = url.searchParams.get("code");
  const refused = url.searchParams.get("error_description") ?? url.searchParams.get("error");
  if (code === null && refused === null) return { back: false };
  env.replaceAddress(page);
  if (refused !== null) return { back: true, error: refused.slice(0, 200) };
  const verifier = readKept(env.storage, key).verifier;
  if (!verifier) return { back: true, error: "The sign-in was started in another tab. Start again." };
  const token = await exchange(env.fetch, code, verifier);
  writeKept(env.storage, key, { ...kept, token: token ?? undefined });
  return token ? { back: true, token } : { back: true, error: "Google's sign-in could not be completed. Try again." };
}
