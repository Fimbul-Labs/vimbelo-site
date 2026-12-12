// Vimbelo's admin panel (ADR 0091): an admin signs in with Google (signin.js) and then works on the
// database's admin_* functions with their own token, which the database checks against its admins
// table (20261211210000_admin_panel.sql); removing an app goes through the MCP function, which has
// Storage. The page shows the switches, the people with their plans, own limits and suspensions, the
// decisions, what admins changed, and the use against Supabase's quotas, warning at half.
//
// The logic (start, and the Panel it renders) takes what it needs from the browser in env, so
// tools/site-test runs it in Node; renderInto builds the page from text only. Nothing from another
// site, no inline script; it refuses to open inside another page, and search engines are kept out.

import { backFromGoogle, call, goToGoogle, readKept } from "./signin.js";

/** Where this page keeps, for this tab only, what must survive the trip to Google and back. */
export const KEPT = "vimbelo-admin";

/** A Supabase user id, and an app id as the MCP server gives them. */
const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const APP_ID = /^[0-9a-f]{32}$/;

/** How many people one page of the list shows. */
export const PAGE = 50;

/**
 * Runs the page once, with what it needs from the browser in [env] (as account.js's start: href,
 * framed, storage, fetch, navigate, replaceAddress, render, random, subtle; and confirm, which asks
 * the admin before a switch that shuts people out). Never throws.
 */
export async function start(env) {
  if (env.framed) return env.render({ kind: "framed" });
  const url = new URL(env.href);
  const page = `${url.origin}${url.pathname}`;
  const google = await backFromGoogle(env, url, KEPT, {}, page);
  if (google.error) return env.render({ kind: "error", message: google.error });
  const token = google.token ?? readKept(env.storage, KEPT).token;
  if (!token) return env.render({ kind: "signIn", signIn: () => goToGoogle(env, KEPT, {}, page) });
  return new Panel(env, token, page).open();
}

/** A refusal from the server, with words the admin can act on. */
class Refused extends Error {
  /** [kind]: "ended" (sign in again), "notAdmin", or "said" (the server's own words, in the message). */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/**
 * The panel for one signed-in admin: what it shows (state), and each thing the admin can do, which
 * calls the server, loads again what changed, and renders. Every action catches its own failure and
 * shows it as a notice; an ended sign-in shows the sign-in again.
 */
export class Panel {
  /** For the admin whose [token] it is, in the browser [env], on [page] (where Google sends them back). */
  constructor(env, token, page) {
    this.env = env;
    this.token = token;
    this.page = page;
    // show: a part of the page to bring into view at the next render ("person"), or null.
    this.state = { overview: null, people: [], total: 0, search: "", person: null, decisions: [], log: [], notice: null, show: null };
  }

  /** Loads everything the first view shows, and renders it. */
  async open() {
    await this.act(async () => {
      await this.loadAll();
    });
  }

  /** The database's function [name] with [args], as this admin. Its answer, or a Refused. */
  async rpc(name, args = {}) {
    let answer;
    try {
      answer = await call(this.env.fetch, "POST", `/rest/v1/rpc/${name}`, this.token, args);
    } catch {
      throw new Refused("said", "Vimbelo's server can't be reached. Try again.");
    }
    return this.check(answer);
  }

  /** [answer]'s body, or the Refused its status means. */
  check(answer) {
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    if (answer.status === 401) throw new Refused("ended", "");
    if (answer.status === 403 && answer.body.code === "42501") throw new Refused("notAdmin", "");
    const said = typeof answer.body.message === "string" ? answer.body.message
      : typeof answer.body.error === "string" ? answer.body.error : "";
    throw new Refused("said", said.slice(0, 300) || `The server refused (${answer.status}). Try again.`);
  }

  /** The overview, the first page of people, the decisions and what admins changed. */
  async loadAll() {
    this.state.overview = await this.rpc("admin_overview");
    await this.loadPeople();
    this.state.decisions = await this.rpc("admin_decisions", { max_rows: 50 });
    this.state.log = await this.rpc("admin_log", { max_rows: 50 });
    if (this.state.person) await this.loadPerson(this.state.person.person.id);
  }

