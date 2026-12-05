/* Classback engines: the rules behind the guided check, search, the scam checker, the data contract and saved
   answers. Pure functions with no page access, so the same file runs in the web app, under Node for tests, and
   later inside the phone apps. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ClaimwellEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

/* ---------- dates (ISO "YYYY-MM-DD" strings; compared as text) ---------- */
const DAY = 864e5;
const pad = n => String(n).padStart(2, "0");
const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = s => new Date(s + "T00:00:00");
const daysBetween = (from, to) => Math.round((parseDay(to) - parseDay(from)) / DAY);
const isDay = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && isoDay(parseDay(v)) === v;
const addDays = (d, n) => { const t = parseDay(d); t.setDate(t.getDate() + n); return isoDay(t); };

function effStatus(s, today) {
  if (s.status === "closed") return "ended";
  if (s.status === "auto") return "auto";
  if (s.deadline && s.deadline < today) return "ended";
  if (s.status === "soon" && s.opens && s.opens > today) return "soon";
  return "open";
}

/* ---------- text ---------- */
// Lowercase, strip accents, and turn the curly quotes and dashes phones insert into plain ones.
function fold(s) {
  return String(s == null ? "" : s).normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[‘’‚‛′`´]/g, "'").replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-").replace(/[   ]/g, " ").toLowerCase();
}
function words(s) {
  // "non-prescription" is one word, so it never matches a search for "prescription".
  return fold(s).replace(/&/g, " and ").replace(/\bnon-(?=[a-z])/g, "non").replace(/'s\b/g, "s").replace(/'/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
}
function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !/\d/.test(w)) return w.slice(0, -1);
  return w;
}
const stems = s => words(s).map(stem);

/* ---------- data contract (same rules as claimwell_pipeline/contract.py) ---------- */
const TYPES = {
  string: v => typeof v === "string", number: v => typeof v === "number" && isFinite(v),
  integer: v => Number.isInteger(v), boolean: v => typeof v === "boolean",
  array: v => Array.isArray(v), object: v => v !== null && typeof v === "object" && !Array.isArray(v), null: v => v === null
};
function validate(value, sch, path, root) {
  if (sch.$ref) {
    const target = root.$defs[sch.$ref.split("/").pop()];
    const extra = Object.assign({}, sch); delete extra.$ref; delete extra.description;
    return validate(value, target, path, root).concat(Object.keys(extra).length ? validate(value, extra, path, root) : []);
  }
  if (sch.anyOf) {
    const branches = sch.anyOf.map(b => validate(value, b, path, root));
    if (branches.every(b => b.length)) return [branches.reduce((a, b) => (b.length < a.length ? b : a))[0]];
  }
  const errs = [];
  if (sch.type !== undefined) {
    const ts = Array.isArray(sch.type) ? sch.type : [sch.type];
    if (!ts.some(t => TYPES[t](value))) return [`${path}: expected ${ts.join(" or ")}`];
  }
  if ("const" in sch && value !== sch.const) errs.push(`${path}: must be ${JSON.stringify(sch.const)}`);
  if (sch.enum && !sch.enum.includes(value)) errs.push(`${path}: ${JSON.stringify(value)} is not allowed`);
  if (typeof value === "string") {
    if (sch.minLength != null && value.length < sch.minLength) errs.push(`${path}: too short`);
    if (sch.maxLength != null && value.length > sch.maxLength) errs.push(`${path}: longer than ${sch.maxLength} characters`);
    if (sch.pattern && !new RegExp(sch.pattern).test(value)) errs.push(`${path}: wrong format`);
    else if (sch.format === "date" && !isDay(value)) errs.push(`${path}: not a real date`);
  }
  if (TYPES.number(value)) {
    if (sch.minimum != null && value < sch.minimum) errs.push(`${path}: below ${sch.minimum}`);
    if (sch.maximum != null && value > sch.maximum) errs.push(`${path}: above ${sch.maximum}`);
  }
  if (Array.isArray(value)) {
    if (sch.minItems != null && value.length < sch.minItems) errs.push(`${path}: needs at least ${sch.minItems}`);
    if (sch.maxItems != null && value.length > sch.maxItems) errs.push(`${path}: more than ${sch.maxItems}`);
    if (sch.items) value.forEach((v, i) => { errs.push(...validate(v, sch.items, `${path}[${i}]`, root)); });
  }
  if (TYPES.object(value)) {
    const props = sch.properties || {};
    (sch.required || []).forEach(k => { if (!(k in value)) errs.push(`${path}: missing ${k}`); });
    Object.keys(value).forEach(k => {
      if (props[k]) errs.push(...validate(value[k], props[k], `${path}.${k}`, root));
      else if (sch.additionalProperties === false) errs.push(`${path}: unexpected field ${k}`);
      else if (sch.additionalProperties && typeof sch.additionalProperties === "object") errs.push(...validate(value[k], sch.additionalProperties, `${path}.${k}`, root));
    });
  }
  return errs;
}
const PAYISH_KEY = /^pay(ment|out)?[_-]?(method|type|option|choice)?s?$/i;
// Every string in a record that people see, as [path, text]: the same list as people_strings in contract.py, so the
// plain-text rule and the contact-details check read the same text on both sides.
function peopleStrings(r) {
  const out = [], obj = TYPES.object, list = v => (Array.isArray(v) ? v : []);
  const add = (p, v) => { if (typeof v === "string" && v.trim()) out.push([p, v]); };
  if (!obj(r)) return out;
  ["name", "short", "caption", "caseNo", "court", "administrator", "fund", "proofDetail", "payout", "source", "caveat", "template"].forEach(k => add(k, r[k]));
  ["whosIn", "needs"].forEach(k => list(r[k]).forEach((v, i) => add(`${k}[${i}]`, v)));
  list(r.questions).forEach((q, i) => { if (obj(q)) ["q", "no", "unsure"].forEach(k => add(`questions[${i}].${k}`, q[k])); });
  if (obj(r.door)) ["q", "label", "note"].forEach(k => add(`door.${k}`, r.door[k]));
  list(r.ready).forEach((f, i) => { if (obj(f)) ["label", "help"].forEach(k => add(`ready[${i}].${k}`, f[k])); });
  if (obj(r.est)) add("est.text", r.est.text);
  if (obj(r.effort)) add("effort.docs", r.effort.docs);
  list(r.aliases).forEach((v, i) => add(`aliases[${i}]`, v));  // the letter checker quotes them back
  return out;
}
// Text people see is plain text, as in contract.py (plain_text_problem): no HTML tags or entities, and no invisible or
// direction-changing characters, so what a reviewer read is what people see. ">" stays allowed ("Settings > General").
const MARKUP = /<[A-Za-z/!?]|&(?:#[0-9]+|#x[0-9A-Fa-f]+|amp|lt|gt|quot|apos|nbsp);/i;
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/;
function plainTextProblem(t) {
  if (MARKUP.test(t)) return "contains HTML markup or an HTML entity";
  if (INVISIBLE.test(t)) return "contains an invisible or direction-changing character";
  return null;
}
// Ways to reach someone a string names, as in contract.py (contact_details): ["email", address], ["phone", digits] or
// ["site", host]. Text is NFKC-folded first, so full-width digits and letters read as the ones they look like.
const C_EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24})\b/g;
const C_PHONE = /(?<![\d$])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)|\b1[\s.-]8(?:00|33|44|55|66|77|88)[\s.-][A-Za-z0-9]{3}[\s.-]?[A-Za-z0-9]{4}\b/g;
const C_DOMAIN = /(?<![\w@.-])((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+([A-Za-z]{2,24}))\b/g;
const C_FILE_EXT = new Set("pdf doc docx jpg jpeg png gif xls xlsx csv txt zip".split(" "));
const bareHost = h => h.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
function contactDetails(text) {
  const found = [];
  let rest = String(text == null ? "" : text).normalize("NFKC");
  (rest.match(C_EMAIL) || []).forEach(m => found.push(["email", m.toLowerCase()]));
  rest = rest.replace(C_EMAIL, " ");
  (rest.match(C_PHONE) || []).forEach(m => {
    const d = m.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    found.push(["phone", d.length === 11 && d[0] === "1" ? d.slice(1) : d]);
  });
  rest = rest.replace(C_PHONE, " ");
  for (const m of rest.matchAll(C_DOMAIN)) if (!C_FILE_EXT.has(m[2].toLowerCase())) found.push(["site", bareHost(m[1])]);
  return found;
}
// The phone numbers, emails and other sites a record's text adds that `approved` (the published, approved text) doesn't
// have, as in contract.py (new_contact_problems). The record's own official site and claim hosts may be named.
function newContacts(r, approved) {
  const okTexts = new Set(approved ? peopleStrings(approved).map(x => x[1]) : []);
  const okDetails = new Set(); okTexts.forEach(t => contactDetails(t).forEach(([k, v]) => okDetails.add(k + " " + v)));
  const hosts = siteHosts(r), own = h => hosts.some(o => h === o || h.endsWith("." + o));
  const out = [];
  peopleStrings(r).forEach(([p, t]) => {
    if (okTexts.has(t)) return;
    contactDetails(t).forEach(([k, v]) => {
      if (okDetails.has(k + " " + v)) return;
      if (k === "site" && own(v)) return;
      if (k === "email" && own(bareHost(v.split("@").pop()))) return;
      out.push({ path: p, kind: k, value: v });
    });
  });
  return out;
}
function semantic(r, path, schema) {
  const errs = [];
  if (r.status !== "auto" && !r.deadline) errs.push(`${path}: needs a deadline unless payment is automatic`);
  if (r.status === "soon" && !r.opens) errs.push(`${path}: status soon needs an opens date`);
  if (r.opens && r.deadline && r.opens > r.deadline) errs.push(`${path}: opens after the deadline`);
  if (Array.isArray(r.classPeriod) && r.classPeriod.length === 2 && r.classPeriod[0] > r.classPeriod[1]) errs.push(`${path}.classPeriod: starts after it ends`);
  const est = r.est || {};
  if (typeof est.lo === "number" && typeof est.hi === "number" && est.lo > est.hi) errs.push(`${path}.est: lo is above hi`);
  const keys = [];
  (Array.isArray(r.ready) ? r.ready : []).forEach((f, i) => {
    if (!f || typeof f !== "object") return;
    const k = f.key || ""; keys.push(k);
    if (f.src === "choice" && !(f.options && f.options.length)) errs.push(`${path}.ready[${i}]: a choice needs options`);
    if (f.src !== "choice" && f.options) errs.push(`${path}.ready[${i}]: only a choice has options`);
    if (PAYISH_KEY.test(k) && k !== "pay") errs.push(`${path}.ready[${i}]: payment method must use the key pay`);
    if (k === "pay" && f.src !== "choice") errs.push(`${path}.ready[${i}]: pay must be a choice`);
  });
  if (new Set(keys).size !== keys.length) errs.push(`${path}.ready: duplicate keys`);
  const allowed = new Set((schema["x-profileKeys"] || []).concat(keys));
  (String(r.template || "").match(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g) || []).forEach(m => { if (!allowed.has(m.slice(1, -1))) errs.push(`${path}.template: unknown ${m}`); });
  const people = [r.name, r.short, r.payout, r.proofDetail, r.effort && r.effort.docs, r.est && r.est.text].concat(r.whosIn || [], r.needs || []).join(" ").toLowerCase();
  (schema["x-reviewerOnlyPhrases"] || []).forEach(p => { if (new RegExp("\\b" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b").test(people)) errs.push(`${path}: reviewer-only wording "${p}"`); });
  peopleStrings(r).forEach(([p, t]) => { const why = plainTextProblem(t); if (why) errs.push(`${path}.${p}: ${why}`); });
  return errs;
}
function checkRecord(r, schema) {
  const path = `settlement ${r && r.id || "?"}`;
  const errs = validate(r, { $ref: "#/$defs/settlement" }, path, schema);
  return TYPES.object(r) ? errs.concat(semantic(r, path, schema)) : errs;
}
// Split a loaded file into records the app can use and ones it must skip. Accepts the older bare list too.
function loadDocument(data, schema) {
  const doc = Array.isArray(data) ? { schemaVersion: 1, settlements: data } : (data || {});
  const supported = schema.properties.schemaVersion.const;
  const out = { version: doc.schemaVersion, supported, generated: isDay(doc.generated) ? doc.generated : null, synonyms: TYPES.object(doc.synonyms) ? doc.synonyms : {}, records: [], rejected: [] };
  const seen = new Set();
  (Array.isArray(doc.settlements) ? doc.settlements : []).forEach(r => {
    const errs = checkRecord(r, schema);
    if (!errs.length && seen.has(r.id)) errs.push(`duplicate id ${r.id}`);
    if (errs.length) out.rejected.push({ id: r && r.id, errors: errs }); else { seen.add(r.id); out.records.push(r); }
  });
  return out;
}
// The app downloads the published list on launch. A download (or the copy saved from an earlier one) replaces the
// list the app has only if this app understands its format, it has records, and it is at least as new. Given today,
// a list dated more than 2 days ahead is refused too: it would otherwise win over every later list, for good.
const LIST_LIMITS = { aheadDays: 2, records: 1000, keep: 0.7 };
function newerDocument(candidate, current, today) {
  if (!candidate || candidate.version !== candidate.supported || !candidate.records.length || !candidate.generated) return false;
  if (today && candidate.generated > addDays(today, LIST_LIMITS.aheadDays)) return false;
  return !current || !current.generated || candidate.generated >= current.generated;
}
// The sites a record sends people to: its official site and any other hosts its claim form uses (claimHosts, which
// older data doesn't have). Hosts only, without "www.".
function siteHosts(r) {
  const out = new Set();
  [r && r.officialUrl].concat(r && Array.isArray(r.claimHosts) ? r.claimHosts : []).forEach(u => {
    if (typeof u !== "string" || !u) return;
    try { out.add(new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : "https://" + u).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "")); } catch (e) { /* not a host */ }
  });
  return [...out].sort();
}
// Whoever can change the published file (or the website) mustn't be able to send people to another site or another
// phone number, empty the list or freeze it. So, on top of newerDocument, a download is used only if it has at most
// 1000 records and still has most (70%) of the settlements built into the app that haven't ended. A built-in settlement
// keeps the sites it shipped with, and the ways to reach someone its shipped text names: a downloaded copy that points
// to another site, or whose text adds a phone number, email address or site the shipped text doesn't have, is dropped
// and the built-in record kept. Settlements the app didn't ship with are taken only if their text names no phone number
// or email address; they (and built-in ones that shipped without a site) are listed as unpinned so the claim form screen
// can treat their sites with more care.
// Returns { ok, why, doc, unpinned: [ids], kept: [ids of built-in records kept because the download changed their site
// or contact details], dropped: [ids of downloaded-only records left out for naming a phone number or email] }.
function checkDownload(candidate, current, bundled, today) {
  const no = why => ({ ok: false, why, doc: null, unpinned: [], kept: [], dropped: [] });
  const ahead = !!(candidate && candidate.generated && candidate.generated > addDays(today, LIST_LIMITS.aheadDays));
  if (!newerDocument(candidate, current, today)) return no(ahead ? "future" : "not newer");
  if (candidate.records.length + candidate.rejected.length > LIST_LIMITS.records) return no("too many");
  const base = new Map(((bundled && bundled.records) || []).map(r => [r.id, r]));
  const ids = new Set(candidate.records.map(r => r.id));
  const live = [...base.values()].filter(r => effStatus(r, today) !== "ended");
  const missing = live.filter(r => !ids.has(r.id)).length;
  if (missing > Math.max(1, Math.floor(live.length * (1 - LIST_LIMITS.keep)))) return no("too few");
  const unpinned = [], kept = [], dropped = [];
  const records = [];
  candidate.records.forEach(r => {
    const b = base.get(r.id);
    if (!b) {
      if (peopleStrings(r).some(([, t]) => contactDetails(t).some(([k]) => k === "phone" || k === "email"))) { dropped.push(r.id); return; }
      unpinned.push(r.id); records.push(r); return;
    }
    const allowed = new Set(siteHosts(b)), hosts = siteHosts(r);
    if ((allowed.size && !hosts.every(h => allowed.has(h))) || newContacts(r, b).length) { kept.push(r.id); records.push(b); return; }
    if (!allowed.size && hosts.length) unpinned.push(r.id);
    records.push(r);
  });
  return { ok: true, why: null, doc: Object.assign({}, candidate, { records }), unpinned, kept, dropped };
}

/* ---------- eligibility: one state per settlement, fed by both the check and the screener ---------- */
// Screener answers are keyed by a hash of the question text, so reordering or adding questions in a refresh
// can't move an answer onto a different question. A reworded question simply asks again.
function qkey(q) {
  const t = fold(q.q).replace(/\s+/g, " ").trim(); let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
// A few questions mean exactly the same thing on every settlement that asks them, so one answer covers them all.
// Most repeated wording doesn't ("Did you get a notice...?" depends on the settlement), so this list stays explicit.
const ASKED_ONCE = [/^do you live in the (us|u\.s\.|united states)\?$/];
function answeredElsewhere(q, k, P) {
  const t = fold(q.q).replace(/\s+/g, " ").trim();
  if (!ASKED_ONCE.some(r => r.test(t))) return null;
  for (const id of Object.keys(P.answers || {})) { const v = P.answers[id] && P.answers[id][k]; if (v) return v; }
  return null;
}
// implied: "door" when the 2-minute check answered it, "elsewhere" when the same question was answered on another settlement.
function screenAnswers(s, P) {
  const given = (P.answers && P.answers[s.id]) || {}, door = P.door && P.door[s.id];
  return (s.questions || []).map(q => {
    const k = qkey(q);
    if (given[k]) return { q, k, v: given[k], implied: false };
    if (door === "yes" && q.sameAsDoor) return { q, k, v: q.ok, implied: "door" };
    const other = answeredElsewhere(q, k, P);
    if (other) return { q, k, v: other, implied: "elsewhere" };
    return { q, k, v: null, implied: false };
  });
}
function verdict(s, P) {
  const a = screenAnswers(s, P);
  const bad = a.find(x => x.v && x.v !== "unsure" && x.v !== x.q.ok);
  if (bad) return { kind: "no", reason: bad.q.no };
  const left = a.filter(x => !x.v).length;
  if (left) return { kind: "pending", left, total: a.length };
  const unsure = a.filter(x => x.v === "unsure").map(x => x.q);
  return unsure.length ? { kind: "maybe", unsure } : { kind: "yes" };
}
// likely: every screening question answered the qualifying way · possible: said yes in the check
// unsure: said "not sure" · ruled_out: a screening answer excludes them · none: no signal at all
// An answer carried over from another settlement never makes a settlement show up on its own: the person has to have
// said something about this one (in the check, or on its questions) first.
function eligibility(s, P) {
  const v = verdict(s, P), door = P.door && P.door[s.id], a = screenAnswers(s, P);
  const explicit = a.some(x => x.v && !x.implied);
  if (!door && !a.some(x => x.v && x.implied !== "elsewhere")) return { kind: "none" };
  if (v.kind === "no") return { kind: "ruled_out", reason: v.reason };
  if (v.kind === "yes" && (s.questions || []).length) return { kind: "likely" };
  if (door === "yes") return { kind: "possible" };
  if (door === "unsure") return { kind: "unsure" };
  if (explicit) return { kind: v.kind === "maybe" ? "unsure" : "possible" };
  return { kind: "none" };
}
// Kept for saved answers from versions that asked which states up front; the check no longer uses it.
const stateFits = (s, P) => !s.states || !P.statesAnswered || s.states.some(c => P.states.includes(c));
function classify(S, P, today) {
  const out = { matches: [], unsure: [], ruledOut: [] };
  S.forEach(s => {
    if (effStatus(s, today) === "ended") return;
    const e = eligibility(s, P);
    if (e.kind === "none") return;
    // No state filter here any more: the check no longer asks which states up front (a list of five states read as
    // "only these states qualify"). A one-state settlement says its state on its card, and its questions check it.
    const row = { s, e };
    if (e.kind === "likely" || e.kind === "possible") out.matches.push(row);
    else if (e.kind === "unsure") out.unsure.push(row);
    else out.ruledOut.push(row);
  });
  return out;
}

/* ---------- the guided check, built from the data ---------- */
const live = (S, today) => S.filter(s => s.door && effStatus(s, today) !== "ended");
function stateOptions(S, today) {
  const m = new Map();
  live(S, today).filter(s => s.states).forEach(s => s.states.forEach(c => {
    const o = m.get(c) || { code: c, from: null, to: null, count: 0 };
    o.count++;
    if (s.classPeriod) {
      if (!o.from || s.classPeriod[0] < o.from) o.from = s.classPeriod[0];
      if (!o.to || s.classPeriod[1] > o.to) o.to = s.classPeriod[1];
    }
    m.set(c, o);
  }));
  const yearAgo = isoDay(new Date(parseDay(today).getTime() - 365 * DAY));
  return [...m.values()].map(o => Object.assign(o, {
    when: !o.from ? "" : o.to && o.to < yearAgo ? `${o.from.slice(0, 4)} to ${o.to.slice(0, 4)}` : `since ${o.from.slice(0, 4)}`
  }));
}
function doorsFor(topic, S, P, today) {
  const all = live(S, today).filter(s => s.door.group === topic);
  const shown = all.slice().sort((a, b) => a.door.label.localeCompare(b.door.label));
  return { shown, hidden: 0 };
}
function topicOptions(S, P, today, order) {
  return order.filter(t => t !== "broad").map(t => {
    const d = doorsFor(t, S, P, today).shown;
    return { topic: t, count: d.length, examples: d.slice(0, 3).map(s => s.short) };
  }).filter(o => o.count);
}
function steps(S, P, today, order) {
  const out = [];
  if (doorsFor("broad", S, P, today).shown.length) out.push({ id: "broad", topic: "broad" });
  out.push({ id: "topics" });
  order.forEach(t => { if (t !== "broad" && P.topics.includes(t) && doorsFor(t, S, P, today).shown.length) out.push({ id: "t:" + t, topic: t }); });
  return out;
}

/* ---------- saved answers: validate, never trust ---------- */
const STATE_VERSION = 3;
const PROFILE_KEYS = ["name", "address", "email", "phone", "first", "last", "street", "street2", "city", "state", "zip"];
function blankState() {
  return { v: STATE_VERSION, step: null, done: false, states: [], statesAnswered: false, topics: [], door: {}, answers: {},
    profile: { name: "", address: "", email: "", phone: "", first: "", last: "", street: "", street2: "", city: "", state: "", zip: "" }, sheet: {}, filed: [], contact: { email: "", phone: "" }, seen: null, lastVisit: null, remindersOn: false };
}
// The old guided check (saved-state v2) stored answers by question position. This is the order it shipped with.
const V2_STEPS = { yn: { 1: "atm-surcharge", 2: "realpage-renters", 3: "apple-intelligence", 4: "goodrx" },
  multi: { 5: ["kroger-rx", "davita-breach", "tenet-pixel", "prime-pixel", "columbia-breach"],
    6: ["hyundai-kia-acu", "hyundai-kia-acu", "sonata-phev-battery", "progressive-co-total-loss"],
    7: ["bofa-efta", "equifax-score", "merrill-edge-sweep", "vanilla-gift-card"],
    8: ["elanco-flea-tick", "bigelow-tea", "knotts-great-america", "costa-florida", "thinkware-dashcam", "high5-games"] } };
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max || 500) : "");
const ANS = new Set(["yes", "no", "unsure"]);
// Keys taken from saved data become property names here. JSON.parse makes "__proto__" an ordinary key, but assigning
// it (P.answers[key] = {...}) would set the object's prototype instead, so these three are never copied.
const UNSAFE_KEY = new Set(["__proto__", "constructor", "prototype"]);
const entries = o => Object.entries(o).filter(([k]) => !UNSAFE_KEY.has(k));
function sanitizeState(raw, today) {
  const P = blankState();
  if (!isObj(raw)) return P;
  try {
    P.done = raw.done === true;
    P.step = typeof raw.step === "string" ? raw.step.slice(0, 40) : null;
    P.states = Array.isArray(raw.states) ? [...new Set(raw.states.filter(c => typeof c === "string" && /^[A-Z]{2}$/.test(c)))] : [];
    P.statesAnswered = raw.statesAnswered === true || P.states.length > 0;
    P.topics = Array.isArray(raw.topics) ? [...new Set(raw.topics.filter(t => typeof t === "string" && /^[a-z]{2,20}$/.test(t)))] : [];
    if (isObj(raw.door)) entries(raw.door).forEach(([k, v]) => { if ((v === "yes" || v === "unsure") && k.length < 80) P.door[k] = v; });
    if (isObj(raw.answers)) entries(raw.answers).forEach(([sid, a]) => {
      if (isObj(a)) { const o = {}; entries(a).forEach(([k, v]) => { if (ANS.has(v)) o[k] = v; }); P.answers[sid] = o; }
      else if (Array.isArray(a)) P.answers[sid] = { _byIndex: a.map(v => (ANS.has(v) ? v : null)) };
    });
    // name and address are single lines (the web app's form); the rest are the separate fields claim forms ask for.
    if (isObj(raw.profile)) PROFILE_KEYS.forEach(k => { P.profile[k] = str(raw.profile[k], 300); });
    if (isObj(raw.sheet)) entries(raw.sheet).forEach(([sid, o]) => {
      if (!isObj(o)) return; const c = {};
      entries(o).forEach(([k, v]) => { if (typeof v === "string") c[PAYISH_KEY.test(k) ? "pay" : k] = v.slice(0, 1000); });
      P.sheet[sid] = c;
    });
    if (Array.isArray(raw.filed)) {
      const seen = new Set();
      raw.filed.forEach(f => {
        if (!isObj(f) || typeof f.sid !== "string" || seen.has(f.sid)) return; seen.add(f.sid);
        const amt = typeof f.paidAmt === "number" && isFinite(f.paidAmt) && f.paidAmt >= 0 ? f.paidAmt : null;
        P.filed.push({ sid: f.sid, filedOn: isDay(f.filedOn) ? f.filedOn : today, conf: str(f.conf, 120), pay: str(f.pay || f.payment_method, 40),
          expiry: isDay(f.expiry) ? f.expiry : "", paid: f.paid === true, paidAmt: f.paid === true ? amt : null,
          // A snapshot taken when filing, so the claim stays trackable after the settlement leaves the list.
          name: str(f.name, 160), administrator: str(f.administrator, 80),
          officialUrl: typeof f.officialUrl === "string" && /^https:\/\/[^\s<>"]+$/.test(f.officialUrl) ? f.officialUrl.slice(0, 300) : "" });
      });
    }
    if (isObj(raw.contact)) { P.contact.email = str(raw.contact.email, 200); P.contact.phone = str(raw.contact.phone, 40); }
    P.seen = Array.isArray(raw.seen) ? raw.seen.filter(x => typeof x === "string") : null;
    P.lastVisit = isDay(raw.lastVisit) ? raw.lastVisit : null;
    P.remindersOn = raw.remindersOn === true;
    if (raw.v !== STATE_VERSION) {  // v2 guided-check answers
      if (isObj(raw.yn)) entries(raw.yn).forEach(([i, v]) => { const sid = V2_STEPS.yn[i]; if (typeof sid === "string" && (v === "yes" || v === "unsure")) P.door[sid] = v; });
      if (isObj(raw.multi)) entries(raw.multi).forEach(([i, ks]) => { const opts = V2_STEPS.multi[i]; if (Array.isArray(opts) && Array.isArray(ks)) ks.forEach(k => { if (Number.isInteger(k) && typeof opts[k] === "string") P.door[opts[k]] = "yes"; }); });
      P.step = null;
    }
  } catch (e) {
    const keep = P.filed; const fresh = blankState(); fresh.filed = keep; return fresh;
  }
  return P;
}
// Second half of loading saved answers: needs the settlements, to map old position-keyed answers and derive topics.
function finishState(P, S) {
  const byId = new Map(S.map(s => [s.id, s]));
  Object.entries(P.answers).forEach(([sid, a]) => {
    if (!a._byIndex) return;
    const s = byId.get(sid), o = {};
    if (s) a._byIndex.forEach((v, i) => { if (v && s.questions[i]) o[qkey(s.questions[i])] = v; });
    P.answers[sid] = o;
  });
  Object.keys(P.door).forEach(sid => { const s = byId.get(sid); if (s && s.door && s.door.group !== "broad" && !P.topics.includes(s.door.group)) P.topics.push(s.door.group); });
  return P;
}

/* ---------- paperwork: what the basic payment takes ---------- */
// Every record carries a level set in review (settlement.schema.json "paperwork"). This is the one place its words and
// colour live, so the app, the website and the web app all say the same thing. The words go no further than every
// record's proofDetail does: "no receipts" (Easy), "some details" such as a notice ID or serial number (Moderate),
// "documents required" (Thorough). color is a tone every surface has: good (green), info (blue), warn (amber). rank
// sorts easiest first. raise: documents can raise the payment, said as raiseText.
const PAPERWORK = {
  easy: { label: "Easy", text: "No receipts needed", color: "good", rank: 0 },
  moderate: { label: "Moderate", text: "Some details needed", color: "info", rank: 1 },
  thorough: { label: "Thorough", text: "Documents required", color: "warn", rank: 2 }
};
const PAPERWORK_LEVELS = Object.keys(PAPERWORK);
function paperwork(s) {
  const p = s && s.paperwork, d = p && Object.prototype.hasOwnProperty.call(PAPERWORK, p.level) ? PAPERWORK[p.level] : null;
  if (!d) return null;
  const raise = p.docsRaise === true;
  return { level: p.level, label: d.label, text: d.text, line: `${d.label}: ${d.text[0].toLowerCase()}${d.text.slice(1)}`, color: d.color, rank: d.rank,
    raise, raiseText: raise ? "Receipts can raise your payment" : "" };
}

/* ---------- the payout line on each card ---------- */
// When the notice says amounts go up or down with the number of claims, "$25 per iPhone" is an estimate, so it
// reads "About $25 per iPhone". Fixed amounts ("$20") and lines that already qualify themselves stay as they are.
// Whole words only ("independent ATMs" and "projected sold adjustment" say nothing about the amount changing), and
// not when the payout says it doesn't change ("fixed amounts with no pro rata reduction").
const VARIES = /\bpro ?rata\b|\b(increase|decrease)[ds]?\b|\badjust(s|ed)?\b|\bdepend(s|ing)?\b|\bestimat(e|ed|es)\b|\bnumber of (claims|valid)\b/i;
const DOESNT_VARY = /\b(no|not|never|without)\b[^.;]{0,20}?\b(pro ?rata|reduc\w*|adjust\w*|increase\w*|decrease\w*)[^.;]*/gi;
function estLabel(s) {
  const t = (s && s.est && s.est.text) || "";
  if (!t || /^(about|est|up to|around|roughly|approx)|not set|share|based on|depends/i.test(t)) return t;
  return VARIES.test(String((s && s.payout) || "").replace(DOESNT_VARY, " ")) ? "About " + t : t;
}

/* ---------- money typed by people ---------- */
// "$24.50", "1,200.00", "24,50" (decimal comma) and "USD 30" all read as amounts; anything else is rejected
// rather than guessed ("1,200.00" used to become $1, and "Infinity" was accepted).
function parseMoney(input) {
  let t = String(input == null ? "" : input).trim().replace(/^(usd|us\$)/i, "").replace(/usd$/i, "").replace(/[$\s]/g, "");
  if (!t) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(t)) t = t.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(",", ".");
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  const v = Number(t);
  return isFinite(v) && v >= 0 && v < 1e7 ? Math.round(v * 100) / 100 : null;
}

/* ---------- search ---------- */
const STOP = new Set("a an the of and or for in on at to my i me we our your you with by from is are was were be do did have has had it its this that any some about get got settlement settlements class action lawsuit lawsuits case claim claims".split(" "));
function buildIndex(S, synonyms) {
  const recs = S.map(s => {
    const fields = [[5, [s.short].concat(s.aliases)], [4, [s.name]], [3, [s.door && s.door.label, s.caption]],
      [2, [s.category, s.door && s.door.note, s.administrator]], [1, (s.whosIn || []).concat(s.needs || [])]];
    const tok = new Map(), phrases = [];
    const put = (k, w) => { if (k && !STOP.has(k) && !/^[a-z]$/.test(k)) tok.set(k, Math.max(tok.get(k) || 0, w)); };
    fields.forEach(([w, list]) => list.filter(Boolean).forEach(t => {
      const ws = stems(t); ws.forEach(x => put(x, w));
      if (w >= 3 && ws.length) { phrases.push(ws.join(" ")); if (ws.length > 1) put(ws.join(""), w); }
    }));
    return { s, tok, phrases };
  });
  const vocab = new Set(); recs.forEach(r => r.tok.forEach((_, k) => vocab.add(k)));
  const syn = new Map();
  Object.entries(synonyms || {}).forEach(([k, v]) => { if (Array.isArray(v)) syn.set(stems(k).join(" "), v.map(x => stems(x).join(" ")).filter(Boolean)); });
  return { recs, vocab, syn };
}
function altScore(alt, r) {
  const parts = alt.split(" ");
  if (parts.length === 1) return r.tok.get(alt) || 0;
  let w = Infinity;
  for (const p of parts) { if (STOP.has(p) || /^[a-z]$/.test(p)) continue; const t = r.tok.get(p); if (!t) return 0; w = Math.min(w, t); }
  if (w === Infinity) return 0;
  return w * (r.phrases.some(ph => (" " + ph + " ").includes(" " + alt + " ")) ? 1.2 : 0.9);
}
// Bounded Damerau-Levenshtein: returns the distance, or -1 if it's over the limit.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return -1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v); rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return -1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length] <= max ? prev[b.length] : -1;
}
function parseQuery(q, ix) {
  const ws = stems(q), slots = [];
  const compact = ws.filter(w => !STOP.has(w)).join("");
  if (ws.length > 1 && compact.length > 3 && ix.vocab.has(compact)) return { slots: [{ text: compact, alts: [compact] }], full: ws.join(" ") };
  for (let i = 0; i < ws.length;) {
    let took = 0;
    for (let len = Math.min(4, ws.length - i); len >= 2 && !took; len--) {
      const ph = ws.slice(i, i + len).join(" ");
      if (ix.syn.has(ph)) { slots.push({ text: ph, alts: [ph].concat(ix.syn.get(ph)) }); took = len; }
    }
    if (took) { i += took; continue; }
    const w = ws[i++];
    if (!STOP.has(w) && !/^[a-z]$/.test(w)) slots.push({ text: w, alts: [w].concat(ix.syn.get(w) || []) });
  }
  return { slots, full: ws.join(" ") };
}
// Whole words, synonyms, typo tolerance and as-you-type prefixes. Typos and prefixes are only tried for a word
// nothing matches exactly, so "car" never turns into "card", and "gas" never matches inside "Vegas".
function search(q, ix, typing) {
  const { slots, full } = parseQuery(q, ix);
  if (!slots.length) return { empty: true, best: [], partial: [], fixes: [] };
  const fixes = [];
  const exp = slots.map((sl, i) => {
    const hit = ix.recs.some(r => sl.alts.some(a => altScore(a, r) > 0));
    const extra = [];
    if (!hit && !sl.text.includes(" ")) {
      const w = sl.text;
      if (w.length >= 4) ix.vocab.forEach(v => { if (v[0] === w[0] && v.length >= 3 && !/^\d+$/.test(v)) { const d = editDistance(w, v, w.length >= 8 ? 2 : 1); if (d > 0) extra.push({ alt: v, f: d === 1 ? 0.75 : 0.6 }); } });
      if (typing && i === slots.length - 1 && w.length >= 2) ix.vocab.forEach(v => { if (v.length > w.length && v.startsWith(w)) extra.push({ alt: v, f: 0.8, prefix: true }); });
      if (extra.length && !typing) fixes.push({ from: w, to: extra.slice().sort((a, b) => b.f - a.f)[0].alt });
    }
    return Object.assign({}, sl, { extra });
  });
  const res = [];
  ix.recs.forEach(r => {
    let matched = 0, exact = 0, score = 0;
    exp.forEach(sl => {
      let best = 0, sure = 0;
      sl.alts.forEach((a, k) => { sure = Math.max(sure, altScore(a, r) * (k ? 0.85 : 1)); });
      best = sure;
      sl.extra.forEach(e => { best = Math.max(best, altScore(e.alt, r) * e.f); });
      if (best > 0) { matched++; score += best; }
      if (sure > 0) exact++;
    });
    if (!matched) return;
    r.phrases.forEach(ph => { if (ph === full) score += 6; else if ((" " + ph + " ").includes(" " + full + " ")) score += 2; });
    res.push({ s: r.s, coverage: matched / slots.length, exact, score });
  });
  res.sort((a, b) => b.coverage - a.coverage || b.score - a.score);
  const best = res.filter(x => x.coverage === 1);
  // Partial matches only when nothing matches the whole search; otherwise they're noise. A partial match needs at
  // least one word that matched as typed: "six flags" matching only "flat" by typo is noise.
  const partial = best.length ? [] : res.filter(x => x.coverage >= 0.5 && x.exact > 0);
  return { empty: false, best, partial, fixes };
}

/* ---------- letter and email checker ---------- */
const SHORTENERS = new Set("bit.ly tinyurl.com t.co goo.gl ow.ly is.gd buff.ly rebrand.ly cutt.ly shorturl.at tiny.cc rb.gy lnkd.in s.id t.ly bl.ink short.io tr.im v.gd qrco.de x.co shorturl.com tiny.one surl.li".split(" "));
const NEWS_HOSTS = ["topclassactions.com", "openclassactions.com", "classaction.org", "claimdepot.com"];
const TLDS = new Set(("com org net gov edu mil int info biz io co us me ly xyz top site online club shop store live app dev page link click pro vip win " +
  "work today news email support help claims legal law money finance loan cash credit bank best tech space website icu buzz fun rest bar " +
  "life world global group services solutions center network digital zone one gold mobi name tv cc ws la ai cloud").split(" "));
const FILE_EXT = new Set("pdf doc docx xls xlsx csv txt jpg jpeg png gif zip htm html".split(" "));
function hostish(h) {
  const parts = h.split(".");
  if (parts.length < 2 || parts.some(p => !/^[a-z0-9-]+$/.test(p) || !p)) return false;
  const tld = parts[parts.length - 1];
  return !FILE_EXT.has(tld) && /^[a-z]{2,24}$/.test(tld) && (tld.length === 2 || TLDS.has(tld)) && parts[parts.length - 2].length >= 2;
}
const offHost = s => { try { return s.officialUrl ? new URL(s.officialUrl).hostname.replace(/^www\./, "").toLowerCase() : null; } catch (e) { return null; } };
// The other hosts the official site sends people to for filing (claimHosts, listed in seeds.json from the
// official site's own claim link): a real notice or the official site's "File a claim" button can link there, so they aren't
// look-alikes.
const claimHostsOf = s => { const off = offHost(s); return siteHosts(s).filter(h => h !== off); };
const onHost = (host, h) => host === h || host.endsWith("." + h);
// The host a browser would really go to, in its ASCII (punycode) form: "settlemént.com" is "xn--settlemnt-f4a.com".
// A host that can't be parsed but has non-ASCII letters is kept as written, so it still reads as a look-alike.
function realHost(s) {
  try { return new URL("https://" + s).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, ""); }
  catch (e) { return /[^\x00-\x7f]|xn--/.test(s) ? s.replace(/^www\./, "").replace(/\.$/, "") : null; }
}
// Accented letters, or letters from another alphabet, in a web address: made to look like an ordinary one.
const lookAlike = host => /(^|\.)xn--|[^\x00-\x7f]/.test(host);
const shapeOk = host => hostish(host.replace(/[^\x00-\x7f]/g, "a"));
const decode = s => { try { return decodeURIComponent(s); } catch (e) { return s; } };
// Letters of any alphabet, accents typed as separate marks, invisible format characters and any kind of dash: the
// browser turns them all into some address, so they're all read here.
const DOMAINISH = /^(www\.)?[\p{L}\p{M}\p{N}\p{Cf}\p{Pd}−]+(\.[\p{L}\p{M}\p{N}\p{Cf}\p{Pd}−]+)+(:\d+)?([/?#].*)?$/u;
// Links are read from the text as written, not the folded text: folding strips accents, which turned
// "goodrxprivacysettlemént.com" into the official address.
function findLinks(text) {
  const out = [], seen = new Set();
  String(text == null ? "" : text).normalize("NFC").split(/[\s<>()[\]{}"“”„″«»]+/u).forEach(chunk => {
    let raw = chunk.toLowerCase().replace(/[。．｡]/gu, ".").replace(/^[^\p{L}\p{N}]+/u, "").replace(/['’]s$/u, "").replace(/[.,;:!?'’*…]+$/u, "");
    const at = raw.search(/https?:\/\//);
    if (at > 0) raw = raw.slice(at);  // "site:https://…"
    if (!raw || !raw.includes(".")) return;
    let host = null, disguise = null, shown = null;
    if (/^https?:\/\//.test(raw)) {
      let u; try { u = new URL(raw); } catch (e) { u = null; }
      shown = raw.replace(/^https?:\/\//, "").split(/[/?#]/)[0].replace(/^.*@/, "").replace(/:\d*$/, "");
      host = u ? realHost(u.hostname) : realHost(shown);
      if (!host) return;
      const user = u && u.username ? decode(u.username) : "";
      if (user && hostish(realHost(user) || "")) disguise = user;
    } else if (/^[^@/]+@[^@/]+$/.test(raw)) {
      const [local, dom] = raw.split("@"), lh = realHost(local), dh = realHost(dom);
      if (lh && hostish(lh)) { disguise = local; host = dh; shown = dom; }
      else if (dh && shapeOk(dh)) { host = dh; shown = dom; } else return;
    } else if (DOMAINISH.test(raw)) {
      shown = raw.split(/[/?#:]/)[0];
      host = realHost(shown);
      if (!host || (!SHORTENERS.has(host) && !shapeOk(host))) return;
    } else return;
    if (!host || seen.has(host)) return; seen.add(host);
    shown = (shown || host).replace(/^www\./, "").replace(/\.$/, "");
    out.push({ raw, host, disguise, lookalike: lookAlike(host) ? shown : null });
  });
  return out;
}
// Requests only count as requests: "we will never ask for your password" is a good sign, not a red flag.
const ASKS = [
  { code: "fee", tone: "bad", re: /\b(processing|release|handling|admin(istrative|istration)?|service|transfer|verification|activation|unlock(ing)?|delivery|clearance|tax|claim) (fee|charge)s?\b|\bpay (a |an |any |the )?(small |one-time |nominal |\$\s?[\d.,]+ )?(fee|charge)\b|\b(fee|charge) of \$\s?\d|\$\s?\d[\d,]*(\.\d\d)? (fee|charge)\b|\bfee to (receive|release|claim|process|get|unlock)\b/,
    text: "Asks you to pay a fee. Real settlements never charge you to get paid.", good: "Says there's no fee to file, as real notices do." },
  { code: "password", tone: "bad", re: /\b(password|passcode|pass code)s?\b|\b(online banking|bank|bank account) (login|log-in|username|user name|credentials)\b|\b(bank|debit card|atm|card) pin\b/,
    text: "Asks for a password or bank login. No settlement ever needs that.", good: "Warns you not to share passwords, as real notices do." },
  { code: "paymethod", tone: "bad", re: /\b(buy|purchase|send|pay (with|using|by|in)|in the form of|load)\b[^.]{0,40}\bgift ?cards?\b|\bwire (transfer|the|money|funds|payment)\b|\bwestern union\b|\bmoneygram\b|\b(pay|send|deposit|transfer)\b[^.]{0,30}\b(bitcoin|btc|crypto(currency)?|usdt|tether|ethereum)\b/,
    text: "Asks you to pay by gift card, wire transfer or crypto. That's a scam pattern." },
  { code: "ssn", tone: "meh", re: /\bsocial security( number)?s?\b|\bssn\b|\bitin\b|\btax id(entification)?( number)?\b/,
    text: "Asks for your Social Security number. Most consumer settlements don't need it; only give it on the official site, if at all.", good: "Warns you not to share your Social Security number." },
  { code: "bankdetails", tone: "meh", re: /\b(bank account|routing|checking account|account and routing) numbers?\b/,
    text: "Asks for bank account details. Only enter those on the official site, never by reply." },
  // A phone number to call or text, in a sentence about getting paid or confirming something. "Questions? Call
  // 1-800-…" on its own is how real notices list the administrator's line, so that alone doesn't count.
  { code: "phone", tone: "meh", re: /\b(call|text|phone|dial|contact)\b[^.]{0,50}?(\+?1[-. ]?)?\(?\b\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}\b|\btext\b[^.]{0,40}?\bto \d{5,6}\b/,
    ctx: /\bto (receive|get|claim|collect|release|unlock|activate|redeem|speed up|process)\b[^.]{0,30}?\b(payments?|payouts?|money|funds|checks?|cash|awards?|refunds?|compensation|deposits?|it|them)\b|\b(get|be|getting) paid\b|\b(payment|payout|verification|disbursement|release|refund) (desk|department|line|center|centre|team|hotline|office|agents?|specialists?|representatives?)\b|\b(verify|confirm|validate)\b/,
    text: "Asks you to call or text a phone number to get paid or to confirm your details. Settlement payments come through the official claim process, not a phone call; if you need to call, use the number on the official site, not this one." },
  { code: "identity", tone: "meh", re: /\b(date of birth|birth ?date|dob)\b|\bdriver'?s?'? licen[cs]e\b|\b(verify|confirm|validate|prove) (your |their )?identity\b|\bidentity verification\b|\bpassport number\b/,
    text: "Asks for your date of birth or driver's license, or to verify your identity. Those let someone pose as you; only enter them on the official site, if its claim form asks, never by phone, text or reply.",
    good: "Warns you not to share identity details, as real notices do." }
];
// Asking for these over the phone is the scam itself.
const BY_PHONE = ["identity", "ssn", "bankdetails", "password"];
const NEGATION = /\b(never|not|no|nobody|no one|don't|do not|doesn't|does not|won't|will not|cannot|can't|without|nor)\b/;
// "We'll never ask for your Social Security number, date of birth or bank login": the list after the comma is still
// under "never", unless that part asks for something itself.
const REQUEST_VERB = /\b(pay|send|call|text|give|provide|enter|confirm|verify|submit|reply|buy|purchase|wire|click|tap|visit|go to|update|share|upload|deposit|transfer|load|email|mail|fill)\b/;
function scanRequests(text) {
  const found = new Map();
  fold(text).split(/(?<=[.!?])\s+|\n+/).filter(Boolean).forEach(sentence => {
    // Odd entries are the separators, so a negation only carries over a comma or colon, not "but" or "unless".
    const parts = sentence.split(/([:;,](?=\s)|\b(?:but|unless|until|otherwise|or else)\b)/);
    let carry = false;
    for (let i = 0; i < parts.length; i += 2) {
      const clause = parts[i], listed = carry && i > 0 && /^[:,]$/.test(parts[i - 1]);
      let negatedHere = false;
      if (clause) ASKS.forEach(a => {
        const m = clause.match(a.re); if (!m) return;
        if (a.ctx && !a.ctx.test(sentence)) return;
        const before = clause.slice(0, m.index);
        const negated = (NEGATION.test(before) && !/\bif (you )?(do not|don't|fail to|never)\b/.test(before)) || (listed && !REQUEST_VERB.test(before));
        if (negated) negatedHere = true;
        const prev = found.get(a.code);
        if (!negated) found.set(a.code, { a, negated: false });
        else if (!prev) found.set(a.code, { a, negated: true });
      });
      carry = negatedHere;
    }
  });
  return [...found.values()];
}
// Federal case numbers compared without the office prefix: a case reassigned within a district changes
// "4:23-cv-00501" to "3:23-cv-00501", and notices often show both.
const docket = s => { const m = fold(s).match(/\b(\d{1,2}):(\d{2})-?([a-z]{2,4})-?0*(\d{1,6})\b/); return m ? `${m[2]}-${m[3]}-${+m[4]}` : null; };
function mentions(text, S, hosts) {
  const t = fold(text), toks = " " + stems(text).join(" ") + " ", flat = t.replace(/[^a-z0-9]/g, "");
  const dk = new Set(); (t.match(/\b\d{1,2}:\d{2}-?[a-z]{2,4}-?\d{1,6}\b/g) || []).forEach(x => dk.add(docket(x)));
  // A claim-form host only one settlement uses identifies it as well as its official site does; a shared one (an
  // administrator's form site used by many cases) doesn't.
  const shared = new Map(); S.forEach(s => claimHostsOf(s).forEach(h => shared.set(h, (shared.get(h) || 0) + 1)));
  const out = [];
  S.forEach(s => {
    const why = []; let score = 0, strong = false;
    if (s.caseNo) {
      const d = docket(s.caseNo), c = fold(s.caseNo).replace(/[^a-z0-9]/g, "");
      if ((d && dk.has(d)) || (!d && c.length >= 6 && flat.includes(c))) { score += 10; strong = true; why.push("case number"); }
    }
    const own = [offHost(s)].concat(claimHostsOf(s).filter(h => shared.get(h) === 1)).filter(Boolean);
    if ((hosts || []).some(h => own.some(o => onHost(h, o)))) { score += 8; strong = true; why.push("official website"); }
    const hits = [], hitStems = new Set();
    (s.aliases || []).forEach(a => {
      const p = stems(a).join(" ");
      if (!p || hitStems.has(p) || !toks.includes(" " + p + " ")) return;
      hitStems.add(p); hits.push(a); score += (a.length > 6 || p.includes(" ")) ? 2 : 1;
    });
    if (hits.length) why.push(`the words ${hits.slice(0, 3).map(h => `“${h}”`).join(", ")}`);
    if (score >= 2) out.push({ s, strong, score, why });
  });
  return out.sort((a, b) => b.score - a.score);
}
function analyzeMessage(text, S) {
  const found = findLinks(text);
  const ment = mentions(text, S, found.map(l => l.host)), strongM = ment.filter(m => m.strong);
  const subject = (strongM[0] || ment[0] || {}).s || null;
  const offs = new Map(); S.forEach(s => { const h = offHost(s); if (h) offs.set(h, s); });
  const claims = new Map(); S.forEach(s => claimHostsOf(s).forEach(c => { if (!claims.has(c)) claims.set(c, []); claims.get(c).push(s); }));
  const mentionedBrands = ment.flatMap(m => (m.s.aliases || []).map(a => a.replace(/[^a-z0-9]/g, "")).concat([(offHost(m.s) || "").split(".")[0]])).filter(b => b.length >= 5);
  const h = subject && (strongM.length || ment.length === 1) ? offHost(subject) : null;
  const reasons = [], links = [], aside = new Set();
  // Sites a settlement is about (a notice for the Mixbook case says "purchases on mixbook.com"): named in the record's
  // own approved text. Mentioning one isn't sending people somewhere else to file.
  const ownText = s => [s.name, s.short].concat(s.whosIn || [], s.door ? [s.door.q, s.door.note] : [], (s.questions || []).map(q => q.q)).filter(Boolean).join(" ");
  found.forEach(l => {
    const official = [...offs.entries()].find(([o]) => onHost(l.host, o));
    const claim = official ? null : [...claims.entries()].find(([c]) => onHost(l.host, c));
    const embedsOfficial = [...offs.keys()].find(o => l.host !== o && !l.host.endsWith("." + o) && o.split(".")[0].length >= 6 && l.host.includes(o.split(".")[0]));
    let kind, tone, say, about;
    if (l.disguise) { kind = "disguised"; tone = "bad"; say = `The link is disguised: browsers ignore everything before “@”, so “${l.disguise}@…” really goes to ${l.host}.`; }
    else if (official) { kind = "official"; tone = "good"; say = `${l.host} is the official site for the ${official[1].short} settlement.`; }
    else if (claim && strongM.length && !claim[1].includes(strongM[0].s)) {
      const s = strongM[0].s, sh = offHost(s);
      kind = "other"; tone = "meh"; say = `${l.host} is where other settlements we track (${claim[1].slice(0, 3).map(x => x.short).join(", ")}) take claims, not ${s.short}. File through the official ${s.short} site${sh ? `, ${sh}` : ""}.`;
    } else if (claim) {
      const users = claim[1], s = (strongM.length ? [strongM[0].s] : ment.map(m => m.s)).find(x => users.includes(x)) || (users.length === 1 ? users[0] : null);
      kind = "official"; tone = "good";
      say = s ? `${l.host} is where the official ${s.short} settlement site sends people to file a claim.`
        : `${l.host} is where the official sites of settlements we track (${users.slice(0, 3).map(x => x.short).join(", ")}) send people to file a claim.`;
    }
    else if (l.lookalike) {
      kind = "lookalike"; tone = "bad";
      say = `${l.lookalike} is spelled with look-alike letters (accented, or from another alphabet), so it isn't the address it seems to be. It really goes to ${l.host}.${h ? ` The official ${subject.short} site is ${h}.` : ""}`;
    } else if (embedsOfficial) { kind = "lookalike"; tone = "bad"; say = `${l.host} is made to look like the official site (${embedsOfficial}) but goes somewhere else.`; }
    else if (SHORTENERS.has(l.host)) { kind = "short"; tone = "meh"; say = `${l.host} is a short link, so you can't see where it goes. Don't tap it; type the official address yourself.`; }
    else if (/\.gov$/.test(l.host)) { kind = "gov"; tone = "good"; say = `${l.host} is a U.S. government site.`; }
    else if (NEWS_HOSTS.some(h => l.host === h || l.host.endsWith("." + h))) { kind = "news"; tone = "meh"; say = `${l.host} is a news site about settlements, not where you file.`; }
    else if ((about = ment.map(m => m.s).find(x => findLinks(ownText(x)).some(o => o.host === l.host)))) {
      kind = "named"; tone = "meh"; say = `${l.host} is the site the ${about.short} settlement is about, not where you file. File only through the official site${offHost(about) ? `, ${offHost(about)}` : ""}.`;
      aside.add(say);
    }
    else if (mentionedBrands.some(b => l.host.replace(/[^a-z0-9]/g, "").includes(b)) && /settle|claim|payout|refund|class|lawsuit|payment|verify|award|compensat/.test(l.host)) {
      kind = "lookalike"; tone = "bad"; say = `${l.host} uses the company's name but isn't the official settlement site.`;
    } else if (strongM.length) {
      const s = strongM[0].s, sh = offHost(s);
      kind = "other"; tone = "bad"; say = `${l.host} is not the official ${s.short} settlement site${sh ? ` (${sh})` : ""}. A message that names the real case but sends you elsewhere is a common scam.`;
    } else { kind = "unknown"; tone = "meh"; say = `${l.host}: we can't confirm this link. Don't enter information there.`; }
    links.push(Object.assign({ kind }, l)); reasons.push({ tone, text: say });
  });
  const asks = scanRequests(text), asked = new Set(asks.filter(x => !x.negated).map(x => x.a.code));
  asks.forEach(({ a, negated }) => {
    if (negated) { if (a.good) reasons.push({ tone: "good", text: a.good }); }
    else reasons.push({ tone: a.tone, text: a.text });
  });
  if (asked.has("phone") && BY_PHONE.some(c => asked.has(c))) reasons.push({ tone: "bad", text: "Asks you to call a number and give personal details over the phone. That's a common scam; give those details only on the official claim form." });
  const names = ms => ms.slice(0, 4).map(m => m.s.short).join(", ");
  if (strongM.length) {
    const also = ment.filter(m => m.s !== strongM[0].s);
    reasons.unshift({ tone: "good", text: `It names a real settlement we track, ${strongM[0].s.short}, by its ${strongM[0].why.filter(w => !w.startsWith("the words")).join(" and ")}.${also.length ? ` It also mentions ${names(also)}.` : ""}` });
  } else if (ment.length === 1) reasons.unshift({ tone: "meh", text: `It may be about ${ment[0].s.short} (it uses ${ment[0].why.join(", ")}), but it doesn't give the case number or the official website, so we can't confirm it.` });
  else if (ment.length > 1) reasons.unshift({ tone: "meh", text: `It mentions ${ment.length} settlements we track (${names(ment)}), but gives no case number or official website, so we can't tell which one, if any, it's really about.` });
  else reasons.unshift({ tone: "meh", text: "We couldn't match this to a settlement we track. A real notice names the court and the case number; look those up yourself before clicking anything." });
  if (subject && !links.length && (strongM.length || ment.length === 1)) reasons.push({ tone: "meh", text: `No links found${strongM.length ? ", and anyone can copy a case number, so we can't confirm it" : ""}. To file, type the official address yourself: ${h || "the official site isn't up yet"}.` });
  const bad = reasons.some(r => r.tone === "bad"), meh = reasons.some(r => r.tone === "meh" && !aside.has(r.text) && !/mentions \d+ settlements|No links found/.test(r.text));
  // "Looks real" needs a link to check, and every link going to the official site (or a .gov one): a case number
  // alone is public, and copying it is how a scam borrows a real case.
  const kind = bad ? "scam" : strongM.length && !meh && links.some(l => l.kind === "official") && links.every(l => l.kind === "official" || l.kind === "gov" || l.kind === "named") ? "real" : "unclear";
  if (kind === "unclear" && strongM.length && !meh && links.length) reasons.push({ tone: "meh", text: `None of its links go to the official site${h ? ` (${h})` : ""}, so we can't confirm it.` });
  // Lead with what decided the verdict.
  const order = kind === "scam" ? { bad: 0, meh: 1, good: 2 } : kind === "real" ? { good: 0, meh: 1, bad: 2 } : { meh: 0, bad: 1, good: 2 };
  reasons.sort((a, b) => order[a.tone] - order[b.tone]);
  const headline = kind === "scam" ? "Likely a scam" : kind === "real" ? "Looks real" : "Can't tell from this message";
  const advice = kind === "scam" ? `Don't tap its links, reply or pay anything.${h ? ` The real ${subject.short} settlement site is ${h}. Type it into your browser yourself.` : ""}`
    : kind === "real" ? `Still, type ${h || "the official address"} into your browser yourself rather than tapping the link.`
    : `${links.length ? "Don't enter information through its links." : "Don't call, reply or send anything it asks for."}${h ? ` If it's about ${subject.short}, the official site is ${h}; type it yourself.` : " Search for the company below, or look up the case on the court's website."}`;
  return { kind, headline, advice, reasons, links, mentions: ment };
}

