// Delete my account on the web (decision 12 of 2026-12-11, ADR 0086), as Google Play asks beside the
// app's own button: the person signs in with Google (signin.js), sees which account it is, and
// confirms; the page then calls the same server route as the app, DELETE /functions/v1/mcp/account,
// which deletes the account, its apps kept for Claude and its sign-in. Nothing from another site, no
// inline script; it refuses to open inside another page. start is tested in tools/site-test.

import { backFromGoogle, call, goToGoogle, readKept } from "./signin.js";

/** Where this page keeps, for this tab only, what must survive the trip to Google and back. */
export const KEPT = "vimbelo-delete";

/**
 * Runs the page once, with what it needs from the browser in [env] (as consent.js's start: href,
 * framed, storage, fetch, navigate, replaceAddress, render, random, subtle). Never throws.
 */
export async function start(env) {
  if (env.framed) return env.render({ kind: "framed" });
  const url = new URL(env.href);
  const page = `${url.origin}${url.pathname}`;
  const google = await backFromGoogle(env, url, KEPT, {}, page);
  if (google.error) return env.render({ kind: "error", message: google.error });
  const token = google.token ?? readKept(env.storage, KEPT).token;
  const signIn = () => env.render({ kind: "signIn", signIn: () => goToGoogle(env, KEPT, {}, page) });
  if (!token) return signIn();

  let user;
  try {
    user = await call(env.fetch, "GET", "/auth/v1/user", token);
  } catch {
    return env.render({ kind: "error", message: "Vimbelo's server can't be reached. Try again." });
  }
  if (user.status === 401 || user.status === 403) {
    // Ended, or the account is gone already: sign in again to see.
    env.storage.remove(KEPT);
    return signIn();
  }
  if (user.status !== 200) return env.render({ kind: "error", message: "Vimbelo's server could not say who is signed in." });
  return env.render({
    kind: "confirm",
    email: String(user.body.email ?? "").slice(0, 120),
    remove: async () => {
      let answer;
      try {
        answer = await call(env.fetch, "DELETE", "/functions/v1/mcp/account", token);
      } catch {
        return env.render({ kind: "error", message: "Vimbelo's server can't be reached. Try again." });
      }
      if (answer.status !== 204 && answer.status !== 200) {
        return env.render({ kind: "error", message: "The account could not be deleted now. Try again in a while." });
      }
      env.storage.remove(KEPT);
      return env.render({ kind: "deleted" });
    },
    keep: () => {
      env.storage.remove(KEPT);
      env.render({ kind: "kept" });
    },
  });
}

/** Shows [view] in the page's #account element, with text only. */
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
      text("p", "Sign in with the Google account you use in Vimbelo, to delete its Vimbelo account.");
      button("Sign in with Google", view.signIn, "primary");
      break;
    case "confirm":
      text("p", `Delete the Vimbelo account${view.email ? ` of ${view.email}` : ""}?`, "lead");
      text("p", "Your account on Vimbelo's server is deleted, with your sign-in, the apps kept for Claude and the apps waiting to arrive. Apps you published leave the catalogue, and reports you sent lose their link to you. This cannot be undone.");
      text("p", "The apps on your phone stay until you delete them there: Settings › Your data › Delete all my data.", "note");
      button("Delete my account", view.remove, "danger");
      button("Keep it", view.keep, "secondary");
      break;
    case "deleted":
      text("p", "Your Vimbelo account is deleted.", "lead");
      text("p", "To remove Vimbelo from Claude too, disconnect it in Claude's settings › Connectors.", "note");
      break;
    case "kept":
      text("p", "Nothing was deleted. You are signed out of this page.");
      break;
    case "framed":
      text("p", "For your safety, this page does not open inside another page.");
      break;
    default:
      text("p", view.message ?? "Something went wrong. Try again.", "error");
  }
}

// In the browser (not in the tests): run with the real things.
if (typeof document !== "undefined" && document.getElementById("account")) {
  const root = document.getElementById("account");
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