  /** The first page of people matching the search; more() adds the next. */
  async loadPeople() {
    const found = await this.rpc("admin_people", { search: this.state.search, max_rows: PAGE, skip: 0 });
    this.state.people = Array.isArray(found.people) ? found.people : [];
    this.state.total = Number(found.total) || 0;
  }

  /** One person's page. */
  async loadPerson(id) {
    this.state.person = await this.rpc("admin_person", { account: id });
  }

  /**
   * Runs [work], then renders: a notice of [done] (a text, or a function that gives one once the work
   * is done) when it went well, else of what went wrong. An ended sign-in forgets the token and shows
   * the sign-in; one who is no admin is told so.
   */
  async act(work, done = null) {
    try {
      await work();
      const text = typeof done === "function" ? done() : done;
      this.state.notice = text ? { kind: "done", text } : null;
    } catch (failure) {
      if (failure instanceof Refused && failure.kind === "ended") {
        this.env.storage.remove(KEPT);
        return this.env.render({ kind: "signIn", ended: true, signIn: () => goToGoogle(this.env, KEPT, {}, this.page) });
      }
      if (failure instanceof Refused && failure.kind === "notAdmin") {
        this.env.storage.remove(KEPT);
        return this.env.render({ kind: "notAdmin" });
      }
      this.state.notice = { kind: "error", text: failure instanceof Refused ? failure.message : "Something went wrong. Try again." };
    }
    return this.render();
  }

  /** Shows the panel as it is now. */
  render() {
    this.env.render({ kind: "panel", state: this.state, actions: this.actions() });
  }