/* ---------- addresses: state codes and places from ZIP codes (all offline) ---------- */
// The US Postal Service's state codes: the 50 states and DC, the territories, the armed forces' mail codes, and the
// freely associated states it delivers to.
const US_STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi",
  MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia",
  AS: "American Samoa", GU: "Guam", MP: "Northern Mariana Islands", PR: "Puerto Rico", VI: "U.S. Virgin Islands",
  AA: "Armed Forces Americas", AE: "Armed Forces Europe", AP: "Armed Forces Pacific", FM: "Micronesia", MH: "Marshall Islands", PW: "Palau" };
const STATE_BY_NAME = Object.create(null);
Object.keys(US_STATES).forEach(c => { STATE_BY_NAME[fold(US_STATES[c]).replace(/[^a-z]/g, "")] = c; });
Object.assign(STATE_BY_NAME, { washingtondc: "DC", virginislands: "VI", usvi: "VI" });
const isStateCode = v => typeof v === "string" && Object.prototype.hasOwnProperty.call(US_STATES, v.trim().toUpperCase());
// What someone typed (or the phone's AutoFill put) in a State field, as the 2-letter code when it clearly is one: "ny",
// " NY " and "New York" all read as NY. Anything else comes back as typed, in capitals, so the form can say it doesn't fit.
function stateCode(v) {
  const s = String(v == null ? "" : v);
  if (isStateCode(s)) return s.trim().toUpperCase();
  return STATE_BY_NAME[fold(s).replace(/[^a-z]/g, "")] || s.toUpperCase();
}
// "10001", "10001-1234" and "100011234" are all ZIP code 10001 (a ZIP+4 is looked up by its first 5 digits).
function zip5(v) {
  const m = /^\s*(\d{5})(?:[-\s]?\d{4})?\s*$/.exec(String(v == null ? "" : v));
  return m ? m[1] : "";
}
// The place a ZIP code belongs to, { city, state }, from the packed table built by
// claimwell-app/scripts/build-zip-table.js (GeoNames data; that script describes the format). null when the ZIP code
// isn't in it. It reads only the part of the table that can hold the ZIP code, so a lookup is quick even on a slow phone.
let zipWords = { table: null, map: null };
function zipPlace(table, zip) {
  const z = zip5(zip);
  if (!z || typeof table !== "string") return null;
  const want = Number(z), n = table.length;
  let i = table.indexOf("|");
  const num = () => { let v = 0, c; while (i < n && (c = table.charCodeAt(i)) >= 48 && c <= 57) { v = v * 10 + c - 48; i++; } return v; };
  const nameEnd = c => (c >= 48 && c <= 57) || c === 44 || c === 58 || c === 124;  // a digit , : |
  while (i >= 0 && i < n) {
    const state = table.substr(i + 1, 2);
    i += 3;
    const max = num(); i++;  // past ";"
    if (want <= max) {
      let prev = 0;
      while (i < n && table.charCodeAt(i) !== 124) {
        const first = prev + num(); prev = first;
        if (first > want) break;  // places are in order of their first ZIP code, so it isn't further on
        let last = first, hit = first === want;
        while (i < n && (table[i] === "," || table[i] === ":")) {
          const run = table[i++] === ":", k = num();
          if (run ? want > last && want <= last + k : last + k === want) hit = true;
          last += k;
        }
        const start = i;
        while (i < n && !nameEnd(table.charCodeAt(i))) i++;
        if (hit) return { city: unpackName(table, table.slice(start, i)), state };
      }
    }
    i = table.indexOf("|", i);
  }
  return null;
}
function unpackName(table, name) {
  if (zipWords.table !== table) {
    const map = Object.create(null);
    table.slice(0, Math.max(0, table.indexOf("|"))).split(",").forEach(w => { if (w.length > 1) map[w[0]] = w.slice(1); });
    zipWords = { table, map };
  }
  let out = "";
  for (const c of name) out += zipWords.map[c] || c;
  return out;
}
// Which of city and state a ZIP code's place fills in: only ones that are empty, or still hold what an earlier ZIP code
// filled in this session (auto). Never anything the person typed. Returns just the fields to change.
function zipFill(profile, place, auto) {
  const out = {};
  if (!place) return out;
  const p = profile || {}, a = auto || {};
  const now = k => String(p[k] == null ? "" : p[k]).trim();
  const free = k => !now(k) || (typeof a[k] === "string" && a[k] !== "" && now(k) === a[k].trim());
  ["city", "state"].forEach(k => { if (place[k] && free(k) && now(k) !== place[k]) out[k] = place[k]; });
  return out;
}
// A city name reduced to what matters for comparing: no case, accents, punctuation or spaces, and the usual short forms
// spelled out ("St. Louis" and "Saint Louis", "Mt Vernon" and "Mount Vernon", "Mc Lean" and "McLean" all match).
const CITY_WORDS = { st: "saint", ste: "sainte", mt: "mount", ft: "fort", pt: "point", e: "east", w: "west", n: "north", s: "south" };
const cityKey = s => fold(s).replace(/[^a-z0-9]+/g, " ").trim().split(" ").map(w => CITY_WORDS[w] || w).join("");
// When the city or state saved with a ZIP code isn't where that ZIP code is: say the ZIP code changed on a later visit,
// and the city and state the person typed stayed put (zipFill never replaces them). null when they fit, when there's
// nothing to compare, or when the ZIP code isn't one we know. The state is compared exactly. The city loosely, and since
// a ZIP code can cover several towns, a different city in the right state may be right: that only gets the softer
// "usually". Nothing changes unless the person taps to use the ZIP code's place.
function zipMismatch(profile, place) {
  const p = profile || {}, zip = zip5(p.zip);
  if (!place || !zip) return null;
  const city = String(p.city == null ? "" : p.city).trim(), state = String(p.state == null ? "" : p.state).trim().toUpperCase();
  const stateOff = !!state && state !== place.state, cityOff = !!city && cityKey(city) !== cityKey(place.city);
  if (!stateOff && !cityOff) return null;
  const where = `${place.city}, ${place.state}`;
  return { kind: stateOff ? "state" : "city", zip, place: { city: place.city, state: place.state },
    text: stateOff ? `${zip} is in ${where}.` : `${zip} is usually ${where}.` };
}

