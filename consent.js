// Vimbelo's consent page for Claude's connector (ADR 0081, step 2 of the accounts). Supabase Auth is
// the OAuth 2.1 server: when Claude asks to connect, Supabase sends the person here with
// ?authorization_id=…; the page signs them in with Google (PKCE, through Supabase), shows who asks
// and where it will return, and sends Allow or Deny. Supabase then answers with the address to go
// back to Claude with. No SDK and nothing from another site: plain fetch to the routes of Supabase
// Auth's oauth server (internal/api/api.go: GET /oauth/authorizations/{id}, POST …/{id}/consent).
// Every step is a function of what it is given (start), so tools/site-test runs it in Node; the
// sign-in itself is signin.js, shared with the page that deletes an account.

import { backFromGoogle, call, goToGoogle, hostOf, readKept, safeAddress, writeKept } from "./signin.js";

export { challengeFor, safeAddress } from "./signin.js";

/** An authorization id as Supabase makes them: kept to letters, digits, - and _ before it is used in a path. */
const AUTHORIZATION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Where the page keeps, for this tab only, what must survive the trip to Google and back. */
export const KEPT = "vimbelo-consent";

/**
 * Runs the page once. [env] is what it needs from the browser, so a test can stand in for it:
 * `href`, `framed` (opened inside another page), `storage` (get, set, remove, for this tab),
 * `fetch`, `navigate(address)`, `replaceAddress(address)` (without reloading), `render(view)`,
 * `random(bytes)` and `subtle` (Web Crypto). Never throws: a failure is shown as a view.
 */
export async function start(env) {
  // Inside another page, a click on Allow could be someone else's trick (clickjacking).
  if (env.framed) return env.render({ kind: "framed" });
  const url = new URL(env.href);
  const page = `${url.origin}${url.pathname}`;
  const kept = readKept(env.storage, KEPT);
  const authorizationId = url.searchParams.get("authorization_id") ?? kept.authorizationId ?? "";
  if (!AUTHORIZATION_ID.test(authorizationId)) return env.render({ kind: "missing" });
  if (authorizationId !== kept.authorizationId) {
    // A new request from Claude: nothing from an earlier one carries over.
    writeKept(env.storage, KEPT, { authorizationId });
  }

  // Back from Google: Supabase sends ?code=… (or ?error=…) to exchange with the verifier.
  const google = await backFromGoogle(env, url, KEPT, { authorizationId }, page);
  if (google.error) return env.render({ kind: "error", message: google.error });
  const token = google.token ?? readKept(env.storage, KEPT).token;
  if (!token) return showSignIn(env, authorizationId, page);

  let details;
  try {
    details = await call(env.fetch, "GET", `/auth/v1/oauth/authorizations/${authorizationId}`, token);
  } catch {
    return env.render({ kind: "error", message: "Vimbelo's server can't be reached. Try again." });
  }
  if (details.status === 401 || details.status === 403) {
    // The tab's sign-in has ended: sign in again.
    writeKept(env.storage, KEPT, { authorizationId });
    return showSignIn(env, authorizationId, page);
  }
  if (details.status === 404 || details.status === 400) return env.render({ kind: "gone" });
  if (details.status !== 200) return env.render({ kind: "error", message: "Vimbelo's server could not read the request." });
  // Consent given before, for the same things: Supabase answers with where to go at once.
  if (details.body.redirect_url !== undefined) return finish(env, details.body.redirect_url);

  const answer = async (action) => {
    let consent;
    try {
      consent = await call(env.fetch, "POST", `/auth/v1/oauth/authorizations/${authorizationId}/consent`, token, { action });
    } catch {
      return env.render({ kind: "error", message: "Vimbelo's server can't be reached. Try again." });
    }
    if (consent.status !== 200) return env.render({ kind: "gone" });
    return finish(env, consent.body.redirect_url);
  };
  return env.render({
    kind: "consent",
    client: String(details.body.client?.name ?? "").slice(0, 80) || "An app",
    returnsTo: hostOf(details.body.redirect_uri ?? ""),
    email: String(details.body.user?.email ?? "").slice(0, 120),
    allow: () => answer("approve"),
    deny: () => answer("deny"),
  });
}

/** The sign-in view; its button keeps a new verifier for this tab and goes to Google through Supabase. */
function showSignIn(env, authorizationId, page) {
  return env.render({ kind: "signIn", signIn: () => goToGoogle(env, KEPT, { authorizationId }, page) });
}

/** Leaves for [address], Supabase's way back to Claude, and forgets everything the tab kept. */
function finish(env, address) {
  env.storage.remove(KEPT);
  const safe = safeAddress(address);
  if (safe === null) return env.render({ kind: "error", message: "Vimbelo's server gave no address to go back to." });
  env.render({ kind: "leaving" });
  env.navigate(safe);
}

/** Shows [view] in the page's #consent element, with text only (never HTML from the server). */
export function renderInto(root, view) {
  root.replaceChildren();
  const text = (tag, content, className) => {
    const element = document.createElement(tag);
    element.textContent = content;
    if (className) element.className = className;
    root.append(element);
    return element;
  };
  const button = (label, onClick, className) => {
    const element = text("button", label, className);
    element.type = "button";
    element.addEventListener("click", () => {
      for (const b of root.querySelectorAll("button")) b.disabled = true;
      onClick();
    });
  };
  switch (view.kind) {
    case "signIn":
      text("p", "Sign in with the Google account you use in Vimbelo. Claude can then put the apps it makes in your Vimbelo.");
      button("Sign in with Google", view.signIn, "primary");
      break;
    case "consent":
      text("p", `${view.client} wants to connect to your Vimbelo${view.email ? ` (${view.email})` : ""}.`, "lead");
      if (view.returnsTo) text("p", `It will go back to ${view.returnsTo}.`, "note");
      text("p", "It will be able to make apps for your phone, and read and change the apps you keep for Claude. You can disconnect it at any time in Claude's settings.");
      button("Allow", view.allow, "primary");
      button("Deny", view.deny, "secondary");
      break;
    case "leaving":
      text("p", "Going back…");
      break;
    case "gone":
      text("p", "This request has expired or was already answered. Start again from Claude.");
      break;
    case "missing":
      text("p", "This page is opened by Claude when it connects to Vimbelo. Start from Claude: Settings › Connectors.");
      break;
    case "framed":
      text("p", "For your safety, this page does not open inside another page.");
      break;
    default:
      text("p", view.message ?? "Something went wrong. Start again from Claude.", "error");
  }
}

// In the browser (not in the tests): run with the real things.
if (typeof document !== "undefined" && document.getElementById("consent")) {
  const root = document.getElementById("consent");
  start({
    href: location.href,
    framed: window.top !== window.self,
    storage: {
      get: (key) => sessionStorage.getItem(key),
      set: (key, value) => sessionStorage.setItem(key, value),
      remove: (key) => sessionStorage.removeItem(key),
    },
    fetch: (url, init) => fetch(url, init),
    navigate: (address) => location.assign(address),
    replaceAddress: (address) => history.replaceState(null, "", address),
    render: (view) => renderInto(root, view),
    random: (bytes) => crypto.getRandomValues(bytes),
    subtle: crypto.subtle,
  });
}