  /** What the page's controls call: each validates what the admin typed, then acts. */
  actions() {
    const person = () => this.state.person?.person?.id;
    // An end the admin typed: null for none; undefined for one that is not a date, or is past, which
    // is refused (taken as "no end", a typo would suspend someone for ever).
    const end = (text) => {
      if (String(text ?? "").trim() === "") return null;
      const day = dateOrNull(text);
      return day !== null && new Date(day).getTime() > Date.now() ? day : undefined;
    };
    const refuse = (text) => {
      this.state.notice = { kind: "error", text };
      this.render();
    };
    return {
      refresh: () => this.act(() => this.loadAll()),
      search: (text) => this.act(async () => {
        this.state.search = String(text ?? "").trim().slice(0, 200);
        await this.loadPeople();
      }),
      more: () => this.act(async () => {
        const found = await this.rpc("admin_people", { search: this.state.search, max_rows: PAGE, skip: this.state.people.length });
        this.state.people = this.state.people.concat(Array.isArray(found.people) ? found.people : []);
      }),
      openPerson: (id) => PERSON_ID.test(id)
        ? this.act(async () => {
          await this.loadPerson(id);
          this.state.show = "person";
        })
        : refuse("That is not a person's id."),
      closePerson: () => {
        this.state.person = null;
        this.render();
      },
      setPlan: (plan, until) => {
        if (end(until) === undefined) return refuse("The plan's end is a date to come, or empty for none.");
        return this.act(async () => {
          await this.rpc("admin_set_plan", { account: person(), plan_name: plan, until: end(until) });
          await this.loadAll();
        }, `The plan is now ${plan}.`);
      },
      setLimit: (name, value, why) => {
        const number = value === "" || value === null ? null : wholeNumber(value);
        if (number === undefined) return refuse("A limit is a whole number, 0 or more; empty removes the person's own.");
        return this.act(async () => {
          await this.rpc("admin_set_limit", { account: person(), limit_name: name, new_value: number, why: String(why ?? "") });
          await this.loadPerson(person());
        }, number === null ? `${name}: the plan's value again.` : `${name}: ${number} for this person.`);
      },
      suspend: ({ until, rule, facts, statement, fromNotice }) => {
        if (!String(rule ?? "").trim() || !String(facts ?? "").trim()) return refuse("A suspension needs the rule broken and the facts.");
        if (end(until) === undefined) return refuse("The suspension's end is a date to come, or empty until lifted.");
        return this.act(async () => {
          await this.rpc("admin_suspend", {
            account: person(), until_at: end(until), broken: rule, seen: facts, notice: fromNotice === true, sent: statement ?? "",
          });
          await this.loadAll();
        }, "Suspended. Send the person the statement of reasons.");
      },
      lift: (why) => this.act(async () => {
        await this.rpc("admin_lift", { account: person(), why: String(why ?? "") });
        await this.loadAll();
      }, "The suspension is lifted."),
      warn: ({ rule, facts, statement, app, fromNotice }) => {
        if (!String(rule ?? "").trim() || !String(facts ?? "").trim()) return refuse("A warning needs the rule and the facts.");
        return this.act(async () => {
          await this.rpc("admin_record_decision", {
            account: person(), what: "warn", app: APP_ID.test(app ?? "") ? app : null, broken: rule, seen: facts,
            notice: fromNotice === true, sent: statement ?? "",
          });
          await this.loadAll();
        }, "The warning is recorded. Send it to the person.");
      },
      removeApp: (app, { rule, facts, statement, fromNotice }) => {
        if (!APP_ID.test(app ?? "")) return refuse("Pick an app kept for this person.");
        if (!String(rule ?? "").trim() || !String(facts ?? "").trim()) return refuse("A removal needs the rule broken and the facts.");
        if (!this.env.confirm(`Remove app ${app} from this person's space, and block its content there?`)) return undefined;
        let blocked = false;
        return this.act(async () => {
          let answer;
          try {
            answer = await call(this.env.fetch, "DELETE", `/functions/v1/mcp/admin/apps/${person()}/${app}`, this.token,
              { rule, facts, statement: statement ?? "", fromNotice: fromNotice === true });
          } catch {
            throw new Refused("said", "Vimbelo's server can't be reached. Try again.");
          }
          if (answer.status === 401) throw new Refused("said", "The server did not take you for an admin: sign in again.");
          blocked = this.check(answer).blocked === true;
          await this.loadAll();
        }, () => blocked ? "Removed, and its content blocked in their space. Send the person the statement of reasons."
          : "Removed. Nothing was kept to block, so a copy can come back: send the statement of reasons.");
      },
      setMaintenance: (on, message) => {
        if (on && !this.env.confirm("Turn maintenance on? Claude and every phone are told Vimbelo is being worked on.")) return undefined;
        return this.act(async () => {
          await this.rpc("admin_set_maintenance", { turn_on: on === true, message: String(message ?? "").slice(0, 500) });
          await this.loadAll();
        }, on ? "Maintenance is on." : "Maintenance is off.");
      },
      setSignups: (open, people) => {
        const most = people === "" || people === null || people === undefined ? null : wholeNumber(people);
        if (most === undefined) return refuse("The most people is a whole number: 0 for no limit.");
        if (!open && !this.env.confirm("Close Vimbelo to new accounts?")) return undefined;
        return this.act(async () => {
          await this.rpc("admin_set_signups", { open: open === true, people: most });
          await this.loadAll();
        }, open ? "Vimbelo takes new accounts." : "Vimbelo takes no new accounts.");
      },
      signOut: async () => {
        this.env.storage.remove(KEPT);
        // Ends the session at Supabase too; the page forgets the token whatever the answer.
        await call(this.env.fetch, "POST", "/auth/v1/logout", this.token).catch(() => undefined);
        this.env.render({ kind: "signIn", signIn: () => goToGoogle(this.env, KEPT, {}, this.page) });
      },
    };
  }
}

/** [text] as a whole number from 0 up to 2^53, or undefined when it is not one. */
export function wholeNumber(text) {
  const value = String(text).trim();
  if (!/^\d{1,15}$/.test(value)) return undefined;
  return Number(value);
}

/**
 * A date the admin typed (yyyy-mm-dd) as the end of that day, UTC; null for none, or for one that is
 * not a real date (30 February, which Date would roll over into March).
 */
export function dateOrNull(text) {
  const value = String(text ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(`${value}T23:59:59Z`);
  return Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value ? null : day.toISOString();
}

/** [bytes] for people: B, kB, MB or GB, of 1024 each, as Supabase counts its quotas (500 MB is 524,288,000 bytes). */
export function size(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value)) return "–";
  const units = ["B", "kB", "MB", "GB"];
  let shown = value;
  let unit = 0;
  while (shown >= 1024 && unit < units.length - 1) {
    shown /= 1024;
    unit++;
  }
  return `${unit === 0 ? shown : shown.toFixed(1)} ${units[unit]}`;
}