/* ---------- text read from a photo (the letter checker's scan) ---------- */
// The phone (Apple's Vision) and the website (Tesseract) give back a photo's text a line at a time, with a blank line
// between blocks. scanRequests reads sentence by sentence and treats a line break as the end of one, so a sentence the
// letter wrapped onto two lines has to be put back together: "We will never ask for your" / "password." would otherwise
// read as asking for a password. Joining too much is worse, though: a "never" or "don't" carries forward, so "Don't
// ignore this" / "Pay the $5 fee" joined into one sentence would read as "don't pay a fee". So a line joins the one
// before only when it plainly continues it:
//   - the line before stops where a sentence can't (a comma or dash, "the", "your", "and", "to", "will"...), or
//   - it starts in lower case or with a number or amount, and doesn't start with a request ("pay", "call", "verify"...).
// Otherwise, and for every list item and "From:"-style header, the line break stays. When unsure it stays, so the
// mistake it can make is calling out something a real notice says, never hiding what a scam asks for.
// A web address is only glued back together across a line break where it can't have ended (after "-", or after "."
// when the next line starts with "com/..."); a line starting with an address of its own is never glued onto one, so
// two links on two lines always stay two links.
const SCAN_LIGATURES = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };
const SCAN_LIST = /^(?:[•·▪◦●○■□►▸▶➢✓✔*–—-]\s|\(?\d{1,2}[.)]\s|\(?[a-z][.)]\s)/i;
const SCAN_HEADER = /^(?:from|to|cc|bcc|subject|date|sent|re|reply-to)\s*:/i;
const SCAN_OPEN_END = /(?:[,;:(\-–—/&+]|\b(?:a|an|the|your|my|our|their|its|of|for|to|and|or|nor|from|by|with|into|onto|than|if|because|via|per|including|between|will|would|can|could|may|might|must|shall|should))$/i;
const SCAN_ASKS = /^(?:pay|send|call|text|click|tap|verify|confirm|enter|provide|reply|respond|visit|go|buy|purchase|wire|submit|update|give|share|upload|deposit|transfer|e-?mail|fill|complete|log|sign|contact|dial|download|open|act|claim|redeem|activate|unlock|release)\b/i;
const SCAN_URL_END = /(?:https?:\/\/|\bwww\.)\S*$/i;
function tidyScan(text) {
  const clean = String(text == null ? "" : text).replace(/\r\n?/g, "\n").replace(/[ﬀ-ﬆ]/g, c => SCAN_LIGATURES[c] || c)
    .replace(/[\t   ]/g, " ");
  const join = (prev, cur) => {
    if (SCAN_LIST.test(cur) || SCAN_HEADER.test(cur)) return "\n";
    const url = prev.match(SCAN_URL_END), first = cur.split(" ")[0];
    if (url && !/^(?:https?:|www\.)/i.test(first) && /^[a-z0-9]/i.test(first)) {
      if (/[a-z0-9]-$/i.test(url[0])) return "";
      // After a dot, only the end of an address (".com/claim"): a line starting with a whole address ("other.com/pay")
      // after a sentence that ended with one stays a second link.
      if (/[a-z0-9]\.$/i.test(url[0]) && /^(?:com|org|net|gov|edu|us|info)(?:[/?#:]|[.,;)]?$)/i.test(first)) return "";
    }
    if (/[a-z]-$/i.test(prev) && /^[a-z]/.test(cur)) return "";   // a word broken with a hyphen: "class-" / "action"
    if (SCAN_OPEN_END.test(prev) || (/^[a-z0-9$€£(]/.test(cur) && !SCAN_ASKS.test(cur))) return " ";
    return "\n";
  };
  return clean.split(/\n[ \t]*\n+/).map(block => {
    const lines = block.split("\n").map(l => l.replace(/ {2,}/g, " ").trim()).filter(Boolean);
    return lines.reduce((out, cur, i) => (i ? out + join(lines[i - 1], cur) + cur : cur), "");
  }).filter(Boolean).join("\n\n");
}

/* ---------- calendar ---------- */
// Settlement dates as an .ics file people add to their own calendar, so reminders need no account and no server.
// Each event is { uid, date, title, description, url, alarms }, where alarms are days before the date (0 = that day),
// each going off at 9 a.m. local time.
function settlementEvents(s, today) {
  const st = effStatus(s, today), out = [];
  const description = [s.officialUrl ? `File on the official site: ${s.officialUrl}` : "",
    "Confirm the date on the official settlement site; it can change. Added from Classback, an independent guide."].filter(Boolean).join("\n\n");
  const add = (date, kind, title, alarms) => {
    if (isDay(date) && date >= today) out.push({ uid: `${s.id}-${kind}@claimwell`, date, title, description, url: s.officialUrl || null, alarms });
  };
  if (st === "soon") add(s.opens, "opens", `Claim form opens: ${s.name} settlement`, [0]);
  if (st === "open" || st === "soon") add(s.deadline, "deadline", `Claim deadline: ${s.name} settlement`, [7, 1]);
  if (st === "auto") add(s.deadline, "update", `Last day to update your details: ${s.name} settlement`, [7]);
  return out;
}
const icsEscape = v => String(v).replace(/[\\;,]/g, m => "\\" + m).replace(/\r\n|\r|\n/g, "\\n");
// Lines longer than 75 bytes are folded onto continuation lines that start with a space (RFC 5545).
function icsFold(line) {
  const parts = []; let cur = "", n = 0;
  for (const ch of line) {
    const c = ch.codePointAt(0), b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (n + b > (parts.length ? 74 : 75)) { parts.push(cur); cur = ""; n = 0; }
    cur += ch; n += b;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}
const nextDay = d => addDays(d, 1);
const alarmTrigger = days => days <= 0 ? "PT9H" : days === 1 ? "-PT15H" : `-P${days - 1}DT15H`;
function calendarFile(events, stamp) {
  const ymd = d => d.replace(/-/g, "");
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Classback//Settlement dates//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  (events || []).forEach(e => {
    if (!e || !isDay(e.date)) return;
    L.push("BEGIN:VEVENT", `UID:${String(e.uid).replace(/[^\w.@-]/g, "")}`, `DTSTAMP:${ymd(isDay(stamp) ? stamp : e.date)}T000000Z`,
      `DTSTART;VALUE=DATE:${ymd(e.date)}`, `DTEND;VALUE=DATE:${ymd(nextDay(e.date))}`, `SUMMARY:${icsEscape(e.title)}`, "TRANSP:TRANSPARENT");
    if (e.description) L.push(`DESCRIPTION:${icsEscape(e.description)}`);
    if (typeof e.url === "string" && /^https:\/\/\S+$/.test(e.url)) L.push(`URL:${e.url}`);
    (e.alarms || []).forEach(d => L.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEscape(e.title)}`, `TRIGGER:${alarmTrigger(d)}`, "END:VALARM"));
    L.push("END:VEVENT");
  });
  L.push("END:VCALENDAR");
  return L.map(icsFold).join("\r\n") + "\r\n";
}

return { isoDay, daysBetween, isDay, addDays, effStatus, fold, words, stems, validate, checkRecord, loadDocument, newerDocument, LIST_LIMITS, siteHosts, checkDownload, qkey, screenAnswers, verdict,
  eligibility, stateFits, classify, stateOptions, doorsFor, topicOptions, steps, STATE_VERSION, blankState, sanitizeState, finishState,
  parseMoney, estLabel, paperwork, PAPERWORK_LEVELS, buildIndex, search, editDistance, findLinks, scanRequests, mentions, analyzeMessage, tidyScan,
  peopleStrings, plainTextProblem, contactDetails, newContacts,
  settlementEvents, calendarFile, US_STATES, isStateCode, stateCode, zip5, zipPlace, zipFill, zipMismatch };
});