/** A measure's numbers for people: bytes as sizes, anything else as a count. */
function amount(name, value) {
  if (value === null || value === undefined) return "not measured here";
  return name.endsWith("_bytes") || name.endsWith("_bytes_month") ? size(value) : Number(value).toLocaleString("en");
}

/** A moment from the server as a short date and time, UTC; "–" for none. */
export function when(moment) {
  if (!moment) return "–";
  const date = new Date(moment);
  return Number.isNaN(date.getTime()) ? "–" : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** What each measure of the use is called on the page. */
const MEASURES = {
  function_calls_month: "Edge Function calls this cycle",
  database_bytes: "Database",
  storage_bytes: "Storage",
  monthly_active_users: "Monthly active users",
  egress_bytes_month: "Egress this cycle",
};

/** Shows [view] in [root], built from text only: never HTML from the server. */
export function renderInto(root, view) {
  const doc = root.ownerDocument;
  root.replaceChildren();
  /** A new element [tag] in [parent], with [content] as its text and [className]. */
  const add = (parent, tag, content, className) => {
    const element = doc.createElement(tag);
    if (content !== undefined && content !== null) element.textContent = String(content);
    if (className) element.className = className;
    parent.append(element);
    return element;
  };
  /** A button in [parent] that runs [onClick]. */
  const button = (parent, label, onClick, className = "secondary") => {
    const element = add(parent, "button", label, className);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
  };
  /** A labelled input in [parent]; the input. */
  const field = (parent, label, attributes = {}) => {
    const wrap = add(parent, "label", null, "field");
    add(wrap, "span", label);
    const input = add(wrap, attributes.multiline ? "textarea" : "input");
    for (const [name, value] of Object.entries(attributes)) if (name !== "multiline") input.setAttribute(name, String(value));
    return input;
  };
  /** A table in [parent] with [headings] and [rows] (arrays of text, or of functions that fill a cell). */
  const table = (parent, headings, rows) => {
    const element = add(parent, "table");
    const head = add(add(element, "thead"), "tr");
    for (const heading of headings) add(head, "th", heading);
    const body = add(element, "tbody");
    for (const row of rows) {
      const tr = add(body, "tr");
      for (const cell of row) {
        const td = add(tr, "td");
        if (typeof cell === "function") cell(td);
        else td.textContent = cell === null || cell === undefined ? "–" : String(cell);
      }
    }
    return element;
  };
  /** The fields a decision's statement of reasons needs (DSA Art. 17), in [parent]; their values. */
  const reasons = (parent) => {
    const rule = field(parent, "Rule broken (a section of the terms, or a law)", { maxlength: 500 });
    const facts = field(parent, "Facts (what was seen, where, when)", { maxlength: 4000, multiline: true });
    const statement = field(parent, "Statement of reasons, as sent to the person", { maxlength: 8000, multiline: true });
    const notice = field(parent, "After a notice from someone", { type: "checkbox" });
    return () => ({ rule: rule.value, facts: facts.value, statement: statement.value, fromNotice: notice.checked });
  };

  switch (view.kind) {
    case "signIn":
      if (view.ended) add(root, "p", "Your sign-in ended. Sign in again.", "note");
      add(root, "p", "For Vimbelo's admins: sign in with your Google account.");
      button(root, "Sign in with Google", view.signIn, "primary");
      return;
    case "notAdmin":
      add(root, "p", "This Google account is not one of Vimbelo's admins.", "lead");
      add(root, "p", "An admin is added in Supabase's SQL editor: see the admin handbook (server/OPERATIONS.md).", "note");
      return;
    case "framed":
      add(root, "p", "For your safety, this page does not open inside another page.");
      return;
    case "panel":
      break;
    default:
      add(root, "p", view.message ?? "Something went wrong. Try again.", "error");
      return;
  }

  const { state, actions } = view;
  const overview = state.overview ?? {};
  const bar = add(root, "div", null, "bar");
  button(bar, "Refresh", actions.refresh);
  button(bar, "Sign out", actions.signOut);
  if (state.notice) add(root, "p", state.notice.text, state.notice.kind === "error" ? "error notice" : "done notice");

  // The use against the quotas.
  const usage = overview.usage ?? {};
  const use = add(root, "section", null, "card");
  add(use, "h2", "Use against the quotas");
  const measures = Array.isArray(usage.measures) ? usage.measures : [];
  const warned = measures.filter((m) => m.warn);
  if (warned.length > 0) {
    add(use, "p", `At ${usage.warn_percent} % or more: ${warned.map((m) => MEASURES[m.name] ?? m.name).join(", ")}.`, "error");
  }
  for (const measure of measures) {
    const row = add(use, "div", null, measure.warn ? "measure warn" : "measure");
    add(row, "span", MEASURES[measure.name] ?? measure.name, "measure-name");
    const meter = add(row, "meter");
    meter.min = 0;
    meter.max = Number(measure.quota) || 1;
    meter.value = Number(measure.used) || 0;
    meter.low = meter.max * 0.5;
    meter.high = meter.max * 0.8;
    meter.optimum = 0;
    add(row, "span", measure.used === null || measure.used === undefined
      ? `Quota ${amount(measure.name, measure.quota)}`
      : `${amount(measure.name, measure.used)} of ${amount(measure.name, measure.quota)} (${measure.percent ?? 0} %)`, "measure-value");
    add(row, "span", measure.what, "note measure-what");
  }
  add(use, "p", `Since ${usage.since ?? "–"}, the start of the billing cycle. Supabase's usage page has the exact figures.`, "note");
  const days = Array.isArray(usage.days) ? usage.days.slice(-14).reverse() : [];
  if (days.length > 0) {
    const most = Math.max(1, ...days.map((d) => Number(d.function_calls) || 0));
    table(use, ["Day", "Function calls", "", "Database", "Storage", "People"], days.map((d) => [
      d.day, Number(d.function_calls ?? 0).toLocaleString("en"),
      (td) => {
        const meter = add(td, "meter");
        meter.max = most;
        meter.value = Number(d.function_calls) || 0;
      },
      d.database_bytes === null ? "–" : size(d.database_bytes), d.storage_bytes === null ? "–" : size(d.storage_bytes), d.people,
    ]));
  }

  // The switches.
  const switches = add(root, "section", null, "card");
  add(switches, "h2", "Switches");
  const service = overview.state ?? {};
  add(switches, "p", service.maintenance ? `Maintenance is ON: "${service.maintenance_message || "the plain message"}".`
    : "Maintenance is off.", service.maintenance ? "error" : "");
  const message = field(switches, "Message during maintenance (empty: a plain one)", { maxlength: 500, value: service.maintenance_message ?? "" });
  const maintenanceRow = add(switches, "div", null, "bar");
  button(maintenanceRow, "Turn maintenance on", () => actions.setMaintenance(true, message.value), service.maintenance ? "secondary" : "danger");
  button(maintenanceRow, "Turn maintenance off", () => actions.setMaintenance(false, ""), service.maintenance ? "primary" : "secondary");
  add(switches, "p", service.signups_open ? `New accounts: open${Number(service.max_people) > 0 ? `, up to ${service.max_people} people` : ", no limit"}.`
    : "New accounts: closed.", service.signups_open ? "" : "error");
  const most = field(switches, "Most people (0: no limit)", { type: "number", min: 0, step: 1, value: service.max_people ?? 0 });
  const signupsRow = add(switches, "div", null, "bar");
  button(signupsRow, "Open to new accounts", () => actions.setSignups(true, most.value), service.signups_open ? "secondary" : "primary");
  button(signupsRow, "Close to new accounts", () => actions.setSignups(false, most.value), "secondary");
  add(switches, "p", "Closing, and maintenance, work only once Supabase's \"Before user created\" hook is on (the admin handbook).", "note");

  // How many people.
  const people = overview.people ?? {};
  const counts = add(root, "section", null, "card");
  add(counts, "h2", "People");
  add(counts, "p", `People: ${people.people ?? 0} (new today ${people.new_today ?? 0}, this week ${people.new_week ?? 0}). ` +
    `Anonymous accounts, only for reports: ${people.anonymous ?? 0}. Suspended: ${people.suspended ?? 0}. Admins: ${people.admins ?? 0}.`);
  // The apps registered with the OAuth server (security review O6): one that does not return to Claude
  // can never be allowed, and goes after a day; many of them mean someone is trying.
  const apps = overview.apps ?? {};
  if (overview.apps === null) {
    add(counts, "p", "Apps connected through sign-in: could not be counted now (Supabase's tables may have changed).", "error");
  } else {
    add(counts, "p", `Apps connected through sign-in: ${apps.registered ?? 0} registered (new today ${apps.new_today ?? 0}), ` +
      `${apps.allowed ?? 0} allowed by someone. Not returning to Claude: ${apps.not_claude ?? 0}.`);
  }
  if ((apps.not_claude ?? 0) > 0) {
    add(counts, "p", "An app that does not return to Claude can never be allowed, and goes after a day if nobody allowed it. " +
      "Many of them mean someone is trying: see the admin handbook.", "note");
  }
  const given = Object.entries(overview.plans_given ?? {});
  if (given.length > 0) add(counts, "p", `Plans given: ${given.map(([plan, n]) => `${plan} ${n}`).join(", ")}.`);
  const today = Object.entries(overview.today ?? {});
  add(counts, "p", today.length > 0 ? `Today (UTC): ${today.map(([kind, n]) => `${kind.replace(/_/g, " ")} ${n}`).join(", ")}.`
    : "Nothing counted today yet.", "note");

  // The people, and one person.
  const list = add(root, "section", null, "card");
  add(list, "h2", "Find a person");
  const searchForm = add(list, "form", null, "bar");
  const search = field(searchForm, "E-mail or id", { type: "search", value: state.search, maxlength: 200 });
  const searchButton = add(searchForm, "button", "Search", "primary");
  searchButton.type = "submit";
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    actions.search(search.value);
  });
  add(list, "p", `${state.total} found.`, "note");
  table(list, ["E-mail", "Plan", "Today", "Kept", "Last sign-in", ""], state.people.map((p) => [
    p.email ?? (p.is_anonymous ? "anonymous" : "–"),
    `${p.plan}${p.suspended_until && new Date(p.suspended_until) > new Date() ? " · suspended" : ""}`,
    Object.entries(p.today ?? {}).map(([k, n]) => `${k.replace(/_/g, " ")} ${n}`).join(", ") || "–",
    `${p.kept_apps} · ${size(p.kept_bytes)}`,
    when(p.last_sign_in_at),
    (td) => button(td, "Open", () => actions.openPerson(p.id)),
  ]));
  if (state.people.length < state.total) button(list, "More", actions.more);

  if (state.person) {
    const { person: p, limits = [], kept = [], decisions = [], actions: done = [] } = state.person;
    const card = add(root, "section", null, "card person");
    add(card, "h2", p.email ?? "Anonymous account");
    add(card, "p", `Id ${p.id}. Signs in with ${p.providers ?? "–"}; since ${when(p.signed_up)}; last ${when(p.last_sign_in_at)}.`, "note");
    button(card, "Close", actions.closePerson);

    add(card, "h3", "Plan");
    add(card, "p", `${p.plan}${p.plan_until ? `, until ${when(p.plan_until)}` : ""}.`);
    const planRow = add(card, "div", null, "bar");
    const plan = add(add(planRow, "label", null, "field"), "select");
    plan.setAttribute("aria-label", "Plan");
    for (const choice of overview.plans ?? []) {
      const option = add(plan, "option", choice.label);
      option.value = choice.name;
      if (choice.name === p.plan) option.selected = true;
    }
    const until = field(planRow, "Until (empty: no end)", { type: "date" });
    button(planRow, "Give this plan", () => actions.setPlan(plan.value, until.value), "primary");

    add(card, "h3", "Limits");
    table(card, ["Limit", "Holds", "Own value", "Note", ""], limits.map((l) => [
      l.name.replace(/_/g, " "), l.name.includes("bytes") ? size(l.value) : l.value,
      (td) => {
        const input = add(td, "input");
        input.type = "number";
        input.min = "0";
        input.step = "1";
        input.value = l.own === null || l.own === undefined ? "" : String(l.own);
        input.setAttribute("aria-label", `Own value for ${l.name}`);
      },
      (td) => {
        const input = add(td, "input");
        input.maxLength = 500;
        input.value = l.note ?? "";
        input.setAttribute("aria-label", `Why, for ${l.name}`);
      },
      (td) => button(td, "Set", () => {
        const row = td.parentElement;
        const [value, why] = row.querySelectorAll("input");
        actions.setLimit(l.name, value.value, why.value);
      }),
    ]));
    add(card, "p", "An empty own value gives the person their plan's value again.", "note");

    add(card, "h3", "Apps kept for their Claude");
    let picked = kept[0]?.app_id ?? "";
    if (kept.length === 0) add(card, "p", "None.", "note");
    else {
      table(card, ["App id", "Size", "Saved", ""], kept.map((k) => [k.app_id, size(k.bytes), when(k.saved_at),
        (td) => {
          const choice = add(td, "input");
          choice.type = "radio";
          choice.name = "picked-app";
          choice.checked = k.app_id === picked;
          choice.setAttribute("aria-label", `Pick ${k.app_id}`);
          choice.addEventListener("change", () => {
            picked = k.app_id;
          });
        }]));
    }

    add(card, "h3", p.suspended_until && new Date(p.suspended_until) > new Date() ? `Suspended until ${when(p.suspended_until)}` : "Decide");
    const decide = add(card, "div", null, "decide");
    const read = reasons(decide);
    const suspendUntil = field(decide, "Suspended until (empty: until lifted)", { type: "date" });
    const decideRow = add(decide, "div", null, "bar");
    button(decideRow, "Suspend", () => actions.suspend({ ...read(), until: suspendUntil.value }), "danger");
    button(decideRow, "Record a warning", () => actions.warn({ ...read(), app: picked }));
    button(decideRow, "Remove the picked app", () => actions.removeApp(picked, read()), "danger");
    const why = field(decide, "Why the suspension is lifted", { maxlength: 4000 });
    button(decide, "Lift the suspension", () => actions.lift(why.value));

    add(card, "h3", "Decisions about them");
    table(card, ["When", "Decision", "App", "Rule", "Facts"], decisions.map((d) => [when(d.decided_at), d.action, d.app_id, d.rule, d.facts]));
    add(card, "h3", "What admins changed");
    table(card, ["When", "What", "Detail", "By"], done.map((a) => [when(a.done_at), a.action, JSON.stringify(a.detail), a.admin]));
    // Just opened: brought into view, once.
    if (state.show === "person") {
      state.show = null;
      card.scrollIntoView?.({ block: "start" });
    }
  }

  // Everything decided, and everything changed.
  const decisions = add(root, "section", null, "card");
  add(decisions, "h2", "Decisions");
  table(decisions, ["When", "Decision", "Person", "App", "Rule"], state.decisions.map((d) => [
    when(d.decided_at), d.action, d.email ?? "(account deleted)", d.app_id, d.rule,
  ]));
  const log = add(root, "section", null, "card");
  add(log, "h2", "What admins changed");
  table(log, ["When", "What", "Person", "Detail", "By"], state.log.map((a) => [
    when(a.done_at), a.action, a.email ?? (a.account_id ? "(account deleted)" : "–"), JSON.stringify(a.detail), a.admin ?? "(the admin key)",
  ]));
}

// In the browser (not in the tests): run with the real things.
if (typeof document !== "undefined" && document.getElementById("admin")) {
  const root = document.getElementById("admin");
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
    confirm: (question) => window.confirm(question),
  });
}
