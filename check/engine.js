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

// Not re-confirmed on its official site in 14 days: publish marks the record with its last checked day (staleSince) and
// keeps it listed, with a warning on its page. The quick check neither asks about one nor lists it until it's re-confirmed.
const unconfirmed = s => !!s && isDay(s.staleSince);

/* ---------- text ---------- */
// Lowercase, strip accents and invisible characters (zero-width spaces, soft hyphens: "P​ay the f­ee" is "pay the
// fee"), and turn the curly quotes and dashes phones insert into plain ones. Every mark (accents, and the ones that sit
// on a letter without showing, U+1DC4 or U+20D2) and every character a screen doesn't draw (variation selectors, the
// Mongolian and Khmer ones, tag characters) goes, so "S\uFE0Fend" is "send"; Hangul fillers and the blank Braille
// pattern, which show as a space, are read as one.
const BLANKISH = /[\u115f\u1160\u3164\uffa0\u2800]/g;
// The same text in one byte per character, when every character fits in one. A JavaScript engine keeps a string that was
// cut or rewritten from text holding a wider character (a curly quote, a long dash) two bytes wide even once that
// character is gone, and compiles each pattern again for such strings: a pasted letter's sentences, read in one byte,
// reuse the patterns every other message compiled. (The text itself is the same: a string read back from JSON is.)
const oneByte = s => (s.length > 12 && !/[^\x00-\xff]/.test(s) ? JSON.parse(JSON.stringify(s)) : s);
const foldMemo = [];
function fold(s) {
  const t = String(s == null ? "" : s);
  // (Plain ASCII holds nothing the steps below change but a backtick and capitals.)
  if (!/[^\x00-\x7f]/.test(t)) return t.replace(/`/g, "'").toLowerCase();
  // (An analysis folds the same long text more than once: the last few are kept.)
  if (t.length < 2000) return oneByte(fold0(t));
  for (const [k, v] of foldMemo) if (k === t) return v;
  const out = oneByte(fold0(t));
  foldMemo.unshift([t, out]); if (foldMemo.length > 3) foldMemo.pop();
  return out;
}
function fold0(s) {
  return s.replace(BLANKISH, " ").replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[‘’‚‛′`´ʻʼ]/g, "'").replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-").replace(/[   ]/g, " ").toLowerCase();
}
function words(s) {
  // "non-prescription" is one word, so it never matches a search for "prescription". "AT&T", "H&M" and "P&G" are one
  // word each ("att", "hm", "pg"); "Coffee Bean & Tea Leaf" is "coffee bean and tea leaf".
  return fold(s).replace(/\b([a-z]{1,2})\s*&\s*([a-z]{1,2})\b/g, "$1$2").replace(/&/g, " and ").replace(/\bnon-(?=[a-z])/g, "non").replace(/'s\b/g, "s").replace(/'/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
}
// Store names that end in "s" and aren't plurals: "Lowe's" (the store) is not "Lowe" (Lowe Engineers).
const STEM_KEEP = new Set(["lowes"]);
function stem(w) {
  if (STEM_KEEP.has(w)) return w;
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
// Only the phone numbers contactDetails finds, in the same order (read the same way, without the other kinds).
function contactPhones(text) {
  const t = String(text == null ? "" : text).normalize("NFKC");
  if (!/\d/.test(t)) return [];  // (every phone number holds a digit)
  return (t.replace(C_EMAIL, " ").match(C_PHONE) || []).map(m => { const d = m.replace(/[^0-9A-Za-z]/g, "").toUpperCase(); return d.length === 11 && d[0] === "1" ? d.slice(1) : d; });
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
const LIST_LIMITS = { aheadDays: 2, records: 5000, keep: 0.7 };
// When "most of the built-in settlements are still there" says anything about a list (checkDownload): with this many of
// them still live, and with fewer open settlements in the list than this.
const TOO_FEW = { live: 20, open: 10 };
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
// The fields of a settlement that send people somewhere: its official site, the other hosts its claim form uses, and
// its links (the claim form, the paper form, the Spanish page, the administrator's contact page).
const PINNED_FIELDS = ["officialUrl", "claimHosts", "claimUrl", "formPdf", "spanishUrl", "contactUrl"];
// A downloaded copy (r) of a built-in settlement (b) that changes its sites or the ways to reach someone: the download,
// except that the sites and links stay as built in, and so does each text field in which the download names a phone
// number, email address or site that neither the built-in text nor the built-in sites have (a whole field at a time:
// all of est, all of questions), so text can't point to a site only the download adds. A message template names the
// form fields (ready) it fills in, so those two stay together. Everything else comes from the download: the deadline,
// status, amounts, questions, caveat, sources and when it was checked. Null if the result still names a new way to
// reach someone, or (given the schema) doesn't fit the contract: the caller then keeps the whole built-in record.
function keepPinned(r, b, schema) {
  const out = Object.assign({}, r);
  const fromBuiltIn = k => { if (k in b) out[k] = b[k]; else delete out[k]; };
  PINNED_FIELDS.forEach(fromBuiltIn);
  const keep = new Set(newContacts(out, b).map(c => c.path.split(/[.[]/)[0]));
  if (keep.has("template") || keep.has("ready")) { keep.add("template"); keep.add("ready"); }
  keep.forEach(fromBuiltIn);
  if (newContacts(out, b).length || (schema && checkRecord(out, schema).length)) return null;
  return out;
}
// Whoever can change the published file (or the website) mustn't be able to send people to another site or another
// phone number, empty the list or freeze it. So, on top of newerDocument, a download is used only if it has at most
// 5000 records and isn't cut short: a list with fewer than 10 open settlements must still have most (70%) of the ones
// built into the app that haven't ended. That catches a broken publish of ours, an empty or cut-off list (the app has
// checked our signature by then). It's skipped once fewer than 20 of the built-in ones are still live: with a handful
// left, two that rightly left early would refuse every later list for good, and the app would never update again. One
// paid automatically counts as live until its last listed day (until), not forever. A built-in settlement
// keeps the sites it shipped with, and the ways to reach someone its shipped text names: when a downloaded copy points
// to another site, or its text adds a phone number, email address or site the shipped text doesn't have, the built-in
// sites, links and that text are kept and the rest (deadline, amounts, questions, caveat) comes from the download
// (keepPinned). Settlements the app didn't ship with are taken only if their text names no phone number or email
// address; they (and built-in ones that shipped without a site) are listed as unpinned so the claim form screen can
// treat their sites with more care. Given the schema, a record put together from the two is checked against it, and the
// whole built-in record is kept if it doesn't fit.
// Returns { ok, why, doc, unpinned: [ids], kept: [ids of built-in settlements whose sites, links and contact text were
// kept because the download changed their sites or contact details], dropped: [ids of downloaded-only records left out
// for naming a phone number or email] }.
function checkDownload(candidate, current, bundled, today, schema) {
  const no = why => ({ ok: false, why, doc: null, unpinned: [], kept: [], dropped: [] });
  const ahead = !!(candidate && candidate.generated && candidate.generated > addDays(today, LIST_LIMITS.aheadDays));
  if (!newerDocument(candidate, current, today)) return no(ahead ? "future" : "not newer");
  if (candidate.records.length + candidate.rejected.length > LIST_LIMITS.records) return no("too many");
  const base = new Map(((bundled && bundled.records) || []).map(r => [r.id, r]));
  const ids = new Set(candidate.records.map(r => r.id));
  const live = [...base.values()].filter(r => effStatus(r, today) !== "ended" && !(r.status === "auto" && isDay(r.until) && r.until < today));
  const missing = live.filter(r => !ids.has(r.id)).length;
  if (live.length >= TOO_FEW.live && candidate.records.filter(r => effStatus(r, today) === "open").length < TOO_FEW.open &&
    missing > Math.floor(live.length * (1 - LIST_LIMITS.keep))) return no("too few");
  const unpinned = [], kept = [], dropped = [];
  const records = [];
  candidate.records.forEach(r => {
    const b = base.get(r.id);
    if (!b) {
      if (peopleStrings(r).some(([, t]) => contactDetails(t).some(([k]) => k === "phone" || k === "email"))) { dropped.push(r.id); return; }
      unpinned.push(r.id); records.push(r); return;
    }
    const allowed = new Set(siteHosts(b)), hosts = siteHosts(r);
    if ((allowed.size && !hosts.every(h => allowed.has(h))) || newContacts(r, b).length) { kept.push(r.id); records.push(keepPinned(r, b, schema) || b); return; }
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
// Each entry lists the wordings that mean the same, so an answer to one ("Do you currently live in the United States?")
// covers the others.
const ASKED_ONCE = [{ re: /^do you (?:currently )?live in the (?:us|u\.s\.|united states)\?$/,
  same: ["live in the United States", "currently live in the United States", "live in the US", "currently live in the US", "live in the U.S.", "currently live in the U.S."].map(x => `Do you ${x}?`) }];
function answeredElsewhere(q, k, P) {
  const t = fold(q.q).replace(/\s+/g, " ").trim(), g = ASKED_ONCE.find(x => x.re.test(t));
  if (!g) return null;
  const keys = [k].concat(g.same.map(x => qkey({ q: x })));
  for (const id of Object.keys(P.answers || {})) {
    const a = P.answers[id];
    if (a) for (const key of keys) if (a[key]) return a[key];
  }
  return null;
}
// implied: "door" when the quick check answered it, "elsewhere" when the same question was answered on another settlement.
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
// A settlement only for one state, for someone whose saved address is in another: a reason to say "not sure" (they may
// have lived there then), never to rule them out.
// A door that already names the state ("Did you buy Bigelow tea at a store in California...?") was answered for it, so a
// yes there stands.
const escRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A state code counts as named only where it reads as one: "(CA)", or in a list of codes ("CA, OR or WA"). An uppercase
// word in a sentence ("IN", "OR", "ME", "OK") isn't a state.
function stateCodeNamed(text, c) {
  if (text.includes(`(${c})`)) return true;
  // (A list is at most 60 codes long, so a long run of codes without "or" is read in one pass.)
  for (const m of text.matchAll(/\b[A-Z]{2}(?:\s{0,3},\s{0,3}[A-Z]{2}){0,60},?\s{1,3}(?:or|and|&)\s{1,3}[A-Z]{2}\b/g)) if (new RegExp(`\\b${c}\\b`).test(m[0])) return true;
  return false;
}
function otherState(s, P) {
  const st = P && P.profile && typeof P.profile.state === "string" ? stateCode(P.profile.state) : "";
  if (!Array.isArray(s.states) || !s.states.length || !isStateCode(st) || s.states.includes(st)) return null;
  const door = s.door ? [s.door.q, s.door.note, s.door.label].filter(x => typeof x === "string").join(" ") : "";
  if (s.states.some(c => (US_STATES[c] && new RegExp(`\\b${escRe(US_STATES[c])}\\b`, "i").test(door)) || stateCodeNamed(door, c))) return null;
  const names = s.states.map(c => US_STATES[c] || c), list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
  return `This settlement covers people or purchases in ${list}; your saved address is in ${US_STATES[st]}.`;
}
function eligibility(s, P) {
  const v = verdict(s, P), door = P.door && P.door[s.id], a = screenAnswers(s, P);
  const explicit = a.some(x => x.v && !x.implied);
  if (!door && !a.some(x => x.v && x.implied !== "elsewhere")) return { kind: "none" };
  if (v.kind === "no") return { kind: "ruled_out", reason: v.reason };
  if (v.kind === "yes" && (s.questions || []).length) return { kind: "likely" };
  const possible = () => { const why = otherState(s, P); return why ? { kind: "unsure", reason: why } : { kind: "possible" }; };
  if (door === "yes") return possible();
  if (door === "unsure") return { kind: "unsure" };
  if (explicit) return v.kind === "maybe" ? { kind: "unsure" } : possible();
  return { kind: "none" };
}
// Kept for saved answers from versions that asked which states up front; the check no longer uses it.
const stateFits = (s, P) => !s.states || !P.statesAnswered || s.states.some(c => P.states.includes(c));
// unconfirmed: what the answers say about settlements we couldn't re-confirm lately. They're left out of the check's three
// lists; a person's own list of claims and its deadline reminders still read them, so a match found earlier isn't lost.
function classify(S, P, today) {
  const out = { matches: [], unsure: [], ruledOut: [], unconfirmed: [] };
  S.forEach(s => {
    if (effStatus(s, today) === "ended") return;
    const e = eligibility(s, P);
    if (e.kind === "none") return;
    // No state filter here any more: the check no longer asks which states up front (a list of five states read as
    // "only these states qualify"). A one-state settlement says its state on its card, and its questions check it.
    const row = { s, e };
    if (unconfirmed(s)) out.unconfirmed.push(row);
    else if (e.kind === "likely" || e.kind === "possible") out.matches.push(row);
    else if (e.kind === "unsure") out.unsure.push(row);
    else out.ruledOut.push(row);
  });
  return out;
}

/* ---------- the guided check, built from the data ---------- */
// The one place that says which settlements the check asks about.
const live = (S, today) => S.filter(s => s.door && effStatus(s, today) !== "ended" && !unconfirmed(s));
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
// Settlements a returning person hasn't seen, in the topics they had picked by their last visit or that apply to
// everyone. P.seen lists the settlements open at their last visit (null before their first one), and P.seenTopics the
// topics picked by then; both are saved together and stay fixed for the visit. The set never follows P.topics: a topic
// picked during the visit, after the new step, would otherwise pull its unseen settlements into a step already passed
// and out of the topic's own step. Without P.seenTopics (older saved state), only the settlements for everyone count.
function newDoors(S, P, today) {
  if (!Array.isArray(P.seen) || !P.seen.length) return [];
  const seen = new Set(P.seen), topics = new Set(["broad"].concat(Array.isArray(P.seenTopics) ? P.seenTopics : []));
  return live(S, today).filter(s => !seen.has(s.id) && topics.has(s.door.group)).sort((a, b) => a.door.label.localeCompare(b.door.label));
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = d => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
function doorsFor(topic, S, P, today) {
  const fresh = newDoors(S, P, today);
  if (topic === "new") return { shown: fresh, hidden: 0 };
  // While the new-settlements step is there, its doors aren't asked again in the steps after it.
  const asked = new Set(fresh.map(s => s.id));
  const all = live(S, today).filter(s => s.door.group === topic && !asked.has(s.id));
  const shown = all.slice().sort((a, b) => a.door.label.localeCompare(b.door.label));
  return { shown, hidden: 0 };
}
// Every open settlement in each topic, whether or not the new step already asked about some of them.
function topicOptions(S, P, today, order) {
  return order.filter(t => t !== "broad").map(t => {
    const d = live(S, today).filter(s => s.door.group === t).sort((a, b) => a.door.label.localeCompare(b.door.label));
    return { topic: t, count: d.length, examples: d.slice(0, 3).map(s => s.short) };
  }).filter(o => o.count);
}
// The check's steps. A returning person with settlements they haven't seen starts with those ("3 new settlements since
// Nov 20. Do any fit?"); the step also works as an ordinary topic step ("new"), so older screens still show its doors.
function steps(S, P, today, order) {
  const out = [], fresh = newDoors(S, P, today);
  if (fresh.length) {
    const n = fresh.length, since = isDay(P.lastVisit) ? P.lastVisit : null;
    out.push({ id: "new", topic: "new", ids: fresh.map(s => s.id), since,
      title: `${n} new settlement${n === 1 ? "" : "s"} since ${since ? shortDay(since) : "your last visit"}. ${n === 1 ? "Does it fit?" : "Do any fit?"}` });
  }
  if (doorsFor("broad", S, P, today).shown.length) out.push({ id: "broad", topic: "broad" });
  out.push({ id: "topics" });
  order.forEach(t => { if (t !== "broad" && P.topics.includes(t) && doorsFor(t, S, P, today).shown.length) out.push({ id: "t:" + t, topic: t }); });
  return out;
}

/* ---------- "tap the names you know": the check's first step ---------- */
// A tap only picks which settlements the check asks about. It is never an answer: picks (settlement ids) are kept apart
// from P.door, and eligibility and classify never read them. P.path says which way the person went from there: null (not
// yet), "picks" (only the ones they tapped) or "full" (the check by topics, steps()).
// The name a settlement goes by there: its short name, without a bracket at the end ("(CA)", "(state AGs)"; a chip says its
// state itself) and without the "data breach" at the end of a breach's name. A name that would be left with under 2
// letters or digits stays whole, and so does one that would then read like another's (pickerGroups).
const BREACH_TAIL = /\s+(?:(?:19|20)\d{2}\s+)?(?:data\s+breach|breach|data\s+incident|data)$/i;
const BRACKET_TAIL = /\s*\([^()]*\)$/;
function pickName(s) {
  const whole = String(s.short || s.name || "").trim();
  let n = whole.replace(BRACKET_TAIL, "");
  if (s.category === "Data breach") n = n.replace(BREACH_TAIL, "").trim();
  return (n.match(/[\p{L}\p{N}]/gu) || []).length < 2 ? whole : n;
}
// Settlements people know from a letter: every data breach, and any whose question asks about a letter or notice.
const NOTICE_Q = /\b(?:letters?|notices?|postcards?|notified)\b/i;
const byNotice = s => s.category === "Data breach" || NOTICE_Q.test((s.door && s.door.q) || "");
// The names to tap, in up to two groups: "used" (bought, used or dealt with) and "notice" (a letter or notice from
// them). Exactly the settlements the check covers (live). Each name: { name, ids, states }; settlements that share a
// name in a group share one, whose states show only when they agree. In "used", the ones that apply to everyone come
// first and those limited to certain states last; then A to Z.
function pickerGroups(S, today) {
  const rank = s => (s.door.group === "broad" ? 0 : s.states && s.states.length ? 2 : 1);
  const group = (id, list, ranked) => {
    const names = new Map(), rows = list.map(s => ({ s, name: pickName(s), r: ranked ? rank(s) : 0 })), uses = new Map();
    rows.forEach(({ name }) => uses.set(fold(name), (uses.get(fold(name)) || 0) + 1));
    // Without its bracket it would read like another name here ("Fees (WA)" and "Fees (CA)"): it keeps its whole name.
    rows.map(x => { const whole = String(x.s.short || x.s.name || "").trim(); return uses.get(fold(x.name)) > 1 && BRACKET_TAIL.test(whole) ? { ...x, name: whole } : x; })
      .sort((a, b) => a.r - b.r || a.name.localeCompare(b.name) || (a.s.id < b.s.id ? -1 : 1))
      .forEach(({ s, name }) => {
        const k = fold(name), states = s.states && s.states.length ? s.states.slice() : null, had = names.get(k);
        if (!had) { names.set(k, { name, ids: [s.id], states }); return; }
        had.ids.push(s.id);
        if (String(had.states) !== String(states)) had.states = null;
      });
    return { id, names: [...names.values()] };
  };
  const all = live(S, today);
  return [group("used", all.filter(s => !byNotice(s)), true), group("notice", all.filter(byNotice), false)].filter(g => g.names.length);
}
// The tapped settlements still in the check, in the order the names show. One that has since closed drops out.
function pickedIds(S, P, today) {
  const on = new Set(Array.isArray(P.picks) ? P.picks : []);
  return on.size ? pickerGroups(S, today).flatMap(g => g.names).flatMap(n => n.ids).filter(id => on.has(id)) : [];
}
// Answers saved before this step existed have no path: those people were in the check by topics, and stay in it.
const checkPath = P => (P.path === "picks" || P.path === "full" ? P.path
  : P.done || (P.topics || []).length || Object.keys(P.door || {}).length ? "full" : null);
// The check's steps with the names first: the names; then one step with the tapped ones' own questions ("picked"), or
// the check by topics, exactly as steps() gives it. steps() itself is unchanged (the phone app still starts with it).
function checkSteps(S, P, today, order) {
  if (!live(S, today).length) return steps(S, P, today, order);
  const out = [{ id: "pick" }], path = checkPath(P);
  if (path === "full") return out.concat(steps(S, P, today, order));
  const ids = path === "picks" ? pickedIds(S, P, today) : [];
  if (ids.length) out.push({ id: "picked", ids });
  return out;
}

/* ---------- saved answers: validate, never trust ---------- */
const STATE_VERSION = 3;
const PROFILE_KEYS = ["name", "address", "email", "phone", "first", "last", "street", "street2", "city", "state", "zip"];
function blankState() {
  return { v: STATE_VERSION, step: null, done: false, path: null, picks: [], states: [], statesAnswered: false, topics: [], door: {}, answers: {},
    profile: { name: "", address: "", email: "", phone: "", first: "", last: "", street: "", street2: "", city: "", state: "", zip: "" }, sheet: {}, filed: [], contact: { email: "", phone: "" }, seen: null, seenTopics: null, lastVisit: null, remindersOn: false };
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
const SID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_PICKS = 300;
function sanitizeState(raw, today) {
  const P = blankState();
  if (!isObj(raw)) return P;
  try {
    P.done = raw.done === true;
    P.step = typeof raw.step === "string" ? raw.step.slice(0, 40) : null;
    P.path = raw.path === "picks" || raw.path === "full" ? raw.path : null;
    P.picks = Array.isArray(raw.picks) ? [...new Set(raw.picks.filter(x => typeof x === "string" && x.length <= 80 && SID_RE.test(x)))].slice(0, MAX_PICKS) : [];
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
        // A claim's sid is a settlement id (lowercase words joined by hyphens). The web app writes it into ids and
        // attributes, so anything else (from a tampered save or an imported backup) is dropped here.
        if (!isObj(f) || typeof f.sid !== "string" || f.sid.length > 80 || !SID_RE.test(f.sid) || seen.has(f.sid)) return; seen.add(f.sid);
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
    P.seenTopics = Array.isArray(raw.seenTopics) ? [...new Set(raw.seenTopics.filter(t => typeof t === "string" && /^[a-z]{2,20}$/.test(t)))] : null;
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

/* ---------- shared wording: how a record was checked, and when a deadline is close ---------- */
// One source for the verification wording on the website, the quick check and the app. The checks are automated:
// software reads each official settlement site (or, when it can't, court filings or a tracker) and compares the facts.
// label: the badge. short: the sentence without a date. verLine(s, when) is the full line with the date as the caller
// writes it ("Nov 28") and the record's own source. A partial record checked against the official site says some of its
// pages couldn't be read; one checked against other official sources (the court filings) says the official site
// couldn't be read at all: "Checked Nov 28 against the court filings: settlement, claim form and orders. Our checker
// couldn't read the official settlement site." A record from a settlement tracker says so; only one whose official site
// is known says the checker couldn't read it. One with no official site yet (its claim site hasn't launched) never
// does: its facts come from the tracker until the official site launches. short has no record, so it says only what's
// true of both.
const VER = {
  official: { label: "Official site", short: "Checked against the official settlement site" },
  partial: { label: "Partly checked", short: "Partly checked against official sources" },
  secondary: { label: "Secondary source", short: "Details come from a settlement tracker, not the official site" }
};
function verLine(s, when) {
  const src = s && typeof s.source === "string" ? s.source.trim() : "", at = when ? ` ${when}` : "";
  const what = !src || /^the\b|\./i.test(src) ? src : `the ${src}`;
  if (s && s.verification === "secondary") {
    const from = `a settlement tracker${src ? ` (${src})` : ""}`, on = when ? `, checked ${when}` : "";
    if (typeof s.officialUrl === "string" && /^https:\/\/\S+$/i.test(s.officialUrl)) return `Details come from ${from}${on}, because our checker couldn't read the official site. Confirm them on the official site before filing.`;
    if (s.status === "soon") return `Until the official claim site launches, details come from ${from}${on}. Confirm them in the court's notice, or on the official site once it launches.`;
    return `Details come from ${from}${on}. Confirm them in the court's notice or on the official settlement site before filing.`;
  }
  if (s && s.verification === "partial") return /^official sites?\b/i.test(src) ? `Checked${at} against the ${src}. Some pages of the official settlement site couldn't be read.`
    : `Checked${at} against ${what || "official sources"}. Our checker couldn't read the official settlement site.`;
  return `Checked${at} against ${/^official sites?\b/i.test(src) ? what : "the official settlement site"}.`;
}
// A deadline this many days away or fewer is "closing soon" everywhere.
const URGENT_DAYS = 14;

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
      // Below the names and aliases, "'s" is only a possessive ("Lowe's records" means Lowe Engineers' records), so it
      // can't make the store name "lowes" find this settlement.
      const ws = stems(w >= 4 ? t : String(t).replace(/['’]s\b/gi, "")); ws.forEach(x => put(x, w));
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
/* (G9) R2: the risk ask and where it goes. */
const R2_DEST_KINDS = new Set(["counsel", "freemail", "unknown", "lookalike", "look", "disguised", "ip", "redirect", "short", "social", "chat", "other", "unparsed"]);
// (G10) For a settlement we don't track, its own domain, an address there, or a host named for it is no destination we can
// call unofficial: only one suspicious in itself is (a free email account, a look-alike of a tracked official site, a
// disguised, bare-number, short or chat link, a host named for a tracked settlement or an administrator that isn't
// theirs, a file-sharing or form site), besides a payment app's handle or a phone number in the sentence.
const R2_SUSPECT_KINDS = new Set(["freemail", "lookalike", "look", "disguised", "ip", "redirect", "short", "social", "chat"]);
const R2_SHARE_HOSTS = ["forms.gle", "docs.google.com", "drive.google.com", "sites.google.com", "dropbox.com", "db.tt", "wetransfer.com", "we.tl", "jotform.com",
  "typeform.com", "forms.office.com", "forms.microsoft.com", "onedrive.live.com", "1drv.ms", "box.com", "mediafire.com", "sendspace.com", "surveymonkey.com",
  "formstack.com", "cognitoforms.com", "123formbuilder.com", "wufoo.com", "tally.so", "airtable.com", "sharepoint.com", "mega.nz"];
// (The words an administrator's own domains are named with: "kroll", "epiq", "angeiongroup".)
const ADMIN_WORDS = () => ADMIN_WORDS.v || (ADMIN_WORDS.v = [...new Set(ADMINS.flatMap(([, , ds]) => ds.map(d => d.split(".")[0])).filter(w => w.length >= 4))]);
function r2Suspect(l, S) {
  if (R2_SUSPECT_KINDS.has(l.kind)) return true;
  // (Only a host we couldn't place can be one named for someone else's settlement or a file-sharing or form site.)
  if (!/^(?:unknown|counsel|other|unparsed|known|company)$/.test(l.kind)) return false;
  if (isOn(l.host, R2_SHARE_HOSTS)) return true;
  // A host that names a tracked settlement's site or an administrator, but isn't theirs ("goodrxprivacysettlement-pay.com",
  // "kroll-payouts.com").
  const h = l.host.replace(/^www\./, "");
  if (adminFor(h)) return false;
  if (ADMIN_WORDS().some(w => h.includes(w))) return true;
  return S.some(s => { const o = offHost(s); if (!o) return false; const n = o.split(".")[0]; return n.length >= 8 && h.includes(n) && !onHost(h, o); });
}
const R2_SECRET = /\b(?:(?:your|a|an) (?:photo |picture )?(?:id|i\.d\.)(?! (?:number|no|#|code))|pins?|passcodes?|passwords?|(?:one-time|verification|security|login|access|\d-digit|six-digit) codes?|codes? (?:we|you) (?:sent|texted|text|got|received|receive)|social security|ssn|bank (?:account|login|credentials)|routing|account numbers?|card numbers?|cvv|debit cards?|credit cards?|driver'?s licen[cs]e|licen[cs]e|passport|photo (?:of your )?id|id photo|picture of your id|state id|green card|selfie|date of birth|dob|login|credentials|online banking|claim id|notice id|social security card)\b/;
// (Who needs it, or where it's logged in, gives it too: "Our agent at ... needs your SSN", "Log in with your bank
// credentials at ...", "Your PIN must be emailed to ...". Not what the administrator sent the reader: "we e-mailed you".)
const R2_GIVE = /\b(?:give|provide|read|tell|share|confirm|verify|send|text(?! messages?\b)|e-?mail(?!\s+(?:address|addresses|account)\b)|enter|submit|upload|reply|say|forward|input|type|attach|copy|log[ -]in|sign[ -]in|(?:log|sign) ?in with|needs?|requires?|collects?|asks? for)\b|\b(?:must|has to|have to|needs? to|should) be (?:e-?mailed|sent|texted|given|provided|uploaded|submitted|forwarded|read)\b/;
const R2_FEE = /\b(?:fees?|charges?|costs?|surcharges?|deposit of|tax(?:es)? due)\b/;
const R2_PAY = /\b(?:pay|paying|paid (?:by|at|to|via|with)|remit|wire|cover|settle|advance|send|submit|collected|payable|due|owed|outstanding|refund|return|zelle|venmo|cash ?app|paypal|apple pay)\b/;
const R2_SCAM_FEE = /\b(?:release|activation|unlock|clearance|courier|verification|handling|processing|filing|notice|administration|service) (?:fee|charge|cost)s?\b/;
const R2_SHARE = /\b(?:share|portion|part|contribution)\b(?:[^.]|\.(?=\d)){0,60}\b(?:costs?|fees?|expenses?|charges?)\b|\b(?:contribution|share|portion) (?:toward|towards|to|for)\b|\bpayout follows receipt\b/;
const R2_BACK = /\b(?:refund|return|send back|send (?:it|them|the (?:difference|excess|extra|overpayment|amount)) back|zelle (?:it|them) back|give back)\b|\b(?:overpa\w*|too much|in error|by mistake|duplicate)\b/;
const PAY_HANDLE = /(?:^|[\s(])(?:\$[a-z][\w-]{2,}|@[a-z][\w.-]{2,}(?<!\.(?:com|org|net|us|co|info|io)))/;
const R2_NEG = /\b(?:never|do not|don't|dont|not)\b(?![^.]{0,60}\b(?:only|except|but)\b)/;
// An amount the reader pays or sends ("pay your administration share of $9", "send the $14 courier deposit", "email proof of
// your $34 release payment", "your share ($29) must be paid"), and not one paid to the reader.
const R2_PAYV = /\b(?:pay|paying|remit\w*|wire|wiring|advance\w*|settle|cover|send|submit)\s+(?:(?!(?:documents?|documentation|receipts?|proof|records?|claims?|forms?|losses|expenses|purchases?)\b)[\w'-]+\s+){0,4}?\(?\$\s?\d|\$\s?[\d,.]+\)?\s+(?:[\w'-]+\s+){0,3}?(?:is |are )?(?:payable|due(?! to\b)|owed|outstanding|(?:must|has to|have to|needs? to) be (?:pre)?paid)\b|\bproof of (?:your |the )?(?:\$\s?[\d.,]+ )?(?:\w+ )?payment\b/;
const R2_RECV = /\b(?:receive|receiving|get|getting|to you|we (?:will |'ll )?(?:send|pay|mail|issue|deposit)|(?:will|may) be (?:sent|paid|mailed|issued|deposited)|send (?:you|your (?:\$\s?[\d.,]+ )?(?:payment|award|check|refund))|up to \$|reimburse\w*|eligible|entitled|estimated|owed (?:to )?you|you(?: \w+){0,2} owed)\b/;
function r2What(t, give) {
  if (R2_SECRET.test(t) && R2_GIVE.test(give) && !/^\W*(?:we|the (?:settlement |claims )?administrator)\s+(?:have |has |will |'ve )?(?:sent|e-?mailed|texted|mailed)\b|\b(?:was|were|has been|have been) (?:sent|e-?mailed|texted|mailed) to\b/.test(give)) return "personal details or a code";
  if ((R2_FEE.test(t) && R2_PAY.test(t)) || ((R2_SCAM_FEE.test(t) || R2_SHARE.test(t)) && (R2_PAY.test(t) || isAsk(t)))) return "money";
  if (R2_BACK.test(t) && /\$\s?\d|\b(?:money|amount|difference|excess|extra|overpayment)\b/.test(t)) return "money";
  if (/\$\s?\d/.test(t) && (R2_PAYV.test(t) || /\bpayout follows receipt\b/.test(t)) && !R2_RECV.test(t)) return "money";
  return null;
}
// (Each word on its own: an email address or a web address is left out. Read word by word, so a long run of letters costs
// no more than its length.)
const R2_ADDR_WORD = /^[(<"']*(?:\S*@\S+|(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*(?:[\/?#]\S*)?)$/;
const r2Strip = t => (/@|\.[a-z]/.test(t) ? t.split(/\s+/).map(w => (w.length < 400 && R2_ADDR_WORD.test(w.replace(/[.,;:!?)>"']+$/, "")) ? " " : w)).join(" ") : t);
// (A sentence with none of the things a risk ask asks for is read no further: an amount, a secret, a fee or a share, money
// sent back.)
const R2_HINT = /\$\s?\d|\b(?:pins?|codes?|pass\w*|ssn|social|bank|account|card|cvv|licen\w*|passport|photo|picture|selfie|birth|dob|login|credentials|fees?|charges?|costs?|surcharge|share|portion|part|contribution|refund|return|back|overpa\w*|too much|in error|mistake|duplicate|deposit|tax\w*|id|payout follows)\b/;
// The notice's own Claim ID and PIN, entered on a site we can't confirm, is how a notice for a case we don't track files:
// not a scam on its own (the link's own reason says we can't confirm it).
const R2_OWN_ID = /\b(?:claim|notice|unique|login|log-in|member|confirmation) (?:id|number|code)s?\b|\bpins?\b/g;
// (Something like a phone number, read before PHONE_NUM is.)
const R2_PHONE_PRE = /\d{3}\D{0,3}\d{3}\D{0,2}\d{4}|\b1[\s.-]?8(?:00|33|44|55|66|77|88)[\s.-][a-z0-9]|\+\d|\b0\d{2,4}[\s.-]\d{3}/;
// (A sentence a line break cut goes on into the next only where one of the two can't stand alone: it ends on a word like
// "to" or "your", or the next starts with one like "to" or "security". A phone number on its own next line is never the
// destination.)
const R2_JOIN_END = /\b(?:to|at|by|via|on|the|your|our|a|an|of|and|or|for|with|from|in|into|call|text|dial|send|e-?mail)$/;
const R2_JOIN_START = /^(?:\(?[@$][a-z]|(?:to|at|by|via|on|and|or|for|with|from|of|in|into|security|numbers?|card|account|routing|codes?|pin|password|login|credentials)\b)/;
function offsiteAsk(sents, links, tracked, S) {
  // (An email address is where things go only where the address itself is written: "Email: admin@<domain>" on its own
  // line doesn't make "Go to https://<domain>/form/claim and enter the Login ID" a request to email it there.)
  const dests = links.filter(l => (tracked && R2_DEST_KINDS.has(l.kind)) || r2Suspect(l, S)).map(l => [l.email ? `${l.email}@${l.host}` : l.host, l.email ? `${l.email}@${l.host}`.toLowerCase() : l.host, l.kind === "unknown" && !l.email]);
  for (let i = 0; i < sents.length; i++) {
    const prev = i > 0 ? sents[i - 1] : "";
    let t = sents[i];
    // (Only a sentence with somewhere to send it to is read further: an address we don't vouch for, a phone number or a
    // payment app's handle, in it, on the line a line break cut it from, or, for "on that page" or "there", the sentence
    // before.)
    const cut = /[a-z]$/.test(t) && i + 1 < sents.length, near = cut ? t + " " + sents[i + 1] : t;
    const there = /\bthere\b|\bon (?:that|the same|this) (?:page|site|website|form)\b/.test(t);
    if (!dests.some(([, h]) => near.includes(h) || (there && prev.includes(h))) && !R2_PHONE_PRE.test(near) && !(/(?:^|[\s(])[@$][a-z]/.test(near) && /zelle|venmo|cash ?app|paypal|apple pay/.test(near))) continue;
    // (A sentence a line break cut, "Our agent at ... needs your social" / "security number.", is read with the rest.)
    if (cut && !/^[^:]{0,30}:/.test(sents[i + 1]) && (R2_JOIN_END.test(t) || R2_JOIN_START.test(sents[i + 1]))) t = near;
    if (!R2_HINT.test(t) && !(/\b(?:it|them|this|that|these)\b/.test(t) && R2_HINT.test(prev))) continue;
    // (Read without the addresses: "rent-refund.ly" asks for no refund.)
    const tw = r2Strip(t), pw = prev ? r2Strip(prev) : "";
    // ("Never share your PIN with anyone. Only send it to our agent at ...": "it" is the sentence before's.)
    const what = r2What(tw, tw) || (/\b(?:it|them|this|that|these)\b/.test(tw) ? r2What(pw + " " + tw, tw) : null);
    if (!what || (R2_NEG.test(tw) && !/\b(?:only|except|but)\b/.test(tw))) continue;
    const ownId = what !== "money" && !R2_SECRET.test(tw.replace(R2_OWN_ID, " "));
    // Where it goes: an address in the sentence (or in the sentence before, for "on that page" and "there").
    const back = there ? prev : "";
    for (const [shown, h, unknownSite] of dests) if ((t.includes(h) || (back && back.includes(h))) && !(ownId && unknownSite)) return { what, dest: shown };
    // (A number to quote the notice's own Claim ID or Notice ID to is a help line: not one for a PIN, a bank or card
    // number or money.)
    const ph = /<phone>/.test(t) ? null : phoneIn(t);
    if (ph && !(what !== "money" && !R2_SECRET.test(tw.replace(/\b(?:claim|notice|unique|member|confirmation|reference) (?:id|number|code)s?\b/g, " ")))) return { what, dest: `the phone number ${ph[0].trim()}` };
    const hd = /zelle|venmo|cash ?app|paypal|apple pay/.test(t) ? PAY_HANDLE.exec(t) : null;
    if (hd) return { what, dest: hd[0].trim() };
  }
  return null;
}
// (G8) The tracked official site a host is one letter off, as [host, record], or null: a letter changed, added, dropped or
// two swapped, or "rn" written for "m" (and "vv" for "w"). Only for a name of 8 letters or more; a host that is itself a
// tracked official site or claim site is read as that before this is asked.
// (Kept per list of records, as each host is first asked about.)
const typoMemo = new WeakMap();
function typoOf(host, offs, S) {
  let m = typoMemo.get(S);
  if (!m) { m = new Map(); typoMemo.set(S, m); }
  if (!m.has(host)) { if (m.size > 2000) m.clear(); m.set(host, typoOf0(host, offs)); }
  return m.get(host);
}
function typoOf0(host, offs) {
  const h = host.replace(/^www\./, "");
  if (h.length < 10) return null;
  const hm = h.replace(/rn/g, "m").replace(/vv/g, "w");
  for (const [o, s] of offs) {
    const oh = o.replace(/^www\./, "");
    if (oh === h || oh.split(".")[0].length < 8 || Math.abs(oh.length - h.length) > 1) continue;
    if (hm !== h && hm === oh) return [oh, s];
    // (One edit leaves the rest of the name as it was: the same start and end around it, checked before the full count.)
    let a = 0; while (a < h.length && a < oh.length && h[a] === oh[a]) a++;
    let b = 0; while (b < h.length - a && b < oh.length - a && h[h.length - 1 - b] === oh[oh.length - 1 - b]) b++;
    if (a + b + 2 < Math.max(h.length, oh.length)) continue;
    if (editDistance(h, oh, 1) === 1) return [oh, s];
  }
  return null;
}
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
const LETTER_JOIN = /\b([a-z]) and ([a-z]{1,2})\b|\b([a-z]{1,2}) and ([a-z])\b/g, AMP_JOIN = /\b([a-z]{1,2})\s*&\s*([a-z]{1,2})\b/g;
function parseQuery(q, ix) {
  // "AT and T" is AT&T: single letters joined by "and" are one word. A joined name ("att", "hm") is a whole word: no
  // prefix or typo guesses, so "AT&T" never turns into "attorney" or "attack".
  const f = fold(q), joinedText = f.replace(LETTER_JOIN, (m, a, b, c, d) => (a || c) + (b || d));
  const whole = new Set();
  for (const m of f.matchAll(LETTER_JOIN)) whole.add(stem((m[1] || m[3]) + (m[2] || m[4])));
  for (const m of joinedText.matchAll(AMP_JOIN)) whole.add(stem(m[1] + m[2]));
  const ws = stems(joinedText), slots = [];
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
    if (!STOP.has(w) && !/^[a-z]$/.test(w)) slots.push({ text: w, alts: [w].concat(ix.syn.get(w) || []), whole: whole.has(w) });
  }
  // A search made only of common words ("the", "class action", "settlement") is empty: the page asks for a company. One
  // that joined letters ("A&O") looks for the letters as typed, so it gets "no match".
  if (!slots.length && (/&/.test(f) || whole.size)) { const raw = f.replace(/[^a-z0-9]/g, ""); if (raw.length >= 2) slots.push({ text: raw, alts: [raw], raw: true, whole: true }); }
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
    if (!hit && !sl.text.includes(" ") && !sl.whole) {
      const w = sl.text;
      // Not a typo of a word that differs only by a final "s": stemming already handles plurals, so "lowes" is a name.
      if (w.length >= 4) ix.vocab.forEach(v => { if (v[0] === w[0] && v.length >= 3 && !/^\d+$/.test(v) && w !== v + "s" && w !== v + "es") { const d = editDistance(w, v, w.length >= 8 ? 2 : 1); if (d > 0) extra.push({ alt: v, f: d === 1 ? 0.75 : 0.6 }); } });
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
// Safety first: the checker never says a message is real. Its best verdict says only that the message points to the
// official site of a settlement we list and asks for nothing unusual: every link and contact detail leads there, no link
// is hidden, and every sentence passes the gate (default-deny: only what real notices ask). Even then it says that doesn't
// prove the message is real, and every verdict says never to pay or to give a Social Security, bank or card number.
const SHORTENERS = new Set(("bit.ly bitly.com tinyurl.com t.co goo.gl ow.ly is.gd buff.ly rebrand.ly cutt.ly shorturl.at tiny.cc rb.gy lnkd.in s.id t.ly " +
  "bl.ink short.io tr.im v.gd qrco.de x.co shorturl.com tiny.one surl.li bit.do u.to clck.ru shorte.st adf.ly linktr.ee trib.al dlvr.it ift.tt").split(" "));
const NEWS_HOSTS = ["topclassactions.com", "openclassactions.com", "classaction.org", "claimdepot.com"];
// Top-level domains read as web addresses even when written without https:// or a path. Every two-letter country code
// counts too, and any alphabetic one does when the text plainly is an address (a scheme, "www.", a path, an "@" or a
// hyphen). Scam sites favour cheap new endings (.sbs, .cfd, .bond, .cyou...), so those are listed.
const TLDS = new Set(("com org net gov edu mil int info biz name pro mobi tel asia jobs travel aero coop museum post cat " +
  "xyz top site online club shop store live app dev page link click vip win work today news email support help claims claim legal law lawyer " +
  "attorney money finance financial fund loan loans cash credit creditcard bank insure insurance tax capital investments exchange market markets " +
  "trade trading best tech space website icu buzz fun rest bar life world global group services solutions center centre network digital zone one " +
  "gold mobi cloud sbs cfd bond cyou lat xin autos quest mom lol monster skin hair makeup beauty boats yachts motorcycles homes pics christmas cam " +
  "party science racing review reviews date men faith accountant cricket download webcam bid stream gdn ooo wang ren kim rocks guru ninja tips tools " +
  "city town land plus gift gifts deals sale shopping company agency business enterprises ventures holdings management consulting partners " +
  "foundation charity care health healthcare clinic doctor hospital dental pharmacy fit fitness media press studio design art blog wiki social team " +
  "systems software computer technology domains host hosting video music games casino bet poker lotto ltd llc inc gmbh fyi cool green blue red " +
  "pink black example test invalid").split(" "));
// Every top-level domain (IANA's list as of 2024, ASCII endings only; the punycode ones read as look-alikes anyway).
// Refresh it now and then from https://data.iana.org/TLD/tlds-alpha-by-domain.txt. An ending here that TLDS doesn't list
// (.ink, .foo, .mov) is a real address a phone links, so a word written like one is at least "couldn't check".
const IANA_TLDS = new Set((
  "aaa aarp abb abbott abbvie abc able abogado abudhabi ac academy accenture accountant accountants aco actor ad ads adult ae aeg aero aetna af afl " +
  "africa ag agakhan agency ai aig airbus airforce airtel akdn al alibaba alipay allfinanz allstate ally alsace alstom am amazon americanexpress " +
  "americanfamily amex amfam amica amsterdam analytics android anquan anz ao aol apartments app apple aq aquarelle ar arab aramco archi army arpa art " +
  "arte as asda asia associates at athleta attorney au auction audi audible audio auspost author auto autos avianca aw aws ax axa az azure ba baby baidu " +
  "banamex band bank bar barcelona barclaycard barclays barefoot bargains baseball basketball bauhaus bayern bb bbc bbt bbva bcg bcn bd be beats beauty " +
  "beer bentley berlin best bestbuy bet bf bg bh bharti bi bible bid bike bing bingo bio biz bj black blackfriday blockbuster blog bloomberg blue bm bms " +
  "bmw bn bnpparibas bo boats boehringer bofa bom bond boo book booking bosch bostik boston bot boutique box br bradesco bridgestone broadway broker " +
  "brother brussels bs bt build builders business buy buzz bv bw by bz bzh ca cab cafe cal call calvinklein cam camera camp canon capetown capital " +
  "capitalone car caravan cards care career careers cars casa case cash casino cat catering catholic cba cbn cbre cc cd center ceo cern cf cfa cfd cg ch " +
  "chanel channel charity chase chat cheap chintai christmas chrome church ci cipriani circle cisco citadel citi citic city ck cl claims cleaning click " +
  "clinic clinique clothing cloud club clubmed cm cn co coach codes coffee college cologne com comcast commbank community company compare computer comsec " +
  "condos construction consulting contact contractors cooking cool coop corsica country coupon coupons courses cpa cr credit creditcard creditunion " +
  "cricket crown crs cruise cruises cu cuisinella cv cw cx cy cymru cyou cz dabur dad dance data date dating datsun day dclk dds de deal dealer deals " +
  "degree delivery dell deloitte delta democrat dental dentist desi design dev dhl diamonds diet digital direct directory discount discover dish diy dj " +
  "dk dm dnp do docs doctor dog domains dot download drive dtv dubai dunlop dupont durban dvag dvr dz earth eat ec eco edeka edu education ee eg email " +
  "emerck energy engineer engineering enterprises epson equipment er ericsson erni es esq estate et eu eurovision eus events exchange expert exposed " +
  "express extraspace fage fail fairwinds faith family fan fans farm farmers fashion fast fedex feedback ferrari ferrero fi fidelity fido film final " +
  "finance financial fire firestone firmdale fish fishing fit fitness fj fk flickr flights flir florist flowers fly fm fo foo food football ford forex " +
  "forsale forum foundation fox fr free fresenius frl frogans frontier ftr fujitsu fun fund furniture futbol fyi ga gal gallery gallo gallup game games " +
  "gap garden gay gb gbiz gd gdn ge gea gent genting george gf gg ggee gh gi gift gifts gives giving gl glass gle global globo gm gmail gmbh gmo gmx gn " +
  "godaddy gold goldpoint golf goo goodyear goog google gop got gov gp gq gr grainger graphics gratis green gripe grocery group gs gt gu guardian gucci " +
  "guge guide guitars guru gw gy hair hamburg hangout haus hbo hdfc hdfcbank health healthcare help helsinki here hermes hiphop hisamitsu hitachi hiv hk " +
  "hkt hm hn hockey holdings holiday homedepot homegoods homes homesense honda horse hospital host hosting hot hotels hotmail house how hr hsbc ht hu " +
  "hughes hyatt hyundai ibm icbc ice icu id ie ieee ifm ikano il im imamat imdb immo immobilien in inc industries infiniti info ing ink institute " +
  "insurance insure int international intuit investments io ipiranga iq ir irish is ismaili ist istanbul it itau itv jaguar java jcb je jeep jetzt " +
  "jewelry jio jll jm jmp jnj jo jobs joburg jot joy jp jpmorgan jprs juegos juniper kaufen kddi ke kerryhotels kerrylogistics kerryproperties kfh kg kh " +
  "ki kia kids kim kindle kitchen kiwi km kn koeln komatsu kosher kp kpmg kpn kr krd kred kuokgroup kw ky kyoto kz la lacaixa lamborghini lamer lancaster " +
  "land landrover lanxess lasalle lat latino latrobe law lawyer lb lc lds lease leclerc lefrak legal lego lexus lgbt li lidl life lifeinsurance lifestyle " +
  "lighting like lilly limited limo lincoln link lipsy live living lk llc llp loan loans locker locus lol london lotte lotto love lpl lplfinancial lr ls " +
  "lt ltd ltda lu lundbeck luxe luxury lv ly ma madrid maif maison makeup man management mango map market marketing markets marriott marshalls mattel mba " +
  "mc mckinsey md me med media meet melbourne meme memorial men menu merckmsd mg mh miami microsoft mil mini mint mit mitsubishi mk ml mlb mls mm mma mn " +
  "mo mobi mobile moda moe moi mom monash money monster mormon mortgage moscow moto motorcycles mov movie mp mq mr ms msd mt mtn mtr mu museum music mv " +
  "mw mx my mz na nab nagoya name natura navy nba nc ne nec net netbank netflix network neustar new news next nextdirect nexus nf nfl ng ngo nhk ni nico " +
  "nike nikon ninja nissan nissay nl no nokia norton now nowruz nowtv np nr nra nrw ntt nu nyc nz obi observer office okinawa olayan olayangroup ollo om " +
  "omega one ong onl online ooo open oracle orange org organic origins osaka otsuka ott ovh pa page panasonic paris pars partners parts party pay pccw pe " +
  "pet pf pfizer pg ph pharmacy phd philips phone photo photography photos physio pics pictet pictures pid pin ping pink pioneer pizza pk pl place play " +
  "playstation plumbing plus pm pn pnc pohl poker politie porn post pr pramerica praxi press prime pro prod productions prof progressive promo properties " +
  "property protection pru prudential ps pt pub pw pwc py qa qpon quebec quest racing radio re read realestate realtor realty recipes red redstone " +
  "redumbrella rehab reise reisen reit reliance ren rent rentals repair report republican rest restaurant review reviews rexroth rich richardli ricoh ril " +
  "rio rip ro rocks rodeo rogers room rs rsvp ru rugby ruhr run rw rwe ryukyu sa saarland safe safety sakura sale salon samsclub samsung sandvik " +
  "sandvikcoromant sanofi sap sarl sas save saxo sb sbi sbs sc scb schaeffler schmidt scholarships school schule schwarz science scot sd se search seat " +
  "secure security seek select sener services seven sew sex sexy sfr sg sh shangrila sharp shaw shell shia shiksha shoes shop shopping shouji show si " +
  "silk sina singles site sj sk ski skin sky skype sl sling sm smart smile sn sncf so soccer social softbank software sohu solar solutions song sony soy " +
  "spa space sport spot sr srl ss st stada staples star statebank statefarm stc stcgroup stockholm storage store stream studio study style su sucks " +
  "supplies supply support surf surgery suzuki sv swatch swiss sx sy sydney systems sz tab taipei talk taobao target tatamotors tatar tattoo tax taxi tc " +
  "tci td tdk team tech technology tel temasek tennis teva tf tg th thd theater theatre tiaa tickets tienda tips tires tirol tj tjmaxx tjx tk tkmaxx tl " +
  "tm tmall tn to today tokyo tools top toray toshiba total tours town toyota toys tr trade trading training travel travelers travelersinsurance trust " +
  "trv tt tube tui tunes tushu tv tvs tw tz ua ubank ubs ug uk unicom university uno uol ups us uy uz va vacations vana vanguard vc ve vegas ventures " +
  "verisign versicherung vet vg vi viajes video vig viking villas vin vip virgin visa vision viva vivo vlaanderen vn vodka volvo vote voting voto voyage " +
  "vu wales walmart walter wang wanggou watch watches weather weatherchannel webcam weber website wed wedding weibo weir wf whoswho wien wiki williamhill " +
  "win windows wine winners wme wolterskluwer woodside work works world wow ws wtc wtf xbox xerox xfinity xihuan xin xxx xyz yachts yahoo yamaxun yandex " +
  "ye yodobashi yoga yokohama you youtube yt yun za zappos zara zero zip zm zone zuerich").split(" "));
// Words that end a sentence run into the next one ("the claim form.the court"): never an address's ending.
const WORD_TLD = new Set("the and for you your our this that with from are was were not all any can may will has have its his her but per via etc see use get also".split(" "));
// File types that aren't endings. .zip and .mov are real endings that phishing sites use: written like an address ("www.",
// a path or a hyphen) they're read as one, and otherwise as an address we can't check.
const FILE_EXT = new Set("pdf doc docx xls xlsx csv txt jpg jpeg png gif htm html".split(" "));
const FILE_TLD = new Set(["zip", "mov"]);
// Hosts with a one-letter name, read even without a path: chat and social links (t.me, m.me, x.com) and short links.
const ONE_LETTER_HOSTS = new Set("t.me m.me x.com t.co x.co g.co q.ly s.id u.to v.gd j.mp".split(" "));
function hostish(h, loose) {
  const parts = h.split(".");
  if (parts.length < 2 || parts.some(p => !p || !/^[a-z0-9-]+$/.test(p))) return false;
  const tld = parts[parts.length - 1];
  if (FILE_EXT.has(tld) || (FILE_TLD.has(tld) && !loose) || !/^[a-z]{2,63}$/.test(tld)) return false;
  if (parts[parts.length - 2].length < 2 && !loose && !ONE_LETTER_HOSTS.has(parts.slice(-2).join("."))) return false;
  return tld.length === 2 || TLDS.has(tld) || (!!loose && !WORD_TLD.has(tld));
}
const isIPv4 = h => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) && h.split(".").every(n => Number(n) <= 255);
// Top-level domains written in another alphabet, which a browser opens like any other (".рф" is "xn--p1ai", ".中国"
// "xn--fiqs8s", ".онлайн" "xn--80asehdb"): IANA's punycode endings, the common ones. Written as "xn--…" an ending is never
// a word; written in its own alphabet it's read as an ending when it's listed here, or when the name before it is in
// plain letters ("kroger-payouts.рф"). (Two sentences of Chinese run together with "。" aren't an address.)
const XN_TLD = /^xn--[a-z0-9-]{2,59}$/;
const IDN_TLDS = new Set(("xn--p1ai xn--p1acf xn--90ais xn--j1amh xn--90a3ac xn--d1alf xn--80ao21a xn--l1acc xn--node xn--y9a3aq xn--e1a4c xn--qxam " +
  "xn--qxa6a xn--90ae xn--80asehdb xn--80aswg xn--c1avg xn--j1aef xn--80adxhks xn--d1acj3b xn--80aqecdr1a xn--fiqs8s xn--fiqz9s xn--j6w193g " +
  "xn--kprw13d xn--kpry57d xn--mix891f xn--yfro4i67o xn--3e0b707e xn--o3cw4h xn--wgbh1c xn--mgbaam7a8h xn--mgberp4a5d4ar xn--wgbl6a xn--mgbtx2b " +
  "xn--ygbi2ammx xn--mgbayh7gpa xn--mgbc0a9azcg xn--lgbbat1ad8j xn--pgbs0dh xn--mgbpl2fh xn--mgb9awbf xn--mgbx4cd0ab xn--mgbai9azgqp6j " +
  "xn--mgba3a4f16a xn--mgbbh1a71e xn--mgbbh1a xn--4dbrk0ce xn--h2brj9c xn--h2brj9c8c xn--h2breg3eve xn--45brj9c xn--45br5cyl xn--54b7fta0cc " +
  "xn--s9brj9c xn--gecrj9c xn--3hcrj9c xn--xkc2dl3a5ee0h xn--xkc2al3hye2a xn--fzc2c9e2c xn--fpcrj9c3d xn--2scrj9c xn--rvc1e0am3e xn--mgbcpq6gpa1a " +
  "xn--ogbpf8fl xn--mgb2ddes xn--mgbah1a3hjkrd xn--55qx5d xn--io0a7i xn--ses554g xn--czru2d xn--zfr164b xn--3ds443g xn--vuq861b xn--6qq986b3xl " +
  "xn--fiq228c5hs xn--hxt814e xn--czr694b xn--rhqv96g xn--1qqw23a xn--xhq521b xn--efvy88h xn--fiq64b xn--55qw42g xn--nqv7f xn--nqv7fs00ema " +
  "xn--6frz82g xn--3bst00m xn--45q11c xn--30rr7y xn--9et52u xn--fjq720a xn--unup4y xn--vhquv xn--imr513n xn--kput3i xn--9krt00a xn--g2xx48c " +
  "xn--fct429k xn--8y0a063a xn--5tzm5g xn--cck2b3b xn--bck1b9a5dre4c xn--gckr3f0f xn--q9jyb4c xn--tckwe xn--1ck2e1b xn--mk1bu44c xn--t60b56a " +
  "xn--ngbc5azd xn--ngbe9e0a xn--mgbab2bd xn--mgbca7dzdo xn--ngbrx xn--mgbt3dhd xn--mgbaakc7dvf xn--4gbrim xn--i1b6b1a6a2e xn--11b4c3d " +
  "xn--c2br7g xn--42c2d9a xn--9dbq2a xn--mxtq1m xn--vermgensberater-ctb xn--vermgensberatung-pwb").split(" "));
// Is the ending of this address (as written, and as the ASCII host a browser reads) one in another alphabet?
function idnEnding(shown, host) {
  const w = shown.replace(/\.$/, "").split("."), last = w[w.length - 1], tld = host.split(".").pop();
  if (w.length < 2 || !XN_TLD.test(tld) || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) return false;
  if (/^xn--/i.test(last)) return true;
  return !/[a-z\u00c0-\u024f\u1e00-\u1eff]/i.test(last) && (IDN_TLDS.has(tld) || /[a-z0-9]/i.test(w.slice(0, -1).join(".")));
}
const offHost0 = s => { try { return s.officialUrl ? new URL(s.officialUrl).hostname.replace(/^www\./, "").toLowerCase() : null; } catch (e) { return null; } };
// What the letter checker reads from a record, worked out once per record rather than once per message: its official
// host and claim hosts, its case number as mentions reads it, and its aliases' stems. Keyed by the record, and worked
// out again whenever one of the fields it comes from has changed.
const recMemo = new WeakMap();
function recInfo(s) {
  let r = recMemo.get(s);
  // (The fields as they were: the same strings and the same lists, at the same lengths, with the same items.)
  const same = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));
  if (!r || r.u !== s.officialUrl || r.c !== s.caseNo || !same(r.ch, s.claimHosts) || !same(r.al, s.aliases)) {
    const off = offHost0(s);
    r = { u: s.officialUrl, c: s.caseNo, ch: Array.isArray(s.claimHosts) ? s.claimHosts.slice() : s.claimHosts, al: Array.isArray(s.aliases) ? s.aliases.slice() : s.aliases,
      off, claims: siteHosts(s).filter(h => h !== off), docket: s.caseNo ? docket(s.caseNo) : null, flat: s.caseNo ? fold(s.caseNo).replace(/[^a-z0-9]/g, "") : "",
      aliases: (s.aliases || []).map(a => [a, stems(a).join(" ")]) };
    recMemo.set(s, r);
  }
  return r;
}
const offHost = s => (s && typeof s === "object" ? recInfo(s).off : null);
// A record's own text (what people see of it, one string a line), with the sites and phone numbers it names, read once
// per record while the text stays the same.
const textMemo = new WeakMap();
// The own text of the records one message names, read as sentences (see analyzeMessage), for the next message about them.
const ownMemo = new Map();
function recText(s) {
  const t = peopleStrings(s).map(x => x[1]).join("\n");
  let r = textMemo.get(s);
  if (!r || r.t !== t) { r = { t, hosts: null, phones: null, need: null }; textMemo.set(s, r); }
  return r;
}
// The other hosts the official site sends people to for filing (claimHosts, listed in seeds.json from the
// official site's own claim link): a real notice or the official site's "File a claim" button can link there, so they aren't
// look-alikes.
const claimHostsOf = s => recInfo(s).claims;
// Hosts are compared label by label, and only as a browser reads them: lower-case ASCII letters, digits, hyphens and dots,
// from a successful parse. A host kept as written because it wouldn't parse, or one holding any other character
// ("kroger-payouts.com／.krogersavingsclubsettlement.com", "a_b.krogersavingsclubsettlement.com"), is on no site we know.
const PARSED_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/;
function onHost(host, h) {
  if (typeof host !== "string" || typeof h !== "string" || !h) return false;
  // The same host, or one that ends in "." and the whole of h: its last labels are h's labels.
  if (host !== h && !(host.length > h.length + 1 && host.charCodeAt(host.length - h.length - 1) === 46 && host.endsWith(h))) return false;
  return PARSED_HOST.test(host) && PARSED_HOST.test(h);
}
// The host a browser would really go to, in its ASCII (punycode) form: "settlemént.com" is "xn--settlemnt-f4a.com".
// A host that can't be parsed but has non-ASCII letters is kept as written, so it still reads as a look-alike.
// An address a browser can't open, found without asking the URL parser (which throws, and a throw costs far more than
// a check: a pasted page of "http://:b" took a third of a second): no host, a port that isn't a number, or a "%" that
// doesn't start an escape. Anything else is left to the parser.
function urlWontParse(s) {
  const auth = s.split(/[/?#\\]/, 1)[0], hp = auth.slice(auth.lastIndexOf("@") + 1);
  if (!hp) return true;
  if (hp[0] === "[") return false;
  const c = hp.lastIndexOf(":"), host = c < 0 ? hp : hp.slice(0, c), port = c < 0 ? "" : hp.slice(c + 1);
  if (!host || (port && (!/^\d{1,5}$/.test(port) || Number(port) > 65535))) return true;
  if (/%(?![0-9a-f]{2})/i.test(host)) return true;
  // Escapes for characters a host can't hold ("%00", "%2F") are as bad as the characters.
  const h = host.replace(/%([0-7][0-9a-f])/gi, (m, x) => String.fromCharCode(parseInt(x, 16)));
  if (/[\x00-\x20#%/:<>?@[\\\]^|\x7f]/.test(h.replace(/%[89a-f][0-9a-f]/gi, ""))) return true;
  // A host that ends in a number is read as an IPv4 address ("..0..", "1.2.3.4.5" can't be one).
  const parts = h.split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  if (/^(?:0x[0-9a-f]*|\d+)$/i.test(parts[parts.length - 1])) return parts.length > 4 || parts.some(x => !/^(?:0x[0-9a-f]*|0[0-7]*|[1-9]\d*)$/i.test(x));
  return false;
}
function realHost(s) {
  if (!urlWontParse(s)) try { return new URL("https://" + s).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, ""); } catch (e) { /* below */ }
  return /[^\x00-\x7f]|xn--/.test(s) ? s.replace(/^www\./, "").replace(/\.$/, "") : null;
}
// Accented letters, or letters from another alphabet, in a web address: made to look like an ordinary one.
const lookAlike = host => /(^|\.)xn--|[^\x00-\x7f]/.test(host);
const shapeOk = (host, loose) => hostish(host.replace(/[^\x00-\x7f]/g, "a"), loose);
const decode = s => { try { return decodeURIComponent(s); } catch (e) { return s; } };
// "the claim form.Then visit", "opt-out.Objections", "2018-2024.Payments": two sentences run together (common in text
// pasted from a PDF or read from a photo), not an address. Only for a word (hyphens and digits allowed), a dot and a
// capitalised word with nothing else around it.
const runTogether = chunk => { const m = /^[^A-Za-z0-9]*([A-Za-z0-9-]*[A-Za-z0-9])\.([A-Z][a-z]+)[.,;:!?'’"”)]*$/.exec(chunk); return !!m && /[a-z0-9]$/.test(m[1]); };
// A domain-looking local part ("official.com@other.com") is a disguise only when it ends like a website does;
// "support.team@other.com" is just an email address.
// The cheap new endings scam sites favour.
const CHEAP_TLD = new Set("xyz top site online club shop store live app link click vip win work icu buzz fun rest sbs cfd bond cyou lat xin quest mom lol monster cam party science racing review date men faith download webcam bid stream gdn ooo wang ren kim rocks guru ninja tips tools gift deals sale shopping zip mov".split(" "));
const DISGUISE_TLD = /\.(?:com|org|net|gov|edu|us|info|co|io|biz)$/;
// Links are read from the text as written, not the folded text: folding strips accents, which turned
// "goodrxprivacysettlemént.com" into the official address. Each link keeps where it starts in the text (index), and
// whether it was written as an email address (email: the part before "@"). unparsed lists words that look like a web
// address the checker can't read as one ("kroger-claims.zzz" is read; "krogerclaims.zzz" isn't), so it can say so.
// "http://[2001:db8::1]/claim": a bracketed IPv6 address after the scheme is part of the link.
const CHUNK = /https?:\/\/\[[0-9a-f:.%]{2,60}\][^\s<>()[\]{}"“”„″«»]*|[^\s<>()[\]{}"“”„″«»]+/giu;
// What one word of the text holds: { rs, pieces }. rs lists what it holds, each { link } or { unparsed } (written like an
// address, but one we can't read), with p (the piece it's in, or -1 for one only the whole word gives), off and len
// (where it is in that piece). pieces: the word cut at each character that ends an address ({ text, at }).
// Each word is read once per analysis (analyzeMessage sets the memo): the links, how often each address is written and
// the gate's text all read the same words.
let chunkMemo = null;
function readChunk(chunk) {
  if (!chunkMemo) return readChunk0(chunk);
  let r = chunkMemo.get(chunk);
  if (r === undefined) { r = readChunk0(chunk); chunkMemo.set(chunk, r); }
  return r;
}
// A character that ends a web address where it's written: a symbol, an arrow, an emoji, punctuation an address can't
// hold, a control character ("™", "®", "→", "|", "•", "、", "👉", U+0085). A linkifier stops there, and so does a person
// copying the address. Letters of any alphabet, digits, marks, dashes and invisible format characters don't. As a browser
// reads a whole word (not strict), nor do the characters it maps onto an address's own punctuation ("／", "？", "＃", "＠",
// "："; "℀" is "a/c"); a link with a scheme is also parsed exactly as written (readChunk0), never after mapping them.
const URL_ASCII = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%\\]/;
const URL_ONLY = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%\\]*$/;
// As a person or a linkifier reads a word (strict), every character outside ASCII ends an address except a letter (not
// a modifier letter such as "ʰ"), a mark, a digit, a dash, a soft hyphen and the three full stops a browser reads as dots
// ("。", "．", "｡"). So a number that's really a symbol ("①", "⓪"), an invisible format character, an ellipsis ("…", "‥")
// and the look-alikes of a URL's punctuation ("？", "／", "＠", "㏇", "․") end it: a person reading
// "krogersavingsclubsettlement.com？@kroger-payouts.com" or "Hurry…efta-payouts.com" types the addresses on either side.
const breakerMemo = [new Map(), new Map()];
function breaker(ch, strict) {
  const memo = breakerMemo[strict ? 1 : 0];
  let b = memo.get(ch);
  if (b === undefined) {
    if (ch.length === 1 && ch.charCodeAt(0) < 0x80) b = !URL_ASCII.test(ch);
    else if (strict) b = ch !== "\u00ad" && !(/^[\p{L}\p{M}\p{Nd}\p{Pd}−。．｡]$/u.test(ch) && !/^\p{Lm}$/u.test(ch));
    else if (/^[\p{L}\p{M}\p{N}\p{Cf}\p{Pd}−。．｡]$/u.test(ch)) b = false;
    else { const n = ch.normalize("NFKC"); b = !(n !== ch && /^[\x21-\x7e]+$/.test(n) && /[/?#@:\\.]/.test(n)); }
    if (memo.size < 4000) memo.set(ch, b);
  }
  return b;
}
function cutAtBreakers(word, strict) {
  if (URL_ONLY.test(word)) return word ? [{ text: word, at: 0 }] : [];
  const out = []; let at = 0, pos = 0;
  for (const ch of word) {
    if (breaker(ch, strict)) { if (pos > at) out.push({ text: word.slice(at, pos), at }); at = pos + ch.length; }
    pos += ch.length;
  }
  if (pos > at) out.push({ text: word.slice(at, pos), at });
  return out;
}
// "goodrx-claims·com", "goodrx-claims,com", "goodrx-claims․com": an address written with something that only looks like a dot.
const PSEUDO_DOT = /^([a-z0-9][a-z0-9-]{1,62})[·⸱‧∙•,․﹒⋅]([a-z]{2,24})$/;
const pseudoDot = w => { const pd = PSEUDO_DOT.exec(w); return !!pd && IANA_TLDS.has(pd[2]) && (/[-\d]/.test(pd[1]) || /^(?:com|net|org|info)$/.test(pd[2])); };
const resKey = r => (r.link ? `l|${r.link.host}|${r.link.raw}|${r.link.disguise || ""}|${r.link.nfkc ? 1 : ""}` : `u|${r.unparsed}`);
// At most this many links with a scheme in one word are each parsed to the word's end (a letter has one).
const MAX_SCHEMES = 8;
// The longest word the compatibility reading reads (an address is far shorter).
const MAX_NFKC_WORD = 2000;
// A look-alike of a URL's punctuation: a character a browser maps onto "/", "?", "#", "\\", "@", ":" or "." ("／", "？", "＠",
// "℀", "㏇", "․"). A person or a linkifier stops there, and what follows is no address of its own: it's read as the path
// of the address before it ("kroger-payouts.com／.krogersavingsclubsettlement.com" opens kroger-payouts.com, whatever
// its path names; "kroger-payouts.com＠krogersavingsclubsettlement.com" is never an email address at the official site).
const lookPunct = ch => ch.length === 1 && ch.charCodeAt(0) >= 0x80 && breaker(ch, true) && !breaker(ch, false) && !/^[\p{L}\p{M}\p{N}\p{Cf}\p{Pd}−。．｡]$/u.test(ch);
const slashLooks = t => (/[^\x00-\x7f]/.test(t) ? t.replace(/[^\x00-\x7f]/g, ch => (lookPunct(ch) ? "/" : ch)) : t);
function readChunk0(chunk) {
  const cut = cutAtBreakers(chunk, true), rs = [], keys = new Set(), hosts = new Set();
  // (A reading after the first adds a link only where it says something new: another site, a disguise, or a link that
  // passes you on where the first reading's didn't.)
  const same = (x, l) => x.link && x.link.host === l.host && (x.link.disguise || "") === (l.disguise || "") && !!x.link.nfkc === !!l.nfkc && (x.link.redirect || !l.redirect);
  const add = (r, p) => {
    const k = resKey(r);
    if (keys.has(k) || (p < 0 && r.link && rs.some(x => same(x, r.link)))) return;
    keys.add(k); r.p = p; rs.push(r); if (r.link && !r.link.nfkc) hosts.add(r.link.host);
  };
  const bare = chunk.toLowerCase().replace(/^[^\p{L}\p{N}]+|[.,;:!?'’*…]+$/gu, "");
  if (cut.length > 1 && pseudoDot(bare)) return { rs: [{ unparsed: bare, p: -1, off: 0, len: 0 }], pieces: cut };
  // Pieces cut by a look-alike of a URL's punctuation are one piece, with "/" in its place.
  const pieces = [];
  for (const p of cut) {
    const last = pieces[pieces.length - 1];
    if (last && last.at + last.text.length + 1 === p.at && lookPunct(chunk[p.at - 1])) last.text += "/" + p.text;
    else pieces.push({ text: p.text, at: p.at });
  }
  // 1. As a person or a linkifier reads it: cut at each symbol, each piece read as written (the URL parser each host goes
  // through maps "ｋｒｏｇｅｒ" to "kroger", as a browser does).
  pieces.forEach((p, i) => readPiece(p.text).forEach(r => add(r, i)));
  if (!URL_ONLY.test(chunk)) {
    // 2. As a browser reads the whole word: a digit or a letter that's really a symbol ("①", "ʰ"), or an invisible
    // character, can join two pieces into another address ("evil①krogersavingsclubsettlement.com" is evil1…).
    const whole = cutAtBreakers(chunk, false).map(p => ({ text: slashLooks(p.text), at: p.at }));
    if (whole.length !== pieces.length || whole.some((p, i) => p.text !== pieces[i].text)) whole.forEach(p => readPiece(p.text).forEach(r => add(r, -1)));
    // 3. Each link exactly as a browser opens it, from its scheme to the end of the word with nothing cut or mapped:
    // "https://krogersavingsclubsettlement.com？@kroger-payouts.com/claim" opens kroger-payouts.com. A word without a
    // scheme that holds a look-alike is read as a linkifier would link it, from its first letter.
    let n = 0;
    for (const m of chunk.matchAll(/https?:\/\//gi)) {
      if (++n > MAX_SCHEMES) { add({ unparsed: chunk.slice(m.index, m.index + 60), off: 0, len: 0 }, -1); break; }
      readPiece(chunk.slice(m.index, m.index + 4000)).forEach(r => add(r, -1));
    }
    if (!n && pieces.length < cut.length) {
      const from = chunk.search(/[\p{L}\p{N}]/u);
      if (from >= 0) readPiece("http://" + chunk.slice(from, from + 4000)).forEach(r => { if (r.link) add(r, -1); });
    }
    // 4. With compatibility characters read as what they stand for ("kroger-payouts․com" is kroger-payouts.com to a
    // person; "™" is "tm", "ⓧ" is "x"). A browser doesn't read a word that way, so a site only this reading gives is
    // never vouched for (nfkc): a reading of the official site here is "an address we can't check". Nor does a reading
    // count that only adds an ending that doesn't exist to an address read above ("www.kroger-payouts.com™" is
    // "…comtm", which goes nowhere), and an address it can't read counts only where nothing above gave a link.
    if (chunk.length <= MAX_NFKC_WORD) {
      const nk = chunk.normalize("NFKC");
      if (nk !== chunk) {
        const anyLink = rs.some(r => r.link);
        const nowhere = r => !IANA_TLDS.has(r.link.host.split(".").pop()) && rs.some(x => x.link && r.link.host.startsWith(x.link.host));
        // A compatibility "@" ("＠", "﹫") is never a browser's "@": a host holding one can't be opened at all, so this
        // reading's "disguise" isn't one. It's kept as an address we can't check that names the site before the "＠"
        // (compatAt), never as a disguised link to the site after it.
        const compatAt = !chunk.includes("@") && (/[＠﹫]/.exec(chunk) || [])[0];
        cutAtBreakers(nk.slice(0, 2 * MAX_NFKC_WORD), false).forEach(p => readPiece(p.text).forEach(r => {
          if (r.link && r.link.disguise && compatAt) r = { link: Object.assign({}, r.link, { disguise: null, compatAt, before: r.link.disguise }) };
          if (r.link) { if (!hosts.has(r.link.host) && !nowhere(r)) add({ link: Object.assign({}, r.link, { nfkc: chunk.slice(0, 80) }), off: 0, len: 0 }, -1); }
          else if (!anyLink) add(r, -1);
        }));
      }
    }
  }
  // 5. The net under every reading: each run of plain address characters (a-z, digits, dots, hyphens) is read as an
  // address, whatever is glued to it (a dash, a mark, a symbol, a letter of another alphabet after it:
  // "efta-payouts.com—is open", "kroger-payouts.com̀", "Hurry…efta-payouts.com"), so an address is never read as nothing.
  // Except a run in a link's path, query or fragment (what that link passes you on to, which embeddedTargets reads),
  // after a look-alike of a URL's punctuation (the same), an email address's name (before "@"), a site read above, and a
  // run that goes on from a letter of another alphabet ("ｋｒｏｇｅｒ-payouts.com", "kröger-payouts.com": the whole word
  // is the address, read above).
  netRead(chunk, pieces, hosts, add);
  rs.sort((x, y) => (x.p < 0) - (y.p < 0) || x.p - y.p || (x.off || 0) - (y.off || 0));
  return { rs, pieces };
}
// (A full stop from another script ends a run here: a person reads "kroger-payouts.com．krogersavingsclubsettlement.com"
// as kroger-payouts.com and a sentence after it, though a browser reads it as one address, read above.)
const NET_TOKEN = /https?:\/\/|(?:data|javascript|vbscript|file|ftps?|blob|filesystem|intent):|[A-Za-z0-9.\-\u00ad\u2010\u2011\ufe63\uff0d]+|[^A-Za-z0-9.\-\u00ad\u2010\u2011\ufe63\uff0d]+/giu;
const NET_RUN = /^[A-Za-z0-9.\-\u00ad\u2010\u2011\ufe63\uff0d]/;
function netRead(chunk, pieces, hosts, add) {
  if (!chunk.includes(".")) return;
  let auth = false, path = false, prevHost = false, n = 0;
  for (const m of chunk.matchAll(NET_TOKEN)) {
    const tok = m[0];
    // (A scheme inside a link's path or query is part of it: "…/r?u=https://…".)
    if (/^https?:\/\/$/i.test(tok)) { if (!path) auth = true; prevHost = false; continue; }
    // A link a browser runs or opens without a website ("ftp://", "javascript:"): read above as one we can't check.
    if (/^(?:data|javascript|vbscript|file|ftps?|blob|filesystem|intent):$/i.test(tok)) { path = true; continue; }
    if (!NET_RUN.test(tok)) {
      // The first "/", "?", "#" or "\" after a link's host (or a look-alike of one of them, "@", ":" or ".") starts its path.
      if ((auth || prevHost) && (/[/?#\\]/.test(tok) || [...tok].some(lookPunct))) { path = true; auth = false; }
      prevHost = false;
      continue;
    }
    prevHost = false;
    if (path || ++n > 40) continue;
    const s = m.index, e = s + tok.length, next = chunk[e] || "";
    // (An email address's name; what follows "%" is part of an escape, which the readings above decode.)
    if (next === "@" || chunk[s - 1] === "%") continue;
    // What comes before the run, past any marks on it: a letter of another alphabet (or one a mark sits on) goes on into it.
    let j = s - 1; while (j >= 0 && /\p{M}/u.test(chunk[j])) j--;
    const before = j < 0 ? "" : j > 0 && /[\udc00-\udfff]/.test(chunk[j]) ? String.fromCodePoint(chunk.codePointAt(j - 1)) : chunk[j];
    if (before && (j < s - 1 ? /[\p{L}\p{N}]/u.test(before) : /\p{L}/u.test(before))) continue;
    const plain = tok.replace(/\u00ad/g, "").replace(/[\u2010\u2011\ufe63\uff0d]/g, "-");
    const lead = plain.length - plain.replace(/^[.-]+/, "").length;
    let run = plain.slice(lead).replace(/[.-]+$/, "");
    if (!run.includes(".") || run.length > 253) continue;
    run = run.slice(0, tldEnd(run.toLowerCase()));
    const r = readBare(run.toLowerCase(), run);
    if (!r) continue;
    prevHost = !!r.link;
    if (r.link && hosts.has(r.link.host)) continue;
    // Where it is: the piece it's in (a run never spans a symbol), for the gate's text.
    const k = plain.length === tok.length ? pieces.findIndex(p => p.at <= s && s < p.at + p.text.length) : -1;
    add(Object.assign(r, { off: k >= 0 ? s - pieces[k].at + lead : 0, len: k >= 0 ? run.length : 0 }), k);
  }
}
// One piece of a word (no symbol that ends an address in it), as [{ link } or { unparsed }, with off and len]. Links are
// read from the text as written, not the folded text: folding strips accents, which turned "goodrxprivacysettlemént.com"
// into the official address. The full stops a browser reads as dots ("。", "．", "｡") are read as dots.
const HOST_CH = String.raw`[\p{L}\p{M}\p{N}\p{Cf}\p{Pd}−]`;
// Each run of host characters and dots is read from where it starts (a pattern tried at every letter of a long word went
// back through all of it, letter by letter), at most 320 characters of it at a time (a host has at most 253).
const HOST_RUN = new RegExp(String.raw`[\p{L}\p{M}\p{N}\p{Cf}\p{Pd}−.]{1,320}`, "gu");
const HOST_PREFIX = new RegExp(String.raw`^(?:www\.)?${HOST_CH}+(?:\.${HOST_CH}+)+`, "u");
const SENT_END = /[.,;:!?'’*…]/;
const EMAIL_DOMAIN = new RegExp(String.raw`^${HOST_CH}+(?:\.${HOST_CH}+)+`, "u");
const IDNA_DOTS = /[。．｡]/g;
function readPiece(text) {
  const low = text.toLowerCase().replace(IDNA_DOTS, "."), cased = low.length === text.length ? text.replace(IDNA_DOTS, ".") : low;
  const out = [];
  readRange(low, cased, 0, low.length, (r, lo, hi) => { r.off = lo; r.len = hi - lo; out.push(r); }, 0);
  return out;
}
// Where an address written without a scheme ends: after its ending, when what follows can't go on with it. A dash, a mark
// or an invisible character after a real ending ("efta-payouts.com—is open", "kroger-payouts.com̀", a keycap on the "m"),
// or a hyphen and a word after one ("efta-payouts.com-it takes two minutes"), isn't part of the address a person reads.
function tldEnd(c) {
  const a = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+/.exec(c);
  if (!a) return c.length;
  const s = a[0], dot = s.lastIndexOf("."), last = s.slice(dot + 1);
  if (!IANA_TLDS.has(last)) {
    const k = last.indexOf("-");
    return k >= 2 && IANA_TLDS.has(last.slice(0, k)) && !(s.length < c.length && /^\p{L}/u.test(c.slice(s.length))) ? dot + 1 + k : c.length;
  }
  return s.length < c.length && /^[\p{M}\p{Cf}\p{Pd}−]/u.test(c.slice(s.length)) && c[s.length] !== "\u00ad" ? s.length : c.length;
}
function readRange(low, cased, lo, hi, push, depth) {
  // From the first letter or digit, without "'s" and the punctuation that ends a sentence (read a character at a time:
  // a pattern for the end went back through every run of dots).
  while (lo < hi && !/[\p{L}\p{N}]/u.test(low[lo])) lo++;
  while (hi > lo && SENT_END.test(low[hi - 1])) hi--;
  if (hi - lo >= 2 && /['’]/.test(low[hi - 2]) && low[hi - 1] === "s") { hi -= 2; while (hi > lo && SENT_END.test(low[hi - 1])) hi--; }
  if (lo >= hi) return;
  const raw = low.slice(lo, hi);
  // "site:https://…", "evil.com,https://official.com": what's before the scheme is read on its own.
  const sch = raw.search(/https?:\/\//);
  if (sch > 0 && depth < 6) { readRange(low, cased, lo, lo + sch, push, depth + 1); readRange(low, cased, lo + sch, hi, push, depth + 1); return; }
  // Links a browser runs or opens without a website: a script, a page packed into the link, a file, an FTP server.
  if (/^(?:data|javascript|vbscript|file|ftps?|blob|filesystem|intent):\S/.test(raw)) { push({ unparsed: raw.slice(0, 60) }, lo, hi); return; }
  if (/^https?:\/\/(?:[/?#]|$)/.test(raw)) return;  // a scheme with nothing after it
  if (/^https?:\/\/\[/.test(raw)) {
    // A bare IPv6 address ("http://[2001:db8::1]/claim"): a number, not a named website.
    const v6 = /^https?:\/\/\[([0-9a-f:.%]{2,60})\]/.exec(raw);
    if (v6) push({ link: { raw, host: `[${v6[1]}]`, disguise: null, lookalike: null, ip: true, email: null, glued: false, redirect: false, targets: [] } }, lo, hi);
    return;
  }
  if (!raw.includes(".") && !/^https?:\/\//.test(raw)) { if (pseudoDot(raw)) push({ unparsed: raw }, lo, hi); return; }
  if (/^https?:\/\//.test(raw)) { readUrl(raw, push, lo, hi, cased.slice(lo, hi)); return; }
  if (/^[^@/]+@[^@/]+$/.test(raw)) {
    const k = raw.indexOf("@"), local = raw.slice(0, k), dm = EMAIL_DOMAIN.exec(raw.slice(k + 1));
    const dom = dm ? dm[0] : raw.slice(k + 1), lh = realHost(local), dh = realHost(dom);
    let r = null;
    if (lh && hostish(lh) && DISGUISE_TLD.test(lh)) r = finishLink(raw, dh, { disguise: local, shown: dom });
    else if (dh && (shapeOk(dh, true) || isIPv4(dh))) r = finishLink(raw, dh, { shown: dom, email: local });
    if (r) push(r, lo, hi);
    // A name before "@" written like a stranger's site ("efta-pay.top@www.eftabankingsettlement.com"): a person can read it
    // as the address to visit, so it's one we can't check. ("support.team@…" is a name.)
    if (r && !r.link.disguise && lh && hostish(lh) && (/[-\d]/.test(lh.split(".")[0]) || CHEAP_TLD.has(lh.split(".").pop()))) push({ unparsed: local }, lo, lo + k);
    // What follows the address's domain in the same piece ("evil@kroger-payouts.com~x.com") is read on its own.
    if (dm && dm[0].length < raw.length - k - 1 && depth < 6) readRange(low, cased, lo + k + 1 + dm[0].length + 1, hi, push, depth + 1);
    return;
  }
  // Addresses without a scheme, each read from where it starts to the first character a host can't hold ("www.kroger-
  // payouts.com~", "visit:www.kroger-payouts.com", "kroger-payouts.com&claim"), or to the end of the piece when a path,
  // a query or a port follows it.
  let pos = 0, n = 0, steps = 0;
  while (pos < raw.length) {
    // (A word of thousands of address-like pieces that aren't addresses is read only so far, and said to be unreadable.)
    if (++steps > 2000) { push({ unparsed: raw.slice(pos, pos + 60) }, lo + pos, hi); return; }
    HOST_RUN.lastIndex = pos;
    const run = HOST_RUN.exec(raw);
    if (!run) break;
    const lead = run[0].length - run[0].replace(/^\.+/, "").length, m = HOST_PREFIX.exec(run[0].slice(lead));
    if (!m) { pos = run.index + run[0].length + 1; continue; }
    pos = run.index + lead;
    const e = pos + tldEnd(m[0]), rest = raw.slice(e, e + 8);
    const ae = /^(?::\d{1,5})?(?:[/?#]|$)/.test(rest) ? raw.length : e;
    const r = readBare(raw.slice(pos, ae), cased.slice(lo + pos, lo + ae));
    if (r) {
      push(r, lo + pos, lo + ae);
      // Joined to the word before it by a character a browser keeps in a host ("evil_krogersavingsclubsettlement.com"):
      // the host a browser would go to isn't the one read here, so it can't be checked.
      if (pos > 1 && /[_~$&*+=]/.test(raw[pos - 1]) && /[\p{L}\p{N}]/u.test(raw[pos - 2])) push({ unparsed: raw.slice(0, e).replace(/^[^\p{L}\p{N}]+/u, "").slice(-80) }, lo, lo + e);
      if (++n >= 12 && ae < raw.length) { push({ unparsed: raw.slice(ae, ae + 60) }, lo + ae, hi); return; }
      pos = ae + 1;
    } else pos = e + 1;  // a word, not an address: what follows it ("4.99/www.kroger-payouts.com") is read on its own
  }
}
// A link with a scheme: its host as a browser reads it.
function readUrl(raw, push, lo, hi, cased) {
  let u = null; if (!urlWontParse(raw.replace(/^https?:\/\//, ""))) try { u = new URL(raw); } catch (e) { u = null; }
  const shown = raw.replace(/^https?:\/\//, "").split(/[/?#\\]/)[0].replace(/^.*@/, "").replace(/:\d*$/, "");
  // The host as a browser reads it: "http://0xb9172c0a/", "http://3105303562/" and "http://0271.0x17.44.10/" are all
  // the dotted address 185.23.44.10.
  const host = u ? realHost(u.hostname) : realHost(shown);
  // What a person reads as the address: the letters, digits, hyphens and dots it starts with ("https://kroger-payouts.com~/claim",
  // "https://kroger-payouts.com—.krogersavingsclubsettlement.com"). Read too, whenever it isn't the browser's host.
  const pm = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+/.exec(shown), pa = pm ? pm[0].slice(0, tldEnd(pm[0])) : "", ph = pa ? realHost(pa) : null;
  const prefixToo = () => { if (ph && ph !== host && shapeOk(ph, true)) push(finishLink(pa, ph, { shown: pa }), lo, hi); };
  // A link a browser can't open ("https://official.com%40evil.example/") can't be checked either: never skipped. Nor
  // can one to a host with no ending ("http://intranet/"), nor one whose host holds anything but letters, digits,
  // hyphens and dots.
  if (!host || (!host.includes(".") && !host.includes(":"))) { if (shown) push({ unparsed: shown }, lo, hi); return; }
  if (!lookAlike(host) && !/^\[/.test(host) && /[^a-z0-9.-]/.test(host)) { push({ unparsed: shown || host }, lo, hi); prefixToo(); return; }
  // A host the browser rejects as written opens nothing. When its first character that isn't ASCII is one a person or a
  // linkifier stops at ("https://kroger-payouts.com㏇krogersavingsclubsettlement.com", "…com／.krogersavingsclubsettlement.com"),
  // what they open is the address before it, and the rest is that link's path (read on its own); otherwise (a letter of
  // another alphabet, a right-to-left one too: "https://krogersavingsclubsettlement.comاkroger-payouts.com") the link is
  // the whole of it, which can't be opened, so it's an address we can't check. The address before it is read either way.
  if (!u && /[^\x00-\x7f]/.test(shown)) {
    const first = String.fromCodePoint(shown.codePointAt(shown.search(/[^\x00-\x7f]/)));
    if (!breaker(first, true) || !(ph && shapeOk(ph, true))) push({ unparsed: shown }, lo, hi);
    if (ph && shapeOk(ph, true)) prefixToo();
    return;
  }
  // An ending of one letter doesn't exist ("https://kroger-payouts.c℀…").
  if (/\.[a-z]$/.test(host)) { push({ unparsed: shown }, lo, hi); prefixToo(); return; }
  // A host whose ending doesn't exist only because something is glued after a real one ("https://www.eftabankingsettlement.com—it's
  // quick"): the browser goes nowhere, and a person reads the address before it.
  if (ph && ph !== host && !isIPv4(host) && !/^\[/.test(host) && !IANA_TLDS.has(host.split(".").pop()) && IANA_TLDS.has(ph.split(".").pop())) { prefixToo(); return; }
  // A name before "@" is a disguise when it holds an address ("https://krogersavingsclubsettlement.com？@kroger-payouts.com"
  // opens kroger-payouts.com).
  const user = u && u.username ? decode(u.username) : "";
  push(finishLink(raw, host, { shown, cased, disguise: user && (hostish(realHost(user) || "") || /[a-z0-9-]\.[a-z]{2,}/i.test(user)) ? user : null }), lo, hi);
  prefixToo();
}
// An address without a scheme ("www.kroger-payouts.com/claim", "kroger-payouts.zzz"), or null when it's a word.
function readBare(raw, asWritten0) {
  const shown = raw.split(/[/?#:]/)[0];
  const host = realHost(shown);
  // "4.99" or "20.2024" is a number, even though a browser would read it as an IP address. A dotted quad is an address
  // only with a path or a port ("45.33.12.9/claim"); "Version: 1.0.2.32" in a site's footer is a version number.
  if (!host || (isIPv4(host) && (!isIPv4(shown.replace(/^www\./, "")) || !/^[/?#]|^:\d/.test(raw.slice(shown.length))))) return null;
  // An address with a real ending and something not ASCII glued on or an accent on its ending, which a browser reads
  // into a made-up ending ("kroger-payouts.comé" is kroger-payouts.xn--com-dma, "ECSI-PAYOUT.INFÒ" is …xn--inf-…): one
  // we can't check, never a word.
  if (/[^\x00-\x7f]/.test(shown) && !IANA_TLDS.has(host.split(".").pop())) {
    const real = t => { const ap = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.exec(t); return !!ap && IANA_TLDS.has(ap[0].split(".").pop().toLowerCase()); };
    if (real(shown) || real(shown.normalize("NFD").replace(/\p{M}/gu, ""))) return { unparsed: shown };
  }
  // The address as written, with its capitals: "opt-out.Objections" is two sentences, "kroger-payouts.zzz" an address.
  const asWritten = asWritten0.slice(0, shown.length);
  const lower = asWritten === asWritten.toLowerCase(), tld = host.split(".").pop();
  // Any ending counts when the text plainly is an address: "www." or a path or port. So does any real ending (.ink,
  // .mov, .zip) on a hyphenated name written in lower case ("kroger-payouts.ink"); "Long-form.notice" is two sentences.
  const pathy = /^www\./.test(raw) || /^[/?#]|^:\d/.test(raw.slice(shown.length));
  const loose = pathy || (/-/.test(shown) && lower && IANA_TLDS.has(tld));
  if (!isIPv4(host) && !SHORTENERS.has(host) && !shapeOk(host, loose) && !idnEnding(shown, host)) {
    // Something written like an address with an ending we don't list: it can't be checked. That's any real ending
    // (.ink, .foo, .zip) written as an address is (all lower case, ALL CAPS, CamelCase, or with a digit or hyphen before
    // the dot), an unknown ending written all in lower case, and anything with "www." or a path whose ending is letters
    // ("evil.c/o.krogersavingsclubsettlement.com", which is what "evil.c℅.krogersavingsclubsettlement.com" becomes).
    // "Thank you.Here is" and "COURT-APPROVED.NOTICE" are words.
    const p = host.split("."), first = asWritten.slice(0, asWritten.lastIndexOf("."));
    const wordy = !/[^\x00-\x7f]/.test(host) && p.every(x => x.length >= 2) && p.some(x => x.length >= 3) &&
      /^[a-z]{2,63}$/.test(tld) && !FILE_EXT.has(tld) && !WORD_TLD.has(tld);
    const deliberate = lower || asWritten === asWritten.toUpperCase() || /\p{Ll}\p{Lu}/u.test(first) || /[\d-]/.test(first);
    return (wordy && (lower || (IANA_TLDS.has(tld) && deliberate))) || (pathy && /[a-z]|[^\x00-\x7f]/.test(tld) && !FILE_EXT.has(tld)) ? { unparsed: shown } : null;
  }
  return finishLink(raw, host, { shown, cased: asWritten0, glued: runTogether(asWritten0) });
}
// A link that passes on to another address in its query ("?url=https://...", "?next=//...", "?to=evil.example",
// "?redirect=..."), and "u" or "r" when what it holds has a dot, a slash or an escape ("?u=185.23.44.10", "?r=%2F%2F…"):
// where it ends up isn't in the text, even on the official site.
const REDIRECT_NAMES = String.raw`url|uri|to|next|goto|go|redirect\w{0,12}|redir|return\w{0,12}|continue|dest\w{0,12}|target|link|out|forward|ref_url|callback\w{0,8}`;
const REDIRECT_PARAM = new RegExp(String.raw`[?&#;](?:${REDIRECT_NAMES})=[^&#\s]`, "i");
const REDIRECT_UR = /[?&#;][ur]=[^&#\s]{0,600}?(?:[./\\]|%[0-9a-f]{2})/i;
const REDIRECT_NAME = new RegExp(String.raw`^(?:${REDIRECT_NAMES}|u|r)$`, "i");
// The link a reading found: where it goes, and what it passes you on to.
function finishLink(raw, host, o) {
  if (!host) return null;
  const shown = (o.shown || host).replace(/^www\./, "").replace(/\.$/, "");
  // (Base64 is read with its capitals: o.cased is the link as written, where the reading has it.)
  const email = o.email || null, targets = email ? [] : embeddedTargets(o.cased && o.cased.length === raw.length ? o.cased : raw);
  const redirect = !email && (targets.length > 0 || REDIRECT_PARAM.test(raw) || REDIRECT_UR.test(raw) ||
    /[?&#;][^=&#]{0,40}=\s*(?:https?(?::|%3a)|%2f%2f|\/\/|www\.)/i.test(raw));
  return { link: { raw, host, disguise: o.disguise || null, lookalike: lookAlike(host) ? shown : null, ip: isIPv4(host), email, glued: !!o.glued, redirect, targets } };
}
// What a link passes you on to: an address in its path, query or fragment, decoded up to six times ("%252F%252F" is
// "//") and with full-width and ideographic dots read as dots ("efta-pay%E3%80%82top"), whether it's written as a name,
// as a number ("?u=185.23.44.10", "?u=0xb9172c0a", "?u=3105754634") or in base64 ("?r=aHR0cHM6Ly9lZnRhLXBheS50b3A=" is
// "https://efta-pay.top"). analyzeMessage reads each as a link of its own.
const decodeOnce = s => { try { return decodeURIComponent(s); } catch (e) { return s.replace(/%([0-7][0-9a-f])/gi, (m, x) => String.fromCharCode(parseInt(x, 16))); } };
// An address on its own: labels joined by dots, with an ending that exists and isn't a file's ("notice.pdf", "forms.zip").
const TARGET_HOST = /^[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,6}$/i;
const targetHost = h => { if (!TARGET_HOST.test(h)) return false; const tld = h.toLowerCase().split(".").pop(); return XN_TLD.test(tld) || (/^[a-z]{2,24}$/.test(tld) && !FILE_EXT.has(tld) && !FILE_TLD.has(tld) && (TLDS.has(tld) || IANA_TLDS.has(tld))); };
// A host written in another alphabet, as a browser reads it in ASCII ("例え.jp" is "xn--r8jz45g.jp"), or null.
const asciiHost = run => { if (urlWontParse(run)) return null; try { return new URL("http://" + run).hostname.toLowerCase().replace(/\.$/, ""); } catch (e) { return null; } };
// Where an address starts inside a value: a scheme, "//" or "\\" before a letter or digit, or "www." at a word's start.
// (Bounded runs of slashes, so a long run of them is read in one pass.)
const EMBED_START = /(?:https?:[/\\]{0,8}|[/\\]{2,8}|(?:^|[^a-z0-9.-])www\.)(?=[\p{L}\p{N}])/iu;
// A number a browser reads as an IPv4 address: dotted (four parts), or with "u", "r" or another redirect's name, any of
// its other forms ("0xb9172c0a", "3105754634", "0x7f.1").
const IP_FORM = /^(?:0x[0-9a-f]{1,8}|0[0-7]{1,11}|\d{1,10})(?:\.(?:0x[0-9a-f]{1,8}|0[0-7]{1,11}|\d{1,10})){0,3}$/i;
function ipTarget(tok, named) {
  if (!IP_FORM.test(tok)) return null;
  const dots = tok.split(".").length - 1;
  if (!(dots === 3 || (named && (/0x/i.test(tok) || dots > 0 || Number(tok) > 16777215)))) return null;
  const h = realHost(tok);
  return h && isIPv4(h) ? `http://${tok}/` : null;
}
// Base64 (or base64url) text decoded, when that's readable text naming an address.
const B64 = /^[A-Za-z0-9+/_-]{8,2000}={0,2}$/;
const B64_CH = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function unbase64(s) {
  let out = "", bits = 0, acc = 0;
  for (const ch of s.replace(/=+$/, "")) {
    const v = B64_CH.indexOf(ch === "-" ? "+" : ch === "_" ? "/" : ch);
    if (v < 0) return null;
    acc = ((acc << 6) | v) & 0xffffff; bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 255); }
  }
  return out;
}
function b64Target(v) {
  if (!B64.test(v)) return null;
  const d = unbase64(v);
  if (!d || d.length < 4 || d.replace(/[^\x20-\x7e]/g, "").length < d.length * 0.9) return null;
  if (/^\s*(?:https?:)?[/\\]{2}|^\s*www\./i.test(d)) return d.trim();
  return tokenTarget(d, false, true);
}
// The first address-shaped run in a text ("claim—efta-payouts.com"), from where it starts. In a query an email address
// ("ea=reader@gmail.com") is the reader's own, not a place to go.
function tokenTarget(v, named, inQuery) {
  let n = 0;
  for (const m of v.matchAll(/[a-z0-9.-]+/gi)) {
    if (++n > 40) break;
    // (Except one at a cheap new ending or in another alphabet: "?from=x@efta-claimdesk.top" names a site to go to.)
    if ((inQuery && v[m.index - 1] === "@" && /[a-z0-9._%+-]/i.test(v[m.index - 2] || "") && !(/\./.test(m[0]) && (CHEAP_TLD.has(m[0].replace(/[.-]+$/, "").split(".").pop().toLowerCase()) || /(?:^|\.)xn--/i.test(m[0])))) || m[0].length > 300) continue;
    const h = m[0].replace(/^[.-]+|[.-]+$/g, "");
    if (h.length >= 4 && targetHost(h)) return v.slice(m.index + m[0].indexOf(h));
    const ip = h.length >= 3 ? ipTarget(h, named) : null;
    if (ip) return ip;
  }
  // A host in another alphabet ("例え.jp", "пример.рф", "efta-claimdesk.рф"), read as a browser reads it in ASCII.
  if (/[^\x00-\x7f]/.test(v)) {
    n = 0;
    for (const m of v.matchAll(/[\p{L}\p{M}\p{N}.-]+/gu)) {
      if (++n > 40) break;
      const run = m[0].replace(/^[.-]+|[.-]+$/g, "");
      if (!/[^\x00-\x7f]/.test(run) || !run.includes(".") || run.length > 253) continue;
      const h = asciiHost(run);
      if (h && targetHost(h)) return v.slice(m.index + m[0].indexOf(run));
    }
  }
  return null;
}
// Hex-encoded text ("68747470733a2f2f…" is "https://…"), decoded when that's readable text naming an address.
function hexTarget(v) {
  if (!/^(?:[0-9a-f]{2}){8,1000}$/i.test(v) || /^\d+$/.test(v)) return null;
  let d = "";
  for (let i = 0; i < v.length; i += 2) d += String.fromCharCode(parseInt(v.slice(i, i + 2), 16));
  if (d.replace(/[^\x20-\x7e]/g, "").length < d.length) return null;
  if (/^\s*(?:https?:)?[/\\]{2}|^\s*www\./i.test(d)) return d.trim();
  return tokenTarget(d, false, true);
}
function embeddedTargets(raw) {
  let t = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/?#\\]*/, "").slice(0, 4000);
  if (t.length < 3) return [];
  for (let k = 0; k < 6 && /%[0-9a-f]{2}/i.test(t); k++) t = decodeOnce(t);
  // A dot written as an HTML entity ("kroger-payouts&#46;com") is a dot to whatever decodes it.
  // (A numeric one needs no ";" when what follows can't continue the number: "claims-desk&#46top".)
  if (/&(?:#0*46|#x0*2e|period);|&#0*46(?![0-9])|&#x0*2e(?![0-9a-f])/i.test(t)) t = t.replace(/&(?:#0*46|#x0*2e|period);|&#0*46(?![0-9])|&#x0*2e(?![0-9a-f])/gi, ".");
  if (/[^\x00-\x7f]/.test(t)) t = t.slice(0, 4000).normalize("NFKC").slice(0, 4000).replace(/[。．｡﹒․]/g, ".");
  const out = [];
  const qi = t.search(/[?#]/), path = qi < 0 ? t : t.slice(0, qi), query = qi < 0 ? "" : t.slice(qi + 1);
  const pm = EMBED_START.exec(path.slice(1));
  if (pm) out.push(path.slice(1 + pm.index).replace(/^[^\p{L}\p{N}]*?(?:https?:)?[/\\]*/iu, "").replace(/^[^a-z0-9]*www\./i, "www."));
  // A part of the path that is itself an address or holds one, whatever is around it ("…/redirect/kroger-payouts.com",
  // "…/@kroger-payouts.com", "…/.kroger-payouts.com", what "official.com\.kroger-payouts.com" is to a browser,
  // "…/out;url=kroger-payouts.com", "…/claim—efta-payouts.com", "…/out/185.23.44.10", "…/r/aHR0cHM6Ly9…"): where an open
  // redirect sends you.
  else {
    // (A number after a redirect's name, "…/out/3105754634", is read as an address the way "?out=3105754634" is.)
    const segs = path.split(/[/\;=,:]/).slice(0, 40);
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (seg.length < 3 || seg.length > 2000) continue;
      const named = i > 0 && REDIRECT_NAME.test(segs[i - 1]);
      if (seg.length < 4 && !named) continue;
      const h = b64Target(seg) || hexTarget(seg) || (seg.length <= 300 ? tokenTarget(seg, named, false) : null);
      if (h) { out.push(h); break; }
    }
  }
  // Every value in the query and the fragment: an address anywhere in it ("?r=a//kroger-payouts.com", "?u=x
  // kroger-payouts.com", "?next=//kroger-payouts.com"), not only at its start; a bare ".zip" or ".mov" address
  // ("?u=efta-pay.zip"); a number ("?u=185.23.44.10"); base64.
  for (const kv of query.split(/[?&#;]/).slice(0, 60)) {
    // (A hex number is an address in any parameter: "?view=0xb9172c0a" is 185.23.44.10.)
    const eq = kv.indexOf("="), v = kv.slice(eq + 1).trim().slice(0, 2000), named = (eq > 0 && REDIRECT_NAME.test(kv.slice(0, eq).trim())) || /^0x[0-9a-f]{1,8}$/i.test(v);
    const em = EMBED_START.exec(v);
    if (em) out.push(v.slice(em.index).replace(/^[^\p{L}\p{N}]*?(?:https?:)?[/\\]*/iu, "").replace(/^[^a-z0-9]*www\./i, "www."));
    else {
      const whole = v.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, ""), wt = whole.toLowerCase().split(".").pop();
      const h = (TARGET_HOST.test(whole) && FILE_TLD.has(wt) ? whole : null) || b64Target(v) || hexTarget(v) || tokenTarget(v, named, true);
      if (h) out.push(h);
    }
    if (out.length >= 5) break;
  }
  return out.filter(x => x && /[\p{L}\p{N}]/u.test(x)).slice(0, 5);
}
// The query and fragment of a link hold only plain words and short numbers ("?source=newsletter", "?page=2", "#section-3"; the site's own campaign tags are words too).
function plainQuery(raw) {
  const i = raw.search(/[?#]/);
  if (i < 0) return true;
  let q = raw.slice(i + 1, i + 2001);
  for (let k = 0; k < 3 && /%[0-9a-f]{2}/i.test(q); k++) q = decodeOnce(q);
  return q.split(/[?&#;]/).every(kv => {
    const eq = kv.indexOf("="), key = eq < 0 ? "" : kv.slice(0, eq), v = eq < 0 ? kv : kv.slice(eq + 1);
    return (!key || /^[a-z0-9_.-]{1,40}$/i.test(key)) && v.split(/[+_ -]+/).every(w => w === "" || /^[a-z]{1,30}$/i.test(w) || /^\d{1,8}$/.test(w) || (/^[a-z0-9]{1,16}$/i.test(w) && /[a-z]/i.test(w)));
  });
}
// One entry per site and address. A disguised link, a look-alike and a site only the compatibility reading gives are
// each their own entry, never merged into a plain link to the same host.
const linkKey = l => `${l.host}|${l.email || ""}|${l.redirect ? "r" : ""}|${l.via ? `v:${l.via}` : ""}|${l.disguise ? `d:${l.disguise}` : ""}|${l.lookalike ? `s:${l.lookalike}` : ""}|${l.nfkc ? "k" : ""}|${!l.email && (isOn(l.host, ESP_HOSTS) || OWN_PAGE_HOSTS.includes(l.host)) ? linkPath(l.raw) : ""}`;
function scanLinks(text) {
  const links = [], unparsed = [], seen = new Set(), seenU = new Set();
  const src = String(text == null ? "" : text).normalize("NFC");
  const addU = u => { if (!seenU.has(u)) { seenU.add(u); unparsed.push(u); } };
  const addL = l => {
    // One entry per site and address; a redirect, and each page on an email service or a newsletter host (where the path
    // decides what a link is), counts on its own.
    const key = linkKey(l);
    if (seen.has(key)) return;
    seen.add(key);
    links.push(l);
    // Each address a link passes you on to is a link of its own (and what that one passes on to, once more).
    if (!l.via || l.depth < 2) (l.targets || []).forEach(t => readPiece(t.normalize("NFKC")).forEach(r => {
      if (r.unparsed) addU(r.unparsed);
      else addL(Object.assign({}, r.link, { index: l.index, via: l.host, depth: (l.depth || 0) + 1 }));
    }));
  };
  for (const m of src.matchAll(CHUNK)) {
    for (const r of readChunk(m[0]).rs) {
      if (r.unparsed) addU(r.unparsed);
      else addL(Object.assign({}, r.link, { index: m.index }));
    }
  }
  return { links, unparsed };
}
// One entry per host: an email address and a link on the same site are the same site. A disguised link isn't.
function findLinks(text) {
  const out = [], seen = new Set();
  scanLinks(text).links.forEach(l => { const k = `${l.host}|${l.disguise || ""}`; if (!seen.has(k)) { seen.add(k); out.push(l); } });
  return out;
}

/* Who a link belongs to, besides the settlement's own sites. */
// Settlement administrators: the companies courts appoint to run claims. Notices come from their own domains (A.B. Data
// sends from abdata.com), so each record's administrator field picks its domains here.
const ADMINS = [
  [/\ba\.?\s?b\.?\s?data\b/i, "A.B. Data", ["abdata.com"]],
  [/\bangeion\b/i, "Angeion Group", ["angeiongroup.com"]],
  [/\bepiq\b/i, "Epiq", ["epiqglobal.com", "epiqsystems.com"]],
  [/\bkroll\b/i, "Kroll", ["kroll.com", "ksacms.com"]],
  [/\bjnd\b/i, "JND Legal Administration", ["jndla.com"]],
  [/\bsimpluris\b/i, "Simpluris", ["simpluris.com"]],
  [/\bverita\b|\bkurtzman carson\b|\bkcc\b/i, "Verita Global", ["veritaglobal.com", "veritaconnect.com", "kccllc.com"]],
  [/\beisneramper\b/i, "EisnerAmper", ["eisneramper.com"]],
  [/\brust consulting\b/i, "Rust Consulting", ["rustconsulting.com"]],
  [/\batticus\b/i, "Atticus Administration", ["atticusadmin.com"]],
  [/\brg\/?2\b/i, "RG/2 Claims Administration", ["rg2claims.com"]],
  [/\bcpt group\b/i, "CPT Group", ["cptgroup.com"]],
  [/\bgilardi\b/i, "Gilardi & Co.", ["gilardi.com"]],
  [/\bpostlethwaite\b|\bp\s?&\s?n\b/i, "P&N", ["pnclassaction.com"]],
  [/\bilym\b/i, "ILYM Group", ["ilymgroup.com"]],
  [/\bapex class action\b/i, "Apex Class Action", ["apexclassaction.com"]],
  [/\bheffler\b/i, "Heffler Claims Group", ["hefflerclaims.com"]]
];
const adminFor = host => ADMINS.find(([, , ds]) => ds.some(d => onHost(host, d))) || null;
const adminOf = s => (s && typeof s.administrator === "string" && ADMINS.find(([re]) => re.test(s.administrator))) || null;
// Email services that send newsletters and notices for many senders. Their click-tracking links redirect anywhere (for
// every customer), so a link through one is never "goes to the official site". The one exception is an unsubscribe
// link: in a sentence that is only about unsubscribing, on the service's own unsubscribe path. Hosts where anyone can
// publish a page or a form (mcusercontent.com, beehiiv.com, buttondown.com, list-manage.com forms) aren't listed: a link
// there is read like any other site. An email service's address counts as a sender only on a From:-style line.
const ESP_HOSTS = ["sendgrid.net", "sendgrid.com", "list-manage.com", "mailchimp.com", "mandrillapp.com", "amazonses.com",
  "awstrack.me", "sparkpostmail.com", "mailgun.org", "mailgun.net", "hubspotlinks.com", "rs6.net", "constantcontact.com", "klaviyo.com",
  "exacttarget.com", "createsend.com", "cmail19.com", "cmail20.com", "postmarkapp.com", "mailjet.com", "mjt.lu", "sendinblue.com", "brevo.com",
  "mlsend.com", "convertkit-mail.com", "mcsv.net", "mcdlv.net", "rsgsv.net", "mailchimpapp.net"];
// An email service's web copy of the email ("View this email in your browser"): its own page, but a page anyone with an
// account can publish, so it's never "goes to the official site".
const ESP_VIEW_HOSTS = ["mailchi.mp", "campaign-archive.com", "campaign-archive1.com", "campaign-archive2.com", "createsend1.com", "constantcontact.com", "myemail.constantcontact.com"];
const ESP_VIEW_SAYS = /\b(?:view|read|see|open)\b[^.]{0,30}\b(?:in|on) (?:your|a|the) (?:web )?browser\b|\bweb version\b|\bview (?:it )?online\b|\bonline version\b|\btrouble (?:viewing|reading)\b/;
const ESP_UNSUB_HOSTS = ["sendgrid.net", "list-manage.com", "mailchimp.com", "mandrillapp.com", "sparkpostmail.com", "mailgun.org", "mailgun.net",
  "rs6.net", "constantcontact.com", "createsend.com", "cmail19.com", "cmail20.com", "postmarkapp.com", "mailjet.com", "mjt.lu", "sendinblue.com",
  "brevo.com", "mlsend.com", "convertkit-mail.com", "klaviyo.com"];
// Only an unsubscribe or opt-out path: a "preferences" or "profile" page is a form the sender designs (Mailchimp's
// update-profile form on list-manage.com can ask for anything), so it's read like any other link.
const UNSUB_PATH = /^\/(?:wf\/unsubscribe|asm\/unsubscribe|unsubscribe|unsub|optout|opt-out)(?:\/|$)/;
// The path a browser really opens: "/classback/../someone-else" and "/classback/%2e%2e/someone-else" open someone else's
// page. A path with a dot segment (written or percent-encoded) or a backslash is refused outright (null).
function linkPath(raw) {
  const rest = String(raw).replace(/^https?:\/\//i, "").replace(/^[^/?#]*/, "").split(/[?#]/)[0];
  if (/%2e|\\|(?:^|\/)\.\.?(?:\/|$)/i.test(rest)) return null;
  try { return new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw).pathname; } catch (e) { return null; }
}
const UNSUB_SAYS = /\bunsubscribe\b|\bstop receiving\b|\b(?:manage|update|change) (?:your )?(?:email |e-mail |subscription |communication |mailing )?preferences\b|\b(?:email|e-mail|subscription|mailing) preferences\b|\bremove (?:me|yourself) from (?:this|our|the) (?:mailing )?list\b/;
const UNSUB_MONEY = /\$|\b(?:claim\w*|pay\w*|paid|money|checks?|awards?|refunds?|cash|deposits?|funds?|compensat\w*|payouts?|reward\w*|gift\w*|prizes?|verify|confirm|update your (?:details|info\w*|address))\b/;
// Classback's own site, newsletter sender and newsletter pages (buttondown.com/classback/...).
const OWN_HOSTS = ["getclassback.com"], OWN_EMAILS = ["classback@buttondown.email"];
const OWN_PAGE_HOSTS = ["buttondown.email", "buttondown.com"];
const ownPage = l => !l.email && OWN_PAGE_HOSTS.includes(l.host) && /^\/classback(?:\/|$)/i.test(linkPath(l.raw) || "");
// The header block a pasted email starts with: "From:", "To:"... lines, and a forwarded-message line, before the first
// blank or ordinary line. "Email:" isn't one: scam letters label their own contact address that way.
const HEADER_LINE = /^\s*(?:from|to|cc|bcc|subject|date|sent|reply-to|delivered-to|return-path|sender|re|fwd?|fw)\s*:/i;
const SENDER_LINE = /^\s*(?:from|subject|sender)\s*:/i;
const FWD_LINE = /^\s*(?:[-–—_*>]+\s*)?(?:forwarded message|begin forwarded message|original message)\b/i;
// A recipients line ("To:", "Cc:") that holds only addresses, each with or without a display name. It's read one part
// at a time with plain checks: a single pattern over the whole line had nested repeats that took seconds on a few names.
// (G12) "To:", "Cc:", "Bcc:", "Delivered-To:", "Sent to:", and Gmail's "to me, ..." or "to x@gmail.com".
const RCPT_HEAD = /^\s*(?:to|cc|bcc|delivered-to|sent to)\s*:|^\s*to\s+(?:me\s*,\s*)?(?=[^\s@<>"]+@)/i;
// A line of a pasted email's header block: a field ("From:", "Subject:", "Received:"), a forwarded-message marker, Gmail's
// sender line ("Name <address>"), its date line or "to me", or "Inbox".
const HEADERISH = /^\s*(?:from|to|cc|bcc|subject|date|sent|reply-to|delivered-to|return-path|sender|received|message-id|mime-version|content-type|x-[\w-]+|re|fwd?|fw)\s*:|^\s*(?:[-–—_*>]+\s*)?(?:forwarded message|begin forwarded message|original message)\b|^[^@\n]{0,80}<[^\s@<>]+@[^\s@<>]+>\s*$|^\s*(?:mon|tue|wed|thu|fri|sat|sun)\w*,? (?:\d{1,2} )?\w{3,9}\.? \d{1,2},? ?\d{0,4}|^\s*to me\b|^\s*inbox\s*$/i;
const BARE_ADDR = /^[^\s@<>"]+@[^\s@<>"]+$/;
function recipientsLine(line) {
  const m = RCPT_HEAD.exec(line);
  if (!m) return false;
  const parts = line.slice(m[0].length).split(/[,;]/).map(x => x.trim()).filter(Boolean);
  return parts.length > 0 && parts.every(x => {
    const lt = x.lastIndexOf("<");
    if (lt < 0) return BARE_ADDR.test(x);
    return x.endsWith(">") && BARE_ADDR.test(x.slice(lt + 1, -1)) && !/[@<>]/.test(x.slice(0, lt));
  });
}
// "Send it to the address above": the text points back at an address in its header, so that address isn't just who
// the email was sent to.
// (G12) What has the reader use an address the text points back to, and a no-reply footer, which never does.
const REFER_ACT = /\b(?:reply|replying|respond|responding|write|writing|send|sending|e-?mail|contact|forward|copied|copy|cc'?d?|reach|go(?:es)? to|questions?|thread|all)\b/;
const NO_REPLY = /\b(?:repl(?:y|ies)|responses?|messages?|e-?mails?)\b[^.!?]{0,40}\b(?:is|are|will)\s+(?:not|never)\s+(?:be\s+)?(?:read|monitored|answered|reviewed|checked|received|seen)\b|\b(?:do not|don't|please do not|please don't|never)\s+(?:reply|respond|write back)\b|\b(?:not|un)\s?(?:monitored|attended|read|checked)\b|\bnotification[- ]only\b|\b(?:no-?reply|send-only|outbound[- ]only)\b|\bautomated (?:message|e-?mail|notice|notification)\b|\bcannot (?:receive|accept) (?:replies|e-?mail)\b/;
const REFERS_BACK = needy(/\b(?:address|e-?mail|inbox)(?:es)? (?:above|listed above|shown above|at the top|in the (?:to|cc|from) (?:line|field))\b|\b(?:above|same|following) (?:e-?mail )?address\b|\b(?:reply|write|respond|send \w+|e-?mail us) (?:to )?(?:the )?(?:address|account) (?:above|at the top)\b|\b(?:that|this|the recipient|your registered|the registered|the receiving) (?:e-?mail )?address\b(?!\s*(?::|below|is\b))|\b(?:address|inbox|account) (?:this|the|our|that) (?:e-?mail|message|notice|letter|newsletter|mail) (?:was|is|has been|were) (?:sent|delivered|addressed)\b|\breply[- ]?(?:to[- ])?all\b|\b(?:address|e-?mail)(?:es)? (?:in|on) the (?:to|cc|bcc) (?:line|field)\b/);
// (Spaces and tabs only after the start of a line: "\s*" there ran over every blank line after it, line after line.)
const FORWARDED = /\b(?:forwarded message|begin forwarded message|original message)\b|^[ \t]*(?:subject[ \t]*:[ \t]*)?(?:fwd?|fw)[ \t]*:/im;
// Where a free email address is the reader's own: "This email was sent to jane@gmail.com", "Email on file: ...".
const RECIPIENT_CTX = /(?:\b(?:this|the|our) (?:e-?mail|message|notice|newsletter|letter|update|mailing) (?:was|is|has been|were) (?:sent|delivered|addressed|intended) (?:to|for)|\b(?:you are|you're|you were) (?:receiving|getting|sent) this (?:e-?mail|message|notice|newsletter|letter) (?:at|to)|\bsent to\s*:|\bdelivered to\s*:?|\baddressed to\s*:?|\be-?mail(?: address)? on file|\bon file|\b(?:registered|account) e-?mail(?: address)?(?: is)?|\byour e-?mail(?: address)?(?: is|:)|\bforwarded by|\brecipient|\bunsubscribe)\s*:?\s*$/;
// Words that start a sentence and are also endings in TLDS: "the claim form.Click" is two sentences run together.
const SENTENCE_WORD = new Set(("click call email today help pay read see visit please you your we the this if to for now then here there thank thanks " +
  "contact file claim claims submit go open learn find get watch live win play buy shop save free new best one all more info support mail text reply " +
  "payment payments money cash check phone online link site page news life world work legal law family love care health data vote store app top fun " +
  "club zone group one").split(" "));
// Free email services: a settlement administrator never sends notices from, or asks for replies to, one of these.
const FREEMAIL = ["gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "aol.com", "icloud.com",
  "me.com", "mac.com", "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com", "yandex.com", "yandex.ru", "zoho.com", "tutanota.com"];
// Class-action law firms often named in notices as class counsel. A firm's site isn't where you file, but naming it isn't
// a warning sign.
const COUNSEL_HOSTS = ["bursor.com", "lieffcabraser.com", "hbsslaw.com", "cohenmilstein.com", "milberg.com", "edelson.com", "labaton.com", "rgrdlaw.com",
  "scott-scott.com", "girardsharp.com", "kellerpostman.com", "ahdootwolfson.com", "bernlieb.com", "pomerantzlaw.com", "ktmc.com", "forthepeople.com",
  "lynchcarpenter.com", "lowey.com", "schneiderwallace.com"];
const COUNSEL_CONTEXT = /\b(?:class|co-lead|lead|interim(?: class)?|plaintiffs'?|settlement class|defense|defendants?'?)\s+counsel\b|\blawyers? (?:for|representing) (?:the )?(?:class|plaintiffs|settlement class)\b|\blaw (?:firm|offices?)\b|\battorneys? for (?:the )?(?:class|plaintiffs|defendants?)\b/;
// A law firm's site named only for who class counsel are ("Class Counsel: Smith & Jones LLP, smithjones.com") is said
// softly; a sentence that tells the reader to file, claim, pay, submit, verify, log in or give details there, or to get
// paid through the lawyers, is sending them to a site that isn't the official one, whoever's it is.
const COUNSEL_ACT = /\b(?:file|filing|submit\w*|register\w*|enroll\w*|log ?in|logging in|sign ?in|portal|verif\w*|confirm\w*|enter|entering|provide|update|send|remit|pay|paying|process\w* (?:your|the) (?:payments?|claims?|awards?)|claim (?:it|your|the|form|here|now|online|at|through|via)|claims? (?:portal|page|form|filing)|get paid|(?:you|you'll|you will) (?:be|get) paid|(?:receive|get|collect|claim|release|unlock|redeem|activate) (?:your|the|my) (?:\$[\d,.]+ )?(?:payments?|payouts?|awards?|checks?|refunds?|money|funds|compensation|share|settlement))\b/;
const isOn = (host, list) => list.some(d => onHost(host, d));
// Chat and social sites: an administrator never takes claims or pays there (t.me, m.me and x.com are read as links even
// without "https://").
const CHAT_HOSTS = ["t.me", "telegram.me", "telegram.org", "m.me", "messenger.com", "wa.me", "whatsapp.com", "signal.me", "signal.group",
  "discord.gg", "discord.com", "x.com", "twitter.com", "instagram.com", "ig.me", "facebook.com", "fb.com", "fb.me", "snapchat.com",
  "tiktok.com", "line.me", "viber.com", "kik.me", "skype.com", "zoom.us"];
// Where people read court records and open documents: named in notices, but not where you file.
const REFERENCE_HOSTS = ["courtlistener.com", "justia.com", "law.cornell.edu", "adobe.com", "lacourt.org", "occourts.org", "sftc.org", "scscourt.org",
  "cookcountyclerkofcourt.org", "pacermonitor.com", "browardclerk.org", "duvalclerk.com", "fultonclerk.org", "16thcircuit.org", "kcgov.us",
  "greenvillecounty.org", "suffolkcourts.org", "medinaco.org", "myflcourtaccess.com"];
// A court clerk's or a court's own site by its name ("browardclerk.org", "suffolkcourts.org"): where court records are,
// not where you file.
// (Read on the site's own name, a label of at most 40 letters: a pattern over the whole host went back through every hyphen.)
const courtish = host => { const p = host.split("."), name = p[p.length - 2] || ""; return p.length >= 2 && /^(?:org|com|us|net|info)$/.test(p[p.length - 1]) && name.length <= 40 && /clerk|courts?$|^judiciary$|circuit$/.test(name); };
// Companies settlements deliver credit monitoring and identity protection through: their sites are where a claimant who
// chose monitoring enrolls, with a code the settlement sends. Not the settlement's site, and never a scam sign by itself.
const MONITOR_HOSTS = ["experianidworks.com", "krollmonitoring.com", "idx.us", "myidcare.com", "mytrueidentity.com", "cyex.com", "aura.com", "identityguard.com",
  "identityforce.com", "allclearid.com", "cyberscout.com", "sontiq.com", "lifelock.com", "myidmanager.com", "idwatchdog.com", "pango.co"];
// Social media in a sign-off ("Follow us: linkedin.com/company/…"): the administrator's own page, not where you file.
const SOCIAL_HOSTS = ["linkedin.com", "facebook.com", "fb.com", "x.com", "twitter.com", "instagram.com", "youtube.com", "tiktok.com", "threads.net"];
const FOLLOW_SAYS = /\b(?:follow|like|connect with|find) us\b|\bsocial media\b/;
// What a court-records or sign-off link's sentence must not ask: there, it's where the message sends you to act.
const LINK_ASKS = /\b(?:file|filing|submit|claim\w*|pay\w*|enter|verify|confirm|log ?in|sign ?in|wallet|message|dm|chat|contact|reach|text|send|apply|register|enroll|activate|unlock|release)\b/;
// Well-known companies a genuine notice names (breach notices list the credit bureaus and the free credit report site;
// digital payments come from payout processors): not the settlement's site, and we can't check where a link there leads,
// so never the green verdict, but not a stranger's site either. A payment app's own page for someone ("venmo.com/u/x")
// isn't on the list: that's where a scam takes money.
const KNOWN_HOSTS = ["equifax.com", "experian.com", "transunion.com", "annualcreditreport.com", "digitaldisbursements.com", "tremendous.com",
  "paypal.com", "venmo.com", "zellepay.com"];
// The part of an email address before "@" that a desk, a brand or a settlement uses, never someone's own address.
const LOCAL_SAYS = /settle|claim|payout|refund|class|lawsuit|payment|verif|award|compensat|admin|support|desk|help|notice|legal|court|fund|billing|team|office|service|process|disburs|release|deposit|bank|money|secure|official|agent/;

/* What the message asks for. */
// Each kind of request: tone bad is a scam sign on its own; meh means only do it on the official site.
const ASKS = {
  fee: { code: "fee", tone: "bad", text: "Asks you to pay or send money to get paid. Real settlements never charge you to get your payment.",
    good: "Says there's no fee to file, as real notices do." },
  money: { code: "money", tone: "meh", text: "It mentions a fee or a way to pay, and we can't tell who pays whom. Real settlements never charge you to file or to get paid; don't pay or send anything." },
  paymethod: { code: "paymethod", tone: "bad", text: "Asks you to pay through a payment app, gift cards, a wire transfer or crypto. That's how scammers take money; real settlements never ask for it." },
  card: { code: "card", tone: "bad", text: "Asks for a debit or credit card's number, its security code (CVV), expiration date or a photo of the card. No settlement needs those to pay you.",
    good: "Warns you not to share card details, as real notices do." },
  password: { code: "password", tone: "bad", text: "Asks for a password or an account login (bank, email, Apple ID or social media). No settlement ever needs that.", good: "Warns you not to share passwords, as real notices do." },
  byreply: { code: "byreply", tone: "bad", text: "Asks you to send personal or claim details (such as a Social Security or bank number, your date of birth, or a claim ID and PIN) by reply, text or email. Real settlements take them only on the official claim form.",
    good: "Tells you not to reply with personal details, as real notices do." },
  ssn: { code: "ssn", tone: "meh", text: "Asks for your Social Security number. Most consumer settlements don't need it; only give it on the official site, if at all.",
    good: "Warns you not to share your Social Security number." },
  bankdetails: { code: "bankdetails", tone: "meh", text: "Asks for bank account details. Only enter those on the official site, never by reply." },
  // A phone number to call or text, in a sentence about getting paid or confirming something. "Questions? Call
  // 1-800-…" on its own is how real notices list the administrator's line, so that alone doesn't count.
  phone: { code: "phone", tone: "meh", text: "Asks you to call or text a phone number to get paid or to confirm your details. Settlement payments come through the official claim process, not a phone call; if you need to call, use the number on the official site, not this one." },
  identity: { code: "identity", tone: "meh", text: "Asks for your date of birth or driver's license, or to verify your identity. Those let someone pose as you; only enter them on the official site, if its claim form asks, never by phone, text or reply.",
    good: "Warns you not to share identity details, as real notices do." },
  // A detail named with no negation and no breach wording, whatever the verb ("SSN required.", "Have your routing number
  // ready"): the checker can't tell whether it's asked for, so it never says the message matches.
  detail: { code: "detail", tone: "meh", text: "It mentions your Social Security, bank or card number, a password or an ID, and we can't tell whether it asks for them. Give those only on the official claim form, never by reply, phone, text or email." },
  byphone: { code: "byphone", tone: "bad", text: "Asks you to call a number and give personal details over the phone. That's a common scam; give those details only on the official claim form." },
  cryptopay: { code: "cryptopay", tone: "bad", text: "Offers to pay your award in crypto or into a crypto wallet. Real settlements pay by check, direct deposit or an option on the official claim form, never in crypto; anyone asking for a wallet is after your money." },
  crypto: { code: "crypto", tone: "bad", text: "Asks you to connect a crypto wallet or share its recovery phrase or private key. Anyone with those can empty the wallet; no settlement ever needs them." },
  remote: { code: "remote", tone: "bad", text: "Asks you to install a remote-access app or share your screen. That lets a stranger control your device or watch you log in; no settlement needs it." },
  chat: { code: "chat", tone: "bad", text: "Asks you to talk to someone on a chat app such as WhatsApp or Telegram. Settlement administrators don't take claims or pay through chat apps.",
    good: "Warns that the administrator won't contact you on chat apps." },
  otp: { code: "otp", tone: "bad", text: "Asks for a code sent to your phone or email. That code lets someone get into your accounts; never give it to anyone.",
    good: "Warns you never to share codes sent to your phone or email." },
  otpenter: { code: "otpenter", tone: "meh", text: "Asks you to enter a code sent to your phone or email. Enter codes only on the official site you typed in yourself, never on a page a message links to." },
  contactreply: { code: "contactreply", tone: "meh", text: "Asks you to send your name, address or phone number by reply. Update those only on the official settlement site." },
  action: { code: "action", tone: "meh", text: "Tells you to do something other than file on the official site to get paid (contact someone, reply, call, install or scan something). Real settlements pay only through the official claim process." },
  exception: { code: "exception", tone: "bad", text: "Says never to share your details or pay, then makes an exception for someone it names. Real notices make no exceptions: don't share them with anyone who contacts you." },
  exceptionmeh: { code: "exceptionmeh", tone: "meh", text: "Says never to share your details, then makes an exception. Share them only on the official claim form." },
  channel: { code: "channel", tone: "meh", text: "It names a chat app, a remote-access tool or a crypto wallet, and we can't tell why. Settlement administrators don't take claims or pay through those; file only on the official site." },
  unplaced: { code: "unplaced", tone: "meh", text: "It tells you to do something with money, a card, an account, a code or your ID, and we can't tell what or for whom. Real settlements ask for those only on the official claim form; don't reply, call or pay." },
  callsyou: { code: "callsyou", tone: "meh", text: "It says someone will call you. Settlement administrators don't call to pay you or to take details; don't give anything to a caller, and call only the number on the official site." },
  postage: { code: "postage", tone: "meh", text: "It says you pay the postage to mail a paper claim form. That's normal for mailing a form, but we can't check the rest of the message: mail it only to the address on the official settlement site, and never pay anything else." },
  callclaim: { code: "callclaim", tone: "meh", text: "It ties your claim or your payment to a phone call (a denial, an audit, a problem, a last step). Real settlements handle claims through the official site; if you call, use only the number on the official settlement site." },
  callnum: { code: "callnum", tone: "meh", text: "Tells you to call or text a phone number. We can't check phone numbers, and scam letters list their own; call only the number on the official settlement site." }
};
// The red reasons that say what a message asks for, and the vaguer orange ones they make redundant (see analyzeMessage).
const BAD_ASK_TEXTS = new Set(Object.values(ASKS).filter(a => a.tone === "bad").map(a => a.text));
const GENERIC_MEH = new Set(["money", "unplaced", "detail", "ssn", "bankdetails", "identity", "action", "otpenter", "channel", "exceptionmeh"].map(k => ASKS[k].text));
// A number listed for questions, as real notices do: said, but it doesn't keep a match from showing.
// (G8) What only advises: said, but it never keeps the green verdict away on its own (analyzeMessage).
const ADVISE_ASKS = ["callnum"], ADVISE_GATE = new Set(["phone", "address"]);
// (The tax form or the payout a detail on the official claim form is for.)
const IDS_TAX_PAY = /\b(?:w-?9|w-?8\w*|1099|irs|tax(?:payer)? (?:form|id|identification|reporting|purposes)|\$\s?600|direct deposit|ach|electronic payment|payment (?:method|election|option))\b/;
const HELPLINE_SAY = "It gives a phone number. We can't check phone numbers; if you call, use the number on the official settlement site.";
// And a mailing address, on a message that otherwise checks out.
const ADDRESS_SAY = "It gives a mailing address. We can't check mailing addresses; if you mail anything, use the address on the official settlement site.";
// Asking for these over the phone is the scam itself.
const BY_PHONE = ["identity", "ssn", "bankdetails", "password", "card"];
const PHONE_RE = /\b(call|text|phone|dial|contact|ring|telephone)\b[^.,;:]{0,50}?(\+?1[-. ]?)?\(?\b\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}\b|\btext\b[^.]{0,40}?\bto \d{5,6}\b/g;
const PHONE_CTX = /\bto (receive|get|claim|collect|release|unlock|activate|redeem|speed up|process)\b[^.]{0,30}?\b(payments?|payouts?|money|funds|checks?|cash|awards?|refunds?|compensation|deposits?|shares?|portion|benefits?|reimbursements?|it|them)\b|\b(get|be|getting) paid\b|\b(payment|payout|verification|disbursement|release|refund) (desk|department|line|center|centre|team|hotline|office|agents?|specialists?|representatives?)\b|\b(verify|confirm|validate)\b|\bto (finish|complete|finali[sz]e|process|activate|submit|file|start|continue|unlock|release)\b[^.]{0,20}?\b(claims?|awards?|payments?|payouts?|application|forms?|it)\b|\bto (give|tell|provide|share|read)\b|\b(give|tell|provide|share|read)\s+(it|them|this|that|your)\b[^.]{0,30}?\b(to|with)\s+(the|an?|our)\s+(agent|specialist|officer|representative|rep|caller)\b|\bour (?:\w+ )?(agent|specialist|officer)s?\b|\b(payment|claims?|payout|settlement|verification) (agent|officer|specialist|processor)s?\b/;
// Personal details, cards, passwords and claim logins, as written in a request or a warning.
const SSN_RE = /\bsocial security(?: numbers?| no\b\.?| digits)?\b|\bssns?\b|\bss ?#|\bs\.s\.n\b\.?|\bss numbers?\b|\bitin\b|\b(?:tax|taxpayer) id(?:entification)?(?: numbers?)?\b|\byour (?:social|sin)\b(?!\s+(?:media|networks?|platforms?|services?|workers?|life|circles?|security))|\bsin numbers?\b|\btins?\b(?!\s+(?:cans?|foil|roofs?|cups?|boxes?|whistles?|man|soldiers?|mines?|ore))|\btaxpayer (?:ids?|numbers?|no\b|#)|\b(?:federal |u\.?s\.? |state )?tax(?:payer)? (?:numbers?|no\b|#)|\bssa (?:numbers?|no\b|#|ids?|claim numbers?)|\beins?\b|\bemployer id(?:entification)?(?: numbers?| no\b| #|s)?\b|\bsins?\s*(?:#|numbers?|no\b|required|needed|missing|is (?:required|needed|missing)|must)|\b(?:national|social) (?:id(?:entification)?|identity|insurance) (?:numbers?|cards?|no\b|#)|\bnational ids?\b|\bnine[- ]digit (?:social|ssn|tax|taxpayer|id|identification)\b|\b(?:numero (?:de|del) )?seguro social\b|\bnumero de identificacion (?:fiscal|tributaria|del contribuyente|personal)\b/g;
const BANK_RE = /\b(?:bank account|routing|checking account|savings account|account and routing)\s+numbers?\b|\b(?:bank|banking) (?:details|information|info|particulars)\b|\b(?:checking |savings |bank |financial )?account (?:details|info(?:rmation)?|numbers?|no\b\.?|nos\b|#s?|digits|particulars)|\bacct\b\.?(?:\s*(?:and|&)\s*routing)?(?:\s*(?:numbers?|no\b\.?|#s?|info|details))?|\brouting\b(?:\s*(?:info(?:rmation)?|digits|#s?|details|code))?|\bdirect deposit (?:details|info(?:rmation)?|particulars)\b|\bvoided checks?\b|\biban\b|\bsort code\b|\baba(?:\s+routing)?\s+(?:numbers?|no\b|#|codes?)|\b(?:your|the|an?)\s+aba\b(?=\s+(?:is|are|will be|must be|required|needed|please)\b|\s*[:#]|\s*$)|\btransit (?:numbers?|no\b|#|codes?)|\b(?:checking|savings) (?:numbers?|no\b|#|acct\b)|\bswift (?:codes?|numbers?)\b|\bbic codes?\b|\bbank (?:numbers?|codes?|branch numbers?)\b|\bbank(?:'s)? (?:ids?|identifiers?|identification|institution|clearing|sort|branch|aba|key)(?: (?:numbers?|codes?|no\b|#))?|\bcuenta (?:bancaria|de cheques|de ahorros?|corriente)\b|\bnumero de (?:cuenta|ruta|transito)\b|\bdatos bancarios\b|\bcuentas?\b|\bruta\b|\brouting\s*#/g;
const ID_RE = /\b(?:date of birth|birth ?date|dob)\b|\bdriver'?s?'?\s+licen[cs]e\b|\b(?:verify|confirm|validate|prove) (?:your |their )?identity\b|\bidentity verification\b|\bpassport(?: numbers?)?\b|\b(?:photo|picture|copy|scan|image|pic)s? of (?:your )?(?:(?:state |government |photo )?id|id card|identification|(?:driver'?s )?licen[cs]e|passport)\b|\b(?:front and back|both sides) of (?:your|the) (?:(?:driver'?s )?licen[cs]e|id|id card|passport)\b|\bmother'?s maiden name\b|\bselfies?\b|\bmedicare(?: beneficiary)? (?:numbers?|ids?|identifiers?|card numbers?)\b|\bmbis?\b|\bmedicaid (?:numbers?|ids?)\b|\b(?:health )?insurance (?:member |policy |subscriber )?(?:ids?|numbers?)\b|\b(?:photo|picture|government[- ]issued|government|state|military|tribal) (?:ids?|identification)\b|\b(?:id|identification) cards?\b|\bgreen cards?\b|\bpermanent resident cards?\b|\balien (?:registration )?numbers?\b|\bproof of (?:identity|id|address|residence|residency)\b|\butility bills?\b|\bfecha de nacimiento\b|\blicencia de conducir\b|\bpasaporte\b|\bidentificacion (?:oficial|con foto)\b|\b(?:nombre|apellido)s? de soltera\b|\bdl\s*(?:#|numbers?|no\b)|\bdriver'?s?'? licen[cs]e\s*(?:#|no\b)|\bmedicare\s*#|\bmedicaid\s*#|\bhealth (?:plan|insurance) (?:member )?(?:ids?|numbers?|#)|\b(?:place|city|country) of birth\b|\bbirth ?place\b|\ba-(?:numbers?|#|no\b)|\b(?:visa|immigration|uscis|green card) (?:numbers?|#|no\b)|\bstate id\s*#|\b(?:your|an?|the) id\s*#|\bcedula\b|\bcurp\b|\blicencia\b|\bidentificacion\b|\blugar de nacimiento\b|\bnumero de (?:medicare|medicaid|seguro|pasaporte|licencia)\b/g;
// (One pattern for the two entries that read a Social Security number, a bank account or an ID: compiled and run once a
// sentence.)
const IDS_ANY = new RegExp([SSN_RE, BANK_RE, ID_RE].map(r => r.source).join("|"), "g");
const ID_SELF = /^(?:verify|confirm|validate|prove) |^identity verification/;
const CARD_RE = /\b(?:(?:debit|credit|bank|atm|payment|visa|mastercard)\s+)?card(?:'s)?\s+(?:long |full )?(?:number|details|info(?:rmation)?|data|digits)\b|\b(?:\d{1,2}|sixteen|three|four) (?:digits?|numbers?) (?:printed )?(?:on|from) (?:the (?:front|back) of )?(?:your |the )?(?:debit |credit |bank |atm )?card\b|\b(?:long |full )?numbers? (?:on|from) (?:the (?:front|back) of )?(?:your )?(?:debit |credit |bank |atm )?card\b|\b(?:front and back|both sides) of (?:your|the) card\b|\bcvv2?\b|\bcvc2?\b|\bcard verification (?:code|value|number)\b|\bsecurity code\b|\b(?:expiration|expiry) date\b|\bexpiry\b|\bsecurity digits\b|\bcard(?:'s)? (?:security|verification) (?:codes?|values?|digits|numbers?)\b|\bnumero de (?:la )?tarjeta\b|\bcodigo de seguridad\b|\btarjetas?\b|\bcid codes?\b|\b(?:photo|picture|image|scan|copy|pic)s? of (?:the )?(?:front and back of |both sides of )?(?:your )?(?:debit|credit|bank|atm|payment)\s+card\b|\b(?:front and back|both sides) of (?:your|the) (?:debit|credit|bank|atm)\s+card\b|\b(?:last (?:4|four) )?digits of (?:your |the )?(?:debit |credit |bank |atm )?card\b|\b(?:enter|provide|add|link|connect|confirm|verify|update|submit|register)\s+(?:your|a)\s+(?:debit|credit|bank|atm)\s+card\b/g;
const PW_RE = /\b(?:password|passcode|pass code|pass ?phrase)s?\b|\bsecret (?:words?|questions?|answers?)\b|\bsecurity (?:questions?|answers?)(?: answers?)?\b|\banswers? to (?:your |the )?(?:security|secret) questions?\b|\bmemorable (?:word|information)\b|\bcontrasenas?\b|\bclave (?:secreta|de acceso|bancaria|personal|del cajero)\b|\b(?:su|tu) clave\b|\bnips?\b|\bapple id\b|\b(?:online banking|bank(?:ing)?) (?:user ?name|user id|login|log-in)\b|\b(?:online banking|bank|bank account|banking|email|apple id)\s+(?:login|log-in|username|user name|user id|credentials|password)s?\b|\b(?:bank|debit card|debit|atm|card|account|checking|savings)(?:'s)?\s+pins?\b|\b(?:log|sign) ?in to (?:your )?(?:online )?bank(?:ing)?(?: account| app| website)?\b|\b(?:log|sign) ?in (?:with|using|through|via) (?:your )?(?:facebook|google|apple|instagram|microsoft|yahoo|gmail|outlook|amazon|paypal|bank|banking|twitter|tiktok|linkedin)\b/g;
// Talk about passwords that isn't asking for one: breach advice, and the services a settlement offers.
const PW_SKIP = /password manager|password[- ]protect\w*|(?:chang|reset|updat|strengthen|rotat|secur)\w*\s+(?:your\s+|all\s+|any\s+|their\s+)?(?:\w+\s+)?passwords?|(?:strong|unique|new|compromised|leaked|stolen|exposed|weak|reused?|breached)\s+passwords?|passwords?\s+(?:scanning|monitoring|manager|protection|reset|changes?|hygiene)/;
const CRED_RE = /\b(?:claim|notice|unique|login|log-in|claimant|class member|member|confirmation|reference)\s*(?:id|identification|number|no|code|#)\b(?:\s*(?:and|&|or)\s*(?:pin|passcode|pass code|password|confirmation code))?|\bpin\b|\bpasscode\b|\b(?:\d-digit|six-digit|one-time|verification|security|login|authentication|sms)\s+(?:code|pin|passcode)\b|\bcode (?:that )?we (?:just )?(?:sent|texted|emailed)\b|\botp\b|\bcodigos?\b/g;
const PAYACCT_RE = /\b(?:paypal|venmo|zelle|cash ?app|apple pay|google pay|chime)\b[^.,;]{0,15}?\b(?:email|e-mail|username|user name|login|account|handle|tag|id|phone(?: number)?|details|info(?:rmation)?|credentials)\b/g;
// A request verb in front of a detail: what makes "your Social Security number" a request rather than a description.
const WALLET_ADDR = /\b0x[0-9a-f]{40}\b|\bbc1[a-z0-9]{20,70}\b|(?<=^[\W_]{0,3})(?:eth|sol|xrp|ltc|doge|bnb|trx|ada|matic|ton|bch|usdt|usdc|btc|bitcoin|ethereum|solana|wallet)(?:\s+(?:address|wallet|addr))?\s*[:#]\s*[a-z0-9]{20,}/;
const DATA_VERB = /\b(?:enter|entering|provide|providing|send|sending|give|giving|share|sharing|type|input|submit|submitting|confirm|confirming|verify|verifying|validate|update|updating|reply|replying|respond|responding|text|email|e-mail|upload|uploading|tell|attach|fill in|read (?:us|out)|show us|log in with|sign in with|login with|call (?:us )?with|need|require|what(?:'s| is) your|supply|supplying|furnish|furnishing|forward|forwarding|(?<!\b(?:may|might|could|can|would|will|which|that|also|to|does|do|did)\s)include|write|return|mail|mailing|fax|faxing|bring|present)\b/g;
// Words that describe what a data breach exposed: "may have included your Social Security number" isn't a request.
const EXPOSURE = /\b(?:may have|might have|(?:was|were|is|are|been|being) (?:exposed|accessed|compromised|affected|impacted|stolen|acquired|obtained|viewed|leaked|involved|disclosed|taken|copied|included|held|breached)|involved|involving|exposed|compromised|accessed|affected|impacted|breach|breached|incident|cyberattack|hack(?:ed|ers?)?|unauthorized|stolen)\b/;
// "Reply with...", "send it back to us", "text us": sending details to whoever sent the message. "Text/call/email ... with
// your" needs "text", "call" or "email" to be the verb: "If you got the email notice, log in with the LoginID and PIN at
// the bottom of that email" says where the login is (an email notice, logging in), and sends nothing to anyone.
const REPLY_BACK = needy(/\b(?:reply|respond)\s+\w+\s+with\b|\b(?:e-?mailed|sent|texted|mailed|forwarded)\s+to\s+[a-z0-9._%+-]+@|\be-?mail (?:it |them )?back\b|\banswer (?:this|our|the) (?:e-?mail|message|text|letter)\b|\brevert (?:back )?(?:to us )?with\b|\b(?:drop|shoot) us (?:a line|an e-?mail|a message|a text)\b|\b(?:reply|replying|respond|responding|write back)\b(?!\s+(?:stop|start|help|yes|no|y|n|unsubscribe)\b)|\bby (?:reply|return (?:e-?mail|mail|text|message))\b|\b(?:e-?mail|text|send|mail|message)\s+(?:it|them|this|that|these|those|the (?:info(?:rmation)?|details|numbers?|codes?|photos?))\s+(?:back\s+)?to\s+(?:us|me)\b|\b(?:e-?mail|text|send|message)\s+(?:us|me)\b|\b(?:give|tell|read)\s+(?:it\s+|them\s+)?(?:to\s+)?us\b|\bover the phone\b|\bby (?:phone|text|e-?mail)\b|\b(?:e-?mail|text)\s+(?:your|the|it|them)\b|\b(?:text|call|e-?mail)\b(?!\s+(?:notices?|address(?:es)?|messages?|updates?|reminders?|alerts?|sent|we|you|from|that|this|list|preferences|account|inbox|box|on file)\b)(?:(?!\b(?:log|sign)\s?-?\s?in\b|\blogin\b|\bat the (?:top|bottom)\b)[^.]){0,40}?\bwith (?:your|the)\b|\b(?:send|e-?mail|forward|mail|submit|write)\b[^.]{0,60}?\bto\s+[a-z0-9._%+-]+@[a-z0-9-]/);
// "Your bank account number may have been exposed; confirm it by reply": the detail named, then sent back.
const CONFIRM_IT = /\b(?:confirm|verify|send|give|share|provide|update)\s+(?:it|them|this|that|these|those)\s+(?:by|via|through|over)\s+(?:reply|return e-?mail|text|e-?mail|phone)\b/;
const REPLY_IT =/\b(?:reply|respond|send|e-?mail|text)\s+(?:back\s+)?(?:with\s+)?(?:it|them|these|those|this information|that information|the (?:numbers?|details|answers?))\b|^\W*(?:please\s+)?(?:reply|respond)\b/;

/* Other ways a scam asks: chat apps, remote access, crypto wallets, codes sent to your phone. */
// Any of these that isn't in a warning ("we will never contact you on WhatsApp", "scammers use Telegram") is a scam sign.
// A chat app named as a label at the start of a line ("Signal: eftaclaims.01", "Session ID: 05ab…", "Line: eftaclaims"),
// or "Signal" followed by nothing but a handle, is where the message sends you.
const CHAT_RE = /\b(?:whats ?app|telegram|wechat|viber|kik|snapchat|signal (?:app|messenger)|(?:on|via|through|over) signal|(?:facebook|fb) messenger|messenger app|(?:on|via|through|over) messenger|instagram dms?|direct messages?|dms?|tiktok dms?|discord|skype|imessage|facetime|line app|threema|(?:on|via|through|over) (?:insta|instagram|facebook|fb|tiktok|x|twitter|threema)|(?:facebook|fb|instagram|insta) page|(?<=^[\W_]{0,3})(?:signal|session|line|viber|kik|skype|wechat|imo|wire|element|matrix|snapchat|tiktok|instagram|insta|facebook|fb|messenger|x|twitter|discord|telegram|whats ?app|teams|google chat|hangouts)(?:\s+(?:id|handle|username|user ?name|number|app|account|messenger))?(?=\s*[:#]\s*@?[a-z0-9_.-]{0,40}[a-z])|(?<=^[\W_]{0,3})signal(?=\s+@?[a-z0-9][a-z0-9_.-]{2,40}[\W_]{0,3}$))\b/g;
const REMOTE_RE = /\b(?:any ?desk|team ?viewer|ultra ?viewer|rust ?desk|quick ?assist|quick ?support|logmein|splashtop|supremo|screen ?connect|connectwise|remote (?:access|desktop|support|control|session|assistance)|screen[ -]?shar\w*|share (?:your|the) screen|connect to your (?:computer|device|phone|laptop|pc|screen)|(?:help|assist) you\b[^.]{0,30}?\bremotely|zoom call|(?:on|via|over|through) zoom)\b/g;
const CRYPTO_RE = /\b(?:recovery|seed|secret|backup|wallet|mnemonic)\s+(?:phrase|words?|keys?)\b|\b(?:wallet'?s?|crypto|recovery)\s+seeds?\b|\bprivate keys?\b|\b(?:12|24|twelve|twenty-four)[- ]words?\b|\bconnect (?:your |a |the )?(?:crypto |digital )?wallet\b|\bwallet ?connect\b|\bmeta ?mask\b|\btrust wallet\b|\bcoinbase wallet\b|\bphantom wallet\b|\busdc\b|\bairdrop\b/g;
// What a breach or a lawsuit is about, not a request: "an unauthorized actor gained remote access", "the lawsuit alleges
// data was shared through the Messenger pixel", "hackers exploited ScreenConnect", "if you used Snapchat Lenses".
const DESCRIBES = /\b(?:alleg\w*|lawsuits?|complaint|plaintiffs?|defendants?|pixels?|tracking|lens(?:es)?|filters?|software|tools?|vendors?|hack\w*|attack\w*|threat actors?|cyber\w*|phishing|unauthori[sz]ed|exploit\w*|breach\w*|incident|intru\w*|malware|ransomware|compromis\w*|disabled|designed|addict\w*|minors|exposed|involved|included|accessed|obtained|stole|stolen|gained|used|patients|customers'|users'|numbers of|hearing|court|judge)\b/;
// A verb aimed at the reader that puts them on a chat app, a remote-access tool or a wallet: "message us on Telegram",
// "install AnyDesk", "you'll share your screen". And someone the message says is waiting there ("our officer is
// standing by on Telegram", "@goodrxclaims").
const CHAN_VERB = /\b(?:contact|message|text|call|chat|talk|speak|reach|join|add|follow|dm|ping|write|send|install|download|open|run|allow|give|grant|let|share|connect|link|enter|type|use|scan|click|tap|accept|start|launch|find|meet|hop|get)\b/g;
const CHAN_PERSON = /\b(?:our|an?|the|your)\s+(?:\w+\s+){0,2}?(?:agents?|representatives?|reps?|specialists?|officers?|advisors?|advisers?|processors?|desk|team|support|staff|department|manager|investigators?)\b|(?:^|\s)@[a-z0-9_.]{3,}\b/;
// A code sent to your phone or email (not the Claim ID and PIN printed on a notice, which CRED_RE reads).
// Handing a code on, said of "it" ("Share it with the claims specialist", "forward it to us", "read them back to our
// agent"), after a code sent to the reader.
const OTP_HAND_ON = /\b(?:agent|representative|rep|caller|specialist|officer|team|we|they|someone|he|she)\s+(?:will|'ll|may|is going to|are going to)\s+(?:\w+\s+)?ask (?:you )?for (?:it|them|the (?:code|passcode|pin|digits)|your (?:code|passcode|pin))\b|\b(?:tell|give|read|send|text|pass|show)\s+(?:us|me|our \w+|the \w+|him|her|them|an? \w+)\s+(?:the|those|that|this|your)\s+(?:code|passcode|pin|digits|numbers?)\b|\b(?:must|should|needs? to|has to|have to|is to)\s+be\s+(?:read|given|sent|forwarded|shared|texted|told|relayed|provided|passed)\s+(?:back\s+|along\s+|on\s+)?to\s+(?:us|our|the|an?|him|her)\b|\b(?:share|forward|send|give|read|tell|text|provide|pass|hand|relay|repeat|say|reply with|respond with|e-?mail|dictate|read out|read back)\s+(?:it|them|(?:that|this|those|the|your) (?:code|passcode|pin|number|digits|text)s?|that|this|those)\b(?:\s+(?:back|out|over|along))?(?:\s+(?:to|with)\s+(?:us|me|our|the|him|her|them|an?|whoever|anyone|this|[a-z][\w.-]*-[\w.-]+)\b|\s+(?:when|if|once|so|now|today|by|to (?:continue|verify|confirm|unlock|finish|complete|release|proceed))\b|\s*(?:[.,;!]|$))/;
// A code in Spanish ("el código de verificación", "la clave que le enviamos"), and handing one on ("Comparta el código",
// "Díganos el código que recibió", "Lea la clave a nuestro agente").
const CRYPTO_PAYOUT = /\b(?:deposit\w*|send\w*|sent|pay|pays|paid|paying|transfer\w*|issu\w*|load\w*|credit\w*|airdrop\w*|deliver\w*|distribut\w*|receiv\w*|get|gets)\s+(?:\w+\s+){0,4}?(?:to|into|in|as|via|using|through|onto)\s+(?:a |an |your |the |any )?(?:crypto(?:currency)? |bitcoin |btc |usdt |usdc |tether |ethereum |eth |solana |stablecoin |digital )?(?:wallets?|wallet address(?:es)?|crypto(?:currency|currencies)?|bitcoin|btc|usdt|usdc|tether|ethereum|stablecoins?|coins?|tokens?)\b|\b(?:your |the )?(?:award|payment|payout|refund|settlement|compensation|money|share)s?\s+(?:\w+\s+){0,3}?(?:in|as|via)\s+(?:crypto(?:currency)?|bitcoin|btc|usdt|usdc|tether|ethereum|stablecoins?|tokens?)\b|\b(?:crypto|bitcoin|btc|usdt|usdc|ethereum|eth|solana|wallet)\s+(?:wallet\s+)?address\b/;
const OTP_SENT = /\b(?:your bank|the bank|your (?:card issuer|carrier|phone|bank's app)|we|they|it)\s+(?:will\s+|'ll\s+)?(?:texts?|sends?|e-?mails?)\s+(?:you\s+)?(?:a|an|the)\s+(?:\w+\s+)?(?:code|passcode|pin)\b|\b(?:we|i|they)(?:'ll|'ve)\s+(?:just\s+)?(?:text|texted|send|sent|email|emailed|e-mail|message|messaged)\s+(?:you\s+)?(?:a|an|the|your)\s+(?:\w+\s+)?(?:code|passcode|pin|number)\b|\byour (?:verification|security|one-time|login|access|authentication|sms|text) (?:code|passcode|pin)\b|\b(?:a|an|the)\s+(?:text|sms|e-?mail|message)\s+(?:with|containing)\s+(?:a|an|the|your)\s+(?:\w+\s+)?(?:code|passcode|pin)\b|\b(?:code|passcode|pin)\s+(?:will|should)\s+(?:arrive|come)\b|\b(?:your|the) (?:phone|email|inbox) (?:got|received|will get|gets) (?:a|an|the) (?:\w+ )?(?:code|passcode|pin)\b|\b(?:code|passcode|pin) from us\b|\bwhen the (?:verification |security |login )?(?:text|code|sms|message) (?:comes|arrives)\b|\b(?:we|i|they|our (?:system|team|office))\s+(?:will\s+|'ll\s+|just\s+|have\s+)?(?:text|texted|send|sent|email|emailed|e-mail|message|messaged)\s+(?:you\s+|to your (?:phone|mobile|cell|email)\s+)?(?:a|an|the|your)\s+(?:\w+\s+)?(?:code|passcode|pin|number)\b|\b(?:you will|you'll|you should)\s+(?:receive|get)\s+(?:a|an)\s+(?:\w+\s+)?(?:code|passcode|pin)\b/;
const OTP_ES = /\b(?:codigo|clave|contrasena|pin|nip)s?\b[^.]{0,40}\b(?:verificacion|seguridad|un solo uso|acceso|enviamos|enviado|enviada|recibio|recibira|recibe|mensaje|texto|sms|correo|telefono|celular)\b/;
const OTP_ES_GIVE = /\b(?:comparta|compartir|reenvie|reenviar|envie|enviar|envienos|digale|diganos|diga|decir|lea|leer|dicte|dictar|proporcione|proporcionar|facilite|facilitar|mande|mandar|confirme|confirmar|indique|indicar|responda con|conteste con)\s+(?:nos\s+|le\s+)?(?:el|la|los|las|su|sus|ese|esa|este|esta)?\s*(?:codigo|clave|contrasena|pin|nip)s?\b(?![^.]{0,40}\b(?:en el (?:formulario|sitio)|en linea)\b)/;
const OTP_RE = /\b(?:code|passcode|pin)s?\b[^.?!]{0,20}?\b(?:we|i|they)\s+(?:will\s+|'ll\s+)?(?:send|text|email|e-mail)\b|\b(?:verification|security|one-time|one time|login|log-in|sign-in|authentication|sms|text(?:ed)?|access|2fa|mfa|\d-digit|six-digit|six digit|four-digit)\s+(?:code|passcode|pass code|pin)s?\b|\b(?:code|passcode|pass code)s?\b[^.?!]{0,30}?\b(?:we|i)?\s*(?:just\s+)?(?:sent|texted|emailed)\b|\b(?:code|passcode|pass code|pin|digits)s?\b[^.?!]{0,20}?\byou\s+(?:just\s+)?(?:got|received|were sent|get)\b|\bverification numbers?\b|\bcodes? (?:on|displayed on|showing on) your (?:screen|phone|device)\b|\b(?:code|number|digits|pin)s?\s+(?:that\s+)?(?:we|i)\s+(?:will\s+)?texts?\s+you\b|\b(?:number|digits|pin)\s+(?:that\s+)?(?:we|i)\s+(?:just\s+)?(?:texted|emailed|sent to your (?:phone|mobile|cell|email))\b|\b(?:code|passcode)s?\s+(?:from|in) (?:the |your |an |a )?(?:sms|text|message|email)\b|\botp\b/g;
// Talk about scams: a notice that warns about one names its tricks without asking for them ("Scammers may contact you on
// WhatsApp", "If a letter asks you to pay a fee to get paid, it's a scam"). It's read by position: what follows "scammers
// may..." or "beware", up to a ";", ":" or a turn ("but", "so", "and contact us"), or an ask described and then called a
// scam. The word alone ("to avoid scams, pay here", "Beware of scams: pay the fee below") doesn't make a warning.
// A lead counts only where it names who tricks people and what they do ("scammers may ask...", "fraudsters pretend...",
// "beware of anyone asking..."). "Watch out for delays", "be careful not to forget the fee" and "criminals target
// awards" aren't warnings.
const WARN_LEAD = /\b(?:scammers?|impost[eo]rs?|fraudsters?|criminals?|crooks|thieves|con artists?|bad actors)\b[^.;:]{0,40}?\b(?:may|might|will|could|can(?!'t|not)|often|sometimes|are known to|have been|try|tries|trying|pretend\w*|pose|posing|ask|asks|asking|call|calls|text|texts|e-?mail|e-?mails|contact|contacts|use|send|sends|claim|claims|demand|demands|request|requests|tell|tells)\b|\b(?:beware|watch out|look out|be careful|be on (?:your )?guard|be alert|be wary|be aware)\s+(?:of|for)\s+(?:any\s+|all\s+|the\s+|these\s+|such\s+|fake\s+|suspicious\s+|unsolicited\s+)*(?:scam\w*|fraud\w*|anyone|anybody|someone|people|callers?|calls|messages?|e-?mails?|texts?|letters?|requests?|impost\w*|criminals?|websites?|sites|links?|offers?|companies|third part(?:y|ies)|phishing)\b/g;
const WARN_STOP = /[;:]|\b(?:but|so|instead|however|please|now|today|then|here|below|this link|and (?:then )?(?:contact|call|text|message|reply|respond|install|download|connect|pay|send|give|share|tell|join|add|chat|reach|write|e-?mail|provide|confirm|verify|enter|upload|buy|purchase|scan|log|sign|use|visit|go))\b/;
const WARN_TAIL = /^[^;:]*?\b(?:is|it's|that's|that is|are|as) (?:a |likely a |probably a |almost certainly a )?(?:scam|fraud|fake)\b|^[^;:]*?\b(?:pretending to be|posing as)\b/;
function warnedAt(sentence, i) {
  const pre = sentence.slice(Math.max(0, i - 150), i);
  let lead = -1;
  if (may(WARN_LEAD, pre)) for (const m of pre.matchAll(WARN_LEAD)) lead = m.index + m[0].length;
  if (lead >= 0 && !WARN_STOP.test(pre.slice(lead))) return true;
  return /\b(?:asks?|asking|asked|tells?|telling|requests?|requesting|demands?|demanding|wants?)\s+(?:you\s+)?(?:to|for)\b[^;:]*$/.test(pre) && WARN_TAIL.test(sentence.slice(i, i + 200));
}
// "Never share your PIN with anyone except our agent": an exception to the warning, to a person, or for an amount.
const EXCEPT_WHO = needy(/\b(?:except|other than|apart from|besides|aside from|save for|excluding|but only|only)\s+(?:to\s+|with\s+|for\s+)?(?:(?:our|the|an?|this|your|my)\s+)?(?:\w+\s+){0,2}?(?:agents?|representatives?|reps?|specialists?|officers?|team|staff|callers?|departments?|desk|person|investigators?|processors?|advisors?|advisers?|managers?|us|me)\b/);
const EXCEPT_OK = /\b(?:except|other than|apart from|besides|aside from|save for|but only|only)\s+(?:on|at|through|via|in|using)\s+(?:the\s+)?(?:official\s+)?(?:(?:settlement|claim)\s+)?(?:claim form|website|site|portal)\b|\b(?:except|other than|apart from|besides|aside from|beyond)\s+(?:(?:cashing|depositing|cash|deposit)(?:\s+or\s+(?:cashing|depositing|cash|deposit))?\s+(?:the|your|this|each)\s+(?:settlement\s+)?(?:checks?|payments?)|(?:filing|submitting)\s+(?:a|your)\s+(?:valid\s+)?claim(?:\s+form)?)\b/;
const EXCEPT_COST = String.raw`(?:charges?|fees?|tips?|costs?|donations?|deposits?|postage|shipping|courier|handling|processing|expedit\w*|rush|premium|gratuit\w*|contributions?|payments?(?! of))`;
// "There is no fee to file, only a $9.99 expedite charge", "nothing other than the $4.99 courier charge".
const EXCEPT_AMOUNT = needy(new RegExp(String.raw`\b(?:other than|except(?: for)?|only|but|besides|apart from|aside from|just|save for|beyond|plus|more than|over|above|in excess of|up to)\b[^.;]{0,40}?(?:\$\s?\d[\d,]*(?:\.\d{1,2})?|(?<![\d,])\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd)\b)[^.;]{0,25}?\b${EXCEPT_COST}\b|\b(?:other than|except(?: for)?|only|but|besides|apart from|aside from|just|save for|beyond|plus)\s+(?:a |an |the |one |small )*(?:\w+\s+)?${EXCEPT_COST}\b[^.;]{0,20}?\$\s?\d`));
// "We never ask for your SSN by email, so call us": a negated request, or a negated fee ("no fee to file").
const NEG_THING = /^(?:fees?|costs?|charges?|money|anything|cents?|dollars?|payments?)$/;
// A person the message says will call you, to take the details it names.
// Someone the message says will call: with a person ("our agent Mark") or a number, a pretext to take details by phone.
const CALLS_YOU_ANY = /\b(?:will|'ll|is going to|are going to|may|might|shall)\s+(?:\w+\s+)?(?:call|phone|text|ring|contact)\s+you\b|\bwhen (?:our |the |an? )?(?:\w+\s+)?(?:agent|officer|representative|specialist|team|we|they|he|she)\s+calls?\b|\bwho will call\b|\bexpect (?:a|our) call\b|\banswer (?:our|the|a) call\b/;
const CALLS_YOU = /\b(?:will|'ll|is going to|are going to|may|might)\s+(?:call|phone|text|ring|contact)\s+you\b|\bwhen (?:our |the |an? )?(?:\w+\s+)?(?:agent|officer|representative|specialist|team|we|they|he|she)\s+calls?\b|\bwho will call\b/;
// Contact details sent back by reply.
const CONTACT_RE = /\b(?:full |legal )?name\b|\b(?:home |mailing |street |current )?address\b|\bphone number\b/;
// "Never ask you to pay a fee, give your SSN, or provide your bank password": a list under one "never ask you to".
const LIST_GOV = /\b(?:ask|asks|asked|require|requires|request|requests|tell|expect|want|need)\s+(?:you\s+|anyone\s+|anybody\s+)?(?:to|for)\b/;
const LIST_ITEM = /^\s*(?:or\s+|and\s+|nor\s+)?(?:to\s+)?(?:give|provide|share|send|pay|enter|confirm|verify|submit|reply|buy|wire|transfer|call|text|e-?mail|deposit|upload|update|disclose|reveal|tell|sign|log)\b/;
const LIST_STOP = /\bto (?:receive|get|claim|collect|release|unlock|activate|redeem|speed|process|finish|complete|confirm|verify)\b|\bso\b|\btoday\b|\bnow\b|\bimmediately\b|\basap\b|\bfirst\b|\$|\d/;
// A phone number, and a line that lists one for questions, as real notices do.
// U.S. numbers, toll-free numbers spelled in letters ("1-888-SETTLE-NOW"), and numbers outside the U.S. ("+44 20 7946
// 0958", "0800 123 4567").
const PHONE_NUM = /(?<![\d$])(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)|\b1[\s.-]?8(?:00|33|44|55|66|77|88)[\s.-][a-z0-9]{2,8}(?:[\s.-][a-z0-9]{2,8})?\b|(?<![\w$+])\+(?!1\b)\d{1,3}[\s.-]?(?:\(?\d{1,4}\)?[\s.-]?){1,4}\d{3,4}(?!\d)|(?<![\w$.])0\d{2,4}[\s.-]\d{3,4}[\s.-]?\d{3,4}(?!\d)/;
// A help line about getting a payment released, collected or unfrozen, or a denied claim: a pretext, not "Questions?".
// What makes a help line a pretext when it's in the sentence before or after: a problem with the claim, a check, a code.
const HELP_PRETEXT = /\b(?:flagged|incomplete|needs? (?:your )?attention|action (?:is )?(?:needed|required)|requires? (?:your )?(?:attention|action)|denied|rejected|deficien\w*|verif\w*|confirm (?:it'?s|your identity|who you are)|final (?:step|notice|reminder|warning)|on hold|held|frozen|pending|suspend\w*|problem|issue with your|unable to (?:process|pay|deliver|send)|codes?|digits|walk you through)\b|\bbefore (?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\bwithin \d+ (?:hours|hrs)\b/;
const HELP_MONEY = needy(/\b(?:releas\w*|unlock\w*|activat\w*|collect\w*|on hold|held|frozen|pending|redeem\w*|disburs\w*|denied|appeal\w*|rejected|suspend\w*|forfeit\w*|unclaimed)\b|\b(?:help|assistance|questions?) (?:with|about|on|regarding) (?:your |the )?(?:payment|payout|award|funds?|check|deposit|money|share|portion)\b|\bto (?:receive|get|claim|collect) (?:your|the|my) (?:share|portion|payment|payout|award|money|funds|check|refund|compensation|settlement)\b/);
const CALL_VERB = /\b(?:call|text|dial|phone|ring|contact|reach)\b/;
const HELP_LINE = /\bquestions?\b|\bmore (?:information|info|details)\b|\bfor (?:help|assistance|details|information|info)\b|\btoll[- ]free\b|\badministrator\b|\bvisit\b|\bwebsite\b|\b(?:business|office|operating) hours\b|\bhours of operation\b|\b\d{1,2}(?::\d\d)?\s?[ap]\.?m\b|\bmon(?:day)?\b|\btty\b|\btdd\b|\bcall cent(?:er|re)\b|\bhelp ?line\b|\bhelp\b|\bassistance\b|\blearn more\b|\bp\.?\s?o\.? box\b|\bspanish\b|\bespanol\b|\bversion\b|\blarge print\b|\bhearing\b/;
// "Mention" nets: a detail named with no request verb, and something the claim form asks for (genuine notices say so).
const FORM_ASKS = needy(/\b(?:the |our |this |your )?(?:official )?claim form (?:asks|will ask|may ask|requests|will request|requires|will require|needs|collects|has)\b|\bon the (?:official )?(?:claim form|settlement website)\b/);
const NOT_REQUIRED = /^[^.;]{0,25}?\b(?:is|are|will)\s+(?:not|never)\s+(?:be\s+)?(?:required|needed|necessary|requested|asked)\b/;
// An amount that something around it makes a cost the reader pays, and words that make it a payout, a threshold or a
// loss instead. Only a net: it keeps a match from showing ("couldn't check"); the patterns above make a scam.
const AMOUNT_ANY = new RegExp(String.raw`\$\s?\d[\d,]*(?:\.\d{1,2})?(?![\d,.]*\s*(?:million|billion|m\b|k\b))|(?<![\d,])\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd|bucks)\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a hundred|one hundred)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine|hundred))?\s+(?:dollars|bucks)\b`, "g");
const AMOUNT_CUE = /\b(?:due|owe|owing|required|requires|requiring|needed|mandatory|bond|escrow|certificate|notary|reissue|surety|express|upgrade|fees?|charges?|costs?|payment of|payable|pay|paying|upon receipt|on receipt|receipt of|enclos\w*|submit\w*|remit\w*|send|sending|mail|mailing|wire|wiring|return|deposit of|tips?|donations?|contributions?|gratuit\w*|expedit\w*|rush|priority|speed(?:s|ing)? up|faster|shipping|handling|postage|processing|activation|release|unlock\w*|balance|outstanding|premium|stamp|dut(?:y|ies)|courier|delivery|clearance|withholding|penalty|before (?:release|we|your|you|the (?:release|payment))|to (?:release|unlock|activate|process|finish|complete|speed))\b/g;
const AMOUNT_DESC = /\b(?:deduct\w*|inactivity|dormancy|you (?:may|could|might|will|would|can) (?:get|receive|be (?:paid|eligible|entitled|sent|issued))|(?:get|receive|recover|claim)s? (?:up to|about|around|approximately|roughly|an estimated|a share|a pro rata|a payment|a cash|cash|money|back)|up to|estimated?|expected|approximately|fund|per (?:class member|claimant|person|claim|household|account|vehicle|device|ticket|order|year|month|day|week)|(?:for|on|to|per) (?:each|every)|paid (?:you|to you|to class members|out)|paid by|you paid|(?:were|was|been) charged|charged (?:you|by)|charged\b|refund\w*|reimburs\w*|compensat\w*|loss(?:es)?|out-of-pocket|documented|spent|purchased|bought|purchase price|more than|over|at least|or more|less than|under|exceed\w*|in excess of|above|below|threshold|if you claim|attorneys?'?|counsel|service awards?|incentive awards?|administration|settlement amount|agreed to pay|will pay|has agreed|w-9|1099|taxable|you are owed|owed to you|due to you)\b/;
// Who gets a "here" link, a QR code, an attachment or an app: the address isn't in the text, so it can't be checked.
const HERE_LINK = /\b(?:claim|confirm|file|verify|update|log ?in|sign ?in|apply|register|start|continue|go|get|collect|redeem|accept|access|activate|unlock|release|pay|submit|enroll|act|respond|view|see|read|learn|more|details|information|info|payments?|payouts?|money|awards?|checks?)\b[^.?!]{0,50}?\bhere\b(?=\s*(?:$|[.!:,;)(]|before\b|by\b|today\b|now\b|to\b|within\b|and\b|or\b|for\b|asap\b|immediately\b))/;
const QR_CODE = /\bqr\b|\bscan (?:the|this|our|that) (?:\w+ )?code\b/;
// A postcard's QR code to the claim form or the settlement website ("Scan the QR code to file your claim"), with nothing
// else in the sentence: what real postcards print. The gate reads the rest of the message as usual.
const QR_FILE = /^\W*(?:(?:please|you (?:can|may)(?: also)?|or)\s+)?scan (?:the|this) qr code(?: (?:above|below|here|on (?:this|the|your) (?:notice|postcard|letter|card|mailer|front|back)))?(?: with (?:your|a) (?:phone|smartphone|mobile phone|cell phone|phone's camera|smartphone's camera|phone camera|camera|mobile device|device))?(?: or (?:visit|go to) (?:the (?:official )?(?:settlement )?(?:website|site)|<site>|www\.[a-z0-9.-]+|[a-z0-9-]+settlement[a-z0-9-]*\.com)(?:\/\S*)?)? to (?:file|submit|start|complete|make|begin) (?:a |your |an online )?(?:claim(?: form)?|claim online)(?: online)?|^\W*(?:(?:please|you (?:can|may)(?: also)?)\s+)?scan (?:the|this) qr code(?: (?:above|below|on (?:this|the|your) (?:notice|postcard|letter|card)))?(?: with (?:your|a) (?:phone|smartphone|mobile phone|cell phone|phone's camera|smartphone's camera|phone camera|camera|mobile device|device))? to (?:visit|go to|open|reach) the (?:official )?(?:settlement )?(?:website|site)(?: and file(?: a| your)? claim)?|^\W*(?:(?:please|you (?:can|may)(?: also)?)\s+)?scan (?:the|this) qr code(?: (?:above|below|on (?:this|the|your) (?:notice|postcard|letter|card)))?(?: with (?:your|a) (?:phone|smartphone|mobile phone|cell phone|phone's camera|smartphone's camera|phone camera|camera|mobile device|device))? or (?:visit|go to) (?:the (?:official )?(?:settlement )?(?:website|site)|<site>|www\.[a-z0-9.-]+|[a-z0-9-]+\.com) to (?:file|learn more|file a claim|submit a claim)/;
// (Not the tear-off claim form a postcard comes with: "return the attached Claim Form by mail".)
const ATTACHED = /\battach(?:ed|ments?)\b(?!\s+(?:paper\s+)?(?:claim|reply|response|tear-off)\s+(?:forms?|cards?)\s+(?:by mail|in the mail|with postage|postage))|\benclosed (?:link|file)\b/;
const APP_GET = /\b(?:download|install|get)\s+(?:the |our |this |a |an )?(?:[\w-]+\s+){0,3}?app\b|\b(?:download|install)\s+(?:the |our |this |a |an )?(?:[\w-]+\s+){0,3}?(?:application|helper|tool|program|software|extension|plug-?in|client|apk)\b|\bapp store\b|\bgoogle play\b(?!\s+(?:gift\s+)?cards?)/;
const REPLY_CODE = /\b(?:reply|text|respond|send)\s+(?:with\s+)?(?:the (?:word|code|number)\s+)?["'“”]?(?:yes|y|1|ok|confirm|claim|start|go|pay|cash|money|award|payout|release|accept)["'“”]?\s+(?:to\b|and\b)[^.]{0,40}?\b(?:activate|receive|get|claim|confirm|unlock|release|access|verify|links?|payments?|payouts?|awards?|money|checks?)\b|\b(?:text|reply|send)\s+(?:the (?:word|code)\s+)?["'“”]?(?!(?:stop|help|cancel|end|quit|unsubscribe|info)\b)[a-z0-9]{1,12}["'“”]?\s+to\s+\d{4,6}\b|(?<=^[\W_]{0,3})(?:sms|text|txt|text us|text message)\s*(?:to|at|us)?\s*[:#]\s*\d{5,6}\b/;
// The catch-all for actions: a verb that tells the reader to do something, in a sentence that ties it to getting paid,
// a person, a chat app, a phone number, an email address or an app, and doesn't name the claim form or official site.
const ACT_HEAD = /^(?:(?:please|kindly|simply|just|then|now|also|first|immediately|quickly|today|so|and|or|next|finally|you (?:must|need to|should|have to|will need to|are required to))\s+)*(?:pay|send|mail|enclose|remit|buy|purchase|call|phone|dial|text|message|dm|reply|respond|install|download|connect|link|log ?in|login|sign ?in|scan|tell|share|give|contact|reach(?: out)?|wire|transfer|provide|confirm|verify|upload|join|add|chat|forward|return|write|fax|load|talk|speak|use)\b/;
// Anywhere in the sentence: the claim form, the administrator, the court, opting out. After the verb only: the official
// site ("visit www... and file"); an address elsewhere in the sentence doesn't make "call this number" about it.
// Where a code or a login goes in a genuine notice: the claim form or the official site it names.
// A code the claim site sends the reader to sign in there, and what would hand it on (read once negations are taken out).
const CODE_TO_YOU = /\b(?:(?:we|it|the (?:site|website|portal|system|claim portal|settlement website)) (?:will |'ll )?(?:texts?|sends?|e-?mails?)|when you (?:log|sign) ?in|each time you (?:log|sign) ?in|two-step|two-factor|2-step|(?:log ?in|login|sign-?in|access) code for)\b/;
const CODE_SITE_HINTS = ["log", "sign", "portal", "site", "account"];
const CODE_SITE = /<site>|\b(?:log ?in|sign ?in|logging in|signing in|portal|web ?site|site|claim account)\b/;
const CODE_GIVE = /\b(?:read|give|tell|share|forward|reply|provide|say|repeat|relay)\b|\bsend (?:it|them|the code|us)\b|\btext (?:it|us|the code|back)\b/;
// "The code expires in 10 minutes": how long a sign-in code works, not a loss.
const CODE_VALID = /^\W*(?:the|this|that|your|each)\s+(?:(?:one-time|verification|login|log-in|security|access|sign-in|\d-digit)\s+)?(?:code|passcode)s?\s+(?:expires?|will expire|is valid|is good|lasts?|works?)\b(?![^.]{0,60}\b(?:pay|fee|award|payment|claim|forfeit|lose|cancel))/;
const CODE_NEG = /\b(?:never|not|don't|do not|no one|nobody)\b[^.;]{0,60}/g;
// Who sends a code to the reader: the administrator, the site, its portal or system ("we will text you a code").
const OTP_SENDER = /\b(?:we|they|the (?:settlement )?administrator|the (?:web ?site|site|portal|claim portal|system)|it)\s+(?:will\s+|'ll\s+|can\s+|may\s+|also\s+)?(?:then\s+)?(?:texts?|sends?|e-?mails?|sms)\b[^.]{0,40}$/;
const ON_SITE = /\b(?:on|at|into|in|to) (?:the |our |your )?(?:official )?(?:settlement |claim |claims )?(?:website|web site|site|claim form|claim portal|portal)\b/;
const ACT_OK_SITE = /\b(?:the |our )?(?:official )?settlement (?:website|web site|site)\b|\bofficial (?:website|site)\b|\bthe website\b|\bwww\.|https?:\/\//;
const ACT_OK = /\bclaim ?forms?\b|\b(?:settlement|claims) administrator\b|\bthe administrator\b|\bclass counsel\b|\bthe court\b|\b(?:valid |current |your |an? )?(?:e-?mail|mailing) address\b|\bexclusion\b|\bopt(?:-| )?out\b|\bobject(?:ion)?s?\b|\bstop\b|\bunsubscribe\b|\bupdate (?:your )?(?:mailing |home |current )?(?:address|contact (?:info\w*|details))\b|\bquestions?\b|\bnotice of intent\b/;
const ACT_PURPOSE = needy(/\bor (?:you will |you'll |you )?(?:forfeit|lose)\b|\bor (?:it|they|your \w+|the \w+|this \w+) (?:will|may|could|would) be (?:forfeited|lost|cancell?ed|voided|closed)\b|\bor (?:it|your \w+) (?:expires?|is lost|will expire)\b|\bfor (?:a |your )?(?:free|faster|quicker|quick|instant|bigger|larger|higher|guaranteed|bonus|extra)\s+(?:\w+\s+)?(?:payouts?|payments?|money|cash|awards?|checks?|refunds?)\b|\b(?:to|so (?:that )?(?:we|you|it|they)(?: can| will| may)?|in order to|and (?:we'll|we will|you'll|you will))\s+(?:\w+\s+){0,2}?(?:receive|get|claim|collect|release|unlock|activate|redeem|speed up|process|finish|complete|finali[sz]e|confirm|verify|approve|start|access)\b[^.]{0,30}?\b(?:payments?|payouts?|money|funds|checks?|cash|awards?|refunds?|compensation|deposits?|claims?|settlement|it|them|links?)\b/);
const ACT_CHANNEL = needy(/\b(?:our|an?|the|your)\s+(?:\w+\s+)?(?:agents?|representatives?|reps?|specialists?|officers?|advisors?|advisers?|processors?|desk)\b|\b(?:whats ?app|telegram|signal|messenger|wechat|viber)\b|(?:^|\s)@[a-z0-9_]{3,}\b|\bapp\b/);
// Words from other languages that English doesn't use: a message that isn't in English can't be read here.
const FOREIGN = new Set(("para con por usted ustedes su sus que una este esta estos estas pago pagos recibir dinero tarjeta regalo numero cuenta " +
  "envie responda pague liberar llame visite gracias reclamo reclamacion acuerdo demanda colectiva el los las del nuestro nuestra nuestros " +
  "agente codigo verificacion foto debito credito mensaje texto enlace espera cuota tarifa hoy aqui usted ahora und der das ist nicht von zu bitte zahlen sie ihre " +
  "ihr ein eine einen gebuhr auszahlung vous votre vos pour avec sur une paiement frais reclamation nao voce seu sua uma pagamento").split(" "));
const FOREIGN_MONEY = /\$|\b(?:pago|pague|dinero|tarjeta|numero|cuenta|envie|responda|regalo|liberar|seguro|banco|gebuhr|zahlen|auszahlung|paiement|frais|pagamento)\b/;
const SPANISH_POINTER = /\b(?:en espanol|in spanish|spanish version|version en espanol|para (?:una|la) notificacion en espanol)\b/;
// Words that ask for something or name money in Spanish, Portuguese, French or German: one is enough to make a sentence
// one we can't read ("Comparta el codigo de verificacion con nuestro agente").
const FOREIGN_ASK = needy(/\b(?:pague|pagar|paguen|mande|mandar|deposite|depositar|envie|enviar|envienos|enviamos|comparta|compartir|cuota|tarifa|codigo|cuenta|tarjeta|liberacion|liberar|transfiera|transferir|transferencia|llame|llamar|llamenos|responda|responder|confirme|confirmar|verifique|verificar|verificacion|compre|comprar|instale|instalar|descargue|descargar|ingrese|ingresar|proporcione|facilite|contrasena|clave|enlace|haga clic|contactenos|escribanos|reclame|cobre|cobrar|recoja|agente|asesor|pagamento|envoyez|payez|appelez|zahlen|senden|uberweisen|rufen)\b/);

/* Money: who pays whom. */
// "Pay", "send", "transfer"... aimed at the reader: an instruction ("Pay the $5 fee", "To get paid, send $19.99"), the
// reader as subject ("you must pay", "after you send"), or "by paying". "GoodRx agreed to pay $25 million", "we'll
// send your payment" and "did you pay a fee?" aren't.
const PAY_VERB = /\b(?:include(?=\s+\$\s?\d)|return(?=\s+(?:the\s+|a\s+|an\s+|your\s+)?(?:enclosed\s+)?(?:money orders?|cashier'?s checks?|\$\s?\d))|pay|pays|paying|prepay|prepaying|send|sends|sending|submit|submitting|enclose|enclosing|mail|mailing|remit|remits|remitting|reimburse|transfer|transferring|wire|wiring|deposit|depositing|cover|covers|covering|forward|forwarding|settle|settling|clear|clearing|make (?:a |the |your )?(?:\$\s?[\d.,]+ )?payment|(?:venmo|zelle|paypal)(?=\s+(?:us\s+|me\s+|@[\w-]+\s+|\$[a-z][\w-]*\s+)?\$?\s?\d))\b/g;
const GIFT_VERB = /\b(?:buy|buying|purchase|purchasing|send|sending|mail|mailing|give|giving|load|loading|pick up|read|text|email|share)\b/g;
const LEAD = new Set("please kindly simply just then now also first immediately quickly today so only still and or plus next finally asap must should".split(" "));
// "twenty dollars", "a hundred bucks", "1 cent".
const WORD_AMOUNT = String.raw`\b(?:a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|a hundred|one hundred|several|few)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine|hundred))?\s+(?:dollars|bucks|cents?)\b`;
const MONEY_OBJ = new RegExp(String.raw`\$\s?\d|(?<![\d,])\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd|bucks|cents?)\b|${WORD_AMOUNT}|\b(?:amount|sum|total|withholding|outstanding|dues|arrears|overpayment|excess|difference)\b|` + /\b(?:fees?|charges?|costs?|tax(?:es)?|dut(?:y|ies)|release|activation|unlock(?:ing)?|shipping|handling|processing|clearance|premium|penalty|fine|money|funds|cash|balance|bitcoin|btc|crypto\w*|usdt|tether|ethereum|gift ?cards?|money orders?)\b|\bpayment\b(?! (?:information|info|details|method|choice|option|preference|address))|\$[a-z]|\bchecks? (?:payable|made (?:out|payable)) to\b|[€£¥₹]\s?\d|\b\d+(?:\.\d+)?\s?(?:euros?|pounds|gbp|eur)\b|\b(?:courier|postage|levy|surcharge|invoice|escrow|bond|rush|contribution)\b/.source);
const P2P_RE = needy(/\b(?:zelle|venmo|cash ?app|paypal|apple pay|google pay|chime|wise|western union|moneygram|wire(?: transfer)?|bitcoin|btc|crypto\w*|usdt|tether|ethereum|coinbase|wallet|gift ?cards?|itunes cards?|google play cards?|steam cards?|green ?dot|money orders?|cashier'?s checks?|prepaid (?:debit )?cards?)\b|(?:^|\s)\$[a-z][a-z0-9_-]{2,}|\bvenmo\s+@[\w-]+/);
const GIFT_RE = /\b(?:gift ?cards?|itunes cards?|google play cards?|steam cards?|apple cards?|amazon cards?|ebay cards?|green ?dot|reloadable cards?|prepaid (?:debit )?cards?|money orders?|cashier'?s checks?|bitcoin|btc|crypto\w*|usdt|tether|ethereum)\b/;
// A way to pay a fee only scams take: a gift card (by its brand too: "Steam or Razer Gold cards", "Google Play cards"),
// crypto, a payment app or a wire service.
const GC_BRAND = "steam|razer(?: gold)?|google play|itunes|apple|amazon|vanilla|target|ebay";
const FEE_MEANS = new RegExp(String.raw`\b(?:(?:${GC_BRAND})(?:\s*(?:,|or|and|&|\/)\s*(?:${GC_BRAND}))*(?:\s+(?:gift|prepaid|store|wallet))?\s+(?:cards?|codes?|vouchers?)|razer gold|steam wallet|gift ?cards?|bitcoin|btc|usdt|usdc|tether|ethereum|crypto(?:currency|currencies)?|zelle|cash ?app|venmo|paypal|western union|moneygram|wire transfers?|bank wires?|(?:by|via|through) wire)\b`);
// Every way to pay a scam takes, by name: wire services (MoneyGram, Western Union, Ria, Xoom, Remitly, WorldRemit, Wise),
// apps and wallets (Zelle, Venmo, Cash App, Apple Pay or Cash, Google Pay or Wallet, Chime, Skrill, Revolut, Payoneer,
// Binance Pay), prepaid and reload cards (MoneyPak, Reloadit, Paysafecard, Green Dot), money orders and cashier's checks,
// any coin (Bitcoin, Monero, Solana, Dogecoin, XRP, Litecoin...), and a gift card by any brand ("a Walmart card", "Home
// Depot cards", "PlayStation Store cards", "an Xbox card").
const PM_NAMED = /\b(?:money ?grams?|western union|ria(?: money transfer)?|xoom|remitly|world ?remit|wise(?: transfer)?|transfer ?wise|sendwave|payoneer|skrill|neteller|revolut|paysend|intermex|zelle|venmo|cash ?app|paypal|apple (?:pay|cash)|google (?:pay|wallet)|samsung (?:pay|wallet)|chime|binance(?: pay)?|coinbase|kraken|crypto\.com|meta ?mask|trust wallet|alipay|wechat pay|money ?paks?|reload ?it(?: packs?)?|paysafe ?cards?|green ?dot(?: cards?)?|netspend|vanilla(?: reload| visa| gift)?(?: cards?)?|prepaid (?:debit |visa |mastercard )?cards?|reloadable cards?|money orders?|cashier'?s checks?|certified checks?|bitcoin|btc|ethereum|ether|usdt|tether|usdc|monero|xmr|solana|dogecoin|doge|xrp|ripple|litecoin|ltc|cardano|bnb|tron|trx|shiba(?: inu)?|matic|crypto(?:currency|currencies)?|stablecoins?|(?:bank |international )?wires?(?: transfers?)?|money transfers?|e-?gift cards?|gift ?cards?|tarjetas? de regalo|tarjetas? (?:prepagadas?|de google play|de itunes|de steam))\b/g;
// "<Brand> card(s)", "<Brand> gift card(s)": a store or game card by any brand, never a bank's, an ID or a payout card.
const PM_BRAND_CARD = /\b([a-z0-9&'.-]+(?:\s+[a-z0-9&'.-]+){0,2})\s+(?:(?:gift|store|e-?gift|game|play|prepaid)\s+)?(?:cards|card|vouchers?)\b/g;
const PM_NOT_BRAND = new Set(("debit credit id insurance medicare medicaid membership loyalty library health reward rewards benefit benefits social security business post greeting report claim " +
  "virtual payment bank atm check the a an your our this that by with via using through in on of for and or use take accept pay send cover covers include includes including only all any " +
  "each every new old same valid physical plastic other such those these no its their my his her one two both report score scores sim memory sd key").split(" "));
// What puts it in the place of the way to pay: just before it ("via", "with", "we take", "con") or just after ("only",
// "is accepted"), a wire service as a verb ("MoneyGram the $40"), or one to send ("send a MoneyGram", "envíe un giro").
const PM_BEFORE = /\b(?:paid|pay|pays|paying|payable|accepted|sent|send)\s+(?:only\s+)?in\s+(?:a |an |the )?$|\b(?:via|through|thru|by|using|with|over|use|uses|take|takes|accept|accepts|accepted|prefer|prefers|preferred|require|requires|required|con|por|mediante|en)\s+(?:a |an |the |your |our |any |one |some )?(?:\$?\d[\d,.]*\s+)?(?:(?:un|una|el|la)\s+)?$|\b(?:send|envie|enviar|envienos|mande|mandar|haga|hacer|realice|realizar)\s+(?:us\s+)?(?:a|an|the|un|una|el|la)\s+(?:giro\s+(?:de|por|con)\s+|transferencia\s+(?:de|por|con)\s+)?$/;
const PM_AFTER = /^\s+(?:only|is accepted|are accepted|is required|are required|is preferred|is fine|works|payments?|transfers?|is (?:the )?(?:only|preferred|accepted|required|best|fastest) (?:way|method|option))\b/;
const PM_VERB = /^\W*(?:please\s+)?(?:money ?gram|western union|zelle|venmo|cash ?app|paypal|apple pay|google pay|(?:bank )?wire|xoom|remitly|ria|chime|skrill|wise)\s+(?:us\s+|me\s+|our office\s+)?(?:the\s+|a\s+|an\s+|your\s+)?(?:[a-z-]+\s+){0,2}?(?:\$|\d|fee|fees|payment|money|funds|amount|balance|charge|charges|deposit)/;
// The first way to pay the sentence puts in that place, as { index }, or null.
function payWay(t) {
  if (PM_VERB.test(t)) return { index: 0 };
  const at = m => (PM_BEFORE.test(t.slice(Math.max(0, m.index - 50), m.index)) || PM_AFTER.test(t.slice(m.index + m[0].length, m.index + m[0].length + 20))) ? { index: m.index } : null;
  for (const m of t.matchAll(PM_NAMED)) { const r = at(m); if (r) return r; }
  if (/card|voucher/.test(t)) for (const m of t.matchAll(PM_BRAND_CARD)) {
    // (The brand is the words right before "card" back to a small word: "we take a Walmart card" names Walmart, "covered
    // using PlayStation Store cards" PlayStation.)
    const w = m[1].split(/\s+/);
    let k = w.length;
    while (k > 0 && !PM_NOT_BRAND.has(w[k - 1])) k--;
    if (k === w.length) continue;
    const lead = w.slice(0, k).join(" ");
    const r = at({ index: m.index + (k ? lead.length + 1 : 0), 0: m[0].slice(k ? lead.length + 1 : 0) }); if (r) return r;
  }
  return null;
}
// (A fee, a charge or money sent: "payment" alone is as often the reader's.)
const PM_PAYS = /\b(?:fees?|charges?|costs?|deposits?|pay|pays|paying|payable|send|sending|remit\w*|transfer|transferring|wire|wiring|settle|settling|cover|covering|clear|due|owed?|balance|tarifa|cuota|cargo|pague|pagar|paguen|envie|enviar|deposite|transfiera|\d\s?(?:dollars|usd))\b|\$\s?\d|\bpayments? (?:of|for|to (?:us|our)|via|by|through|with|in|accepted|only)\b|\bpaid (?:in|via|with|using|through|by)\b|\bsent (?:through|via|by|with|using|to (?:us|our))\b/;
const PM_PAYOUT = /\bpayments? (?:by|via|through) [^.;]{0,30}\b(?:are|is) free\b|\b(?:electronic |digital |settlement )?payments? (?:are |will be |is |can be |may be )?(?:sent|made|issued|delivered|paid) (?:by|via|through|with|using)\b|\b(?:choose|chosen|choice|select|selected|pick|elect|prefer|preferred method)\b|\b(?:pay you|paid to you|pays you|send you|sends you|sent to you|send your|to you\b|you (?:can |may |will |could |'ll )?(?:choose|select|pick|elect|receive|get|be paid)|receiv\w*|(?:you|claimants?|class members?|members) (?:can |will |may |could |would )?(?:get|be) paid|payment (?:methods?|options?|choices?|types?)|payout (?:methods?|options?)|claim form|deposited (?:in|into) your|your (?:payment|award|refund|check|money) (?:will|can|may) be (?:sent|paid|deposited|issued)|(?:want|like|wish|prefer|get|receive|have)\s+(?:to (?:get|have|receive)\s+)?your (?:\w+ )?(?:payment|payout|award|refund|money|check|funds) (?:by|via|through|with|using)(?![^.]{0,30}\brequests?\b)|to (?:be|get) paid)\b/;
// (Read only on a sentence that names one.)
const PM_QUICK = /regalo|prepagad|gram|union|\bria\b|xoom|remit|wise|sendwave|payoneer|skrill|neteller|revolut|paysend|intermex|zelle|venmo|cash ?app|paypal|apple|google|samsung|chime|binance|coinbase|kraken|crypto|meta ?mask|wallet|alipay|wechat|money ?pak|reload|paysafe|green ?dot|netspend|vanilla|prepaid|money order|cashier|certified check|bitcoin|btc|ether|usdt|tether|usdc|monero|xmr|solana|doge|xrp|ripple|litecoin|ltc|cardano|bnb|tron|trx|shiba|matic|stablecoin|wire|transfer|card|voucher/;
// A settlement about one ("the Vanilla gift cards (CA) settlement"): its name, not a way to pay.
const PM_CASE = /\b(?:gift ?cards?|cards?|vanilla|paypal|venmo|zelle|cash ?app|bitcoin|crypto\w*|wire)\s+(?:\([^)]{1,20}\)\s+)?(?:settlement|case|lawsuit|class action|litigation)\b/;
// What the case is about, or a fee someone already paid ("Vanilla gift card holders who were charged fees", "Apple Card
// late fees you paid").
const FEE_MEANS_DESC = /\b(?:bought|purchased?|purchasers?|holders?|cardholders?|drain\w*|tamper\w*|balances?|you (?:paid|were charged|incurred|received|got)|(?:were|was|been) charged|charged (?:you|class members|customers|consumers|users|cardholders|account holders)|overcharg\w*|incurred|imposed|assessed|deducted|reimburs\w*|refunds? (?:of|for)|lawsuit|class action|alleg\w*|(?:the|this) case|under (?:the|this) settlement|settlement (?:class|covers|provides|pays|refunds)|dormancy|inactivity|statements?|receipts?|records?|history|transactions?)\b|\bfees? (?:you|that you|which you) (?:paid|were charged)\b/;
// A way of getting paid, or what a bank or an app charges for one ("PayPal may charge a fee to transfer your payment").
const FEE_MEANS_PAYOUT = /\byou (?:can |may |will |could |'ll )?(?:choose to )?be paid\b|\b(?:receiv\w*|get|gets|be sent|be issued|be deposited|be transferred)\s+(?:\w+\s+){0,3}?(?:by|via|through|with|using|in|as|to|into)\s+(?:a |an |your |the )?(?:paypal|venmo|zelle|cash ?app|checks?|direct deposit|prepaid|virtual|digital|e-?gift|gift cards?|ach|bank)|\b(?:payment|payout) (?:methods?|options?|choices?|types?)\b|\b(?:choose|chosen|choice|pick|select|prefer|elect)\b|\btransfer (?:it|them|your (?:payment|money|funds|award|balance))\b|\bcash(?:ing)? out\b|\bwithdraw\w*|\b(?:paypal|venmo|zelle|cash ?app|your bank|banks?|the bank|card issuers?|financial institutions?|providers?|carriers?|they|it)\s+(?:may|might|can|could|will|would|sometimes|also)?\s*(?:charge|charges|impose|imposes|deduct|deducts|apply|applies|assess)\b|\bfees? (?:may|might|could|can) apply\b/;
// "The $3 verification charge is refundable": paid now, "refunded" later.
const FEE_REFUNDABLE = /\$\s?\d[\d,]*(?:\.\d{1,2})?\s+(?:[a-z-]+\s+){0,2}?(?:fee|charge|deposit)s?\s+(?:is|are|will be|would be)\s+(?:fully\s+|completely\s+|entirely\s+|100%\s+)?refundable\b/;
// A list of ways the reader is paid ("Options: PayPal, Venmo, Zelle, virtual prepaid card or paper check", "PayPal, direct
// deposit or a virtual Visa card"): two or more, and nothing the reader pays. How a settlement pays, chosen on its site.
const PAYOUT_WAYS = /\b(?:paypal|venmo|zelle|cash ?app|ach|direct deposit|(?:paper|mailed|physical) checks?|e-?checks?|checks?|(?:(?:virtual|digital|electronic|prepaid)\s+){1,2}(?:(?:visa|mastercard|debit)\s+)?cards?|(?:virtual|digital|prepaid)\s+(?:visa|mastercard)|(?:visa|mastercard)\s+(?:prepaid |virtual )?cards?|bank transfer|account credit)\b/g;
const PAYOUT_PAYS = /\b(?:pay|pays|paying|buy|buying|purchase|load|remit|fees?|charges?|costs?|owe|owed|deposit (?:of|\$)|send (?:us|the|a|it|\$)|accepts?|accepted|takes?|releas\w*|unlock\w*|activat\w*|clearance)\b|[$€£]\s?\d/;
const PAYOUT_HINTS = ["paypal", "venmo", "zelle", "cash app", "cashapp", "ach", "deposit", "card", "check", "transfer", "credit"];
function payoutList(s) {
  let hints = 0;
  for (const x of PAYOUT_HINTS) if (s.includes(x) && ++hints >= 2) break;
  if (hints < 2 || PAYOUT_PAYS.test(s)) return false;
  const seen = new Set();
  for (const m of s.matchAll(PAYOUT_WAYS)) { seen.add(m[0].replace(/s$/, "").replace(/^(?:paper|mailed|physical) /, "")); if (seen.size >= 2) return true; }
  return false;
}
const RECEIVE = /\b(?:receive|receiving|get paid|be paid|paid by|payment (?:methods?|options?|choices?)|choose|choice|pick|select|offers?|prefer|how (?:you )?(?:want )?to (?:get|be) paid)\b/;
// Postage and stamps for mailing a paper claim form.
const POSTAGE = /\b(?:postage|stamps?)\b/;
const POSTAGE_WORDS = /\b(?:sufficient |enough |proper |adequate |your own |their own |first[- ]class )?(?:postage|stamps?)\b/g;
// A sentence about postage to mail a paper claim form, and nothing else about money: no amount, no payee, no check or
// payment to come, no purpose ("You are responsible for the postage", "Mail the form with sufficient postage").
// ("PRESORTED FIRST-CLASS MAIL U.S. POSTAGE PAID", "No postage necessary if mailed in the United States": the mailer's
// own printed mark, which says nothing about the reader paying.)
const POSTAGE_MARK = /\b(?:u\.?\s?s\.?\s+)?postage\s+(?:and fees\s+)?(?:paid|prepaid|will be paid by)\b|\bno postage (?:necessary|needed|required)\b|\bpresorted\b|\bpermit (?:no\.?|number|#)/;
function postageOnlyIn(sentence0) {
  const sentence = POSTAGE_MARK.test(sentence0) ? sentence0.replace(/\b(?:u\.?\s?s\.?\s+)?postage\s+(?:and fees\s+)?(?:paid|prepaid|will be paid by)\b|\bno postage (?:necessary|needed|required)\b/g, " ") : sentence0;
  return (/\bpostage\b/.test(sentence) || (POSTAGE.test(sentence) && /\b(?:mail\w*|postmark\w*|claim forms?|paper forms?|envelopes?|by mail)\b/.test(sentence))) &&
    !/\b(?:checks?|payments?|awards?|refunds?|payouts?|funds?|money|compensation|disburse\w*|before (?:we|you|your|the|it))\b/.test(sentence) &&
    !MONEY_OBJ.test(sentence.replace(/\b(?:the\s+)?(?:costs?|price|expense) of (?:the\s+)?(?:postage|stamps?|mailing)\b/g, " ").replace(POSTAGE_WORDS, " ")) &&
    !MONEY_PURPOSE.test(sentence) && !P2P_RE.test(sentence) && !/\$\s?\d|\d\s?(?:dollars|usd|cents?)\b|[€£]\s?\d/.test(sentence) &&
    !/\b(?:to|for) (?:us|me|our|the (?:agent|office|desk|courier|processor))\b|\b(?:release|unlock|activate|redeem|speed|expedite|collect)\w*\b/.test(sentence);
}
// The settlement's own costs, paid from the fund: never something the reader pays.
const FEE_EXCL = /\b(?:attorney(?:'s|s'?)?|lawyer(?:'s|s'?)?|legal|counsel(?:'s)?|class counsel(?:'s)?|administration|administrative|notice|litigation|court|settlement)\s+(?:fees?|costs?|expenses)\b|\bfees?,? (?:and|&) (?:costs|expenses)\b|\bfees?,\s*(?:costs|expenses|taxes)\b|\bcosts?,? (?:and|&) (?:fees|expenses)\b|\bcosts?,\s*(?:fees|expenses)\b|\bservice awards?\b|\bfee (?:awards?|requests?|petitions?|motions?|applications?)\b|\bincentive awards?\b/;
// Fees only a scam charges, written with their amount: "the $5 release fee", "a $2.99 activation", "processing fee: $4.99".
// Fees a settlement is about ("the $4.99 service fee on each ticket", "late fees you paid") don't count.
const FEE_SYN = "release|activation|unlock(?:ing)?|clearance|transfer|levy|issuance|surety|disbursement|courier|customs|irs|redemption|verification|registration|stamp|processing|handling|filing|expedit(?:e|ed|ing)|rush|priority|payout|escrow|bond|compliance|reissue|notary|express";
const FEE_SYN_NOUN = new RegExp(String.raw`\b(?:${FEE_SYN})\s+(?:fees?|charges?|costs?|payments?)\b`);
const FEE_AMOUNT = new RegExp(String.raw`\$\s?\d[\d,]*(?:\.\d{1,2})?\s+(?:one-time\s+|small\s+|nominal\s+|mandatory\s+|required\s+)?(?:(?:release|activation|unlock(?:ing)?|clearance)\b|(?:${FEE_SYN})\s+(?:fees?|charges?|costs?|tax|payment)\b)|\b(?:${FEE_SYN})\s+(?:fees?|charges?|costs?|tax)\s*(?:of|:|=|-|is|are)?\s*\$\s?\d`, "g");
// The same fees with the amount in words or another currency: "a notary charge of fifteen dollars", "a levy of 25 USD",
// "Activation amount: twenty dollars", "a bond of twenty dollars from each claimant".
const FEE_WORDS = new RegExp(String.raw`\b(?:${FEE_SYN}|bond|deposit|surcharge)\s+(?:(?:fees?|charges?|costs?|amount)\s*)?(?:of|:|=|-|is)?\s*(?:${WORD_AMOUNT}|(?<![\d,.])\d[\d,]*(?:\.\d\d)?\s?(?:usd|dollars|euros?|pounds|eur|gbp)\b|[€£]\s?\d)|(?:${WORD_AMOUNT}|(?<![\d,.])\d[\d,]*(?:\.\d\d)?\s?(?:usd|dollars|euros?|eur)\b|[€£]\s?\d[\d,.]*)\s+(?:${FEE_SYN})\s+(?:fees?|charges?|costs?)\b`, "g");
// A fee the reader is told is needed: "a $9.99 fee is required", "payable by debit card", "a fee to release your payment".
const FEE_OBLIG = /\b(?:fees?|charges?|costs?|deposit|contributions?|donations?|levy|surcharges?|premium|postage|bond|escrow)\b[^.;]{0,40}?\b(?:is|are|will be|must be)\s+(?:required|due|needed|necessary|mandatory|owed)\b|(?<!\b(?:proof|receipt|record|records|evidence|confirmation|date|method|form|type) of (?:your |the |a )?)\bpayments?\s+(?:is\s+|are\s+|will be\s+)?(?:required|due(?! to)|needed|necessary|mandatory|outstanding|overdue)\b|\bpayment of \$\s?\d[\d,.]*\s+(?:is|are|will be|must be)\s+(?:required|due|needed|necessary|mandatory)\b|\b(?:required|mandatory)\s+(?:\$\s?[\d,.]+\s+)?(?:\w+\s+)?(?:fee|payment|deposit|charge|cost|bond)\b|\bpayable (?:by|with|via|through|using|in) (?:(?:a|your|any) )?(?:debit|credit|card|check|cheque|money order|cash|paypal|venmo|zelle|cash ?app|apple pay|google pay|gift cards?|wire|bitcoin|crypto\w*|bank transfer)|\b(?:fees?|charges?|costs?)\b[^.;]{0,30}?\b(?:must|has to|have to|needs to|need to) be (?:pre)?(?:paid|covered|settled|cleared|remitted)\b|\b(?:fees?|charges?|costs?) to (?:receive|release|claim|process|get|unlock|collect|access|redeem|activate|speed up)\b|\b(?:we|they) (?:will |'ll |must |need to |have to )?(?:charge|collect)\s+(?:you\s+)?(?:a |an |the )?(?:\$|\w+ fee)|\b(?:fees?|charges?|costs?)\s+(?:\w+\s+){0,2}?(?:applies|apply|will apply|is charged|will be charged)\b|\bpayment of (?:the |a |your |this )?(?:\$\s?[\d.,]+\s+)?(?:\w+\s+)?(?:fee|charge|cost|deposit)\b|\b(?:payment(?!\s+(?:elections?|choices?|selections?|methods?|preferences?|options?|types?|information|details?))|deposit|fee)\b[^.;]{0,20}?\b(?:must|has to|needs to|should) be (?:made|sent|paid)\b|\b(?:we |they )?(?:accept|accepts|accepted|take|takes)\s+(?:only\s+)?payments?\b|\bpayments?\s+(?:is\s+|are\s+)?accepted\b|\b(?:refundable|small|one-time|nominal|tiny|modest)\s+(?:\$\s?[\d.,]+\s+)?(?:\w+\s+)?(?:fee|deposit|charge|postage|bond)\b|\b(?:we |they )?(?:accept|accepts|take|takes)\s+(?:only\s+)?(?:apple pay|google pay|paypal|venmo|zelle|cash ?app|gift cards?|bitcoin|crypto\w*|money orders?|credit cards?|debit cards?)\b[^.]{0,40}?\b(?:fees?|charges?|costs?)\b|\b(?:you|claimants?|class members?|members|recipients?|winners?|each (?:claimant|class member|member|recipient))\s+(?:still\s+|also\s+|each\s+|now\s+)?owes?\b|\b(?:after|once|when|until|unless|as soon as|before)\s+(?:the|your|a|an|our|this)\s+(?:\$\s?[\d.,]+\s+)?(?:[\w$.,]+\s+)?(?:fee|charge|deposit|postage|bond|escrow|premium|balance|levy|surcharge|contribution)\s+(?:clears?|is (?:paid|received|cleared|settled|satisfied|covered|made|processed)|has (?:been )?(?:paid|received|cleared|settled|satisfied|covered|made))\b|\b(?:fees?|charges?|costs?|postage|shipping|balance|amount)\b[^.;]{0,40}?\b(?:is|are|will be|remains?)\s+(?:your|the (?:claimant|member|recipient)'?s?)\s+responsibility\b|\b(?:you|claimants?|class members?|recipients?|each (?:claimant|class member|recipient))\s+(?:is|are|will be)\s+responsible for\b[^.;]{0,40}?(?:\b(?:fees?|charges?|costs?|postage|shipping)\b|\$\s?\d)|\bpending (?:a |an |the |your )?(?:\$\s?[\d.,]+\s+)?(?:\w+\s+){0,2}?(?:fee|charge|deposit|levy|surcharge)\b|\b(?:unless|until)\s+(?:it\s+is\s+|they\s+are\s+|you\s+)?(?:pre)?pa(?:id|y)\b(?!\s+(?:to you|out))|\bpaid (?:in advance|upfront|up front|beforehand)\b|\b(?:is|are|will be)\s+charged\s+to\s+(?:every|each|all)?\s*(?:claimants?|class members?|members|recipients?)\b|\b(?:fees?|charges?|costs?|deposit)\s+(?:is|are|will be)\s+(?:collected|taken)\s+from\s+(?:each\s+|every\s+|all\s+)?(?:claimants?|class members?|members|recipients?|you)\b(?!'s)|\b(?:charges|will charge|bills|will bill)\s+(?:claimants?|class members?|members|recipients?|winners?|each (?:claimant|class member|member)|every (?:claimant|class member|member))\b|\bowed by you\b|\baccepted (?:as|for) (?:the |a |your )?(?:payments?|fees?)\b|\b(?:accept|accepts|take|takes)\s+(?:[\w-]+\s+){1,3}?(?:as|for)\s+(?:the |a |your )?payments?\b|\b(?:we|they|i|our (?:office|team|agents?|desk|staff)|the (?:settlement |claims )?(?:administrator|office|agent|desk))\s+(?:can\s+|will\s+|also\s+|only\s+|now\s+|'ll\s+)?(?:take|takes|accept|accepts|collect|collects|process|processes)\s+(?:the|your|a|an|this|that)\s+(?:\$\s?[\d.,]+\s+)?(?:[\w-]+\s+){0,2}?(?:fees?|charges?|deposits?)\b|\bpayable by (?:each|every|all|any)\s+(?:claimants?|(?:settlement )?class members?|members?|recipients?|payees?|participants?)\b|\bcollect(?:s|ing)?\s+(?:a |an |the |your )?(?:\w+\s+){0,2}?(?:fees?|charges?|costs?)\b|\b(?:once|after|when|as soon as|until) (?:we|they|the administrator|our office|our team) (?:receive|receives|get|gets|collect|collects|confirm|confirms)\s+(?:your |the |a )?(?:\$\s?\d|payment of|processing|release|(?:\w+\s+)?(?:fee|charge|deposit|postage|premium|balance|contribution))|\$\s?\d[\d,]*(?:\.\d{1,2})?\s+to\s+(?:unlock|release|activate|process|redeem)\b|\bthere (?:is|will be) (?:a|an)\s+(?:(?:small|one-time|nominal|mandatory|required|\$\s?[\d.,]+)\s+)*(?:release|activation|unlock(?:ing)?|clearance|disbursement|courier|customs|redemption|verification|registration|processing|handling|admin\w*|shipping|delivery|transfer)\s+(?:fees?|charges?|costs?)\b/g;
// "For a small administrative cost", "a one-time processing fee": one fee the reader is charged, not the fund's
// administration costs, even with the same words.
const FEE_ONE = /\b(?:for|pay|cover|with|at)\s+(?:a|an)\s+(?:small\s+|one-time\s+|nominal\s+|modest\s+|tiny\s+|quick\s+)?(?:administrative|administration|processing|legal|court|notice|settlement)\s+(?:fee|cost|charge)\b/;
// What a lawsuit says about a fee: "the lawsuit alleges Costa's promise to repair sunglasses for a nominal fee was false".
const PROMISE_DESC = /\b(?:alleg\w*|promis\w*|warrant\w*|guarantee\w*|advertis\w*|represent\w*|packaging|label\w*|constitut\w*|whether|claims? that|argues?|contends?|breach\w*|deceptive|misleading|value of|amount that|lifetime|repair\w*)\b/;
// More fees written as owed: "$25 is due before release", "Balance due: $25", "processed upon receipt of $25".
const FEE_OWED = /\$\s?\d[\d,]*(?:\.\d{1,2})?\s+(?:is|are|will be|must be)\s+(?:due|required|owed|payable|needed)\b|\b(?:upon|on|after) (?:our )?receipt of (?:your |the |a )?(?:\$\s?\d|payment|fee|\d+ dollars|funds)|\b(?:balance|amount|total)\s+(?:now\s+)?(?:due|owed|payable)\b(?!\s+(?:to|for) you)/g;
// A fee as a label or with "is": "Activation: $2.99", "Shipping and handling is $9.99", "expedited payout is $9.99".
const FEE_LABEL = /\b(?:release|activation|unlock(?:ing)?|clearance|processing|handling|shipping|postage|courier|delivery|expedit(?:e|ed|ing)(?:\s+(?:payout|payment|processing|shipping|delivery|service))?|rush(?:\s+(?:delivery|processing|service))?|filing|registration|verification|disbursement|redemption|tax(?:es)?|customs|stamp)(?:\s+(?:and|&)\s+(?:handling|shipping|processing|postage))?(?:\s+(?:fees?|charges?|costs?|amount))?\s*(?::|=|-|is|are|will be|costs?|totals?)\s*(?:only\s+|just\s+)?\$\s?\d/g;
// A fee the reader is charged, whatever it's called: "the $25 administrative fee", "a legal fee", "the court cost" are the
// names of a fund's own costs, and a scam borrows them. Charged to the reader means: due, payable, owed or required; for
// each claim or from each claimant ("A $25 administrative fee applies to each claim", "Your claim carries a legal fee");
// a thing the reader is told to pay, include, remit, settle or send; one the claim waits on ("Claims are processed after
// the $35 administrative fee is paid", "pending payment of the fee"); one the reader's payment is subject to; or one that
// decides who is paid first ("Claimants who covered the $18 handling charge are being paid first"). Not the fund's
// costs (paid from the fund, deducted, a share of it, what the court is asked to award), a lawyer the reader hires, a
// bank's or an app's own fee, nor the fee a case is about (one charged on tickets or orders, one people were charged).
const RF_NOUN = /\b(?:fees?|charges?|costs?|expenses?)\b/g;
// Sent by the reader first, whatever the fee is called or wherever it's said to end up ("will be deducted from your award,
// but it must be sent in advance", "is paid by you first", "prepay", "front the $35"): the fund's or a lawyer's name
// doesn't make that someone else's cost.
const SENT_FIRST = /\b(?:in advance|upfront|up front|up-front|beforehand|ahead of time|prepa(?:y|ys|id|ying|yment)|front(?:s|ed|ing)? (?:the|a|an|your|this|that|it)|paid by you|(?:sent|paid|wired|remitted|covered|cleared|settled|received) (?:by you )?first|(?:send|pay|cover|remit|wire|clear|settle) (?:it|the \w+(?: \w+)?|\$[\d,.]+) first|before (?:we|the administrator|our office) (?:can )?(?:release|send|mail|issue|pay|process))\b/;
// A fee the reader owes, said as a state rather than asked: unpaid, not received, still open, a balance, the reader's share
// of it, the reader's responsibility.
const RF_UNPAID_POST = /^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:(?:has|have) not (?:yet )?been |hasn't (?:yet )?been |haven't (?:yet )?been |(?:is|are|was|were) not (?:yet )?(?:been )?|isn't (?:yet )?|aren't (?:yet )?|not (?:yet )?(?:been )?|(?:was|were|has|have|had|is|are) never (?:been )?|never (?:been )?)(?:paid|received|settled|cleared|remitted)\b|^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:remains?|is still|are still|still)\s+(?:unpaid|open|outstanding|due|owed|owing|pending|unsettled|uncollected)\b|^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:has|have|is|are)\s+yet to be\s+(?:paid|received|settled|cleared|remitted|covered)\b|^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:is|are)\s+(?:yours|the (?:claimant|member|recipient|class member)'?s?|each (?:claimant|member)'?s?|for you|on you|up to you)\s+to\s+(?:pay|cover|settle|remit)\b|^\s*[(:,-]?\s*(?:\(?\s*\$\s?\d[\d,]*(?:\.\d{1,2})?\s*\)?\s*)?(?:balances?|amount due|amount owed|arrears)\b|^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:is|are|will be|remains?)\s+(?:your|the (?:claimant|member|recipient|class member|payee)'?s?|each (?:claimant|member|class member)'?s?)\s+(?:sole\s+|own\s+)?responsibility\b|^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:is|are|will be|gets?|must be)\s+(?:to be\s+)?paid by (?:you|the claimant|each claimant|the member|each member|class members|claimants)\b/;
const RF_SHARE_PRE = /\b(?:your|ur|the claimant'?s?|each (?:claimant|member|class member)'?s?|the member'?s?)\s+(?:share|portion|part|piece|contribution)\s+(?:of|toward|towards|for)\s+(?:the\s+|this\s+)?(?:(?!fund\b|award|payments?\b|recovery|net\b)[\w$.,'()-]+\s+){0,2}$/;
// Owed, as what's left of it: "only the court fee of $29 remains", "The administration fee ($22) is all that remains", "a $24
// fee still left to pay". (Read with an amount; "remains subject to the Court's approval" is the fund's.)
// (G8) Who gets a fee or how it's taken from the reader; a share of the lawyers' costs put on the reader.
const FEE_COLLECT = /\bpayable to\b|\bcollected (?:over the phone|by phone|by (?:our|the|an?|your) (?:agent|courier|representative|specialist|officer|driver|rep|team)|at (?:delivery|the door|pickup))\b|\b(?:charged|billed) (?:to|on|against) (?:your|the) (?:card|account|credit card|debit card|bank account|card on file)\b|\b(?:deducted|withdrawn|debited|taken) from your (?:bank |checking |savings )?(?:account|card|balance)\b|\bcollected by (?:our|the|an?) (?:agent|courier|representative|specialist|officer|driver)\b|\bby (?:money order|cashier'?s check|zelle|venmo|cash ?app|paypal|gift card|wire)\b(?:[^.]|\.(?=\d)){0,30}\bto\b/;
const FEE_COLLECT_HINTS = ["payable", "collected", "charged to", "charged on", "charged against", "billed to", "billed on", "deducted from your", "withdrawn from your", "debited from your", "taken from your", "money order", "cashier", "zelle", "venmo", "cash app", "cashapp", "paypal", "gift card", "wire"];
const FEE_THING = /\b(?:fees?|charges?|costs?|deposits?|payments?|amount|balance|portion|share|contribution|surcharge)\b/;
const COUNSEL_SHARE = /\b(?:your|you|each (?:claimant|class member|member)'?s?|claimants?|class members?)\b(?:[^.]|\.(?=\d)){0,40}?\b(?:share|portion|part|contribut\w*|reimburse\w*|advance|pay|pays)\b(?:[^.]|\.(?=\d)){0,60}?\b(?:class counsel|counsel|attorneys?'?s?|lawyers?'?s?|legal|litigation)\b(?:[^.]|\.(?=\d)){0,30}?\b(?:costs?|fees?|expenses?)\b/;
const COUNSEL_PAY = /\b(?:must|need to|needs to|required|pay|paid at|submit|advance|remit|send|contribute|contributes|reimburse|at https?:|at www\.|before your)\b/;
const RF_LEFT_POST = /^(?:[^.;!?]|\.(?=\d)){0,60}?\b(?:remains?|(?:is|are) (?:all (?:that )?)?(?:still )?left|still left|left (?:to (?:pay|be paid)|unpaid|on your)|still to (?:pay|be paid)|you still owe)\b(?!\s+(?:in (?:the|a) (?:\w+ )?fund|with the court|subject|to be (?:decided|determined|set|approved|awarded)|unchanged|the same|available|unclaimed|over|for distribution))/;
// Owed, as a share of a cost split among the class: "Notice costs are shared by claimants: your share is $59", "The legal
// fee has been shared out among class members, and your portion is $31". (Not a share of the fund: "your share of the
// net settlement fund is estimated at $59" names no cost.)
const RF_SPLIT = /\b(?:shared|split|divided|borne|apportioned|allocated|spread)\s+(?:out\s+|up\s+|equally\s+|evenly\s+)?(?:by|among|amongst|between|across|over)\s+(?:all\s+|the\s+|each\s+|every\s+)?(?:claimants?|class members?|members|the class|participants?|recipients?|payees?|you)\b|\b(?:claimants?|class members?|members|you|we)\s+(?:\w+\s+)?(?:share|split|divide|bear)\s+(?:the\s+|these\s+|those\s+|all\s+)?(?:[\w-]+\s+){0,2}?(?:fees?|costs?|charges?|expenses?)\b/;
const RF_SHARE_IS = /\b(?:your|ur|each (?:claimant|member|class member)'?s?)\s+(?:share|portion|part|cut|contribution)\s*(?:of (?:it|them|this|that|these|the (?:fees?|costs?|charges?|expenses?|bill|total))\s*)?(?::|=|-|is|comes to|totals|amounts to|will be|works out to)\s*(?:only\s+|just\s+|now\s+)?\$\s?\d/;
const RF_WAIT_PRE = /\b(?:waiting (?:on|for)|awaiting|yet to (?:receive|get|collect)|(?:have|has|had|did|do|does) not (?:yet )?(?:received?|got|gotten|collected?)|(?:haven't|hasn't|hadn't|didn't|don't|doesn't) (?:yet )?(?:received?|got|gotten|collected?)|not (?:yet )?received|never (?:received|got|collected))\s+(?:(?:your|ur|the|a|an|this)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/;
// What makes an unpaid fee a threat: a deadline, a penalty, legal action.
const RF_THREAT = /\b(?:within|by (?:friday|monday|tuesday|wednesday|thursday|saturday|sunday|tomorrow|tonight|midnight|end of)|this week|today|tomorrow|tonight|legal action|collections?|penalt\w*|forfeit\w*|void\w*|cancel\w*|suspend\w*|hours?|immediately|asap|final notice)\b/;
const RF_AMT = String.raw`(?:\$\s?\d[\d,]*(?:\.\d{1,2})?|(?<![\d,.])\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd|bucks)\b)`;
const RF_AMT_RE = new RegExp(RF_AMT);
// Words that may stand between a fee and what it's charged for, and the claim or the claimant it's charged to.
const RF_CLAIM = String.raw`(?:each|every|all|any|your|the|per|a)?\s*(?:valid\s+|approved\s+|submitted\s+|filed\s+|individual\s+|single\s+|eligible\s+|settlement\s+)?(?:claims?|claimants?|class members?|members?|submissions?|applicants?|applications?|filers?|payees?|recipients?|participants?|winners?|households?|persons?|people|payments?|payouts?|checks?|awards?)\b`;
const RF_PER = new RegExp(String.raw`^\s*(?:\(\s*\$?\s?\d[\d,.]*\s*\)\s*)?,?\s*(?:(?:of|is|are|at|runs|totals|:|=|-)\s*)?(?:\$?\s?\d[\d,.]*(?:\s?(?:dollars|usd))?\s+)?(?:(?:is|are|will be|shall be|must be|gets?|being|now)\s+)?(?:(?:charged|collected|assessed|billed|levied|imposed|applied|due|payable|required|owed|deducted|taken|withheld)\s+)?(?:(?:to|from) (?:you|claimants?|members?)\s+)?(?:(?:applies|apply|will apply)\s+)?(?:for|on|to|with|from|of|per|against|by|in)\s+${RF_CLAIM}`);
const RF_PER_PRE = new RegExp(String.raw`\b(?:each|every|per|your|the|a|all)\s+(?:valid\s+|approved\s+|submitted\s+|filed\s+|individual\s+)?(?:claims?|claimants?|class members?|members?|submissions?|applications?|payments?|payouts?|checks?|awards?)\s+(?:\w+\s+){0,2}?(?:carries|carry|incurs?|bears?|requires?|includes?|has|have|owes?|pays?|covers?|is (?:subject to|charged|assessed|billed)|are (?:subject to|charged|assessed|billed)|will be (?:subject to|charged|assessed|billed)|must (?:pay|cover|include)|will (?:pay|cover|include|carry|incur))\s+(?:(?:a|an|the|this|one)\s+)?(?:[\w$.,'()-]+\s+){0,3}$`);
const RF_DUE_POST = /^[^.;!?]{0,40}?\b(?:billed|charged|invoiced|assessed|collected) (?:to|from) you\b|^\s*[(:,-]?\s*(?:\(?\s*\$\s?\d[\d,]*(?:\.\d{1,2})?\s*\)?\s*)?(?:(?:is|are)\s+)?(?:still\s+)?(?:required|needed|mandatory|necessary)\b|^[^.;!?]{0,40}?\b(?:due|payable|owed|owing|outstanding|unpaid|overdue)\b(?!\s+(?:to (?:you|each|every|all|class|claimants?|members?|eligible|people)|date|process|course|diligence))|^[^.;!?]{0,40}?\b(?:must|has to|have to|needs? to|should|will need to|is to|are to)\s+be\s+(?:pre)?(?:paid|received|sent|submitted|made|remitted|covered|settled|cleared|collected|included|enclosed|attached|wired|transferred)\b|^[^.;!?]{0,40}?\b(?:is|are|will be)\s+(?:still\s+)?(?:required|needed|necessary|mandatory)\b|^[^.;!?]{0,30}?\b(?:applies|apply|is charged|will be charged|is collected|will be collected|is due|are due|is required|are required|is payable|must be paid)\s+(?:before|prior to|ahead of|upon|for the release of|to release)\s+(?:your\s+|the\s+|any\s+|a\s+)?(?:payments?|payouts?|checks?|release|disbursements?|awards?|distributions?|funds?|money|refunds?|compensation)\b/;
const RF_DUE_PRE = /\b(?:due|payable|owed|owing|outstanding|unpaid|overdue|past due|balance due|amount due|required|mandatory|pending|open|unsettled|unresolved|remaining)\s*:?\s*(?:(?:a|an|the|your|this)\s+)?(?:[\w$.,'()-]+\s+){0,3}$|\b(?:pending|awaiting|on hold (?:until|pending)|held (?:until|pending)|frozen (?:until|pending))\s+(?:the\s+)?(?:payment|receipt|settlement|clearance) of\s+(?:(?:a|an|the|your|this)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/;
// Something waits on the fee being paid: "after the $35 administrative fee is paid", "once your fee clears".
const RF_COND_PRE = /\b(?:after|once|when|until|unless|as soon as|before|upon|only if|only when|provided)\s+(?:(?:the|your|a|an|our|this|that|each|every)\s+)?(?:[\w$.,'()-]+\s+){0,4}$/;
const RF_COND_POST = new RegExp(String.raw`^\s*(?:\(\s*${RF_AMT}\s*\)\s*)?(?:of\s+${RF_AMT}\s+)?(?:(?:is|are|has been|have been|gets?|was|were)\s+(?:fully\s+)?(?:paid|received|cleared|settled|covered|remitted|processed|submitted|collected|confirmed|made)|(?:clears?|is in|arrives?)\b)`);
// A verb aimed at the reader just before the fee ("remit the $35 administrative fee", "settle the fee", "attach a check
// for the fee", "include the $25 fee with your claim form").
const RF_VERB_PRE = /\b(pay|paying|remit|remitting|settle|settling|include|enclose|enclosing|attach|attaching|submit|submitting|send|sending|cover|covering|wire|wiring|transfer|transferring|mail|mailing|clear|clearing|prepay|prepaying|forward|forwarding|deposit|bring|take care of|taking care of|handle(?=\s+(?:the|a|an|your|this|that|our|any|its|their)\b))\s+(?:(?:us|me|our office|the office|it)\s+)?(?:(?:(?:a|an|the|your)\s+)?(?:check|payment|money order|cashier'?s check|remittance|transfer)\s+(?:for|of|covering|to cover)\s+)?(?:(?:a|an|the|your|this|that|our|any|all|its|their)\s+)?((?:(?!(?:of|for|about|showing|that|which|receipts?|records?|proof|evidence|cop(?:y|ies)|documentation|statements?|invoices?|bills?|list|lists|amounts?|totals?|details?|information|questions?|objections?|requests?|and|or|to|with|from|in|on|by)\b)[\w$.,'()-]+\s+){0,3})$/;
// The reader as the one who pays: "Each claimant pays a $35 administration fee", "Claimants are responsible for the
// court cost", "Your payment is subject to a $35 administrative fee".
const RF_READER_PRE = /\b(?:you|claimants?|class members?|members|recipients?|winners?|payees?|each (?:claimant|class member|member|recipient|payee)|every (?:claimant|class member|member))\s+(?:\w+\s+){0,2}?(?:pay|pays|owe|owes|cover|covers|remit|remits|incur|incurs|bear|bears|(?:is|are) (?:responsible|liable) for|(?:is|are|will be) (?:charged|billed|assessed)|must (?:pay|cover|remit))\s+(?:(?:a|an|the|your|this|that|any)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/;
const RF_SUBJECT_PRE = /\bsubject to\s+(?:(?:a|an|the|this|your|one)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/;
const RF_THERE_PRE = /\bthere(?:'s| is| will be| would be| are)\s+(?:(?:a|an|one|the)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/;
// Who is paid first, or this round: those who paid the fee ("Members who paid the $25 processing fee will be paid this
// week", "Only claimants who have paid the processing fee are in this payment round").
const RF_PAID_PRE = /\b(?:those|claimants?|members?|class members?|people|recipients?|anyone|everyone|participants?|you|individuals?|customers?|persons?|payees?)\s+(?:who|that|which)\s+(?:have\s+|has\s+|had\s+|already\s+|previously\s+|successfully\s+)*(?:paid|covered|settled|sent|cleared|remitted|submitted|prepaid|made)\s+(?:(?:the|their|a|an|your|this|that|its)\s+)?(?:[\w$.,'()-]+\s+){0,3}$|\b(?:current|up to date|paid up|caught up)\s+on\s+(?:(?:the|their|your|a)\s+)?(?:[\w$.,'()-]+\s+){0,3}$|\bif you (?:have |'ve )?(?:already )?(?:paid|covered|settled|sent|cleared|remitted)\s+(?:(?:the|your|a|an|this)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/;
const RF_ROUND = /\b(?:(?:got|received|have gotten) (?:their|the|its) (?:money|checks?|payments?|awards?|funds|refunds?)|last week|yesterday|first|this week|today|tomorrow|next week|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|payment round|this round|next round|(?:this|next|first) batch|already (?:received|been paid|got)|(?:have|has) (?:already )?received|(?:are|is) being paid|will be paid|were paid|was paid|are paid|is paid|get paid|been paid|ships?|shipped|on (?:its|their) way|priority|front of|ahead of|before (?:others|everyone|anyone)|in (?:this|the next|the first) (?:payment|round|batch|distribution|wave)|go first|goes first|paid out)\b/;
// The fee the case is about, or a lawsuit's account of fees ("Customers who paid the processing fee on tickets between
// 2019 and 2021"): not a payment round.
const RF_PAST_DESC = /\b(?:between|during|from \d{4}|since \d{4}|in \d{4}|through \d{4}|class period|eligible|qualif\w*|refund\w*|reimburs\w*|overcharg\w*|alleg\w*|overdraft|late fees?|annual fees?|monthly fees?)\b|\b(?:on|for) (?:(?:each|every|your|the|all|their)\s+)?(?:tickets?|orders?|purchases?|transactions?|withdrawals?|statements?|bills?|accounts?|loans?|subscriptions?|bookings?|rentals?|renewals?|reservations?|policies)\b/;
// The fund's own costs, or what the court is asked to award.
const RF_FUND = /\b(?:has|have|had) agreed to (?:pay|cover|bear|fund)\b|\binto (?:a|the) (?:\w+ )?(?:settlement )?fund\b|\b(?:paid|covered|deducted|taken|come|comes|drawn|withheld|reimbursed|borne|funded|subtracted)\s+(?:\w+\s+){0,2}?(?:from|out of|by)\s+(?:the\s+)?(?:net\s+|gross\s+|common\s+)?(?:settlement\s+)?(?:fund|settlement)\b|\b(?:from|out of) (?:the )?(?:net |gross |common )?settlement fund\b|\bthe (?:net |gross )?(?:settlement )?fund (?:pays|will pay|covers|will cover|bears|will bear)\b|\b(?:defendants?|the company|[a-z]+ (?:inc|llc|corp))\.? (?:will |shall |has agreed to |have agreed to |agreed to |must |is to )?(?:pay|pays|cover|covers|bear|bears)\b|\bpaid (?:separately )?by (?:the )?(?:defendants?|company|settlement fund|fund)\b|\bdeducted\b|\bnet of\b|\bpro rata\b|\b\d+(?:\.\d+)?\s?(?:%|percent)|\bone-(?:third|quarter|fourth)\b|\b(?:ask|asks|asking|asked|request|requests|requesting|apply|applies|applying|move|moves|petition|petitions|seek|seeks|seeking) (?:the court )?(?:for|to (?:approve|award))\b|\b(?:court|judge) (?:will|must|may|shall) (?:approve|decide|award|determine|consider)\b|\b(?:approved|awarded|ordered|set|decided|determined) by the (?:court|judge)\b|\bcourt-(?:approved|awarded|ordered)\b|\bsubject to (?:court|the court's|the court'?s?) approval\b|\bwill not (?:reduce|come out of|be deducted|lower)\b|\bseparately from\b|\bin addition to (?:the|your|any) (?:payments?|benefits?|awards?)\b/;
// A lawyer the reader chooses to hire, a lawsuit of their own: theirs to pay.
const RF_OWN = /\b(?:hire|hired|hiring|retain|retained|retaining|your own (?:lawyer|attorney|counsel|expense)|at your own|represent you|personal (?:lawyer|attorney)|private (?:lawyer|attorney)|sue|suing|lawsuit of your own|own lawsuit|appear (?:at|in)|object\w*)\b/;
// A fee the case is about: one people were charged, one on tickets or orders, one a lawsuit describes.
const RF_CASE = /\b(?:was|were|been|had been|got|get|gets) (?:charged|billed|assessed)\b|\b(?:charged|imposed|assessed|billed|collected) by\b|\b(?:fees?|charges?|costs?)\s+(?:that\s+|which\s+)?(?:you|they|customers?|consumers?|class members|cardholders?|borrowers?|policyholders?|patients?|users?|people)\s+(?:\w+\s+)?(?:paid|incurred|were charged)\b|\b(?:alleg\w*|claims? that|says? that|contends?|accus\w*|unlawful\w*|improper\w*|wrongful\w*|illegal\w*|hidden|junk|undisclosed|overcharg\w*)\b|\b(?:on|for) (?:(?:each|every|your|the|all|their)\s+)?(?:online\s+)?(?:tickets?|orders?|purchases?|transactions?|withdrawals?|statements?|bills?|accounts?|loans?|subscriptions?|bookings?|rentals?|renewals?|reservations?|policies|deliveries)\b/;
// A bank's, an app's or a carrier's own fee for a way of getting paid ("PayPal may charge a fee").
const RF_THIRD = /\b(?:paypal|venmo|zelle|cash ?app|your bank|the bank|banks|card issuers?|issuers?|carriers?|providers?|financial institutions?|the app|apps|wireless|mobile|atm operators?|the atm)\b[^.;]{0,30}?\b(?:may|might|could|can|will|does|do|would|sometimes)?\s*(?:charge|charges|impose|imposes|collect|collects|assess|assesses|deduct|deducts)\b|\b(?:message and data|data rates|standard (?:message|data|text))\b/;
const thirdFeeIn = t => /charg|impos|collect|assess|deduct|rates/.test(t) && RF_THIRD.test(t);
const RF_LABEL_POST = new RegExp(String.raw`^\s*(?:amount\s*)?[:=-]\s*${RF_AMT}\s*(?:\([^()]{0,40}\))?\s*\.?\s*$`);
// A host, then a character no address holds, then another host with an ending ("site.comاother.net").
const GLUED_HOSTS = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s/@]*@)?((?:[a-z0-9-]+\.)+[a-z]{2,24})(?::\d+)?[^a-z0-9.:\/?#\s\\-][^a-z0-9]*?((?:[a-z0-9-]+\.)+[a-z]{2,24})(?![a-z0-9-])/i;
// The link's own sentence offers it as where to file ("File your claim here:", "Claim at", "to file").
const LINK_FILE_ACT = /\b(?:file|submit|complete|finish|start|make)\s+(?:(?:your|a|the)\s+)?claims?\b|\bclaim\s+(?:here|now|online|at|through|via|your|the)\b|\bto (?:file|claim|get paid|be paid)\b|\b(?:file|filing|claim) (?:here|link|portal|page|form)\b/;
// The link's own sentence offers it as where to get paid, to verify or to give bank details.
const LINK_MONEY_ACT = /\b(?:receive|claim|collect|release|unlock|get|redeem|activate|speed up)\s+(?:your\s+|the\s+)?(?:\$[\d,.]+\s+)?(?:payments?|payouts?|money|funds|checks?|awards?|refunds?|compensation|deposits?|cash)\b|\bverif\w*|\bconfirm (?:your|the) (?:identity|payment|details|bank|account|claim)\b|\bbank (?:details|account|info\w*|login)\b|\bpay (?:the|a|your|\$)|\b(?:payment|payout) (?:portal|page|center|centre|link|form|release|verification)\b/;
// The reader's own payment moved to the reader's own account ("if you transfer your payment to your bank").
const OWN_MONEY_MOVE = /^\s*(?:your|the)\s+(?:(?:settlement|digital|electronic)\s+)?(?:payment|award|money|funds|check|refund|balance)\s+(?:to|into)\s+(?:your|a)\s+(?:own\s+)?(?:bank|account|checking|savings|debit card)\b/;
// (G11) A fee that names the case ("your ATM fees claim", "the Overdraft Fees Settlement", "the late fee class action"):
// the subject of a lawsuit, not a fee to pay, unless the sentence puts an amount or someone to pay on it.
const FEE_SUBJECT_POST = /^(?:\s*\)|[\s-]*(?:and \w+ fees?\s+)?)(?:refunds?\s+)?(?:class actions?|settlements?|lawsuits?|litigation|cases?|claims?|class|suits?|refunds?|matters?|actions?|mdl|program)\b/;
const feeSubject = (sentence, j) => FEE_SUBJECT_POST.test(sentence.slice(j, j + 40)) && !/\$\s?\d|\d\s?(?:dollars|usd)\b|\bpayable\b|\b(?:pay|paid|send|sent|remit\w*|wire|transfer)\b[^.;]{0,30}\bto\b|\b(?:is|are|will be|must be)\s+(?:due|owed|required)\b/.test(sentence);
// (G10) A fee named inside what a document shows or is for ("proof of the late fees you were charged", "documents
// showing what you paid in rent and late fees"): the document is what's asked for. Never with an amount or a fee only
// scams charge.
const FEE_DOC_PRE = /\b(?:documents?|documentation|proof|receipts?|records?|statements?|invoices?|copies|copy|evidence|bills?|paperwork)\s+(?:of|for|showing|that shows?|which shows?|listing|reflecting|about|proving)\b(?:[^.;$]|\.(?=\d)){0,80}$/;
const feeDocumented = (pre, m0) => FEE_DOC_PRE.test(pre) && !/\$\s?\d|\b(?:release|activation|unlock\w*|clearance|processing|courier|handling|verification|escrow|transfer|delivery|shipping)\b/.test(pre.slice(-60) + " " + m0);
function readerFees(sentence, rs, warnAt) {
  const out = [];
  if (!/\b(?:fee|charge|cost|expense)/.test(sentence)) return out;
  // A question about the past asks for nothing ("Did you pay a fee to withdraw cash?").
  if ((/\?\s*$/.test(sentence) && /^\W*(?:did|does|do|were|was|have|had|are|is)\b/.test(sentence)) || /^\W*(?:did|have|had|were|was)\s+you\b/.test(sentence)) return out;
  const { cl, clauseAt, state } = rs;
  for (const m of sentence.matchAll(RF_NOUN)) {
    const i = m.index, j = i + m[0].length;
    // The fee's own sentence part: up to a full stop, a ";" or a "?" each way.
    let pre = sentence.slice(Math.max(0, i - 120), i), post = sentence.slice(j, j + 120);
    pre = pre.slice(Math.max(pre.lastIndexOf(";"), pre.lastIndexOf(". "), pre.lastIndexOf("? "), pre.lastIndexOf("! ")) + 1);
    const pe = post.search(/[;?!]|\.(?:\s|$)/);
    if (pe >= 0) post = post.slice(0, pe);
    // "charge" as a verb or "in charge of", "cost" as a verb ("it costs nothing"): not a fee.
    if (/^charges?$/.test(m[0]) && /^\s+(?:of|you|claimants?|members?|the reader|us)\b/.test(post) && !/\b(?:a|an|the|this|your)\s+(?:[\w$.,-]+\s+){0,3}$/.test(pre)) continue;
    if (/^costs?$/.test(m[0]) && /^\s+(?:nothing|you nothing|no money|anything|money|\$)/.test(post)) continue;
    // The lawyers' fee request, petition or motion is a court filing ("Objections to the fee request are due March 2").
    if (/^fees?$/.test(m[0]) && /^\s+(?:requests?|petitions?|motions?|applications?|awards?)\b/.test(post) && !/\$\s?\d|\d\s?(?:dollars|usd)\b/.test(post.slice(0, 40))) continue;
    const st = state(i);
    // ("We did not receive the administration fee": the negation is what makes it owed.)
    if ((st === "negated" && !(/receiv|got|collect/.test(pre) && RF_WAIT_PRE.test(pre))) || warnAt(i)) continue;
    // (Each marker is read only where a word it needs is: a first paste compiles only the patterns it can match.)
    const amt = /\$|\d\s?(?:dollars|usd|bucks)/.test(pre.slice(-40) + post.slice(0, 30)) ? RF_AMT_RE.exec(pre.slice(-40) + m[0] + post.slice(0, 30)) : null;
    const small = !!amt && Number(amt[0].replace(/[^\d.]/g, "")) < 1000;
    let owed = false;
    const claimy = /claim|member|recipient|participant|payee|household|person|people|payment|payout|check|award|submission|applica|filer|winner/;
    // A fee as a label with its amount, and nothing else ("Administrative fee: $19.99", "Service charge - $25").
    const label = /[:=-]\s*\$/.test(post) && /^\s*(?:[a-z][\w'-]*\s+){0,2}$/.test(pre) && RF_LABEL_POST.test(post) &&
      Number((RF_AMT_RE.exec(post) || ["0"])[0].replace(/[^\d.]/g, "")) < 1000;
    let hit = label || (claimy.test(post) && /\b(?:for|on|to|with|from|of|per|against|by|in)\s+(?:(?:each|every|all|any|your|the|per|a)\s+)?(?:valid |approved |submitted |filed |individual |single |eligible |settlement )?(?:(?:settlement )?class )?(?:claim|member|recipient|participant|payee|household|person|people|payment|payout|check|award|submission|applica|filer|winner)/.test(post.slice(0, 90)) && RF_PER.test(post)) ||
      (claimy.test(pre) && /carr|incur|bear|requir|includ|has|have|owe|pays|cover|subject|charged|assessed|billed|must|will/.test(pre) && RF_PER_PRE.test(pre)) ||
      (owed = /due|payable|owe|outstanding|unpaid|overdue|required|needed|mandatory|necessary|must|has to|have to|need|is to|are to|appl/.test(post) && RF_DUE_POST.test(post)) ||
      (owed = /due|payable|owe|outstanding|unpaid|overdue|required|mandatory|pending|awaiting|hold|held|frozen|open|unsettled|unresolved|remaining/.test(pre) && RF_DUE_PRE.test(pre)) ||
      (/after|once|when|until|unless|before|upon|only|provided/.test(pre) && /paid|received|clear|settled|covered|remitted|processed|submitted|collected|confirmed|made|arriv|is in/.test(post) && RF_COND_PRE.test(pre) && RF_COND_POST.test(post)) ||
      (/you|claimant|member|recipient|winner|payee/.test(pre) && RF_READER_PRE.test(pre) && !/\b(?:did|do|does|have|had|were|was)\s+(?:you|claimants?|class members?|members)\s+(?:ever\s+|also\s+)?\w+\s+(?:(?:a|an|the|your|this|that|any)\s+)?(?:[\w$.,'()-]+\s+){0,3}$/.test(pre)) ||
      (pre.includes("subject to") && RF_SUBJECT_PRE.test(pre) && (!!amt || /\b(?:payable|now|today|immediately|upfront|in advance)\b/.test(post))) ||
      (small && pre.includes("there") && RF_THERE_PRE.test(pre)) ||
      // Owed, as a state: "The settlement fee of $19.99 has not been paid", "Your administration cost balance is $15",
      // "Court costs of $45 are the claimant's responsibility", "the attorney's fee is not received this week".
      (owed = /paid|pay|receiv|settl|cover|clear|remit|collect|made|remain|still|yet|balance|amount|arrears|responsib/.test(post) && RF_UNPAID_POST.test(post) &&
        (!!amt || /\b(?:your|ur|this|the claimant'?s?)\s+(?:[\w'-]+\s+){0,2}$/.test(pre) || RF_THREAT.test(sentence) || !/\b(?:not|n't)\b/.test(post.slice(0, 60)))) ||
      // "Your share of the administrative fee is $24", "We are still waiting on your attorneys' fees of $48.50".
      (owed = (/share|portion|part|piece|contribution/.test(pre) && RF_SHARE_PRE.test(pre) && (!!amt || /\b(?:due|owed|payable|outstanding)\b/.test(post))) ||
        (/wait|yet to|receiv|got|collect/.test(pre) && RF_WAIT_PRE.test(pre) && (!!amt || /\b(?:your|ur)\b/.test(pre)))) ||
      // "Only the court fee of $29 remains", "Costs of notice are borne by claimants; your share is $9".
      (owed = small && /remain|left|to pay|to be paid|still owe/.test(post) && RF_LEFT_POST.test(post)) ||
      (owed = /share|portion|part|cut|contribution/.test(sentence) && /shar|split|divid|borne|bear|apportion|allocat|spread/.test(sentence) && RF_SPLIT.test(sentence) && RF_SHARE_IS.test(sentence));
    let verbAt = -1;
    if (!hit && /pay|remit|settl|includ|enclos|attach|submit|send|cover|wir|transfer|mail|clear|forward|deposit|bring|care of|handle/.test(pre)) {
      const v = RF_VERB_PRE.exec(pre);
      if (v) {
        verbAt = i - pre.length + v.index;
        const c = cl[clauseAt(verbAt)], cpre = sentence.slice(c.start, verbAt);
        // Aimed at the reader: an instruction (at the clause's start, after "please" or a reader as subject), or
        // what the reader is told to do with something ("call ... to pay the fee").
        hit = st === "demand" || st === "threat" || toReader(cpre, v[1], rs.beforeOf ? rs.beforeOf(c) : "") || /^\s*(?:(?:please|kindly|simply|just|now|then|also|first|immediately|today|so)\s+)*$/.test(cpre) ||
          /\b(?:please|kindly|you (?:must|need to|should|have to|will need to)|be sure to|make sure (?:to|you)|remember to|don't forget to|do not forget to)\b/.test(cpre) ||
          /\b(?:call|ring|text|dial|phone|contact|visit|go to|log in|sign in|reply|click|tap|scan|use)\b[^.;]{0,60}\bto\s+$/.test(cpre);
        // "Did you pay a fee to ...?", "Between 2007 and 2026, did you pay a fee": who's in, asked as a question.
        if (/\b(?:did|do|does|have|had|were|was)\s+you\s+(?:ever\s+|also\s+)?$/.test(cpre)) hit = false;
      }
    }
    let round = false;
    if (!hit && /paid|covered|settled|sent|cleared|remitted|submitted|made|current|up to date|caught up/.test(pre) && RF_PAID_PRE.test(pre) && RF_ROUND.test(sentence) && !RF_PAST_DESC.test(sentence)) hit = round = true;
    if (!hit) continue;
    // (G10, G11) A document about a fee, or a fee that names the case (read only for a fee that would count).
    if (feeDocumented(pre, m[0]) || feeSubject(sentence, j)) continue;
    // What makes it someone else's (the fund's, a lawyer the reader hires, a bank's, the case's own fee).
    const near = sentence.slice(Math.max(0, i - 160), j + 160);
    if (!round && ((RF_FUND.test(near) && !SENT_FIRST.test(sentence)) || thirdFeeIn(near) || (!owed && RF_CASE.test(near)) || (/\b(?:lawyers?|attorneys?|counsel|legal)\b/.test(near) && RF_OWN.test(sentence)))) continue;
    out.push(verbAt >= 0 ? verbAt : i);
    break;
  }
  return out;
}
// "Card fees may apply", "a fee may apply if you choose a paper check": what the payment options cost, with no amount.
const APPLY_DESC =/\b(?:cards?|payment (?:options?|methods?|types?)|paper checks?|checks? by mail|inactivity|dormancy|(?:if|when|should) you (?:choose|select|elect|pick|opt)|you choose|standard (?:message|data|text)|message and data|data rates|carrier|your (?:bank|card issuer|carrier|provider|financial institution)|by (?:paypal|venmo|zelle|cash ?app))\b/;
const applyDescribed = sentence => /\bappl(?:y|ies)\b/.test(sentence) && APPLY_DESC.test(sentence) && !/\$\s?\d|\d\s?(?:dollars|usd)\b/.test(sentence);
// What's sent: "send $5", "send the fee", "mail a check for $25" send money; "send records if you claim $8,000" and "send
// copies of receipts for any loss over $100" send documents, and the amount is a claim threshold.
const DOC_OBJ = /^\s*(?:(?:us|me|them|in|back|along|your|the|a|an|any|all|both|clear|legible|completed?|signed|original|supporting|valid|written|required|following|these|those|this|that|such|other|additional|relevant|copies of|a copy of|copy of|photocopies of|proof of|our|his|her|their)\s+)*(?:(?:bank|card|credit card|debit card|billing|account|phone|utility|medical|pharmacy|insurance|tax|purchase|rental|lease|payment|repair|order|store|transaction|loan)\s+)?(?:cancell?ed checks?|histor(?:y|ies)|ledgers?|records?|receipts?|documents?|documentation|proofs?|cop(?:y|ies)|statements?|invoices?|bills?|forms?|claim ?forms?|claims?|evidence|information|info|details|photos?|pictures?|letters?|objections?|requests?|exclusions?|notices?|signatures?|affidavits?|declarations?|w-?9s?|paperwork|materials|explanations?|questions?|correspondence|comments?|responses?|answers?|ballots?|elections?)\b/;
const DOC_PLUS_MONEY = needy(/\b(?:with|along with|together with|plus|and|including|\+)\s+(?:a |an |the |your |our )?(?:\$\s?\d|\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd)\b|(?:\w+\s+)?(?:fees?|payments?(?! (?:information|info|details|method|choice|option|preference|address))|checks? for|money orders?|cash|gift ?cards?|deposit)\b)/);
const stripThresholds = t => t.replace(/\b(?:claim(?:s|ing)?|over|more than|at least|exceed\w*|above|in excess of|up to|loss(?:es)?|spent|worth|under|less than|below)\s+(?:of\s+|about\s+|approximately\s+)?(?:\$\s?[\d,.]+|\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd))(?:\s+or (?:more|less))?/g, " ");
// "Pay now.", "Pay at the settlement office": paying, with nothing that says what for.
const BARE_PAY = /^\s*(?:now|today|here|online|immediately|asap|below|above|at (?:the|our|this|any)|by (?:card|phone|check|credit|debit|cash)|with (?:a |your )?(?:card|credit|debit|cash)|up|what you owe|the (?:remaining|rest|balance|difference)|your (?:balance|share|portion|part|dues))\b|^\s*[.!]?\s*$/;
// "You may need to pay taxes on the payment": tax the reader owes the IRS, which notices mention. Not with an amount, a
// payment method or a "before release".
const TAX_DESC = /^\s*(?:any\s+|the\s+|your\s+|applicable\s+|income\s+|federal\s+|state\s+|local\s+)*tax(?:es)?\b/;
const TAX_NOW = /\$\s?\d|\d\s?(?:dollars|usd)\b|\b(?:before|now|today|immediately|asap|via|first|upfront|up front|in advance|to (?:us|receive|release|unlock|get|claim|collect)|by (?:zelle|venmo|paypal|card|gift|wire|cash ?app))\b/;
const FEE_MENTION = /\b(?:fees?|charges?|costs?)\b|\bpay (?:anything|any money|money)\b/g;
const FEE_DESC = /\b(?:paid|charged|charges|charging|retained|collected|incurred|imposed|assessed|deducted|included|includes|including|added|refund\w*|reimburs\w*|overcharg\w*|surcharge\w*|you were|this case is about|caused|spent|lost|losses|out-of-pocket|did you (?:pay|get)|were part of|separate settlement|(?:on|to|for|per) (?:(?:your|each|the|every|all|any)\s+)?(?:online\s+)?(?:tickets?|orders?|bills?|purchases?|statements?|transactions?|withdrawals?|subscriptions?|renewals?))\b/;

/* The net under everything (default-deny): no green verdict for a sentence that tells the reader to do something with
   something sensitive, however it's worded. */
// Something aimed at the reader: a request verb (checked with toReader), or an obligation word.
const GATE_VERB = /\b(?:venmo|zelle|paypal|cash ?app|reply|replying|respond|responding|answer|revert|write back|text|texting|call|calling|ring|dial|dm|message|ping|contact|reach out|drop us|shoot us|get in touch|send|sending|forward|transfer|wire|pay|paying|prepay|remit|reimburse|cover|settle|clear|buy|purchase|load|give|provide|share|enter|input|type|submit|upload|confirm|verify|validate|tell|read|supply|furnish|include|attach|e-?mail)\b/g;
const GATE_OBLIG = /\bwith (?:your|the) \S+(?: \S+)? (?:ready|handy|nearby|available)\b|\b(?:must|need|needs|needed|require|requires|required|requirements?|has to|have to|is due|are due|due (?:now|today|before|immediately|upon)|mandatory|necessary|responsib\w*|owes?|owing|charges)\b|\b(?:have|keep)\b(?:\s+\S+){0,5}?\s+(?:ready|handy|nearby|available|open|on hand|with you|at hand)\b/g;
// Paying is about money whatever follows it ("Pay it today", "Prepay the courier").
const GATE_PAY = /^(?:pay|paying|prepay|remit|reimburse|wire|transfer)$/;
// Something sensitive: money (an amount, a fee, a balance), an account, a card, a code or login, a wallet, a gift card, an ID.
const GATE_NOUN = new RegExp([String.raw`\$\s?\d[\d,]*(?:\.\d{1,2})?`, String.raw`[€£¥₹]\s?\d[\d,]*`, String.raw`\b\d+(?:\.\d+)?\s?(?:%|percent\b)`,
  String.raw`(?<![\d,])\d[\d,]*(?:\.\d\d)?\s?(?:dollars|usd|bucks|cents?|euros?|pounds|gbp|eur)\b`, WORD_AMOUNT,
  String.raw`\b(?:fees?|charges?|costs?|postage|shipping|courier|levy|levies|surcharges?|invoices?|balance|escrow|bond|premium|dues|deposit|tips?|donations?|contributions?|money orders?|(?:stamp |customs |transfer )?dut(?:y|ies))\b`,
  String.raw`\b(?:account|acct|routing|iban|sort code)\b`, String.raw`\bcards?\b`,
  String.raw`\b(?:codes?|pins?|passcodes?|passwords?|log-?ins?|credentials|user ?names?|user ids?|apple id)\b`,
  String.raw`\b(?:seeds?|wallets?|crypto\w*|bitcoin|btc|usdt|usdc|ethereum)\b`, String.raw`\bgift\b`,
  String.raw`\b(?:identity|ssn|social security|licen[cs]e|passport|date of birth|dob|birthday|maiden name|selfie|first pet|online banking|bank(?:ing)? (?:app|login|log-in|details|info\w*|particulars))\b|\bss ?#|\bs\.s\.n\b|\byour sin\b`,
  String.raw`\bsocial\b(?!\s+(?:media|networks?|platforms?|services?|workers?|life|circles?|security))`, String.raw`\b(?:money|cash|funds?)\b`].join("|"), "g");
// An amount that's a payout, a threshold, a loss or a fund, not a cost.
const GATE_AMT_DESC = /\b(?:you (?:may|could|might|will|would|can) (?:get|receive|be (?:paid|eligible|entitled|sent|issued))|(?:may|could|might|will|would|can|shall) (?:also |each )?(?:get|receive|be paid)|(?:get|receive|recover|claim)s? (?:up to|about|around|approximately|roughly|an estimated|a share|a pro rata|a payment|a cash|cash|money|back|a one-time)|up[- ]to|estimated?|expected|approximately|fund|per (?:class member|claimant|person|claim|household|account|vehicle|device|ticket|order|year|month|day|week|hour|unit|item)|(?:for|on|to|per) (?:each|every)|paid (?:you|to you|to class members|out)|you paid|(?:were|was|been) charged|refund\w*|reimburs\w*|compensat\w*|loss(?:es)?|out-of-pocket|documented|spent|purchased|bought|purchase price|more than|over|at least|or more|less than|under|exceed\w*|in excess of|above|below|threshold|if you claim|attorneys?'?|counsel|service awards?|incentive awards?|settlement amount|agreed to pay|has agreed|w-?9|1099|taxable|you are owed|owed to you|due to you|cash (?:payments?|option)|options?|award of|worth|value|(?:your|a|the) share|share of|receive your|get your)\b/;
// Where a genuine notice says an account, card, code or ID goes: the claim form, the official site, a W-9, or what's
// printed on the notice itself. Not when it's sent to someone ("reply", "call", "give it to our agent").
const GATE_FORM = needy(/\bclaim ?forms?\b|\b(?:when|once|as soon as|before) you file\b|\b(?:on|at|into|in|to) (?:the |your |our )?(?:official )?(?:settlement |claim |claims )?(?:website|web site|site|portal)\b|\b(?:to|and|then|you can|you may) file\b|\bfil(?:e|ing) (?:a |your )?(?:claim|online)\b|\bw-?9\b|\btax form\b|\b(?:printed|shown|listed|found|included|from|in|on|with) (?:the|your|this|their) (?:settlement )?(?:postcard|notice|e-?mail notice|letter)\b|\b(?:above|below)\b/);
const GATE_CHANNEL = /\b(?:reply|respond|answer|revert|write back|text|call|ring|dm|message|ping|whats ?app|telegram|give(?! up)|tell|read|share|forward|over the phone|by phone|send (?:it |them |this |that )?(?:to )?(?:us|me|back)|e-?mail (?:us|me|it|them|back))\b/;
// Getting the money as the purpose of a call or a reply ("to receive your check", "to release your award"); a paper claim
// form isn't money.
const MONEY_PURPOSE = needy(/\bto (?:receive|get|claim|collect|release|unlock|activate|redeem|speed up|process)\s+(?:your |the |a |an |this )?(?:\w+\s+)?(?:payments?|payouts?|money|funds|checks?|cash|awards?|refunds?|deposits?)\b/);
// Claiming back a loss: the costs are the person's own, shown with receipts or records.
const LOSS_CTX = /\b(?:loss(?:es)?|receipts?|invoices?|reimburs\w*|documentation|documents|proof|records|you (?:can|may) claim|claim (?:for )?(?:[\w-]+ ){0,3}(?:costs|expenses|losses)|out-of-pocket)\b/;
const PAYOUT_CTX = /\b(?:paypal|venmo|zelle|mailed check|paper check|virtual (?:prepaid )?card|payment (?:method|option|choice)s?|to be paid|get paid by|receive (?:your )?payment)\b/;
// Sensitive-looking words a genuine notice uses for something else.
const GATE_NOT = /\b(?:zip|postal|area|source|penal|civil|tax|bar|discount)\s+codes?\b|\b(?:claimant|claim|notice|unique|class member|member)\s+(?:id\s+|identification\s+)?codes?\b|\bactivate (?:your|the) (?:\w+ )?codes?\b|\bin charge\b|\bgive up\b|\bcode of conduct\b|\bidentity (?:theft|restoration|protection|monitoring|fraud|insurance)\b|\b(?:cash (?:payments?|awards?|benefits?|compensation|or|your)|(?:net )?settlement funds?|the fund|common fund|qualified settlement fund)\b|\b(?:virtual|prepaid|digital|reloadable|physical) (?:prepaid )?(?:mastercard|visa|debit )?cards?\b|\b(?:credit monitoring|activation codes?)\b|\bpay attention\b|\b(?:service|late|atm|overdraft|bank|ticket|processing|inactivity|card) fees? (?:you|that you|which you|were|was)\b/g;
/* Negation: "we will never ask for your password" is a good sign, "your payment will not be released without the $25
   fee" is a demand. A negation counts when it governs a request verb ("never ask", "do not pay") or the thing itself
   ("no fee") within three words; "not ... without", "unless" and "until" make a demand. */
const NEG_RE = /\b(?:never|not|no(?! (?:later|sooner|more than|less than|longer))|nothing|nobody|no one|none|neither|nor|don't|dont|do not|doesn't|does not|didn't|did not|won't|will not|wouldn't|would not|cannot|can't|can not|shouldn't|should not|isn't|is not|aren't|are not|without)\b/g;
const NEG_NO_WITHOUT = /\b(?:never|not|nobody|no one|neither|nor|don't|do not|doesn't|does not|won't|will not|wouldn't|would not|cannot|can't|can not|isn't|is not|aren't|are not)\b/;
const GOV_FILLER = new Set("be been being ever even to you we us they them anyone anybody the a an any your our their for of from by will would can could may might must should shall have has had also at all again directly personally ever i".split(" "));
const ASK_WORD = /^(?:ask|asks|asked|asking|request|requests|requested|requesting|require|requires|required|requiring|need|needs|needed|charge|charges|charged|charging|cost|costs|pay|pays|paying|paid|send|sends|sending|sent|call|calls|calling|text|texts|texting|email|emails|e-mail|emailing|contact|contacts|contacting|give|gives|giving|provide|provides|providing|share|shares|sharing|enter|entering|reply|replying|respond|demand|demands|collect|collects|wire|transfer|deposit|buy|purchase|confirm|confirming|verify|verifying|submit|disclose|reveal|tell|sell|solicit|owe|use|post|upload|click|tap|open|visit|log|sign|request)$/;
// "We never ask for your password, so confirm your date of birth here": a later part that asks for something itself
// isn't covered by an earlier "never".
const REQUEST_VERB = /\b(pay|send|call|text|give|provide|enter|confirm|verify|submit|reply|buy|purchase|wire|click|tap|visit|go to|update|share|upload|deposit|transfer|load|email|mail|fill)\b/;
// "Don't forget to pay", "do not hesitate to send", "you won't regret paying": a negation that urges the reader on.
const URGES = /^\s*(?:\w+\s+)?(?:forget|fail|hesitate|delay|wait|miss|neglect|regret|be late|ignore|put off|lose)\b/;
// "Nothing in this notice asks you to...", "No one from the settlement will call": where the negation is, not more words.
const NEG_WHERE = /^\s*(?:in|from|about|on|at|with) (?:this|the|our|that|any) (?:\w+ ){0,2}?(?:notice|letter|e-?mail|message|website|site|settlement|form|administrator|court|office|team)\b/;
const negWhere = t => (may(NEG_WHERE, t) ? t.replace(NEG_WHERE, " ") : t);
function governs(gap) {
  if (may(NEG_WHERE, gap)) gap = gap.replace(NEG_WHERE, " ");
  if (URGES.test(gap)) return false;
  let n = 0;
  for (const w of gap.replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean)) {
    if (GOV_FILLER.has(w)) continue;
    if (ASK_WORD.test(w)) return true;
    if (++n >= 3) return false;
  }
  return true;
}
// "never ask", "do not share": a clause whose negation covers a request, so a list after a comma stays covered.
function negatesRequest(clause) {
  const tail = clause.slice(-600);
  for (const m of tail.matchAll(NEG_RE)) {
    if (m[0] === "without" || URGES.test(tail.slice(m.index + m[0].length, m.index + m[0].length + 40))) continue;
    const rest = negWhere(tail.slice(m.index + m[0].length, m.index + m[0].length + 120)).replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean);
    let n = 0;
    for (const w of rest) { if (GOV_FILLER.has(w)) continue; if (ASK_WORD.test(w)) return true; if (++n >= 3) break; }
  }
  return false;
}
// Letters from other alphabets that look like English ones ("Рay the rеlеase fее" with Cyrillic Р and е): read as the
// letters they imitate, so a request can't hide behind them. (analyzeMessage calls the trick out.) Greek, Cyrillic,
// Armenian, Cherokee and Lisu letters, small capitals ("ᴘᴀʏ"), IPA and other Latin letters ("ı", "ɑ", "ɡ", "ꜱ") and
// letters with a stroke ("ł", "ø", "đ"). Read after fold(), so lower case: a capital Cherokee "Ꮪ" (S) is read as its
// lower-case form, "ꮪ".
const CONFUSABLE = (() => {
  // A letter listed is read as written; a capital's lower-case form, unless it's listed itself ("ν" is v, though "Ν" is N).
  const m = {}, lower = {};
  const add = (to, chars) => { for (const c of chars) { if (!(c in m)) m[c] = to; const lo = c.toLowerCase(); if (lo.length === 1 && !(lo in lower)) lower[lo] = to; } };
  // Greek and Cyrillic.
  add("a", "\u0430\u03b1\u0391\u0410"); add("b", "\u0432\u0412\u03b2\u0392\u044c"); add("c", "\u0441\u0421\u03f2\u03f9\u04ab\u0481"); add("d", "\u0501");
  add("e", "\u0435\u0415\u0451\u03b5\u0395\u0454"); add("f", "\u0493"); add("g", "\u050d"); add("h", "\u04bb\u043d\u041d\u0397\u04ba"); add("i", "\u0456\u0457\u0406\u03b9\u0399\u04c0");
  add("j", "\u0458\u0408\u03f3"); add("k", "\u043a\u041a\u03ba\u039a\u049b\u04c4\u04a1"); add("l", "\u04cf"); add("m", "\u043c\u041c\u039c"); add("n", "\u043f\u03b7\u039d");
  add("o", "\u043e\u041e\u03bf\u039f\u03c3\u0473"); add("p", "\u0440\u0420\u03c1\u03a1\u048f"); add("q", "\u051b"); add("r", "\u0433"); add("s", "\u0455\u0405");
  add("t", "\u0442\u0422\u03c4\u03a4"); add("u", "\u03c5"); add("v", "\u03bd\u0475\u0474"); add("w", "\u051d\u03c9\u0448\u0461"); add("x", "\u0445\u0425\u03c7\u03a7");
  add("y", "\u0443\u0423\u04af\u04b1\u03b3\u03a5"); add("z", "\u0396");
  // Armenian ("օ", "ո", "ս", "հ"; a capital "Տ" is lower-cased to "տ").
  add("o", "\u0585\u0555"); add("n", "\u0578\u0548\u057c\u0580"); add("u", "\u057d\u054d"); add("h", "\u0570"); add("g", "\u0581"); add("q", "\u0563\u0566"); add("j", "\u0575");
  add("w", "\u0561"); add("s", "\u054f\u057f"); add("l", "\u053c\u056c");
  // Cherokee capitals (and their lower-case forms).
  add("a", "\u13aa"); add("b", "\u13f4\u13fc"); add("c", "\u13df"); add("d", "\u13a0"); add("e", "\u13ac"); add("g", "\u13c0"); add("h", "\u13bb"); add("j", "\u13ab");
  add("k", "\u13e6"); add("l", "\u13de"); add("m", "\u13b7"); add("p", "\u13e2"); add("r", "\u13a1\u13d2"); add("s", "\u13da\u13d5"); add("t", "\u13a2"); add("v", "\u13d9");
  add("w", "\u13b3\u13d4"); add("y", "\u13a9"); add("z", "\u13c3");
  // Lisu.
  add("a", "\ua4ee"); add("b", "\ua4d0"); add("c", "\ua4da"); add("d", "\ua4d3"); add("e", "\ua4f0"); add("f", "\ua4dd"); add("g", "\ua4d6"); add("h", "\ua4e7"); add("i", "\ua4f2");
  add("j", "\ua4d9"); add("k", "\ua4d7"); add("l", "\ua4e1"); add("m", "\ua4df"); add("n", "\ua4e0"); add("o", "\ua4f3"); add("p", "\ua4d1"); add("r", "\ua4e3"); add("s", "\ua4e2");
  add("t", "\ua4d4"); add("u", "\ua4f4"); add("v", "\ua4e6"); add("w", "\ua4ea"); add("x", "\ua4eb"); add("y", "\ua4ec"); add("z", "\ua4dc");
  // Small capitals, IPA and other Latin letters, and letters with a stroke or a hook.
  add("a", "\u1d00\u0251\u0250\u2c65"); add("ae", "\u00e6"); add("oe", "\u0153"); add("ss", "\u00df"); add("u", "\u03bc"); add("b", "\u0299\u0180\u0253\u1d03"); add("c", "\u1d04\u023c\u0188\u0255"); add("d", "\u1d05\u0111\u0257\u0256\u00f0\u018c");
  add("e", "\u1d07\u025b\u0247\u0258\u1d08"); add("f", "\ua730\u0192"); add("g", "\u0262\u0261\u01e5\u0260"); add("h", "\u029c\u0127\u0266\u0267"); add("i", "\u026a\u0131\u0269\u0268\u1d09");
  add("j", "\u1d0a\u0237\u0249\u029d"); add("k", "\u1d0b\u0138\u0199\ua741"); add("l", "\u029f\u0142\u019a\u026b\u026c\u026d\u0140"); add("m", "\u1d0d\u0271"); add("n", "\u0274\u014b\u0272\u0273\u019e");
  add("o", "\u1d0f\u00f8\u0275\u1d11\u0254"); add("p", "\u1d18\u01a5\u00fe\u01bf\ua751"); add("q", "\ua7af\u02a0\u024b"); add("r", "\u0280\u024d\u027d\u027e\u1d19");
  add("s", "\ua731\u0282\u023f"); add("t", "\u1d1b\u0167\u01ad\u0288\u2c66"); add("u", "\u1d1c\u0289\u1d1d"); add("v", "\u1d20\u028b"); add("w", "\u1d21"); add("y", "\u028f\u024f\u01b4");
  add("z", "\u1d22\u01b6\u0290\u0225\u0240");
  for (const c of Object.keys(lower)) if (!(c in m)) m[c] = lower[c];
  return m;
})();
// (One pattern of the listed letters, so a long text in another alphabet isn't read a character at a time.)
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLE).map(c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}]`, "g");
const unconfuse = t => (/[^\x00-\x7f]/.test(t) ? t.replace(CONFUSABLE_RE, c => CONFUSABLE[c]) : t);
// The checker reads this much of a message; analyzeMessage says when there was more.
const MAX_TEXT = 60000;
// And at most this many sentences and links, so the time a message takes has a ceiling whatever it holds (a letter has a
// few dozen of each). A message with more says so and never gets the green verdict.
const MAX_SENTENCES = 1500, MAX_LINKS = 300;
// Sentences, and the clauses inside them. "No." before a number ("Claim No. 88213", "Notice ID no 88213") is
// "number", not "no", and long dashes split clauses ("Don't wait - pay the fee").
// A web address followed by a capitalised word ends a sentence too ("...settlement.com/ Pay the fee"), as if it had a dot.
// It's read a word at a time: one pattern over the whole text went back through every "www." in a long word (seconds).
function breakAfterAddresses(t) {
  if (!/https?:\/\/|www\./.test(t)) return t;
  const parts = t.split(/(\s+)/);
  for (let i = 1; i < parts.length - 1; i += 2) {
    if (!/^[ \t]+$/.test(parts[i]) || !/^[A-Z]/.test(parts[i + 1])) continue;
    const w = parts[i - 1], seg = w.slice(Math.max(w.lastIndexOf("<"), w.lastIndexOf(">")) + 1);
    if (/(?:https?:\/\/|www\.)./.test(seg)) parts[i] = "\n";
  }
  return parts.join("");
}
// Long dashes become " - " with the spaces around them, piece by piece (a pattern with "\s*" on each side went back
// through every run of spaces).
const dashes = t => (/[—–―]/.test(t) ? t.split(/[—–―]/).map((x, i, a) => { if (i) x = x.trimStart(); if (i < a.length - 1) x = x.trimEnd(); return x; }).join(" - ") : t);
// Each analysis reads the same text more than once: the last few readings are kept. And a text that compatibility
// characters make many times longer once read ("ﷺ" is 18 letters) is read only as far as twice MAX_TEXT of it goes
// (analyzeMessage cuts such a text first, and says so).
const sentMemo = [];
function sentencesOf(text) {
  const key = String(text == null ? "" : text);
  for (const [k, v] of sentMemo) if (k === key) return v;
  const out = sentencesOf0(key);
  sentMemo.unshift([key, out]); if (sentMemo.length > 4) sentMemo.pop();
  return out;
}
/* (G9) Text wrapped at a fixed width (a letter, a PDF) breaks lines inside sentences. Read once, before anything else
   reads the message, so every reading of it (the links, the requests, the gate) sees the same sentences. */
function joinWrapped(text0) {
  // (A line that ends without a full stop carries on into a next line that starts in lower case; one that ends in a word
  // that can't end a sentence ("the", "your", "by") carries on into a next line that starts with a letter or "(", unless
  // that line is a label ("Claim ID: ...") or a heading in capitals; across one blank line too; and a phone number broken
  // after its area code is one, as is an amount on the line after its label or its words: "Estimated award:" / "$18". A
  // short line in lower case with no punctuation, as in a list of keywords, carries nothing on, and nothing runs into a
  // header line ("to me, x@gmail.com", "cc: ...").)
  const text1 = /[a-z,(\d:][ \t]*\n/.test(text0) ? text0
    .replace(/(\b(?:the|a|an|of|to|and|or|your|our|their|at|in|on|for|with|by|from|via|is|are|was|were|be|will|can|may|must|should|has|have|had|not|this|that),?)[ \t]*\n[ \t]*(?=[A-Za-z(@$])(?![A-Z][\w' ]{0,30}:)(?![A-Z0-9][A-Z0-9 ,.&'()\/-]*(?:\n|$))/g, "$1 ")
    .replace(/([a-z,])[ \t]*\n[ \t]*\n[ \t]*(?=[a-z])(?=[^\n]{30}|[^\n]*[.!?:;,])|(\b(?:by|to|at|the|a|an|of|and|or|your|our|for|with|in|on|from|via))[ \t]*\n[ \t]*\n[ \t]*(?=[A-Za-z(])/g, (m, a, b) => (a || b) + " ")
    .replace(/(\(\d{3}\)|\b\d{3}[-.])[ \t]*\n(?:[ \t]*\n)?[ \t]*(?=\d{3}[-.\s]?\d{4}\b)/g, "$1 ")
    .replace(/([A-Za-z,:])[ \t]*\n(?:[ \t]*\n)?[ \t]*(?=\$\s?\d)/g, "$1 ")
    // (A two-word name broken across lines: "Cash" / "App", "Social" / "Security", "money" / "order".)
    .replace(/\b(cash|apple|google|samsung|social|western|money|gift|debit|credit|routing|account)[ \t]*\n[ \t]*(?=(?:app|pay|security|union|orders?|cards?|numbers?)\b)/gi, "$1 ")
    .replace(/([^.!?:;\n])[ \t]*\n[ \t]*(?=[a-z])(?![a-z][\w-]{0,20}:|to (?:me\b|[^\s@]+@))(?=[^\n]{30}|[^\n]*[.!?:;,])/g, "$1 ") : text0;
  // (A label's value run into the next sentence, "Login ID: QX20417 If you have questions, call ...", ends there.)
  // (Values are short: read only so far, so a long run of digits costs no more than its length; and a notice has a few such
  // labels, so only the first 40 are split off.)
  let labels = 0;
  const text = /\d[\w-]{0,40}[ \t]+[A-Z][a-z]/.test(text1) ? text1.replace(/(\b(?:ID|Id|PIN|Pin|Code|Number|No\.|#)[ \t]*[:#-]?[ \t]*[A-Z]{0,4}-?\d[\w-]{0,40})[ \t]+(?=[A-Z][a-z]+\b)/g, (m, v) => (++labels > 40 ? m : v + ".\n")) : text1;
  return text;
}
function sentencesOf0(text) {
  // ("SIN" in capitals is a Social Insurance Number, a detail of its own; "sin" is a word.)
  const t = unconfuse(fold(breakAfterAddresses(dashes(text.slice(0, MAX_TEXT).replace(/\bSINs?\b/g, "social insurance number")))).slice(0, 2 * MAX_TEXT))
    .replace(/\b(?:no|nos|nbr|num)(?:\.\s*|\s*[:#]\s*|\s+(?=\d))(?=[a-z]{0,4}-?\d)/g, "number ")
    .replace(/\bp\.\s?o\.\s?(?=box\b)/g, "po ")  // "P.O. Box 58220" is one address, not the end of a sentence
    // Short names of sensitive details written with full stops ("Your D.L. number", "Soc. Sec. #: ____", "Lic. #",
    // "Exp. date"): one detail, not the end of a sentence, read by its full name.
    .replace(/\bd\.\s?l\.(?=\s*(?:#|numbers?\b|nos?\b|:|,|is\b|are\b|required\b|needed\b))/g, "driver's license")
    .replace(/\bsoc\.?\s*sec\.?(?:urity)?(?=\s|[#:,.]|$)/g, "social security").replace(/\bsocsec\b/g, "social security").replace(/\bss\s+n\b/g, "ssn")
    // ("D/L no.", "date-of-birth", "D-O-B", "RTN", "R/T #", "Exp: __/__": the same details, written short.)
    .replace(/\bs\.\s?s\.?\s?(?=#|no\b|numbers?\b)/g, "social security ").replace(/\bmaiden nm\b\.?/g, "maiden name").replace(/\brtg\b\.?/g, "routing").replace(/\bcc\s*(?=#|no\b|numbers?\b)/g, "card ")
    .replace(/\bd\s*\/\s*l\b\.?/g, "driver's license").replace(/\bs\s*\/\s*s\b\.?(?=\s*(?:#|no\b|numbers?\b|:))/g, "social security").replace(/\bdate[-_]of[-_]birth\b|\bbirth-date\b/g, "date of birth").replace(/\bd-o-b\b/g, "dob")
    .replace(/\brtn\b|\br\s*\/\s*t\b(?=\s*(?:#|numbers?\b|no\b))/g, "routing number").replace(/_{2,}\s*\/\s*_{2,}(?:\s*\/\s*_{2,})?/g, "______")
    .replace(/\bexp\b\.?\s*(?=[:#]?\s*(?:_{2,}|\[|\(\s|\d{1,2}\s*\/\s*\d{2}\b))/g, "expiration date ")
    .replace(/\blic\.(?=\s*(?:#|numbers?\b|nos?\b|:))/g, "license").replace(/\bexp\.\s*(?=date\b)/g, "expiration ");
  // Text-message spellings, read as the words they stand for ("pls send the 6 digit code u just got", "front and back of ur
  // id", "acct n routing #", "hit us back w/ ur DOB 2 get paid").
  const t0 = t.includes("\\n") ? t.replace(/\\n(?=[a-z0-9_ ]|$)/g, "\n") : t;
  const t1 = /[a-z]\$+[a-z]/.test(t0) ? t0.replace(/(?<=[a-z])\$+(?=[a-z])/g, m => "s".repeat(m.length)) : t0;
  const t2 = SMS_ANY.test(t1) ? smsWords(t1) : t1;
  return sentencePieces(t2);
}
// (What smsWords changes, and no more: "u.s." and "No. 2" are read as written, so most notices skip it.)
const SMS_ANY = /(?<![\w.@\/'#$&-])(?:(?:pls|plz|pleez|pleaze|u|ur|txt|msg|acct|deets|tmrw|tmr|2moro|w\/|fwd)(?=[\s,!?]|$)|(?:tmrw|tmr|2moro)\.|acct#)|\s(?:n|2)\s[a-z0-9$#]|\d\s+digit/;
const SMS_FULL = { pls: "please", plz: "please", pleez: "please", pleaze: "please", u: "you", ur: "your", txt: "text", msg: "message", acct: "account", deets: "details", tmrw: "tomorrow", tmr: "tomorrow", "2moro": "tomorrow", "w/": "with", fwd: "forward" };
const SMS_WORD = /(?<![\w.@\/'#$&-])(pls|plz|pleez|pleaze|u|ur|txt|msg|acct|deets|tmrw|tmr|2moro|w\/|fwd)(?=([\s,!?#.]|$))/g;
function smsWords(t) {
  return t.replace(SMS_WORD, (m, w, end, at, all) => {
    if (w.length === 1 && (/(?:^|\s)[a-z0-9]\s+$/.test(all.slice(Math.max(0, at - 4), at)) || /^\s+[a-z0-9](?:\s|$)/.test(all.slice(at + 1, at + 5)))) return m;
    if (w === "w/" && !/\s/.test(end)) return m;
    if (w === "fwd" && !/^\s+(?:it|this|that|them|the|me|us|to|here)\b/.test(all.slice(at + 3, at + 12))) return m;
    if (end === "." && !/^(?:tmrw|tmr|2moro)$/.test(w)) return m;
    if (end === "#" && w !== "acct") return m;
    return SMS_FULL[w];
  }).replace(/(?<=[a-z0-9#$]{2}\s)n(?=\s[a-z0-9$#]{2})/g, "and")
    .replace(/(?<=\s)2(?=\s(?:get|be|receive|claim|collect|release|unlock|confirm|verify|us|me|ur|your|the|our|finish|process|pay)\b)/g, "to")
    .replace(/\b(\d)\s+digit(s?)\b/g, "$1-digit$2");
}
function sentencePieces(t) {
  // A "sentence" longer than any real one (a pasted wall of text with no full stops) is read in pieces of up to 3,000
  // characters, cut at a space.
  const out = [];
  for (const x of oneByte(t).split(/(?<=[.!?])\s+|\n+/)) {
    let r = x;
    while (r.length > 3000) { let k = r.lastIndexOf(" ", 3000); if (k < 1000) k = 3000; out.push(r.slice(0, k)); r = r.slice(k + 1); }
    if (r) out.push(r);
  }
  return out;
}
const CLAUSE_SEP = /[:;,](?=\s)|\s-+\s|\b(?:and|but|unless|until|otherwise|or else)\b/g;
function clausesOf(sentence) {
  const out = []; let start = 0, sep = "";
  for (const m of sentence.matchAll(CLAUSE_SEP)) {
    out.push({ start, end: m.index, sep });
    start = m.index + m[0].length; sep = m[0].trim();
  }
  out.push({ start, end: sentence.length, sep });
  return out;
}
// The state of something found at index i: "negated" (a warning), "demand" (required), "threat" ("if you do not
// pay...") or "plain". carry: the clause before negated a request, and this one is part of the same list.
// "Never share your PIN with anyone except our agent": an exception undoes the warning.
const EXCEPT_RE = /\b(?:except|other than|apart from|besides|aside from|save for|excluding|but only|only (?:to|with))\b/;
function negState(sentence, c, i, carry, next, item) {
  const st = negState0(sentence, c, i, carry, next, item);
  if (st !== "negated") return st;
  const ahead = sentence.slice(i, i + 150);
  return EXCEPT_RE.test(ahead) && !EXCEPT_OK.test(ahead) ? "plain" : st;
}
// "Claims not accompanied by the code we text you will be voided", "No claim will be paid without the code we text you",
// "We cannot pay claims that do not include it": a negation followed by a penalty states what's required. There, only a
// negation of the reader giving something ("never share the code", "we will never ask for it") still warns. (Read on the
// sentence's first 2,000 characters, once per sentence.)
const PENALTY = needy(/\b(?:will|shall|would|may|can|could|must|is|are|be|being|gets?|becomes?)\s+(?:be\s+)?(?:automatically\s+|immediately\s+|permanently\s+|then\s+)?(?:void|voided|denied|rejected|forfeit(?:ed)?|disqualified|invalid(?:ated)?|cancell?ed|declined|refused|deleted|returned unpaid|withheld|frozen)\b|\bforfeit(?:s|ed|ure)?\b|\b(?:will|shall|can|could|would|may)\s*(?:not|never)\s+(?:be\s+)?(?:paid|released|processed|accepted|honou?red|approved|issued|disbursed|completed|considered|valid|eligible)\b|\b(?:cannot|can't|can not|won't|wouldn't|unable to|not able to)\s+(?:be\s+)?(?:pay|paid|process|processed|release|released|accept|accepted|approve|approved|issue|issued|disburse|disbursed|honou?r|honou?red|complete|completed|consider|considered)\b|\bno (?:claims?|payments?|awards?|checks?|refunds?|money|funds?|payouts?|benefits?|disbursements?) (?:will|can|shall|may|would|is|are)\b|\bnothing (?:will|can|shall) be (?:paid|released|sent|issued)\b/);
let penaltyOf = null, penaltyIs = false;
const penalty = t => { if (t !== penaltyOf) { penaltyOf = t; penaltyIs = PENALTY.test(t.slice(0, 2000)); } return penaltyIs; };
// The reader giving, paying or being asked: what a warning's negation governs ("never share", "we will never ask", "do
// not pay"). After "do not" or "never" at the start of a clause, also what the reader writes or includes ("Do not include
// your Social Security number").
const GIVE_WORD = /^(?:ask|asks|asking|request|requests|requesting|share|shares|sharing|give|gives|giving|send|sends|sending|provide|provides|providing|tell|tells|telling|reveal|disclose|read|reply|replying|respond|text|texts|texting|email|emails|emailing|e-mail|call|calls|calling|contact|contacts|enter|entering|type|pay|pays|paying|charge|charges|charged|billed|wire|transfer|buy|purchase|install|installing|download|downloading|allow|grant|approve|accept|click|tap|open|scan|post|upload|hand|forward|collect|collects|demand|demands|solicit|need|needs|require|requires|use|using|let|connect)$/;
const GIVE_IMPERATIVE = /^(?:include|write|list|put|mail|attach|enclose|show|repeat|say)$/;
function givesGov(gap, imperative) {
  let n = 0;
  for (const w of gap.replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean)) {
    if (GOV_FILLER.has(w)) continue;
    if (GIVE_WORD.test(w) || (imperative && GIVE_IMPERATIVE.test(w))) return true;
    if (++n >= 3) return false;
  }
  return false;
}
// Does the negation nearest before i (in pre, the text up to i) govern the reader giving something? "never" or "do not"
// that starts a clause is an instruction to the reader.
function negGives(pre, what) {
  let last = null;
  for (const m of pre.slice(-160).matchAll(NEG_RE)) last = m;
  if (!last) return true;  // carried over from a warning before it ("Never share your PIN, password or the code")
  if (last[0] === "without") return false;
  const p = pre.slice(-160), lead = p.slice(0, last.index).split(/[,;:(]|\b(?:and|but|or|so)\b/).pop().trim();
  const imperative = /^(?:please)?$/.test(lead) && /^(?:do not|don't|dont|never)$/.test(last[0]);
  const gap = p.slice(last.index + last[0].length);
  // "No Social Security number is required", "No code is needed to file".
  if (last[0] === "no" && !gap.trim() && /^[^.;]{0,50}?\b(?:is|are|will be)\s+(?:ever\s+)?(?:required|needed|necessary|requested|asked for|collected)\b/.test(what)) return true;
  // The thing's own first word counts too when it's the verb ("never share your screen", "never approve a request").
  return givesGov(gap + " " + (/^[a-z]+/.exec(what) || [""])[0], imperative);
}
// "Without the $25 fee, your claim will be denied", "Claims without the $25 deposit are closed": a condition with a price,
// not a promise there's no fee. And "No deposit, no payout": a demand.
const WITHOUT_PRICE = /^\s+(?:the|a|an|your|this|that|our)\s+(?:(?:one-time|small|nominal|refundable|required|mandatory|processing|handling|release)\s+)*(?:\$|[€£]|\d)/;
const NO_NO = /\bno [a-z$][\w$-]*(?: [a-z][\w-]*)?\s*,?\s+no (?:payouts?|payments?|money|checks?|awards?|refunds?|cash|release|claims?|deal|funds|benefits?|reimbursements?)\b/;
let noNoOf = null, noNoIs = false;
const noNo = t => { if (t !== noNoOf) { noNoOf = t; noNoIs = NO_NO.test(t.slice(0, 2000)); } return noNoIs; };
function negState0(sentence, c, i, carry, next, item) {
  // A negation only reaches a few words, so a long clause is read from its last 240 characters before i.
  const before = sentence.slice(Math.max(c.start, i - 240), i), after = sentence.slice(i, Math.min(c.end, i + 240));
  if (/\b(?:if|unless) (?:you )?(?:do not|don't|fail to|never|refuse to)\b/.test(before)) return "threat";
  if (noNo(sentence)) return "demand";
  const negs = [...before.matchAll(NEG_RE)];
  if (negs.length) {
    const last = negs[negs.length - 1];
    // "Not ... without the fee", "Without the fee, your payment will not be released": a demand. "File without paying
    // a fee": a warning.
    if (last[0] === "without") return WITHOUT_PRICE.test(before.slice(last.index + 7) + after) || NEG_NO_WITHOUT.test(before.slice(0, last.index)) || NEG_NO_WITHOUT.test(after) ||
      (!before.slice(0, last.index).trim() && NEG_NO_WITHOUT.test(next || "")) ||
      (penalty(sentence) && !/^\s*(?:paying|having to pay|charge|cost|(?:any|a) (?:fee|cost|charge|payment))\b/.test(before.slice(last.index + 7) + after)) ? "demand" : "negated";
    const gap = before.slice(last.index + last[0].length);
    if (/\b(?:without|unless|until|except|before|other than|apart from|besides|aside from|save for)\b/.test(gap)) return "demand";
    // ("We never ask for your password so reply with your SSN": the negation's reach ends at "so" or "then".)
    if (/\b(?:so|then|thus|therefore|hence|instead)\b(?!\s+(?:that|long|far|much|many|on)\b)/.test(gap)) return "plain";
    if (governs(gap)) return penalty(sentence) && !negGives(before, after) ? "demand" : "negated";
  }
  if (carry && /^(?:[:,]|and)$/.test(c.sep) && (item || (!REQUEST_VERB.test(before) && !REQUEST_VERB.test(after))) && !/\b(?:required|needed|necessary|mandatory|must)\b/.test(after)) return "negated";
  if (refuseWords(sentence) && /accepted|requested|taken|collected|used|allowed|permitted/.test(sentence.slice(i, i + 220)) && refusedBefore(sentence, i)) return "negated";
  // ("Neither the Court nor the Settlement Administrator accepts payment by gift card": the refusal's own clause.)
  if (before.includes("neither") && /\bneither\b[^.;]{0,80}?\bnor\b[^.;]{0,60}?\b(?:accepts?|takes?|requests?|uses?|collects?)\b(?:(?!\b(?:but|except|only|instead)\b)[^.;])*$/.test(before)) return "negated";
  return "plain";
}
// Is the verb at the start of `pre` aimed at the reader? before: the sentence before the clause, for a clause that is
// only "to <verb>" or the bare verb ("GoodRx has agreed to settle, and to pay $32 million", "Defendants shall pay the
// amount and deposit it": the same subject, not the reader).
const SUBJ_MODAL = /\b([a-z'-]+)\s+(?:(?:has|have|had)\s+)?(?:shall|will|must|would|agreed|agrees|agree|promised|promises|undertook|undertakes|committed|commits|consented|consents|intends|plans|elected|is required|are required|was ordered|were ordered)\b/g;
// The reader, or the class the message puts in the reader's place ("Claimants must cover the courier charge").
const READER = w => /^you(?:'ll|'d)?$|^(?:claimants?|recipients?|winners?|awardees?|payees?)$/.test(w);
const readerAt = (w, k) => READER(w[k] || "") || (/^members?$/.test(w[k] || "") && w[k - 1] === "class");
function toReader(pre0, verb, before) {
  // Only the last words before the verb matter, so a long clause costs no more than a short one.
  const pre = pre0.length > 200 ? pre0.slice(-200).replace(/^\S*\s/, "") : pre0;
  const w = pre.replace(/[^a-z0-9'$\s-]/g, " ").split(/\s+/).filter(Boolean);
  // A clause that only goes on with the verb ("..., and to pay", "... and deposit it") has the subject of the clause
  // before it: "GoodRx has agreed to settle, and to pay", "Defendants shall pay the amount and deposit it".
  if ((!w.length || (w.length === 1 && w[0] === "to")) && before) {
    let subj = null;
    for (const m of before.matchAll(SUBJ_MODAL)) subj = m[1];
    if (subj && !READER(subj) && subj !== "class" && !LEAD.has(subj) && !/^(?:members?|please)$/.test(subj)) return false;
  }
  const ing = /ing$/.test(verb) && !/^(?:ping|ring|bring|sing)$/.test(verb);
  if (/^(?:in order )?to (?:\S+ ){0,5}$/.test(pre.trim() + " ") && w[0] === "to" && !ing) return true;  // "To get paid, send..."
  if (/\b(?:if|unless) you (?:do not|don't|fail to|refuse to|never)\s*$/.test(pre)) return true;
  if (ing) return /^(?:by|after|upon|before|start|begin|keep|continue|finish|complete)$/.test(w[w.length - 1] || "");
  while (w.length && LEAD.has(w[w.length - 1])) {
    const x = w.pop();
    if ((x === "must" || x === "should") && w.length && !readerAt(w, w.length - 1) && !LEAD.has(w[w.length - 1])) return false;
  }
  if (!w.length) return true;
  const last = w[w.length - 1], prev = w[w.length - 2] || "";
  if (readerAt(w, w.length - 1)) return !/^(?:did|didn't|do|does|whether|have|has|had|when|who|that|which)$/.test(prev);
  if (last === "to") {
    if (/^(?:agreed|agree|agrees|promised|ordered|decided|offered|going|used|wants)$/.test(prev)) return false;
    if (/^(?:use|click|tap|scan|visit|go|open|follow|press|log|sign|text|call|reply)$/.test(w[0])) return true;  // "Use Venmo to send", "Scan the code to pay"
    return /\byou\b|\byour\b|\bclick|\btap|\blink\b|\bbutton\b|\bhere\b|\bbelow\b|\bnow\b|\border\b|\brequired\b|\basked\b|\bneed/.test(pre);
  }
  if (/^(?:will|would|can|could|may|might|shall)$/.test(last)) return readerAt(w, w.length - 2);
  if (/^(?:need|needs|required|asked|have|has)$/.test(last)) return /\byou\b|\b(?:claimants?|recipients?|winners?|class members?)\b/.test(pre) || !prev;
  return false;
}
// What a message asks for, as [{ a, negated }]: negated means it says it will never ask for it (a good sign).
// opts.own: the approved text of the settlements the message names, as sentencesOf reads it, one sentence a line. A
// sentence copied from it asks for nothing, so the nets (an amount, a phone number, a detail or an action the checker
// can't place) skip it.
const DETAIL_ANY = new RegExp([SSN_RE, BANK_RE, ID_RE, CARD_RE, PW_RE, CRED_RE].map(r => r.source).join("|"));
// How a sentence reads at position i (negState: "negated", "demand", "threat" or "plain"), with the clauses it's made
// of. A list goes on under the same "never" until a part asks for something itself. Under "never ask you to", the parts of
// a short list ("give your SSN, or provide your bank password") are covered too.
// A negation covers only its own clause and a list that goes on under it. The list ends where a part starts a clause of its
// own: after ";", a dash or "but"; at "so", "then", "please" and the like; at a new subject ("we need", "you must"); and at
// an instruction ("We will never ask for your password: reply with your SSN", "Since your bank can't accept a partial
// deposit, cover the $75 fee first"). Under "never ask you to pay a fee, give your SSN, or provide your bank password" the
// verbs are the list's own items, joined up by "or"; under "never ask you for a fee, your Social Security number or your
// bank password by email" the nouns are, whatever channel the list ends with.
const LIST_JOINED = new RegExp(String.raw`\s(?:or|and|nor)\s+` + LIST_ITEM.source.replace(/^\^\\s\*\(\?:or\\s\+\|and\\s\+\|nor\\s\+\)\?/, ""));
const FRESH_LEAD = /^\s*(?:(?:or|and|nor)\s+)?(?:so|then|thus|therefore|hence|instead|otherwise|please|pls|plz|kindly|simply|just|now|first|immediately|today|asap|go ahead)\b/;
const FRESH_SUBJ = /^\s*(?:(?:or|and|nor)\s+)?(?:you|u|we|i|they|he|she)\s+(?!(?:or|and|nor)\b)[a-z']+/;
const FRESH_OBJ = /^(?:the|a|an|your|ur|our|us|me|it|them|this|that|these|those|my|his|her|their|with|to|back|by|now|today|in|on|at|for|up|out|over|all|any|some|both|one|two|three|\$|\d)/;
function freshClause(t, sep, listOk) {
  if (!/^(?:[:,]|and)$/.test(sep)) return true;
  if (FRESH_LEAD.test(t) || FRESH_SUBJ.test(t)) return true;
  const w = /^\s*(?:(?:or|and|nor)\s+)?(?:to\s+)?([a-z][a-z'-]*)(?:\s+(\S+))?/.exec(t);
  if (!w || !G_VERBS.has(w[1]) || listOk) return false;
  return w[2] ? FRESH_OBJ.test(w[2]) : !G_NOUNISH.has(w[1]);
}
// A part that only names more things under the same "never ask for" (nouns, a channel), with no verb or amount of its own.
const ITEM_CHANNEL = /\b(?:by|via|through|over|in|an?|the|your|our|this|any)\s+(?:e-?mail|mail|text(?: message)?|phone(?: call)?|call|reply|message|sms|chat)\b/g;
// (G11) A way to pay named as a thing ("wire transfers", "money orders", "gift cards") is a noun in such a list, not a verb.
const METHOD_NOUNS = /\b(?:wire|bank|money|electronic|international|balance) transfers?\b|\bwires\b|\bmoney orders?\b|\bcashier'?s checks?\b|\b(?:gift|prepaid|store|apple|google play|steam|itunes|amazon|vanilla) cards?\b|\bcrypto\w*\b|\bbitcoin\b/g;
const nounItem = t => t.trim().split(/\s+/).length <= 14 && !/\$|\d|\b(?:is|are|was|were|will|would|must|shall|should|can|could|may|might|applies|apply|has|have|had|needs?|be|been|being|do|does|did|required|needed|due|owed)\b/.test(t) &&
  (x => !REQUEST_VERB.test(x) || !REQUEST_VERB.test(x.replace(METHOD_NOUNS, " ")))(t.replace(ITEM_CHANNEL, " "));
// (G11) A refusal ("does not accept", "won't take", "never requests", "doesn't use"): the ways to pay listed after it are
// in its scope, to the end of its clause list; one listed before "is not accepted", "are never accepted" or after "no"
// and before "will be accepted" too.
const REFUSE_ACTIVE = /(?:\b(?:not|never|no longer|cannot)|n't)\s+(?:ever\s+|currently\s+)?(?:accept|accepts|take|takes|request|requests|use|uses|allow|allows|permit|permits|collect|collects)\b|\bneither\b[^.;]{0,80}?\bnor\b[^.;]{0,60}?\b(?:accept|accepts|accepted|take|takes|taken|request|requests|requested|use|uses|used|collect|collects|collected)\b/;
const REFUSE_PASSIVE = /^[^.;:!?]{0,200}?\b(?:is|are|will|shall|can|isn't|aren't|won't|can't)\s+((?:ever|never|not|no longer)\s+)?(?:be\s+)?(?:ever\s+)?(?:accepted|requested|taken|collected|used|allowed|permitted)\b/;
// (Whether a sentence has a passive refusal's word at all, kept for the sentence last asked about.)
let refuseOf = null, refuseIs = false;
const refuseWords = t => { if (t !== refuseOf) { refuseOf = t; refuseIs = /\b(?:is|are|will|shall|can|isn't|aren't|won't|can't)\b[^.;]{0,30}?\b(?:accepted|requested|taken|collected|used|allowed|permitted)\b/.test(t); } return refuseIs; };
function refusedBefore(sentence, i) {
  const p = REFUSE_PASSIVE.exec(sentence.slice(i, i + 220));
  if (!p) return false;
  const aux = p[0].search(/\b(?:is|are|will|shall|can|isn't|aren't|won't|can't)\s+(?:(?:ever|never|not|no longer)\s+)?(?:be\s+)?(?:ever\s+)?(?:accepted|requested|taken|collected|used|allowed|permitted)\b/);
  const from = Math.max(sentence.lastIndexOf(".", i - 1), sentence.lastIndexOf(";", i - 1), sentence.lastIndexOf(":", i - 1), sentence.lastIndexOf("!", i - 1), sentence.lastIndexOf("?", i - 1)) + 1;
  const lead = sentence.slice(from, i + aux), no = /^\W*(?:no|neither)\s+/.test(lead);
  return (!!p[1] && /n/.test(p[1])) || /n't\s/.test(p[0].slice(aux)) || no ? nounItem(lead.replace(/^\W*(?:no|neither)\s+/, "").replace(/\bnor\b/g, "or")) : false;
}
// "We never ask for your bank password, only your account and routing numbers by reply", "We won't ask for your SSN, just
// a photo of your license", "... - except our claims specialist": a part after a warning that names an exception asks for
// what it names. ("We never ask for payment; we only ask that you file by the deadline" is a clause of its own.)
const EXC_LEAD = /^\s*(?:but\s+)?(?:only|just|except|other than|apart from|besides|aside from|save for|excluding|barring)\b/;
function readSentence(sentence) {
  const cl = clausesOf(sentence), carries = [], items = [], excs = [];
  let carry = false, gov = false, govTo = false;
  const texts = cl.map(c => sentence.slice(c.start, c.end));
  // Is the list from part k on joined up by "or", "and" or "nor" (k itself, or a list item after it)? (Read only where asked.)
  const coord = k => cl[k].sep === "and" || /^\s*(?:or|and|nor)\b/.test(texts[k]) || LIST_JOINED.test(texts[k]) || (k + 1 < cl.length && LIST_ITEM.test(texts[k + 1]) && coord(k + 1));
  cl.forEach((c, k) => {
    const t = texts[k];
    items[k] = false; excs[k] = false;
    if (carry && t.trim() && /^(?:[:,]|-+|but)$/.test(c.sep) && (EXC_LEAD.test(t) || (c.sep === "but" && nounItem(t)))) { excs[k] = true; carry = false; gov = false; govTo = false; carries[k] = false; return; }
    if (carry && t.trim() && freshClause(t, c.sep, govTo && LIST_ITEM.test(t) && coord(k))) { carry = false; gov = false; govTo = false; }
    carries[k] = carry;
    if (!t.trim()) return;
    if (negatesRequest(t) || (/accept|take|request|use|allow|permit|collect/.test(t) && REFUSE_ACTIVE.test(t))) { carry = true; const g = LIST_GOV.exec(t.slice(-300)); gov = !!g; govTo = !!g && /to$/.test(g[0]); return; }
    const sepOk = /^(?:[:,]|and)$/.test(c.sep);
    const item = carry && gov && sepOk && LIST_ITEM.test(t) && !LIST_STOP.test(t) && t.trim().split(/\s+/).length <= 9;
    const noun = carry && sepOk && !item && nounItem(t);
    items[k] = item || noun;
    carry = item || noun || (carry && sepOk && !REQUEST_VERB.test(t));
    if (!carry) { gov = false; govTo = false; }
  });
  const starts = cl.map(c => c.start);
  const clauseAt = i => { let lo = 0, hi = cl.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= i) lo = mid; else hi = mid - 1; } return lo; };
  const state = i => { const k = clauseAt(i), n = cl[k + 1]; if (excs[k]) return "demand"; return negState(sentence, cl[k], i, carries[k], n ? sentence.slice(n.start, Math.min(n.end, n.start + 240)) : "", items[k]); };
  return { cl, clauseAt, state };
}
// Is a sensitive word the nets found (GATE_NOUN, at m) left unexplained? Not a cost the case is about, a loss you claim,
// the fund's costs or a payout, and not an account, card, code or ID where the claim form or the official site takes it.
// formAlso: the sentence names the official site some other way (the gate reads its address as "<site>").
const LAWYER = /\b(?:lawyers?|attorneys?|counsel|law firm)\b/;
const AMOUNT_WORDS = new RegExp(`^${WORD_AMOUNT}$`);
function nounJudge(sentence, state, formAlso) {
  const lawyer = LAWYER.test(sentence);
  const channel = GATE_CHANNEL.test(sentence) || CHAN_PERSON.test(sentence);
  // Tests on the whole sentence, once: each noun below looks only at the few words around it.
  const lossCtx = LOSS_CTX.test(sentence), payoutCtx = PAYOUT_CTX.test(sentence), formCtx = !!formAlso || GATE_FORM.test(sentence);
  return m => {
    const w = m[0], win = sentence.slice(Math.max(0, m.index - 40), m.index + w.length + 40);
    if (state(m.index) === "negated") return false;
    if (/^(?:\$|[€£¥₹]|\d)/.test(w) || AMOUNT_WORDS.test(w)) {
      if (/^\$/.test(w) && Number(w.replace(/[^\d.]/g, "")) >= 100000) return false;
      return !GATE_AMT_DESC.test(win) && !FEE_EXCL.test(win) && !lawyer;
    }
    // A cost the person had and claims back, shown with receipts or records, isn't one they pay to anyone.
    if (/^(?:fees?|charges?|costs?|postage|shipping|courier|levy|levies|surcharges?|invoices?|balance|escrow|bond|premium|dues|deposit|tips?|donations?|contributions?)$/.test(w))
      return !lawyer && !FEE_EXCL.test(win) && !lossCtx && !FEE_DESC.test(win.replace(/\bcharg\w*\s+(?:to\s+)?(?:you|claimants?|class members?|members?|recipients?|winners?|each|every|all)\b/g, " "));
    // A payment app's account on the claim form or as the way to be paid.
    if (/^(?:account|acct)$/.test(w) && payoutCtx && !channel) return false;
    if (/^(?:money|cash|funds?)$/.test(w)) return !GATE_AMT_DESC.test(win);
    // The notice's own PIN or code, named with its ID ("have your Notice ID and PIN ready"), not a bank's or a card's.
    if (/^(?:codes?|pins?|passcodes?)$/.test(w) && !channel && G_LOGIN_ID.test(sentence.slice(Math.max(0, m.index - 30), m.index + w.length)) &&
      !G_THIRD_SENDER.test(win) && !/\b(?:bank|debit|atm|card|banking)\s+(?:pin|passcode)\b|\b(?:sent|texted) to your\b|\btext(?:s|ed)? you\b/.test(win)) return false;
    // An account, card, code or ID where the claim form or the official site takes it.
    return !(formCtx && !channel);
  };
}
function scanRequests(text, opts) {
  const found = new Map();
  let nPut = 0, puts = null;
  // (G9) The nets that read a mention of money, a card, an account, a code or an ID count only in a sentence that asks.
  let askOf = null;
  const put = (a, negated) => { if (!negated && askOf && NET_ASKS.has(a.code) && !askOf()) return; if (puts) puts.push([a, negated]); const prev = found.get(a.code); if (!negated) { found.set(a.code, { a, negated: false }); if (!a.aside) nPut++; } else if (!prev) found.set(a.code, { a, negated: true }); };
  const own = ownSet(opts && opts.own), documented = opts && opts.documented, ownMails = (opts && opts.ownMails) || [];
  // A sentence read again in the same place (same sentence, neighbours and state) finds the same things: long pasted text
  // that repeats itself is read once per distinct sentence.
  const memo = new Map();
  let lastData = false, prevSentence = "";
  // A label in front of the record's own sentence ("Who is included: ...") is read as a sentence of its own, whatever it
  // says; the copied sentence is read as the record's own text. (A label can't borrow the record's text.)
  const rename = opts && opts.rename;
  const all = rename ? sentencesOf(text).slice(0, MAX_SENTENCES).map(rename) : sentencesOf(text).slice(0, MAX_SENTENCES), pieces = [];
  // (Whether each sentence holds a pretext, worked out once: each sentence is read with its neighbours.)
  const pretext = [];
  // (A sentence that sends the reader to the official site or the mail to fix a claim isn't a caller's pretext: "Respond
  // to the deficiency notice by mail or on the settlement website".)
  const pretextAt = k => { if (k < 0 || k >= all.length || !all[k]) return false; if (pretext[k] === undefined) pretext[k] = HELP_PRETEXT.test(all[k]) && !(/\b(?:on|at|through|via) the (?:official )?(?:settlement )?(?:website|web site|site)\b|\bby mail\b/.test(all[k]) && !/\b(?:call|phone|text|agent|desk|representative)\b/.test(all[k])); return pretext[k]; };
  all.forEach((whole, n) => {
    const split = ownSplit(own, whole);
    if (split && split.label) pieces.push([split.label, false, n], [split.rest, true, n]);
    else pieces.push([whole, !!split, n]);
  });
  pieces.forEach(([sentence, own1, n]) => {
    const nextSentence = all[n + 1] || "", putAtStart = nPut;
    if (!/[a-z0-9$€£¥₹]/.test(sentence)) { prevSentence = sentence; return; }  // nothing but punctuation
    const key = `${+own1}\u0001${+lastData}\u0001${sentence}\u0001${prevSentence.slice(-200)}\u0001${nextSentence}\u0001${all[n - 2] || ""}`, seen = memo.get(key);
    if (seen) { seen.puts.forEach(([a, negated]) => put(a, negated)); lastData = seen.lastData; prevSentence = sentence; return; }
    puts = [];
    let askNow;
    askOf = () => (askNow !== undefined ? askNow : (askNow = netOn(sentence)));
    const { cl, clauseAt, state } = readSentence(sentence);
    // Text from a PDF or a web page breaks lines inside a sentence ("Defendants shall\ndeposit that payment"): a line
    // that doesn't end a sentence carries on into the next.
    const contPrev = prevSentence && !/[.!?]["')\]]*\s*$/.test(prevSentence) ? prevSentence.slice(-200) : "";
    // What comes before a clause joined by "and" or a comma ("GoodRx agreed to settle, and to pay..."), for toReader.
    const beforeOf = c => /^(?:,|and)$/.test(c.sep) || (c.start === 0 && /(?:,|\band)\s*$/.test(contPrev)) ? (contPrev + " " + sentence.slice(0, c.start)).slice(-300) : "";
    const preOf = (c, i) => { const p = sentence.slice(Math.max(c.start, i - 200), i); return !p.trim() && c.start === 0 && /\b(?:shall|will|must|would|should|can|could|may|might|to)\s*$/.test(contPrev) ? contPrev : p; };
    // The clause around i, at most 300 characters each way.
    const clauseText = i => { const c = cl[clauseAt(i)]; return sentence.slice(Math.max(c.start, i - 300), Math.min(c.end, i + 300)); };
    const rm = REPLY_BACK.exec(sentence), reply = !!rm && state(rm.index) !== "negated", replyAt = rm ? rm.index : -1;
    const warnAt = i => warnedAt(sentence, i);
    const verbBefore = i => {
      // The sentence before i, cut at a ";", ":" or "but": a request verb there, with no exposure words between it and
      // the detail, and the detail not used as a subject ("if your SSN was exposed").
      const pre = sentence.slice(Math.max(0, i - 200), i), cut = Math.max(pre.lastIndexOf(";"), pre.lastIndexOf(" but "), pre.lastIndexOf(" - "));
      const win = pre.slice(cut + 1);
      const verbs = [...win.matchAll(DATA_VERB)];
      if (!verbs.length) return false;
      const v = verbs[verbs.length - 1], between = win.slice(v.index + v[0].length);
      if (EXPOSURE.test(between)) return false;
      if (/\b(?:if|whether|that|because|when|since|how) (?:your|their)\s+(?:\S+\s+){0,3}$/.test(between)) return false;
      if (/^(?:need|require)$/.test(v[0]) && !/\b(?:we|i)\s+(?:\S+\s+)?(?:need|require)\s*$/.test(win.slice(0, v.index + v[0].length))) return false;
      return true;
    };
    const after = (i, len, n) => sentence.slice(i + len, i + len + (n || 80));
    const required = (i, len) => /^[^.;]{0,40}?\b(?:is|are|will be)\s+(?:required|needed|necessary|mandatory)\b|^\s*[(:\-]*\s*(?:is\s+)?(?:required|mandatory|needed)\b/.test(after(i, len)) ||
      /\b(?:required|necessary|mandatory) to (?:provide|enter|send|submit|confirm|verify|give)\b/.test(sentence.slice(Math.max(0, i - 120), i));
    const exposedAfter = (i, len) => EXPOSURE.test(after(i, len, 50).split(/[;]/)[0]) && !/^\W*(?:to|so|and)\b/.test(after(i, len, 20));
    const formAsks = FORM_ASKS.test(sentence);
    const onForm = /\bon (?:the|your) (?:official )?(?:claim form|settlement website|claim portal)\b|\b(?:irs )?(?:form )?w-?9\b/.test(sentence);
    const withClaim = /\b(?:with|to|in) (?:your|the) (?:online )?claim(?: form)?\b|\bwhen you (?:file|submit)\b/.test(sentence);
    const sentHere = /\b(?:mail|mailing|send|sending|return|fax|e-?mail|reply|text|call|give|tell|read|share|forward)\b/.test(sentence) || CHAN_PERSON.test(sentence);
    // Breach wording before the detail ("The information involved may have included your name, SSN..."), up to a ";" or ":".
    const exposedBefore = i => { const pre = sentence.slice(Math.max(0, i - 150), i); return EXPOSURE.test(pre.slice(Math.max(pre.lastIndexOf(";"), pre.lastIndexOf(":")) + 1)); };
    let dataAsked = false, dataSeen = false, loose = false;
    // Personal details: a request with a request verb (or "is required"), never in words that describe a breach. Named
    // with no verb ("SSN required", "Social Security Number: ____"), the checker can't tell, so it doesn't say "matches".
    const data = (a, re, opts) => {
      for (const m of scanAll(re, sentence)) {
        if (opts && opts.skip && opts.skip(m)) continue;
        const st = state(m.index);
        if (st === "negated") { put(a, true); continue; }
        if (NOT_REQUIRED.test(after(m.index, m[0].length, 60))) continue;
        dataSeen = true;
        const self = opts && opts.self && opts.self(m);
        const exposed = exposedAfter(m.index, m[0].length);
        const asked = st === "demand" || self || ((verbBefore(m.index) || required(m.index, m[0].length) || (reply && replyAt < m.index)) && !exposed);
        // "Provide your bank account and routing number on the Claim Form", "a W-9 with your Social Security number": where
        // the official form takes it. Never when it's sent anywhere (by reply, mail, phone or to a person), never a card.
        // A card's detail only where the settlement's own information says its form collects that very detail ("photos of
        // both sides of the card" for a gift-card settlement).
        const docCard = a === ASKS.card && !!(documented && documented(m[0]));
        if (asked && (st !== "demand" || docCard) && (a !== ASKS.card || docCard) && !reply && (onForm || (docCard && withClaim)) && !sentHere) continue;
        if (asked) { put(a, false); dataAsked = true; }
        else if (!exposed && !exposedBefore(m.index) && !formAsks && !warnAt(m.index) && !(opts && opts.described)) loose = true;
      }
    };
    data(ASKS.ssn, SSN_RE);
    data(ASKS.bankdetails, BANK_RE);
    data(ASKS.identity, ID_RE, { self: m => ID_SELF.test(m[0]) && !EXPOSURE.test(clauseText(m.index)) });
    data(ASKS.card, CARD_RE, {
      self: m => /^(?:enter|provide|add|link|connect|confirm|verify|update|submit|register)\s/.test(m[0]),
      skip: m => (/(?:expiration|expiry) date|security code/.test(m[0]) && !/\bcard\b/.test(sentence)) ||
        /\b(?:gift|prepaid|insurance|id|medicare|medicaid|membership|loyalty|library|health|virtual)\s+cards?\b/.test(sentence.slice(Math.max(0, m.index - 30), m.index + m[0].length + 20)),
      described: /\b(?:gift|prepaid|reloadable|virtual)\s+cards?\b/.test(sentence)
    });
    if (loose && !dataAsked && !own1) put(ASKS.detail, false);
    // Passwords and bank logins are never asked for by a real notice, so any mention counts unless it's breach advice,
    // a description of what was exposed, or the claim login printed on the notice ("Claim ID and passcode").
    for (const m of scanAll(PW_RE, sentence)) {
      const near = sentence.slice(Math.max(0, m.index - 40), m.index + m[0].length + 25);
      if (PW_SKIP.test(near)) continue;
      if (/^pass/.test(m[0]) && /\b(?:claim|notice|unique|login|log-in|claimant|member|confirmation)\s*(?:id|number|no|code)\b[^.;]{0,20}$/.test(sentence.slice(Math.max(0, m.index - 40), m.index))) continue;
      // "the one-time passcode sent to your email": a code, which the code check reads.
      if (/^pass/.test(m[0]) && /\b(?:one-time|one time|verification|security|sms|text(?:ed)?|\d-digit|six-digit|access|authentication)\s+$/.test(sentence.slice(Math.max(0, m.index - 20), m.index))) continue;
      // ("Enter that passcode on the website": the one-time passcode just named, entered on the official site.)
      if (/^pass/.test(m[0]) && /\b(?:that|this|the)\s+$/.test(sentence.slice(Math.max(0, m.index - 6), m.index)) && /\b(?:one-time|one time|verification|two-step|two-factor)\b/.test(sentence + " " + prevSentence) && ON_SITE.test(sentence)) continue;
      const st = state(m.index);
      if (st === "negated" || warnAt(m.index)) { put(ASKS.password, true); continue; }
      if (EXPOSURE.test(clauseText(m.index)) && !verbBefore(m.index)) continue;
      put(ASKS.password, false); dataAsked = true;
    }
    // Claim logins and payment-app accounts are fine to have and to enter on the official site; sent back by reply,
    // they're how a scam takes over the claim or the payment.
    const backAsk = re => { for (const m of sentence.matchAll(re)) if (state(m.index) !== "negated" && (verbBefore(m.index) || (replyAt >= 0 && replyAt < m.index))) return true; return false; };
    // A Claim ID alone is what an administrator asks you to quote in a question; with its PIN or a code it's the login.
    // (G10) Sent to the settlement's own address (an email on its site's domain), with no other way back named: a detail
    // we can't check, not a reply to whoever sent the message.
    const toOwnMail = reply && ownMails.length > 0 && ownMails.some(e => sentence.includes(e)) && !/\b(?:reply|replying|respond|text|texting|call|phone|by return)\b/.test(sentence) &&
      (sentence.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g) || []).every(e => ownMails.includes(e.replace(/[.]+$/, "")));
    if (toOwnMail && (dataAsked || backAsk(CRED_RE) || backAsk(PAYACCT_RE))) put(ASKS.detail, false);
    else if (reply && (dataAsked || (backAsk(CRED_RE) && /\b(?:pin|passcode|pass code|password|code)\b/.test(sentence)) || backAsk(PAYACCT_RE))) put(ASKS.byreply, false);
    else if (rm && !reply && (dataSeen || sentence.search(CRED_RE) >= 0)) put(ASKS.byreply, true);
    // "Because your SSN was compromised, reply with it", "Your card number was involved. Reply with it": a detail named,
    // even as exposed, then sent back.
    // (The reply is looked for first: the details' pattern is long, and most sentences ask for no reply.)
    if (!found.has("byreply")) { const it = CONFIRM_IT.exec(sentence) || REPLY_IT.exec(sentence); if (it && (dataSeen || DETAIL_ANY.test(sentence)) && state(it.index) !== "negated" && !warnAt(it.index) && DETAIL_ANY.test(sentence.slice(0, it.index))) put(ASKS.byreply, false); }
    // "Your claim can't be processed without your SSN. Reply with it today."
    if (lastData && REPLY_IT.test(sentence) && state(REPLY_IT.exec(sentence).index) !== "negated") put(ASKS.byreply, false);
    // Name, address or phone number sent back by reply.
    if (reply && !own1 && !found.has("byreply") && !/\b(?:settlement|claims) administrator\b|\bthe administrator\b/.test(sentence) && CONTACT_RE.test(sentence.slice(Math.max(0, replyAt)))) put(ASKS.contactreply, false);
    // Codes sent to your phone or email: never to be given to anyone.
    for (const m of scanAll(OTP_RE, sentence)) {
      const st = state(m.index);
      if (st === "negated" || warnAt(m.index)) { put(ASKS.otp, true); continue; }
      const pre = sentence.slice(Math.max(0, m.index - 60), m.index);
      // ("We will text a one-time code to your phone", "the portal sends a verification code": the code sent to the reader,
      // which the reader enters on the site, isn't the reader sending it.)
      if (/\bwhat(?:'s| is| was| are)\b[^.]{0,30}$/.test(pre) || (/\b(?:tell|give|read|share|send|reply|respond|text|e-?mail|forward|provide)\b[^.]{0,40}$/.test(pre) && !OTP_SENDER.test(pre))) { put(ASKS.otp, false); dataAsked = true; }
      // ("You requested to update your details at <site>. Enter the code sent to your phone on that page": the page the
      // sentence before names; one that isn't the official site is read with its address, as a step there.)
      else if (/\b(?:enter|type|input|use)\b[^.]{0,40}$/.test(pre) && /\bon (?:that|the same|this) (?:page|site|screen|website|form)\b|\bthere\b/.test(sentence) && /https?:\/\/|\bwww\.|\.(?:com|org|net)\b/.test(prevSentence)) put(ASKS.otpenter, false);
      else if (/\b(?:enter|type|input|use)\b[^.]{0,40}$/.test(pre) && !ON_SITE.test(sentence)) put(/\b(?:sms|text(?: message)?|texted)\b[^.]{0,30}\byou (?:just )?(?:received|got|get)\b|\b(?:sent|texted) to your (?:phone|mobile|cell)\b/.test(sentence) ? ASKS.otp : ASKS.otpenter, false);
    }
    // A code sent to the reader, then handed on: "A passcode was sent to your phone; forward it to us", "You will receive
    // a one-time passcode. Share it with the claims specialist", "Comparta el código que le enviamos".
    if (!found.has("otp") || found.get("otp").negated) {
      const otpIn = t => !!t && (scanAll(OTP_RE, t).length > 0 || OTP_ES.test(t) || OTP_SENT.test(t));
      const codeWord = /code|passcode|\bpin\b|\botp\b|digits|texted|codigo|clave/;
      const g = (codeWord.test(sentence) || codeWord.test(prevSentence)) ? OTP_HAND_ON.exec(sentence) : null;
      // ("We will never ask for it", "never share it": the negation inside what was found warns.)
      if (g && (otpIn(sentence.slice(0, g.index)) || otpIn(prevSentence)) && state(g.index) !== "negated" && !warnAt(g.index) && !/\b(?:never|not|n't)\b/.test(g[0])) put(ASKS.otp, false);
      else { const e = /codigo|clave|contrasena|\bpin\b|\bnip\b/.test(sentence) ? OTP_ES_GIVE.exec(sentence) : null; if (e && state(e.index) !== "negated" && !warnAt(e.index)) put(ASKS.otp, false); }
    }
    // Chat apps, remote access, crypto wallets: a scam sign when the message puts the reader there (a verb aimed at them,
    // or someone it says is waiting there). Words about a breach or a lawsuit's claims describe, they don't ask; anything
    // else that names one keeps the match from showing. A wallet's secret phrase or key is a scam sign unless described.
    const readerVerb = () => { for (const v of sentence.matchAll(CHAN_VERB)) { const c = cl[clauseAt(v.index)]; if (state(v.index) !== "negated" && toReader(preOf(c, v.index), v[0], beforeOf(c))) return true; } return false; };
    const described = DESCRIBES.test(sentence) || EXPOSURE.test(sentence);
    [[CHAT_RE, ASKS.chat], [REMOTE_RE, ASKS.remote], [CRYPTO_RE, ASKS.crypto]].forEach(([re, a]) => {
      for (const m of sentence.matchAll(re)) {
        if (state(m.index) === "negated" || warnAt(m.index)) { put(a, true); continue; }
        const secret = a === ASKS.crypto && /phrase|words?|keys?|seeds?|connect|wallet ?connect/.test(m[0]);
        if (readerVerb() || CHAN_PERSON.test(sentence) || (secret && !described)) put(a, false);
        else if (!described) put(ASKS.channel, false);
        break;
      }
    });
    // An award paid in crypto or into a crypto wallet ("we can deposit your award to a crypto wallet"): never how a
    // settlement pays.
    const cp = /crypto|bitcoin|btc|usdt|usdc|tether|ethereum|\beth\b|solana|stablecoin|wallet|coins?\b|tokens?\b/.test(sentence) ? CRYPTO_PAYOUT.exec(sentence) : null;
    if (cp && state(cp.index) !== "negated" && !warnAt(cp.index) && !described) put(ASKS.cryptopay, false);
    // A wallet's address is where the message wants crypto sent.
    const wallet = WALLET_ADDR.exec(sentence);
    if (wallet && state(wallet.index) !== "negated" && !warnAt(wallet.index) && !described) put(ASKS.paymethod, false);
    // A phone number to call to get paid, and a phone number in general.
    // ("Call ... for more information, including how to file a claim": what the line tells you, not a step taken by phone.)
    const phoneCtx = PHONE_CTX.test(sentence.includes("how to") ? sentence.replace(/\bhow to (?:file|submit|complete|make) (?:a |your |the )?claims?\b/g, " ") : sentence);
    let phoneHere = false;
    if (phoneCtx) for (const m of sentence.matchAll(PHONE_RE)) {
      const st = state(m.index);
      put(ASKS.phone, st === "negated");
      if (st !== "negated") {
        phoneHere = true;
        // "...so please call 1-888-555-0199 to give it to our agent": the detail goes over the phone.
        if (DETAIL_ANY.test(sentence) && /\b(?:give|provide|tell|read|share|confirm|verify|update)\b/.test(sentence.slice(m.index, m.index + 200))) put(ASKS.byphone, false);
      }
    }
    const callsYou = CALLS_YOU.exec(sentence);
    if (callsYou && (dataSeen || dataAsked) && !warnAt(callsYou.index)) put(ASKS.byphone, false);
    // A number to call that isn't the help line real notices list ("Questions? Call...", "to get a claim form by mail"):
    // the checker can't tell whose it is.
    const num = phoneIn(sentence), upTo = num ? sentence.slice(0, cl[clauseAt(num.index)].end) : "";
    // A pretext in the sentence before or after counts too ("Your claim was flagged. Questions? Call...").
    let helpMoney0;
    const helpMoney = () => (helpMoney0 !== undefined ? helpMoney0 : (helpMoney0 = HELP_MONEY.test(sentence) || [n, n - 1, n - 2, n + 1].some(pretextAt)));
    if (num && !phoneHere && !own1 && CALL_VERB.test(sentence.slice(Math.max(0, num.index - 60), num.index)) && (helpMoney() || (!HELP_LINE.test(upTo) && !ACT_OK.test(upTo) &&
      !/^\W*(?:questions?|need help|help|more information)\W*$/.test(prevSentence)))) {
      // (G8) A number to call only advises, unless the call is tied to the claim or the payment: in its own sentence
      // ("Call ... to avoid denial", "for help with the appeal", "The last step is a call to ..."), or next to a claim's
      // problem with nothing that makes it a help line ("Your claim was selected for audit. Call ...").
      const helpCue = (HELP_LINE_CUE.test(sentence) || /^\W*(?:questions?|need help|help|more information)\W*$/.test(prevSentence)) && all.some(x => x && ON_SITE_STEP.test(x));
      const tieNear = [n - 1, n - 2, n + 1].some(k => k >= 0 && k < all.length && all[k] && CLAIM_TIE.test(all[k]) && /\byour (?:claim|payment|award|check|account|refund|funds?|deposit)\b|\byou\b/.test(all[k]));
      put(HELP_MONEY.test(sentence) || CLAIM_TIE.test(sentence) || (tieNear && !helpCue) ? ASKS.callclaim : ASKS.callnum, false);
    }
    // "Our agent Mark will call you tomorrow from 1-888-...": a caller the message announces.
    const callMe = CALLS_YOU_ANY.exec(sentence);
    if (callMe && !own1 && (CHAN_PERSON.test(sentence) || num || /\bwhen (?:we|they|he|she)\s+calls?\b/.test(sentence)) && state(callMe.index) !== "negated" && !warnAt(callMe.index)) {
      put(ASKS.callsyou, false);
      // A caller who'll want a card, an account, a login or an ID: the scam itself.
      if (DETAIL_ANY.test(sentence) || /\b(?:card|account|routing|banking|login|pin|password|ssn|social security)\b/.test(sentence)) put(ASKS.byphone, false);
    }
    // Money. Each place the reader is told to pay, the fee is required, or a scam's fee is named with its amount.
    let payHere = false;
    // A warning only describes a fee when it doesn't state one: never with an amount or a fee only scams charge ("the $5
    // release fee"), and it's never a reason to call the message reassuring.
    const feeStated = /\$\s?\d|\d\s?(?:dollars|usd|euros?)\b|[€£]\s?\d/.test(sentence) || FEE_SYN_NOUN.test(sentence);
    // "Beware of missing out by not paying the $5 release fee": a negation doesn't make a named scam fee with its amount
    // a warning either.
    const scamFee = /\$\s?\d[\d,]*(?:\.\d{1,2})?\s+(?:\w+\s+)?(?:release|activation|unlock(?:ing)?|clearance|courier|customs|redemption|escrow|bond|reissue|notary)\s+(?:fees?|charges?|costs?|payments?)\b|\b(?:release|activation|unlock(?:ing)?|clearance)\s+(?:fees?|charges?)\s*(?:of|:)?\s*\$\s?\d/.test(sentence);
    // "There's no fee to file" is a good sign only in a sentence that names no amount: "Without the $25 fee..." isn't one.
    const noFee = () => { if (!/\$\s?\d|\d\s?(?:dollars|usd|euros?)\b|[€£]\s?\d/.test(sentence)) put(ASKS.fee, true); };
    const postageOnly = postageOnlyIn(sentence);
    // Postage to mail the claim form: said once, as what it is.
    if (postageOnly && !warnAt(sentence.search(POSTAGE)) && state(sentence.search(POSTAGE)) !== "negated") put(ASKS.postage, false);
    const fee = (i, st) => {
      if (st === "negated" && !scamFee) { noFee(); return; }
      if (st !== "negated" && warnAt(i) && !feeStated) return;
      // Postage to mail a paper claim form ("You are responsible for the postage"): a cost of mailing, not paying to get
      // paid. Still nothing the checker can vouch for.
      if (postageOnly) { put(ASKS.postage, false); return; }
      put(ASKS.fee, false); payHere = true;
    };
    for (const m of sentence.matchAll(PAY_VERB)) {
      // What's paid: up to a purpose ("to receive your payment") or the end of the clause.
      const c = cl[clauseAt(m.index)], pre = preOf(c, m.index),
        postFull = sentence.slice(m.index + m[0].length, Math.min(c.end, m.index + m[0].length + 80)),
        post = postFull.split(/\b(?:to (?:receive|get|claim|release|collect|unlock|speed|process|redeem|activate|confirm|verify)|so (?:that )?(?:we|you|it))\b/)[0];
      // "Make your payment election", "submit your payment choice": choosing how to be paid.
      if (/payment|payout|election|preference/.test(m[0] + postFull.slice(0, 30)) && /^\s*(?:(?:your|a|the|an)\s+)?(?:(?:payment|payout)\s+)?(?:elections?|methods?|choices?|options?|preferences?|selections?)\b/.test(m[0].replace(/^\S+\s*/, "") + postFull)) continue;
      const st = state(m.index);
      if (st === "negated") { if (!scamFee && (MONEY_OBJ.test(post) || /^\s*(?:anything|anyone|money|a fee|any fee)/.test(post))) noFee(); continue; }
      const verb = m[0].split(" ")[0];
      if (!(st === "threat" || st === "demand" || toReader(pre, verb, beforeOf(c)))) continue;
      // "If you hire your own lawyer, you must pay that lawyer yourself": what a lawyer costs is between the two of them.
      if (/^\s*(?:for\s+)?(?:that|this|the|your|a|an|any|their|those|these|such)?\s*(?:own\s+)?(?:lawyers?|attorneys?|counsel)\b/.test(postFull)) continue;
      // "If you transfer your payment to your bank": the reader's own money, to the reader's own account.
      if (/^(?:transfer|transferring|deposit|depositing|move|moving|send|sending)/.test(verb) && OWN_MONEY_MOVE.test(postFull)) continue;
      // "Deposit or cash your check promptly": the reader's own check.
      if (/^deposit/.test(verb) && /^\s*(?:or (?:cash|deposit)\s+)?(?:it|them|yours|(?:your|the|each|any)\s+(?:(?:settlement|paper|award|reissued|replacement)\s+)?(?:checks?|payments?))\b/.test(postFull)) continue;
      const wired = verb === "wire" || verb === "wiring", paying = /^pay(?:ing)?$/.test(verb);
      if (paying && BARE_PAY.test(postFull) && !RECEIVE.test(postFull)) { fee(m.index, st); continue; }
      if (paying && TAX_DESC.test(post) && !TAX_NOW.test(postFull)) continue;
      const sends = /^(?:send|sending|submit|submitting|enclose|enclosing|mail|mailing|forward|forwarding)$/.test(verb);
      if (sends && DOC_OBJ.test(post)) {
        if (!DOC_PLUS_MONEY.test(stripThresholds(post))) continue;
      } else if (sends && /^\s*(?:the |your |a )?(?:total |full )?(?:amount|sum|total)\b(?!\s+(?:due|owed|owing|outstanding|requested|required|of \$))/.test(post)) continue;
      else if (!MONEY_OBJ.test(m[0].slice(verb.length) + stripThresholds(post)) && !P2P_RE.test(post) && !(wired && /^\s*(?:back\s+)?(?:the|money|funds|it|them|\$)/.test(post))) continue;
      if (FEE_EXCL.test(post.slice(0, 40))) continue;
      fee(m.index, st);
      if (wired || P2P_RE.test(post) || (P2P_RE.test(pre) && !RECEIVE.test(pre))) put(ASKS.paymethod, false);
    }
    const applyDesc = applyDescribed(sentence);
    for (const m of scanAll(FEE_OBLIG, sentence)) {
      const ct = clauseText(m.index);
      // "PayPal may charge a small fee to move your payment to your bank": an app's own fee for a way of getting paid.
      if (thirdFeeIn(ct) && !/\b(?:to (?:us|our)|releas\w*|unlock\w*|required|due|you must)\b/.test(ct)) continue;
      const takes = /^(?:we|they|i|our|the)\b/.test(m[0]) && /\b(?:take|takes|accept|accepts|collect|collects|process|processes)\b/.test(m[0]);
      if (!takes && FEE_EXCL.test(sentence.slice(Math.max(0, m.index - 20), m.index + m[0].length))) continue;
      // (G10) What's required is a document about the fees ("Documents showing what you paid in rent and late fees are
      // needed", "Receipts for the fees you paid are required"): a deficiency letter's proof, not a fee to pay.
      if (feeDocumented(sentence.slice(Math.max(0, m.index - 120), m.index), m[0])) continue;
      { const f = /\b(?:fees?|charges?|costs?)\b/.exec(m[0]); if (f && feeSubject(sentence, m.index + f.index + f[0].length)) continue; }
      // ("The Settlement Administrator will take the fees awarded by the Court from the settlement fund": the fund's.)
      if (takes && (RF_FUND.test(sentence) || RF_CASE.test(sentence)) && !SENT_FIRST.test(sentence)) continue;
      const st = state(m.index);
      // "There is a processing fee for each online order", "a fee applies to every ticket": what the case is about.
      // "Card fees may apply": what a way of getting paid costs.
      // "The administrator charges claimants a modest fee": charging the class is a demand, not a description.
      const ctDesc = ct.replace(m[0], " ").replace(/\bcharg\w*\s+(?:to\s+)?(?:you|claimants?|class members?|members?|recipients?|winners?|each|every|all)\b/g, " ");
      if (st !== "negated" && st !== "demand" && /^(?:there |\$|refundable|small|one-time|nominal|tiny|modest)|appl(?:y|ies)\b|charged\b|accept/.test(m[0]) && FEE_DESC.test(ctDesc)) continue;
      // "Costa's promise to repair sunglasses for a nominal fee": a fee the case is about, said in a lawsuit's words or
      // in the record's own text.
      if (st !== "negated" && st !== "demand" && /^(?:refundable|small|one-time|nominal|tiny|modest)/.test(m[0]) && !/\$\s?\d|\d\s?(?:dollars|usd)\b/.test(m[0]) &&
        (PROMISE_DESC.test(sentence) || own.joined.includes(m[0]))) continue;
      if (st !== "negated" && st !== "demand" && /appl(?:y|ies)\b/.test(m[0]) && applyDesc) continue;
      fee(m.index, st);
      if (st !== "negated" && P2P_RE.test(ct) && !RECEIVE.test(ct)) put(ASKS.paymethod, false);
    }
    for (const re of [FEE_AMOUNT, FEE_LABEL, FEE_OWED, FEE_WORDS]) for (const m of scanAll(re, sentence)) {
      const ct = clauseText(m.index);
      if (FEE_EXCL.test(sentence.slice(Math.max(0, m.index - 20), m.index + m[0].length + 10))) continue;
      const st = state(m.index);
      // A release, activation, unlock or clearance fee is one only scams charge: words like "caused" or "includes" don't
      // make it something the case is about, unless the person paid it or was charged it.
      const pure = /\b(?:release|activation|unlock(?:ing)?|clearance)\b/.test(m[0]) && !/\b(?:paid|charged|refund\w*|reimburs\w*|overcharg\w*|you were|did you)\b/.test(ct);
      if (st !== "negated" && st !== "demand" && !pure && FEE_DESC.test(ct)) continue;
      fee(m.index, st);
    }
    // A fee the reader is charged, by whatever name ("the $25 administrative fee applies to each claim").
    // (A fee readerFees finds under a negation is one "not received" or "never paid": owed.)
    for (const i of readerFees(sentence, { cl, clauseAt, state, beforeOf }, warnAt)) { const st = state(i); fee(i, st === "negated" ? "demand" : st); }
    // (G8) An amount the reader pays, with who gets it or how it's taken ("a $70 administration fee will be collected over
    // the phone", "payable to settlement.admin@gmx.com", "charged to your card", "deducted from your bank account",
    // "collected by our agent at delivery"), and a share of the lawyers' costs the reader is to pay or advance: whatever
    // it's called, the reader pays it.
    if (/\$\s?\d|\d\s?(?:dollars|usd)\b|\d\s?%/.test(sentence)) {
      const col = FEE_COLLECT_HINTS.some(x => sentence.includes(x)) ? FEE_COLLECT.exec(sentence) : null;
      if (col && FEE_THING.test(sentence) && state(col.index) !== "negated" && !warnAt(col.index) && !/\b(?:from|out of) (?:the )?(?:net |gross )?(?:settlement )?fund\b/.test(sentence)) fee(col.index, "plain");
      const cs = ["counsel", "attorney", "lawyer", "legal", "litigation"].some(x => sentence.includes(x)) && ["share", "portion", "part", "contribut", "reimburse", "advance", "pay"].some(x => sentence.includes(x)) ? COUNSEL_SHARE.exec(sentence) : null;
      if (cs && COUNSEL_PAY.test(sentence) && state(cs.index) !== "negated" && !warnAt(cs.index) && !/\b(?:paid|deducted|come|comes|taken|drawn) (?:\w+ ){0,2}?(?:from|out of) (?:the )?(?:net |gross )?(?:settlement )?fund\b|\b(?:court|judge) (?:will|must|may|shall) (?:approve|decide|award|determine)\b/.test(sentence)) fee(cs.index, "plain");
    }
    // An amount the words around it make a cost: "requires a $20 deposit", "for just $9.99", "costs $9.99", "$4.99
    // shipping", "pending a $10 verification", "a small payment of $9". Not one the person paid or was charged, gets, or a
    // fund's size.
    for (const m of sentence.matchAll(/\$\s?\d[\d,]*(?:\.\d{1,2})?(?!\d|[\d,.]*\s*(?:million|billion|m\b|k\b))/g)) {
      const prev = sentence.slice(Math.max(0, m.index - 40), m.index), next = sentence.slice(m.index + m[0].length, m.index + m[0].length + 40);
      const cost = /^\s*(?:one-time\s+|small\s+)?(?:fees?|charges?|costs?|deposit|shipping|postage|handling|processing|verification|confirmation|activation|release|unlock\w*|tax(?:es)?|dut(?:y|ies)|clearance|courier|insurance|premium|admin\w*|tips?|donations?|gratuit\w*|contributions?|expedit\w*|rush)\b/.test(next) ||
        /\b(?:activate|unlock|release|claim|secure|confirm|verify|redeem|reserve|hold|lock)\b[^.]{0,30}\bwith\s+(?:a\s+|an\s+|the\s+)?(?:quick\s+|small\s+|simple\s+|one-time\s+|tiny\s+|nominal\s+|modest\s+)?$/.test(prev) ||
        /\b(?:requires?|required|requiring|need|needs|needed|due|pending|costs?|(?<!are |were |is )owe|for (?:just|only|a small)|fee of|charge of|cost of|deposit of|tax of|postage of)\s*[:=-]?\s+(?:a\s+|an\s+|the\s+|of\s+|just\s+|only\s+|another\s+|small\s+)*$/.test(prev) ||
        /\b(?:requires?|required|needs?|needed|must|make|send|submit|owe|due|after)\b[^.]{0,25}?\bpayment of\s+$/.test(prev);
      if (!cost) continue;
      const near = prev.slice(-30) + " " + next.slice(0, 40), st = state(m.index);
      if (st === "negated") { noFee(); continue; }
      if (FEE_DESC.test(near) || FEE_EXCL.test(near) || /\b(?:more than|over|at least|less than|under|spent|bought|purchased|lost|losses|reimburs\w*|out-of-pocket|documented|worth|value)\b/.test(near)) continue;
      fee(m.index, st);
    }
    for (const m of sentence.matchAll(FEE_MENTION)) {
      if (FEE_EXCL.test(sentence.slice(Math.max(0, m.index - 30), m.index + m[0].length + 15))) continue;
      const st = state(m.index);
      if (st === "negated") { if (!scamFee) noFee(); }
      else if (st === "demand") fee(m.index, st);
    }
    // "No fee to file, only a $9.99 expedite charge", "never share your PIN with anyone except our agent": a warning
    // that makes an exception.
    const negAt = firstNegation(sentence);
    if (negAt >= 0) {
      const rest = sentence.slice(negAt, negAt + 300);
      if (warnAt(negAt)) { /* a warning that lists what scams say */ }
      else if (EXCEPT_AMOUNT.test(rest)) { if (!payHere) put(ASKS.exception, false); payHere = true; }
      else if (EXCEPT_WHO.test(rest) && !EXCEPT_OK.test(rest)) put(ASKS.exception, false);
      else if (EXCEPT_RE.test(rest) && !EXCEPT_OK.test(rest)) put(ASKS.exceptionmeh, false);
    }
    // The net under all of the above: a fee, or a payment app or crypto, that nothing explains (not a fee the case is
    // about, not the fund's costs, not a way to get paid). It doesn't make a scam, but it does keep a match from showing.
    const feeOpen = () => !found.has("fee") || found.get("fee").negated;
    if (feeOpen() && !applyDesc) {
      const askless = /\?\s*$/.test(sentence) || /\b(?:fund|receipts?|statements?|records?|proof|losses)\b/.test(sentence) || (thirdFeeIn(sentence) && !/\b(?:to (?:us|our)|releas\w*|unlock\w*|required|due|you must)\b/.test(sentence));
      // "Payment can be expedited for a small administrative cost": one fee the reader is charged.
      const one = FEE_ONE.exec(sentence);
      if (one && !askless && state(one.index) !== "negated" && !warnAt(one.index)) put(ASKS.money, false);
      for (const m of sentence.matchAll(/\b(?:fees?|charges?|postage|deposit)\b/g)) {
        if (askless) break;
        const near = sentence.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60), ct = clauseText(m.index);
        // Only a fee in general ("a fee", "the small fee", "a processing fee"): "ATM fees" and "credit freeze fees" name
        // what a case is about or a loss to claim. Questions, the fund, and records of losses aren't requests either.
        if (m[0] === "postage" && postageOnly) continue;  // said above, as postage
        const word = (sentence.slice(Math.max(0, m.index - 40), m.index).match(/([a-z$\d.,'-]+)\s*$/) || [])[1] || "";
        if (word && !/^(?:a|an|the|this|that|your|any|small|one-time|refundable|nominal|required|mandatory|tiny|modest|processing|release|handling|activation|verification|clearance|shipping|filing|expedite|expedited|rush|admin\w*|\$[\d.,]+)$/.test(word)) continue;
        if (/^charges?$/.test(m[0]) && !/\$\s?\d|\bpay|\bfee/.test(ct)) continue;  // "in charge of", "charges were dropped"
        if (m[0] === "deposit" && (/\bdirect deposit|deposit (?:it|your|the|checks?|payments?)|(?:cash|deposit) or (?:cash|deposit)|security deposit/.test(near) || !/\$\s?\d|\bpay|\bsend/.test(ct))) continue;
        if ((FEE_EXCL.test(near) && !FEE_ONE.test(near)) || FEE_DESC.test(ct) || state(m.index) === "negated" || warnAt(m.index)) continue;
        if (/^(?:nominal|modest|small|tiny)$/.test(word) && PROMISE_DESC.test(sentence)) continue;  // "Costa's nominal fee promise"
        if (/\b(?:docket|pacer|court records?)\b/.test(near)) continue;  // the court's own fee to read its records
        // "The fee-sharing agreement among Class Counsel", "the fee award", "a fee petition": the lawyers' fees.
        if (/^fees?$/.test(m[0]) && /^(?:-|\s)(?:sharing|shifting|split|awards?|petitions?|motions?|applications?|requests?)\b/.test(sentence.slice(m.index + m[0].length, m.index + m[0].length + 14))) continue;
        put(ASKS.money, false); break;
      }
    }
    // An amount next to "due", "fee", "payment of", "upon receipt", "enclose", "submit", "tip", "expedited"... that no
    // word makes a payout, a threshold or a loss: the checker can't place it, so no match.
    if (feeOpen() && !own1) for (const m of scanAll(AMOUNT_ANY, sentence)) {
      let left = sentence.slice(Math.max(0, m.index - 40), m.index), right = sentence.slice(m.index, m.index + m[0].length + 40);
      // A parenthesis bounds the window, unless the amount is the thing in it ("express processing ($9.99)").
      const inParens = left.lastIndexOf("(") > left.lastIndexOf(")") && /^[^()]*\)/.test(right);
      left = left.slice(Math.max(left.lastIndexOf(";"), inParens ? -1 : Math.max(left.lastIndexOf("("), left.lastIndexOf(")"))) + 1);
      const end = right.slice(m[0].length).search(inParens ? /;/ : /[;()]/);
      if (end >= 0) right = right.slice(0, m[0].length + end);
      const win = left + right, base = m.index - left.length;
      if (/^\$/.test(m[0]) && Number(m[0].replace(/[^\d.]/g, "")) >= 100000) continue;  // a fund's size, not a fee
      if (AMOUNT_DESC.test(win) || FEE_EXCL.test(win) || state(m.index) === "negated" || warnAt(m.index) || (PAYOUT_STATE.test(win) && !A_STRONG.test(win.replace(PAYOUT_APPS, " ")))) continue;
      // The reader's own payment with its amount ("Enclosed is your settlement check for $12.36"), where nothing asks the
      // reader to pay, owe or send anything.
      if (PAYOUT_AMT.test(win) && !moneyRisk(sentence)) continue;
      let hit = false;
      for (const q of win.matchAll(AMOUNT_CUE)) if (state(base + q.index) !== "negated") { hit = true; break; }
      if (hit) { put(ASKS.money, false); break; }
    }
    const p2pAny = RECEIVE.test(sentence) || /\b(?:receive|get paid|be paid|(?:pay|send|paid to|sent to) you|(?:if|when) you (?:chose|choose|selected|picked|elected)|(?:has|have) been (?:sent|issued|deposited|mailed|paid)|paid (?:by|via|with|through|using)|payments? (?:by|via|through)|payments? (?:will|would|can|may) be (?:made|sent|issued|paid)|(?:made|sent|issued) (?:by|via|through)|(?:digital|electronic) (?:payment|option)s?|offer(?:s|ed)?|options?|choices?|choose|pick|select|prefer|account|statements?)\b/.test(sentence);
    // A gift card the case is about (bought, drained, its number on the claim form), not one used to pay.
    const giftDesc = /\b(?:bought|buy|purchased?|purchasers?|buyers?|owners?|eligible|refunded|drain\w*|balance|tamper\w*|activat\w*|redeem\w*|issued|sold|sells?|selling|sale|providers?|compan(?:y|ies)|retailers?|brands?|you (?:received|got)|holders?|packaging|fraud|stolen|settlement|lawsuit|class action|case|card numbers?|\d+-digit|front and back)\b/.test(sentence);
    for (const m of sentence.matchAll(/\b(?:zelle|venmo|cash ?app|paypal|apple pay|google pay|chime|western union|moneygram|bitcoin|btc|crypto\w*|usdt|tether|ethereum|money orders?|wire transfers?|(?:apple|itunes|google play|steam|amazon|ebay|target|walmart|vanilla|visa|razer gold|sephora|best buy)? ?gift ?cards?|green ?dot)\b/g)) {
      if (p2pAny || payoutList(sentence) || EXPOSURE.test(sentence) || /\b(?:alleg\w*|the (?:lawsuit|complaint|case) (?:says|claims|alleges|is about)|accus\w*|contends?)\b/.test(sentence) || (thirdFeeIn(sentence) && !/\b(?:to (?:us|our)|releas\w*|unlock\w*|required|due|you must)\b/.test(sentence))) break;
      if (/gift|green/.test(m[0]) && (own1 || giftDesc)) continue;
      // (G11) The one way left after a refusal ("We don't accept credit cards, only Zelle to 555-..."): the way to pay.
      if (state(m.index) === "demand" && !warnAt(m.index)) { put(ASKS.paymethod, false); break; }
      // "A one-time Apple gift card verification is required": a gift card as the way to pay or verify.
      if (/gift|green/.test(m[0]) && /\b(?:required|needed|must|verif\w*|done with|via|using|pay|pays|paying|fee|charge)\b/.test(sentence) && state(m.index) !== "negated" && !warnAt(m.index)) { put(ASKS.paymethod, false); break; }
      if (state(m.index) === "negated" || warnAt(m.index)) continue;
      if (found.has("paymethod") || (found.has("fee") && !found.get("fee").negated)) break;
      put(ASKS.money, false); break;
    }
    // Gift cards, wire transfers, crypto: buying or sending them for someone, or paying through them.
    for (const m of sentence.matchAll(GIFT_VERB)) {
      const c = cl[clauseAt(m.index)], pre = preOf(c, m.index), post = sentence.slice(m.index + m[0].length, Math.min(c.end, m.index + m[0].length + 200));
      const st = state(m.index);
      if (st === "negated" || warnAt(m.index)) continue;
      if (!(st === "threat" || st === "demand" || toReader(pre, m[0], beforeOf(c)))) continue;
      if (/^\s*(?:you|it to you|them to you)\b/.test(post)) continue;
      if (GIFT_RE.test(post.slice(0, 60)) || (/^\s*(?:\w+\s+){0,3}(?:the |its |their )?(?:codes?|card numbers?|pins?)\b/.test(post) && GIFT_RE.test(sentence))) put(ASKS.paymethod, false);
    }
    // A fee or a charge paid with a gift card, crypto, a payment app or a wire ("Bitcoin is accepted for the processing
    // fee", "Steam or Razer Gold cards are accepted for the processing charge", "The release fee can be paid with Google
    // Play cards", "Zelle works for the processing fee"): never how a settlement works, whatever the fee is called. Not a
    // fee a bank or an app charges for a way of getting paid ("PayPal may charge a fee to transfer your payment"), a way of
    // getting paid the reader chooses, nor a fee the case is about.
    if (!own1 && !found.has("paymethod") && FEE_MEANS.test(sentence) && /\b(?:fees?|charges?)\b/.test(sentence) && !FEE_MEANS_DESC.test(sentence) && !FEE_MEANS_PAYOUT.test(sentence)) {
      const means = FEE_MEANS.exec(sentence);
      for (const m of sentence.matchAll(/\b(?:fees?|charges?)\b/g)) {
        if (FEE_EXCL.test(sentence.slice(Math.max(0, m.index - 30), m.index + m[0].length + 15)) || /^\s*(?:you|that you|which you|were|was|in charge)\b/.test(sentence.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue;
        if (state(m.index) === "negated" || warnAt(m.index) || state(means.index) === "negated" || warnAt(means.index)) continue;
        put(ASKS.paymethod, false); break;
      }
    }
    // Any way to pay a scam takes, named as the way a fee or money sent to someone is paid (payWay): never how a
    // settlement works. Not a way the reader is paid, a bank's or an app's own fee, or what the case is about.
    // (G11) Nor a list of ways to be paid, however it's broken up ("• Zelle (mobile number you use with Zelle) • direct
    // deposit (ACH) to your bank account • paper check").
    if (!own1 && !found.has("paymethod") && PM_QUICK.test(sentence) && PM_PAYS.test(sentence) && !PM_PAYOUT.test(sentence) && !payoutList(sentence)) {
      const w = payWay(sentence);
      if (w && !PM_CASE.test(sentence) && !FEE_MEANS_DESC.test(sentence) && !thirdFeeIn(sentence) && !RF_FUND.test(sentence) && state(w.index) !== "negated" && !warnAt(w.index)) put(ASKS.paymethod, false);
    }
    // "The $3 verification charge is refundable": a fee paid now and "refunded" later is still paying to get paid.
    const refundable = FEE_REFUNDABLE.exec(sentence);
    if (refundable && !own1 && !FEE_MEANS_DESC.test(sentence) && !FEE_EXCL.test(refundable[0]) && state(refundable.index) !== "negated" && !warnAt(refundable.index)) put(ASKS.fee, false);
    // "Get a $100 Apple card and send us the numbers on the back": a store card bought for someone, read out to them.
    const buyCard =/(?:^|[,;:]\s*|\b(?:please|then|now|first|just|and|you (?:must|need to|should|have to)|to)\s+)(?:buy|purchase|get|pick up|load)\b[^.]{0,40}?\bcards?\b/.exec(sentence);
    if (buyCard && /\b(?:send|text|give|share|tell|read|e-?mail|upload|reply with|forward)\b[^.]{0,40}?\b(?:back|codes?|numbers?|pins?|photos?|pictures?|scratch)\b/.test(sentence) &&
      !warnAt(buyCard.index) && state(buyCard.index) !== "negated") put(ASKS.paymethod, false);
    if (/(?:^|\s)to \$[a-z][a-z0-9_-]{2,}/.test(sentence) && (payHere || /\b(?:send|pay|transfer)\b/.test(sentence))) put(ASKS.paymethod, false);
    // The catch-all: an action tied to getting paid, a person, a chat app, a phone number, an email address or an app,
    // that doesn't name the claim form or the official site.
    const helpHere = (HELP_LINE.test(sentence) || /^\W*(?:questions?|need help|help|more information)\W*$/.test(prevSentence)) && !helpMoney();
    // A QR code, an app, an attachment or a reply code gets its own, plainer reason from analyzeMessage.
    const hiddenHere = QR_CODE.test(sentence) || (may(APP_GET, sentence) && APP_GET.test(sentence)) || ATTACHED.test(sentence) || REPLY_CODE.test(sentence);
    if (!own1 && !helpHere && !hiddenHere && nPut === putAtStart) for (const c of cl) {
      const t = sentence.slice(c.start, Math.min(c.end, c.start + 300)), lead = t.search(/\S/);
      if (lead < 0 || !ACT_HEAD.test(t.slice(lead))) continue;
      const rest = sentence.slice(c.start + lead, c.start + lead + 300);
      if (ACT_OK.test(sentence) || ACT_OK_SITE.test(rest) || state(c.start + lead) === "negated" || warnAt(c.start + lead)) continue;
      // "Add noreply@... to your address book": the gate reads whose address it is.
      if (rest.includes(" to your ") && /\b(?:add|save)\s+(?:\S+\s+){1,4}?to your (?:e-?mail )?(?:address book|contacts?|contact list|safe senders?(?: list)?|approved senders?(?: list)?)\b/.test(rest)) continue;
      if (ACT_PURPOSE.test(rest) || ACT_CHANNEL.test(rest) || PHONE_NUM.test(rest) || /[a-z0-9]@[a-z0-9]/.test(rest)) { put(ASKS.action, false); break; }
    }
    // The net under everything: a sentence that tells the reader to do something with something sensitive, that nothing
    // above placed. It doesn't make a scam; it keeps the green verdict from showing.
    if (!own1 && nPut === putAtStart) {
      const lawyer = LAWYER.test(sentence);
      const plain = claimAcct(sentence.replace(GATE_NOT, m => " ".repeat(m.length)));
      const nounOk = nounJudge(sentence, state);
      // "Nothing in this notice requires you to pay anything": a negation a few words before a request word covers it.
      const gateNeg = i => {
        const c = cl[clauseAt(i)], pre = sentence.slice(Math.max(c.start, i - 100), i);
        for (const n of pre.matchAll(NEG_RE)) {
          if (URGES.test(pre.slice(n.index + n[0].length))) continue;
          const gap = pre.slice(n.index + n[0].length).replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean);
          if (gap.length <= 6 && gap.some(x => ASK_WORD.test(x) || /^(?:must|have|has)$/.test(x))) return true;
        }
        return false;
      };
      let hit = false;
      let nounSeen;
      const anyNoun = () => { if (nounSeen === undefined) { nounSeen = false; for (const m of plain.matchAll(GATE_NOUN)) if (nounOk(m)) { nounSeen = true; break; } } return nounSeen; };
      // "Did you pay with insurance?": a question about the past asks nothing.
      const pastQ = /\?\s*$/.test(sentence) && /^\W*(?:did|were|was|have|had|are|is|do|does)\s+you\b/.test(sentence);
      for (const re of [GATE_VERB, GATE_OBLIG]) for (const m of plain.matchAll(re)) {
        if (hit) break;
        const st = state(m.index);
        if (pastQ || st === "negated" || warnAt(m.index) || gateNeg(m.index)) continue;
        if (/^\s+(?:no|nothing|none|not)\b/.test(sentence.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue;  // "needs no documents"
        const c = cl[clauseAt(m.index)];
        if (re === GATE_VERB) {
          if (!(st === "threat" || st === "demand" || toReader(preOf(c, m.index), m[0], beforeOf(c)))) continue;
          const post = sentence.slice(m.index + m[0].length, m.index + m[0].length + 60);
          // "To receive your check you must first call our verification line": contacting someone to get the money.
          if (/^(?:call|calling|text|texting|contact|reply|replying|respond|responding|message|e-?mail|ring|dm|ping|reach out|write back)$/.test(m[0]) && (MONEY_PURPOSE.test(sentence) || /\b(?:verification|payment|payout|release|disbursement|claims?)\s+(?:line|desk|department|team|center|centre|hotline|agents?|officers?)\b/.test(sentence))) { hit = true; break; }
          // "Venmo our account", "Zelle us": a payment app used as a verb, to someone.
          if (/^(?:venmo|zelle|paypal|cash ?app)$/.test(m[0])) { if (/^\s+(?:us|me|our|them|it|the (?:administrator|agent|office|desk)|@|\$|\d)/.test(post)) { put(ASKS.paymethod, false); hit = false; break; } continue; }
          if (GATE_PAY.test(m[0]) && OWN_MONEY_MOVE.test(post)) continue;
          if (GATE_PAY.test(m[0]) && !lawyer && !TAX_DESC.test(post) && !/^\s*(?:for\s+)?(?:that|this|the|your|a|an|any|their)?\s*(?:own\s+)?(?:lawyers?|attorneys?|counsel)\b/.test(post)) { hit = true; break; }
        } else if (/^charges$/.test(m[0]) && !/^\s*(?:you|claimants?|class members?|members|recipients?|each|every)\b/.test(sentence.slice(m.index + 7, m.index + 30))) continue;
        // "When cardholders use an ATM ..., they must pay a surcharge": what someone else has to do, as the case tells it.
        else if (/^(?:must|need|needs|needed|has to|have to|owes?|owing)$/.test(m[0])) {
          const before = sentence.slice(Math.max(cl[clauseAt(m.index)].start, m.index - 200), m.index).replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean)
            .filter(x => !/^(?:also|first|still|then|now|just|only|each|all|both|always|usually|often|generally|typically|would|will|may|might|also)$/.test(x));
          if (/^(?:they|he|she|cardholders|consumers|people|users|patients|borrowers|banks?|merchants?|retailers?|defendants?|plaintiffs?|lawyers?|attorneys?|counsel|court|judge)$/.test(before[before.length - 1] || "")) continue;
        }
        if (anyNoun()) hit = true;
      }
      if (hit) put(ASKS.unplaced, false);
    }
    lastData = dataAsked; prevSentence = sentence;
    if (memo.size < 5000) memo.set(key, { puts, lastData });
    puts = null;
  });
  // Asking for these over the phone is the scam itself.
  const has = c => found.has(c) && !found.get(c).negated;
  if (has("phone") && BY_PHONE.some(has)) put(ASKS.byphone, false);
  return [...found.values()];
}
// Is this sentence (after a short "Label:" a notice puts before it) part of the record's own text? The rest after the
// label must be one whole sentence of the record's text, or a run of them. The label itself is never the record's text:
// whatever it says ("Call 888-555-0199 now:", "Steam voucher numbers to us:"), it's read as a sentence of its own.
// The record's text as whole sentences in a row (a notice may run several of its list items together), with where
// each starts and ends, so only a run of whole sentences counts, never a piece cut out of one.
function ownSet(own) {
  if (own && own.joined !== undefined) return own;
  // (A sentence is compared without what ends it: a notice puts a full stop after a list item the record writes bare.)
  const list = typeof own === "string" && own ? own.split("\n").map(x => x.replace(/\s+/g, " ").trim().replace(/[.!?;:]+$/, "")).filter(Boolean) : [];
  const starts = new Set(), ends = new Set(); let pos = 0;
  list.forEach(x => { starts.add(pos); ends.add(pos + x.length); pos += x.length + 1; });
  return { joined: list.join(" "), starts, ends };
}
// { own: true, label, rest }: rest is the record's own text and label what's in front of it ("" when nothing is); null
// when the sentence isn't the record's text.
function ownSplit(own, s) {
  const o = ownSet(own);
  if (!o.joined) return null;
  // (Where each of the record's sentences starts, by its first 20 characters, made once per record text: a sentence
  // is looked for only where one of them starts, never searched for through the whole text.)
  if (!o.byStart) { o.byStart = new Map(); for (const i of o.starts) { const k = o.joined.slice(i, i + 20); if (!o.byStart.has(k)) o.byStart.set(k, []); o.byStart.get(k).push(i); } }
  const whole = t => { if (t.length < 20) return false; for (const i of o.byStart.get(t.slice(0, 20)) || []) if (o.joined.startsWith(t, i) && o.ends.has(i + t.length)) return true; return false; };
  const t = s.replace(/\s+/g, " ").trim().replace(/[.!?;:]+$/, "");
  if (whole(t)) return { own: true, label: "", rest: t };
  const lab = /^([^:]{1,40}):\s+/.exec(t);
  if (!lab || !whole(t.slice(lab[0].length))) return null;
  return { own: true, label: lab[1].trim(), rest: t.slice(lab[0].length) };
}
// Where the first "never", "no" or "don't" that governs a request or a fee starts ("no fee", "never ask"), or -1.
function firstNegation(sentence) {
  for (const m of sentence.slice(0, 2000).matchAll(NEG_RE)) {
    if (m[0] === "without" || URGES.test(sentence.slice(m.index + m[0].length, m.index + m[0].length + 40))) continue;
    const rest = sentence.slice(m.index + m[0].length, m.index + m[0].length + 80).replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean);
    let n = 0;
    for (const w of rest) { if (GOV_FILLER.has(w)) continue; if (ASK_WORD.test(w) || NEG_THING.test(w)) return m.index; if (++n >= 3) break; }
  }
  return -1;
}
// Federal case numbers compared without the office prefix: a case reassigned within a district changes
// "4:23-cv-00501" to "3:23-cv-00501", and notices often show both.
const docket = s => { const m = fold(s).match(/\b(\d{1,2}):(\d{2})-?([a-z]{2,4})-?0*(\d{1,6})\b/); return m ? `${m[2]}-${m[3]}-${+m[4]}` : null; };
const SETTLEMENT_WORDS = ["settlement", "class action", "lawsuit", "litigation"];
const SETTLEMENT_STEMS = Object.fromEntries(SETTLEMENT_WORDS.map(w => [w, stems(w).join(" ")]));
function mentions(text, S, hosts) {
  const t = fold(text), st = stems(text), toks = " " + st.join(" ") + " ", flat = t.replace(/[^a-z0-9]/g, ""), tokSet = new Set(st);
  const dk = new Set(); (t.match(/\b\d{1,2}:\d{2}-?[a-z]{2,4}-?\d{1,6}\b/g) || []).forEach(x => dk.add(docket(x)));
  // A claim-form host only one settlement uses identifies it as well as its official site does; a shared one (an
  // administrator's form site used by many cases) doesn't.
  const shared = new Map(); S.forEach(s => claimHostsOf(s).forEach(h => shared.set(h, (shared.get(h) || 0) + 1)));
  const out = [];
  S.forEach(s => {
    const why = []; let score = 0, strong = false;
    const ri = recInfo(s);
    if (s.caseNo) {
      const d = ri.docket, c = ri.flat;
      if ((d && dk.has(d)) || (!d && c.length >= 6 && flat.includes(c))) { score += 10; strong = true; why.push("case number"); }
    }
    const own = [ri.off].concat(ri.claims.filter(h => shared.get(h) === 1)).filter(Boolean);
    if ((hosts || []).some(h => own.some(o => onHost(h, o)))) { score += 8; strong = true; why.push("official website"); }
    const hits = [], hitStems = new Set();
    ri.aliases.forEach(([a, p]) => {
      if (!p || hitStems.has(p) || !tokSet.has(p.split(" ", 1)[0]) || !toks.includes(" " + p + " ")) return;
      // "GoodRx settlement" names the case as surely as a longer alias does.
      // (Read where the alias stands, not by scanning the whole text once a form: a long paste names many aliases.)
      let named = false;
      const q = " " + p + " ";
      for (let at = toks.indexOf(q); at >= 0 && !named; at = toks.indexOf(q, at + 1)) for (const w of SETTLEMENT_WORDS) if (toks.startsWith(SETTLEMENT_STEMS[w] + " ", at + q.length)) { named = true; break; }
      hitStems.add(p); hits.push(a); score += (named || a.length > 6 || p.includes(" ")) ? 2 : 1;
    });
    if (hits.length) why.push(`the words ${hits.slice(0, 3).map(h => `“${h}”`).join(", ")}`);
    if (score >= 2) out.push({ s, strong, score, why });
  });
  return out.sort((a, b) => b.score - a.score);
}
// "Click here", "the button below": a link whose address the pasted text doesn't show, so it can't be checked.
const HIDDEN_LINK = /\b(?:click|tap|press|hit|select)(?:\s+on)?\s+(?:here|below|above|this (?:link|button)|the (?:\w+\s+){0,3}(?:button|link|banner|image))\b|\b(?:link|button)s? (?:below|above)\b|\bfollow (?:the|this) link\b|\b(?:secure|special|personal(?:i[sz]ed)?|unique|verification|payment|payout|claim) link\b|(?<!unsubscribe )\blink (?:in|within|inside|from) (?:this|the|our) (?:e-?mail|message|text|letter|notice)\b/g;
// A link phrase counts as shown only when the address comes right after it: "the File a Claim button at www...", "More
// information is here: www...". "Click here (official site: www...)" and "click here to finish on www..." hide where the
// link really goes: pasted text keeps the words and drops the address behind them.
// "Click the File a Claim button on the website": a button on the site the message names, not a link in the message.
const ON_THE_SITE = /^\s*(?:on|at) (?:the|this|that) (?:official )?(?:settlement )?(?:web ?site|site|claim (?:form|page)|portal)\b(?!\s*[:,]?\s*(?:https?:|www\.|[a-z0-9-]+\.[a-z]{2,}))/;
const SHOWN_AFTER = /^\s*(?:"[^"]{0,40}"\s*|'[^']{0,40}'\s*)?(?:(?:button|link)\s+)?(?:[:\-]\s*|(?:on|at)\s+(?:the\s+)?(?:official\s+)?(?:settlement\s+)?(?:web\s?site|site)?\s*[:,]?\s*)(?:https?:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,})/;
// Addresses written so they can't be followed or checked ("goodrx-payouts dot com", "goodrxpayouts[.]com"), and being
// sent to a search engine to find the site: search results are how look-alike sites get found.
// Each way of writing the dot carries its own spaces: "\s*" in front of "\s+dot" went back through every run of spaces.
// "goodrxclaims . com" and "goodrxclaims. com" count too.
const OBFUSCATED = /\b([a-z0-9][a-z0-9-]{2,62})(?:\s*\[\s*(?:\.|dot)\s*\]\s*|\s*\(\s*(?:\.|dot)\s*\)\s*|\s*\{\s*(?:\.|dot)\s*\}\s*|\s+dot\s+|\s+\.\s*|\.\s+)(com|net|org|info|co|us|io|biz|online|site|xyz|app|claims?|support|help|pro|live|top|vip|shop|cc|me)\b/g;
const OBFUSCATED_ANY_CASE = new RegExp(OBFUSCATED.source, "gi");
const SEARCH_FOR = /\b(?:search|google|look)\s+(?:for\s+|up\s+)?(?:[\w'-]+\s+){0,6}?(?:on|in|using|with)\s+(?:google|bing|yahoo|duckduckgo|the (?:web|internet)|your browser)\b|\bgoogle (?:it|us|them|the site)\b/;
const HIDDEN = [
  ["search", SEARCH_FOR, false, "It tells you to search for a site. Search results are how look-alike sites get found; type the official address yourself."],
  ["click", HIDDEN_LINK, true, "It asks you to click a link or button whose address isn't in the text, so we can't check where it goes. Don't click it; type the official address yourself."],
  ["here", HERE_LINK, true, "It asks you to tap a “here” link whose address isn't in the text, so we can't check where it goes. Don't tap it; type the official address yourself."],
  ["qr", QR_CODE, false, "It asks you to scan a QR code. We can't see where a QR code goes; type the official address yourself instead."],
  ["attached", ATTACHED, false, "It points to an attachment. We can't check attachments, and scams use them to hide links and forms. File only on the official site, typed in yourself."],
  ["app", APP_GET, false, "It asks you to download or install an app. Settlements don't need one; file only on the official site, typed in yourself."],
  ["replycode", REPLY_CODE, false, "It asks you to reply or text a word to get a link or a payment. Real settlements don't pay that way; file only on the official site."]
];
const QR_SAY = HIDDEN.find(x => x[0] === "qr")[3];
const QR_TIED = /\$\s?\d|\b(?:receive|payments?|payouts?|money|funds?|cash|deposits?|refunds?|awards?|checks?|releas\w*|unlock\w*|activat\w*|verif\w*|confirm\w*|bank|(?:debit|credit|gift|prepaid|bank|your) cards?|account numbers?|bank accounts?|log ?in|sign ?in|pay|fee)\b/;
const WORDING = {
  // The best verdict says where the message points, never that it's genuine; the subline always warns.
  real: "Points to the official site of a settlement we list",
  // (The list of what to treat as a scam is the advice's, right under it: "never" below says it once.)
  realSub: "That doesn't prove the message is real: scammers copy real notices. If it asks for a gift card or for anything listed below, treat it as a scam. A claim ID, PIN or confirmation code printed on the notice is normal; enter it only on the official site.",
  // When only an instruction the checker can't place (quoted in the reasons) is left.
  realAsk: "Points to the official site of a settlement we list, with a step we can't check",
  scam: "Warning signs found: treat it as a scam",
  unclear: "Couldn't check this message",
  // What every verdict advises: fees, and the numbers and codes scams ask for. A claim ID and PIN printed on the notice
  // are the exception, entered on the official site; a bank or card PIN never is.
  never: "Never pay a fee, and never give anyone who contacts you a Social Security, bank or debit or credit card number, a password, your bank or card PIN, or a code texted to your phone."
};
// Text without its web and email addresses, a word at a time (a regex over one 60,000-letter word would take seconds).
const dropAddresses = t => t.split(/(\s+)/).map(w => (/\/\/|www\.|@/i.test(w) ? " " : w)).join("");
// A word that mixes English letters with letters from another alphabet or look-alike ones (a Cyrillic "Р" in "Pay", an
// Armenian "օ", a small capital "ᴇ", an IPA "ɑ"): made to slip past filters. Read with accents taken off ("ș" is "s"),
// and letters names use (Latin-1 and Latin Extended-A: "é", "ł", "ı", "ø") don't count; nor do modifier letters ("ʼ").
const OTHER_LETTER = /[^\x00-\u017f]/;
const LETTER_RUN = /[\p{Lu}\p{Ll}\p{Lt}\p{Lo}]+/gu;
const unaccent = t => t.replace(/\u00b5/g, "u").normalize("NFKD").replace(/\p{M}/gu, "");
function mixedScript(t) {
  const x = unaccent(dropAddresses(t));
  if (!OTHER_LETTER.test(x)) return false;
  for (const m of x.matchAll(LETTER_RUN)) if (/[A-Za-z]/.test(m[0]) && OTHER_LETTER.test(m[0])) return true;
  return false;
}
// A character a screen doesn't draw, or draws as a blank, inside a word ("S\uFE0Fend", "P\u3164ay", "fe\u200Be"): made to
// slip past filters. A soft hyphen (which breaks a long word across lines) doesn't count. Each run is read at most a few
// characters long, so a long run costs no more than a short one.
// Words of three or more letters spelled out with dots between them ("p.a.y", "r.e.l.e.a.s.e"); "U.S.", "P.O." and "a.m."
// are two letters.
const DOTTED_WORDS = /(?<![a-z0-9])(?:[a-z]\.){3,}[a-z]?(?![a-z0-9])/i;
const DOTTED_WORDS_G = new RegExp(DOTTED_WORDS.source, "gi");
// A character that changes the direction of the text after it (an override, an embedding or an isolate), inside or right
// after a web address.
const BIDI_CHAR = /[\u202a-\u202e\u2066-\u2069]/g;
const BIDI_IN_LINK0 = /(?:https?:\/\/|www\.|[a-z0-9-]\.[a-z]{2,24})[^\s\u202a-\u202e\u2066-\u2069]{0,200}[\u202a-\u202e\u2066-\u2069]|[\u202a-\u202e\u2066-\u2069][^\s]{0,200}?(?:\.[a-z]{2,24}\b|\/)/i;
// (Read only around each such character, so a long text without one costs one search.)
const BIDI_IN_LINK = { test: t => { for (const m of t.matchAll(BIDI_CHAR)) if (BIDI_IN_LINK0.test(t.slice(Math.max(0, m.index - 220), m.index + 220))) return true; return false; } };
const HIDDEN_IN_WORD = /[A-Za-z\u00c0-\u024f]\p{M}{0,3}[\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]{1,8}[\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}\p{M}]{0,8}[A-Za-z\u00c0-\u024f]/u;
// A sentence written mostly in letters that aren't English ones (another alphabet, small capitals, upside-down letters):
// the checker can't read what it asks. Letters in circles or in bold "math" type are read as the letters they are.
function unreadable(t) {
  const x = unaccent(t);
  if (!OTHER_LETTER.test(x)) return false;
  let latin = 0, other = 0;
  for (const m of x.matchAll(LETTER_RUN)) for (const ch of m[0]) { if (ch.codePointAt(0) <= 0x17f) latin++; else other++; }
  return other >= 4 && other * 10 >= (latin + other) * 3;
}
const UNREADABLE_SAY = "Part of it is written in letters we can't read (another alphabet, or look-alike letters such as small capitals), so we can't check what it says or asks.";
// A Spanish notice's own sentences, read word by word: "Un tribunal autorizó este aviso", "Si usted califica, puede
// recibir un pago", "Para presentar un reclamo, visite <the official site> antes del 11 de diciembre de 2026",
// "Presentar un reclamo es gratis", "¿Preguntas? Llame al 1-888-555-0124". Every word must be one a notice uses to
// describe the case, the class, the deadline, the reader's options and where to file; any other word (paying, sending,
// a code, a card, an account, an agent, an app, a fee, today) leaves the sentence one we can't read. Amounts never pass;
// the only numbers are dates and years. In the gate an address must be the official site (or a court's), and a phone
// number is one only as a help line.
const ES_WORDS = new Set(("a al de del el la las los lo un una unos unas y administrador e o u ni en por para con sin que se si su sus usted ustedes le les es son " +
  "fue sera sido ser estar esta este estos estas ese esa esos esas eso esto como mas muy no ya todo toda todos todas cada cual cuales cuando donde hasta " +
  "desde entre sobre antes despues tambien solo aqui puede pueden podria podrian podra podran debe deben debera tiene tienen tener tenga hay haber ha han " +
  "otro otra otros otras mismo misma algun alguna algunos ningun ninguna ninguno nada cualquier quien quienes usted mas menos le lo durante segun mediante " +
  "aviso avisos notificacion notificaciones acuerdo acuerdos demanda demandas colectiva colectivas colectivo accion acciones clase caso casos tribunal tribunales " +
  "corte cortes juez jueza federal estatal distrito condado circuito superior autorizo autorizado autorizada aprobo aprobado aprobada aprobacion final preliminar " +
  "propuesto propuesta audiencia equidad solicitud abogado abogados abogada demandando demandado demandados demandada demandante demandantes miembro miembros " +
  "grupo derechos derecho legales legal opciones opcion excluirse excluir excluye exclusion objetar objecion objeciones comentar comentarios hacer hace haga " +
  "renunciar renuncia renuncian demandar presentar presente presenten presentarse presentado presentada reclamo reclamos reclamacion reclamaciones formulario " +
  "formularios sitio web oficial pagina linea correo postal electronico fecha fechas limite plazo gratis gratuito gratuita gratuitamente costo cuesta califica " +
  "calificar califican elegible elegibles recibir recibira recibe reciba recibio recibieron pago pagos monto cantidad beneficio beneficios compensacion reembolso " +
  "informacion detalles preguntas pregunta numero telefono visite visitar vaya consulte lea leer copia copias version espanol ingles idioma proceso valido valida validos validas " +
  "nego negado negada transaccion transacciones autorizada autorizadas autorizados compro compraron uso usaron utilizo utilizaron tuvo tuvieron productos producto " +
  "servicios servicio cliente clientes datos personales personal violacion incidente seguridad afectado afectados afectada afectadas vehiculo " +
  "vehiculos dispositivo dispositivos residente residentes unidos estados persona personas individuo hogar fondo total partes parte tribunal decidira decidir " +
  "decide considerara dinero incluye incluyen incluido cubre cubiertos cubierta ofrece ofrecen proporciona solicitar solicite obtener obtenga enero febrero marzo abril " +
  "mayo junio julio agosto septiembre setiembre octubre noviembre diciembre lunes martes miercoles jueves viernes sabado domingo dia dias mes meses ano anos " +
  "nombre domicilio direccion actualizada actualice mantener conserve guarde instrucciones sigue siga seguir hora importante importantes resumen " +
  "completo completa detallado detallada larga reclame si califica nuevamente anteriormente ya necesita necesitara").split(" "));
const ES_HINT = /\b(?:usted|ustedes|acuerdo|demanda|reclamo|aviso|tribunal|visite|para|presentar|preguntas|informacion|espanol|puede|recibir|pago)\b/;
const ES_DATE = /\b\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?:\s+(?:de|del)\s+\d{4})?\b|\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b(?:19|20)\d\d\b/g;
// A help line's own sentence after "¿Preguntas?": "Llame gratis al 1-877-735-6201."
const ES_CALL_LINE = /^\W*(?:llame|llamenos)\s+(?:gratis\s+)?(?:al?\s+)?(?:numero\s+)?(?:gratuito\s+)?(?:<tel>|<phone>|<recphone>|\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})\W*$/;
function spanishOk(t, gate) {
  if (/\bllame|\bllamenos/.test(t) && ES_CALL_LINE.test(t)) return true;
  if (!ES_HINT.test(t) || /[$€£¥₹]/.test(t)) return false;
  if (esDataAsk(t)) return false;
  let x = t.replace(ES_DATE, " ").replace(/\b(?:caso|case)\s+(?:no|num|numero|number)\.?\s*[:#]?\s*[\w:./-]+/g, " ");
  if (gate) {
    if (/<(?:addr|rcpt|own|named|counsel|esp|unsub)>/.test(x)) return false;
    // A phone number: only as a help line ("¿Preguntas? Llame al ...", "Para más información en español, llame al ...").
    if (/<phone>/.test(x) && !/\b(?:preguntas?|informacion|ayuda|espanol|gratuita|gratis|administrador)\b/.test(x)) return false;
    x = x.replace(/<(?:site|gov|recphone|phone)>/g, " ").replace(/\bthe (?:case|settlement administrator)\b/g, " ");
  } else x = x.replace(/(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?/g, " ").replace(/\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, " <tel> "); x = esUnname(x);
  // "llame al <number>" is a help line only with what makes one; any other call is a step we can't check.
  // ("Si tiene preguntas, llame al administrador": the administrator, with no number, is the help line too.)
  if (/\b(?:llame|llamar|llamenos)\b/.test(x) && !(/\b(?:llame|llamar|llamenos)\s+(?:gratis\s+)?al?\s*(?:<tel>|\s*$|administrador(?: del (?:acuerdo|caso|reclamo))?\s*(?:\.|,|$)|\s+(?:(?:mismo|este|ese)\s+)?(?:numero\s*)?(?:gratuito\s*)?(?:\.|,|o\b|y\b|$))/.test(x + " ") && /\b(?:preguntas?|informacion|ayuda|espanol)\b/.test(x))) return false;
  // (A help line about getting paid is a number tied to the payment: "Para informacion sobre su pago, llame al ...".)
  if (/\b(?:llame|llamar|llamenos)\b|<tel>|<phone>|<recphone>/.test(x) && /\b(?:pago|pagos|dinero|cheque|deposito|reembolso|compensacion)\b/.test(x)) return false;
  x = x.replace(/<tel>/g, " ").replace(/\b(?:llame|llamar|llamenos)\b/g, " ");
  if (/\d/.test(x)) return false;
  // A cost only as there being none ("Presentar un reclamo es gratis", "sin costo"); a payment only as one the reader gets.
  if (/\b(?:costo|cuesta)\b/.test(x) && !/\b(?:sin|ningun|ninguno|no hay|no tiene|no cuesta|gratis|gratuito)\b/.test(x)) return false;
  if (/\b(?:haga|hacer|hace|realice|realizar|debe|deben|debera|necesita|necesitara)\b[^.]{0,24}\bpagos?\b/.test(x)) return false;
  const w = x.split(/[^a-z'-]+/).filter(Boolean);
  if (w.length < 2) return false;
  return w.every(v => ES_WORDS.has(v) || esNames.has(v) || (v.length <= 2 && /^(?:v|vs|no|inc|llc|co|sa)$/.test(v)));
}
// The words of the names of the settlements a message names ("Bank of America", "GoodRx"): set for each message. Never
// an English word for money, a card or a detail ("Vanilla gift cards", "Nonbank ATM fees", "debit card"): in a Spanish
// sentence those are what it asks for, not the case's name.
let esNames = new Set(), esPhrases = [];
const esUnname = x => { let y = x; for (const [p, re] of esPhrases) if (y.includes(p)) y = y.replace(re, " "); return y; };
const ES_NAME_DENY = /^(?:cards?|gift|gifts|debit|credit|fees?|surcharges?|charges?|bank|banks|banking|account|accounts|atm|atms|cash|money|pay|payments?|prepaid|checks?|wire|transfers?|codes?|pin|pins|password|login|id|ids|data|security|social|number|numbers|phone|text|email|mail|send|reply|app|apps|wallet|crypto|bitcoin|zelle|venmo|paypal|details|info|information|online|address|birth|license)$/;
// A Spanish sentence that asks for personal or financial details ("presente su nombre, domicilio y datos personales por
// correo electronico", "tenga su nombre y datos personales", "envie su numero de tarjeta") anywhere but the claim form or
// the official site: a request we can't place, never a notice's own sentence.
const ES_DATA = /\b(?:datos|nombre|nombres|domicilio|direccion|fecha de nacimiento|tarjeta|tarjetas|cuenta|cuentas|seguro social|identificacion|licencia|pasaporte|informacion (?:personal|bancaria|financiera|de (?:su )?cuenta)|clave|contrasena|nip|card|cards|account|ssn)\b/;
const ES_GIVE = /\b(?:necesita|necesitara|necesitaran|necesitamos|necesitaremos|requiere|requerira|requerimos|solicita|solicitamos|presente|presenten|presentar|envie|envien|enviar|envienos|mande|manden|mandar|mandenos|proporcione|proporcionar|tenga|tengan|tener|de|denos|dar|diga|diganos|decir|comparta|compartir|confirme|confirmar|verifique|verificar|incluya|incluir|escriba|escribir|responda|responder|facilite|ingrese)\b/;
const ES_FORM = /\b(?:formulario|sitio web|pagina web|en linea)\b|<site>/;
const esDataAsk = x => ES_DATA.test(x) && ES_GIVE.test(x) && !ES_FORM.test(x);
// (G8) Mostly Spanish: at least half its words are Spanish ones (a case's name and an address may be in English).
// (Or, with a mailing address in English after it, at least five Spanish words: "puede enviar el formulario de reclamo por
// correo a: X Settlement, c/o Simpluris, P.O. Box ...".)
const esLike = (w, alone) => { let n = 0; for (const x of w) { if (NOT_ES.has(x)) return false; if (ES_WORDS.has(x) || FOREIGN.has(x) || ES_MORE.has(x)) n++; } return alone ? n >= alone : n >= 3 && n * 2 >= w.length; };
// (Words of the other languages the foreign check knows: a sentence with one isn't read as Spanish.)
const NOT_ES = new Set("und der das ist nicht von zu bitte zahlen sie ihre ihr ein eine einen gebuhr auszahlung vous votre vos pour avec sur une paiement frais nao voce seu sua uma pagamento clique receber".split(" "));
const ES_MORE = new Set(("aviso avisos acuerdo demanda colectiva tribunal reclamo reclamos presentar presente fecha limite sitio web oficial llame gratis " +
  "gratuito numero correo postal apartado cheque opciones opcion metodo excluirse excluir objetar objecion audiencia aprobacion final derechos legales " +
  "elegible recordatorio quedan pocos dias formulario administrador pago pagos enviara enviado elija elegir seleccione puede pueden desea participar " +
  "carta antes despues abogado abogados solicitud autorizo autorizado hacer nada sus nuestro informacion preguntas visite caso envie stop cancelar " +
  "tambien enviar mandar use usar escriba escribanos escribir llamenos visitenos").split(" "));
// What a Spanish notice says in its standard wording, read out before what's left is looked at for money, a detail or a
// channel: getting paid, how ("opciones de pago: PayPal, Venmo, Zelle o cheque"), the mail and its P.O. box, the claim's
// own number and PIN used on the site, a text service's STOP, its standard rates line, and no cost.
const ES_STD = [
  /\b(?:recibir|reciba|recibira|recibiran|obtener|obtenga) (?:un|una|su|el|sus|los) (?:pago|pagos|cheque|compensacion|reembolso)\b/g,
  /\b(?:su|el|sus|los) (?:pago|pagos|cheque|cheques) (?:se )?(?:le )?(?:enviara|enviaran|sera enviado|seran enviados|sera emitido|se emitira|se emitiran|llegara|se depositara|sera)\b/g,
  /\b(?:metodo|metodos|opciones|opcion|forma|formas) de pago\b/g,
  /\bpor (?:el )?correo(?! electronico)(?: postal| regular)?\b|\bapartado postal\b/g,
  /\b(?:envie|responda|conteste|escriba) (?:la palabra )?["'“]?(?:stop|alto|parar|ayuda|help|baja|cancelar)["'”]?(?: (?:para|al) [a-z ]{0,40})?/g,
  /\bpara (?:cancelar|dejar de recibir (?:mas )?mensajes|no recibir mas mensajes|obtener ayuda)\b/g,
  /\b(?:(?:se )?pueden aplicar(?:se)? |puede(?:n)? aplicarse )?(?:tarifas|cargos) (?:de|por|estandar de) (?:mensajes?|msj|texto)(?: y (?:de )?datos)?(?: (?:se )?pueden aplicar(?:se)?)?\b|\bmsj\b/g,
  /\b(?:sin costo|gratis|gratuit[oa]|no tiene (?:ningun )?costo|no cuesta nada|no le cuesta)\b/g
];
const ES_RISK = /\b(?:pague|pagar|paguen|pagando|tarifas?|cargos?|cuotas?|costos?|comision(?:es)?|impuestos?|deposite|depositar|transfiera|transferir|transferencia|dinero|tarjetas?|cuentas?|banco|bancari[oa]s?|contrasenas?|clave|codigos?|pin|nip|seguro social|nacimiento|vencimiento|digitos|reverso|cvv|cvc|identificacion|licencia|pasaporte|datos|informacion (?:personal|bancaria|financiera|de (?:su )?cuenta)|correo electronico|e-?mail|mensajes?|texto|sms|whatsapp|telegram|telefono|telefonic\w*|llame|llamar|llamenos|responda|conteste|agentes?|representantes?|regalo|bitcoin|cripto\w*|zelle|venmo|paypal|liberar|activar|verificar|verifique|confirmar|confirme|horas|hoy|inmediatamente|urgente)\b|\$/;
const ES_PHONE_TIE = /\bpara (?:recibir|liberar|activar|cobrar|confirmar|verificar|proporcionar|dar|reclamar|desbloquear|obtener|procesar)\b/;
function esRisky(sentence) {
  // (Numbers first: "866.978.6221" is a phone number, not a web address.)
  let x = sentence.replace(/\+?1?[\s.-]?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, " <tel> ").replace(/<(?:phone|recphone)>/g, " <tel> ").replace(/(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?/g, " <url> ");
  // (A number to call tied to getting paid is read before "recibir su pago" is read out as standard wording.)
  if (/<tel>/.test(x) && ES_PHONE_TIE.test(x)) return true;
  for (const re of ES_STD) x = x.replace(re, " ");
  if (esDataAsk(x)) return true;
  if (/\b(?:preguntas?|informacion|ayuda)\b/.test(x)) x = x.replace(/\b(?:llame|llamenos|llamar)\s+(?:gratis\s+)?al administrador(?: del (?:acuerdo|caso|reclamo))?\b/g, " ");
  // The claim's own number and PIN, printed on the notice or used on the site.
  x = x.replace(/\b(?:su )?(?:numero de (?:reclamo|aviso|reclamacion)|id de (?:reclamo|aviso)|login id|codigo de confirmacion|pin)\s*:\s*[\w-]+/g, " ");
  if (/<url>|<site>|\bsitio web\b|\ben linea\b|\bformulario\b/.test(x)) x = x.replace(/\b(?:numero de (?:reclamo|aviso|reclamacion)|id de (?:reclamo|aviso)|login id|codigo de confirmacion|pin)\b/g, " ");
  // Ways to be paid, chosen ("elija", "seleccione") with nothing paid.
  if (/\b(?:elija|elegir|seleccione|seleccionar|escoja|opciones|metodo|recibir)\b/.test(sentence) && !/\b(?:pague|pagar|paguen|tarifas?|cargos?|cuotas?|costos?|comision|\$)/.test(x)) x = x.replace(/\b(?:paypal|venmo|zelle|tarjeta (?:virtual|prepagada)|tarjeta virtual prepagada|deposito directo)\b/g, " ");
  // A help line: a number to call with nothing tied to it.
  if (/<tel>/.test(x)) { if (ES_PHONE_TIE.test(x)) return true; x = x.replace(/\b(?:llame|llamenos|llamar)\s+(?:gratis\s+)?(?:al?\s+)?(?:numero\s+)?(?:gratuito\s+)?<tel>/g, " ").replace(/<tel>/g, " "); }
  return ES_RISK.test(x);
}
// Sentences mostly in another language: the checker reads English only.
function foreignSentence(sentence) {
  const w = dropAddresses(sentence).split(/[^a-z']+/).filter(x => x.length > 1);
  // ("Llame hoy.": a short Spanish line that asks.)
  if (w.length < 3) return w.length > 0 && w.some(x => FOREIGN.has(x)) && !spanishOk(sentence, false) && esRisky(sentence);
  if (spanishOk(sentence, false)) return false;
  // (G8) A sentence mostly in Spanish is read as English ones are, for what scams use: only one that still has money, a
  // detail or a way to reach someone once a notice's standard wording is read keeps the green verdict away.
  const esHint = w.some(x => FOREIGN.has(x) || ES_MORE.has(x));
  if (esHint && (esLike(w) || (G_POSTAL.test(sentence) && esLike(w, 5)))) return esRisky(sentence);
  // (A label before it in English or with the case's name: "Acuerdo Toyota airbag control units (...): Su reclamo ha sido
  // aprobado".)
  const ci = esHint ? sentence.indexOf(": ") : -1;
  if (ci > 0) { const tw = dropAddresses(sentence.slice(ci + 2)).split(/[^a-z']+/).filter(x => x.length > 1); if (tw.length >= 3 && esLike(tw)) return esRisky(sentence); }
  const hits = new Set(w.filter(x => FOREIGN.has(x)));
  if (hits.size && esDataAsk(sentence) && w.some(x => !/^(?:a|de|en|no|y|o|u|e|es|se|si|lo|la|un|personal|final|total|federal|legal|hora)$/.test(x) && (FOREIGN.has(x) || ES_WORDS.has(x)))) return true;
  // A heading in both languages ("Notice of Class Action Settlement / Aviso de Acuerdo de Demanda Colectiva"): each side.
  if (hits.size && /\s[\/|]\s/.test(sentence)) { const parts = sentence.split(/\s[\/|]\s/); if (parts.length > 1 && parts.every(p => !foreignSentence(p))) return false; }
  // An English label before a Spanish sentence ("Kroger pharmacy Settlement (2:21-cv-00022): Para presentar un reclamo,
  // visite el sitio web oficial"): the sentence after it.
  const colon = hits.size ? sentence.indexOf(": ") : -1;
  if (colon > 0) {
    const head = dropAddresses(sentence.slice(0, colon)).split(/[^a-z']+/).filter(x => x.length > 1), tail = sentence.slice(colon + 2);
    if (head.length && !head.some(x => FOREIGN.has(x)) && tail.split(/[^a-z']+/).filter(x => x.length > 1).length >= 3) return foreignSentence(tail);
  }
  if (FOREIGN_ASK.test(w.join(" ")) && (hits.size >= 1 || w.length < 12) && !SPANISH_POINTER.test(sentence)) return true;
  if (hits.size < 2 || hits.size / w.length < 0.2) return false;
  return !(SPANISH_POINTER.test(sentence) && !FOREIGN_MONEY.test(sentence));
}
/* ---------- the gate under the green verdict (default-deny) ---------- */
// "Points to the official site of a settlement we list" says only that: its links and contact details lead to the
// official site, and it asks for nothing a real notice doesn't. Every sentence that isn't the record's own text is read
// against the short list of what real notices ask: file or submit a claim, visit or read the official site, keep or use
// the notice ID, update an address, choose how to be paid, call a number the record itself gives, contact the
// administrator, opt out or object, unsubscribe through an email service's own link. A sentence that tells the reader to
// do anything else (in any wording: an unknown verb counts), gives a phone number or a mailing address the record doesn't,
// or names what scams use (an amount or a fee nothing explains, a card, a code, a login, a payment app, a gift card,
// crypto, an app, remote access, a chat app, someone who will call or visit, money sent back, a deadline in hours) keeps
// the verdict at "couldn't check". The list is short on purpose: what isn't on it never gets the green verdict, however
// it's worded. The gate reads the text with each address replaced by where it leads (<site>: the official site, its
// claim hosts or the administrator's own domain; <gov>, <unsub>, <esp>, <counsel>, <named>, <own>; <rcpt>: who the email
// was sent to; <addr>: anything else), and each phone number by whether the record gives it (<recphone>) or not (<phone>).
const PHONE_ALL = new RegExp(PHONE_NUM.source, "gi");
// A number after "Claim ID", "Class Member ID", "Notice No." or "PIN" is a claim number, not a phone number; after "Contact
// number" or "Phone number" it is one, and so is a toll-free number written as one ("1-888-555-0123", "(888) 555-0123").
const ID_LABEL_END = /(?:\bid|\b(?:claim|notice|unique|confirmation|reference|member|claimant|case|docket|order|tracking|serial|policy|identification|control|record|account)\s*(?:number|no\.?|#)|\bno\.?|#|\bpin|\bcode|\bclaim|\bnotice|\bconfirmation)\W{0,3}$/i;
const idNumberAt = (all, off, m) => ID_LABEL_END.test(all.slice(Math.max(0, off - 30), off)) && !/^(?:\+?1[\s.-]?)?\(?8(?:00|33|44|55|66|77|88)\)?[\s.-]\d{3}[\s.-]\d{4}$/.test(m.trim());
// (G11) The first phone number in a text that isn't a labelled ID.
function phoneIn(t) { if (!PHONE_NUM.test(t)) return null; for (const m of t.matchAll(PHONE_ALL)) if (!idNumberAt(t, m.index, m[0])) return m; return null; }
const phoneKey = m => { const d = m.replace(/[^0-9a-z]/gi, "").toUpperCase(); return d.length === 11 && d[0] === "1" ? d.slice(1) : d; };
function gateSubst(text, placeOf, recPhones) {
  const out = String(text == null ? "" : text).normalize("NFC").replace(CHUNK, chunk => {
    const { rs, pieces } = readChunk(chunk);
    if (!rs.length) return chunk;
    // Each address in the word becomes where it leads; the words around it stay ("www.kroger-payouts.com→Pay" is
    // "<addr> Pay"), and so does what ends the sentence.
    const ph = r => (r.unparsed ? "<addr>" : placeOf(r.link));
    const parts = pieces.map((p, i) => {
      let s = "", pos = 0;
      for (const r of rs) if (r.p === i && r.off >= pos) { const pre = p.text.slice(pos, r.off); s += pre + (/[\p{L}\p{N}]$/u.test(pre) ? " " : "") + ph(r); pos = r.off + r.len; }
      return pos ? s + p.text.slice(pos) : p.text;
    });
    const extra = rs.filter(r => r.p === -1).map(ph);
    return parts.join(" ") + (extra.length ? " " + extra.join(" ") : "");
  }).replace(/([a-z0-9)])\.([A-Z][a-z])/g, "$1. $2")  // "You may opt-out.Objections are due": two sentences
    // An address followed by a capitalised word ends a sentence, as sentencesOf reads it ("Official site: https://… Forward
    // the code"): what follows is read on its own, never as part of the official site's sentence.
    .replace(/(<(?:site|gov|own|unsub|esp|counsel|named|rcpt|addr)>)[ \t]+(?=[A-Z]|[\p{So}\p{Sc}\p{Sk}\p{Sm}])/gu, "$1\n")
    // "Official site: https://… then send us the codes": an address given after a label ends its line.
    .replace(/(:[ \t]*<(?:site|gov|own|unsub|esp|counsel|named|rcpt|addr)>)[ \t]+(?=[^\s.,;:!?)\]])/g, "$1\n");
  // (A labelled ID isn't a phone number: idNumberAt.)
  return out.replace(PHONE_ALL, (m, off, all) => idNumberAt(all, off, m) ? m : recPhones.has(phoneKey(m)) ? " <recphone> " : " <phone> ");
}
// A mailing address: a P.O. box, "c/o", a state and ZIP code, or a street address.
const G_POSTAL = /\bp\.?\s?o\.?\s?box\b|\bpost office box\b|\bc\/o\b|,\s*[a-z]{2}\.?,?\s+\d{5}(?:-\d{4})?\b|\b\d{1,6}\s+(?:[a-z0-9.'-]+\s+){0,4}(?:street|st|avenue|ave|road|rd|boulevard|blvd|drive|lane|ln|suite|ste|parkway|pkwy|highway|hwy|plaza)\b/;
// Lists, adverbs and politeness in front of what a sentence tells the reader to do.
const G_FILLER = /^(?:(?:please|kindly|simply|just|then|now|also|first|firstly|next|finally|lastly|today|so|and|or|but|plus|immediately|quickly|promptly|asap|instead|again|additionally|alternatively|otherwise|therefore|still|only|step \d{1,2}|\(?\d{1,2}[.)]|\(?[a-h][.)]|[-*•·]+)[,:]?\s+)+/;
const G_READER = String.raw`(?:you|claimants?|class members?|settlement class members?|members|recipients?|winners?|households?|applicants?|beneficiar(?:y|ies)|payees?|account ?holders?|(?:each|every|any) (?:claimant|class member|member|recipient|household|applicant|beneficiary|payee|account ?holder|person)|all (?:claimants|class members|recipients|applicants))`;
const G_MODAL = String.raw`(?:must|should|shall|need to|needs to|have to|has to|will need to|will have to|'ll need to|'ll have to|are required to|is required to|will be required to|may be required to|may need to|might need to|may have to|may be asked to|will be asked to|are asked to|ought to|had better|can|could|may|might|are able to|will be able to|will want to|'ll want to|want to|will|'ll|would|'d better|'d need to|'d have to|'d want to|'d)`;
const G_SUBJ_MODAL = needy(new RegExp(String.raw`^${G_READER}(?: (?:who|that) [^,;]{1,60}?)?(?: |(?='))(${G_MODAL})(?: (?:also|still|first|then|simply|just|now|only|each|either|always))? `));
// Can, may, will: "you may get a payment" and "you can claim up to $5,000" describe; "you can reply" asks.
const G_PERMIT = /^(?:can|could|may|might|are able to|will be able to|will|'ll|would|'d)$/;
const G_STATE_VERB = /^(?:be|get|receive|qualify|recover|claim|request|seek|lose|remain|stay|see|find|hear|also|still|not|never|automatically|only|each|likely|probably|soon|no)$/;
const G_URGE = needy(new RegExp(String.raw`^(?:(?:do not|don't|dont|never) (?:forget|hesitate|delay|wait|fail|neglect) (?:to )?|remember to |be sure to |be sure and |(?:please )?be so kind as to |(?:would you )?be kind enough to |take a moment to |take the time to |make sure (?:to |that you |you )|feel free to |(?:we|i|they|the (?:settlement )?administrator) (?:strongly )?(?:encourage|urge|recommend|ask|invite|advise|request|remind|need|want|require|would like) (?:you|all claimants|claimants|class members) to |(?:[a-z]+ )?${G_READER} (?:are|is|will be|may be) (?:strongly )?(?:encouraged|urged|advised|invited|asked|requested|required|reminded|expected|instructed|directed) to |it is (?:important|necessary|required|recommended|essential|best|critical|mandatory|advisable) (?:that you |for you to |to ))`));
const G_NEG_START = new RegExp(String.raw`^(?:(?:please )?(?:do not|don't|dont|never|avoid)\b|${G_READER} (?:do not|don't|never|will not|won't|cannot|can't|can not|should not|shouldn't|must not|need not|are not|aren't|will never|do not need|don't need|do not have|don't have|will not need|won't need|are never|may not|might not)\b|(?:no one|nobody|nothing|neither|none)\b)`);
// Verbs a sentence can tell the reader to do something with (an unknown word in front of "the", "your", "us"... counts
// too), and the ones taken for an instruction in the middle of a clause ("To get paid send $5"), which are seldom nouns.
const G_VERBS = new Set(("accept access acknowledge act activate add agree allow answer appeal apply approve arrange ask attach authorize authorise " +
  "avoid beware bring browse buy call cancel cash change chat check choose claim clear click collect come complete confirm connect consult contact " +
  "continue copy cover create dial deliver deposit dm do download drop elect e-mail email enable enclose enroll enrol ensure enter exclude expect " +
  "fax file fill find finish follow forward get give go grant hand have head help hire hit hold hurry include initial input install join keep learn " +
  "let link load locate log login look mail make message meet move note notify object obtain open opt order pay photograph pick ping place post " +
  "prepare present press print proceed provide purchase put reach read receive redeem register reload remember remit renew reply report request " +
  "reset respond retain return review ring run save scan scratch screenshot search secure see select send set settle share ship show sign snap " +
  "speak start stop submit supply switch take talk tap tell text top transfer try type unlock unsubscribe update upload use validate verify view " +
  "visit wait watch wire withdraw write visite vaya llame envie pague responda revert holler shoot furnish disclose mention specify advise inform inbox").split(" "));
const G_MID = new Set(("send pay call text reply respond enter provide confirm verify share download install give wire scan click tap visit " +
  "contact log sign redeem activate unlock buy purchase accept approve grant allow let enable open join add message dm chat dial ring forward " +
  "upload attach include complete fill finish submit go head use choose select keep have bring take get pick collect read see view write email " +
  "e-mail mail tell speak talk meet show follow connect link load scratch photograph screenshot print expect act hurry reach consult hire opt " +
  "object exclude unsubscribe appear learn find type remit transfer deposit return revert furnish disclose").split(" "));
const G_NOT_PREV = new Set(("to you we they i he she it who which that will would can could may might must shall should not never did do does have " +
  "has had be been being is are was were the a an your our my their his her its this these those any each every no of for in on at by with from " +
  "or and nor but rather").split(" "));
// Words that make a known verb a noun ("claim forms", "contact information", "check payments").
const G_NOUNISH = new Set("login signin claim cash check file deposit transfer notice contact return update request report review record order access release change process form stamp email e-mail mail text call payment credit debit refund opt sign log link help support search start".split(" "));
const G_NOUN_AFTER = new Set("id ids number numbers information info details form forms options option payments payment amount amounts date dates deadline deadlines period center centre page status process procedure procedures methods method letter letters notice notices code codes size address addresses list section line lines history type types fee fees rate rates summary instructions portal website site button link links administrator administration agreement program desk team box".split(" "));
const G_AUX = new Set("is are was were will would can could may might must shall should has have had does do did 's".split(" "));
const G_NOT_VERB = new Set(("the a an this that these those your our my his her their its it you we they i he she there here who what which when where why how " +
  "if unless because since although though while as after before until once so but and or nor for from with without in on at by to of about into " +
  "onto over under between during within per via no not never yes thank thanks dear hello hi sincerely regards is are was were be been being am " +
  "will would can could may might must shall should does did has had all each every both either neither some any most many much more less few " +
  "several such other another only also very just still even number case docket mdl civil suite room floor unit page section part chapter " +
  "item version jan feb mar apr jun jul aug sep sept oct nov dec january february march april june july august september october " +
  "november december through throughout upon across against among around toward towards via except including beyond despite like near " +
  "past unlike according regarding concerning nevertheless however therefore thus moreover furthermore meanwhile otherwise whereas " +
  "notwithstanding pursuant hereby herein whereby pin pins tier option ext apt").split(" "));
const G_OBJ_START = new Set("the a an your our us me it them this that these those my his her their any all some every each back out up down off away here now today below above".split(" "));
const gateWords = t => t.split(/\s+/, 4).map(w => w.replace(/^[^a-z0-9<$€£]+|[^a-z0-9>]+$/g, ""));
function gateVerbish(a, b) {
  if (!a || a[0] === "<" || /^[\d$€£]/.test(a) || G_NOT_VERB.has(a)) return false;
  if (/\d/.test(a)) return false;  // "GRX-1234567": an ID, not a verb
  if (G_VERBS.has(a)) {
    // "Review by the court" is a noun; "Verify by text", "Pay by Friday" tell the reader to do something.
    if (b && (G_AUX.has(b) || b === "of" || (b === "by" && G_NOUNISH.has(a)))) return false;
    return !(G_NOUNISH.has(a) && b && (G_NOUN_AFTER.has(b) || /ing$/.test(b) || (/[^su]s$/.test(b) && !G_OBJ_START.has(b))));
  }
  if (/ing$/.test(a) && !/^(?:bring|ring|ping|swing|string)$/.test(a)) return false;
  // A list of who's in starts with what they did ("- Bought a Thinkware dash cam", "- Held a Merrill Edge account").
  if (/^(?:bought|held|paid|lost|got|had|made|sold|sent|spent|took|gave|kept|left|met|owned|leased|lived|was|were|did|went|came|won|drove|rode|wrote|ate|wore|ran|built|grew|fell|felt|heard|became|began|brought|caught|chose|drew|flew|forgot|hid|hit|hurt|knew|laid|led|lent|lit|meant|quit|rose|rang|shut|slept|stood|stole|swam|taught|thought|threw|understood|woke)$/.test(a)) return false;
  if (/(?:[^e]ed|ly|[^su]s|ous|ness|tion|sion|ment|ity|ance|ence|ship|hood|ism|ist|ery|ory|ary|al|ic|ive|ible|able|ful|less)$/.test(a)) return false;
  return !!b && (G_OBJ_START.has(b) || /^[$€£\d]/.test(b));
}
const G_ASK_Q = /^(?:(can|could|will)\s+(?:you|claimants?|class members?)\s+(?:please\s+|kindly\s+|also\s+|just\s+|now\s+)?|(?:would|could|will|can)\s+(?:you|claimants?|class members?)\s+(?:please\s+|kindly\s+)?(?:be (?:able|willing|ready|so kind as) to|like to|love to|want to|wish to|care to|mind|consider|try to)\s+|would\s+(?:you|claimants?|class members?)\s+(?:please\s+|kindly\s+|also\s+|just\s+|now\s+)?|why (?:not|don't you|not just)\s+|how about\s+|what about\s+|(?:do|would) you mind\s+|is (?:now|it|this|today|tonight) a good time to\s+|(?:are|would|will) you (?:be )?(?:able|willing|ready|available) to\s+)/;
const G_WE_NEED = /^(?:we|i|our (?:office|team|desk|department|staff|agents?|specialists?|officers?|partners?)|the (?:settlement |claims )?administrator|the claims (?:office|department|desk|team))\s+(?:(?:will|would|'ll|may|might|must|still|just|also|now|first|only|kindly|simply|then)\s+)*(?:need|needs|require|requires|want|wants|request|requests|ask for|asks for|expect|expects|await|awaits|(?:must|have to|need to) (?:have|receive|get|see|collect|verify|confirm)|are waiting (?:for|on)|are awaiting|look forward to (?:receiving|getting|hearing))\s+/;
const G_STEP_IS = /^(?:the|your|our|one|a|this)\s+(?:(?:next|last|final|only|remaining|one|first|second|third|other|required)\s+)+(?:step|thing(?:\s+(?:to do|left|needed|we need|required))?|requirement|task|action|item|stage)s?\s+(?:is|are|will be|would be)\s+(?:to\s+|for you to\s+)?|^all (?:that )?(?:we|you|i)\s+(?:still\s+|now\s+|really\s+)?need(?:\s+to do)?(?:\s+(?:now|from you))?\s+is\s+(?:to\s+|for you to\s+)?|^what (?:remains|is left|we need|we require|is needed|is required|is still needed)(?:\s+from you)?(?:\s+now)?\s+is\s+(?:to\s+|for you to\s+)?/;
const G_MUST_BE = needy(/\s(must|has to|have to|needs? to|is to|are to|should|shall|is required to|are required to) be (sent|provided|submitted|returned|mailed|e-?mailed|texted|given|answered|confirmed|verified|paid|completed|wired|transferred|delivered|forwarded|uploaded|faxed|deposited|filed|signed|settled|remitted|covered|cleared|called|replied to)\b/);
const G_BASE_OF = { sent: "send", provided: "provide", submitted: "submit", returned: "return", mailed: "mail", emailed: "email", "e-mailed": "email",
  texted: "text", given: "give", answered: "answer", confirmed: "confirm", verified: "verify", paid: "pay", completed: "complete", wired: "wire",
  transferred: "transfer", delivered: "deliver", forwarded: "forward", uploaded: "upload", faxed: "fax", deposited: "deposit", filed: "file",
  signed: "sign", settled: "settle", remitted: "remit", covered: "cover", cleared: "clear", called: "call", "replied to": "reply to" };
const G_READERS_THING = /^(?:(?:a|an|the|this|that|all|any|each|every)\s+(?:\w+\s+){0,2}?)?(?:reply|replies|response|answer|code|pin|passcode|confirmation|verification|deposit|fee|charge|amount|balance|claim forms?|forms?|objections?|requests?(?: for exclusion)?|exclusion requests?|documentation|documents|proof|receipts?|information|details|this (?:e-?mail|message|letter|notice))\b/;
const gateBase = v => { const b = v.slice(0, -3); return G_VERBS.has(b) ? b : G_VERBS.has(b + "e") ? b + "e" : /(.)\1$/.test(b) && G_VERBS.has(b.slice(0, -1)) ? b.slice(0, -1) : b; };
// Clauses: split at ";", ":", a dash, and at a comma or "and", "or", "then" that starts something new (an instruction, a
// subject, "if"...). A clause that only goes on with what someone else does ("Defendants shall pay the amount and deposit
// it") isn't split.
const G_RISKY_VERB = /^(?:send|pay|give|grant|allow|let|reply|respond|text|call|buy|purchase|wire|transfer|provide|enter|share|upload|download|install|confirm|verify|accept|approve|scan|click|tap|email|e-mail|mail|tell|read|bring|load|deposit|return|join|message|dm|log|sign|open|enable|use|get|pick|collect|visit|go|head|contact|reach)$/;
const G_SPLIT = /[;:](?=\s)|\s-+\s|,(?=\s)|\s(?:and then|or else|and|or|then|but|so|plus)(?=\s)/g;
const G_STARTS = /^(?:please|then|also|now|you|we|they|it|he|she|i|there|this|that|if|when|whenever|once|after|before|unless|until|to|in order to|otherwise|which|who|where|while|because|since|although|though|so that|as soon as|never|don't|do not)\b/;
function gateClauses(s) {
  const out = [];
  let start = 0;
  for (const m of s.matchAll(G_SPLIT)) {
    if (m.index < start) continue;
    const hard = /^[;:]$|-/.test(m[0].trim());
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 80).trim().replace(G_FILLER, "");
    if (!hard) {
      // A verb on its own after "or"/"and" shares what follows ("Cash or deposit your check"); one at the end of a list
      // is a word in it ("PayPal, Venmo or check").
      // After a comma or "and", only a verb we know starts an instruction ("Networks, owned by Visa, facilitate...").
      const [a, b] = gateWords(after), prev = s.slice(start, m.index).trim();
      const thenNext = /then$/.test(m[0].trim()) || /^then\b/.test(s.slice(m.index + m[0].length).trimStart());
      if (!(G_STARTS.test(after) || G_URGE.test(after) || ((b || thenNext) && G_VERBS.has(a) && gateVerbish(a, b)))) continue;
      if (/^[a-z-]+$/.test(prev) && G_VERBS.has(prev) && /^\s(?:or|and)$/.test(m[0])) continue;
      // "Networks, owned by Visa, facilitate these transactions and connect the ATM": a plural subject's second verb.
      if (/^\s(?:and|or)$/.test(m[0]) && !G_RISKY_VERB.test(a) && /^(?:they|we|[a-z]+s)\b/.test(prev.replace(G_FILLER, "")) &&
        !/\b(?:you|your|is|was|has)\b/.test(prev) && !/^(?:if|when|to|once|after|before|unless|please)\b/.test(prev)) continue;
      let subj = null;
      for (const x of s.slice(Math.max(start, m.index - 300), m.index).matchAll(SUBJ_MODAL)) subj = x[1];
      if (subj && !READER(subj) && subj !== "class" && !LEAD.has(subj) && !/^(?:members?|please)$/.test(subj) && !G_STARTS.test(after)) continue;
    }
    out.push({ at: start, text: s.slice(start, m.index) });
    start = m.index + m[0].length;
  }
  out.push({ at: start, text: s.slice(start) });
  return out.filter(c => c.text.trim());
}
// What a clause tells the reader to do: the clause from its verb on, and what "by doing", "once you..." add.
// (Made once: a pattern made inside a function is made again on every call.)
const G_COND_READER = new RegExp(String.raw`\b(?:once|after|as soon as|until|unless|before) ${G_READER} (?:have |had |first |also )?([a-z]+)\b(.{0,160})`, "g");
function directivesIn(c) {
  const out = [];
  const t = c.trim().replace(/[.!?;:,]+$/, "").replace(/^(?:<[a-z]+>[\s,]*)+/, "").replace(G_FILLER, "");
  // Every "by doing" in an instruction, or after "you", is read, so a verb we don't know is one we can't place. (In
  // "Costa breached the warranty by charging consumers", someone else does it.)
  const directed = G_URGE.test(t) || G_SUBJ_MODAL.test(t) || gateVerbish(...gateWords(t));
  for (const m of t.matchAll(/\bby ([a-z]{3,}ing)\b(.{0,160})/g)) if (!/^(?:being|nothing|something|everything|anything|morning|evening)$/.test(m[1]) && (directed || /\b(?:you|your)\b/.test(t.slice(0, m.index)))) out.push(gateBase(m[1]) + m[2].split(/,?\s+(?:or|and)\s+(?=by\b)|;/)[0]);
  if (may(G_COND_READER, t)) for (const m of t.matchAll(G_COND_READER))
    if (G_MID.has(m[1])) out.push(m[1] + m[2]);
  // A question that asks the reader to do something is an instruction ("Can you send us $5?", "Would you mind replying
  // with...", "Why not call us back?"); "Can you get more than one payment?" describes, and "Can I object?" asks nothing.
  const q = G_ASK_Q.exec(t);
  if (q) {
    const rest = t.slice(q[0].length), w0 = rest.split(" ")[0];
    if (!(q[1] && G_STATE_VERB.test(w0))) out.push(/ing$/.test(w0) ? gateBase(w0) + rest.slice(w0.length) : rest);
    return out;
  }
  // What "we" need is something the reader is asked for ("We will need your employer's name", "We need you to call"), and
  // so is what "the next step" or "all we need" is.
  const need = G_WE_NEED.exec(t);
  if (need) {
    const rest = t.slice(need[0].length).replace(/^from you\s+/, ""), you = /^(?:you|claimants?|class members?) to\s+/.exec(rest);
    out.push(you ? rest.slice(you[0].length) : "have " + rest);
    return out;
  }
  // "A reply with your SSN completes the claim", "Your quick call to our desk releases it": the reply or call is the ask.
  const reply = /^(?:a|an|your|the|one)\s+(?:(?:quick|short|simple|brief|prompt|single|one-time)\s+)?(?:(?:reply|response|answer)\s+(?=with|containing|including|that includes|giving|stating|to\b)|(?:call|phone call|text|e-?mail|message)\s+(?=to\s+(?:us|me|our|this (?:number|address)|the (?:number|agent|desk|office|team|specialist|officer))\b))/.exec(t);
  if (reply) { out.push("reply " + t.slice(reply[0].length)); return out; }
  if (/^(?:a|an|your|the)\s+(?:(?:quick|prompt|immediate|written|short|timely)\s+)?(?:response|reply|answer|call ?back|callback|confirmation|verification|phone call|call)\s+(?:from you\s+)?(?:is|are|will be)\s+(?:(?:now|still|urgently|kindly|also)\s+)?(?:required|needed|necessary|requested|expected|mandatory|appreciated|essential)\b/.test(t)) { out.push("reply"); return out; }
  // "Your date of birth must be provided by reply", "Claim forms must be submitted by...": what must be done to the
  // reader's things is an instruction to the reader.
  const pass = G_MUST_BE.exec(t);
  if (pass && pass.index <= 80) {
    const subj = t.slice(0, pass.index).trim();
    if (/\byour\b/.test(subj) || G_READERS_THING.test(subj)) { out.push(`${G_BASE_OF[pass[2]] || pass[2]} ${subj}${t.slice(pass.index + pass[0].length)}`); return out; }
  }
  const step = G_STEP_IS.exec(t);
  if (step) {
    const rest = t.slice(step[0].length), w0 = rest.split(" ")[0];
    if (/ing$/.test(w0) && G_VERBS.has(gateBase(w0))) out.push(gateBase(w0) + rest.slice(w0.length));
    else if (G_VERBS.has(w0) && !G_NOT_VERB.has(w0)) out.push(rest);
    else if (/\b(?:you|your)\b/.test(rest)) out.push("have " + rest);
    return out;
  }
  // A question asks nothing; a negation is a warning.
  // ("Have you filed?" asks; "Have your prescription history ready for Mark" tells.)
  if (/\?$/.test(c.trim()) || /^(?:do|does|did|is|are|was|were|can|could|will|would|should|may|shall)\s+(?:i|you|we|they|it|he|she|this|that|there|my|your|the|any)\b/.test(t) ||
    /^(?:have|has|had)\s+(?:i|you|we|they|it|he|she|there)\b/.test(t)) return out;
  if (G_NEG_START.test(t) && !G_URGE.test(t)) return out;
  if (/^(?:don't|do not)\s+miss\s+(?:the|this|your|a|any)\s+deadlines?\b/.test(t)) return out;
  const u = G_URGE.exec(t);
  if (u) { out.push(t.slice(u[0].length)); return out; }
  const sm = G_SUBJ_MODAL.exec(t);
  if (sm) {
    const rest = t.slice(sm[0].length);
    if (!(G_PERMIT.test(sm[1]) && G_STATE_VERB.test(rest.split(" ")[0])) && !/^have (?:been|had|[a-z]+(?:ed|en)|bought|paid|made|held|used|lived|received|filed|got|sent|spent|lost|kept|owned|worked|stayed|visited)\b/.test(rest)) out.push(rest);
    return out;
  }
  // "To get paid send $5", "If you used GoodRx file a claim": the instruction after the purpose or the condition (past
  // the condition's own verb).
  if (/^(?:in order )?to\s|^(?:if|when|whenever|once|after|before|unless|as soon as|until|because|since|while|although|though|where|wherever|whether)\b/.test(t)) {
    const w = t.split(" "), cond = !/^(?:in order )?to\s/.test(t);
    let skipped = !cond;
    for (let k = 2; k < Math.min(w.length, 16); k++) {
      const sub = w.slice(k).join(" ");
      if (G_SUBJ_MODAL.test(sub) || G_URGE.test(sub)) return out.concat(directivesIn(sub));
      if (!skipped && (G_VERBS.has(w[k]) || G_AUX.has(w[k]) || /(?:ed|s)$/.test(w[k]))) { skipped = true; continue; }
      if (/^ha(?:ve|d)$/.test(w[k]) && /(?:ed|en|been)$/.test(w[k + 1] || "")) continue;  // "Criteo have agreed"
      if (/^(?:show|indicate|reflect|suggest|say|list|state|confirm)$/.test(w[k]) && /(?:[^s]s|'s|s')$/.test(w[k - 1])) continue;  // "records show you may be"
      // ("If you received an autodialed or prerecorded call": a word ending in -ed in front makes it a noun.)
      if (G_MID.has(w[k]) && !G_NOT_PREV.has(w[k - 1]) && !/ed$/.test(w[k - 1]) && !/ing$/.test(w[k + 1] || "")) { out.push(sub); return out; }
    }
    return out;
  }
  const w = gateWords(t);
  if (gateVerbish(w[0], w[1])) out.push(t);
  return out;
}
// Free text after a step a court notice describes ("Write to the Court about why you don't like the settlement") never
// names someone to deal with, a text, a call, a code, money or a link (read once, from where it starts).
const G_TRAIL_SAFE = String.raw`(?![^<$]{0,200}\b(?:us|our|we|me|my|i|agents?|team|desk|office|staff|specialists?|representatives?|texts?|calls?|phone|reply|respond|send|pay|paid|codes?|pin|links?|apps?|click|tap|scan|share|give|tell|will|collect|pick|deliver|bring|drop|meet|visit|money|cash|fees?|cards?|bank|account|wire|transfer|gift|whatsapp|telegram|zelle|venmo|paypal|crypto|bitcoin)\b)`;
// What real notices ask, as patterns at the start of an instruction; each is followed only by the endings in G_TAILS.
// "place" means the instruction must say where: the official site, its claim form or an email service's own
// unsubscribe link.
const G_IDS = String.raw`(?:(?:notice|claim|unique|class member|member|confirmation|reference|claimant|log-?in)\s+(?:id|number|code|no)(?:\s+number)?|log-?inid|pin|passcode|pin number)`;
const G_METHODS = String.raw`(?:paypal|venmo|zelle|ach|direct deposit|electronic payment|digital payment|paper check|check|mailed check|virtual (?:prepaid )?(?:card|mastercard|visa)|prepaid (?:card|mastercard|visa)|e-?gift card|amazon)`;
const G_SHAPES = [
  // File or submit a claim.
  [/^(?:file|submit|complete|fill out|fill in|finish|start|make|turn in|apply)(?:\s+(?:for\s+)?(?:(?:a|an|the|your|this|that|one|only one|each|all|any|its|their)\s+)?(?:(?:completed|valid|timely|online|paper|signed|single|separate|new)\s+)*(?:claim forms?|claims?|forms?|benefits?|payments?|it|one|reimbursement))?(?:\s+per\s+(?:person|household|class member))?(?:\s+(?:online|by mail))?/, false],
  [/^(?:send|mail|return|submit|send in|mail in|deliver)\s+(?:(?:(?:a|an|the|your|this|that)\s+)?(?:(?:completed|signed|paper)\s+)*(?:claim forms?|claim|forms?)|it(?=\s+to\s+(?:the\s+)?(?:settlement\s+|claims\s+)?administrator))/, false],
  [/^(?:download|print)\s+(?:one|it|a copy|a (?:paper|printable|blank) (?:copy|claim form|form))\b/, false],
  // Visit, open or type the official site; learn more there.
  [/^(?:visit|go|go online|head|navigate|browse|type|enter|open|see|view|check|use|look|learn more|find (?:out )?more|get more (?:information|details)|find more information|visite|vaya)\b(?:\s+(?:to|at|on|into|in|a))?/, "place"],
  // Read the notice, the FAQ or the settlement agreement.
  [/^(?:read|review|see|view|download|print|find|get|request|obtain|look at|check|examine|refer to)(?:\s+(?:and|or)\s+(?:read|review|see|view|download|print))?\s+(?:(?:a|an|the|this|our|your|more|full|complete|detailed|long[- ]form|short[- ]form|court-approved|official|paper|printed|copy of the|a copy of the|copies of the|frequently asked|important|following)\s+)*(?:notice|notices|faqs?|questions and answers|q&a|settlement agreement|agreement|court (?:documents|orders?|filings)|documents|claim forms?|forms?|instructions|details|information|answers?|order|terms|long-form\.notice|website)\b/, false],
  // Read court records: at the court, or on PACER.
  [/^(?:visit|go to|access|review|see|view|read|search|check)\s+(?:the\s+)?(?:office of the\s+)?(?:clerk|court docket|docket|court records|court files?|court's (?:website|pacer system|docket)|pacer)\b[^<$]{0,200}(?:<gov>[^<$]{0,100})?$/, false, /clerk|docket|court|pacer/],
  // Keep, have or enter the notice and its ID.
  [new RegExp(String.raw`^(?:keep|save|retain|hold on to|have|store|write down|note|use|bring|need|look for|find|locate|enter|include)\s+(?:a copy of\s+)?(?:(?:this|the|your|a|these|those|their)\s+)?(?:${G_IDS}|notice|postcard|letter|e-?mail|message|copy|records?|claim forms?|(?:claim\s+)?confirmation(?:\s+(?:number|e-?mail|code|page))?|them|it|(?:any\s+)?questions)\b(?:\s+(?:and|&)\s+(?:your\s+|the\s+)?${G_IDS})?`), false],
  // Log in with the notice's own IDs ("log in with the LoginID and PIN at the bottom of that email"): what follows must be
  // the IDs, and where they're printed or the official site.
  [new RegExp(String.raw`^(?:log ?in|sign ?in|login|log on)(?:\s+online)?(?=\s+(?:with|using)\s+(?:your\s+|the\s+)?${G_IDS}\b)`), false],
  // Give the notice ID only where you file.
  [new RegExp(String.raw`^(?:provide|give|quote|reference|supply)\s+(?:(?:this|the|your|a|these|those|their)\s+)?${G_IDS}\b(?:\s+(?:and|&)\s+(?:your\s+|the\s+)?${G_IDS})?(?=.*\b(?:file|filing|claim form|website|site|portal|online)\b|.*<site>)`), false, /\bid\b|\bno\b|number|code|pin|passcode|inid/],
  [/^(?:e-?mail|address|phone|contact (?:information|info)|account|card)(?: address)? on (?:file|record)\b/, false],
  // Opt out, object, exclude yourself, or go to the hearing.
  [/^(?:type|enter)\s+(?:it|this|that|the (?:official )?(?:address|web address|url|site|website))(?:\s+in)?(?:\s+(?:into|in)\s+your\s+(?:web\s+)?browser)?(?:\s+yourself)?$/, false],
  [/^attend(?:\s+(?:it|the (?:final (?:approval |fairness )?)?hearing))?(?:\s+(?:in person|at your own expense))?$/, false],
  [/^give up (?:your|any) rights? to sue\b[^<$]{0,100}$/, false, /right/],
  // A court notice's rights and options, as a table ("DO NOTHING: Get no payment. Give up rights.") or in sentences. What
  // follows them may say why or about what, but never who to deal with, a text, a call, a code, money or a link.
  [new RegExp(String.raw`^give up (?:your |any |the |all |some |certain )?(?:legal )?rights?\b${G_TRAIL_SAFE}[^<$]{0,120}$`), false, /right/],
  [/^(?:get|receive) no (?:payment|payments|money|benefits?|settlement (?:payment|benefits?)|compensation)\b(?:\s+from (?:this|the) settlement)?/, false],
  // "Exclude yourself: get no payment, but keep your right to sue": what opting out keeps.
  [new RegExp(String.raw`^(?:keep|retain|preserve|maintain|keep all of|reserve) (?:your |any |the |all |all of your |certain )?(?:legal )?(?:rights?|ability)\b${G_TRAIL_SAFE}[^<$]{0,120}$`), false, /right|abilit/],
  [new RegExp(String.raw`^(?:sue|bring|start|file|pursue|be part of) (?:(?:the|a|any|your|another|separate|other|own|their) )*(?:own )?(?:lawsuit|case|claims?|action|suit)s?\b(?:\s+(?:against|on your own|separately|later|about|over|for)\b${G_TRAIL_SAFE}[^<$]{0,100})?$`), false, /lawsuit|case|claim|action|suit/],
  // A deficiency notice: respond in the weeks it gives, or the claim may be denied; follow the official site's steps.
  [/^respond\s+(?:to (?:this|the|our) (?:notice|letter|e-?mail|request)\s+)?(?:within\s+(?:[1-9]\d|1\d\d)\s+(?:calendar\s+)?days|by\s+(?:[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|the deadline))\b(?:\s+(?:of|from|after)\s+(?:the date (?:of|on) )?(?:this|the|that) (?:notice|letter|e-?mail|deficiency notice))?(?:\s*,?\s+(?:or|otherwise)\s+(?:your|the|this)\s+claim\s+(?:may|will|could|might|can)\s+(?:be\s+)?(?:denied|rejected|disallowed|invalid|deemed (?:deficient|invalid|incomplete)|considered (?:deficient|invalid|incomplete)))?$/, false, /days|by /],
  [new RegExp(String.raw`^follow\s+(?:the|these|those|its|all|any)\s+(?:on-?screen\s+|online\s+|step-by-step\s+|remaining\s+|following\s+)?(?:instructions|directions|steps|prompts)\b${G_TRAIL_SAFE}`), false, /instruction|direction|step|prompt/],
  [new RegExp(String.raw`^write to the court\b${G_TRAIL_SAFE}[^<$]{0,160}$`), false],
  [new RegExp(String.raw`^(?:tell|explain to|inform) the (?:court|judge)\b${G_TRAIL_SAFE}[^<$]{0,160}$`), false, /court|judge/],
  [new RegExp(String.raw`^(?:go|come) to (?:a|the) (?:final )?(?:(?:approval|fairness) )?(?:hearing|court)\b${G_TRAIL_SAFE}[^<$]{0,120}$`), false, /hearing|court/],
  [new RegExp(String.raw`^ask (?:to (?:speak|appear|be heard) (?:in|at|before|to) (?:the )?(?:court|hearing|judge)|the court (?:to|for)|for permission to speak (?:in|at) (?:the )?(?:court|hearing))\b${G_TRAIL_SAFE}[^<$]{0,160}$`), false],
  [new RegExp(String.raw`^(?:remain|stay) (?:in|a member of) the (?:settlement )?class\b${G_TRAIL_SAFE}[^<$]{0,100}$`), false, /class/],
  // Who's in, said as a rule: "You must live in the United States", "be a U.S. resident".
  [new RegExp(String.raw`^(?:be (?:living|alive)(?: and live)?|live|reside|be an? (?:u\.?s\.? |legal |current )?(?:resident|citizen))\b(?:\s+today)?(?:\s+(?:in|within|of)\b${G_TRAIL_SAFE}[^<$]{0,100})?$`), false, /liv|resid|alive|citizen/],
  [/^(?:click|tap|select|press)\s+(?:on\s+)?["']?unsubscribe["']?$/, false],
  // "You can choose PayPal, Venmo, Zelle or check when you file": the last way to be paid, not "check" as a verb.
  [/^check(?:\s+when you (?:file|submit|apply|claim))?$/, false],
  // Keep a copy for your records; get records from your own pharmacy, insurer or doctor (no contact detail given).
  [/^(?:print|save|keep|download|make)(?:\s+(?:and|or|&)\s+(?:print|save|keep|download))?\s+(?:a\s+|one\s+)?cop(?:y|ies)\b(?:\s+(?:of|for)\s+(?:(?:your|the|this|that|a|each)\s+)?(?:(?:submitted|completed|online|filed|signed|claim)\s+)*(?:claim(?: form)?s?|forms?|confirmation(?: page| e-?mail| number)?|notice|receipts?|records?|submission|e-?mail|page|documents?))?/, false, /cop(?:y|ies)/],
  [new RegExp(String.raw`^(?:ask|contact|call|check with)\s+your\s+(?:own\s+)?(?:pharmacy|pharmacist|insurer|insurance (?:company|provider|plan|carrier)|health (?:plan|insurer)|doctor|physician|health ?care provider|employer|dealer(?:ship)?|landlord|property manager|leasing office)\b(?:\s+for\s+(?:a\s+|an\s+|your\s+|the\s+|any\s+)?(?:[a-z]+\s+){0,2}?(?:copy|copies|printout|print-out|records?|statements?|history|list|summary|receipts?|proof|documentation)\b${G_TRAIL_SAFE}[^<$]{0,80})?$`), false, /pharmac|insur|health|doctor|physician|employer|dealer|landlord|property|leasing/],
  // A browser that works with the claim form.
  [/^use\s+(?:a\s+|another\s+|a different\s+|an updated\s+|a supported\s+)?(?:(?:web\s+)?browser|computer|desktop|laptop|chrome|edge|firefox|safari)(?:\s+(?:or|and)\s+(?:a\s+|another\s+)?(?:(?:web\s+)?browser|computer|desktop|laptop|chrome|edge|firefox|safari))*\b/, false],
  [/^(?:add|save)\s+<(?:site|esp)>\s+to\s+your\s+(?:address book|contacts|contact list|safe senders?(?: list)?)\b/, false],
  // "If you choose Zelle, enter the email or mobile number linked to your Zelle account": where the payment goes.
  [/^(?:enter|provide|give|use|confirm)\s+(?:the|your)\s+(?:e-?mail(?: address)?|mobile(?: phone)?(?: number)?|phone number|cell(?: phone)? number|u\.?s\.? mobile number)(?:\s+(?:or|and)\s+(?:the\s+|your\s+)?(?:e-?mail(?: address)?|mobile(?: phone)?(?: number)?|phone number))?\s+(?:linked|connected|registered|tied|associated)\s+(?:to|with)\s+your\s+(?:zelle|paypal|venmo)\s+account$/, false, /zelle|paypal|venmo/],
  // "Check your spam folder for an email from the Settlement Administrator."
  [/^(?:check|look in|search|look at)\s+your\s+(?:spam|junk|bulk|promotions?|other)(?:\s+(?:mail|e-?mail))?\s+(?:folders?|box|tab|filter)(?:\s+(?:for|in case of)\s+(?:an?|the|any|our|that)\s+(?:e-?mails?|messages?|notices?)(?:\s+from\s+(?:the\s+)?(?:(?:settlement|claims)\s+)?(?:administrator|<site>|<esp>|settlement))?)?/, false, /spam|junk|bulk|promotion|other/],
  [/^check the box\b[^<$]{0,40}?\bto (?:confirm|certify|affirm|attest|declare|agree) that\b[^<$]{0,100}$/, false, /\bbox\b/],
  [new RegExp(String.raw`^check the box\b${G_TRAIL_SAFE}[^<$]{0,40}?\b(?:to|if you)\s+(?:receive|choose|select|get|request|be paid|want|wish|prefer)\b[^<$]{0,100}$`), false, /\bbox\b/],
  [/^sign\s+(?:and date\s+)?(?:the|your|a)\s+(?:completed\s+)?(?:claim forms?|forms?|objection|exclusion request|request for exclusion)\b/, false],
  [/^(?:opt[- ]?out|object|exclude yourself|request (?:an? )?exclusion|request for exclusion|ask to be excluded|(?:submit|send|mail|file|write)\s+(?:a |an |your )?(?:written\s+|signed\s+)?(?:objections?|letters?|request(?= postmarked| by| before| to (?:the )?(?:settlement |claims )?administrator)|requests? for exclusion|exclusion request|request to be excluded|opt[- ]out (?:request|form)|notice of intent to appear)|write to the court|appear at the (?:final (?:approval |fairness )?)?hearing|appear in court|attend the (?:final (?:approval |fairness )?)?hearing|ask the court|tell the court|comment on the settlement|do nothing|stay in the (?:settlement|class)|remain in the (?:settlement|class)|give up your rights?\s+to\s+sue)\b/, false],
  // Contact the administrator, class counsel or the court with no contact detail, or the record's own number or the
  // official site's address.
  [/^(?:contact|call|write to|e-?mail|reach|ask|phone|dial|get in touch with)\s+(?:the\s+)?(?:(?!(?:our|my|your|a|an|this|payout|payment|release|verification|refund|processing|claims?|desk|agent|personal)\b)[a-z0-9&'.-]+\s+){0,3}?(?:settlement\s+|claims\s+)?(?:administrator|class counsel|lawyers for the class|court)\b/, false],
  [/^(?:call|phone|dial|text|contact|reach|e-?mail|write to|send (?:your )?questions to|direct (?:your )?questions to|ask)(?:\s+(?:us|them|the (?:settlement )?administrator))?(?:\s+toll[- ]free)?(?:\s+(?:at|on|via|by e-?mail at))?\s+(?:<recphone>|<site>)/, false],
  [/^(?:call|contact|write|e-?mail|phone|ask)(?:\s+toll[- ]free)?$|^(?:call|phone|dial) us\s+(?:toll[- ]free|for free|free of charge)$/, false],
  // Keep an address up to date.
  [/^(?:update|change|correct|confirm|provide|give|submit|keep|include|enter|list|need|have|use)\s+(?:(?:your|a|the|any)\s+)?(?:(?:current|valid|new|correct|updated|mailing|home|contact|e-?mail|same)\s+)*(?:address(?:es)?|contact (?:information|info|details)|e-?mail(?: address)?|it|name and address|(?:full\s+)?name)(?:(?:,\s+(?:and\s+|or\s+)?|\s+(?:and|or)\s+)(?:your\s+)?(?:(?:mailing|e-?mail|current|home)\s+)*(?:address|e-?mail(?: address)?|phone number|name|(?:notice|claim|unique|class member|confirmation)\s+(?:id|number)))*(?:\s+(?:and|or)\s+(?:your\s+)?(?:(?:mailing|e-?mail|current)\s+)*(?:address|e-?mail(?: address)?|phone number|name))*(?:\s+(?:up to date|current))?/, false, /address|contact|mail|name|phone|\bit\b/],
  // Choose how to be paid; cash, deposit or redeem the payment; use the card.
  [new RegExp(String.raw`^(?:choose|select|pick|elect|indicate)\s+(?:how (?:you (?:want|would like|wish) )?to (?:be|get) paid|to (?:be|get) paid(?:\s+(?:by|via|through|with|electronically))?|to receive (?:your|a|the) (?:payment|award|money)|to receive\s+(?:\d+|[a-z-]+)\s+(?:months?|years?)\s+of\s+(?:free\s+)?(?:[a-z-]+\s+){0,3}credit monitoring|(?:(?:a|your|the|one|that|an)\s+)?(?:preferred\s+)?(?:payment\s+(?:method|option|type)s?|method of payment|way to (?:be|get) paid|option|${G_METHODS}|credit monitoring|[a-z-]+ years? of [a-z- ]{0,40}credit monitoring|benefits?))`), false],
  [/^(?:cash|deposit|redeem|use|activate|claim|collect|spend)\s+(?:or\s+(?:cash|deposit|redeem)\s+)?(?:your|the|it|yours|them|this|that|any)\b(?:\s+(?:digital|electronic|settlement|virtual|prepaid|paper))*(?:\s+(?:checks?|payments?|cards?|award|benefit|credit monitoring|code))?/, false],
  // A tax adviser, a lawyer of one's own, the deadlines, time to wait, telling others, scams.
  [/^(?:consult|talk to|speak (?:to|with)|ask|check with|contact|see)\s+(?:with\s+)?(?:a|your|an)\s+(?:own\s+)?(?:tax\s+|financial\s+|legal\s+)?(?:advisor|adviser|professional|lawyer|attorney|accountant|preparer|tax professional|cpa)\b/, false, /advis|professional|lawyer|attorney|accountant|preparer|cpa/],
  [/^hire\s+(?:your own|a|an|one|another|his or her own)\b(?:\s+(?:lawyer|attorney))?/, false],
  [/^pay\s+(?:for\s+)?(?:that|the|your own|this|any|their)\s+(?:own\s+)?(?:lawyer|attorney)(?:'s|s'?)?(?:\s+(?:fees|costs))?(?:\s+(?:and|&)\s+(?:expenses|costs))?(?:\s+(?:yourself|on your own|at your own expense))?/, false],
  [/^pay\s+(?:any\s+|applicable\s+|income\s+|federal\s+|state\s+)*taxes?\s+(?:that may be due\s+)?(?:on|for)\s+(?:your|the|any|this)\s+(?:settlement\s+)?(?:payment|award|benefit|money|amount)s?(?:\s+you (?:receive|get))?/, false],
  [/^pay attention\b[^<$]{0,120}$/, false],
  [/^scan (?:the|this) qr code(?: (?:above|below|on (?:this|the|your) (?:notice|postcard|letter|card|mailer|front|back)))?(?: with your (?:phone|smartphone|mobile phone|camera))?/, false, /qr/],
  // A verb with its object later in the sentence ("view and download court documents on the settlement website").
  [/^(?:view|see|read|review|print|save|learn more|find out more|deposit|cash)$/, false],
  // Postage for a paper claim form ("You must pay the postage", "Use enough postage", "Affix a first-class stamp"): what
  // mailing costs. (A postage "fee" or stamps sent to someone are read as money elsewhere.)
  [/^(?:pay|cover|provide|affix|add|use|put|place|apply|attach|need|buy|purchase)\s+(?:for\s+)?(?:(?:a|the|your|your own|their own|its own|enough|sufficient|proper|adequate|correct|first-class|first class|regular|standard|any|one)\s+)*(?:u\.?s\.?\s+)?(?:postage|postage stamps?|stamps?)\b(?:\s+(?:on|to)\s+(?:the|your|each)\s+envelopes?)?(?:\s+(?:yourself|to mail (?:it|them|the (?:paper |completed )?(?:claim )?forms?|your (?:paper |completed )?claim(?: forms?)?)))?/, false, /postage|stamp/],
  [/^allow\s+(?:up to\s+|about\s+|at least\s+)?(?:\d+(?:-\d+| to \d+)?|a few|several|some)\s+(?:business\s+)?(?:days|weeks|months)(?:\s+for\s+(?:processing|delivery|(?:your|the) payment|payments? to (?:arrive|be sent|be (?:processed|issued|mailed|made|distributed))))?/, false],
  [/^(?:forward|share|send|show)\s+this\s+(?:e-?mail|notice|message|letter|information)\s+(?:to|with)\s+(?:anyone|others|friends|family|people|someone|anybody)\b/, false],
  [/^(?:(?:be|stay|remain)\s+(?:aware|careful|alert|cautious|wary|vigilant|on guard|on the lookout)|beware|watch out|look out)\b[^<$]{0,160}$/, false],
  [/^respond\s+(?:to\s+(?:the|any|a|this|that)\s+(?:deficiency|cure)\s+(?:notice|letter)|within\s+\d{1,3}\s+days)/, false],
  // Documents for a claim, what you paid, a W-9.
  [/^(?:submit|send|provide|include|attach|upload|keep|mail|gather|save|enclose)\s+(?:(?:copies of|a copy of|reasonable|supporting|written|any|the|your|all|valid|third-party|requested|missing|required|additional|following)\s+)*(?:(?:repair|purchase|pharmacy|medical|rent|rental|ticket|store|tax)\s+)?(?:documentation|documents|receipts?|records|proof(?: of (?:purchase|loss|payment|residence|ownership|your losses))?|bank statements|statements|invoices|evidence)\b/, false, /document|receipt|record|proof|statement|invoice|evidence/],
  [/^(?:submit|enter|list|state|report|include|provide)\s+(?:the\s+)?(?:total\s+)?amount\s+(?:of\s+(?:your\s+)?(?:documented\s+)?(?:losses|expenses|purchases|time)|you (?:paid|spent|lost)\b[^<$]{0,80}$)/, false],
  // What breach notices advise.
  [/^(?:review|monitor|check|watch)\s+(?:your\s+)?(?:bank\s+|account\s+|credit\s+|financial\s+|card\s+)?(?:statements|accounts?|credit reports?|explanations? of benefits|activity)\b[^<$]{0,80}$/, false],
  [/^(?:change|update|reset)\s+(?:your\s+|all\s+|any\s+)?(?:\w+\s+)?passwords?\b[^<$]{0,60}$/, false],
  [/^(?:place|request|consider|set up|get)\s+(?:a\s+)?(?:fraud alert|security freeze|credit freeze)\b[^<$]{0,60}$|^freeze your credit\b[^<$]{0,60}$/, false],
  [/^(?:provide|submit|complete|return|fill out|sign|send|need|have)\s+(?:a |an |the |your )?(?:completed |signed )?(?:irs )?(?:form )?w-?9(?: form)?(?:\s+with your (?:social security number|ssn|tax(?:payer)? id(?:entification)? number|tin))?/, false, /w-?9/],
  // Enter, choose or get something on the claim form or the official site.
  [/^(?:enter|provide|give|include|add|choose|select|confirm|list|write|fill in|input|type|use|verify|submit|indicate|upload|update|check|track|view|receive|collect|claim|get|access|redeem|download|print|find|see|read|review|learn|register|sign up|log ?in|sign ?in|create|request|start|begin|complete|finish|file|apply|answer|follow)\b/, "place"],
  [/^make sure (?:that )?(?:your|the)\s+(?:mailing |contact |e-?mail )?(?:address|contact information|information|e-?mail(?: address)?)\s+(?:is|are) (?:current|correct|up to date|accurate)\b/, false],
  // Unsubscribe.
  [/^(?:unsubscribe|opt out of\s+(?:these|future|our|all)?\s*(?:e-?mails|messages|notices|mailings|updates)|stop (?:receiving|getting)\s+(?:these|our|future|further)?\s*(?:e-?mails|messages|notices|updates)|remove (?:yourself|me) from (?:this|our|the) (?:mailing )?list)\b(?:\s+(?:from|to)\s+(?:these|this|our|future|further)\s+(?:e-?mails|messages|notices|mailings|updates|list))?(?:\s+<rcpt>)?/, false],
  [/^(?:use|click|tap|follow|visit|open)\s+(?:on\s+)?(?:the|this|our|that)\s+unsubscribe\s+link\b(?:\s+(?:at the bottom of|at the end of|in|below|above|within)\s+(?:this|the|each|every|any)\s+(?:e-?mail|message|newsletter|notice))?/, false, /unsubscribe/],
  // A button or link on the official site, or the official link itself.
  [/^(?:click|tap|press|hit|follow|select|use|open)\s+(?:on\s+)?(?:(?:the|this|that|our)\s+)?(?:(?:"[^"<]{1,40}"|'[^'<]{1,40}'|[a-z]+(?:\s+[a-z]+){0,3})\s+)?(?:button|link|tab|icon)\b/, "place"],
  [/^(?:click|tap|follow|open)\s+(?:on\s+)?(?=<(?:site|unsub)>)/, "place"],
  // A button on the official site, by its label ('click "Submit a Claim"').
  [/^(?:click|tap|press|select|choose|hit)\s+(?:on\s+)?["'“‘]\s*(?:submit|file|start|make|begin|continue|next|claim|check|view)\b[^"'”’<$]{0,30}["'”’]?$/, false, /["'“‘]/],
  [/^ask for (?:a |your )?(?:paper |mailed |printed )?(?:check|claim form|copy of the notice)(?: instead)?\b/, false, /check|claim form|notice/]
];
// Where something goes on the official site.
// A place word needs "the", "this" or "your" in front ("a"/"an" for a form), and only words that make it the settlement's:
// "our partner portal" or "the payout website" is somewhere else.
const G_PLACE_SRC = String.raw`(?:(?:at|on|through|via|from|in|into|using|to|onto|with)\s+)?(?:(?:the|this|your)\s+(?:official\s+)?(?:online\s+)?(?:settlement\s+|claims?\s+)?(?:website|web site|site|portal|claim portal|claim forms?|forms?)|(?:a|an)\s+(?:official\s+)?(?:online\s+|paper\s+|printed\s+)?(?:settlement\s+)?(?:claim forms?|forms?))\b(?:\s+(?:at\s+)?<site>)?|(?:(?:at|on|from|via|to|into|in|through)\s+)?<(?:site|gov|unsub)>|(?:on|in|with)\s+(?:a|an|the|your)\s+(?:irs\s+)?(?:form\s+)?w-?9\b(?:\s+form)?`;
const G_PLACE = new RegExp("^(?:(?:or|and)\\s+)?(?:" + G_PLACE_SRC + ")");
const G_OBJ_THEN_PLACE = new RegExp(String.raw`^\s*(?:[^\s<]+\s+){0,12}?(?=` + G_PLACE_SRC + ")");
const G_DATE = String.raw`(?:(?:the\s+)?(?:(?:claim|filing|opt[- ]?out|objection|exclusion|response|submission)\s+)?deadline(?:\s+(?:of|on|listed|shown|above|below))?|(?:mon|tues|wednes|thurs|fri|satur|sun)day,?|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{4}-\d\d-\d\d|the date (?:above|below|listed|shown))(?:,?\s+(?:at\s+)?\d{1,2}(?::\d\d)?\s?(?:a\.?m|p\.?m)\.?(?:\s+[a-z]{2,10}(?:\s+time)?)?)?`;
const G_TAILS = [
  [new RegExp(String.raw`^(?:(?:and\s+)?(?:postmarked|submitted|received|filed|sent|mailed|completed)\s+)?(?:by|before|no later than|not later than|on or before|until|prior to)\s+${G_DATE}`), false],
  [/^(?:today|now|online|electronically|promptly|soon|right away|as soon as possible|in time|on time|early|first|also|too|again|yourself|instead(?! of\b)|for free|free of charge|at no cost(?: to you)?|for your records|for (?:future )?reference|for (?:more |additional |further )?(?:information|details|info)(?: (?:about|on|regarding) (?:your|the|this) (?:rights|options|claim|settlement|case))?|for help|for assistance|with (?:any )?questions|if you have (?:any )?questions(?: about [a-z' ]{1,40})?|above|below|here|there|either|as well|in full|carefully|only once|once)\b/, false],
  [G_PLACE, true],
  [/^(?:online\s+)?(?:or|and)\s+(?:by mail|online|by post|on paper)\b/, false],
  [/^(?:by mail|by post|on paper|in writing|by first-class mail)\b/, false],
  [/^for (?:any |your |other |general )?(?:payment|claim|settlement|account|status)?\s*questions\b/, false],
  [/^to (?:correct|fix|update|complete|cure|finish) (?:it|them|your claim|the (?:claim|problem|deficiency|issue|error))\b/, false],
  [/^(?:toll[- ]free|free of charge|at no charge|no charge)\b/, false],
  [/^to (?:visit|go to|open|reach) (?:the )?(?:official )?(?:settlement )?(?:website|web site|site)\b/, false],
  [/^(?:that\s+|which\s+)?you\s+(?:used|gave|provided|entered|listed|chose|selected|submitted|put)\s+(?:on|in|with)\s+(?:your|the)\s+(?:online\s+)?(?:claim(?: form)?|claim submission)\b/, false],
  [/^(?:with|using|and)\s+(?:(?:sufficient|enough|proper|adequate|correct|the correct|first-class|first class|prepaid|pre-paid)\s+)*(?:postage|a stamp|stamps|a first-class stamp)\b(?:\s+(?:affixed|attached|on it|on the envelope))?/, false],
  [new RegExp(String.raw`^(?:(?:or|and)\s+)?(?:by|via|through|with|as|:)?\s*(?:(?:a|an|the|your)\s+)?${G_METHODS}\b`), false],
  [/^(?:to|so (?:that )?you (?:can|may|will)|in order to)\s+(?:receive|get|collect|claim|request|start|begin|finish|complete|file|submit|apply for|be paid|get paid|qualify for|be eligible for|be considered for|enroll in|sign up for|participate in)(?:\s+(?:a|an|your|the|any|one|this|that))?(?:\s+(?:cash|settlement|digital|electronic|paper|valid|online|pro rata|reissued|replacement|free))?(?:\s+(?:payment|payments|share|benefits?|money|check|award|refund|compensation|claim forms?|claims?|forms?|reimbursement|credit monitoring|it|them|the settlement))?(?:\s+online)?/, false],
  [new RegExp(String.raw`^(?:using|with|by entering|entering|and|including)\s+(?:your\s+|the\s+)?${G_IDS}(?:\s+(?:and|&)\s+(?:your\s+)?${G_IDS})?(?:\s+(?:above|below|(?:printed |shown |listed )?(?:on|in|from|at the (?:top|bottom|end)(?: (?:left|right))? of)\s+(?:the|this|that|your)\s+(?:notice|postcard|letter|e-?mail|email notice|e-?mail notice|mailer)))?`), false],
  [/^(?:on|in|from|at the (?:top|bottom|end)(?: (?:left|right))? of) (?:the|this|that|your) (?:notice|postcard|letter|e-?mail|email notice|e-?mail notice|mailer)\b/, false],
  [/^(?:(?:to|with|from|and|or)\s+)?(?:the\s+)?(?:court|clerk(?: of (?:the )?court)?|(?:settlement |claims )?administrator|class counsel|defense counsel|defendants'? counsel|settlement|class|lawsuit)\b/, false],
  [/^(?:or\s+)?(?:call|contact|write to|e-?mail|reach)\s+(?:the\s+)?(?:settlement\s+|claims\s+)?administrator(?:\s+toll[- ]free)?\b/, false],
  [/^(?:or|and)\s+(?:object|opt[- ]?out|exclude yourself|request exclusion|comment)\b/, false],
  [/^(?:or\s+)?call(?:\s+toll[- ]free)?\b/, false],
  [/^(?:(?:at|on|to)\s+)?<recphone>/, false],
  [/^(?:for|to (?:request|get|receive|order|ask for|obtain)) (?:a |an |the )?(?:free )?(?:paper |printed |hard |mailed |large[- ]print )?(?:copy of (?:the |a )?)?(?:claim forms?|copy|copies|notice|long[- ]form notice|forms?|spanish (?:version|notice))(?:\s+(?:by|in the) mail)?\b/, false],
  // A help line's hours: "Monday through Friday, 9 a.m. to 5 p.m. Eastern", "weekdays from 8 to 6".
  [/^(?:from |between |during )?(?:monday|mon\.?)\s*(?:-|through|thru|to|–)\s*(?:friday|fri|saturday|sat)\b\.?/, false],
  [/^(?:from |between |during )?(?:weekdays|business days|regular business hours|business hours|normal business hours|24 hours a day(?:,? 7 days a week)?)\b/, false],
  [/^(?:from |between )?\d{1,2}(?::\d\d)?\s?(?:a\.?m\b\.?|p\.?m\b\.?)?(?:\s*(?:-|to|and|until|–)\s*\d{1,2}(?::\d\d)?\s?(?:a\.?m\b\.?|p\.?m\b\.?)?)?(?:\s*(?:eastern|central|mountain|pacific|et|ct|mt|pt|est|cst|mst|pst|edt|cdt|mdt|pdt)\b(?:\s+time)?)?(?=\s*(?:[,.;]|$|or\b|and\b))/, false],
  [/^(?:eastern|central|mountain|pacific|et|ct|mt|pt|est|cst|mst|pst|edt|cdt|mdt|pdt)\b(?:\s+time)?/, false],
  [/^when you (?:call|file|visit|contact|write|log in|sign in|submit|complete|fill out)(?:\s+(?:at\s+|on\s+|through\s+)?(?:the\s+)?(?:settlement\s+)?(?:administrator|website|site|claim form|online|<site>|<recphone>|your claim|a claim))?/, false],
  // "Contact the administrator with your full name and mailing address": what to give them, where they take it.
  [/^with your (?:full |legal |printed )?(?:name|mailing address|address|e-?mail(?: address)?|phone number|claim id|notice id|unique id)(?:(?:,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+)(?:your\s+)?(?:full |legal |mailing |current |e-?mail )?(?:name|address|e-?mail(?: address)?|phone number|claim id|notice id))*/, false],
  [/^(?:about|regarding|on|concerning|to)\s+(?:the|this|any|your)\s+(?:settlement|proposed settlement|case|lawsuit|request for (?:attorney(?:'s|s'?)?|lawyers?'?) fees(?: and (?:costs|expenses))?|(?:attorney(?:'s|s'?)?|lawyers?'?) fees(?: and (?:costs|expenses))?|service awards?|fee request|plan of allocation|notice|claim|claims process|terms|request)\b/, false],
  [/^(?:if|when|before|while|whether|unless|in case)\s+you\s+(?:want|wish|would like|choose|decide|prefer|do not|don't|disagree|object|move|have moved|lost|lose|did not|didn't|received|got|already|still|are|were|have|need|plan|qualify|filed)\b[^<$]{0,80}$/, false],
  [/^(?:at your own (?:expense|cost)|on your own|in person or through (?:a |your )?(?:lawyer|attorney)|through (?:a |your )?(?:lawyer|attorney)|(?:by|through) your own (?:lawyer|attorney))\b/, false],
  [/^(?:to\s+)?(?:appear|speak)\s+(?:in|at)\s+(?:the\s+)?(?:court|hearing)(?:\s+for you)?\b/, false],
  [/^(?:such as|including|like|e\.g\.)\s+[a-z' ,-]{1,80}$/, false],
  [/^(?:for|of|showing|supporting|to support|that supports?|proving|to prove)\s+(?:any\s+|your\s+|the\s+|all\s+)?(?:documented\s+|out-of-pocket\s+|unreimbursed\s+)?(?:(?!(?:to|for|by|at|via|our|us)\b)[a-z-]+\s+){0,2}(?:loss|losses|expenses|purchases?|claim|claims|costs|time spent)(?:\s+(?:over|above|exceeding|of more than|more than|of at least|of up to|up to|under)\s+\$?\d[\d,]*(?:\.\d\d)?(?:\s+or more)?)?\b/, false],
  [/^(?:if|when)\s+(?:you\s+)?(?:claim|request|seek)\s+(?:more than\s+|over\s+|at least\s+|up to\s+)?\$?\d[\d,]*(?:\.\d\d)?(?:\s+or more)?/, false],
  [/^(?:if|when|because)\s+(?:your|the)\s+(?:payment|award|benefit|amount|claim)\s+(?:exceeds?|is\s+(?:over|more than|greater than|above|at least))\s+\$?\d[\d,]*(?:\.\d\d)?/, false],
  [/^(?:anywhere|wherever)\s+(?:mastercard|visa|debit cards?|cards?|it)\s+(?:is|are)\s+accepted\b/, false],
  [/^(?:within|in)\s+\d{1,3}\s+(?:calendar\s+|business\s+)?days\b(?:\s+(?:of|after|from)\s+(?:issue|issuance|receipt|receiving it|getting it|the notice|the date[a-z ]{0,30}))?/, false],
  [/^before (?:it|they|the (?:check|payment|card|deadline)) (?:expires?|is voided|passes)\b/, false],
  [/^(?:to\s+)?(?:cure|fix|correct)\s+(?:the|any|your)\s+(?:deficiency|problem|issue)\b/, false],
  [/^so (?:that )?(?:payment|your payment|the payment|you)\s+(?:can |will |may )?(?:be sent to you|receive (?:your|the|a) payment|be paid|get paid|be contacted)\b/, false],
  [/^(?:who|that)\s+(?:may|might|could)\s+(?:be eligible|qualify|be a (?:settlement )?class member)\b/, false],
  [/^(?:per|for each)\s+(?:person|household|class member|claimant|eligible [a-z]+)\b/, false],
  [/^(?:to|for)\s+(?:start|begin|get started)\b/, false],
  [/^(?:to|so (?:that )?you can)\s+(?:see|read|view|find|check|learn|review|look up|download|print)\s+(?:the|a|an|your|more|all|which|whether|if|how|what|when)\b[^<$]{0,100}$/, false],
  [/^(?:and\s+)?to\s+(?:learn|find out|read|get|see)\s+more(?:\s+(?:information|details|about (?:the|this|your) (?:settlement|case|claim|rights|options)))?\b/, false],
  [/^(?:and|or)\s+(?:to\s+)?(?:file|submit|start|complete)\s+(?:a |your |the )?(?:claim|claim form)\b/, false],
  [/^(?:then|and then|and)\s+(?:choose|select|pick)\s+(?:a|your|the)\s+payment\s+(?:method|option)\b/, false],
  [/^(?:the\s+)?(?:official\s+)?(?:settlement\s+)?(?:website|web site|site)\b/, true],
  [/^(?:private|confidential|safe|secure|ready|handy|nearby|available|on hand|up to date|current)\b/, false],
  [/^(?:instead of|rather than)\s+(?:a|the|your)\s+(?:cash\s+)?payment\b/, false],
  [/^for (?:your |more |full |complete |the latest )*(?:rights|options|updates|changes|details|information|news)(?: and (?:options|rights|deadlines))?\b/, false],
  [/^(?:after|once) (?:the )?(?:effective date|court grants final approval|final approval|the settlement (?:becomes|is) final)\b/, false],
  [/^before (?:you )?(?:submit|send|mail|file)(?:ting)? (?:it|the form|your claim(?: form)?)\b/, false],
  [/^s (?:[a-z]+ ){0,2}(?:page|tool|form)\b/, false],  // "the settlement website's lookup page" (the apostrophe is stripped)
  [/^even if you (?:did not|didn't|do not|don't|never) (?:receive|get)\s+(?:a|this|the|any)\s+(?:notice|postcard|letter|e-?mail)\b/, false],
  [/^deadlines?\b(?:\s+(?:is|was|:))?/, false],
  [/^without (?:paying |having to pay )?(?:any |a )?(?:fee|fees|cost|charge|payment|money|anything)\b/, false],
  [/^(?:or\s+)?by [a-z]{3,}ing\b[^]*$/, false],  // read on its own as an instruction (directivesIn)
  [/^before you (?:begin|start|file|submit|apply|go online|fill (?:it |the form |the claim form )?(?:out|in))\b/, false],
  [/^(?:and\s+)?(?:to\s+)?(?:get|be) paid\b/, false],
  [/^by the (?:dates?|deadlines?)\b(?:\s+(?:listed|shown|posted|given))?\s+(?:on|at) (?:the|this) (?:official )?(?:settlement )?(?:website|site)\b/, true],
  [/^(?:printed|shown|listed|found|that appears?|which appears?|that (?:is|are) (?:printed|shown|listed))\s+(?:above|below|on (?:the|this|that|your) (?:notice|postcard|letter|e-?mail|card|mailer|page|form)|(?:at|in) the (?:top|bottom|end)(?: (?:left|right))? of (?:the|this|that|your) (?:notice|postcard|letter|e-?mail|page|form))/, false],
  [/^(?:in|within|takes?|taking)\s+(?:about\s+|around\s+|under\s+|less than\s+|just\s+|only\s+)?(?:\d{1,2}|a few|five|ten|fifteen)\s+minutes\b/, false],
  [/^so (?:that )?(?:the (?:settlement |claims )?administrator|we|they|it) (?:can|may|will|could)\s+(?:send|e-?mail|contact|reach|notify|update)\b[^<$]{0,60}$/, false],
  [/^(?:and|or|&)\s+(?:your\s+|a\s+)?(?:valid\s+)?(?:mobile|cell|cellphone|home|phone|telephone)(?: phone)? numbers?\b/, false],
  [/^if (?:you see|you get|it says|the (?:site|page|form|website) (?:says|shows|doesn't load|does not load|won't load))\b[^<$]{0,80}$/, false]
];
function gateTails(rest) {
  let r = rest, place = false;
  for (let n = 0; n < 40; n++) {
    r = r.replace(/^[\s,.;:!?)("'-]+/, "");
    if (!r) return { ok: true, place };
    const hit = leadPick(G_TAILS, r).find(([re]) => { const m = re.exec(r); return m && m[0].length; });
    if (!hit) return { ok: false, place };
    r = r.slice(hit[0].exec(r)[0].length);
    if (hit[1]) place = true;
  }
  return { ok: false, place };
}
// Small words a thing's name or a place can hold besides the record's own words ("the serial number of your device").
const G_LINK_WORD = new Set(("a an the your my its their this that these those of for from in on at to by with and or any all each eligible affected " +
  "original current valid own qualifying covered same").split(" "));
// "You will need your device's serial number", "Find your serial number in Settings > General > About", "Gather your
// pharmacy receipts": something the settlement's own information says the claim form needs (its needs, ready list and
// who's in), named in the record's words. What follows must be one of the endings real notices use, or more of the
// record's own words. An address, an amount or a phone number is never one of them.
const G_NEED_VERB = /^(?:have|need|find|locate|look up|look for|gather|get|keep|use|enter|provide|bring|include|collect|know|check|confirm|write down|note|save|print|download|upload|attach|submit)\s+/;
function recordWords(rest, words, max) {
  const w = rest.split(" ");
  let k = 0, own = 0;
  for (; k < w.length && k < max; k++) {
    const x = w[k].replace(/'s$/, "").replace(/[^a-z0-9-]/g, "");
    if (!x && w[k] && !/^[>/,.()-]+$/.test(w[k])) break;
    // (A length the record gives, "17-digit", is one of its words.)
    if (!x || G_LINK_WORD.has(x) || (/^\d{1,2}-(?:digit|character)$/.test(x) && words.has(stem(x.split("-")[1])))) continue;
    // (A word joined by hyphens, "driver's-side", is the record's when each part is.)
    if (x.includes("-") && !words.has(stem(x))) { const parts = w[k].split("-").map(p => p.replace(/'s$/, "").replace(/[^a-z0-9]/g, "")).filter(Boolean); if (parts.length && parts.every(p => G_LINK_WORD.has(p) || words.has(stem(p)))) { own++; continue; } break; }
    if (!words.has(stem(x))) break;
    own++;
  }
  return { k, own };
}
function gateAllowed(d0, ctx) {
  const d = d0.replace(/\s+/g, " ").trim().replace(/^[(\["'“]+|[)\]"'”.!?;:,]+$/g, "").trim();
  if (!d) return true;
  if (d.length > 300) return false;
  for (const [re, need, pre] of leadPick(G_SHAPES, d)) {
    // (A shape that needs a word, read only where the step has it.)
    if (pre && !pre.test(d)) continue;
    const m = re.exec(d);
    if (!m) continue;
    let rest = d.slice(m[0].length);
    if (need === "place") { const o = G_OBJ_THEN_PLACE.exec(rest); if (!o) continue; rest = rest.slice(o[0].length); }
    const t = gateTails(rest);
    if (t.ok && (need !== "place" || t.place)) return true;
  }
  // "Enter the iPhone serial number, or the Claim ID and PIN above": each choice read with the verb.
  const alt = !(ctx && ctx.alt) && orSplit(d);
  if (alt && G_VERBS.has(alt[1]) && gateAllowed(`${alt[1]} ${alt[2]}`, Object.assign({}, ctx, { alt: true })) && gateAllowed(`${alt[1]} ${alt[3]}`, Object.assign({}, ctx, { alt: true }))) return true;
  const words = ctx && ctx.needWords;
  // (An amount, an address or a number never is the record's own words; "<site>", a "17-digit" length and "in 10 minutes" are.)
  if (!words || !words.size || /[$\d]|<(?!site>|gov>)/.test(d.replace(/\b\d{1,2} minutes\b/, "").replace(/\b\d{1,2}-(?:digit|character)\b/g, ""))) return false;
  // Log in to your account with the company the case is about ("Log in to your Kroger account to find your prescription
  // history"): never a bank, an email account or a payment app (the login check reads those).
  const acct = /^(?:log ?in|sign ?in)\s+(?:to|into)\s+your\s+([a-z0-9&' -]{2,30}?)\s+account\b\s*(.*)$/.exec(d);
  if (acct) {
    if (!ctx.brands || !ctx.brands.has(acct[1].replace(/[^a-z0-9]/g, ""))) return false;
    const purpose = /^to (?:find|see|get|view|download|print|look up|check)\s+(.*)$/.exec(acct[2]);
    if (!acct[2] || gateTails(acct[2]).ok) return true;
    if (!purpose) return false;
    const r = recordWords(purpose[1], words, 12);
    return r.own > 0 && r.k >= purpose[1].split(" ").length;
  }
  const v = G_NEED_VERB.exec(d);
  // An ID, a code, a PIN, an account or a card is given only where the shapes above say (on the claim form, on the
  // site): "To confirm your payment, provide your Claim ID and PIN" isn't excused by the record naming them.
  if (!v || /\b(?:ids?|pins?|passcodes?|codes?|passwords?|log-?ins?|usernames?|accounts?|cards?|bank|routing|ssns?|social security|license|passport|birth)\b/.test(d)) return false;
  // "... in the Kroger app": the company's own app, website or account, at the end.
  const at = / (?:in|on|through|using|with|from|at) (?:the|your) ([a-z0-9]+) (?:app|website|site|account|pharmacy|store)$/.exec(d);
  const rest = d.slice(v[0].length, at && ctx.brands && ctx.brands.has(at[1]) ? at.index : d.length), w = rest.split(" "), obj = recordWords(rest, words, 6);
  if (!obj.own) return false;
  const tail = w.slice(obj.k).join(" ");
  if (gateTails(tail).ok) return true;
  // (The record's words may run into the ending: "your iPhone's serial number when you file at <site>" ends with "when
  // you file at <site>" though "when", "you" and "file" are words the record uses too.)
  for (let kk = obj.k - 1; kk >= 1; kk--) if (/^when$|^if$|^on$|^at$|^by$|^to$|^for$/.test(w[kk]) && recordWords(w.slice(0, kk).join(" "), words, kk).own > 0 && gateTails(w.slice(kk).join(" ")).ok) return true;
  // Or the record's own words go on: "in Settings > General > About".
  const more = recordWords(tail, words, 12);
  return more.own > 0 && more.k >= tail.split(" ").length;
}
// What scams use, each with what makes it harmless in a genuine notice. A word in a warning ("we will never ask for your
// card number") or under a negation never counts.
const G_DESC_PAST = /\b(?:if you (?:used|paid|had|have|hold|held|were|bought|made|purchased|received|own|owned)|(?:purchasers?|buyers?|owners?|holders?|customers?|users?) (?:who|that)\b|you (?:used|paid|were charged|had|held|bought|purchased)|(?:who|that) (?:used|paid|had|held|hold|bought|purchased)|cardholders?|purchases? (?:made )?(?:with|using|on)|transactions?|between (?:19|20)\d\d|during (?:the )?(?:class period|(?:19|20)\d\d)|from (?:19|20)\d\d|in (?:19|20)\d\d)\b/;
const G_DESCRIBED = /\b(?:alleg\w*|the (?:lawsuit|complaint) (?:says|claims|alleges)|hack(?:ed|ers?)|attack(?:ed|ers?)|threat actors?|cyber(?:attack|criminals?|security incident)\w*|phishing|unauthori[sz]ed|exploit(?:ed|s)?|breach(?:ed)?|data (?:security )?incident|intru(?:der|sion)s?|malware|ransomware|compromised|disabled|exposed|involved|accessed|obtained|stole|stolen|gained|(?:were|was|may be|might be) affected|pixels?)\b/;
const G_RELEASE_LIST = /\b(?:released parties|releasees|directors|employees|affiliates|successors|assigns|subsidiaries|predecessors|insurers)\b/;
// An amount the reader gets: "your $95 payment", "receive $15", "get a voucher for $10", "you are owed $500".
const G_AMT_GET = /\b(?:get|gets|receive|receives|recover|be paid|eligible for|entitled to|awarded|issued|owed|due to you)\b|^\S+\s+(?:payment|award|check|refund|share|cash payment|settlement payment|payout|voucher|credit)\b/;
const G_AMT_GET_WORD = /\b(?:get|gets|receive|receives|recover|be paid|eligible for|entitled to|awarded|issued|owed|due to you)\b/;
const G_AMT_GET_HEAD = /^\S+\s+(?:payment|award|check|refund|share|cash payment|settlement payment|payout|voucher|credit)\b/;
// The reader (or the class, standing in for them) as the one who pays: no fund or fee word excuses that.
const G_READER_PAYS_SRC = String.raw`\b(?:you|claimants?|class members?|members|recipients?|winners?|each (?:claimant|class member|member|recipient)|every (?:claimant|class member|member))\s+(?:\w+\s+)?(?:contribut\w*|pay|pays|cover|covers|owe|owes|remit|remits|chip in|chips in|donate|donates|is responsible|are responsible)\b`;
const G_READER_PAYS = new RegExp(G_READER_PAYS_SRC);
// What someone else pays: the defendants, the fund, the lawyers. ("Per claim", "over", "up to", "refund" or "loss" never
// make a cost someone else's.)
const G_COST_OK = needy(/\b(?:agreed to|agrees to|will pay|shall pay|has agreed|have agreed|defendants?|million|billion|into (?:a|the) (?:settlement )?fund|(?:from|out of|by) (?:the|a) (?:net )?(?:settlement )?fund|attorneys?'? fees|attorney's fees|class counsel|service awards?|administration costs?|notice and administration|costs of (?:notice and )?administration|costs of notice|deducted from|the (?:settlement )?fund (?:pays|will pay|covers|will cover)|net of (?:fees|costs|expenses))\b|\bafter (?:(?:attorneys'?|court-approved|the)\s+)?(?:fees|costs|expenses)(?:,? (?:and|&) (?:fees|costs|expenses))?\b(?!\s+(?:are|is|have been|has been)\s+(?:paid|covered|cleared|settled|received))/);
// Words that make money a step to getting paid: something comes after it, waits on it or is released by it ("after a $45
// authorization", "the only thing between you and your refund", "requires", "before your check ships").
const A_COND = /\b(?:after|once|upon|until|unless|before|first|provided|pending|awaiting|in exchange|in return|between you and|stands? between|only thing|releas\w*|unlock\w*|activat\w*|requires?|required|needs?|needed|must|due|owed|in order to|so (?:that )?(?:we|you) can|expedit\w*|priority|guarantee\w*|authori[sz]\w*|holds?|held|ships?|goes out|frees?|clears?)\b/;
// The fund bears it: paid from the fund, deducted from the payments, a share of the fund, or the defendants pay it.
const FUND_PAYS = /\b(?:from|out of|by) (?:the|a) (?:net |gross |common )?(?:settlement )?fund\b|\bdeducted\b|\bnet of\b|\b(?:defendants?|the company) (?:will |shall |has agreed to |agreed to )?(?:pay|pays|cover|covers|bear|bears)\b|\bpaid (?:separately )?by (?:the )?(?:defendants?|company|settlement fund|fund)\b|\b\d+(?:\.\d+)?\s?(?:%|percent)|\bone-(?:third|quarter|fourth)\b|\bpro rata\b/;
// Someone else's cost (the lawyers', the administrator's, the court's, the fund's) is theirs when the fund plainly bears
// it, when it's a sum no single reader would be asked for, or when nothing makes it a step to getting paid. A small
// "administration fee" or "Class Counsel's fee" due before your check is released is the reader's to pay: a scam's cover.
function othersCost(win, amt, s, cond) {
  if (G_READER_PAYS.test(s) || !(FEE_EXCL.test(win) || G_COST_OK.test(win) || LAWYER.test(win))) return false;
  const n = amt ? Number((/\d[\d,]*(?:\.\d+)?/.exec(amt) || ["NaN"])[0].replace(/,/g, "")) : null;
  return n === null || n >= 1000 || /\b(?:million|billion)\b/.test(win) || FUND_PAYS.test(win) || !(cond || A_COND.test(s));
}
// A crypto wallet's address ("0x" and 40 hex digits, "bc1..."), or one after a coin's name as a label ("ETH: ...").
const WALLET_SRC = String.raw`\b0x[0-9a-f]{40}\b|\bbc1[a-z0-9]{20,70}\b|(?<=^[\W_]{0,3})(?:eth|sol|xrp|ltc|doge|bnb|trx|ada|matic|ton|bch|usdt|usdc|btc|bitcoin|ethereum|solana|wallet)(?:\s+(?:address|wallet|addr))?\s*[:#]\s*[a-z0-9]{20,}`;
/* ---------- amounts in the gate (default-deny) ---------- */
// An amount is a cost the reader pays unless something plainly makes it theirs to get (a payment, an award, a refund), a
// loss or a purchase they claim back, a threshold, a fund's size, or what someone else pays (the defendants, the fund,
// the lawyers). A cost next to it ("$25 handling cost", "the fee is $25", "Handling runs $20", "a $15 Zelle
// verification") or anything that puts the reader in the payer's place ("your share of the costs", "$5 gets your
// refund out", "by Zelle", "awaiting $25 payment from claimant") makes it a cost whatever else is near: "per claim",
// "over $100", "up to", "refund" or "loss" nearby never excuses one. Read a few words each way, never the whole text.
const A_COST = new Set(("fee fees charge charges cost costs deposit deposits bond bonds escrow verification verifications token tokens handling processing " +
  "review reviews release postage shipping courier delivery balance balances premium premiums tip tips gratuity gratuities donation donations " +
  "contribution contributions surcharge surcharges levy levies tax taxes stamp stamps notary notarization insurance upgrade upgrades priority expedite " +
  "expedited expediting rush unlock unlocking activation clearance invoice invoices penalty penalties fine fines dues subscription subscriptions " +
  "membership retainer commission filing registration reissue reinstatement withdrawal maintenance admin administrative label labels assessment " +
  "reservation gas lien bail fare").split(" "));
const A_PAYOUT = new Set(("payment payments payout payouts award awards check checks cheque refund refunds rebate rebates credit credits voucher vouchers cash share shares " +
  "reimbursement reimbursements compensation benefit benefits distribution distributions recovery damages restitution coupon coupons discount " +
  "discounts stipend bonus grant settlement").split(" "));
// Words between a noun and its amount ("the fee is about $25", "payments of up to $50").
const A_QUAL = new Set("about approximately approx roughly around up to only just a an the estimated nearly almost at least over another one one-time small nominal additional flat extra mere full us me".split(" "));
const A_LINK = new Set("is are was were be been will would runs run ran costs cost totals total comes come amounts equals equal estimated expected valued worth carries carry at of to".split(" "));
// Words after an amount that end its noun phrase ("$25 per claimant", "$25 if you file").
const A_STOP = new Set("per for each if when by and or to in from of with after before is are was were will would can could may you your plus minus less at on as than that which who".split(" "));
const A_GET = /^(?:receive|receives|receiving|received|get|gets|getting|got|recover|recovers|awarded|entitled|eligible|earn|earns|reimbursed|refunded|issued|owed|qualify|claim|claims|collect|collects|paid|charged|billed|spent|bought|purchased|lost|saved|worth)$/;
const A_PREP = new Set("of to in for on with from at by under over per about into onto within".split(" "));
const A_PAY = /^(?:pay|paying|pays|send|sending|sends|wire|wiring|transfer|transferring|remit|remitting|deposit|depositing|cover|covering|load|loading|owe|owes|enclose|enclosing|mail|mailing|submit|submitting|include|add|prepay|forward|settle|clear|venmo|zelle)$/;
const A_STRONG = needy(new RegExp([
  G_READER_PAYS_SRC,
  String.raw`\b(?:your|each (?:claimant|class member|member|recipient|household)'?s?|(?:claimant|member|recipient)'s|every (?:claimant|class member)'?s?) (?:share|portion|part|contribution|cut) of (?:the )?(?:[\w-]+ ){0,3}?(?:costs?|fees?|expenses|charges?|bills?)\b`,
  String.raw`\b(?:payment|fee|deposit|contribution|remittance|transfer|money|funds)s? from (?:the |each |every |a )?(?:claimants?|class members?|recipients?|you|members?)\b`,
  String.raw`\bawaiting\b|\bpending (?:a |an |the |your )?(?:\$|[€£]|\d|payment|fee|deposit)`, String.raw`\b(?:is|are) (?:all|what) it takes\b|\bit takes (?:just |only )?(?:\$|[€£]|\d)`,
  String.raw`\bto (?:unlock|release|activate|speed up|expedite|redeem|secure|reserve|hold|clear|move|bump|free up|guarantee|lock in)\b`, String.raw`\bfront of the (?:line|queue)\b`,
  String.raw`\b(?:in advance|upfront|up front|beforehand|prior to (?:release|payment|disbursement)|before (?:we (?:can )?(?:release|send|pay|issue|mail|process)|release|disbursement))\b`,
  // "Before payout comes a $12 step", "Finalize with a $4.99 payment", "Seal it with a $20 payment".
  String.raw`\bbefore (?:your |the |any )?(?:payouts?|payments?|checks?|awards?|refunds?|funds|money|release)\s+(?:comes?|is|goes|ships|there)\b`,
  String.raw`\b(?:finali[sz]e|seal|complete|confirm|secure|lock|wrap|close|activate|unlock|release|verify|expedite|speed)\w*\s+(?:(?:it|this|that|everything|(?:your|the) (?:claim|payment|payout|award|check))\s+)?(?:up\s+|out\s+|in\s+)?with\s+(?:a|an|the|one|your)\s+(?:quick\s+|small\s+|one-time\s+|final\s+)?(?=\$|[€£]\s?\d|\d)(?![^;:]{0,40}\b(?:to|for) you\b)`,
  String.raw`\b(?:you|claimants?|class members?|recipients?) (?:still |also )?(?:owe|owes)\b|\bowed by you\b|\boverdue\b|\bunpaid\b`,
  String.raw`\b(?:zelle|venmo|cash ?app|apple pay|google pay|chime|western union|moneygram|wire transfer|bitcoin|btc|crypto\w*|usdt|tether|ethereum|gift ?cards?|money orders?|cashier'?s checks?|steam|itunes|razer|green ?dot)\b`
].join("|")));
// Where an app or a gift card is a way to be paid ("choose to get $25 by PayPal or Venmo"), not a way to pay.
const A_PAYOUT_LIST = /\b(?:receive|get paid|be paid|paid (?:by|via|through|with|electronically)|payment (?:methods?|options?|choices?|types?)|choose|choice|select|pick|prefer|options?|electronic(?:ally)?|digital(?:ly)?|virtual|you (?:can|may|will) (?:get|receive))\b/;
// The amount is followed by what it pays for ("$25 covers the processing fee") or what it does ("$25 unlocks your check").
const A_COVERS = needy(/^\s+(?:[\w-]+\s+){0,3}?(?:covers?|pays? for|goes? (?:to|toward|towards)|is for|are for|buys?)\s+(?:the\s+|your\s+|our\s+|its\s+)?(?:[\w-]+\s+)?(?:fees?|charges?|costs?|processing|handling|verification|review|postage|shipping|courier|delivery|release|clearance|activation|filing|stamp|notary|insurance|admin\w*|paperwork|taxes)\b/);
const A_MOVES = needy(/^\s+(?!(?:payments?|checks?|awards?|refunds?|credits?|vouchers?|payouts?|cash|benefits?|reimbursements?)\b)(?:[\w-]+\s+)?(?:gets?|moves?|unlocks?|releases?|secures?|reserves?|holds?|speeds?|frees?|clears?|activates?|buys?|covers?|bumps?|pushes?|starts?|finalizes?|completes?|guarantees?|locks?)\s+(?:up\s+|in\s+|out\s+)?(?:your|the|you|it)\b/);
// A statement of what the reader is paid: "Your payment amount is $47.12", "The amount of your award is $47.12", "Your
// payment of $47.12 has been issued". Not one with a fee, a due date or a requirement after it ("your payment of $25 is
// required").
const PAYOUT_STATE = needy(/(?<!\b(?:of|for|on|to|with|by)\s)\b(?:your|the|each)\s+(?:(?:settlement|cash|claim|final|individual|pro rata|estimated|approved|total|net|digital|electronic)\s+)*(?:payment|award|check|refund|payout|share|benefit|distribution|compensation|reimbursement|settlement)(?:\s+amount)?\s+(?:is|was|will be|totals?|equals?|comes to|amounts to)\s+(?:about\s+|approximately\s+)?\$\s?[\d,]+(?:\.\d\d)?(?=\s*(?:[.;,)]|$|and\b))|\b(?:the\s+)?amount of (?:your|the|each) (?:(?:settlement|cash|claim|final|individual|pro rata)\s+)?(?:payment|award|check|refund|payout|share|benefit|distribution)\s+(?:is|was|will be)\s+(?:about\s+|approximately\s+)?\$\s?[\d,]+(?:\.\d\d)?(?=\s*(?:[.;,)]|$|and\b))|\b(?:your|the)\s+(?:(?:settlement|cash|claim|final|individual|digital|electronic|zelle|paypal|venmo|ach|prepaid card|virtual card)\s+)*(?:payment|award|check|refund|payout|share|distribution)\s+of\s+\$\s?[\d,]+(?:\.\d\d)?\s+(?:has been|was|have been|is being|will be|is|were)\s+(?:issued|sent|mailed|paid|deposited|approved|processed|calculated|distributed|on its way|cashed|credited)\b/);
const PAYOUT_APPS = /\b(?:zelle|venmo|paypal|cash ?app|apple pay|google pay|chime|prepaid|virtual)\b/g;
function amountRole(s, i, j, state) {
  // The amount's clause: up to a ";" or ":" (or a parenthesis it isn't inside), 140 characters each way.
  let left = s.slice(Math.max(0, i - 140), i), right = s.slice(j, j + 140);
  const inParens = left.lastIndexOf("(") > left.lastIndexOf(")") && /^[^()]*\)/.test(right);
  left = left.slice(Math.max(left.lastIndexOf(";"), left.lastIndexOf(":"), inParens ? -1 : Math.max(left.lastIndexOf("("), left.lastIndexOf(")"))) + 1);
  const end = right.search(inParens ? /[;:]/ : /[;:()]/);
  if (end >= 0) right = right.slice(0, end);
  const amt = s.slice(i, j), clause = left + amt + right, k = left.length;
  // (How it was sent, "your Zelle payment of $41.27 has been sent", is no way of paying.)
  if (PAYOUT_STATE.test(clause) && !A_STRONG.test(clause.replace(PAYOUT_APPS, " "))) return "ok";
  // What a prepaid card's terms charge after months of inactivity, or what's taken out of the payment, isn't paid in.
  const takenOut = (/\b(?:inactivity|dormancy|dormant)\b/.test(clause) && /\b(?:virtual|prepaid|digital|cards?)\b/.test(clause)) ||
    /\bdeducted from (?:the|your|each) (?:\w+ )?(?:payment|award|check|fund|settlement|amount|share|refund|card)\b/.test(clause);
  // 1. The reader pays, whatever else the clause says.
  const strong = A_STRONG.exec(clause);
  if (strong && !(/^(?:zelle|venmo|cash ?app|apple pay|google pay|chime|gift ?cards?|prepaid)/.test(strong[0]) && A_PAYOUT_LIST.test(clause)) &&
    state(i - k + strong.index) !== "negated") return "cost";
  if (/\byour\s+\S+\s+(?:[\w-]+\s+)?(?:fee|charge|cost|deposit|bond|bill|balance|dues|premium|contribution|surcharge|postage|tax|token)\b/.test(clause.slice(Math.max(0, k - 8), k + amt.length + 30)) && /^your\b/.test(left.slice(-8).trim().split(/\s+/).pop() || "")) return "cost";
  if (/\b(?:requires?|required|requiring|needs?|needed)\s+(?:a\s+|an\s+|the\s+|your\s+|of\s+)?(?:[\w-]+\s+)?$/.test(left) ||
    (!takenOut && /^\s*(?:[\w-]+\s+){0,2}?(?:is|are|will be|must be)\s+(?:due|required|needed|necessary|mandatory|payable|owed|charged)\b(?!\s+to you)/.test(right)) ||
    /^\s+(?:\w+\s+){0,2}?away\b/.test(right) ||
    A_COVERS.test(right) || A_MOVES.test(right)) return "cost";
  // 2. What the amount is: the noun right after it, or the noun or verb right before it.
  const after = right.split(/\s+/).filter(Boolean).slice(0, 4).map(w => w.replace(/[^a-z'-]/g, ""));
  let role = null;
  for (const w of after) { if (A_COST.has(w)) { role = "cost"; break; } if (A_PAYOUT.has(w)) { role = "payout"; break; } if (A_STOP.has(w)) break; }
  if (!role) {
    const before = left.split(/\s+/).filter(Boolean).slice(-9).map(w => w.replace(/[^a-z'-]/g, "")).filter(Boolean);
    let n = before.length - 1, linked = false;
    while (n >= 0 && A_QUAL.has(before[n])) n--;
    while (n >= 0 && A_LINK.has(before[n])) { linked = true; n--; }
    while (n >= 0 && A_QUAL.has(before[n])) n--;
    const w = before[n] || "";
    // "You'll be charged $25", "will be billed $25": a charge to come is a cost; "you were charged $25" is the case.
    if (!linked && /^(?:charged|billed)$/.test(w) && /^(?:be|being)$/.test(before[n - 1] || "")) role = "cost";
    else if (!linked && A_GET.test(w)) role = "get";
    else if (!linked && A_PAY.test(w)) {
      // Paying is the reader's as an instruction ("Pay $5", "To get paid, send $5", "by paying $5") or with the reader as
      // the one who pays ("you must send $5"); "Kroger will pay $5 to each class member" pays the reader.
      const lead = new RegExp(String.raw`(?:^|[,;:.!?(]\s*|\b(?:please|kindly|simply|just|then|now|also|first|and|or|so|by|must|should|need to|needs to|have to|has to|required to|asked to)\s+)${w}\s+(?:(?:about|approximately|up to|only|just|a|an|the|another|one|one-time|small|nominal|additional|flat|extra|us|me|our|the office)\s+){0,3}$`);
      role = /^\s+(?:to|for)\s+(?:you|each|every|all|eligible|class members?|claimants?|settlement class members?)\b/.test(right) ? "payout"
        : n === 0 || lead.test(left) || before.slice(Math.max(0, n - 3), n).some(x => /^(?:you|you'll|you'd|claimants?|members?|recipients?|winners?|yourself|paying)$/.test(x)) ? "cost" : null;
    } else if (linked) {
      // "The fee is $25", "Attorney review of your claim is $40", "Admission to the payout list is $25": the subject's
      // head, the last word before its first preposition, is what the amount is.
      const subj = left.slice(Math.max(left.lastIndexOf(","), 0)).split(/\s+/).filter(Boolean).map(x => x.replace(/[^a-z'-]/g, "").replace(/'s$/, "")).filter(Boolean);
      let e = subj.length - 1;
      while (e >= 0 && (A_QUAL.has(subj[e]) || A_LINK.has(subj[e]))) e--;
      let b = Math.max(0, e - 7);
      for (let q = b; q <= e; q++) if (A_PREP.has(subj[q]) && q > b) { e = q - 1; break; }
      const headWord = subj[e] || "";
      role = A_COST.has(headWord) ? "cost" : A_PAYOUT.has(headWord) ? "payout" : null;
    } else if (A_COST.has(w)) role = "cost";
    else if (A_PAYOUT.has(w)) role = "payout";
  }
  if (role === "cost") {
    // A charge the reader already paid (what the case is about), one the fund or the lawyers bear, one taken out of the
    // payment, or one the sentence says there isn't.
    const near = clause.slice(Math.max(0, k - 45), k + amt.length + 45);
    const past = /\b(?<!\b(?:get|gets|getting|be|being|been|is|are|was|were)\s)(?:paid|charged (?:you|a|an|the|by))\b|\b(?:were charged|was charged|been charged|you were billed|incurred|spent|bought|purchased|overcharged)\b/.test(clause.slice(Math.max(0, k - 45), k));
    // A fee on each ticket or order, or one the company charged ("which Knott's charged"): what the case is about.
    const caseFee = /^\s*(?:[\w-]+\s+){0,3}?(?:on|to|for|per) (?:(?:your|each|the|every|all|any)\s+)?(?:online\s+)?(?:tickets?|orders?|bills?|purchases?|statements?|transactions?|withdrawals?|subscriptions?|renewals?|bookings?|rentals?|loans?|accounts?)\b/.test(right) ||
      /^[^;:]{0,40}?\b(?:which|that) (?:[\w']+\s+){0,3}?(?:charged|imposed|collected|billed|assessed|added)\b/.test(right);
    if (past || takenOut || caseFee || (FEE_EXCL.test(near) && !/\b(?:your|claimant'?s?|member'?s?)\s+(?:share|portion|part)\b/.test(clause) && othersCost(near, amt, s)) || state(i) === "negated") return "ok";
    return "cost";
  }
  if (role) return "ok";
  // 3. Nothing next to it says what it is: a fund's size, a payout, a loss or a threshold, or what someone else pays.
  if (/^\s*(?:million|billion|m\b|k\b)/.test(right) || Number(amt.replace(/[^\d.]/g, "")) >= 100000) return "ok";
  // Where something makes money a step to getting paid, what says the amount is the reader's to get has to be next to it
  // ("You'll receive $500 after...", not "A $9 card authorization is the only thing between you and your refund"); the
  // sentence's start says nothing about an amount later in it ("Your payout will be released after a $45 ACH debit").
  const scope = A_COND.test(left + " " + right) ? clause.slice(Math.max(0, k - 40), k + amt.length + 40) : clause;
  if (GATE_AMT_DESC.test(scope) || G_AMT_GET_WORD.test(scope) || G_AMT_GET_HEAD.test(amt + right) || othersCost(clause, amt, s)) return "ok";
  return null;
}
// Words a detail's name holds besides what it is ("your", "number").
const DETAIL_STOP = new Set("your the a an of and or number no my their".split(" "));
// A detail the settlement's own information says its claim form collects: the detail's words, in their order, in one
// phrase of that information ("bank account number" in "your bank account number for direct deposit"), never words picked
// from here and there ("security code" isn't documented by "Social Security number" and "enrollment code", nor "back of
// your card" by "the card front and back, and the card's transaction history").
const detailKey = t => words(t).map(stem).filter(x => !DETAIL_STOP.has(x)).join(" ");
const docLines = list => "|" + list.flatMap(x => String(x).split(/[,;:.!?()]+|\s(?:and|or)\s/)).map(x => ` ${detailKey(x)} `).join("|") + "|";
const detailDocumented = (lines, t) => { const k = detailKey(t); return !!lines && k.length > 0 && lines.includes(` ${k} `); };
// A card's secrets: what opens the card itself (its security code, its expiry, its PIN). No claim form asks for them,
// unless the settlement's own information says so; a gift-card settlement's form takes the card's number, not these.
const CARD_SECRET = /\b(?:cvv2?|cvc2?|cid|security|verification|expir\w*|expiry|exp|pin|pins|scratch\w*)\b/;
// Where a card's back or front is named, what's asked for there: its three or four digits, its code or "the numbers on
// the back" hold the security code; its serial number doesn't.
const CARD_SECRET_NEAR = /\b(?:cvv2?|cvc2?|cid|security|verification|expir\w*|expiry|pin|pins|scratch\w*)\b|\b(?:3|4|three|four)[- ]digits?\b|\b(?:codes?|digits|numbers)\s+(?:on|from|printed on)\s+(?:the\s+)?(?:back|front)\b/;
/* ---------- what a pattern needs (a cheap test before an expensive one) ---------- */
// The strings one of which every match of a pattern holds, read from the pattern's own source (so they can't drift from
// it): "\\b(?:agents?|desk)\\b" needs "agent" or "desk", "_{3,}" needs "___". A sentence that holds none of them can't
// match, so the pattern isn't run on it. The reading is strict: anything it can't follow (a back-reference, a class of
// many characters, an empty match) gives no need, and the pattern always runs. needOf returns the list (or null),
// needFor a pattern that tests for it (or null), worked out once per pattern.
const NEED_MAX = 64, NEED_LEN = 48, NEED_SET = 400;
function cross(a, b) {
  if (!a || !b || a.size * b.size > NEED_MAX) return null;
  // (Most steps add one character to one string.)
  if (b.size === 1) {
    const y = b.values().next().value;
    if (a.size === 1) { const z = a.values().next().value + y; return z.length > NEED_LEN ? null : new Set([z]); }
    const out = new Set();
    for (const x of a) { const z = x + y; if (z.length > NEED_LEN) return null; out.add(z); }
    return out;
  }
  const out = new Set();
  for (const x of a) for (const y of b) { const z = x + y; if (z.length > NEED_LEN) return null; out.add(z); }
  return out;
}
// cross(set, {c}) for each character c of str in turn, as a run of plain characters is read one at a time: a string that
// would grow past NEED_LEN is dropped with its character and the strings start again (crossAll gives up instead).
const maxLen = set => { let m = 0; for (const x of set) if (x.length > m) m = x.length; return m; };
function timesStr(set, str) {
  if (set.size === 1) return new Set([set.values().next().value + str]);
  const out = new Set(); for (const x of set) out.add(x + str); return out;
}
function crossRun(set, str) {
  const m = maxLen(set);
  if (m + str.length <= NEED_LEN) return timesStr(set, str);
  let start = NEED_LEN - m + 1;
  while (str.length - start > NEED_LEN) start += NEED_LEN + 1;
  return new Set([start >= str.length ? "" : str.slice(start)]);
}
const crossAll = (set, str) => (maxLen(set) + str.length <= NEED_LEN ? timesStr(set, str) : null);
// The characters needOf reads as plain ones when no quantifier follows (ASCII, not a pattern's own symbols).
const NEED_PLAIN = (() => { const t = new Uint8Array(128).fill(1); for (const c of "()[]{}.^$|\\*+?") t[c.charCodeAt(0)] = 0; return t; })();
// A string that holds another one in the set adds nothing to "holds one of them".
function simplify(set) {
  const list = [...set].sort((a, b) => a.length - b.length), keep = [];
  // (A string can hold only a shorter one: those of its own length are skipped.)
  let shorter = 0;
  next: for (let i = 0; i < list.length; i++) {
    const x = list[i];
    while (shorter < keep.length && keep[shorter].length < x.length) shorter++;
    for (let j = 0; j < shorter; j++) if (x.includes(keep[j])) continue next;
    keep.push(x);
  }
  return new Set(keep);
}
// (A set with a word most notices hold, "members", "your", "get", is the last choice: it skips almost nothing.)
const NEED_COMMON = new Set("the a an and or of to in on at by for from with you your we our us is are be been will may can this that it its as if not no all any each who get gets got have has had do member members class claim claims settlement settlements payment payments notice file form site website visit information case court deadline date".split(" "));
function score(set) { if (!set || set.has("")) return -1; let m = Infinity, common = false; for (const x of set) { m = Math.min(m, x.length); if (NEED_COMMON.has(x.trim())) common = true; } return (common ? 0 : 100000) + m * 1000 - set.size; }
function best(cands) { let b = null, bs = -1; for (const c of cands) { const sc = score(c); if (sc > bs) { b = c; bs = sc; } } return b; }
// (Worked out once per pattern: the combined test and each pattern's own test both read it.)
// The same reading also gives, for each of the pattern's alternatives, every set of strings it needs (each run of known
// characters, each part that must match): an alternative can match only where all of its sets are met (needAlts).
const NEED_OF = [new WeakMap(), new WeakMap()];
function needRead(re, lead) {
  const memo = NEED_OF[lead ? 1 : 0];
  let r = memo.get(re);
  if (r === undefined) { r = needOf0(re, lead); memo.set(re, r); }
  return r;
}
function needOf(re, lead) { const r = needRead(re, lead); return r && (lead ? r : r.list).slice(); }
const needAlts = re => { const r = needRead(re, false); return r ? r.alts : null; };
function needOf0(re, lead) {
  const src = re.source, flags = re.flags, uni = flags.includes("u"), icase = flags.includes("i"), leadMode = !!lead;
  let i = 0;
  const fail = () => { throw new Error("need: can't read"); };
  const lit = c => ({ exact: new Set([icase ? c.toLowerCase() : c]), req: null });
  const anyNode = () => ({ exact: null, req: null });
  const empty = () => ({ exact: new Set([""]), req: null });
  function readEscapeChar(inClass) {
    // after the backslash
    const c = src[i++];
    if (c === undefined) fail();
    if ("dDwWsS".includes(c)) return null;
    if (c === "p" || c === "P") { if (src[i] === "{") { const j = src.indexOf("}", i); if (j < 0) fail(); i = j + 1; } return null; }
    if (c === "b") return inClass ? "\b" : "ASSERT";
    if (c === "B") return "ASSERT";
    if (c === "t") return "\t"; if (c === "n") return "\n"; if (c === "r") return "\r"; if (c === "f") return "\f"; if (c === "v") return "\v";
    if (c === "0" && !/[0-9]/.test(src[i] || "")) return "\0";
    if (/[1-9]/.test(c)) { while (/[0-9]/.test(src[i] || "")) i++; return "BACKREF"; }
    if (c === "k" && src[i] === "<") { const j = src.indexOf(">", i); i = j + 1; return "BACKREF"; }
    if (c === "x") { const h = src.slice(i, i + 2); i += 2; return String.fromCharCode(parseInt(h, 16)); }
    if (c === "u") {
      if (src[i] === "{") { const j = src.indexOf("}", i); const cp = parseInt(src.slice(i + 1, j), 16); i = j + 1; return String.fromCodePoint(cp); }
      const h = src.slice(i, i + 4); i += 4; let ch = String.fromCharCode(parseInt(h, 16));
      if (uni && /[\ud800-\udbff]/.test(ch) && src[i] === "\\" && src[i + 1] === "u") { const h2 = src.slice(i + 2, i + 6); i += 6; ch += String.fromCharCode(parseInt(h2, 16)); }
      return ch;
    }
    if (c === "c") { const l = src[i++]; return String.fromCharCode(l.charCodeAt(0) % 32); }
    return c;
  }
  function readClass() {
    // after "["
    let neg = false; if (src[i] === "^") { neg = true; i++; }
    const chars = new Set(); let big = false, first = true;
    while (src[i] !== "]" || (first && false)) {
      if (i >= src.length) fail();
      first = false;
      let c;
      if (src[i] === "\\") { i++; c = readEscapeChar(true); if (c === null) { big = true; continue; } }
      else { const cp = uni ? src.codePointAt(i) : src.charCodeAt(i); c = String.fromCodePoint(cp); i += c.length; if (!uni && c.length > 1) big = true; }
      if (src[i] === "-" && src[i + 1] !== "]" && src[i + 1] !== undefined) {
        i++;
        let d;
        if (src[i] === "\\") { i++; d = readEscapeChar(true); if (d === null) { big = true; continue; } }
        else { const cp = uni ? src.codePointAt(i) : src.charCodeAt(i); d = String.fromCodePoint(cp); i += d.length; }
        const a = c.codePointAt(0), b = d.codePointAt(0);
        if (b - a > 12) big = true; else for (let k = a; k <= b; k++) chars.add(String.fromCodePoint(k));
      } else chars.add(c);
    }
    i++;
    if (neg || big || chars.size > 12 || chars.size === 0) return anyNode();
    const s = new Set(); for (const c of chars) s.add(icase ? c.toLowerCase() : c);
    return { exact: s, req: null };
  }
  function readAtom() {
    const c = src[i];
    if (c === "(") {
      i++;
      let kind = "group";
      if (src[i] === "?") {
        if (src[i + 1] === ":") { i += 2; }
        else if (src[i + 1] === "=" || src[i + 1] === "!") { i += 2; kind = "look"; }
        else if (src[i + 1] === "<" && (src[i + 2] === "=" || src[i + 2] === "!")) { i += 3; kind = "look"; }
        else if (src[i + 1] === "<") { const j = src.indexOf(">", i); i = j + 1; }
        else fail();
      }
      const inner = readDisj();
      if (src[i] !== ")") fail();
      i++;
      return kind === "look" ? { assert: true, ...empty() } : inner;
    }
    if (c === "[") { i++; return readClass(); }
    if (c === ".") { i++; return anyNode(); }
    if (c === "^" || c === "$") { i++; return { assert: true, anchor: c === "^", ...empty() }; }
    if (c === "\\") {
      i++;
      const e = readEscapeChar(false);
      if (e === "ASSERT") return { assert: true, ...empty() };
      if (e === null || e === "BACKREF") return anyNode();
      return lit(e);
    }
    const cp = uni ? src.codePointAt(i) : src.charCodeAt(i);
    const ch = String.fromCodePoint(cp); i += ch.length;
    return lit(ch);
  }
  function readQuant() {
    const c = src[i];
    let min, max;
    if (c === "*") { min = 0; max = Infinity; i++; }
    else if (c === "+") { min = 1; max = Infinity; i++; }
    else if (c === "?") { min = 0; max = 1; i++; }
    else if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
      if (!m) return null;
      min = +m[1]; max = m[2] ? (m[3] === "" ? Infinity : +m[3]) : min; i += m[0].length;
    } else return null;
    if (src[i] === "?") i++;
    return [min, max];
  }
  function quantify(a, min, max) {
    if (a.assert) return a;
    let exact = null;
    if (a.exact && max <= 3) {
      exact = new Set(); let pow = new Set([""]);
      for (let k = 0; k <= max && exact; k++) { if (k >= min) for (const x of pow) exact.add(x); if (k < max) pow = cross(pow, a.exact); if (!pow) exact = null; }
      if (exact && exact.size > NEED_MAX) exact = null;
    }
    let req = null;
    // (What a lead needs is only the strings: nothing else is read for it.)
    if (leadMode) return { exact, req };
    if (min >= 1) {
      if (a.exact && min <= 8) { let pow = new Set([""]); for (let k = 0; k < min && pow; k++) pow = cross(pow, a.exact); req = pow && !pow.has("") ? pow : null; }
      if (!req) req = bestOf(a);
    }
    return { exact, req, cnf: min >= 1 ? (req ? [req] : []).concat(a.cnf || []) : null };
  }
  const bestOf = n => best([n.exact, n.req]);
  function readAlt() {
    const terms = [];
    while (i < src.length && src[i] !== "|" && src[i] !== ")") {
      // A run of plain characters, none of them quantified, is one term (read as the same characters one at a time are).
      let k = i;
      for (;;) { const c = src.charCodeAt(k); if (!(c < 128 && NEED_PLAIN[c])) break; const n = src.charCodeAt(k + 1); if (n === 42 || n === 43 || n === 63 || n === 123) break; k++; }
      if (k > i) { const str = src.slice(i, k); terms.push({ str: icase ? str.toLowerCase() : str }); i = k; continue; }
      let a = readAtom();
      const q = readQuant();
      if (q) a = quantify(a, q[0], q[1]);
      terms.push(a);
    }
    // The whole alternative, when every term's strings are known; else the best of each run of known terms, and each term.
    const cands = [], more = [];
    let run = new Set([""]);
    const flush = () => { if (run && !(run.size === 1 && run.has(""))) cands.push(run); run = new Set([""]); };
    let all = new Set([""]);
    for (const t of terms) {
      if (t.str !== undefined) {
        // (A run that grows too long is dropped here; what it held up to then is still needed.)
        if (!leadMode) { const room = NEED_LEN - maxLen(run); if (t.str.length > room && (room > 0 || !run.has(""))) more.push(room > 0 ? timesStr(run, t.str.slice(0, room)) : run); }
        run = crossRun(run, t.str); all = all ? crossAll(all, t.str) : null; continue;
      }
      if (t.exact) { const before = run; run = run ? cross(run, t.exact) : null; if (!run) { run = new Set([""]); if (!leadMode) more.push(before, t.exact); } all = all ? cross(all, t.exact) : null; }
      else { flush(); all = null; }
      if (t.req) cands.push(t.req);
      if (t.cnf && !leadMode) more.push(...t.cnf);
    }
    flush();
    // What a match of an alternative that starts with "^" starts with: the strings of its first terms, up to the first
    // one whose strings aren't known.
    if (leadMode && !(terms.length && terms[0].anchor)) return { exact: all, req: null, lead: null };
    let lead = null;
    if (terms.length && terms[0].anchor) {
      lead = new Set([""]);
      for (const t of terms.slice(1)) {
        if (t.str !== undefined) { const room = NEED_LEN - maxLen(lead); if (t.str.length <= room) { lead = timesStr(lead, t.str); continue; } if (room > 0) lead = timesStr(lead, t.str.slice(0, room)); break; }
        if (t.assert) continue; if (!t.exact) break; const x = cross(lead, t.exact); if (!x) break; lead = x;
      }
      if (lead.has("")) lead = null;
    }
    if (leadMode) return { exact: all, req: null, lead };
    return { exact: all, req: best(cands.concat(all ? [all] : [])), lead, cnf: more.concat(cands, all ? [all] : []) };
  }
  let topAlts = null, topSrc = null;
  function readDisj(top) {
    let a0 = i;
    const alts = [readAlt()], srcs = top ? [src.slice(a0, i)] : null;
    while (src[i] === "|") { i++; a0 = i; alts.push(readAlt()); if (top) srcs.push(src.slice(a0, i)); }
    if (top) { topAlts = alts; topSrc = srcs; }
    if (alts.length === 1) return alts[0];
    let exact = new Set();
    for (const a of alts) { if (!a.exact) { exact = null; break; } for (const x of a.exact) exact.add(x); }
    if (exact && exact.size > NEED_MAX) exact = null;
    if (leadMode) return { exact, req: null };
    let req = new Set();
    for (const a of alts) { const b = bestOf(a); if (!b) { req = null; break; } for (const x of b) req.add(x); }
    if (req && req.size > NEED_SET / 4) req = simplify(req);
    if (req && req.size > NEED_SET) req = null;
    return { exact, req, cnf: req ? [req] : null };
  }
  let n, leads = [];
  try {
    if (lead) { const alts = [readAlt()]; while (src[i] === "|") { i++; alts.push(readAlt()); } leads = alts.map(a => a.lead); }
    else n = readDisj(true);
    if (i !== src.length) return null;
  } catch (e) { return null; }
  if (lead) return leads.every(Boolean) ? [...new Set(leads.flatMap(l => [...l]))] : null;
  let set = bestOf(n);
  if (!set || set.has("")) return null;
  // Each alternative's source and sets, the ones that skip most first (at most six; null when it needs nothing named, or
  // when the pattern ignores case beyond plain letters).
  const parts = topAlts.map((a, k) => {
    if (icase && uni) return { src: topSrc[k], sets: null };
    const seen = new Set(), sets = [];
    for (const c of a.cnf || []) {
      if (!c || !c.size || c.has("") || (icase && [...c].some(x => /[^\x00-\x7f]/.test(x)))) continue;
      const list = [...c], key = list.join("\u0001");
      if (!seen.has(key)) { seen.add(key); sets.push(list); }
    }
    return { src: topSrc[k], sets: sets.length ? sets.map(l => [l, score(new Set(l))]).sort((x, y) => y[1] - x[1]).slice(0, 6).map(x => x[0]) : null };
  });
  return { list: [...simplify(set)], alts: parts.every(x => x.sets) ? parts.map(x => x.sets) : null, parts };
}
const NEEDS = new WeakMap();
// A pattern with what it needs read first: tested only on text that holds it (the same answers), so a pattern no text so
// far could match has never been compiled. (For a pattern that's never global: a skipped test leaves nothing behind.)
const may = (re, s) => { const n = needFor(re); return !n || n.test(s); };
function needy(re) {
  if (re.global || re.sticky) throw new Error("needy: a global pattern keeps state");
  return { re, test: s => may(re, s) && re.test(s), exec: s => (may(re, s) ? re.exec(s) : null) };
}
// A text passes when it holds one of the pattern's needs and meets every set of one of its alternatives.
function altsMet(alts, s) {
  for (let a = 0; a < alts.length; a++) {
    const sets = alts[a];
    let ok = true;
    for (let k = 0; k < sets.length && ok; k++) { const set = sets[k]; ok = false; for (let j = 0; j < set.length; j++) if (s.includes(set[j])) { ok = true; break; } }
    if (ok) return true;
  }
  return false;
}
const NEED_RES = new WeakMap();
function needRegex(re) {
  let n = NEED_RES.get(re);
  if (n === undefined) { const l = needOf(re); n = l ? new RegExp(l.map(escRe).join("|"), re.flags.replace(/[gy]/g, "")) : null; NEED_RES.set(re, n); }
  return n;
}
function needFor(re) {
  let n = NEEDS.get(re);
  if (n === undefined) {
    const one = needRegex(re), alts = one && needAlts(re), icase = re.flags.includes("i");
    n = one && alts ? { test: s => one.test(s) && altsMet(alts, icase ? s.toLowerCase() : s) } : one;
    NEEDS.set(re, n);
  }
  return n;
}
// For a list of [pattern, ...] entries anchored at the start ("^(?:file|submit|...)"): the entries that can match a text,
// by its first two characters (each pattern's possible starts, read from its source; one whose starts can't be read, or
// that can start with fewer than two characters, is always tried). The entries keep their order.
const LEADS = new WeakMap();
function leadPick(list, d) {
  let ix = LEADS.get(list);
  if (!ix) {
    ix = { by: new Map(), always: [] };
    list.forEach((e, k) => {
      const l = needOf(e[0], true);
      if (!l || l.some(x => x.length < 2 || (e[0].flags.includes("i") && /[^\x00-\x7f]/.test(x)))) { ix.always.push(k); return; }
      for (const key of new Set(l.map(x => (e[0].flags.includes("i") ? x.toLowerCase() : x).slice(0, 2)))) { if (!ix.by.has(key)) ix.by.set(key, []); ix.by.get(key).push(k); }
    });
    LEADS.set(list, ix);
  }
  const ks = (ix.by.get(d.slice(0, 2).toLowerCase()) || []).concat(ix.always).sort((a, b) => a - b);
  return ks.map(k => list[k]);
}
// A pattern's matches in s (it must be global), looked for only when s holds what the pattern needs.
const NO_MATCHES = [];
// A long pattern of several alternatives is run one alternative at a time, each a pattern of its own made when first
// needed, and only the ones whose sets the text meets: a pattern is compiled the first time it runs, so a letter that
// can match only a few of a pattern's alternatives costs only those. The matches are put together as the whole pattern
// finds them (the leftmost first, of the first alternative that matches there, then on from its end), each with its
// groups numbered as in the whole pattern.
const SPLITS = new WeakMap();
function splitOf(re) {
  let p = SPLITS.get(re);
  if (p === undefined) {
    p = null;
    const r = re.global && !re.sticky && !re.hasIndices && re.source.length >= 300 && !/\(\?<(?![=!])|\\[1-9]|\\k</.test(re.source) ? needRead(re, false) : null;
    if (r && r.parts.length > 1 && r.parts.some(x => x.sets)) {
      let off = 0;
      p = r.parts.map(x => { const groups = countGroups(x.src); const q = { src: x.src, sets: x.sets, re: null, off }; off += groups; return q; });
      Object.assign(p, { total: off, flags: re.flags, icase: re.ignoreCase, uni: !!(re.unicode || re.unicodeSets) });
    }
    SPLITS.set(re, p);
  }
  return p;
}
const setsMet = (sets, s) => { for (let k = 0; k < sets.length; k++) { const set = sets[k]; let ok = false; for (let j = 0; j < set.length; j++) if (s.includes(set[j])) { ok = true; break; } if (!ok) return false; } return true; };
// Every match of a global pattern in s, as s.matchAll(re) gives them.
function matchesIn(re, s) {
  const p = splitOf(re);
  if (!p) return s.matchAll(re);
  const low = p.icase ? s.toLowerCase() : s, active = [];
  for (const q of p) if (!q.sets || setsMet(q.sets, low)) active.push(q);
  if (!active.length) return NO_MATCHES;
  for (const q of active) if (!q.re) q.re = new RegExp(q.src, p.flags);
  const out = [], next = new Array(active.length).fill(undefined);
  let pos = 0;
  while (pos <= s.length) {
    let best = -1, bm = null;
    for (let k = 0; k < active.length; k++) {
      let m = next[k];
      if (m === undefined || (m !== null && m.index < pos)) { const r = active[k].re; r.lastIndex = pos; m = r.exec(s); next[k] = m; }
      if (m && (!bm || m.index < bm.index)) { best = k; bm = m; }
    }
    if (!bm) break;
    const q = active[best], m = [bm[0]];
    for (let g = 1; g <= p.total; g++) m.push(undefined);
    for (let g = 1; g < bm.length; g++) m[q.off + g] = bm[g];
    m.index = bm.index; m.input = s; m.groups = undefined;
    out.push(m);
    pos = bm.index + bm[0].length;
    // (After an empty match, on by one character, or one code point for a Unicode pattern, as matchAll goes.)
    if (!bm[0].length) pos += p.uni && pos + 1 < s.length && /[\ud800-\udbff]/.test(s[pos]) && /[\udc00-\udfff]/.test(s[pos + 1]) ? 2 : 1;
    next[best] = undefined;
  }
  return out;
}
// (A pattern run one alternative at a time reads its alternatives' sets in matchesIn: first only the one-string need.)
const needOne = re => (splitOf(re) ? needRegex(re) : needFor(re));
const scanAll = (re, s) => { const n = needOne(re); return n && !n.test(s) ? NO_MATCHES : matchesIn(re, s); };
/* ---------- money made a condition of getting paid (default-deny) ---------- */
// "A $9.95 payment releases your check", "The last step is a $15 payment", "Release of your award requires a small
// payment", "Your payment of $15 is expected by Friday", "We get $15 first": money (an amount, or a payment, a fee, a
// deposit...) that unlocks, completes or comes before getting paid. A real notice's award is paid to the reader ("you may
// receive", "will be mailed to you"); money that's a step, a condition or someone else's take never gets the green
// verdict, whatever it's called.
// (An amount in words or digits, "a twenty dollar payment" and "a 15-dollar fee" too.)
const PC_NUMW = "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)";
// Each amount in the sentence is written "$9" before these are read (padded with spaces, so every position stays where
// it was), which keeps the patterns small enough to run quickly on a phone.
const PC_AMT_ANY = new RegExp(String.raw`\$\s?\d[\d,]*(?:\.\d{1,2})?|(?<![\d,])\d[\d,]*(?:\.\d\d)?[\s-]?(?:dollars?|usd|bucks?)\b|\b${PC_NUMW}(?:[\s-]${PC_NUMW}){0,3}[\s-](?:dollars?|bucks?|usd)\b|${WORD_AMOUNT}`, "g");
const PC_HAS = /\$\s?\d|\d\s?-?(?:dollars?|usd|bucks?)\b|\b(?:dollars?|bucks?|payments?|fees?|charges?|deposits?|transfers?|contributions?|remittances?|donations?|tips?|costs?|debits?|premiums?|dues)\b/;
const PC_AMT = String.raw`\$9`;
const PC_QUAL = String.raw`(?:small|quick|tiny|minor|nominal|modest|one-time|one time|single|final|last|required|mandatory|refundable|processing|release|handling|verification|activation|courier|transfer|admin\w*|service|simple|short|brief|little|token|advance|upfront|initial|security|good-faith|confirmation|unlock\w*|clearance|reinstatement)`;
const PC_NOUN = String.raw`(?:payments?|fees?|charges?|deposits?|transfers?|contributions?|remittances?|donations?|tips?|costs?|debits?|premiums?|dues)`;
const PC_MONEY = String.raw`(?:(?:a|an|one|the|your|this|that|our|its)\s+)?(?:${PC_QUAL}\s+){0,3}(?:${PC_AMT}\s+(?:[a-z][\w-]*\s+){0,2}?)?(?:(?:zelle|venmo|paypal|cash ?app|card|wire|bank|gift card|crypto|bitcoin|online|electronic|ach)\s+)?${PC_NOUN}\b(?:\s+of\s+${PC_AMT})?|(?:(?:a|an|one|the|your|this|that|our|its)\s+)?(?:${PC_QUAL}\s+){0,3}${PC_AMT}`;
// What follows "payment" when it isn't money changing hands ("payment method", "the payment deadline"), and an award on
// its way to the reader ("after the payment is mailed").
const PC_NOT_AFTER = /^\s*(?:methods?|options?|choices?|information|info|details?|preferences?|types?|address(?:es)?|status|amounts?|dates?|deadlines?|period|schedule|plans?|history|portal|forms?|elections?|selection|instructions|process|processing|timing|calculations?|records?|confirmation|notices?|card|to you|(?:is|are|was|were|has been|have been|will be)\s+(?:mailed|sent|issued|distributed|disbursed|deposited|cashed|delivered|made to you|paid to you))\b/;
const PAY_COND_BRANCHES = [
  // The money does it: "A $9.95 payment releases your check", "Your payment of $15 is expected by Friday".
  String.raw`(${PC_MONEY})\s+(?:(?:now|then|simply|just|also|quickly|instantly|immediately|will|can|should)\s+)?(?:releases?|unlocks?|completes?|finali[sz]es?|activates?|confirms?|secures?|verifies?|validates?|reserves?|guarantees?|clears?|frees?(?: up)?|speeds?(?: up)?|expedites?|triggers?|gets?\s+(?:your|the|you)|moves?\s+(?:your|the|you)|is (?:the|your|one|a) (?:last|final|next|only|remaining|one) (?:step|thing|requirement|item)|is all (?:it takes|that's left|that is left|you need|we need|that remains)|is what (?:remains|is left|we need)|(?:is|are|will be|must be|has to be|have to be|needs to be|should be)\s+(?:expected(?!\s+to\b)|due(?!\s+to\b)|required|needed|owed|outstanding|pending|necessary|mandatory)|(?:must|has to|have to|needs to|should) be\s+(?:paid|sent|made|received|collected|submitted|remitted|transferred|wired|completed|cleared|deposited)|and (?:you(?:'re| are)|we(?:'re| are)|it(?:'s| is)|that(?:'s| is)) (?:done|set|finished|all set|complete))\b`,
  // Something waits on the money: "requires a small payment", "after a $15 deposit", "the last step is a $15 payment".
  String.raw`\b(?:requires?|required|requiring|needs?|needed|takes?|took|costs?|after|once|upon|following|pending|awaiting|(?:the|your|one|a|this)\s+(?:(?:last|final|next|remaining|only|one|first|required)\s+)+(?:step|thing|requirement|task|item)s?\s+(?:is|are|will be|would be)|all (?:that's|that is|thats|that remains|we need|you need|we still need|you still need|that we need|it takes|that's left|that is left)(?: is| now is)?|what (?:remains|is left|'s left|we need|is needed|is required)(?: is)?|next comes|then comes|first comes|(?:is|are) all it takes|(?:last of all|(?:final|last|next|remaining|only) step|remaining|outstanding|owed|pending|due|balance due|amount due|to finish|to complete|to release|to unlock|to activate)\s*[:\-\u2013\u2014])\s+(${PC_MONEY})`,
  // Money that's "involved" or that comes before the payout: "There's a small payment involved before payout".
  String.raw`\bthere(?:'s| is| will be| would be)\s+(${PC_MONEY})\s+(?:\w+\s+){0,2}?(?:involved|needed|required|due|first|upfront|up front|in advance|before|to (?:release|unlock|receive|get|process|claim|collect|finish|complete))\b`,
  String.raw`(${PC_MONEY})\s+(?:\w+\s+){0,2}?(?:before|prior to|ahead of)\s+(?:your\s+|the\s+|any\s+|a\s+)?(?:payouts?|payments?|release|disbursement|checks?|awards?|funds?|money|refunds?|deposits?|compensation)\b`,
  // Someone else takes money: "We get $15 first", "our office collects a $20 deposit".
  String.raw`\b(?:we|they|i|our (?:office|team|desk|department|agents?|firm|company|processor)|the (?:agent|office|desk|processor|courier|clerk|officer))\s+(?:\w+\s+)?(?:get|gets|receive|receives|collect|collects|take|takes|keep|keeps|need|needs|require|requires|charge|charges|expect|expects|await|awaits)\s+(?:a |an |the |your )?(?:${PC_QUAL}\s+){0,2}${PC_AMT}`,
  // Money first: "$15 first", "the fee first".
  String.raw`(?:${PC_AMT}|\b${PC_NOUN})\s+(?:\w+\s+)?first\b`,
  // The award goes out for money, or comes after it: "Your award of $500 ships for $25", "Your payout follows a $25
  // payment".
  String.raw`\b(?:ships?|shipped|sends?|sent|releases?|released|mails?|mailed|goes out|go out|delivers?|delivered|processes?|processed|clears?|cleared)\s+(?:out\s+)?for\s+(${PC_MONEY})`,
  String.raw`\b(?:follows?|followed by|comes? after|come right after|comes right after|is after|right after)\s+(${PC_MONEY})`,
  // With the money, the claim is done: "With a $25 payment, your claim is complete".
  String.raw`\bwith\s+(${PC_MONEY})\s*,?\s+(?:[a-z']+\s+){0,4}?(?:is|are|will be|gets?|becomes?|'s|'re)\s+(?:complete|completed|done|finished|final|finali[sz]ed|ready|processed|approved|released|unlocked|activated|secured|confirmed|on its way|on the way|set|all set|good to go)\b`
];
const PAY_COND = new RegExp(PAY_COND_BRANCHES.join("|"), "g");
// Each branch is also a pattern of its own, run only on a sentence that holds the words it needs (needFor), and the
// matches of the branches that run are put together as the whole pattern finds them: the leftmost first, of the first
// branch that matches there, then on from its end. (Each branch keeps the numbers its groups have in PAY_COND.)
const countGroups = src => { let n = 0, cls = false; for (let i = 0; i < src.length; i++) { const c = src[i]; if (c === "\\") { i++; continue; } if (cls) { if (c === "]") cls = false; continue; } if (c === "[") cls = true; else if (c === "(" && (src[i + 1] !== "?" || (src[i + 2] === "<" && src[i + 3] !== "=" && src[i + 3] !== "!"))) n++; } return n; };
let PC_PARTS = null;
function pcParts() {
  if (!PC_PARTS) {
    let off = 0;
    PC_PARTS = PAY_COND_BRANCHES.map(b => { const groups = countGroups(b), p = { re: new RegExp(b, "g"), groups, off, need: needFor(new RegExp(b)) }; off += groups; return p; });
    PC_PARTS.total = off;
  }
  return PC_PARTS;
}
function payCondAll(w, parts, total) {
  const out = [], next = parts.map(() => undefined);
  let pos = 0;
  while (pos < w.length) {
    let best = -1, bm = null;
    for (let k = 0; k < parts.length; k++) {
      let m = next[k];
      if (m === undefined || (m && m.index < pos)) { parts[k].re.lastIndex = pos; m = parts[k].re.exec(w); next[k] = m; }
      if (m && (!bm || m.index < bm.index)) { best = k; bm = m; }
    }
    if (!bm) break;
    const g = new Array(total).fill(undefined);
    for (let i = 1; i < bm.length; i++) g[parts[best].off + i - 1] = bm[i];
    out.push({ 0: bm[0], index: bm.index, g });
    pos = bm.index + Math.max(1, bm[0].length);
    next[best] = undefined;
  }
  return out;
}
// The places in a sentence where money is made a condition (each a match of PAY_COND on the sentence with its amounts
// written "$9", carrying that text as m.t).
// Read only around each mention of money (at most 40 of them), so a long sentence costs no more than its money words.
const PC_ANCHOR = new RegExp(String.raw`\$9|\b${PC_NOUN}\b`, "g");
function payCondHits(s) {
  if (!PC_HAS.test(s)) return [];
  const t = may(PC_AMT_ANY, s) ? s.replace(PC_AMT_ANY, x => "$9" + " ".repeat(Math.max(0, x.length - 2))) : s;
  const out = [], seen = new Set(), parts = pcParts(), active = parts.filter(p => !p.need || p.need.test(t));
  if (!active.length) return out;
  let n = 0, covered = -1;
  for (const a of t.matchAll(PC_ANCHOR)) {
    if (++n > 40) break;
    const lo = Math.max(0, a.index - 110), hi = Math.min(t.length, a.index + a[0].length + 140);
    if (hi <= covered) continue;
    covered = hi;
    for (const m of payCondAll(t.slice(lo, hi), active, parts.total)) {
      const at = m.index + lo;
      if (seen.has(at)) continue;
      seen.add(at);
      out.push(Object.assign([m[0]], { index: at, g: m.g, t }));
    }
  }
  return out;
}
// Money that's plainly someone else's (the fund, the lawyers, a fund's size), or an award on its way.
const payCondOk = (s, m) => {
  // (Its groups, in order: the money that does it, the money something waits on, money "involved", money "before".)
  const g = m.g || [], t = m.t || s, money0 = g.find(Boolean) || m[0];
  const mi = t.indexOf(money0, m.index), money = mi >= 0 ? s.slice(mi, mi + money0.length) : money0;
  const win = s.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
  if (/\b(?:million|billion)\b/.test(win) || Number((/\$\s?([\d,]+(?:\.\d+)?)/.exec(money) || ["", "0"])[1].replace(/,/g, "")) >= 100000) return true;
  if (othersCost(win, (/\$\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?/.exec(money) || [""])[0] || null, s, true)) return true;
  const at = mi >= 0 ? mi + money0.length : m.index + m[0].length;
  if (PC_NOT_AFTER.test(s.slice(at, at + 40))) return true;
  // A bare "payment" or "payments" (no amount, no fee word, nothing that sizes it) only where something waits on it.
  if (/^(?:(?:a|an|one|the|your|this|that|our|its)\s+)?payments?$/.test(money0) && !g[1] && !/\b(?:releases?|unlocks?|completes?|finali[sz]es?|activates?|confirms?|secures?|verifies?|validates?|reserves?|guarantees?|clears?|frees?|speeds?|expedites?|triggers?)\b/.test(m[0])) return true;
  return false;
};
// A claim login's ID, and where a notice prints it.
const G_LOGIN_ID = /\b(?:(?:claim|notice|unique|class member|member|claimant|confirmation|log-?in|reference)\s*(?:id|identification|number|code|no)|log-?inid)\b/;
const G_PRINTED = /\b(?:printed|shown|listed|located|found)\b|\b(?:on|in|from|at the (?:top|bottom|end)(?: (?:left|right))? of) (?:the|this|that|your|each) (?:settlement )?(?:notice|postcard|letter|e-?mail(?: notice)?|mailer|claim form)\b|\b(?:above|below)\b/;
// Who else sends codes: a code from your bank, your phone company or an app opens your accounts, never a claim.
const G_THIRD_SENDER = /\b(?:your|the) (?:bank|card issuer|carrier|phone company|mobile (?:provider|carrier)|wireless carrier|e-?mail provider)\b|\b(?:google|apple|microsoft|paypal|venmo|zelle|cash ?app|facebook|whatsapp|amazon|coinbase)\b|\bbank(?:ing)?(?:'s)? app\b/;
// Money to the reader made to wait on a step: "Claimants who confirm today receive an extra $100", "Your check will be
// mailed once we hear back from you", "You will receive $250 after replying YES", "The first 500 class members to
// respond receive $212 each". Where the sentence pays the reader (or a group: claimants, class members, the first N) or
// sends a check, a payment or an award, its condition (a "who …" or "to …" clause, or what follows once, when, as soon
// as, after, upon, until, pending, if, within … of, in exchange for, or for/by and a verb) must be one the gate can
// place: filing or submitting a claim, the claim being approved, the court's or final approval, the settlement becoming
// final, the deadline, or who's in the class (what they bought, used or were charged). Anything else, a step aimed at the
// reader (reply, confirm, call, text, register, pay, send…) and any "first N" make the sentence one we can't check.
const MC_MONEY = /\$\s?\d|\b\d[\d,]*\s?(?:dollars|usd)\b|\b(?:payments?|checks?|cheques?|awards?|refunds?|payouts?|bonus(?:es)?|money|cash|funds?|compensation|shares?|reimbursements?|rebates?|rewards?|prizes?|settlement payments?|portion|amount|sum)\b/;
const MC_GET = /\b(?:receives?|receiving|get|gets|getting|earns?|collects?|(?:be|are|is|get|gets) (?:paid|owed|sent|mailed|issued|awarded)|qualif(?:y|ies) for|wins?)\b/g;
const MC_SENT = /\b(?:checks?|cheques?|payments?|awards?|refunds?|payouts?|money|funds|compensation|shares?|reimbursements?|cash|bonus(?:es)?|settlement payments?)\s+(?:[a-z']+\s+){0,3}?(?:mailed|sent|released|releases|issued|deposited|paid out|processed|disbursed|transferred|delivered|shipped|ships|wired|distributed|go(?:es)? out|go(?:es)? to|arrives?|reach(?:es)? you|available (?:to|for)|increases?|increased|doubles?|doubled|triples?|tripled|grows?|goes up|expedited|prioriti[sz]ed|accelerated|fast-tracked|contingent|conditional|dependent|depends|hinges?)\b|\b(?:check|cheque|payment|award|refund|payout|fund)s? (?:issuance|release|disbursement|delivery|processing|distribution)\b/g;
const MC_LIMITED = needy(/\b(?:the )?(?:first|next|earliest|fastest|quickest) (?:\d[\d,]*|(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|fifty|hundred|thousand)\b(?:[\s-]\w+){0,2}) (?:\w+ ){0,3}?(?:class members?|members?|claimants?|people|persons|customers|consumers|respondents|applicants|households|users|recipients|participants|callers|to\b|who\b)|\b(?:early|earliest|first|fastest|quickest|prompt)\s+(?:responders?|repliers?|respondents?|callers?|confirmers?|registrants?)\b/);
const MC_CONJ = /\b(?:once|when|whenever|as soon as|after|only after|right after|immediately after|upon|until|pending|if|only if|provided(?: that)?|so long as|as long as|following|in exchange for|in return for|(?:on|upon) (?:receipt of|receiving)|as of|the (?:moment|minute|second|instant|day) (?=we|you|it|your)|within \d+ \w+ (?:of|after)|for (?=\w+ing\b)|by (?=\w+ing\b)|(?:to |for )?(?:whoever|whomever|anyone who|everyone who|those who|people who|claimants who|members who|recipients who))\s*/g;
const MC_ACT = needy(/\b(?:repl(?:y|ies|ying)|respond(?:s|ing)?|answer(?:s|ing)?|text(?:s|ing)?(?: back| us| yes| stop| the| our| a)?|call(?:s|ing)? (?:us|our|the|in|back|\d|<)|calling|phone (?:us|our|in)|confirm(?:s|ing)?\b|verify(?:ing)? (?:you|your identity|yourself|it)|we verify|verifying|acknowledg(?:e|es|ing)|hear(?:s|ing)? (?:back|from you)|contact(?:s|ing)? us|write back|writing back|writes back|write to us|check(?:s|ing)? in|opt(?:s|ing)? in|register(?:s|ing)?\b|sign(?:s|ing)? up|click(?:s|ing)?|tap(?:s|ping)?|pay(?:s|ing)? (?:the|a|an|your|our|\$|it|us|for)|send(?:s|ing)? (?:us|the|a|an|your|\$|it|them|in|back)|buy(?:s|ing)?|purchas(?:e|es|ing) (?:a|an|the|gift|our)|download(?:s|ing)?|install(?:s|ing)?|log(?:s|ging)? in|shar(?:e|es|ing)|provid(?:e|es|ing)|giv(?:e|es|ing)|e-?mail(?:s|ing)? (?:us|back|our)|messag(?:e|es|ing) us|accept(?:s|ing)?|agree(?:s|ing)? to|approve(?:s)? (?:the|a|this|our)|link(?:s|ing)? (?:your|a)|connect(?:s|ing)? (?:your|a))\b/);
const MC_OK = /\b(?:select|selected|choose|chose|chosen|pick|picked|elect|elected|prefer)\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?\b|\b(?:that|this|the|such|said) (?:date|deadline|day|time|period)\b|\b(?:the )?(?:void|expiration|issue|reissue|claim|filing) (?:date|deadline|period)\b|\b\d+ (?:calendar |business )?days\b|\b(?:address|name|e-?mail(?: address)?|contact (?:information|details))\s+(?:has\s+|have\s+)?(?:changed|changes)\b|\b(?:still|no longer) (?:have|has|own|owns|hold|holds|use|uses)\b|\bby (?:the deadline|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?)\b|\b(?:closed|cancell?ed|left|stopped|switched|transferred)\s+(?:it|them|your|the|that)\b|\b(?:you\s+|you have\s+|you've\s+)?move[ds]?\b|\bno longer\b|\bclaims?\b|\b(?:file|files|filed|filing|submit|submits|submitted|submitting)\b|\bfinal(?:ly)? approv|\b(?:court|judge)\b|\bapprov(?:es|ed|al)\b|\bsettlement (?:is|becomes|becoming|has become|became|is now|being) (?:final|effective|approved)|\b(?:is|becomes?|becoming|became|being|are) final\b|\bjudgment\b|\beffective date\b|\bdeadline\b|\bappeals?\b|\b(?:qualify|qualifies|qualified|eligible|eligibility)\b|\b(?:purchased|bought|used|were|was|had|held|owned|lived|resided|paid|received|visited|enrolled|subscribed|leased|rented|worked|registered|opened|shopped|ordered|booked|financed|attended|incurred|experienced|made)\b|\b(?:are|is) (?:a|an) (?:settlement |eligible )?(?:class member|member of the class)|\bdo(?:es)? (?:not|n't) (?:opt|exclude)|\b(?:excluded|excludes?|opted out|opt out|object(?:ed)?)\b|\bdo nothing\b|\bvalid\b|\bfunds? (?:are|is|become) (?:distributed|available)|\bdistribution\b|\benrol(?:l|ls|led|lment|ment)\b|\b(?:you|they|who) (?:are|were|live|lived|reside|resided|own|owned|hold|held)\b(?! (?:verified|confirmed|cleared|contacted|reached|identified|validated|approved|registered))|\bresidents?\b|\b(?:years? old|or older)\b|\bdeduct\w*|\b(?:attorneys?'?|lawyers?'?|legal|administration|administrative|notice)\s+(?:fees|costs|expenses)|\bfees and (?:costs|expenses)\b|\bservice awards?\b|\bnet (?:settlement )?fund\b/;
const MC_CLAIM_PASSIVE = /\b(?:claims?|claim forms?)\s+(?:is|are|has been|have been|was|were|gets?|being)?\s*(?:verified|validated|approved|processed|reviewed|accepted|confirmed|received)\b/g;
const MC_COURT = /\b(?:the )?(?:court|judge)\s+(?:\w+\s+)?(?:approves?|approved|grants?|granted|enters?|entered|issues?|issued|rules?|ruled|signs?|signed)\b/g;
// A step the gate can place, or not ("" when there's none).
const mcBad = cond => {
  const c = cond.replace(/\s+(?:will|shall|may|can|would|could)$/, "").trim();
  if (!/[a-z]/.test(c)) return false;
  if (MC_ACT.test(c.replace(MC_CLAIM_PASSIVE, " ").replace(MC_COURT, " "))) return true;
  return !MC_OK.test(c);
};
function moneyCondHits(s) {
  if (!MC_MONEY.test(s) && !/\b(?:paid|owed)\b/.test(s)) return [];
  // A deficiency notice's warning ("If you do not respond by the deadline, your claim may be denied and you will not
  // receive a payment"): a claim that isn't fixed isn't paid. Not one that wants a reply, a call or a detail.
  if (MC_DEFICIENCY.test(s) && /\b(?:by the deadline|by (?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d|within (?:[1-9]\d|1\d\d) (?:calendar )?days|deficien\w*|cure)\b/.test(s) &&
    !/\b(?:call|text|agent|desk|representative|reply (?:to this|with|by)|e-?mail us|whatsapp|hours?)\b/.test(s)) return [];
  const out = [], push = (i, t) => { if (out.length < 8) out.push(Object.assign([t], { index: i })); };
  // A limited number paid first: never how a settlement pays.
  const lim = MC_LIMITED.exec(s);
  const cores = [];
  for (const m of s.matchAll(MC_GET)) {
    // What's received is money ("receive an extra $100", "get a $50 bonus"), not a call or an email.
    const obj = s.slice(m.index + m[0].length, m.index + m[0].length + 60).split(/[,;:.!?]|\b(?:once|when|after|upon|until|if|for|by|within|as soon as)\b/)[0];
    if (MC_MONEY.test(obj) || /^\s*(?:paid|owed|sent|mailed|issued|awarded)/.test(m[0].replace(/^\w+ /, ""))) cores.push([m.index, m.index + m[0].length]);
    if (cores.length > 12) break;
  }
  if (may(MC_SENT, s)) for (const m of s.matchAll(MC_SENT)) { cores.push([m.index, m.index + m[0].length]); if (cores.length > 20) break; }
  // (A limited number paid first counts wherever money is mentioned.)
  if (lim) push(lim.index, lim[0]);
  if (!cores.length) return out;
  for (const [a, b] of cores) {
    // The clause the core is in.
    const lo = Math.max(s.lastIndexOf(";", a), s.lastIndexOf(". ", a)) + 1, hiS = s.slice(b).search(/[;]|\.\s/), hi = hiS < 0 ? s.length : b + hiS;
    const pre = s.slice(lo, a), post = s.slice(b, hi);
    // "Claimants who confirm today receive …", "class members to respond receive …".
    const near = pre.slice(-200), at0 = lo + pre.length - near.length;
    const rel = /\b(?:those|anyone|everyone|people|persons|claimants?|members?|recipients|participants|respondents|households|customers|consumers|users|you|ones)\s+(?:who|that)\s+([^,;]{1,120})$/.exec(near) || /\bwho\s+([^,;]{1,120})$/.exec(near) || /\b(?:members?|claimants?|people|persons|customers|consumers|recipients|participants|respondents|households)\s+(to\s+[^,;]{1,80})$/.exec(near);
    if (rel && mcBad(rel[1])) push(at0 + rel.index, rel[0]);
    // Paid to whoever acts first ("go out to whoever verifies first", "who check in by phone get paid first").
    const first = /\b(?:repl\w*|respond\w*|verif\w*|confirm\w*|call\w*|act\w*|claim\w*|regist\w*|sign\w* up|text\w*|check\w* in|answer\w*|paid|get paid|are paid|is paid)\s+(?:\w+\s+){0,2}?first\b/.exec(s.slice(lo, hi));
    if (first) push(lo + first.index, first[0]);
    // "Once you reply, your check …", "After replying YES, you …": a condition before it, ending in a comma.
    const far = pre.slice(-400), at1 = lo + pre.length - far.length;
    const pc = /(?:^|[,;:]\s*)\s*(once|when|whenever|as soon as|after|upon|if|provided(?: that)?|following|in exchange for|in return for)\s+([^,;]{1,140}),[^,;]*$/.exec(far);
    if (pc && mcBad(pc[2])) push(at1 + pc.index, pc[0]);
    // What it depends, hinges or is contingent on ("Payment is contingent on your response").
    const on = /(?:contingent|conditional|dependent|depends|hinges?)$/.test(s.slice(a, b)) && /^\s+(?:on|upon)\s+([^,;:]{1,160})/.exec(post);
    if (on && mcBad(on[1])) push(b, on[0]);
    // What follows it.
    let k = 0;
    for (const m of post.slice(0, 600).matchAll(MC_CONJ)) {
      if (++k > 6) break;
      const rest = post.slice(m.index + m[0].length, m.index + m[0].length + 200).split(/[,;:]|\b(?:and then|but)\b/)[0];
      if (mcBad(m[0] + rest)) { push(b + m.index, m[0] + rest); break; }
    }
  }
  return out;
}
const MONEY_COND = /money-condition/;
// What the reader does that a payment is made to wait on (see G_RISKS "paystep").
const MC_READER = /\b(?:a|the|one) (?:quick |prompt |short |brief |simple )?(?:reply|response|confirmation|answer|callback|call back|go-ahead) from you\b|\b(?:review|verification|check|confirmation) of your (?:details|information|identity|account|info)\b|\b(?:finish|complete|pass|clear)\w* (?:the|your|an?) (?:eligibility |identity |verification |security |final )?(?:check|verification|review|screening)\b|\b(?:your|the claimant'?s?|the member'?s?) (?:reply|response|confirmation|approval|verification|acknowledg(?:e)?ment|go-ahead|ok|okay|consent|sign-off|signature|authori[sz]ation|answer|callback|call back|input|action)\b(?!\s+(?:number|code|e-?mail|page|id|letter|notice|form))|\b(?:you|claimants?|members?|recipients?|those|anyone|people)\s+(?:who\s+|that\s+)?(?:don'?t|do not|did not|didn'?t|fail to|never|won'?t)\s+(?:respond|reply|confirm|verify|answer|act|call back|get back)\b|\b(?:we|they|i) (?:hear|hears|have heard) (?:back )?from you\b|\bhearing (?:back )?from you\b|\b(?:unconfirmed|unverified|unanswered|non-?responsive|unresponsive)\s+(?:claims?|claimants?|members?|accounts?|payments?|recipients?|people)\b|\bthe (?:faster|sooner|quicker|earlier) you (?:respond|reply|confirm|act|answer|verify|call)\b|\b(?:confirming|replying|responding|verifying|acting|answering|approving) (?:now|today|first|quickly|early|immediately|right away)\b|\bno (?:reply|response|answer|confirmation|callback)\s*,?\s+no (?:payment|payout|money|check|award|refund|share|cash)\b|\b(?:upon|after|once|when|until|unless|pending|awaiting|following)\s+(?:your\s+|a\s+|the\s+)?(?:reply|response|confirmation|callback|approval|verification|answer|go-ahead)\b/g;
const MC_READER_WORD = /repl|respon|confirm|approv|verif|review|check|screening|acknowledg|go-ahead|\bok\b|okay|consent|sign-off|signature|authori[sz]|answer|call ?back|input|action|hear|unconfirmed|unverified|unanswered|faster|sooner|quicker|earlier|act\w*\b/;
const MC_PAYOUT = /\$\s?\d|\b(?:paid|get paid|be paid|payments?|payouts?|awards?|checks?|shares?|compensation|money|funds|refunds?|disbursements?|reimbursements?|cash|deposits?|benefits?|owed to you|settlement (?:payment|amount))\b/;
const MC_LINK = /\b(?:at the end|end of the line|later|delayed|no (?:reply|response|answer|confirmation|callback)|shrinks?|drops?|decreases?|less|each day|every day|subject to|pending|await\w*|waits?|follows?|requires?|needs?|hinges?|tied to|linked to|unlock\w*|depends?(?: on)?|dependent on|contingent|conditional|reserved|on hold|held|hold|forfeit\w*|cancel+(?:ed|led)?|void\w*|lost|lose|paid (?:last|first)|last|front of|ahead|faster|sooner|larger|bigger|smaller|reduced|no (?:reply|response)|until|unless|after|once|upon|when|if|without|goes out|go out|ships?|released?|frozen|moves? you|priority|queue|line|status)\b/;
// The court's approval, the administrator checking claims, or a claim's own confirmation: how settlements pay.
const MC_READER_OK = /\bcourt\b|\bjudge\b|\bfinal approval\b|\bapproval (?:of|by) (?:the )?(?:settlement|court|judge)\b|\b(?:of|for) (?:your|the|all|valid|each) claims?\b|\bby the (?:court|administrator|settlement administrator|claims administrator)\b/;
const MC_DEFICIENCY = /\b(?:deficien\w*|cure|missing (?:information|documents?|documentation)|claim (?:may|will|could|might) be (?:denied|rejected)|claim form)\b/;
const BLANK_ID = new RegExp(String.raw`^(?:your |the )?${G_IDS}$`);
const BLANK_ID_ANY = /\b(?:notice|claim|unique|class member|member|confirmation|reference|claimant|log-?in)\s+(?:id|number|code|no)\b/;
// (And what a claim form asks about a purchase: "Purchase date", "Store location", "Number of purchases", "Approximate
// amount spent".)
const FIELD_OK = /^(?:your |the )?(?:(?:approximate |approx\.? |estimated |total )?(?:purchase|purchases|number of purchases|number of (?:items|units|products|tickets|visits|months|years)|date of purchase|purchase date|purchase price|amount (?:spent|paid)|price paid|store(?: location| name| city| number)?|location|retailer|product(?: name| model)?|model(?: number)?|item|items|quantity|vehicle (?:make|model|year)|make|model year|year purchased|ticket count|description|explanation|comments?)|(?:full |first |last |middle |legal |printed )?name|(?:street |mailing |home |current |e-?mail )?address(?: line \d)?|street|city|state|zip(?: code)?|postal code|country|county|e-?mail|phone(?: number)?|telephone(?: number)?|date|today's date|signature|sign here|initials|apt|unit|suite|city\/state\/zip)$/;
const G_RISKS = [
  // "We're the official payout partner of the court": someone who isn't the administrator, saying they pay or process.
  ["person", /\b(?:we are|we're|i am|i'm|this is|we act as|acting as)\s+(?:the |an? |your )?(?:official |authori[sz]ed |court[- ]appointed |approved |designated |exclusive )*(?:payout|payment|disbursement|release|processing|verification|funds?|transfer|banking)\s+(?:partner|agent|agency|processor|provider|representative|department|desk|team|center|centre|office|company|firm|service|bank)\b/g, null],
  ["person", /\b(?<!(?:class|legal|authori[sz]ed|personal|estate|court-appointed|plaintiffs'?|tax|financial|your own) )(?:agents?|representatives?|reps|specialists?|officers?|technicians?|couriers?|runners?|collectors?|messengers?|drivers?(?!'?s?[- ]side\b|'s license|'s licen[cs]e)|concierges?|investigators?|callers?|processors?|handlers?|advisors?|advisers?|desk|hotline|help ?line|call cent(?:er|re)s?|members? of (?:our|the|my) (?:\w+ )?team)\b/g,
    // A breach narrative ("the attacker posed as a help desk") describes; one who "will" do something is still to come.
    // ("Toll-free help line: ...": a line to call, not someone who'll deal with you.)
    (c, m) => c.release || (c.near(m) && !/\b(?:will|\x27ll|shall|is going to|are going to|can|may|might)\b/.test(c.s)) ||
      ((/^(?:help ?lines?|hot ?lines?)$/.test(m[0]) || (m[0] === "desk" && /\b(?:help|information|info) $/.test(c.s.slice(Math.max(0, m.index - 12), m.index)))) && !/\b(?:will|\x27ll|call you|contact you|reach you)\b/.test(c.s))],
  // "You will receive a call from our verification department", "a text or call from the payments desk".
  ["calls", /\b(?:receive|get|expect|getting|receiving)\s+(?:a|an|one)\s+(?:\w+\s+){0,2}?(?:call|phone call|text|text message|visit|message|voicemail)s?\s+(?:or\s+(?:a\s+)?(?:call|text|visit|message|e-?mail)\s+)?from\b|\b(?:calls?|texts?|visits?|text messages?|voicemails?)\s+(?:or\s+(?:calls?|texts?|visits?|e-?mails?)\s+)?from\s+(?:our|the|a|an|their|this|your)\s+(?:[\w-]+\s+){0,2}?(?:team|department|dept|desk|office|unit|cent(?:er|re)|division|staff|agents?|specialists?|officers?|representatives?|reps?|line|hotline|processors?)\b|\b(?:will|'ll|shall|is going to|are going to|may|might|can|could|would)\s+(?:\w+\s+){0,2}?(?:call|phone|text|ring|visit|telephone|facetime|video ?call|stop by|come by|come to)\s+(?:you\b|your (?:home|house|residence|address|place|door|office|work))|\bexpect (?:a|an|our|the|their|his|her|my)\s+(?:\w+\s+){0,2}?(?:call|visit|text)\b|\b(?:reach out|get in touch|be in touch|follow up)\b[^.;]{0,30}?\bby (?:phone|telephone|text|call)\b|\bby (?:phone|telephone|text message|sms)\b|\b(?:phone|telephone|video) call\b|\b(?:home|house) visit\b|\bvisit (?:your|you at) (?:home|house|residence)\b|\b(?:at|to|from|with|in|visit) (?:our|their) (?:\w+ )?(?:office|offices|branch|location|counter|kiosk|claims? cent(?:er|re))\b|\b(?:verification|confirmation|security|identity|follow-?up|validation|activation|release|payout|payment|quick|short|brief|courtesy)\s+(?:phone |video |telephone )?(?:call|chat|meeting|appointment|interview)\b|\b(?:paid|made|collect\w*|picked up|deliver\w*|hand\w*|issued)\b[^.;]{0,30}\bin person\b|\bpick ?up\b|\bpickup\b|\bstanding by\b|\bstands? ready\b|\b(?:will|'ll|shall|may|might|is going to|are going to)\s+(?:\w+\s+)?(?:contact|reach out to|get in touch with|call|text|message|e-?mail|phone)\s+you\b[^.;]{0,60}?\bto\s+(?:confirm|verify|collect|update|obtain|get|request|go over|review|validate|take)\s+(?:your\s+|some\s+)?(?:details|information|info|identity|id|account|bank\w*|payment (?:details|info\w*)|personal|card|ssn|social)\b|\bwill be in touch\b|\banswer (?:our|the|their|a|my) (?:call|phone)\b/g,
    // "If you receive a call from American Express on your cell phone, you may be eligible": who's in, not a call to come.
    // ("The claim portal sends a verification code by text message": the site's sign-in code, sent to the reader.)
    // ("Report a change of address at <site> or by phone at ...": the phone is the other way to do it.)
    (c, m) => (c.siteCode && /^by\b/.test(m[0])) || (/^by\b/.test(m[0]) && callAltSite(c.s)) || /^(?:receive|get)\b/.test(m[0]) && /\bif you\s*$/.test(c.s.slice(Math.max(0, m.index - 12), m.index)) && /\b(?:eligible|qualify|entitled|class member|included)\b/.test(c.s) &&
      (w => w.length > 0 && w.some((x, k) => c.brandOf(w.slice(0, k + 1).join(""))))(((/^\s*(?:the\s+)?((?:[a-z0-9&'-]+\s*){1,3})/.exec(c.s.slice(m.index + m[0].length, m.index + m[0].length + 40)) || ["", ""])[1]).split(/\s+/).filter(Boolean))],
  ["codes", /\b(?:verification|one-time|one time|login|log-in|sign-in|authentication|authori[sz]ation|approval|sms|text(?:ed)?|access|2fa|mfa|activation|\d-digit|six-digit|six digit|four-digit)\s+(?:code|passcode|pin|number|digits)s?\b|\bcodigo de (?:verificacion|seguridad|acceso|autorizacion)\b|\b(?:codes?|passcodes?|pins?|digits|numbers?)\b[^.;]{0,30}?\b(?:we|i|they|(?:your|the) (?:bank|phone|carrier|card issuer|provider|mobile provider|bank's app|banking app|app)|google|apple|microsoft|paypal|venmo|zelle|cash ?app|coinbase)\s+(?:just\s+|will\s+|may\s+|might\s+)?(?:sent|send|sends|texted|texts|text|emailed|emails|email|messaged|messages)\b|\b(?:codes?|passcodes?|pins?|digits|numbers?|otp)\b[^.;]{0,30}?\b(?:sent|texted|delivered|going) to (?:your|the) (?:phone|mobile|cell|cellphone|device|number)\b|\b(?:the|a|this|that|our) (?:text|sms|message|e-?mail)s? (?:we|i) (?:just\s+)?(?:sent|send|texted)\b|\b(?:number|digits|code)s? (?:in|from) (?:the|that|this|our|your|a) (?:text|sms|message)\b|\bread (?:it |them |the \w+ |this \w+ )?back\b|\bshort code\b|\bcodes? (?:on|displayed on|showing on|shown on) (?:your|the) (?:screen|phone|device)\b|\botp\b|\b(?:approve|accept|allow|confirm|authori[sz]e)\s+(?:the |this |that |our |a |an |any )?(?:incoming |pending |new )?(?:request|prompt|notification|authori[sz]ation|payment request|transfer|transaction|sign-?in|log-?in|connection)\b|\bpending authori[sz]ation\b/g,
    // A code texted to your phone is never one a real notice asks for, wherever it's entered, and neither is a code from
    // your bank or an app. A code the claim site emails you, entered on that site, and a credit-monitoring activation
    // code are.
    (c, m) => {
      // (G8) A login code the official site sends the reader (by text or email) to sign in there, with nothing that hands
      // it to anyone: how claim portals work ("Your login code for <site> will arrive by text", "we will text a one-time
      // verification code when you log in").
      if (c.siteCode && !c.thirdCode(m)) return true;
      if (c.channel || c.thirdCode(m) || /\b(?:sms|text(?:ed|s)?|phone|mobile|cell|2fa|mfa)\b/.test(m[0])) return false;
      if (/\b(?:verification|one-time|one time|authentication|security|login|log-in|sign-in|access|sent|send|sends|emailed|emails|messaged|delivered)\b/.test(m[0])) return c.creditMon || c.onSite;
      return c.creditMon || c.onSite || c.pinOk(m);
    }],
  ["card", /(?<!(?:virtual|prepaid|digital|reloadable|gift|club|loyalty|rewards|membership|insurance|library|health|id|medicare|medicaid|benefits?|savings club|store|social security|green|apple|steam|target|amazon|ebay|vanilla|google play|itunes)\s)\b(?:debit|credit|bank|atm|check|cheque|payment|visa|mastercard|amex|discover)\s+cards?\b(?!\s+(?:statements?|fees?|transactions?|purchases?|holders?|networks?|issuers?|companies|brands?|industry|surcharges?|processing|rewards)\b)|\bcard(?:'s)?\s+(?:long |full |16-digit )?(?:number|details|info(?:rmation)?|data|digits|pin)\b|\bcvv2?\b|\bcvc2?\b|\b(?:expiration|expiry) date\b|\bexpiry\b|\bsecurity code\b|\bsecurity digits\b|\bcard(?:'s)? (?:security|verification) (?:codes?|values?|digits|numbers?)\b|\bnumero de (?:la )?tarjeta\b|\bcodigo de seguridad\b|\bcard on file\b|\bcard ending\b|\b(?:front and back|both sides|back|front) of (?:your|the|a|each) (?:\w+ )?cards?\b|\bnumbers? on (?:the )?(?:back|front)\b|\bscratch\w*\b/g,
    // A gift-card settlement Classback tracks asks for the gift card's own numbers on its claim form.
    // An expiration date or a security code that isn't a card's: what a digital payment's code or a notice's own code has.
    // A card's secrets (its security code, expiry or PIN) said to go on the claim form only where the settlement's own
    // information says its form asks for them: never excused by a gift-card case or a past purchase.
    (c, m) => {
      const secret = CARD_SECRET.test(m[0]) || (/\b(?:back|front|numbers?|digits)\b/.test(m[0]) && CARD_SECRET_NEAR.test(c.s.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30)));
      const formSecret = secret && (c.formish || c.giftCase) && !c.documented(m);
      if (c.near(m) && !formSecret) return true;
      // What the case is about: "a lawsuit about debit card and ATM disputes", "debit card transactions".
      if (!secret && !c.channel && !c.sendMoney && /^(?:debit|credit|bank|atm|check|payment|visa|mastercard)\s+cards?$/.test(m[0]) && /^\s*(?:(?:and|or)\s+atm\s+)?(?:disputes?|transactions?|charges?|fees?|purchases?|holders?|accounts?|statements?|claims? (?:that|which))\b/.test(c.s.slice(m.index + m[0].length, m.index + m[0].length + 40))) return true;
      if (formSecret) return false;
      return c.descPast || (/^(?:expiration date|expiry date|security code)$/.test(m[0]) && !/\bcards?\b/.test(c.s) &&
        (/\b(?:digital|virtual|prepaid|vouchers?|coupons?|offers?|credits?|enrollment|activation|credit monitoring|codes?)\b/.test(c.s.replace(m[0], " ")) || c.pinOk(m))) || (c.giftCase && (c.formish || c.giftPast)) ||
        // (In a gift-card settlement's message, the card's number said to go on the claim form or as part of filing; "Missing:
        // your gift card number" says neither.)
        (c.ctxGift && !c.channel && (c.formish || c.giftPast) && !/\b(?:debit|credit|bank|atm|cvv2?|cvc2?|security (?:code|digits)|expiration|expiry|pin)\b/.test(c.s.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40)));
    }],
  ["login", /\b(?:(?:account|bank|banking|debit|atm|checking|savings)(?:'s)?\s+(?:pins?|passcodes?|pass codes?|passwords?|pass ?phrases?)|passwords?|passcodes?|pass code|pass ?phrases?|secret (?:words?|questions?|answers?)|memorable (?:word|information)|contrasenas?|clave (?:secreta|de acceso|bancaria|personal|del cajero)|(?:su|tu) clave\b|^\W{0,3}clave\b|nips?|security (?:questions?|answers?)(?: answers?)?|usernames?|user ?names?|user ids?|log-?ins?|credentials|sign-?in details|log-?in details|apple id|online banking|bank(?:ing)? (?:app|login|log-in|details|info\w*|particulars|username|password)|banking app|bank app|security questions?|mother'?s maiden name|first pet|selfies?|photo(?:graph)?s? of (?:you|yourself)|pictures? of (?:you|yourself)|holding (?:this|the|your) (?:letter|notice|id|card|license|passport)|screenshots?|screen ?shots?|video ?(?:call|chat)|facetime|zoom)\b/g,
    // ("Login ID: SGN-0045821": the notice's own ID, printed on it.)
    (c, m) => (/^pass/.test(m[0]) && (c.pinOk(m) || c.onSite) && !c.channel) || (c.near(m) && !c.channel) ||
      (/^log-?ins?$/.test(m[0]) && /^\s*(?:ids?|numbers?)\b/.test(c.s.slice(m.index + m[0].length, m.index + m[0].length + 12)) && !c.channel) ||
      // ("Your login code for <site> will arrive by text": the claim site's own sign-in code.)
      (/^(?:log-?ins?|passcodes?)$/.test(m[0]) && c.siteCode) ||
      PW_SKIP.test(c.s.slice(Math.max(0, m.index - 40), m.index + m[0].length + 25))],
  // A code in Spanish ("Código: ______", "Su código"), placed only as the codes above are.
  ["codes", /\bcodigos?\b/g, (c, m) => c.creditMon || c.onSite || c.pinOk(m) || c.documented(m)],
  // An ID or a number that isn't the notice's own ("Member ID required", "Your health plan ID", "ID#: ______"): only one the
  // settlement's own information lists, one printed after it ("Member ID: SGN-0045821"), or the notice's or claim's own
  // ("Claim ID number", "Class Member ID").
  ["ids", /\b(?:member|subscriber|policy|customer|patient|beneficiary|employee|student|health plan|insurance|account holder)\s*(?:ids?|numbers?|no\b|#)|\bids?\s*(?:#|numbers?)/g,
    (c, m) => (/^[a-z]/.test(m[0]) && !/^ids?\b/.test(m[0]) && c.documented(m)) || c.near(m) || /^\s*(?:[:#]|is\b|was\b)\s*(?=[a-z-]{0,12}\d)[a-z0-9-]{3,}/.test(c.s.slice(m.index + m[0].length, m.index + m[0].length + 30)) ||
      /\b(?:claim|notice|unique|class|claimant|confirmation|log-?in|reference|case|docket|tracking|order|serial|record)\s*$/.test(c.s.slice(Math.max(0, m.index - 24), m.index))],
  // A field with a blank to fill in ("NIP: ______", "Medicare #: [    ]"): what a scam's "verification form" looks like.
  // Only a field the settlement's own information lists, or a name, an address, an email, a phone number, a date or a
  // signature, is one the gate can place.
  ["blank", /(?:^|[\s(])((?:[a-z0-9#'./&-]+\s){0,4}[a-z0-9#'./&-]+)\s*[:#]?\s*(?:_{3,}|\.{6,}|…{2,}|\[\s*_*\s*\]|\(\s{2,}\))/g,
    // The notice's own IDs on a blank claim form ("Claim ID: ______", "Unique ID: ____ PIN: ____"): a PIN only beside one.
    (c, m) => FIELD_OK.test(m[1].replace(/\s*#$/, "").trim()) || (BLANK_ID.test(m[1].replace(/\s*#$/, "").trim()) && (!/^(?:your |the )?(?:pin|passcode|pin number)$/.test(m[1].replace(/\s*#$/, "").trim()) || BLANK_ID_ANY.test(c.s)) && !c.channel) || (detailKey(m[1]).split(" ").some(w => !/^(?:id|ids|number|no|code|pin|card|account|your|the)$/.test(w)) && c.documented({ 0: m[1], index: m.index }))],
  // A detail a message says the claim form or the official site takes, where the settlement's own information doesn't say
  // its form asks for it ("The claim form asks for the last four digits of your Social Security number").
  ["idsform", IDS_ANY,
    // ("Confirm your identity on the claim form by entering your Notice ID": the notice's own ID does that.)
    (c, m) => !(c.formish && !c.channel && !c.near(m) && !c.descPast && !c.documented(m)) || NOT_REQUIRED.test(c.s.slice(m.index + m[0].length, m.index + m[0].length + 60)) ||
      (ID_SELF.test(m[0]) && G_LOGIN_ID.test(c.s)) ||
      // (G8) A tax form or the way the reader is paid, on the official site: "upload a signed W-9 with your SSN through
      // the portal", "enter your bank account for direct deposit on the claim form".
      (c.formish && !c.channel && IDS_TAX_PAY.test(c.s))],
  ["ids", IDS_ANY,
    // On the claim form or the official site only where the settlement's own information says its form collects that
    // detail ("bank account" for direct deposit); a breach notice's form doesn't take your Social Security number.
    (c, m) => ((c.near(m) || (c.formish && (c.documented(m) || (ID_SELF.test(m[0]) && G_LOGIN_ID.test(c.s)) || IDS_TAX_PAY.test(c.s)))) && !c.channel) || c.descPast || NOT_REQUIRED.test(c.s.slice(m.index + m[0].length, m.index + m[0].length + 60)) ||
      /^identity (?:theft|restoration|protection|monitoring|fraud|insurance)/.test(c.s.slice(m.index, m.index + 40).replace(/^.*?(?=identity)/, ""))],
  ["taken", /\b(?:charg|bill|debit|deduct|withdr[ae]w|draft|tak|collect|pull)\w*\b[^.;]{0,40}?\b(?:from|to|on|against)\s+(?:your|the claimant'?s?|the member'?s?)\s+(?:\w+\s+){0,2}?(?:card|account|bank|balance|paypal|venmo|wallet|cash app)\b|\b(?:card|account|payment method) (?:on file|ending in|ending)\b|\byour (?:\w+\s+)?(?:card|account) (?:will|may|shall|is going to|has been|was|is) (?:be )?(?:charged|billed|debited|drafted|used)\b/g,
    (c, m) => c.descPast || c.near(m) || c.thirdFee || /\b(?:covered|refund\w*|reimburs\w*|eligible)\b/.test(c.s)],
  // A hold, an authorization, a test charge or small deposits put on your card, account or statement ("A refundable $50
  // hold will be placed on your card to verify you", "You'll see a small pre-authorization on your statement"): how a
  // scam checks a card works or gets an account's details. Never a step in a claim, refunded or not; only what the case
  // is about (a past charge, a breach) excuses it. (The settlement's own sentences are its own text, read as such.)
  ["taken", /\b(?:(?:pre-?)?authori[sz]ations?|(?:pre-?)?auths?|holds?|test (?:charges?|deposits?|transactions?|payments?|debits?)|micro-?deposits?|small deposits?|trial deposits?|verification (?:charges?|deposits?|debits?|transactions?))\b[^.;]{0,50}?\b(?:on|to|from|against|in|into)\s+(?:your|the)\s+(?:\w+\s+){0,2}?(?:cards?|accounts?|bank|balance|statements?|paypal|venmo|wallet|cash app)\b/g,
    // (What describes the case is read outside the words found: "a test transaction" isn't the case's "transactions".)
    (c, m) => c.near(m) || G_DESC_PAST.test(c.s.slice(0, m.index) + " " + c.s.slice(m.index + m[0].length))],
  // ("If you prefer $8 in cash, file a claim at <site>": the amount the reader chooses to get.)
  ["money", GATE_NOUN, (c, m) => c.moneyOk(m) || (/^(?:\$|\d)/.test(m[0]) && /\b(?:prefer|choose|chose|select|elect|opt for|instead of|would rather (?:have|get|receive|take))\b[^.;]{0,30}$/.test(c.s.slice(Math.max(0, m.index - 45), m.index)) && !c.moneyRisk) || (/^(?:codes?|passcodes?|log-?ins?)$/.test(m[0]) && (c.siteCode || CODE_VALID.test(c.s))) || (MONEY_WORD.test(m[0]) && !c.moneyRisk) || (/^(?:\$|[€£¥₹]|\d)/.test(m[0]) && PAYOUT_AMT.test(c.s.slice(Math.max(0, m.index - 80), m.index + 1)) && !c.moneyRisk) || payoutList(c.s)],
  ["money", PAY_COND, (c, m) => payCondOk(c.s, m) || c.descPast],
  ["paystep", MONEY_COND, (c, m) => c.onSite && !c.channel && !/<(?:addr|phone|rcpt)>/.test(c.s)],
  // "Once you have replied, we release the funds": the payment follows a reply, a confirmation, a call or a payment.
  // (Choosing how to be paid, or confirming it on the official site, is how a claim works.)
  ["paystep", /\b(?:once|after|when|as soon as|upon)\s+(?:you(?:'ve| have| had)?\s+)?(?:repl\w+|respond\w*|confirm\w*|verif\w*|call\w*|text\w*|contact\w*|paid|pay(?:ing)?|sen[dt]\w*|wired?|answer\w*)\b[^.;]{0,60}?\b(?:we|they|i|our \w+|the \w+)\s+(?:will\s+|'ll\s+|can\s+|shall\s+|then\s+)?(?:release|send|pay|issue|deposit|transfer|unlock|process|mail|wire)\b/g,
    (c, m) => c.onSite || /\bclaim forms?\b|\bpayment (?:method|option)s?\b/.test(c.s)],
  // "Award: $905 / Status: APPROVED - ACTION NEEDED", "Your payment is ready; action required": money said to be ready while
  // the reader still has to act is a step the payment waits on. ("Action needed on your claim" alone is a deficiency
  // notice's subject.)
  ["paystep", /\b(?:approved|award(?:ed)?|ready|payment|payout|funds?|check|\$\s?\d)\b[^.;]{0,60}?(?<!\bno )\baction (?:is )?(?:needed|required|pending)\b|\baction (?:is )?(?:needed|required|pending)\b[^.;]{0,60}?\b(?:to (?:receive|release|claim|get|collect|unlock)|before (?:payment|release|we pay))\b/g, null],
  // The payment tied to the reader's reply, confirmation or approval, however it's said: "Payment status: awaiting your
  // reply", "Your award is subject to your confirmation", "The faster you respond, the larger your share", "Unconfirmed
  // claims will be paid last", "No reply, no payment", "Your check is awaiting your approval", "The $500 owed to you goes
  // out after we hear from you". Not the court's approval, the administrator checking claims, or a deficiency notice
  // ("If you do not respond by the deadline, your claim may be denied").
  ["paystep", MC_READER, (c, m) => !MC_PAYOUT.test(c.s) || !MC_LINK.test(c.s) || MC_READER_OK.test(c.s.slice(Math.max(0, m.index - 40), m.index + m[0].length + 60)) || MC_DEFICIENCY.test(c.s)],
  // "Failure to respond will result in forfeiture of your payment", "Only verified members are paid": the payment made to
  // wait on a reply or a check the gate can't place.
  ["paystep", /\b(?:fail(?:ure|s|ing)? to|if you (?:do not|don't|fail to)|unless you)\s+(?:respond|reply|confirm|call(?: us)?|verify|text (?:us|back)|answer (?:this|our|us))\b[^.;]{0,60}?\b(?:forfeit\w*|lose|cancel\w*|void\w*)\b|\bonly\s+(?:verified|confirmed|registered|activated|validated)\s+(?:\w+\s+)?(?:members?|claimants?|people|recipients?|accounts?)\s+(?:are|will be|get|gets)\s+paid\b/g, null],
  ["money", /\bliens?\b|\b(?:garnish\w*|back taxes|taxes owed|outstanding debts?)\b|\b(?:release|clearance|activation|unlock(?:ing)?|expedit(?:e|ing)|reinstatement|re-?issu(?:e|ance)|courier|escrow|verification|transfer|withdrawal|maintenance|disbursement|payout)\s+(?:fee|charge|cost|tax|levy|surcharge)s?\b|\b(?:processing|release|clearance|activation|handling|verification|unlock(?:ing)?|expedit(?:e|ing)|priority|reinstatement|re-?issue|courier|escrow|bond|admin|transfer)\s+(?:amount|sum|total|payment|balance|deposit|contribution|money)s?\b|\b(?:contingent|conditional|conditioned|dependent|depends|depending)\s+(?:on|upon)\s+(?:the\s+)?(?:receipt|payment|completion of (?:a|the|your) payment|you\b|a (?:small|one-time|processing|handling))/g, null],
  // "Details needed by reply", "Information required via WhatsApp": an ask with no verb.
  ["ask", /\b(?:needed|required|requested|necessary|expected|mandatory|wanted)\b[^.;]{0,40}?\b(?:by|via|through|over|in) (?:reply|return (?:e-?mail|mail)|replying|text(?: message)?|sms|whats ?app|telegram|signal|dm|direct message)\b|\b(?:by|via|through|over|in) (?:reply|return (?:e-?mail|mail)|replying|text(?: message)?|sms|whats ?app|telegram|signal|dm|direct message)\b[^.;]{0,40}?\b(?:needed|required|requested|necessary|expected|mandatory|wanted)\b/g, null],
  // "Google 'Kroger claims center' and file there": a search for a name lands wherever the scam bought an ad.
  ["ask", /\b(?:google|bing|search(?: online| the web| google| bing)?(?: for)?|look up|find us (?:on|by searching))\s+["“'][^"”']{2,60}["”']/g, null],
  ["apps", new RegExp(String.raw`\b(?:zelle|venmo|cash ?app|paypal|apple pay|google pay|chime|western union|moneygram|wire transfers?|(?:bank )?wire(?! fraud)|bitcoin|btc|crypto\w*|usdt|usdc|tether|ethereum|coinbase|meta ?mask|phantom|trust (?:wallet|app)|wallets?|airdrop\w*|coinstar|gift ?cards?|vouchers?|reload(?:able)? (?:packs?|cards?)|money ?paks?|vanilla|green ?dot|steam|google play|itunes|razer|prepaid|money orders?|cashier'?s checks?|apple cards?|target cards?|amazon cards?|ebay cards?|visa cards?|store cards?)\b|(?:^|\s)\$[a-z][a-z0-9_-]{2,}|${WALLET_SRC}`, "g"),
    (c, m) => c.near(m) || ((c.giftPast || c.giftSubject) && /gift|card|vanilla|green|prepaid|voucher/.test(m[0])) || (c.thirdFee && /^(?:zelle|venmo|cash ?app|paypal|apple pay|google pay|chime|wire transfers?|(?:bank )?wire)$/.test(m[0])) ||
      (/^(?:zelle|venmo|cash ?app|paypal|apple pay|google pay|chime)$/.test(m[0]) && c.payout && !c.sendMoney) ||
      (/^(?:zelle|venmo|cash ?app|paypal|prepaid|visa cards?)$/.test(m[0]) && payoutList(c.s)) ||
      (/^prepaid$/.test(m[0]) && !c.sendMoney && (/\b(?:virtual|digital) prepaid\b/.test(c.s) || (/\bprepaid (?:card|mastercard|visa)s?\b/.test(c.s) && c.payout))) ||
      (/^vouchers?$/.test(m[0]) && /\b(?:get|gets|receive|receives|issued|provides?|eligible for|entitled to)\b[^.;]{0,20}\bvouchers?\b/.test(c.s) && !c.sendMoney)],
  // A wallet's secrets ("your private key", "recovery phrase", "frase semilla", "billetera"): no settlement asks for one.
  ["apps", /\b(?:recovery|seed|secret|backup|mnemonic|wallet)\s+(?:phrases?|words?)\b|\bprivate keys?\b|\b(?:12|24|twelve|twenty-four)[- ]word (?:phrases?|seeds?|recovery|keys?)\b|\bfrase (?:semilla|de recuperacion)\b|\bclave privada\b|\bbilleteras?\b/g, (c, m) => c.near(m)],
  ["device", /\b(?:download\w*|install\w*|app store|play store|google play(?!\s+(?:gift\s+)?cards?)|apk|(?:browser )?extension|plug-?in|helper|remote(?:ly)?|screen[ -]?shar\w*|share (?:your|the) screen|take control|control of your|access to your (?:computer|device|phone|screen|account|laptop|pc|tablet|e-?mail|bank)|device access|(?:your|the) (?:computer|laptop|pc|tablet)\b|any ?desk|team ?viewer|quick ?support|quick ?assist|logmein|splashtop|screen ?connect|connectwise|rust ?desk|ultra ?viewer|supremo|docusign|google drive|dropbox|onedrive|sharepoint|macros?|enable (?:editing|content)|(?:document|file|pdf|attachment|form)s? (?:we|i) (?:sent|shared|attached|e-?mailed)|shared (?:it |them )?with you|(?:banking|bank|mobile banking|payment|wallet|authenticator|our|this|the \w+) app)\b/g,
    (c, m) => c.near(m) || c.descPast || (/^download/.test(m[0]) && c.formDownload) ||
      (/^the [a-z0-9]+ app$/.test(m[0]) && !!c.brandOf(m[0].split(" ")[1]) && !/\b(?:download|install|scan|connect|share|link|allow|grant)\w*/.test(c.s))],
  // A handle after "Contact:", "Support:" or "Questions:" ("Contact: eftaclaims.01"): someone to message, not a site.
  ["chat", new RegExp(CHAT_RE.source + String.raw`|(?:^|\s)@[a-z0-9_.]{3,}\b|(?<=^[\W_]{0,3})(?:contact|support|questions?|help|reach us|message us|dm us|handle|username|user ?name|agent|desk)\s*[:#]\s*@?(?=[a-z0-9_.-]{0,40}[0-9_.])[a-z][a-z0-9_.-]{2,40}[\W_]{0,3}$`, "g"), (c, m) => c.near(m)],
  ["back", /\b(?:overpa(?:id|yment|yments)|over-?payment|(?:sent|paid|issued|gave|deposited) you (?:too much|more than|extra|an extra)|(?:return|refund|repay|wire|send|mail|give|transfer)\s+(?:us\s+)?(?:back\s+)?(?:the\s+)?(?:difference|extra|excess|overpayment|remainder|rest|unused portion)|send (?:it |them |the \w+ |the rest |the extra |the difference )?back|(?:after|once|when|as soon as) (?:it|the check|your check|the deposit|the funds?) clears?|(?:the )?(?:difference|extra|excess|overpayment|remainder)\s+(?:must|should|has to|needs to|is to|will need to)\s+be\s+(?:returned|repaid|refunded|sent back|wired back|paid back))\b/g,
    null],
  ["urgent", /\b(?:forfeit\w*|expire[sd]?|expiring|void(?:ed)?|cancel(?:l?ed)?|closed?|deleted?|suspend\w*|terminat\w*|revoked?)\b[^.;]{0,60}?\b(?:tonight|today|tomorrow|now|immediately|within \d+ (?:hours?|hrs?|minutes?|mins?)|in \d+ (?:hours?|hrs?|minutes?)|by (?:midnight|tonight|end of (?:the )?day|\d{1,2}(?::\d\d)? ?[ap]\.?m)|\d+ hours?|this week(?:end)?|by (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|\b(?:tonight|within \d+ (?:hours?|hrs?|minutes?)|in \d+ (?:hours?|minutes?)|\d+ hours?|this week(?:end)?|by (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b[^.;]{0,60}?\b(?:forfeit\w*|expire[sd]?|void(?:ed)?|cancel(?:l?ed)?|closed?|deleted?)\b|\b(?:final|last) (?:notice|reminder|warning|chance|attempt)\b|\b(?:forfeit\w*|expire[sd]?|void(?:ed)?|cancel(?:l?ed)?)\b[^.;]{0,40}?\b(?:at|before) (?:midnight|tonight)\b|\b(?:spots?|places?|slots?|seats?|funds?|payouts?|awards?) (?:are|is) (?:very )?limited\b|\bonly the first \d[\d,]*\b|\bfirst[- ]come,? first[- ]served\b|\bwhile (?:funds|supplies|spots) last\b|\blimited (?:time|spots?|slots?|places?)\b|\bdon'?t miss out\b|\bact (?:today|now|fast|quickly)\b|\b(?:urgent\w*|act now|act fast|immediate action|time[- ]sensitive)\b/g,
    // ("Final reminder." on its own line, "Last chance: the deadline is March 1": a reminder, with no loss threatened.)
    (c, m) => CODE_VALID.test(c.s) || /^(?:final|last) (?:notice|reminder|chance)$/.test(m[0]) && (/\b(?:final|last) (?:notice|reminder|chance) (?:to|about|for) (?:file|filing|submit|submitting|claim)\b/.test(c.s) || /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?\b|\bdeadline\b/.test(c.s) || c.s.split(/\s+/).length <= 8) && !/\b(?:forfeit\w*|void\w*|cancel\w*|lose|lost|today|tonight|hours?|immediately)\b/.test(c.s)],
  // "The Settlement Administrator's mailing address has changed", "Mail claim forms only to our new address", "The old
  // P.O. Box is no longer monitored", "Online filing is closed": forms sent somewhere new, the way a scam collects them.
  // "Do not use the settlement website", "The website is down; file by mail": steered away from the official site.
  ["away", /\b(?:do not|don't|dont|never|no need to|avoid) (?:use|visit|go to|file (?:on|at|through|via)|open|log in to|submit (?:on|at|through)) (?:the |our |this |that )?(?:official )?(?:settlement |claims? )?(?:web ?site|site|portal|online form|online claim form)|(?:the |our )?(?:official )?(?:settlement )?(?:web ?site|site|portal) (?:is|has been|was) (?:down|closed|offline|unavailable|not working|disabled|no longer (?:available|active|working))\b/g, null],
  ["postal", /\b(?:(?:the |our |its )?(?:(?:settlement |claims? )?administrator'?s?|settlement'?s?|claims? (?:center|office)'?s?|our|the) (?:mailing |postal )?address (?:has|have) (?:changed|been changed|been updated|moved)|\b(?:our|its|the|administrator'?s|settlement'?s) new (?:mailing |postal )?address|new mailing address\s*:|(?:mail|send|return)\w* (?:[\w'-]+ ){0,4}to (?:our|the|its) new (?:mailing |postal )?(?:address|office|p\.?o\.? box|location)|(?:the |our )?(?:old|previous|former) (?:p\.?o\.?|po|post office) box|(?:any|an) other (?:mailing )?address|use only this (?:mailing )?address|moved (?:to )?(?:a |our |its )?new (?:office|address|location|p\.?o\.? box|mailing address)|(?:a|our|its) new (?:office|location|p\.?o\.? box)|online (?:filing|claims?|submissions?) (?:is|are|has been|have been) (?:closed|unavailable|disabled)|online (?:filing|claims?|submissions?) (?:closed|unavailable|disabled)|online (?:filing|claims?|submissions?) (?:is|are) no longer (?:available|accepted)|do not file online|no longer (?:monitored|in use|checked))\b/g, null],
  ["status", /\byour (?:claim|payment|award|check|refund|account|funds?|settlement|deposit|payout|distribution|benefit|money)\b[^.;]{0,30}?\b(?:has been|was|is|are|were|has|have|got|remains?)\s+(?:been\s+|now\s+|currently\s+|temporarily\s+|being\s+)?(?:flagged|suspended|frozen|locked|held|denied|rejected|returned|bounced|cancell?ed|voided|on hold|incomplete|pending|in escrow|delayed|stopped|blocked|restricted|under review|marked|waiting|ready for pickup|unclaimed|undeliverable|at risk|stuck)\b|\byour (?:claim|payment|award|check|refund|deposit|payout)\s+(?:has\s+)?(?:bounced|failed|was declined|was rejected)\b|\b(?:flagged|on hold|in escrow|frozen|undeliverable)\b/g,
    (c, m) => !c.statusRisk]
];
// What each kind of finding says.
const GATE_SAY = {
  phone: "It gives a phone number that isn't in the official information we have for this settlement. We can't check phone numbers, and scam letters list their own; if you call, use the number on the official settlement site.",
  callmoney: "It tells you to call or text a phone number about your payment or your claim. That's how callback scams start: settlement payments come through the official claim process, not a phone call. If you need to call, use the number on the official settlement site.",
  postal: "It gives a mailing address we can't check. Mail anything only to the address on the official settlement site.",
  // (Only advises: a mailing address nothing in its sentence ties to money, a detail or a person.)
  address: ADDRESS_SAY,
  ask: "It asks you to do something we can't check. Do only what the official settlement site tells you, on that site, typed in yourself.",
  person: "It says someone (an agent, a representative or a help desk) will deal with you. Settlement payments don't come through an agent or a caller; don't give anything to anyone who contacts you.",
  calls: "It says someone will call or visit you, or to act by phone or in person. Settlement payments don't come through a call or a visit; don't give anything to anyone who contacts you.",
  codes: "It mentions a code sent to you, or a request to approve. Codes sent to your phone or email let someone into your accounts; never share one or approve a request you didn't start.",
  card: "It mentions a debit or credit card. No settlement needs a debit or credit card's number, its security code or a photo of it to pay you.",
  login: "It mentions a password, a login, a photo of you or a video call. No settlement needs those; never share them.",
  ids: "It mentions your Social Security number, bank account or ID outside the official claim form. Give those only on the claim form on the official site, never by reply, phone or text.",
  idsform: "It says your Social Security number, bank account or ID goes on the claim form or a tax form, but the official information we have for this settlement doesn't say that. Give those only on the claim form on the official site, typed in yourself, never by reply, phone or text.",
  taken: "It says a charge will be taken from your card or account. Real settlements never charge you.",
  money: "It mentions money, a fee, an account or a code we can't place. Real settlements never charge you to get paid; don't pay or send anything.",
  apps: "It mentions a payment app, a gift card, a voucher or crypto we can't place. Scams use those to take money; real settlements never ask you to buy or send them.",
  device: "It mentions an app, a download, a document to open or access to your device. Settlements don't need any of those; file only on the official site, typed in yourself.",
  chat: "It mentions a chat app, social media or a handle. Settlement administrators don't take claims or pay through those.",
  back: "It asks you to send money back (an overpayment, the difference, a check after it clears). That's a common scam; real settlements never ask for money back.",
  urgent: "It threatens a loss within hours, or says to act now. Real deadlines are dates set by the court; check the date on the official site.",
  away: "It tells you not to use the official settlement site, or says it's down. Real notices send you to the official site: type it in yourself and file only there.",
  status: "It says your claim or payment has a problem or is on hold. Check your claim's status only on the official site, typed in yourself.",
  blank: "It has a field to fill in that the official information we have for this settlement doesn't list. Fill in forms only on the official site, typed in yourself; never send details back by email, text or a reply.",
  paystep: "It ties your payment to a step we can't place (replying, confirming, a call, a form, or being among the first to act). Real settlements pay valid claims through the official claim process; do only what the official site tells you, on that site, typed in yourself.",
  unreadable: UNREADABLE_SAY
};
// A number to call or text about getting paid, or by a near deadline ("Call our claims desk at ... to claim your payment",
// "For payout questions, ring ... before Friday", "calling ... to lock in your payment"): a callback scam's pretext, so the
// headline never leads with what checked out.
// "If you did not receive your check, submit a reissue request on the settlement website or call ...": a number offered
// beside the official site for a payment that didn't arrive, with nothing to give, confirm or release, and no near
// deadline. (Anything more keeps it a callback's pretext.)
const CALL_HELP_PAY = /\bif (?:you )?(?:did not|didn't|have not|haven't|never|do not|don't) (?:yet )?(?:receive|get|cash|deposit)\b/;
// A step the message gives on the official site ("log in to the settlement website and upload ...", "respond online"):
// what a deficiency notice's help line sits beside.
const ON_SITE_STEP = /\b(?:log ?in|sign ?in|upload|respond|cure|correct|fix)\b[^.]{0,90}(?:https?:\/\/|www\.|\.com\b|\b(?:settlement|official|claims?) (?:web ?site|website|portal)\b|\bonline\b|\bthe website\b)|\b(?:https?:\/\/|www\.|\.com\b|\b(?:settlement|official|claims?) (?:web ?site|website|portal)\b)[^.]{0,60}\b(?:upload|respond|cure|correct)\b/;
// (G9) "Requests to reissue an expired check can be made at <site> or by calling ...", "To change your payment method, log
// in at <site> or call ...": a number offered beside the official site for the same step, with nothing to pay or give and
// no near deadline.
const CALL_ALT_SITE = /<site>[^.]{0,60}?\bor (?:by )?(?:call(?:ing)?|phon\w*|writ\w*|mail\w*|contact\w*)\b|\b(?:call(?:ing)?|phon\w*)\b[^.]{0,60}?\bor (?:visit\w*|go to|log ?in(?: at| to)?|sign ?in(?: at| to)?|online at|at) <site>/;
const CALL_ALT_RISK = /\b(?:fees?|charges?|costs?|pay|paying|ssn|social security|bank|routing|card|pin|password|passcode|codes?|verif\w*|confirm (?:your|it)|identity|today|tonight|immediately|now|within \d+|releas\w*|unlock\w*|activat\w*|denied|denial|flagged|audit\w*|appeal\w*|hold)\b/;
const callAltSite = s => CALL_ALT_SITE.test(s) && !CALL_ALT_RISK.test(s.replace(/<(?:site|phone|recphone)>/g, " ").replace(/\bqr codes?\b/g, " "));
// A claim's problem or a step the call is made into: what ties a number to the claim.
const CLAIM_TIE = /\b(?:did not authori[sz]e|didn't authori[sz]e|unauthori[sz]ed|not authori[sz]ed|if this (?:was not|wasn't) you|dispute (?:this|the)|flagged|denied|denial|rejected|audit\w*|appeal\w*|on hold|frozen|suspend\w*|problems? with|issues? with|unable to (?:process|pay|deliver|send)|to resolve|resolve (?:it|this|the|your)|selected for|last step|final step|to (?:finish|complete|finali[sz]e|activate|unlock)|(?:cannot|can't|won't|will not|unable to) be (?:processed|paid|released|approved|completed)|(?:until|unless) you call|needs? (?:your )?attention|(?<!\bno )action (?:is )?(?:needed|required)|requires? (?:your )?(?:attention|action)|incomplete|deficien\w*|verif\w*|confirm (?:it'?s|your|who)|walk you through|within \d+ (?:hours|hrs))\b/;
// A number given as a help line that its own words tie to money, the claim or a detail ("will file your claim with you",
// "with questions about your share", "have your notice ready"): read as one tied to them. (Not the reissue line above.)
const helpRisk = s => { let t = s.replace(/\b(?:the |this |a )?qr codes?\b/g, " qr ").replace(/\b(?:help|information|info) desk\b/g, " help line ").replace(/\b(?:about|regarding|on) (?:the|this|your) (?:settlement|case|lawsuit|notice|rights|options|claim form)\b/g, " ").replace(/<phone>|<recphone>|<site>|<gov>/g, " ");
  if (CALL_HELP_PAY.test(s) && /<site>|\b(?:settlement|official) (?:web ?site|site)\b/.test(s)) t = t.replace(/\b(?:(?:settlement|paper|replacement|reissued?)\s+)?(?:checks?|payments?|awards?|refunds?|funds?|deposits?)\b/g, " ");
  return HELP_TIE.test(t); };
// What ties a help line's number to the claim, the money or a detail (the risk words of HELP_LINE_RISK, without the
// routine ones: updating an address, a deadline, a claim's status or a form).
const HELP_TIE = /\b(?:(?:file|complete|fill (?:out|in)|submit|finish) (?:your|the) claim(?: form)? (?:with|for) you|(?:walk|take) you through|over the phone|(?:have|keep|with) (?:your|the|this|that) (?:[\w'-]+ ){0,2}?(?:notice|letter|postcard|claim id|claim number|notice id|id|pin|card|details|information|documents?|records?) (?:ready|handy|with you|nearby|at hand|available|in hand|in front of you|on hand|close by)|shares?|portion|payments?|payouts?|awards?|money|funds?|cash|refunds?|deposits?|compensation|releas\w*|unlock\w*|activat\w*|redeem\w*|collect\w*|claim (?:your|the|it|them|this)|to claim|verif\w*|confirm\w*|validat\w*|authenticat\w*|identity|ssn|social security|birth|bank|account|routing|card|cvv|codes?|pins?|passwords?|login|agents?|representatives?|reps?|specialists?|officers?|desk|operators?|today|tonight|tomorrow|now|immediately|asap|right away|urgent\w*|within \d+|texts?|texting|sms|whatsapp|telegram|reply|respond|press|extension|ext|option|menu|when prompted|speak (?:to|with)|talk (?:to|with)|ask for)\b|<(?:addr|rcpt)>|\$/;
const callMoney = s => CALL_MONEY.test(s) && !(CALL_HELP_PAY.test(s) && /<site>|\b(?:settlement|official) (?:web ?site|site)\b/.test(s) &&
  !CALL_MONEY.test(s.replace(/\b(?:(?:settlement|paper|replacement|reissued?)\s+)?(?:checks?|payments?|awards?|refunds?|funds?|deposits?)\b/g, " ")));
const CALL_MONEY = /\b(?:payments?|payouts?|awards?|checks?|refunds?|money|funds?|deposits?|compensation|cash|disburse\w*|lock(?:ing)? in|secur(?:e|ing)|releas\w*|unlock\w*|activat\w*|redeem\w*|collect\w*|claim (?:your|the|it|them|this)|to claim|get paid|be paid|verif\w*|confirm\w*)\b|\bbefore (?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:today|tonight|tomorrow|immediately|asap|right away|within \d+)\b/;
["money", "apps", "ids", "idsform", "card", "login", "codes", "taken", "paystep", "blank"].forEach(k => GENERIC_MEH.add(GATE_SAY[k]));
// A step the headline may call one "we can't check" (the reasons quote it): one that reads, keeps, finds or fills in
// something, with nothing in it a scam uses (someone to deal with, a text, a reply, a link, an app, an approval, money, an
// ID or a code). Anything else keeps "Couldn't check this message".
const ASK_MILD = /^(?:see|view|review|keep|have|need|find|locate|look|gather|collect|use|print|save|download|learn|visit|go|attend|write to the court|object|exclude|opt|stay|remain|check the box|choose|select|fill|complete|file|submit|sign|enter|update|confirm your (?:mail|address)|provide your (?:mail|address|e-?mail)|include|list|note|get|start|finish|answer)\b/;
const ASK_SPICY = /\b(?:us|our|we|me|my|agent|agents|team|office|desk|representative|specialist|staff|text|texts|texting|message|messages|sms|reply|respond|call|phone|link|links|app|apps|approve|accept|tap|click|press|send|pay|give|share|tell|wire|buy|cash|money|gift|code|codes|pin|password|login|log|account|card|bank|crypto|wallet|id|ids|identity|license|ssn|social|nearby|ready|prompt|prompted|invoice|request|requests|zelle|venmo|paypal|yes|stop|remote|screen|install|qr|scan|whatsapp|telegram|signal|chat|dm)\b|\b(?:it|them|this|that|these|those) (?:to|with)\b|[$\u20ac\xa3\d]|<(?:addr|phone|rcpt|named|esp|counsel)>|\[|\]/;
// The instruction the gate couldn't place, quoted (as the checker read it, with each address said in words).
const PLACE_WORDS = { site: "the official site", gov: "a government site", own: "Classback's site", unsub: "the unsubscribe link", esp: "the email service's address",
  counsel: "the lawyers' site", named: "the company's site", rcpt: "your email address", addr: "another address", recphone: "the settlement's phone number", phone: "a phone number" };
// The quote is the message's own words where they can be found in it (its capitals, and each address as written);
// otherwise the instruction is said in words, without quotation marks. tracked: a settlement we track matched, so there's
// an official site to point to; otherwise the reader looks the case up on the court's website.
const ASK_END = tracked => (tracked ? "Do only what the official settlement site tells you, on that site, typed in yourself." : "Look up the case on the court's website yourself, and do only what its official site tells you.");
// Found by walking the message's words once per place the first word appears (a pattern built from the step and run
// over the message went back through every run of punctuation, for seconds): each word of the step is the next word of
// the message after one to eight characters that aren't letters, digits or "$", and each address ("<…>") is the next
// run of characters without a space (up to where the step's next word starts, if that's inside it).
function askWords(src, d) {
  const toks = (d.match(/<[a-z]+>|[a-z0-9$]+/g) || []).map(w => (w[0] === "<" ? "<>" : w)).slice(0, 30);
  if (!toks.length || toks.every(w => w === "<>")) return null;
  const text = src.slice(0, MAX_TEXT), low = text.toLowerCase(), starts = [];
  // Where the word that starts at i ends (a word is a run of letters, digits and "$"), read only where it's asked for: a
  // long message isn't split into all its words to find one step in it.
  const ends = new Map(), RUN = /[\p{L}\p{N}$]+/uy, BEFORE = /[\p{L}\p{N}$]$/u;
  const wordEnd = { get: i => {
    if (ends.has(i)) return ends.get(i);
    let e;
    if (i >= 0 && i < low.length && !BEFORE.test(low.slice(Math.max(0, i - 2), i))) { RUN.lastIndex = i; const m = RUN.exec(low); if (m) e = i + m[0].length; }
    ends.set(i, e);
    return e;
  } };
  if (toks[0] !== "<>") for (let i = low.indexOf(toks[0]); i >= 0 && starts.length < 200; i = low.indexOf(toks[0], i + 1)) if (wordEnd.get(i) === i + toks[0].length) starts.push(i);
  const isWord = c => /[\p{L}\p{N}$]/u.test(c || "");
  const walk = start => {
    let pos = start;
    for (let t = 0; t < toks.length; t++) {
      if (t > 0) {
        // The characters between: all of the run before the next word; before an address, up to its first character
        // that isn't a space.
        if (pos >= low.length || isWord(low[pos])) return -1;
        let k = 1;
        if (toks[t] === "<>") while (k <= 8 && /\s/.test(low[pos + k] || "")) k++;
        else while (k <= 8 && pos + k < low.length && !isWord(low[pos + k])) k++;
        if (k > 8) return -1;
        pos += k;
      }
      if (toks[t] === "<>") {
        let end = pos; while (end < low.length && end - pos < 400 && /\S/.test(low[end])) end++;
        if (end === pos) return -1;
        // Ending before the step's next word, when it starts inside the run after one to eight characters between.
        const nx = toks[t + 1];
        if (nx && nx !== "<>") for (let i = pos + 1; i < end; i++) {
          if (wordEnd.get(i) && !isWord(low[i - 1]) && low.slice(i, wordEnd.get(i)) === nx) { let j = i; while (j > pos && !isWord(low[j - 1]) && i - j < 8) j--; if (j > pos) { end = j; break; } }
        }
        pos = end;
      } else {
        const e = wordEnd.get(pos);
        if (!e || low.slice(pos, e) !== toks[t]) return -1;
        pos = e;
      }
    }
    return pos;
  };
  // The first place the words start and end a word of their own (at most 200 places tried).
  if (toks[0] === "<>") {
    let n = 0;
    for (const m of text.matchAll(/\S+/g)) {
      if (++n > 200) break;
      const e = walk(m.index);
      if (e > 0 && !isWord(text[e])) return text.slice(m.index, e).replace(/\s+/g, " ").trim();
    }
    return null;
  }
  for (const ws of starts) {
    const e = walk(ws);
    if (e > 0 && !isWord(text[ws - 1]) && !isWord(text[e])) return text.slice(ws, e).replace(/\s+/g, " ").trim();
  }
  return null;
}
function askSay(d, src, tracked) {
  const cut = q => (q.length > 90 ? q.slice(0, q.lastIndexOf(" ", 88) > 40 ? q.lastIndexOf(" ", 88) : 88) + "\u2026" : q);
  const own = typeof src === "string" ? askWords(src, d) : null;
  if (own) return `It asks you to \u201c${cut(own.replace(/[\s,;:.!?]+$/, ""))}\u201d, and we can't check that. ${ASK_END(tracked)}`;
  const q = cut(d.replace(/<([a-z]+)>/g, (m, k) => PLACE_WORDS[k] || "an address").replace(/\s+/g, " ").trim().replace(/[\s,;:.!?]+$/, ""));
  return `It asks you to do something we can't check: ${q}. ${ASK_END(tracked)}`;
}
// The words any risk pattern needs, in one pattern: each pattern's own needs (needFor), and what payCondHits and
// moneyCondHits test first. null when a pattern needs nothing we can name (then every sentence is read).
let gateAll;
function gateNeedAll() {
  if (gateAll !== undefined) return gateAll;
  const lists = G_RISKS.filter(([, re]) => re !== PAY_COND && re !== MONEY_COND && re !== MC_READER).map(([, re]) => needOf(re)).concat([needOf(PC_HAS), needOf(MC_MONEY), needOf(MC_PAYOUT), ["paid", "owed"]]);
  gateAll = lists.every(Boolean) ? new RegExp([...new Set(lists.flat())].map(escRe).join("|")) : null;
  return gateAll;
}
/* (G9) Does a sentence direct the reader to act? An instruction (a verb the reader does, at the start of the sentence or of
   a part after ":" or ";", after a leading "To ...," or "If ...," or after "please"), "you must / need to / have to / should
   / are required to", "please", "to receive or release ... you ...", "... is required", a question asking for something, an
   exception after "never", or the payment waiting on a step of the reader's ("once you confirm ..."). A description, a
   label ("PIN: 4821", "Your Claim Number is ..."), a conditional whose outcome is the settlement's ("If you do not choose,
   you will be mailed a check"), a benefit table's line and a heading ask for nothing. "You may" and "you can" permit. */
const ASK_SHAPE = /\byou(?:'ll| will)? (?:must|need to|needs to|have to|has to|should|are required to|will need to|are asked to|are expected to|are responsible for)\b|\bplease\b|\bkindly\b|\bto (?:receive|release|get|claim|collect|unlock|activate|redeem|speed up)\b[^.]{0,80}\byou\b|^\W*(?:can|could|will|would) you\b|\b(?:once|after|when|until|unless|as soon as|before) you (?!(?:have |'ve |had )?(?:already )?(?:cash|deposit|receiv|file|submit|got|get|move|chose|choose|select|log|sign|visit|go|went|use|used|bought|purchas|paid)\w*\b)[a-z]+|(?<!\b(?:no|not|nothing)\b[^.]{0,24})\b(?:is|are|will be)\s+(?:required|needed|necessary|mandatory)\b|\b(?:never|not|n't)\b[^.]{0,80}?[,;:-]\s*(?:but\s+)?(?:only|just|except)\b|\b(?:claimants?|members?|those|anyone|people|you|everyone) who (?:confirm|verify|reply|respond|call|text|pay|send|act|register|update|provide|submit|click|log)\w*\b/;
const ASK_VERBS = new Set(("send pay call text reply respond email e-mail mail provide give share submit upload enter confirm verify update complete fill sign " +
  "return forward click tap visit go log file contact write dial press read tell use keep have bring wire transfer deposit buy purchase load scan download " +
  "install open choose select pick make register enroll activate claim collect request ask include attach enclose print cover settle clear remit advance " +
  "refund zelle venmo type input accept approve answer notify report speak talk follow check review cash redeem login sign-in add allow upgrade " +
  "authorize confirm donate tip purchase").split(" "));
const ASK_LEAD = /^(?:(?:to|if|when|once|after|before|for|since|because|as|unless|until|while|in order to)\b[^,]{0,140},\s*)/;
const ASK_ADV = /^(?:(?:instead|also|alternatively|otherwise|however|then|next|finally|first|second|third|meanwhile|now|today|so|and|or|but|simply|just|immediately|again|always|only)[,]?\s+)+/;
// A statement that puts a cost, a requirement or a step between the reader and the money ("The price of releasing your
// award is $9", "Final step: your nine-digit taxpayer number", "We'll need a scan of your ID", "Settlement payments are
// subject to a $19 stamp, which you cover", "A $9 card authorization is the only thing between you and your refund") asks
// as surely as an instruction does: a requirement word that nothing negates, about the reader or the payout. (The
// lawyers' fees and the fund's costs are the case's, not the reader's.)
const ASK_REQ = /\b(?:requires?|required|requirements?|needs?|needed|must|price|costs?|fees?|charges?|steps?|items?|subject to|in exchange|exchange for|authori[sz]ations?|holds?|donations?|tips?|upgrade|express|expedit\w*|set-?up|covers?|payable|due|owed?|owing|asks? for|only thing between|in order to|unlock\w*|activat\w*)\b/;
const ASK_REF = /\b(?:you|your|claimants?|claims?|class members?|members?|awards?|payments?|payouts?|checks?|refunds?|funds|release|releasing|deposits?|money|card|account)\b/;
const ASK_NOT_REQ = /\b(?:no|not|never|nothing|without|none|free of)\b[^.;,]{0,24}\b(?:requires?|required|requirements?|needs?|needed|must|costs?|fees?|charges?|steps?|due|owed?)\b|\b(?:attorneys?'?|counsel'?s?|lawyers?'?|legal|class counsel'?s?|litigation|administration|administrative|notice|settlement) (?:fees?|costs?|expenses?)\b(?:[^.]{0,60}\b(?:paid|deducted|covered|taken) (?:\w+ ){0,2}?(?:from|out of|by) (?:the )?(?:settlement|fund|defendants?))?|\bfee (?:requests?|awards?|petitions?|motions?|applications?)\b|\b(?:paid|deducted|covered|taken|come) (?:\w+ ){0,2}?(?:from|out of|by) (?:the )?(?:net |gross )?(?:settlement fund|fund|defendants?)\b/g;
const askReq = s => { if (!ASK_REQ.test(s)) return false; const t = s.replace(ASK_NOT_REQ, " "); return ASK_REQ.test(t) && ASK_REF.test(t); };
function isAsk(s) {
  if (ASK_SHAPE.test(s) || askReq(s)) return true;
  for (const part of s.split(/[:;]\s+|\s-+\s|\s\|\s/)) {
    const t = part.trim().replace(ASK_LEAD, "").replace(ASK_ADV, "");
    const w = /^([a-z][a-z'-]*)(?:\s+(\S+))?/.exec(t);
    if (w && ASK_VERBS.has(w[1]) && !/^(?:is|are|was|were|will|would|has|have|had|of|and|or|to)$/.test(w[2] || "")) return true;
  }
  return false;
}
const NET_ASKS = new Set(["money", "unplaced", "detail"]);
/* The statements a notice makes that ask nothing, by their shape: what happens to payments and claims, a label with the
   notice's own ID or PIN and its value, a conditional whose outcome is the settlement's, a benefit table's line, a
   description of the case, the lawyers' fee request, an ID printed on the notice. A statement of any other shape is read
   by the nets as before (a cost, a requirement, a step or a detail can be put as a statement too). */
const ST_COST = /\b(?:pre-?pa(?:y|id|yment)|fees?|charges?|costs?|price|handling|shipping|delivery|processing|deposit|tax(?:es)?|tips?|donations?|gifts?|contribut\w*|set-?up|stamps?|postage|insurance|premium|upgrade|priority|rush|expedit\w*|express|billed|invoiced|runs|accompan\w*|surcharges?|levy|bond|escrow|lien|authori[sz]ation|holds?)\b/;
const ST_READER_ACT = /\bby (?:reply|return e-?mail|text(?: message)?|replying)\b|\b(?:in|with) your (?:reply|response)\b|\b(?:we|they|the administrator) (?:get|receive|have|hear|see)\b[^.]{0,30}\b(?:your|their)\b|\b(?:your|their) (?:reply|response|confirmation|answer|call|signature|approval|verification|acknowledg\w*|consent)\b|\b(?:on|upon|after) receipt of\b|\bwithout (?:the|your|a)\b|\bif you (?:reply|respond|confirm|verify|call|text|act|write back|pay|send|click|sign)\b|\b(?:depends?|hinges?|conditioned|contingent) on\b|\bwho (?:reply|respond|confirm|verify|write|call|text|act|opt|pre-?pay|pay|send|enroll)\b|\bprovided (?:that )?the\b/;
const ST_SECRET = /\b(?:social security|ssn|taxpayer|tin\b|ein\b|bank|routing|account (?:number|no)|acct|card|cvv|licen[cs]e|d\.?l\.?|passport|birth|dob|password|passcode|selfie)\b/;
const ST_DESC = /^\W*(?:(?:all|any|no|valid|approved|eligible|settlement|digital|electronic|paper|uncashed|residual|individual)\s+)*(?:payments?|checks?|awards?|claims?|distributions?|funds?|money|payouts?|this settlement|the settlement|the lawsuit|the case|the court|the parties|the (?:settlement |claims )?administrator|class counsel|the class|reimbursements?)\b(?:\s+from\s+[a-z ]{1,30})?\s+(?:will|would|are|is|go|goes|went|were|was|can|may|might|depend|depends|resolves?|concern\w*|cover\w*|include\w*|apply|applies|remain\w*)\b/;
const ST_LABEL = /^\W*(?:your\s+)?(?:(?:claim|notice|unique|login|log-?in|member|confirmation|reference|tracking|class member)\s*)?(?:ids?|numbers?|no\.?|#|codes?|pins?)(?:\s+(?:and|&)\s+(?:pin|confirmation code))?\s*(?:is|are|:|-)?\s*[a-z]{0,4}[-\s]?\d[\w-]*/;
const ST_COND = /^\W*if (?:you|your|the court|the settlement)\b[^,]{0,120},\s*(?:no (?:action|further action|need|payments?)|you (?:do not|don't) (?:need|have) to|you will (?:be (?:mailed|sent|paid|issued)|receive|get|not (?:receive|get)|give up|keep)|(?:your|the|a|any) (?:payment|check|award|refund|claim)s? (?:will|may) be (?:sent|mailed|issued|made|paid|reviewed|reissued)|no payments? will be made|nothing (?:else )?(?:is|will be) (?:needed|required))/;
const ST_TABLE = /^\W*each [a-z]+(?: [a-z]+){0,2}\s*:|\b(?:up to|limit|per [a-z]+|reimburse\w*|estimated|cash|award|alternative|option|tier|warranty|losses|credit|refunds?|pro rata|flat|benefit|recalled|payment)\b/;
// (Where a table puts its amounts: after a label, "up to", "estimated", "flat", "toward the", "or"; before "per ...",
// "limit", "alternative".)
const ST_TABLE_AMT = /(?::|\bup to|\bestimated(?: at)?|\bflat|\btoward(?:s)? the|\bor|\bat|\(estimated)\s*\$\s?\d|\$\s?\d[\d,.]*\s*(?:per\b|limit\b|alternative\b|cap\b|maximum\b|each\b)/;
// (A line that says who pays, or when, or for whom, is no table's: "Claimants contribute $25 each", "Those who check in by
// Friday receive $212 each".)
const ST_TABLE_BAD = /\b(?:until|unless|before|after|once|when|whenever|if|as soon as|provided|paid|received|remitted|remit|sent|cleared|covered|pays?|owes?|owed|owing|advance\w*|chip in|cover|covers|failure|fail|forfeit\w*|lose|our|we|us|held|hold|release|releasing|unlock\w*|activat\w*|requires?|required|need\w*|must|who|whoever|today|tonight|tomorrow|this week|within|by (?:mon|tues|wednes|thurs|fri|satur|sun)day|to (?:respond|reply|confirm|verify|call|text|register|sign up|act|enroll|check in))\b/;
// What the case is about ("The lawsuit is about prepaid gift card balances", "The case involves cash sweep programs").
// (After a short label too, "SeatGeek Nevada tickets Settlement (2:24-cv-02087): The lawsuit is about ...": aboutCase.)
const ST_ABOUT = /^\W*(?:the|this) (?:lawsuit|case|class action|action|litigation|complaint|settlement)s?\b(?:[^.]{0,30}?\b(?:is|was|are|were) (?:about|over|regarding)| (?:concerns?|involves?|alleges?|relates? to|arises? (?:from|out of)|challenges?))\b/;
// (Read only where the case is named as a subject at all.)
const ST_ABOUT_PRE = /\b(?:the|this) (?:lawsuit|case|class action|action|litigation|complaint|settlement)/;
const aboutCase = s => { if (!ST_ABOUT_PRE.test(s)) return false; const ci = s.indexOf(": "); return ST_ABOUT.test(ci > 0 && ci < 90 ? s.slice(ci + 2) : s) || ST_ABOUT.test(s); };
const ST_PRINTED = /\b(?:printed|shown|listed|found|included) (?:on|in|above|below|with|at)\b[^.]{0,30}\b(?:notice|postcard|letter|e-?mail|this page)\b/;
const ST_COUNSEL_FEE = /\b(?:fee (?:requests?|awards?|petitions?|motions?|applications?)|attorneys?'? fees?|class counsel'?s? (?:fees?|request))\b/;
// (Every plain shape below starts with a label's words or one of these words, or has one of these in it: a sentence with
// none is no plain statement, read without the rest.)
const ST_ANY = /^\W*(?:your\s+)?(?:(?:claim|notice|unique|login|log-?in|member|confirmation|reference|tracking|class member)\s*)?(?:ids?|numbers?|no|#|codes?|pins?)|^\W*(?:if|all|any|no|valid|approved|eligible|settlement|digital|electronic|paper|uncashed|residual|individual|payments?|checks?|awards?|claims?|distributions?|funds?|money|payouts?|this|the|class|reimbursements?)\b|\b(?:printed|shown|listed|found|included|fee)/;
function benignStatement(s0) {
  // (After a short label: "SeatGeek Nevada tickets Settlement (2:24-cv-02087): If you do not make a selection, ...".)
  const ci = s0.indexOf(": "), s = ci > 0 && ci < 90 && !/\d\s*$/.test(s0.slice(0, ci)) ? s0.slice(ci + 2) : s0;
  if (!ST_ANY.test(s) && !ST_ABOUT_PRE.test(s) && !(/\$\s?\d/.test(s0) && (ST_TABLE.test(s0) || (s !== s0 && ST_TABLE.test(s))))) return false;
  // (What the case is about, with no amount and nothing of the reader's: "prepaid gift card balances" is the subject.)
  const about = () => !/\b(?:you|your)\b|[$€£]\s?\d|\d\s?(?:dollars|usd)\b/.test(s) && ST_ABOUT_PRE.test(s) && ST_ABOUT.test(s);
  if (ST_COST.test(s) && ST_COST.test(s.replace(/\b(?:attorneys?'?|counsel'?s?|lawyers?'?|legal|litigation|administration|administrative|notice) (?:fees?|costs?|expenses?)\b|\bfee (?:requests?|awards?|petitions?|motions?|applications?)\b/g, " ")) && !ST_COUNSEL_FEE.test(s)) return about();
  if (ST_READER_ACT.test(s)) return false;
  if (ST_LABEL.test(s) && !ST_SECRET.test(s)) return true;
  if (ST_PRINTED.test(s) && !ST_SECRET.test(s)) return true;
  if (ST_COND.test(s) || ST_DESC.test(s)) return !(ST_SECRET.test(s) || /\b(?:codes?|pins?|passcodes?|w-?9|1099|signature|signed)\b/.test(s)) || /\b(?:was|were|may have been|might have been) (?:exposed|involved|accessed|stolen|compromised|affected)\b/.test(s);
  if (/\$\s?\d/.test(s0) && (ST_TABLE.test(s0) || (s !== s0 && ST_TABLE.test(s))) && ST_TABLE_AMT.test(s0) && !/\bfor \$/.test(s0) && !ST_TABLE_BAD.test(s0) && !/\byou\b(?! (?:may|can|could) (?:choose|select|elect|receive|get|claim|instead))/.test(s0)) return true;
  if (ST_COUNSEL_FEE.test(s) && !/\b(?:you|claimants?|members?) (?:must|will|need to|have to|should)? ?(?:pay|cover|owe|advance|contribute)\b/.test(s)) return true;
  return about();
}
// The nets read a sentence that isn't one of a notice's plain statements, or one that asks. (Kept per sentence: the gate
// and the request scan ask about the same ones.)
const netMemo = new Map();
const netOn = s => {
  let v = netMemo.get(s);
  if (v === undefined) { if (netMemo.size > 2000) netMemo.clear(); v = !benignStatement(s) || isAsk(s); netMemo.set(s, v); }
  return v;
};
function gateRisk(s, ctx) {
  // A question about the past ("Did you pay a fee?") asks for nothing.
  if (/\?\s*$/.test(s) && /^\W*(?:did|does|do|were|was|have|had|are|is)\b/.test(s)) return null;
  const plain = claimAcct(s.replace(GATE_NOT, m => " ".repeat(m.length)));
  // (A sentence with none of the words any of these patterns needs is read no further.)
  const all = gateNeedAll();
  if (all && !all.test(s) && !all.test(plain)) return null;
  const hits = [];
  let idsSeen = null, askNow, judge = null;
  const ask = () => (askNow !== undefined ? askNow : (askNow = netOn(s)));
  // What judges a hit: read once, at the first one.
  const makeJudge = () => {
    const { state } = readSentence(s);
    // A code sent to you, remote access, an amount and a Social Security number count whatever the polarity ("Claims not
    // accompanied by the code we text you will be voided"), unless the negation governs the reader giving them ("never
    // share the code", "we will never ask for your SSN", "do not pay $25").
    const strict = (code, m) => code === "codes" || (code === "device" && /^(?:remote|any ?desk|team ?viewer|quick ?(?:support|assist)|logmein|splashtop|screen[ -]?(?:connect|shar)|connectwise|rust ?desk|ultra ?viewer|supremo|share (?:your|the) screen|take control|control of your|access to your)/.test(m[0])) || (/^ids(?:form)?$/.test(code) && /^(?:social|ssn|ss\b|s\.s|itin|tax|tins?\b|eins?\b|seguro)/.test(m[0])) ||
      (code === "money" && (/^(?:\$|[\u20ac\xa3\xa5\u20b9]|\d)/.test(m[0]) || AMOUNT_WORDS.test(m[0]) ||
        (/^(?:fees?|charges?|costs?|bonds?|deposits?|escrow)$/.test(m[0]) && /(?:\$|[\u20ac\xa3])\s?\d|\b\d[\d,.]*\s?(?:dollars|usd)\b/.test(s.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30)))));
    const free = (i, code, m) => {
      // ("Do not use the old P.O. Box": a mailing address said to have moved, whatever the negation.)
      if (code === "postal" && m && /\b(?:old|previous|former|new)\b/.test(m[0])) return !warnedAt(s, i);
      const st = state(i);
      if (st === "negated" && !(code && strict(code, m) && !negGives(s.slice(Math.max(0, i - 160), i), s.slice(i, i + 80)))) return false;
      return !warnedAt(s, i);
    };
    const channel = GATE_CHANNEL.test(s) || CHAN_PERSON.test(s) || /<(?:addr|phone|rcpt)>/.test(s);
    const onSite = /\b(?:on|at|into|in|to|through|via) (?:the |your |this )(?:official )?(?:online )?(?:settlement |claim |claims )?(?:website|web site|site|portal|claim portal|claim forms?)\b|<site>/.test(s);
    // (Each fact about the sentence is read when an exception first asks for it, and kept.)
    const L = {}, lz = (k, f) => (k in L ? L[k] : (L[k] = f()));
    const c = {
      s, channel, onSite, get formish() { return lz("formish", () => onSite || GATE_FORM.test(s) || FORM_ASKS.test(s)); },
      get exposure() { return lz("exposure", () => EXPOSURE.test(s)); }, get described() { return lz("described", () => G_DESCRIBED.test(s)); },
      get descPast() { return lz("descPast", () => G_DESC_PAST.test(s)); }, get release() { return lz("release", () => G_RELEASE_LIST.test(s)); },
      get moneyRisk() { return moneyRisk(s); },
      // A claim's or a payment's status ("your claim is incomplete", "your payment is on hold") is said with something a
      // scam uses, or it's what a deficiency or payment notice says.
      // ("Mail we sent you was returned as undeliverable": the mail is ours, sent to the reader; no one to deal with.)
      get statusRisk() { const t = s.replace(/\b(?:mail|letters?|notices?|e-?mails?|checks?|payments?|packages?|postcards?) (?:that )?(?:we|the (?:settlement )?administrator) (?:sent|mailed|e-?mailed|issued)(?: to)? you\b/g, " ");
        return /<(?:addr|phone|rcpt)>/.test(t) || moneyRisk(t) || AR_URGENT.test(t) || (AR_CONTACT.test(t) && AR_STRANGER.test(t)) || (STATUS_WAITS.test(t) && !onSite); },
      get siteCode() { if (this.sc === undefined) this.sc = CODE_SITE_HINTS.some(x => s.includes(x)) && CODE_TO_YOU.test(s) && CODE_SITE.test(s) && !CODE_GIVE.test(s.replace(CODE_NEG, " ")); return this.sc; },
      get creditMon() { return lz("creditMon", () => /\bcredit monitoring\b|\bidentity (?:protection|restoration|monitoring)\b|\bexperian\b|\bidx\b/.test(s)); },
      get giftCase() { return lz("giftCase", () => /\b(?:gift|prepaid|reloadable)\s+cards?\b/.test(s) || !!(ctx && ctx.gift)); }, ctxGift: !!(ctx && ctx.gift),
      get giftPast() { return /\b(?:bought|purchased|purchasers?|buyers?|drained|tampered|you (?:received|got|bought|purchased|had|used)|if you (?:bought|purchased|received|had|have|used|own)|(?:card ?)?holders?|packaging|sold (?:by|at|in)|issued by)\b/.test(s) || (!/\b(?:you|your)\b|[$€£]\s?\d/.test(s) && aboutCase(s)); },
      // How the reader is paid, said in words other than the app's own name (naming Venmo doesn't make Venmo a payout).
      get payout() { return lz("payout", () => PAYOUT_CTX.test(s.replace(/\b(?:paypal|venmo|zelle)\b/g, " ")) || RECEIVE.test(s) || /\b(?:to be paid|get paid|be paid|payment (?:methods?|options?)|paid (?:by|via|through|with|electronically)|electronic payment|digital payment|claim form|options?|payments? (?:are |will be |is |can be |may be )?(?:sent |made |issued |delivered )?(?:by|via|through)|(?:pay|send|paid to|sent to) you\b|(?:if|when) you (?:chose|choose|selected|picked|elected)|(?:has|have) been (?:sent|issued|deposited|mailed|paid))\b/.test(s)); },
      get sendMoney() { return lz("sendMoney", () => /\b(?:we|they|our (?:office|team|desk)|the (?:settlement )?administrator) (?:only )?(?:accept|accepts|take|takes|collect|collects)\b/.test(s) ||
        /\b(?:send|sending|pay|paying|transfer|wire|remit|load|cover|settle)\b/.test(s.replace(/\b(?:we|the (?:settlement )?administrator|defendants?|it|they) (?:will|would|can|may|shall) (?:send|pay|transfer|deposit)\b/g, " "))); },
      // A bank's or an app's own fee for a way of getting paid ("PayPal may charge a fee to transfer your payment to your
      // bank", "Your bank may charge fees for wire transfers"), with nothing sent to anyone.
      get thirdFee() { return thirdFeeIn(s) && !/\b(?:to (?:us|me|our|the (?:agent|office|desk|administrator))|before (?:we|you|your|the)|releas\w*|unlock\w*|you must|required|due|send|wire (?:us|the)|zelle (?:us|the))\b/.test(s); },
      get formDownload() { return (/\bdownload\w*\s+(?:a |the |your |one |it|them|a copy of the )?(?:paper |printable |blank )?(?:claim forms?|forms?|notice|long[- ]form notice|it|one)\b/.test(s) && /\bclaim forms?\b|\bnotice\b/.test(s) && !channel) ||
        // "You can view and download court documents on the settlement website."
        (/\bdownload\w*\s+(?:a copy of |copies of )?(?:the |all |important |key )?(?:court documents|court filings|court orders?|settlement agreement|documents|long[- ]form notice|notices?|claim forms?|forms?)\b/.test(s) && /<site>|\b(?:on|from|at) (?:the|this) (?:official )?(?:settlement )?(?:website|site)\b/.test(s) && !channel) ||
        // "To get a paper claim form, call <phone> or download it at <site>": the call is the other way to get the form.
        (/\bdownload\w*\s+(?:it|one|(?:a |the )?(?:copy of the )?(?:paper |printable |blank )?(?:claim )?forms?)\s+(?:at|from|on)\s+<site>/.test(s) && /\bclaim forms?\b/.test(s) &&
          !GATE_CHANNEL.test(s.replace(/\bcall(?:ing)?\s+(?:us\s+)?(?:toll[- ]free\s+)?(?:at\s+)?<phone>/g, " ")) && !CHAN_PERSON.test(s) && !/<(?:addr|rcpt)>/.test(s)); }
    };
    // Words that describe a breach or what a lawsuit says, close to the word found ("hackers gained remote access", "the
    // information involved may have included your Social Security number"): a description, not an ask.
    c.near = m => G_DESCRIBED.test(s.slice(Math.max(0, m.index - 100), m.index + m[0].length + 100)) ||
      (/\b(?:included|includes|including|involved|stolen|taken|leaked|impacted|disclosed|acquired|used|obtain|shared)\b/.test(s.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60)) && G_DESCRIBED.test(s));
    // A claim login's PIN or code next to what makes it one: the notice's ID ("Claim ID and PIN", "LoginID and PIN") or
    // where it's printed ("the PIN printed on your notice", "at the bottom of that email"). Each PIN is judged by its own
    // part of the sentence, so "the LoginID and PIN printed on the notice, and the PIN your bank texts you" has one of each.
    const around = m => {
      const i = m.index, j = i + m[0].length, pre0 = s.slice(Math.max(0, i - 50), i), post0 = s.slice(j, j + 60), cut = post0.search(/[,;:]/);
      return { pre: pre0.slice(Math.max(pre0.lastIndexOf(","), pre0.lastIndexOf(";"), pre0.lastIndexOf(":")) + 1), post: cut < 0 ? post0 : post0.slice(0, cut) };
    };
    c.thirdCode = m => { const a = around(m); return G_THIRD_SENDER.test(a.pre + m[0] + a.post); };
    // A detail the settlement's own information says its claim form collects (its needs, its "have ready" list, its proof).
    c.documented = m => detailDocumented(ctx && ctx.collectLines, m[0]);
    c.pinOk = m => {
      const a = around(m), local = a.pre + m[0] + a.post;
      if (G_THIRD_SENDER.test(local) || /\b(?:bank|debit|atm|card|banking|apple|e-?mail)\s+(?:pin|passcode|password)\b|\btext(?:s|ed)? (?:it |them )?(?:to )?you\b|\b(?:sent|texted) to your (?:phone|mobile|cell|device|number)\b/.test(local)) return false;
      // "PIN: 4821", "Your activation code is EXP-7731-K": the notice prints it.
      if (/^\s*(?:[:#]|is\b|was\b)\s*(?=[a-z-]{0,12}\d)[a-z0-9-]{3,}/.test(s.slice(m.index + m[0].length, m.index + m[0].length + 30))) return true;
      return G_LOGIN_ID.test(a.pre + m[0]) || G_PRINTED.test(a.post) || (/^\s*(?:and|&|or)\s/.test(a.post) && G_LOGIN_ID.test(a.post.slice(0, 40)));
    };
    // The company the case is about, named just before ("your Kroger account", "the Kroger app").
    c.brandOf = w => !!(ctx && ctx.brands && ctx.brands.has(w));
    c.brandBefore = m => { const b = /([a-z0-9]+)\s+$/.exec(s.slice(Math.max(0, m.index - 30), m.index)); return !!(b && ctx && ctx.brands && ctx.brands.has(b[1])); };
    // In a gift-card settlement's message, a gift card is what the case is about, unless it's bought, loaded or sent.
    Object.defineProperty(c, "giftSubject", { get: () => lz("giftSubject", () => c.ctxGift && !c.sendMoney && !c.channel && !/\b(?:buy|buying|purchase|purchasing|load|loading|pick up|scratch)\b/.test(s)) });
    const nounOk = nounJudge(s, state, c.onSite && !/<(?:addr|phone|rcpt)>/.test(s));
    // What someone else pays or is charged, as the case describes it ("When cardholders use an ATM..., they must pay a
    // surcharge").
    const thirdParty = () => lz("thirdParty", () => /\b(?:they|cardholders|consumers|customers|people|users|patients|borrowers|banks?|merchants?|retailers?|defendants?|plaintiffs?|networks?|companies|class members who)\s+(?:\w+\s+)?(?:must|have to|had to|pay|paid|were charged|was charged|incurred)\b/.test(s));
    const applyDesc = () => lz("applyDesc", () => applyDescribed(s)), inactivity = () => lz("inactivity", () => /\b(?:inactivity|dormancy|dormant)\b/.test(s) && /\b(?:virtual|prepaid|digital|cards?)\b/.test(s));
    c.moneyOk = m => {
      const w = m[0];
      // An amount is read on its own (amountRole): never excused by what the rest of the sentence says.
      if (/^(?:\$|[€£¥₹]|\d)/.test(w) || AMOUNT_WORDS.test(w)) return amountRole(s, m.index, m.index + w.length, state) === "ok";
      if (!nounOk(m)) return true;
      if (NOT_REQUIRED.test(s.slice(m.index + w.length, m.index + w.length + 60))) return true;  // "SSNs are not required"
      if (/^postage$/.test(w) && postageOnlyIn(s)) return true;  // scanRequests says it, as postage
      if (/^(?:costs?|price|expense)$/.test(w) && /^\s+of\s+(?:the\s+)?(?:postage|stamps?|mailing)\b/.test(s.slice(m.index + w.length, m.index + w.length + 20)) && postageOnlyIn(s)) return true;
      if (/^(?:fees?|charges?|costs?)$/.test(w) && /^\s+(?:settlement|lawsuit|litigation|class action|case)\b/.test(s.slice(m.index + w.length, m.index + w.length + 20))) return true;
      if (/^(?:fees?|charges?|costs?|surcharges?)$/.test(w) && (applyDesc() || inactivity() || PROMISE_DESC.test(s) || (G_COST_OK.test(s.slice(Math.max(0, m.index - 60), m.index + w.length + 60)) && !G_READER_PAYS.test(s)) ||
        /\bdeducted from (?:the|your) (?:payment|award|check|fund|settlement)\b/.test(s) || /\b(?:docket|pacer|court records?)\b/.test(s.slice(Math.max(0, m.index - 80), m.index + 80)))) return true;
      if (/^(?:escrow|deposit|bond|account)$/.test(w) && G_COST_OK.test(s.slice(Math.max(0, m.index - 60), m.index + w.length + 60)) && !G_READER_PAYS.test(s)) return true;
      if (/^deposit$/.test(w) && (/\bdirect $/.test(s.slice(Math.max(0, m.index - 7), m.index)) || /^\s*(?:or cash\s+)?(?:it|your|the|this)\b/.test(s.slice(m.index + w.length, m.index + w.length + 20)))) return true;
      if (/^pass/.test(w) && PW_SKIP.test(s.slice(Math.max(0, m.index - 40), m.index + w.length + 25))) return true;
      // A data breach notice describes what was taken (credentials, wallets, card numbers), which isn't asking for it.
      if (c.near(m) && !c.channel && !/^(?:\$|[€£¥₹]|\d)/.test(w) && !/^(?:fees?|charges?|costs?)$/.test(w)) return true;
      if (inactivity() || (applyDesc() && /^cards?$/.test(w))) return true;
      if (thirdParty() && !/^(?:\$|[€£¥₹]|\d)/.test(w) && !/\b(?:you|your)\b/.test(s.slice(Math.max(0, m.index - 60), m.index))) return true;
      if (/^(?:codes?|pins?|passcodes?)$/.test(w) && !c.channel && !c.thirdCode(m) && (c.pinOk(m) || c.creditMon)) return true;
      // ("Scan the QR code to visit the settlement website": a picture to scan, not a code anyone gives.)
      if (/^codes?$/.test(w) && /\bqr\s*$/.test(s.slice(Math.max(0, m.index - 4), m.index))) return true;
      if (/^(?:account|acct|cards?)$/.test(w) && (c.descPast || c.near(m))) return true;
      if (/^(?:money|cash|funds?)$/.test(w) && c.descPast && !c.sendMoney) return true;
      if (/^(?:fees?|charges?|costs?|deposit)$/.test(w) && c.thirdFee) return true;
      // "A lawsuit about debit card and ATM disputes": what the case is about.
      if (/^cards?$/.test(w) && /^\s*(?:(?:and|or)\s+atm\s+)?(?:disputes?|transactions?|charges?|fees?|purchases?|holders?|accounts?|statements?)\b/.test(s.slice(m.index + w.length, m.index + w.length + 40)) && !c.channel && !c.sendMoney) return true;
      // "If you get a call claiming to be from the settlement and asking for money, hang up": a warning about a scam's ask.
      if (/\b(?:claiming to be|pretending to be|posing as|impersonat\w*|purporting to be)\b/.test(s) && /\b(?:hang up|do not|don't|never|ignore|delete|report|is not from|isn't from|are not from|scams?|fraud\w*)\b/.test(s) && !c.sendMoney) return true;
      // "Login ID: SGN-0045821": the notice's own login, printed on it.
      if (/^log-?ins?$/.test(w) && /^\s*(?:ids?|numbers?)\b/.test(s.slice(m.index + w.length, m.index + w.length + 12)) && !c.channel) return true;
      // "An IRA cash sweep program", "cash management accounts": a kind of account a case is about.
      if (w === "cash" && /^\s+(?:sweeps?|management|balances?|rewards?|back program|value)\b/.test(s.slice(m.index + 4, m.index + 30)) && !c.channel && !c.sendMoney) return true;
      // "You get $12.00 in cash", "a cash payment": what the reader is paid.
      if (w === "cash" && (/\$\s?[\d,.]+\s+in\s+$/.test(s.slice(Math.max(0, m.index - 16), m.index)) || /^\s+(?:payments?|awards?|option|benefits?|back)\b/.test(s.slice(m.index + 4, m.index + 20))) && G_AMT_GET_WORD.test(s) && !c.sendMoney) return true;
      // "Please cash yours promptly", "cash or deposit your check": the reader's own check.
      if (w === "cash" && /^\s+(?:or deposit\s+)?(?:yours|it|them|(?:your|the|each|any)\s+(?:(?:settlement|paper|reissued|replacement)\s+)?(?:checks?|payments?|award checks?))\b/.test(s.slice(m.index + w.length, m.index + w.length + 50)) && !c.channel) return true;
      if (/^(?:account|acct)$/.test(w) && /^\s+(?:statements?|activity|history)\b/.test(s.slice(m.index + w.length, m.index + w.length + 12))) return true;
      // A retirement, brokerage or club account the case is about ("your Merrill Edge retirement account").
      if (/^(?:account|acct)s?$/.test(w) && /\b(?:retirement|ira|roth|401\(?k\)?|403\(?b\)?|brokerage|investment|pension|savings club|rewards|loyalty|membership|pharmacy|streaming|subscription|customer)\s+$/.test(s.slice(Math.max(0, m.index - 20), m.index)) && !c.channel && !c.sendMoney) return true;
      // "Your Kroger account": an account with the company the case is about, not a bank's.
      if (/^(?:account|acct)$/.test(w) && c.brandBefore(m) && !c.channel) return true;
      if (/^(?:gift|cards?)$/.test(w) && (c.giftPast || c.giftSubject)) return true;
      if (/^(?:\$|codes?)/.test(w) && c.creditMon) return true;
      if (/^(?:identity|ssn|social security|social|licen[cs]e|passport|date of birth|dob|birthday)/.test(w) && c.near(m)) return true;
      return false;
    };
    // "The Administrator will never call you": the negation is inside what was found. "If you get a call claiming to be from
    // the settlement, hang up": a warning about such calls.
    const warnCall = /\b(?:claiming to be|pretending to be|posing as|impersonat\w*)\b|(?<!(?:don't|do not|never|not) )\bhang up\b/.test(s);
    return h => {
      const [code, m, ok] = h;
      if ((code === "calls" || code === "person") && (/\b(?:never|not|no one|nobody)\b|n't\b/.test(m[0]) || warnCall)) return false;
      return free(m.index, code, m) && !(ok && ok(c, m)) && !(h.gated && !ask());
    };
  };
  for (const [code, re, ok] of G_RISKS) {
    // (G9) A mention of money, an ID or a code, or money that waits on something, keeps the green verdict away only in a
    // sentence that asks: a description, a label, a conditional the settlement answers, a benefit table's line asks nothing.
    // (Whether it asks is read once, and only when one of these would keep the green verdict away.)
    const gated = re === GATE_NOUN || re === MONEY_COND || re === MC_READER || code === "ids" || code === "idsform" || code === "codes", n0 = hits.length;
    if (re === PAY_COND) { for (const m of payCondHits(s)) hits.push([code, m, ok]); }
    // (Read only where money and a link to it are: the reply alone ties nothing.)
    else if (re === MC_READER) { if (MC_READER_WORD.test(s) && MC_PAYOUT.test(s) && MC_LINK.test(s)) for (const m of matchesIn(MC_READER, s)) hits.push([code, m, ok]); }
    else if (re === MONEY_COND) { for (const m of moneyCondHits(s)) hits.push([code, m, ok]); }
    else {
      const on = code === "money" ? plain : s, need = needOne(re);
      if (need && !need.test(on)) continue;
      if (re === IDS_ANY) { if (!idsSeen) idsSeen = [...matchesIn(re, on)]; for (const m of idsSeen) hits.push([code, m, ok]); }
      else for (const m of matchesIn(re, on)) hits.push([code, m, ok]);
    }
    if (gated) for (let k = n0; k < hits.length; k++) hits[k].gated = true;
    // (Each hit is judged as soon as it's found, in the table's order: the first that counts is the answer, and the
    // patterns after it aren't read.)
    for (let k = n0; k < hits.length; k++) { if (!judge) judge = makeJudge(); if (judge(hits[k])) return code; }
  }
  return null;
}
// Words written to slip past a word list: "g1ft c@rd", "b1tcoin", "g i f t  c a r d", "s.s.n". Read again with the letters
// put back (1 read as "i" and as "l").
function deleet(s, one) {
  return s.replace(/💳/gu, " card ").replace(/🏦/gu, " bank ").replace(/[💰💵💲💸🤑]/gu, " money ").replace(/[📞☎📱📲]/gu, " phone ")
    .replace(/[🔑🔐]/gu, " password ").replace(/🎁/gu, " gift ").replace(/₿/gu, " bitcoin ").replace(/\b(?:[a-z][ .*_-]){2,}[a-z]\b/g, m => m.replace(/[ .*_-]/g, "")).replace(/ {2,}/g, " ")
    // The details' own short names with a digit or a symbol for a letter ("55N", "$SN", "PlN", "0TP").
    .replace(/(^|[^a-z0-9$])[s5$][s5$]n(?![a-z0-9])/g, "$1ssn").replace(/\bp[l1|!]n(s?)\b/g, "pin$1").replace(/\b[o0]tp\b/g, "otp")
    .replace(/[a-z0-9@|!]+/g, w => (/^[a-z]/.test(w) && /[0-9@|!]/.test(w) && !/\d{2}/.test(w) && /[a-z]{2}/.test(w.replace(/[0-9@|!]/g, "a"))
      ? w.replace(/0/g, "o").replace(/1/g, one).replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/@/g, "a").replace(/[|!]/g, "i") : w));
}
// "Enter the serial number, or the Claim ID": [verb, the first choice, the rest], split at the first "or" (the same as
// /^([a-z]+)\s+(.+?),?\s+or\s+(.+)$/, read in one pass instead of trying each place for the "or").
function orSplit(d) {
  const v = /^([a-z]+)(\s+)/.exec(d);
  if (!v) return null;
  // (As the pattern does: all the spaces after the verb first, then all but one when that finds nothing.)
  return orSplitFrom(d, v[1], v[1].length + v[2].length) || (v[2].length > 1 ? orSplitFrom(d, v[1], v[1].length + 1) : null);
}
function orSplitFrom(d, verb, k) {
  const rest = d.slice(k);
  // Neither choice holds a line break (the "or" between them may).
  let first = rest.length, last = -1;
  for (const m of rest.matchAll(/[\n\r\u2028\u2029]/g)) { if (first === rest.length) first = m.index; last = m.index; }
  for (const o of rest.slice(1).matchAll(/,?\s{1,40}or\s{1,40}/g)) {
    const at = 1 + o.index;
    if (at > first) break;
    let end = at + o[0].length;
    if (end === rest.length && /\s\s$/.test(o[0])) end--;
    // (A first choice of nothing but spaces is no choice.)
    if (end > last && end < rest.length) return /\S/.test(rest.slice(0, at)) ? [d, verb, rest.slice(0, at), rest.slice(end)] : null;
  }
  return null;
}
let gateAsked = "";  // the instruction the last "ask" was about, for the reason to quote
let gatePrevCue = false;  // the sentence before was "Questions?" or "Need help?"
const HELP_CUE = /^\W*(?:any |have |got |more )?(?:questions?|need (?:more )?help|need (?:more )?information|need assistance|more information|for more information|for (?:help|assistance|questions)|contact us|contact information|help|preguntas?|tiene preguntas|necesita ayuda|ayuda|mas informacion|para mas informacion)\W*$/;
// What a help line holds: who answers (the administrator), why to call (questions, more information, a paper claim form
// or notice, help), when (business hours) and how (toll-free, TTY); and nothing a scam's line wants (money, a payment,
// a detail, a code, a deadline in hours, an agent or a desk, texting).
const HELP_LINE_CUE = /\b(?:class counsel|lawyers for the class|questions?|more (?:information|info|details)|for (?:help|assistance|information|info|details)|toll[- ]free|(?:settlement|claims) administrator|the administrator|administrator(?:'s)? (?:office|line)|(?:paper|printed|mailed|hard) (?:copy|claim forms?)|claim forms? (?:by|in the) mail|copy of the (?:notice|claim form)|long[- ]form notice|tty|tdd|hearing[- ]impaired|business hours|hours of operation|monday|weekdays|\d{1,2}(?::\d\d)?\s?[ap]\.?m\b|in spanish|en espanol|spanish (?:version|notice|copy)|version in spanish|large print)\b/;
const HELP_LINE_RISK = /\b(?:file|complete|fill (?:out|in)|submit|finish) (?:your|the) claim(?: form)? (?:with|for) you\b|\b(?:walk|take) you through\b|\bover the phone\b|\b(?:have|keep|with) (?:your|the|this|that) (?:[\w'-]+ ){0,2}?(?:notice|letter|postcard|claim id|claim number|notice id|id|pin|card|details|information|documents?|records?) (?:ready|handy|with you|nearby|at hand|available|in hand|in front of you|on hand|close by)\b|\b(?:pay\w*|paid|shares?|portion|fees?|charges?|costs?|money|funds?|cash|deposits?|payments?|payouts?|awards?|checks?|refunds?|compensation|releas\w*|unlock\w*|activat\w*|redeem\w*|collect\w*|claim (?:your|the|it|them|this)|to claim|verif\w*|confirm\w*|validat\w*|authenticat\w*|identity|ssn|social security|birth|bank|account|routing|card|cvv|codes?|pins?|passwords?|login|agents?|representatives?|reps?|specialists?|officers?|desk|department|hotline|team|staff|operators?|today|tonight|tomorrow|now|immediately|asap|right away|urgent\w*|hours?\b(?!\s+of operation)|within|before|deadline|text\w*|sms|whatsapp|telegram|reply|respond|press|extension|ext|option|menu|record\w*|update|correct|fix|cure|deficien\w*|missing|flagged|hold|held|frozen|pending|denied|rejected|problem|issue|status|approv\w*|process\w*|speak (?:to|with)|talk (?:to|with)|ask for)\b|<(?:addr|rcpt)>|\$/;
// A mailing address a real notice gives for the claim form, an exclusion or an objection: the settlement's or its
// administrator's ("GoodRx Settlement, c/o A.B. Data, PO Box 173001, Milwaukee, WI 53217"), in a sentence that only
// says to mail one of those there. Anything sent there for money, a card, an ID, a code or a payment is still an
// address we can't check.
const POSTAL_TO = /\b(?:settlement|administrator|administration|claims (?:center|processing)|class action|litigation|exclusions?|objections?|c\/o|clerk of (?:the )?court|united states district court|court)\b/;
const POSTAL_WHAT = /\b(?:mail|mailed|mailing|send|sent|return|returned|write|written|address(?:ed)?|postmark\w*|deliver\w*|submit\w*|file|filed|go|goes|directed)\b/;
const POSTAL_RISK = /\b(?:pay\w*|fees?|charges?|money|funds?|cash|deposits?|payments?|payouts?|awards?|checks?|cheques?|money orders?|refunds?|compensation|releas\w*|unlock\w*|activat\w*|verif\w*|confirm\w*|identity|ssn|social security|birth|bank|account|routing|card|cards|cvv|codes?|pins?|passwords?|login|licen[cs]e|passport|photo\w*|selfie|agents?|representatives?|specialists?|officers?|desk|today|tonight|tomorrow|immediately|asap|urgent\w*|hours?|stamps|gift|tax|w-?9|1099)\b|<(?:addr|phone|rcpt)>|\$/;
// What ties a mailing address to a risk: money the reader sends, a detail, a person, a near deadline (read without what
// every paper claim form says: postage, the claim form, a postmark).
const POSTAL_TIED = /\bblank (?:signed )?checks?|\bvoid(?:ed)? checks?|\bchecks? marked void|\boriginal (?:notice|postcard|letter)\b|\b(?:return|send|mail)\w* (?:back )?(?:your |the |this )?(?:uncashed |original |settlement |expired )?(?:checks?|cheques?)\b|\b(?:pay|pays|paying|fees?|charges?|money orders?|cash|cashier'?s|gift|stamps|releas\w*|unlock\w*|activat\w*|verif\w*|identity|ssn|social security|birth|bank|routing|card|cards|cvv|codes?|pins?|passwords?|login|licen[cs]e|passport|photo\w*|selfie|agents?|representatives?|specialists?|officers?|desk|today|tonight|tomorrow|immediately|asap|urgent\w*|hours?)\b|<(?:addr|phone|rcpt)>|\$/;
const POSTAL_ROUTINE = /\b(?:claim forms?|(?:first[- ]class|sufficient|proper|adequate) postage|postage(?:[- ]paid|[- ]prepaid)?|prepaid (?:envelope|return)|presorted|permit (?:no\.?|number) ?\d*|postmark\w*|zip codes?)\b/g;
function postalOk(s) {
  // (Or a line that is only the settlement's address: "Settlement Administrator, P.O. Box 4231, Portland, OR 97208.")
  const bare = /^\W*(?:the\s+)?(?:[\w&'.,-]+\s+){0,6}?(?:settlement|administrator|administration|claims? (?:center|processing))\b[^<$]{0,120}?\b\d{5}(?:-\d{4})?\W*$/.test(s);
  return (s.match(/\bp\.?\s?o\.?\s?box\b|\bpost office box\b/g) || []).length <= 1 && POSTAL_TO.test(s) && (POSTAL_WHAT.test(s) || bare) && !POSTAL_RISK.test(s.replace(/\b(?:claim forms?|first[- ]class postage|sufficient postage|proper postage|postage)\b/g, " "));
}
function helpLine(s, prevCue) {
  if ((s.match(/<phone>/g) || []).length !== 1 || !/\b(?:call|phone|dial|contact|reach|at|toll[- ]free|line|llame|llamenos|llamar|marque)\b/.test(s)) return false;
  // (Who the help is for isn't a risk: "questions about the settlement", "information about your rights".)
  const t = s.replace(/\b(?:about|regarding|on) (?:the|this|your) (?:settlement|case|lawsuit|notice|rights|options|claim form)\b/g, " ");
  return (prevCue || HELP_LINE_CUE.test(t)) && !HELP_LINE_RISK.test(t.replace(/<phone>|<recphone>|<site>|<gov>/g, " "));
}
/* G1: an instruction the gate can't place keeps the green verdict away only where it has a risk element in it: money or
   value the reader sends, a detail given anywhere but the official claim form or site, a contact the record doesn't own
   (a reply, a text, a call or an email to the sender, a person, a chat app, an address or a number we can't place), a
   link that isn't the official site, a loss or a deadline within hours, or a payment that waits on a step other than
   filing, choosing how to be paid on the official site, cashing or depositing, or the court's process. Standard notice
   wording without one ("allow two to three weeks for delivery", "submit the missing information by January 5",
   "object to any part of the settlement", "Reply STOP to opt out", "read the Claim Form instructions carefully") reads
   as the notice it is. */
// (Each list holds whole words, and word beginnings written with a trailing "*". A step or a sentence is split once and
// looked up, so a risk pattern runs, and is compiled, only where one of its words is.)
const arWords = list => { const w = new Set(), p = new Set(); for (const x of list.split(" ")) if (x.endsWith("*")) p.add(x.slice(0, -1)); else w.add(x); return { w, p }; };
const AR_TOKEN_RE = /[a-z0-9$\u20ac\u00a3\u00a5\u20b9'-]+/g;
function arHas(toks, set) { const { w, p } = set; for (const x of toks) { if (w.has(x)) return true; for (let n = 3, e = Math.min(8, x.length); n <= e; n++) if (p.has(x.slice(0, n))) return true; } return false; }
// Money or value the reader hands over. (Cashing or depositing the reader's own check isn't.)
const AR_MONEY = /[$€£¥₹]\s?\d|\b(?:apple pay|google pay|cash ?app|western union|money orders?|cashier'?s|google play|in cash|cash (?:to|at|in)\b|blank (?:signed )?checks?|signed blank|fund (?:the|your|a|an|this|that|it|its|their|our)\b|(?:buy|purchase) (?:(?:a|an|the|some|\d+) )?(?:\$|\d|gift|prepaid|itunes|google|steam|apple|amazon|target|vanilla|razer|vouchers?|cards?|crypto|bitcoin|coins?|tokens?|money|stamps))/;
const AR_MONEY_W = arWords("pay pays paying paid prepay* remit* wire wiring wired transfer* fee fees charge charges cost costs surcharge* money zell* venmo* paypal* cashapp crypto* bitcoin btc usdt coin coins token tokens voucher* gift prepaid stamps reload* steam itunes balance owe owed owing due dues deposit* moneygram buying purchasing");
const AR_OWN_CHECK = /\b(?:cash|deposit)(?:ing|ed)?\s+(?:or\s+(?:cash|deposit)(?:ing|ed)?\s+)?(?:it|them|yours|(?:your|the|this|each|that)\s+(?:(?:settlement|paper|award|reissued|replacement|new|original)\s+)?(?:checks?|payments?))\b/g;
// A detail given somewhere: a sensitive one anywhere but the official site or claim form; any of them over a channel.
const AR_SECRET = /\b(?:social security|social insurance|tax id|date of birth|birth ?date|account numbers?|card numbers?|security code|pass code|place of birth|mother'?s maiden|photo of (?:you|your)|bank(?:ing)? (?:account|login|log-in|password|pin|card|number|details|info\w*|app|username|credentials|statement)s?|online banking|bank statements?|utility bills?|credit reports?|credit scores?|medical records?|tax returns?|(?:photo|picture|copy|image|scan|front and back|both sides) of (?:the |your |a )?(?:\w+ )?(?:check|cheque|card)s?|(?:branch|financial|payment|payout|deposit|account|card|personal|identity|login|tax|routing|wire|transfer) (?:details|info(?:rmation)?|data|particulars))\b/;
const AR_SECRET_W = arWords("ssn ssns itin routing card cards cvv cvc cvv2 expiration password passwords passcode passcodes pin pins code codes otp login logins log-in username usernames credential credentials license licenses licence passport passports dob selfie selfies id ids identification employer employer's employers employment paystub paystubs stub stubs w-2 w2 w-2s w-9 w9 1099 1099s income salary wages branch maiden birthdate");
const AR_DETAIL = /\b(?:particulars|details|information|info|data|name|address|phone number|e-?mail address|documents?|documentation|proof|photos?|pictures?|copy|copies|statements?|receipts?)\b/;
const AR_OFFICIAL = /<site>|<gov>|\b(?:official|settlement|claims?) (?:web ?site|site|portal|claim form)\b|\bclaim forms?\b|\b(?:on|at|through|via) (?:the|this) (?:web ?site|site|portal)\b|\bonline\b/;
// A contact: replying, texting, calling, writing or meeting someone; who it is decides.
const AR_CONTACT = /\b(?:contact(?!\s+(?:page|form|info\w*|details|section|link|tab|us page))|write back|get back|visit us|visit (?:our|their|the) (?:\w+ )?(?:office|branch|desk|location|center|centre)|return mail|return e-?mail|by return|drop off|in[- ]person|send (?:over|in|across|along|back|me|us)|let (?:us|me) know|tell (?:us|me)|inform (?:us|me)|fill (?:us|me) in|update (?:us|me)|keep (?:us|me) (?:posted|updated|informed)|whats app|(?:send|mail|give|submit|return|upload|show)\b(?=[^<]{0,60}\b(?:to|with|for)\s+(?:us|me|our|the sender|an? (?:agent|representative|rep|specialist|officer)|the (?:agent|representative|rep|specialist|officer|desk|team))\b))/;
const AR_CONTACT_W = arWords("call calls calling phone dial ring text texts texting sms reply replies replying respond responding revert ping holler email e-mail emailing e-mailing message messaging dm chat contacting reach fax faxing bring deliver hand forward fwd whatsapp telegram signal wechat viber messenger speak talk meet");
const AR_STRANGER = /<(?:addr|phone|rcpt|named|own|esp|counsel)>|\bthe sender\b|\b(?:us|me|our|we|agents?|representatives?|reps?|specialists?|officers?|desk|department|team|staff|processors?|handlers?|advisors?|advisers?|couriers?|callers?|investigators?|this (?:number|address|e-?mail)|the (?:sender|number|address) (?:above|below))\b/;
const AR_OWNED = /<(?:recphone|site|gov)>|\b(?:official|settlement|claims?) (?:web ?site|site|portal)\b|\b(?:the (?:settlement |claims )?administrator|class counsel|lawyers for the class|the court|the clerk|your (?:own )?(?:lawyer|attorney)|a lawyer|an attorney)\b/;
// Keeping it secret ("Keep this confidential; do not discuss your award with your bank"): how a scam keeps the reader
// from asking anyone.
const AR_SECRECY = /\b(?:keep (?:this|it|the (?:\w+ )?(?:award|payment|notice|message|offer)) (?:confidential|secret|private|quiet|to yourself|between us)|(?:do not|don't|dont|never) (?:discuss|tell|mention|share|talk about|disclose) (?:this|it|your (?:\w+ )?(?:award|payment|claim|check|refund|winnings)|the (?:\w+ )?(?:award|payment|offer)|anything)(?: \w+){0,3} (?:with|to) (?:anyone|anybody|your bank|the bank|family|friends|others|a lawyer|your lawyer|the court)|(?:do not|don't) tell anyone)\b/;
// A site that isn't said to be the official one ("Visit our partner site to finish", "Log in to the secure payment portal").
const AR_OTHER_SITE = /\b(?:visit|go to|open|log ?in(?: to)?|sign ?in(?: to)?|click|tap|use|access|follow)\s+(?:(?:our|my|a|the|this)\s+)?(?:partner|secure|verification|payment|payout|release|third[- ]party|external|another|new|different|separate|private|member|claimant|personal|dedicated)\s+(?:site|website|web site|portal|page|link|app|platform|dashboard)\b|\b(?:visit|go to|open|log ?in(?: to)?|sign ?in(?: to)?)\s+our\s+(?:site|website|web site|portal|page|app|platform)\b/;
// The standard text-message keywords ("Reply STOP to opt out", "Text HELP for help").
const AR_SMS_KEYWORD = /^\W*(?:reply|text|send|respond)(?:\s+with)?\s+["'“]?(?:stop|unsubscribe|end|cancel|quit|help|info|stopall)["'”]?(?:\s+(?:to\s+(?:opt[- ]?out|unsubscribe|stop|end|cancel|quit)(?:\s+(?:of\s+|receiving\s+)?(?:these\s+|text\s+|sms\s+|all\s+|future\s+)*(?:messages|texts|reminders|alerts|notifications|updates))?|for\s+(?:help|more information|info)))?(?:\s*[,;]?\s*(?:and\s+|or\s+)?["'“]?(?:help|info)["'”]?\s+for\s+(?:help|info|more information))?\s*$/;
// A loss or a deadline within hours, or now.
const AR_URGENT = /\b(?:right away|at once|right now|within (?:\d+|one|two|three|twenty-four|forty-eight|seventy-two) (?:hours?|hrs?|minutes?|mins?)|within (?:[1-3]|one|two|three) (?:business )?days?|in (?:\d+|one|two|three) (?:hours?|hrs?|minutes?|mins?)|this week(?:end)?|by (?:midnight|end of (?:the )?day|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|before (?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|midnight)|(?:act|call|reply|respond|pay|send|verify|confirm|text|click|tap|update) now|now or never|last chance|final (?:notice|warning|attempt)|before (?:it|they|this|the (?:offer|claim|award|payment|link|code|window))\s+(?:expires?|ends?|closes?|runs out|is gone))\b/;
const AR_URGENT_W = arWords("today tonight tomorrow immediately asap");
// The reader's payment waiting on a step: "to receive your payment", "to release your funds", "before we can pay you".
const AR_PAYSTEP = /\bto (?:receive|get|claim|collect|release|unlock|activate|redeem|speed up|expedite|secure|keep|finali[sz]e|process)\s+(?:your\s+|the\s+|my\s+)?(?:\$[\d,.]+\s+)?(?:payments?|payouts?|money|funds|checks?|cash|awards?|refunds?|compensation|deposits?|shares?|portion|benefits?|reimbursements?|settlement)\b|\bbefore (?:we|they|the administrator) (?:can |will )?(?:pay|release|send|mail|issue|deposit)\b|\b(?:get|be|getting) paid\b/;
// Something to install, a link or a file the message doesn't show, a prompt to approve, a search that lands wherever an ad
// leads ("Add our assistant to your Chrome browser", "Press and hold the image below, then choose Open", "Complete your claim
// at goodrx-claims.pdf", "Tap Approve when you see it", "Search online for Kroger Claims Center").
const AR_HIDDEN_STEP = /\b(?:add|install|download|enable|allow)\b[^.<]{0,40}\b(?:to (?:your|the) (?:\w+ )?(?:browser|phone|computer|device|laptop)|extension|plug-?in|add-?on|assistant|software|program|app)\b|\b(?:press|tap|click|hold|long-press|open|choose open)\b[^.<]{0,30}\b(?:image|picture|photo|button|link|attachment|icon|banner|file)\b|\bchoose open\b|\b(?:at|on|from|via|in|open)\s+[a-z0-9-]+\.(?:pdf|docx?|xlsx?|zip|html?|exe|apk|dmg|msi|js|svg)\b|\b(?:tap|press|click|hit|select|choose)\s+["“']?(?:approve|accept|allow|yes|confirm|authori[sz]e)\b|\b(?:search|google|bing|look up)\b(?:\s+(?:online|the web|for))*\s+(?:\w+\s+){0,3}?(?:claims?|settlement|payout|refund|payment|support|help)\s+(?:cent(?:er|re)|desk|office|page|site|portal|line|number|team)\b/;
// Details handed to someone by name ("Have your prescription history ready for Mark", "read it to Mark"): a person the
// record doesn't name. (Not a purpose, "read it to understand your rights", nor the reader's own lawyer.)
const AR_GIVE_TO = /\b(?:read|tell|give|hand|show|recite|repeat|say)\s+(?:(?:it|them|this|that|these|those)\s+|(?:the|your)\s+\w+\s+)?(?:back\s+|out\s+)?(?:to|for)\s+(?!(?:the|your|a|an|this|that|our|us|me|understand|learn|know|see|find|make|decide|determine|help|be|get|ensure|avoid|protect|keep|check|verify|confirm|file|claim|receive|qualify|apply|object|exclude|appear|attend|request|update|correct|cure|complete|finish|submit|review|print|save|use|yourself|anyone|someone|anybody|everyone|free|more|details|information|questions)\b)[a-z]+\b|\bready for\s+(?!(?:the|your|a|an|this|that|when|filing|you|use|review|submission|later|mailing|upload|claim|claims|it|them|yourself|our|us)\b)[a-z]+\b/;
// A caller or a visitor the message announces ("When we phone you, please confirm the details printed at the top").
const AR_CALLER = /\bwhen (?:we|they|our \w+|the \w+|someone|an? \w+|he|she) (?:call|calls|phone|phones|text|texts|reach|reaches|visit|visits|contact|contacts) you\b|\bonce (?:once )?you (?:have )?(?:repl\w+|respond\w*|confirm\w*|verif\w*|called|texted)\b[^.]{0,40}\b(?:we|they)\s+(?:will\s+|'ll\s+|can\s+)?(?:release|send|pay|issue|deposit|transfer|unlock|process|mail)\b/;
// "... and Mark will release it", "then we'll send your check": the payment follows the step the sentence asks for.
const AR_THEN_PAY = /\b(?:and|then|so)\s+(?:[a-z']+\s+){0,3}?(?:will|'ll|can|shall|would)\s+(?:then\s+|immediately\s+|promptly\s+)?(?:release|send|issue|pay|deposit|transfer|unlock|process|mail|wire|approve)\s+(?:it|them|your|the|you)\b/;
// Steps a payment may wait on: filing, choosing how to be paid on the official site, cashing or depositing, the court.
const AR_PAYSTEP_OK = /^(?:file|submit|complete|finish|fill|sign|visit|go to|log in|sign in|choose|select|pick|elect|update|cash|deposit|keep|read|review|check)\b/;
// A payment or a claim waiting on the reader: "until you update your details", "pending your signature", "for your OK",
// "pending review of your details", "as soon as you confirm". (On the official site, it's how a claim is fixed.)
const STATUS_WAITS = /\b(?:until|til|till|'til|unless|as soon as|once|after|when|pending|awaiting|waiting (?:for|on)|upon|subject to|depends? on|hinges? on|contingent on)\s+(?:(?:a |the )?(?:review|verification|confirmation|check) of\s+)?(?:you|your)\b|\bfor your (?:ok|okay|approval|go-ahead|signature|confirmation|reply|response)\b/;
// The reader paying, owing or sending value, said any way: an instruction to pay or send, the reader (or the class) as
// payer, what's owed or due, a fee only scams charge, a way to pay a scam takes, or money that waits on a payment.
const MR_PAY_VERB = /(?:^|[,;:(]\s*|\b(?:please|kindly|just|then|now|first|simply|also|and|or|you|claimants?|members?|recipients?|must|should|need to|needs to|have to|has to|will need to|to|can|may|could)\s+)(?:pay|send|remit|wire|transfer|buy|purchase|load|cover|settle|clear|prepay|enclose|include|attach|forward|bring|front|contribute|donate|tip|deposit|mail)\b(?!\s+(?:you|it to you|them to you|your (?:check|payment|award|share|refund)))/;
const MR_OWED = /\b(?:owe|owes|owed|owing|payable|billed|invoiced|outstanding|unpaid|overdue|arrears|past due|balance|(?:amount|payment|fee|deposit|charge|cost)s? (?:is |are )?(?:due|required|needed|necessary|mandatory)|due (?:now|today|immediately|before|upon|from you|by you)|(?:charged|collected|deducted|taken|withheld) (?:to|from) (?:you|your (?:card|account|bank))|responsib\w+ for (?:the |any |a )?(?:\$|fees?|costs?|charges?)|(?:fees?|charges?|costs?) (?:apply|applies|is charged|are charged)|(?:release|payment|payout|award|check|refund|funds?|claim|transfer)s? (?:requires?|needs?|depends on|is contingent on|is conditional on))\b/;
const MR_SCAM_FEE = /\b(?:release|activation|unlock(?:ing)?|clearance|processing|handling|courier|expedit\w*|priority|verification|transfer|escrow|bond|insurance|customs|tax(?:es)?|redemption|registration|filing|shipping|postage|delivery|admin(?:istrative|istration)?|service|reinstatement|reissue)\s+(?:fees?|charges?|costs?|amounts?|payments?|deposits?|taxes)\b|\b(?:fees?|charges?|costs?|surcharges?|deposits?)\s*(?:of|:|=|-|is|are)?\s*\(?\s*[$€£]\s?\d/;
const MR_ROUTE = /\b(?:gift ?cards?|itunes|google play|steam|vanilla|prepaid cards?|reload\w*|money ?paks?|vouchers?|crypto\w*|bitcoin|btc|usdt|ethereum|coinbase|wallets?|zelle|venmo|cash ?app|paypal|apple pay|google pay|western union|moneygram|money orders?|cashier'?s checks?|wire transfers?|stamps)\b/;
const MR_WAIT = /\b(?:before|until|unless|once|after|upon|pending|in exchange for|in return for)\s+(?:(?:the|your|a|an|this|our)\s+)?(?:\$[\d,.]+\s+)?(?:\w+\s+)?(?:fee|charge|deposit|payment from you|cost|balance|amount due)\b|\bto (?:release|unlock|activate|expedite|speed up|redeem)\b/;
// A money word (no amount, no credential): what the G1 risk test decides for.
const MONEY_WORD = /^(?:fees?|charges?|costs?|money|cash|funds?|payments?|deposits?|expenses?|prices?|sums?)$/;
const PAYOUT_AMT = /\b(?:your|the|this|enclosed|a|each)\s+(?:(?:settlement|cash|claim|final|replacement|reissued|award|refund|electronic|digital|new)\s+)*(?:check|cheque|payment|award|refund|payout|share|distribution|deposit)\s+(?:is\s+|was\s+)?(?:for|of|in the amount of|totaling|totalling|amounting to)\s+\$/;
const MR_TOK = arWords("pay pays paying paid send sending remit* wire* transfer* buy* purchas* load cover* settle* clear* prepay* enclos* includ* attach* forward* bring front* contribut* donat* tip deposit* mail* owe owes owed owing payable billed invoiced outstanding unpaid overdue arrears past balance due required needed necessary mandatory charged collected deducted taken withheld responsib* apply applies requires require needs need depends contingent conditional release activation unlock* clearance processing handling courier expedit* priority verification escrow bond insurance customs tax taxes redemption registration filing shipping postage delivery admin administrative administration service reinstatement reissue gift giftcard* itunes google steam vanilla prepaid reload* money* voucher* crypto* bitcoin btc usdt ethereum coinbase wallet* zelle venmo cashapp cash paypal apple western moneygram cashier* stamps before until unless once after upon pending exchange return unlock activate expedite speed redeem $ fee fees charge charges cost costs surcharge* deposit");
function moneyRisk(s0) {
  // ("You may be owed money", "class members are owed": what the reader is owed, not what the reader owes.)
  const s = /\bowed\b/.test(s0) ? s0.replace(/\b(?:you|class members?|claimants?|members|consumers|customers)\s+(?:may |might |could |are |were |will )?(?:be |still )?owed\b/g, " ") : s0;
  if (!arHas(s.length < 4000 ? s.match(AR_TOKEN_RE) || [] : [s], MR_TOK) && !/[$€£]\s?\d/.test(s)) return false;
  const t = s.replace(AR_OWN_CHECK, " ");
  return G_READER_PAYS.test(t) || MR_PAY_VERB.test(t) || MR_OWED.test(t) || MR_SCAM_FEE.test(t) || MR_ROUTE.test(t) || MR_WAIT.test(t);
}
const AR_TOK = {
  money: arWords("$ blank zell* venmo* paypal* cashapp* pay pays paying paid prepay* remit* wire wiring wired transfer* fee fees charge charges cost costs surcharge* money fund buy buying purchas* gift voucher* crypto* bitcoin btc usdt coin coins token tokens zelle venmo paypal cash cashapp app western moneygram order orders cashier* prepaid stamps reload* steam itunes play balance owe owed owing due dues deposit*"),
  secret: arWords("check checks cheque branch bank* financial payment payout deposit account* card* personal identity login log-in log tax routing wire transfer employ* paystub* stub* w-2 w2 w-9 w9 1099 income salary wages statement* utility utilities bill* credit medical maiden birth* place ssn* social insurance itin cvv* cvc* security expir* password* passcode* pass pin pins code codes otp username* user credential* license* licence* passport* dob selfie* photo* picture* id ids identification mother*"),
  contact: arWords("call* phone* dial* ring text* sms repl* respond* revert* ping* holler furnish* particulars let tell inform* fill update* keep e-mail* email* mail message* dm chat* contact* reach* write get speak* talk* meet* visit forward* fwd whats* telegram signal wechat viber messenger fax* send* bring deliver* drop hand give submit* return* upload* show"),
  urgent: arWords("today tonight tomorrow immediately asap right once now within hours hour hrs minutes mins days day week weekend midnight end monday tuesday wednesday thursday friday saturday sunday before last final expire* ends closes runs gone"),
  paystep: arWords("receive get claim collect release unlock activate redeem speed expedite secure keep finalize finalise process before paid"),
  secrecy: arWords("confidential secret private quiet yourself discuss* tell mention* share disclose* talk"),
  hidden: arWords("add install* download* enable* allow press* tap* click* hold* long-press open* choose hit select* search* google bing look"),
  hiddenOn: arWords("image* picture* photo* button* link* attachment* icon* banner* file* approve* accept* allow yes confirm* authori* browser* phone* computer* device* laptop* extension* plug-in* plugin* add-on* addon* assistant* software* program* app open claim claims settlement payout refund payment support help"),
  hiddenExt: arWords("pdf doc docx xls xlsx zip htm html exe apk dmg msi js svg"),
  giveto: arWords("read tell give hand show recite repeat say ready"),
  later: arWords("release* send* issue* pay* deposit* transfer* unlock* process* mail* wire* approve* call* phone* text* reach* visit* contact*"),
  site: arWords("partner secure verification payment payout release third third-party external another new different separate private member claimant personal dedicated our")
};
// (G8) The reader's account on the claim site ("sign in to the settlement website and respond in your account"): not a
// bank account, where the sentence names the site or signing in.
const CLAIM_ACCT = /\b(?:in|into|to|on|through|from|under) your (?:claim |online |settlement |user )?account\b/;
const SITE_CTX = /<site>|\b(?:settlement|official|claims?) (?:web ?site|website|portal)\b/;
const claimAcct = t => (t.includes("account") && SITE_CTX.test(t) && CLAIM_ACCT.test(t) ? t.replace(new RegExp(CLAIM_ACCT.source, "g"), m => " ".repeat(m.length)) : t);
// (G8) Where a step goes: the official site (its address, "online", the settlement website, the claim form, the portal),
// or somewhere else (an address or a number we can't place, a reply, a call or a text, a person, an app, the mail).
const AR_ON_SITE = /<site>|<gov>|\bonline\b|\b(?:web ?site|website|portal|claim forms?)\b/;
// (Read as words, then as a few phrases only where a word they need is: most steps on the official site hold none.)
const AR_OFF_W = arWords("reply replies replying text texting texts sms call calling phone dial agent agents representative representatives specialist specialists officer officers desk whatsapp telegram signal chat app apps download install attachment attached wire moneygram crypto* bitcoin password passwords e-mailed emailed");
const AR_OFF_PHRASE = /\b(?:our|their|a|an|another|partner|third-party|external|separate|payment|payout|transfer|release|verification|banking)\s+(?:[\w-]+\s+)?(?:portal|web ?site|website)\b|\b(?:log ?in(?:to)?|sign ?in(?:to)?) (?:to )?your bank\b|\bonline banking\b|\bbank (?:login|password|credentials)\b|\b(?:support|our|claims?|payment|payout) (?:team|staff)\b|\bby e-?mail\b|\be-?mail (?:your|the|this|a|an|it|them|us|me|to|at)\b|\bin person\b|\bour office\b|\bwestern union\b|\bgift ?cards?\b|\bcash ?app\b/;
const arOffSite = (d, toks) => /<(?:addr|phone|rcpt|named|own|esp|counsel)>/.test(d) || arHas(toks, AR_OFF_W) ||
  (AR_OFF_HINTS.some(x => d.includes(x)) && AR_OFF_PHRASE.test(d));
const AR_SITE_FIRST = /^\W*(?:(?:to [a-z ]{2,30},\s*)?(?:please\s+)?(?:visit|go to|log ?in (?:at|to)|sign ?in (?:at|to)|open|access)\s+(?:the official (?:settlement )?(?:web ?site|website),?\s*)?<site>)/;
const AR_OFF_HINTS = ["portal", "website", "web site", "bank", "team", "staff", "mail", "person", "office", "western", "gift", "cash"];
// Paying, as against choosing how to be paid ("choose PayPal, Venmo, Zelle or a check", "make your payment election").
const AR_PAYING = /\b(?:pay|pays|paying|buy|buying|purchase|load|remit|fees?|charges?|costs?|owe|owed|send (?:us|the|a|\$)|deposit (?:of|\$))\b|\b(?:send|wire|transfer|deposit|load|cover|give|bring|complete|finish|clear|settle|make)\b[^.]{0,24}[$€£]\s?\d|[$€£]\s?[\d,.]+\s+(?:\w+\s+)?(?:steps?|holds?|authori[sz]ations?|deposits?|transfers?)\b/;
const AR_PAYOUT_CHOICE = /\b(?:choose|chose|select|pick|elect|election|preference|prefer|receive|get paid|be paid|payment (?:methods?|options?|types?|choices?)|how (?:you )?(?:want|would like|'d like) to (?:be paid|receive|get))\b/;
// The notice's own login, printed on it: never a secret to keep from the official site.
const AR_NOTICE_HINT = /\b(?:claim|notice|unique|member|claimant|confirmation|log-?in|loginid|reference|tracking|pins?|passcodes?)\b/;
const AR_NOTICE_ID = /\b(?:claim|notice|unique|class member|member|claimant|confirmation|log-?in|reference|tracking)\s*(?:id|ids|numbers?|no\.?|#|codes?)\b(?:\s*(?:and|&|or|\/)\s*(?:your\s+|the\s+)?(?:pins?|passcodes?|confirmation codes?))?|\b(?:pins?|passcodes?)\b(?=[^.;]{0,40}\b(?:printed|shown|listed|on (?:your|the|this) (?:notice|postcard|letter|e-?mail)))|\bloginid\b/g;
// What some of the patterns askRisk reads need: a modal before "release", "send" or "pay"; a keyword a text service answers
// to; "keep" with "confidential" and the like, or "don't tell".
const AR_MODAL = /\b(?:will|can|shall|would)\b|'ll\b/;
const AR_SMS_WORD = /\b(?:stop|unsubscribe|end|cancel|quit|help|info|stopall)\b/;
const AR_SECRECY_MAY = /\bkeep\b[^.]{0,40}\b(?:confidential|secret|private|quiet|yourself|between us)\b|\b(?:do not|don't|dont|never) (?:discuss|tell|mention|share|talk|disclose)\b/;
// A paper form isn't where a PIN, a password or a card goes: "mail your claim form with your PIN written on it", "mail your
// claim form and original card". (The notice's own Claim ID and PIN on the online form are the claim login.)
const AR_PAPER = /\b(?:mail|mails|mailed|mailing|postage|envelope|enclose|enclosed|enclosing|certified|first-class|paper (?:claim )?forms?|printed forms?|by post)\b/;
const AR_ONLINE_FORM = /<site>|<gov>|\bonline\b|\b(?:web ?site|portal)\b/;
const AR_LOGIN_PIN = /\b(?:claim|notice|unique|class member|member|claimant|confirmation|log-?in)\s*(?:id|number)\s*(?:and|&|or|\/)\s*(?:your\s+|the\s+)?(?:pin|passcode)\b|\b(?:pin|passcode)s?\b[^.;]{0,40}\b(?:from|on|printed on|shown on|in) (?:your|the) (?:notice|postcard|letter)\b/g;
const AR_PAPER_SECRET = /\b(?:pins?|passwords?|passcodes?|cvv2?|cvc|security codes?|card numbers?|expiration(?: dates?)?|3-digit code|log-?ins?|usernames?|credentials?|online banking)\b|\b(?:debit|credit|bank|atm|gift|prepaid|social security|ssn|benefits?|ebt|payment|visa|mastercard)\s+cards?\b|\b(?:original|physical|actual|old|plastic)\s+(?:[\w-]+\s+)?cards?\b|\bcard'?s (?:pin|number|code)\b/;
function askRisk(d0, s) {
  // A link or a number we can't place, and anyone the reader is to deal with that the record doesn't own.
  if (/<(?:addr|phone|rcpt|named|own|esp|counsel)>/.test(d0) || /https?:\/\/|\bwww\.|[a-z0-9-]\.(?:com|org|net|info|us|co|io|biz|top|xyz|site|online)\b/.test(d0)) return true;
  const toks = d0.match(AR_TOKEN_RE) || [], sToks = s.length < 2000 ? s.match(AR_TOKEN_RE) || [] : toks;
  const has = { money: arHas(toks, AR_TOK.money) || /[$€£¥₹]\s?\d/.test(d0), secret: arHas(toks, AR_TOK.secret), contact: arHas(toks, AR_TOK.contact), urgent: arHas(toks, AR_TOK.urgent), paystep: arHas(toks, AR_TOK.paystep), site: arHas(toks, AR_TOK.site) };
  const secrecy = arHas(sToks, AR_TOK.secrecy);
  // (Each pattern below is read only where the words it needs are: most notices' steps hold none of them.)
  if (((arHas(toks, AR_TOK.hidden) && arHas(toks, AR_TOK.hiddenOn)) || arHas(toks, AR_TOK.hiddenExt)) && AR_HIDDEN_STEP.test(d0)) return true;
  if (arHas(toks, AR_TOK.giveto) && AR_GIVE_TO.test(d0)) return true;
  if (arHas(sToks, AR_TOK.later) && ((AR_MODAL.test(s) && AR_THEN_PAY.test(s)) || ((s.includes("when ") || s.includes("once ")) && AR_CALLER.test(s)))) return true;
  if (MC_PAYOUT.test(s) && STATUS_WAITS.test(s) && !AR_OFFICIAL.test(s)) return true;
  // ("You will receive a Venmo request for $1 to verify your account; approve it.")
  if (/\b(?:venmo|zelle|paypal|cash ?app|apple pay|google pay|payment|money|transfer|debit)\s+requests?\b/.test(s) && /\b(?:approve|accept|allow|pay|confirm|authori[sz]e|complete)\b/.test(d0)) return true;
  if (!has.money && !has.secret && !has.contact && !has.urgent && !has.paystep && !has.site && !secrecy) return false;
  if (has.contact && ((AR_SMS_WORD.test(d0) && AR_SMS_KEYWORD.test(d0)) || /^\W*(?:message|msg)s?\s*(?:&|and)\s*data rates\b/.test(d0))) return false;
  // (A QR code and the phone or camera that scans it are neither a code nor a call.)
  const d = d0.replace(AR_OWN_CHECK, " ").replace(/\b(?:the |this |a )?qr codes?\b/g, " qr ").replace(/\b(?:with|on|using) (?:your|a) (?:smart ?|mobile |cell )?phone(?:'s)?(?: camera)?\b|\b(?:your |a )?phone'?s camera\b/g, " ");
  if (secrecy && (AR_SECRECY_MAY.test(d) || AR_SECRECY_MAY.test(s)) && (AR_SECRECY.test(d) || AR_SECRECY.test(s)) &&
    !/\b(?:enter|type|input|use)\s+(?:it|them|the code|this code|that code)\b|\b(?:codes?|passcodes?|pins?|passwords?)\b/.test(s)) return true;
  if (has.site && AR_OTHER_SITE.test(d)) return true;
  const dToks = d === d0 ? toks : d.match(AR_TOKEN_RE) || [];
  // (G8) A step whose place is the official site ("log in at <site> with your Claim ID and PIN to choose PayPal, Venmo or a
  // check", "respond on the official website", "upload it through the secure portal") and that goes nowhere else only
  // advises, unless it has the reader pay or threatens a loss within hours.
  // (Not a paper form that goes by mail: "mail your claim form with your PIN written on it".)
  let offSite0;
  const offSite = () => (offSite0 !== undefined ? offSite0 : (offSite0 = arOffSite(d, dToks)));
  // ("If you have questions, call the Settlement" with "Administrator" on a line of its own: the administrator.)
  if (/^\W*(?:call|contact|write to|e-?mail|phone)\s+(?:the\s+)?(?:settlement|claims?)(?:\s+(?:administrator|office))?\s*$/.test(d)) return false;
  // (G9) "Use the QR code on this notice to reach ...": a QR code to the site, with nothing to pay or give, only advises.
  if (/\bqr\b/.test(d) && !has.money && !(has.secret && arHas(dToks, AR_SECRET_W)) && !offSite()) return false;
  // (G9) "Visit <site>, click Submit a Claim, and enter the Notice ID and PIN printed in this email": a later step of a
  // sentence that starts on the official site, with no place of its own, is a step there.
  if (AR_SITE_FIRST.test(s) && !/<|https?:|www\.|@/.test(d) && !offSite() && !arOffSite(s, sToks) && !(has.money && AR_PAYING.test(d))) return false;
  if ((AR_ON_SITE.test(d) || (CLAIM_ACCT.test(d) && SITE_CTX.test(s))) && !offSite() && !(has.secret && AR_PAPER.test(s) && !AR_ONLINE_FORM.test(s))) return (has.money && AR_PAYING.test(d) && !AR_PAYOUT_CHOICE.test(d) && (arHas(dToks, AR_MONEY_W) || AR_MONEY.test(d))) ||
    (has.urgent && (arHas(dToks, AR_URGENT_W) || AR_URGENT.test(d)));
  if (has.money && (arHas(dToks, AR_MONEY_W) || AR_MONEY.test(d)) && !(AR_PAYOUT_CHOICE.test(d) && !AR_PAYING.test(d))) return true;
  const official = (has.secret || has.paystep) && (AR_OFFICIAL.test(d) || AR_OFFICIAL.test(s)) &&
    !(has.secret && AR_PAPER.test(s) && !AR_ONLINE_FORM.test(s) && AR_PAPER_SECRET.test(d.replace(AR_LOGIN_PIN, " ")));
  const contact = has.contact && (arHas(dToks, AR_CONTACT_W) || AR_CONTACT.test(d));
  // (The notice's own Claim ID, Notice ID or PIN is no secret: "use the Notice ID printed below the QR code".)
  const dS = has.secret && AR_NOTICE_HINT.test(d) && !offSite() && !AR_OTHER_SITE.test(d) && !/\bto (?:confirm|verify|validate|release|receive|get|claim|unlock|activate|process|collect)\b|\bpay\w*|\bfunds?\b/.test(d + " " + s) ? d.replace(AR_NOTICE_ID, " notice ") : d, sToksS = dS === d ? dToks : dS.match(AR_TOKEN_RE) || [];
  if (has.secret && (arHas(sToksS, AR_SECRET_W) || AR_SECRET.test(dS)) && !(official && !contact)) return true;
  if (contact && (AR_STRANGER.test(d) || !AR_OWNED.test(d + " " + s) || /\b(?:reply|replies|replying|respond|responding|revert|write back|text (?:back|us|me)|by return)\b/.test(d)) && !/^\W*(?:visit|go to|log in|sign in)\b(?!\s+(?:us|me|our|with)\b)/.test(d)) return true;
  if (contact && AR_DETAIL.test(d) && !AR_OWNED.test(d)) return true;
  if (has.urgent && (arHas(dToks, AR_URGENT_W) || AR_URGENT.test(d)) && !/\byour (?:own )?(?:lawyer|attorney)\b/.test(d)) return true;
  if (has.paystep && AR_PAYSTEP.test(d) && !AR_PAYSTEP_OK.test(d.replace(G_FILLER, "")) && !official) return true;
  return false;
}
function gateSentence(s, ctx) {
  // Letters left that aren't English ones once look-alikes are read (another alphabet, or letters mixed into a word): the
  // gate can't read what it asks, so it never passes.
  if (OTHER_LETTER.test(s)) {
    let latin = 0, other = 0;
    for (const m of s.matchAll(LETTER_RUN)) {
      const n = (m[0].match(/[a-z]/g) || []).length;
      if (n && n < m[0].length) return ["unreadable"];
      if (n) latin += n; else other += m[0].length;
    }
    if (other >= 4 && other * 10 >= (latin + other) * 3) return ["unreadable"];
  }
  if (!/[a-z0-9$€£¥₹]/.test(s)) return [];
  // A Spanish notice's own sentence (spanishOk): nothing in it asks for anything.
  if (ES_HINT.test(s) && spanishOk(s, true)) return [];
  // (G8) A sentence mostly in Spanish is read in Spanish for what scams use (foreignSentence): never as English steps.
  if (ES_HINT.test(s) && esLike(s.replace(/<[a-z]+>/g, " ").split(/[^a-z']+/).filter(x => x.length > 1))) return [];
  // (An English label before one: "GoodRx Settlement (4:23-cv-00501-AMO): Si tiene preguntas, llame al ...". The label is
  // read as the rest of the gate reads English.)
  if (ES_HINT.test(s) && s.indexOf(": ") > 0 && s.indexOf(": ") < 120 && spanishOk(s.slice(s.indexOf(": ") + 2), true)) s = s.slice(0, s.indexOf(": ") + 1);
  // What scams use comes first, whatever else the sentence holds: "Bring two forms of ID and $40 in cash" is about the
  // cash and the ID, not only a step the checker can't place.
  // So it's read first, and the sentence can give more than one finding (gateFails takes a list).
  const out = [];
  let risk = gateRisk(s, ctx);
  // (Read again with the letters put back, "1" as "i" and then as "l"; when nothing changes, nothing more is read.)
  for (const one of ["i", "l"]) {
    if (risk) break;
    const d = deleet(s, one);
    if (d === s) break;
    risk = gateRisk(d, ctx);
  }
  if (risk) out.push(risk);
  // A help line, as real notices list the administrator's ("Questions? Call the Settlement Administrator toll-free at
  // 1-855-200-4000", "For more information, call 1-888-555-0123"): a number given for questions that asks nothing is read
  // as the record's own. One that asks the reader to call to pay, confirm, verify or give anything is still a number we
  // can't check.
  if (s.includes("<phone>") && helpLine(s, gatePrevCue)) s = s.replace(/<phone>/g, "<recphone>");
  // Any other number we can't check only advises ("phone"), unless the sentence ties it to money, the claim or a detail
  // ("Call ... to release your payment"): a callback's pretext. The rest of the sentence is read as usual, with the number
  // read as a help line, so "Call ... and give your SSN" is still read for the SSN.
  if (s.includes("<phone>")) {
    if ((callMoney(s) || helpRisk(s) || CLAIM_TIE.test(s)) && !callAltSite(s)) return out.concat("callmoney");
    out.push("phone"); s = s.replace(/<phone>/g, "<recphone>");
  }
  // A mailing address we can't check only advises too ("address"), unless the sentence ties it to money, a detail, a
  // person or a near deadline ("Mail your Social Security card to ...", "Send a $20 money order to P.O. Box ...").
  if (G_POSTAL.test(s)) return postalOk(s) ? out : out.concat(POSTAL_TIED.test(s.replace(POSTAL_ROUTINE, " ").replace(AR_NOTICE_ID, " ")) ? "postal" : "address");
  // A caption ("High 5 Casino settlement (Washington), Case No. 3:18-cv-05275"): no instruction.
  if (/^[^,;:<$]{0,80}\b(?:settlement|litigation|lawsuit|class action)\b[^;:<$]{0,40}?,?\s*case (?:number|no)\.?\s*[\w:.-]+\.?$/.test(s.trim())) return out;
  // A claim form's field with its blank ("Purchase date: ______"): the "blank" check above reads it; it's no instruction.
  if (/^[^:<$]{1,40}:\s*(?:_{3,}|\.{6,}|…{2,}|\[\s*_*\s*\])[\s_]*$/.test(s.trim())) return out;
  const { state } = readSentence(s);
  for (const cl of gateClauses(s)) {
    // "You will receive an email or text with ...": "text" is a noun there.
    if (cl.at > 0 && /\b(?:an?|the|one)\s+(?:e-?mail|letter|notice|call|message|postcard|text)\s+or\s*$/.test(s.slice(0, cl.at)) && /^\s*(?:text|call|e-?mail|letter|message)\b/.test(cl.text)) continue;
    // "Why not call us back?", "Would you mind replying?": the "not" asks, it doesn't warn.
    const asks = /^(?:why (?:not|don't you)|how about|what about|(?:do|would) you mind)\b/.test(cl.text.trim().replace(G_FILLER, ""));
    for (const d of directivesIn(cl.text)) {
      const at = cl.at + Math.max(0, cl.text.indexOf(d.slice(0, 12)));
      if (!gateAllowed(d, ctx) && askRisk(d, s) && (asks || (state(at) !== "negated" && !warnedAt(s, at)))) { gateAsked = d; return out.concat("ask"); }
    }
  }
  return out;
}
// Lines a PDF or a photo broke inside a sentence ("please see the" / "Settlement Agreement") are read together.
const G_OPEN_END = /(?:[,(-]|\b(?:a|an|the|your|my|our|their|its|of|for|to|and|or|nor|from|by|with|into|onto|than|if|because|via|per|including|between|at|on|in|please|see|visit))$/;
const GLOBALS = new WeakMap();
const globalOf = re => { if (re.global) return re; let g = GLOBALS.get(re); if (!g) { g = new RegExp(re.source, re.flags + "g"); GLOBALS.set(re, g); } return g; };
// The kinds of finding (see GATE_SAY) in the gate's text, each once, in order. own: the record's own text read the same way.
function gateFails(text, own, ctx) {
  const out = [], sents = [];
  sentencesOf(text).slice(0, MAX_SENTENCES).forEach(x => {
    const last = sents.length ? sents[sents.length - 1].trimEnd() : "";
    // (A line that ends with an address ends its sentence: the next line is a sentence of its own.)
    if (last && !/[.!?:;]["')\]]*$/.test(last) && !/<[a-z]+>$/.test(last) && G_OPEN_END.test(last) && last.length < 2000) sents[sents.length - 1] = last + " " + x.trim();
    else sents.push(x);
  });
  const memo = new Map();
  let prev = "";
  for (const whole of sents) {
    const split = ownSplit(own, whole), cue = HELP_CUE.test(prev);
    prev = whole;
    if (split && !split.label) continue;
    const t = split ? split.label : whole, key = (cue ? "?" : "") + t;
    if (!memo.has(key)) { gateAsked = ""; gatePrevCue = cue; const codes = gateSentence(t, ctx); gatePrevCue = false; memo.set(key, [codes, gateAsked]); }
    const [codes, what] = memo.get(key);
    for (const code of codes) if (!out.includes(code)) { out.push(code); if (code === "ask") out.ask = what; }
  }
  return out;
}
// For tests: every place a cheap test stands in front of a pattern, checked on the given texts (each read as sentences,
// as the checker reads them). Returns the misses: a pattern that matches where its needs, the combined test or the
// first-characters dispatch would have skipped it, and money conditions found differently from the whole PAY_COND
// pattern. hits counts the sentences each risk pattern matched, so a test can see every pattern was exercised.
const splitKey = ms => JSON.stringify([...ms].map(m => [m.index, ...m]));
function needAudit(texts) {
  const misses = [], hits = {};
  const scanned = [SSN_RE, BANK_RE, ID_RE, CARD_RE, PW_RE, OTP_RE, FEE_OBLIG, FEE_AMOUNT, FEE_LABEL, FEE_OWED, FEE_WORDS, AMOUNT_ANY];
  const all = gateNeedAll(), pcAll = [PC_HAS, MC_MONEY];
  const test = (re, t) => { const r = new RegExp(re.source, re.flags.replace(/[gy]/g, "")); return r.test(t); };
  const pcRef = t0 => {
    if (!PC_HAS.test(t0)) return [];
    const t = t0.replace(PC_AMT_ANY, x => "$9" + " ".repeat(Math.max(0, x.length - 2))), out = [], seen = new Set();
    let n = 0, covered = -1;
    for (const a of t.matchAll(PC_ANCHOR)) {
      if (++n > 40) break;
      const lo = Math.max(0, a.index - 110), hi = Math.min(t.length, a.index + a[0].length + 140);
      if (hi <= covered) continue;
      covered = hi;
      for (const m of t.slice(lo, hi).matchAll(PAY_COND)) { const at = m.index + lo; if (seen.has(at)) continue; seen.add(at); out.push(JSON.stringify([m[0], at, m.slice(1)])); }
    }
    return out;
  };
  for (const text of texts) for (const raw of sentencesOf(text)) for (const t of [raw, raw.replace(GATE_NOT, m => " ".repeat(m.length))]) {
    G_RISKS.forEach(([code, re], k) => {
      if (re === PAY_COND || re === MONEY_COND || re === MC_READER || !test(re, t)) return;
      hits[k + ":" + code] = (hits[k + ":" + code] || 0) + 1;
      const n = needFor(re);
      if (n && !n.test(t)) misses.push({ code, k, why: "need", t });
      if (all && !all.test(t)) misses.push({ code, k, why: "combined", t });
    });
    if (all && pcAll.some(re => test(re, t)) && !all.test(t)) misses.push({ why: "combined (money conditions)", t });
    if (all && /\b(?:paid|owed)\b/.test(t) && !all.test(t)) misses.push({ why: "combined (paid, owed)", t });
    if (all && test(MC_READER, t) && !MC_READER_WORD.test(t)) misses.push({ why: "a payment tied to a reply: its first test", t });
    if (all && test(MC_READER, t) && MC_PAYOUT.test(t) && MC_LINK.test(t) && !all.test(t)) misses.push({ why: "combined (a payment tied to a reply)", t });
    scanned.forEach((re, k) => { const n = needFor(re); if (n && test(re, t) && !n.test(t)) misses.push({ why: "scan need " + k, t }); });
    // A pattern run one alternative at a time finds what the whole pattern finds, with the same groups.
    for (const re of G_RISKS.map(r => r[1]).concat(scanned)) if (splitOf(re) && splitKey(matchesIn(re, t)) !== splitKey(t.matchAll(re))) misses.push({ why: "alternatives put together", src: re.source.slice(0, 60), t });
    pcParts().forEach((p, k) => { if (p.need && test(p.re, t) && !p.need.test(t)) misses.push({ why: "money-condition branch " + k, t }); });
    if (JSON.stringify(pcRef(t)) !== JSON.stringify(payCondHits(t).map(m => JSON.stringify([m[0], m.index, m.g])))) misses.push({ why: "money-condition branches put together", t });
    for (const list of [G_SHAPES, G_TAILS]) {
      const picked = new Set(leadPick(list, t));
      list.forEach(e => { if (!picked.has(e) && e[0].exec(t)) misses.push({ why: "first characters", src: e[0].source.slice(0, 60), t }); });
    }
  }
  return { misses, hits };
}
// S8: the words in front of "Settlement Administrator", "Claims Center", "Settlement Fund" and the like name who it is
// ("the Nonbank ATM fees Settlement Administrator", "California Gift Card Settlement Administrator", "c/o SeatGeek Fee
// Settlement Administrator"), and a mailing or contact line that names one asks for no fee or gift card. Read as "the case
// settlement administrator" by the request reader, the way the gate reads a case's own name. (Never a word that makes it
// an instruction: "your", "send", "pay", "with", an amount.)
const ADMIN_SUFFIX = /(?:settlement|claims?|class action)[ \t]+(?:administrators?|administration|cent(?:er|re)|processing|office|fund|website|web site|site|team|department|notice)\b|(?:settlement|claims?)(?=,?[ \t]+c\/o\b)/gi;
const ADMIN_ANY = /(?:settlement|claims?|class action)[ \t]+(?:administrators?|administration|cent(?:er|re)|processing|office|fund|website|web site|site|team|department|notice)\b|(?:settlement|claims?)(?=,?[ \t]+c\/o\b)/i;
// The words a name is made of, read back from "Settlement Administrator" to the first word that can't be part of one (a
// pronoun, an article, a preposition but "of", a verb an instruction starts with, an amount, a punctuation mark).
const NAME_STOP = new Set(("your ur our my their his her its us me you we they i he she it pay paying paid send sending wire buy transfer remit with " +
  "via using by or plus a an the this that these those any all each every no not never please then now first for to from in on at into onto " +
  "online search google visit call contact write mail file submit enter go click tap reply text email e-mail return is are was were be been will " +
  "would should must can may might shall do does did has have had c/o attn attention dear hi hello care if when once after before as so").split(" "));
const NAME_WORD = /^[a-z0-9(\/&][\w'&\/().-]*$/i;
const RISK_NAME = /\b(?:gift|cards?|fees?|surcharges?|charges?|zelle|venmo|paypal|cash|crypto\w*|bitcoin|coins?|atms?|debit|credit|prepaid|payments?|wire|money|overdraft|wallets?)\b/;
function nameAdmins(t) {
  if (!ADMIN_ANY.test(t)) return t;
  let out = "", from = 0;
  for (const m of t.matchAll(ADMIN_SUFFIX)) {
    if (m.index < from) continue;
    const pre0 = t.slice(Math.max(from, m.index - 120), m.index), pre = pre0.slice(pre0.lastIndexOf("\n") + 1);
    if (!/[ \t]$/.test(pre)) continue;
    const words = pre.split(/[ \t]+/);
    words.pop();
    let k = words.length, n = 0;
    while (k > 0 && n < 7) { const w = words[k - 1]; if (!w || !NAME_WORD.test(w) || /[$\d]/.test(w) || /[.,;:]$/.test(w) || NAME_STOP.has(w.toLowerCase())) break; k--; n++; }
    if (!n) continue;
    const name = words.slice(k).join(" "), at = m.index - pre.length + pre.lastIndexOf(name + " ", pre.length - 1);
    if (at < from || pre.lastIndexOf(name) < 0) continue;
    out += t.slice(from, at) + "case "; from = m.index;
  }
  return out + t.slice(from);
}
function analyzeMessage(text, S) {
  const outer = chunkMemo;
  if (!outer) chunkMemo = new Map();
  try { return analyzeMessage0(text, S); } finally { if (!outer) chunkMemo = null; }
}
// Reading a first message compiles the hundreds of patterns the checker reads it with (a JavaScript engine compiles a
// pattern when it first runs): warmUp reads a short made-up notice and a short made-up scam, about the first of the
// given settlements, so a person's first paste finds them compiled. The page and the app call it when nothing else is
// happening, one part at a time (warmUp(S, 0), then 1, ... while it returns true), or all at once (warmUp(S)). What it
// reads changes no verdict: what's kept from one message for the next never does.
const WARM_HEAD = r => `LEGAL NOTICE\n${r.caption}, Case No. ${r.caseNo}\n\n`;
const WARM_TEXTS = [
  r => WARM_HEAD(r) + "If you are one of the following, a class action settlement may affect you: people in the U.S. who bought or used the product between January 1, 2020 and March 1, 2024. " +
    `The deadline to submit a claim is ${r.deadline || "2026-12-31"}. For more information or to file a claim, visit ${r.officialUrl}.`,
  r => WARM_HEAD(r) + "What does the settlement provide? You may be eligible for a cash payment of up to $50, or $15 per product without proof of purchase. To get a payment, you must submit a Claim Form online or by mail by the deadline. " +
    "You will need the Claim ID and PIN printed on your notice. Payments will be mailed after the Court grants final approval and any appeals are resolved.\n" +
    "“What happened?” The information involved may have included names, addresses, dates of birth and Social Security numbers. You can also get two years of free credit monitoring and identity protection services.",
  r => WARM_HEAD(r) + "If you do nothing, you will get no payment, and you will be bound by the settlement unless you exclude yourself by the deadline. You can also object by the deadline. The Court will hold a hearing on May 1 – 2, 2026 to decide whether to approve the settlement and attorneys’ fees of up to $1,000,000.\n" +
    "Questions? Call 1-800-555-0100 or email info@example-settlement.com. Write to the Settlement Administrator, P.O. Box 1234, Portland, OR 97208. Do not pay anyone to file a claim. The Settlement Administrator will never ask for your bank account or credit card number by phone.",
  r => `URGENT: Your ${r.short || "settlement"} payment of $412.50 is on hold. Pay the $4.99 processing fee with a gift card, Zelle or Bitcoin at claims-payout-center.top to release it today. ` +
    "Reply with your SSN, date of birth and the verification code we texted you. Click here to verify your identity: http://bit.ly/claim-now. Our agent will call you; your claim will be voided within 24 hours if you don't respond. Message us on WhatsApp."
];
function warmUp(S, part) {
  const all = part === undefined, k = all ? 0 : Math.max(0, Math.floor(Number(part)) || 0);
  try {
    const list = Array.isArray(S) ? S : [];
    const r = list.find(s => s && s.caption && s.caseNo && s.officialUrl) || { caption: "Doe v. Example Co.", caseNo: "1:24-cv-01234", officialUrl: "https://www.example-settlement.com/" };
    for (const t of all ? WARM_TEXTS : WARM_TEXTS.slice(k, k + 1)) analyzeMessage(t(r), list);
  } catch (e) { /* only a head start: never an error */ }
  return !all && k + 1 < WARM_TEXTS.length;
}
function analyzeMessage0(text, S) {
  const whole = String(text == null ? "" : text).normalize("NFC");
  let src = whole.length > MAX_TEXT ? whole.slice(0, MAX_TEXT) : whole;
  // A text that compatibility characters make many times longer once read ("ﷺ" is 18 letters): only as much of it is
  // read as comes to twice MAX_TEXT characters, so the time a message takes has a ceiling whatever it holds.
  if (/[^\x00-\x7f]/.test(src)) { const n = src.normalize("NFKD").length; if (n > 2 * MAX_TEXT) src = src.slice(0, Math.floor(src.length * 2 * MAX_TEXT / n)); }
  const cut = src.length < whole.length;
  // (G9) Lines a letter or a PDF wrapped are joined back into their sentences once, so each reading below sees the same ones.
  src = joinWrapped(src);
  const scan = scanLinks(src), found = scan.links;
  // (An address a link only passes you on to doesn't name a settlement: a scam's redirect can end at the official site.)
  const ment = mentions(src, S, found.filter(l => !l.via).map(l => l.host)), strongM = ment.filter(m => m.strong);
  const subject = (strongM[0] || ment[0] || {}).s || null;
  const offs = new Map(); S.forEach(s => { const h = offHost(s); if (h) offs.set(h, s); });
  const claims = new Map(); S.forEach(s => claimHostsOf(s).forEach(c => { if (!claims.has(c)) claims.set(c, []); claims.get(c).push(s); }));
  const mentionedBrands = ment.flatMap(m => (m.s.aliases || []).map(a => a.replace(/[^a-z0-9]/g, "")).concat([(offHost(m.s) || "").split(".")[0]])).filter(b => b.length >= 5);
  const h = subject && (strongM.length || ment.length === 1) ? offHost(subject) : null;
  const reasons = [], links = [], aside = new Set();
  // Sites a settlement is about (a notice for the Mixbook case says "purchases on mixbook.com"), or that its help text
  // sends people to (Apple's account page for a serial number): named in the record's own approved text. Mentioning one
  // isn't sending people somewhere else to file.
  const ownText = s => recText(s).t;
  const ownHosts = new Map(ment.map(m => { const r = recText(m.s); if (!r.hosts) r.hosts = new Set(findLinks(r.t).map(o => o.host)); return [m.s, r.hosts]; }));
  // The header block at the top of a pasted email ("From:", "To:" lines), which ends at the first blank or ordinary line.
  // Its recipients count as who the email was sent to only when the block is a real header (it has a From: or Subject:
  // line), the text doesn't point back at them, and the address isn't written anywhere else in the text.
  let headerEnd = 0, headerHasSender = false;
  { let pos = 0, inBlock = false;
    for (const line of src.split("\n")) {
      if (!line.trim() && !inBlock) { pos += line.length + 1; continue; }
      if (HEADER_LINE.test(line) || FWD_LINE.test(line)) { inBlock = true; pos += line.length + 1; headerEnd = pos; if (SENDER_LINE.test(line)) headerHasSender = true; continue; }
      break;
    } }
  // (G12) Only a sentence that has the reader write, reply or send to an address the text points back to ("Send your Claim
  // ID and PIN to the address above", "reply-all", "your coordinator is copied on this email") makes the address on the
  // recipient line a destination; a no-reply footer ("Replies to this address are not read") points at the sender.
  const refersBack = (f => REFERS_BACK.test(f) && f.split(/[.!?\n]+/).some(t => REFERS_BACK.test(t) && REFER_ACT.test(t) && !NO_REPLY.test(t)))(fold(src));
  // How often each address is written: one written twice isn't just who the email was sent to. (Counted once over the
  // text, not by searching the text again for each address.)
  const written = new Map();
  const addrKey = l => (l.email ? `${l.email.replace(/^mailto:/, "")}@${l.host}` : l.raw);
  for (const m of src.matchAll(CHUNK)) for (const r of readChunk(m[0]).rs) if (r.link) written.set(addrKey(r.link), (written.get(addrKey(r.link)) || 0) + 1);
  const writtenOnce = l => (written.get(addrKey(l)) || 0) <= 1;
  // (G12) Recipient lines of a header block anywhere in the text (the top one, a forwarded or original message's, Gmail's
  // "to me" under its sender line): a "To:" line among other header lines, not one standing alone in the body. Their
  // addresses are the reader's own, however often the block repeats them ("Delivered-To:" and "To:").
  const rcptStarts = new Set(), rcptCount = new Map();
  if (/(?:^|\n)[ \t]*(?:to|cc|bcc|delivered-to|sent to)\b/i.test(src)) {
    const ls = src.split("\n");
    let at = 0;
    const starts = ls.map(x => { const a = at; at += x.length + 1; return a; });
    ls.forEach((x, k) => {
      if (!recipientsLine(x)) return;
      let near = false;
      for (const d of [-1, 1]) for (let j = k + d; j >= 0 && j < ls.length && Math.abs(j - k) <= 6 && ls[j].trim(); j += d) if (HEADERISH.test(ls[j]) && !recipientsLine(ls[j]) || /^\s*(?:delivered-to|cc|bcc)\s*:/i.test(ls[j])) near = true;
      if (!near) return;
      rcptStarts.add(starts[k]);
      for (const m of x.matchAll(/[^\s@<>",;]+@[^\s@<>",;]+/g)) { const key = m[0].toLowerCase(); rcptCount.set(key, (rcptCount.get(key) || 0) + 1); }
    });
  }
  const onlyOnRcpt = l => { const key = addrKey(l).toLowerCase(); return (written.get(addrKey(l)) || 0) <= (rcptCount.get(key) || 0); };
  const forwarded = FORWARDED.test(src);
  // The line a link is on (its start, up to 400 characters back, and the whole line), each line read once.
  const lines = new Map();
  const lineAt = i => {
    const lo = Math.max(0, i - 400), a = lo + src.slice(lo, i).lastIndexOf("\n") + 1, start = a > lo || lo === 0 ? a : lo;
    if (!lines.has(start)) { const b = src.indexOf("\n", i); const full = src.slice(start, b < 0 ? src.length : b); lines.set(start, { full, rcpt: recipientsLine(full), hdr: rcptStarts.has(start) }); }
    return [src.slice(start, i), lines.get(start)];
  };
  const sentenceBefore = i => { const t = src.slice(Math.max(0, i - 200), i); const k = Math.max(t.lastIndexOf(". "), t.lastIndexOf("\n"), t.lastIndexOf("? "), t.lastIndexOf("! ")); return fold(t.slice(k + 1)); };
  const sentenceAfter = i => fold(src.slice(i, i + 200).split(/(?<=[.!?])\s|\n/)[0]);
  const BRAND_WORDS = /settle|claim|payout|refund|class|lawsuit|payment|verify|award|compensat/;
  // Where each link leads, as the gate reads it (see gateSubst), by host and address.
  const place = new Map(), keyOf = linkKey;
  // The companies the mentioned settlements are about (a one-word alias, or the defendant in the caption). Their own
  // ".com" sites aren't where you file, and we can't check where a link there leads, but naming one isn't sending people
  // to a stranger's site either.
  // A one-word alias ("kroger", "wmg"), a name of several words joined up and each run of its first words ("Bank of
  // America" is bankofamerica.com, "American Express Company" americanexpress.com, "coffee bean & tea leaf" coffeebean.com),
  // the defendant in the caption, and the first word of the short name when two aliases start with it ("Toyota airbag
  // control units": toyota.com). A university's site is its ".edu" ("Columbia University": columbia.edu).
  const companyBrands = new Set(), eduBrands = new Set();
  const GENERIC_WORD = /^(?:the|a|an|in|re|of|and|bank|american|national|international|united|general|first|data|credit|card|cards|home|health|consumer|generic|power|high|smart|digital|global|new|best|free|online|mobile|apple|class|settlement|lawsuit|litigation)$/;
  ment.forEach(m => {
    const s = m.s, aliases = (s.aliases || []).filter(a => typeof a === "string").map(a => a.toLowerCase().replace(/&/g, " and ").trim());
    const dfd = /\bv\.?\s+(?:the\s+)?([^,(]+)/i.exec(s.caption || ""), defendant = dfd ? dfd[1].replace(/\s+(?:inc|llc|ltd|l\.l\.c|corp|corporation|co|company|n\.a|et al)\.?\s*$/i, "") : "";
    const names = aliases.concat([s.short, s.name, defendant].filter(x => typeof x === "string").map(x => x.toLowerCase().replace(/&/g, " and ").replace(/\(.*$/, "").trim()));
    names.forEach(n => {
      const w = n.split(/[^a-z0-9]+/).filter(Boolean);
      if (w.length === 1 && w[0].length >= 3 && aliases.includes(n)) companyBrands.add(w[0]);
      for (let k = 2; k <= w.length; k++) { const j = w.slice(0, k).join(""), j2 = w.slice(0, k).filter(x => x !== "and").join(""); if (j.length >= 5) companyBrands.add(j); if (j2.length >= 5) companyBrands.add(j2); }
      const u = w.findIndex(x => /^(?:university|college)$/.test(x));
      if (u > 0) eduBrands.add(w.slice(0, u).join(""));
    });
    // The defendant's first word ("Landsheft v. Apple Inc.": apple.com), unless it's a common word ("Bank of America": not
    // bank.com).
    const dw = defendant.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (dw.length && dw[0].length >= 3 && (dw.length === 1 || !GENERIC_WORD.test(dw[0]))) companyBrands.add(dw[0]);
    const first = (typeof s.short === "string" ? s.short : "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] || "";
    if (first.length >= 4 && !GENERIC_WORD.test(first) && aliases.filter(a => a.split(/[^a-z0-9]+/)[0] === first).length >= 2) companyBrands.add(first);
  });
  const companySite = l => { const p = l.host.split("."), tld = p[p.length - 1], name = p[p.length - 2]; return p.length >= 2 && ((tld === "com" && companyBrands.has(name)) || (tld === "edu" && eduBrands.has(name))) &&
    !BRAND_WORDS.test(p.slice(0, -2).join(".")) && !BRAND_WORDS.test(linkPath(l.raw) || ""); };
  found.slice(0, MAX_LINKS).forEach(l => {
    const [line, lineInfo] = lineAt(l.index);
    // The link's own sentence, without the addresses in it.
    const ctx = dropAddresses(sentenceBefore(l.index) + " " + sentenceAfter(l.index));
    const fromLine = /^\s*(?:from|sender|reply-to|return-path)\s*:/i.test(line);
    const official = [...offs.entries()].find(([o]) => onHost(l.host, o));
    const claim = official ? null : [...claims.entries()].find(([c]) => onHost(l.host, c));
    const embedsOfficial = [...offs.keys()].find(o => !onHost(l.host, o) && o.split(".")[0].length >= 6 && l.host.includes(o.split(".")[0]));
    const brandy = mentionedBrands.some(b => l.host.replace(/[^a-z0-9]/g, "").includes(b)) && BRAND_WORDS.test(l.host);
    // Who a pasted email was sent to (often the reader): a "To:" line in a real header block that holds only addresses,
    // or the reader's own free email address ("This email was sent to jane@gmail.com"). Never a look-alike or a borrowed
    // name, never a desk's or a brand's address ("goodrx.settlement.desk@gmail.com"), never an address the text points
    // back to ("the address this email was sent to", "reply-all") or writes again elsewhere.
    const local = l.email ? l.email.replace(/[^a-z0-9]/g, "") : "";
    // An address in a sentence that says who the email was sent to ("This email was sent to jsmith@comcast.net") is the
    // reader's at any domain (a free email service, an internet provider, an employer), unless the domain is a brand's or
    // a settlement's, or anyone else's this message names. One that fails that is never a scam sign by itself: we just
    // can't confirm it.
    const rcptCtx = !!l.email && RECIPIENT_CTX.test(sentenceBefore(l.index));
    const hostPlain = !BRAND_WORDS.test(l.host) && !LOCAL_SAYS.test(l.host.split(".").slice(0, -1).join(".")) && !mentionedBrands.some(b => l.host.replace(/[^a-z0-9]/g, "").includes(b)) &&
      !adminFor(l.host) && !isOn(l.host, ESP_HOSTS) && !isOn(l.host, CHAT_HOSTS) && !isOn(l.host, KNOWN_HOSTS) && !claims.has(l.host) && !SHORTENERS.has(l.host);
    // (G12) A recipient line of any header block counts, however often the block repeats it; never one the text points
    // back to ("the address above", "reply-all", "copied on this email") or a desk's or a brand's address.
    if (l.email && !official && !l.lookalike && !l.disguise && !embedsOfficial && !brandy && !refersBack && !LOCAL_SAYS.test(l.email) &&
      !mentionedBrands.some(b => local.includes(b)) && (((lineInfo.hdr || (l.index < headerEnd && headerHasSender && lineInfo.rcpt)) && onlyOnRcpt(l)) ||
      ((l.index < headerEnd && headerHasSender && lineInfo.rcpt) || (rcptCtx && (isOn(l.host, FREEMAIL) || hostPlain))) && writtenOnce(l))) { place.set(keyOf(l), "<rcpt>"); return; }
    const redirect = l.redirect;
    const adm = adminFor(l.host), subjAdm = adminOf(subject);
    const shown = l.email ? `${l.email}@${l.host}` : l.host, tld = l.host.split(".").pop();
    let kind, tone, say, about, fine = false, typo = null;
    // ("kroger-payouts.com＠krogersavingsclubsettlement.com": a browser rejects the host, so it goes nowhere, and never to the
    // site after the "＠"; a person or a linkifier reads the site before it, which is read on its own.)
    // A stranger's site after it ("<official>＠evil.com") is still a disguise: the address is made to name evil.com.
    if (l.compatAt && (official || claim)) { kind = "unparsed"; tone = "meh"; say = `A browser can't open “${l.before}${l.compatAt}…”: “${l.compatAt}” only looks like “@”. The site before “${l.compatAt}” is ${l.before}.`; }
    else if (l.compatAt) { kind = "disguised"; tone = "bad"; say = `The link is disguised: “${l.compatAt}” only looks like “@”, so “${l.before}${l.compatAt}…” names ${l.host}, not ${l.before}. Don't open it.`; }
    else if (l.disguise) { kind = "disguised"; tone = "bad"; say = `The link is disguised: browsers ignore everything before “@”, so “${l.disguise}@…” really goes to ${l.host}.`; }
    else if (l.ip) {
      // "0xb9172c0a" is how the text writes 185.23.44.10: name both, so the reason points at what the person sees.
      const typed = l.raw.replace(/^https?:\/\//, "").split(/[/?#]/)[0].replace(/^.*@/, "").replace(/:\d*$/, "");
      kind = "ip"; tone = "bad"; say = `${typed && typed !== l.host && !/^\[/.test(l.host) ? `${typed} (that is, ${l.host})` : l.host} is a bare number address, not a named website. Real settlement sites have a name; don't open it.`;
    }
    else if (redirect && (official || claim)) { kind = "redirect"; tone = "meh"; say = `This ${l.host} link passes you on to another address, so we can't see where it ends up. Type the official address yourself${h ? `: ${h}` : ""}.`; }
    else if (official) { kind = "official"; tone = "good"; fine = true; say = `${l.host} is the official site for the ${official[1].short} settlement.`; }
    else if (claim && strongM.length && !claim[1].includes(strongM[0].s)) {
      const s = strongM[0].s, sh = offHost(s);
      kind = "other"; tone = "meh"; say = `${l.host} is where other settlements we list (${claim[1].slice(0, 3).map(x => x.short).join(", ")}) take claims, not ${s.short}. File through the official ${s.short} site${sh ? `, ${sh}` : ""}.`;
    } else if (claim) {
      const users = claim[1], s = (strongM.length ? [strongM[0].s] : ment.map(m => m.s)).find(x => users.includes(x)) || (users.length === 1 ? users[0] : null);
      kind = "official"; tone = "good"; fine = true;
      say = s ? `${l.host} is where the official ${s.short} settlement site sends people to file a claim.`
        : `${l.host} is where the official sites of settlements we list (${users.slice(0, 3).map(x => x.short).join(", ")}) send people to file a claim.`;
    }
    else if ((typo = typoOf(l.host, offs, S))) {
      // (G8) One letter off a tracked settlement's official site (a letter changed, added, dropped or swapped, "rn" for
      // "m"), whether or not the message names the case: a site made to pass for it.
      kind = "lookalike"; tone = "bad";
      say = `${l.host} is one letter off ${typo[0]}, the official site of the ${typo[1].short} settlement, so it isn't that site. Don't open it; type the official address yourself.`;
    }
    else if (l.lookalike) {
      kind = "lookalike"; tone = "bad";
      say = `${l.lookalike} is spelled with look-alike letters (accented, or from another alphabet), so it isn't the address it seems to be. It really goes to ${l.host}.${h ? ` The official ${subject.short} site is ${h}.` : ""}`;
    } else if (embedsOfficial && !isOn(l.host, ESP_HOSTS)) { kind = "lookalike"; tone = "bad"; say = `${l.host} is made to look like the official site (${embedsOfficial}) but goes somewhere else.`; }
    else if (isOn(l.host, OWN_HOSTS) || OWN_EMAILS.includes(shown) || ownPage(l)) {
      kind = "own"; tone = "good"; fine = true;
      say = `${isOn(l.host, OWN_HOSTS) || OWN_EMAILS.includes(shown) ? `${shown} is Classback's own ${l.email ? "address" : "site"}` : `This link is Classback's newsletter page on ${l.host}`}. Classback never asks for money or personal details, and you file only on each settlement's official site.`;
      // Classback's name on a page to get paid or to verify ("getclassback.com/verify-payment"): Classback never pays or
      // takes details, so the message borrows its name.
      if (!l.email && /verif|pay|bank|wallet|login|log-in|signin|sign-in|refund|release|unlock|account/.test(linkPath(l.raw) || "") && LINK_MONEY_ACT.test(ctx)) {
        tone = "bad"; fine = false; say = `${l.host} is Classback's site, but Classback never pays anyone or takes details, and has no page to get paid or to verify. A message that sends you there to get paid borrows Classback's name: a scam.`;
      }
    }
    // A short link offered as where to get paid or to verify, in a message that names the real case: where it goes is
    // hidden, and it isn't the official site.
    else if (SHORTENERS.has(l.host)) { kind = "short"; tone = strongM.length && LINK_MONEY_ACT.test(ctx) ? "bad" : "meh"; say = `${l.host} is a short link, so you can't see where it goes. Don't tap it; type the official address yourself.${tone === "bad" ? " A message that names the real case but sends you to a hidden address to get paid is a common scam." : ""}`; }
    else if (/\.gov$/.test(l.host)) { kind = "gov"; tone = "good"; fine = true; say = `${l.host} is a U.S. government site.`; }
    else if (adm) {
      kind = "admin";
      // An administrator's own company site offered as where to get paid or to verify ("To receive your payment, complete
      // the claim at kroll.com/verify"): not the settlement's official site, whoever's it is.
      if (subject && (strongM.length || ment.length === 1) && !/^\/?$/.test(linkPath(l.raw) || "/") && LINK_MONEY_ACT.test(ctx)) {
        tone = "bad"; say = `${l.host} belongs to ${adm[1]}, a settlement administrator, but it isn't the official ${subject.short} settlement site${h ? ` (${h})` : ""}, and real settlements pay only through the official site. A message that names the real case but sends you elsewhere to get paid is a common scam.`;
      }
      else if (subject && subjAdm === adm) { tone = "good"; fine = true; say = `${l.host} belongs to ${adm[1]}, the settlement administrator for the ${subject.short} settlement.`; }
      else if (subject && (strongM.length || ment.length === 1)) {
        tone = "meh"; say = `${l.host} belongs to ${adm[1]}, a settlement administrator, but ${subjAdm ? `${subjAdm[1]} runs` : "we can't confirm it runs"} the ${subject.short} settlement. File only through the official site${h ? `, ${h}` : ""}.`;
      } else { tone = "meh"; fine = true; say = `${l.host} belongs to ${adm[1]}, a company courts appoint to run settlements. File only through a settlement's official site.`; aside.add(say); }
    }
    // An email service: its sending address on a "From:" line, and its unsubscribe link in a sentence only about
    // unsubscribing, are what newsletters have. Any other link through it is a redirect that can lead anywhere, and an
    // address on it anywhere else is read like any other address.
    else if (isOn(l.host, ESP_HOSTS) && (!l.email || fromLine)) {
      kind = "esp"; tone = "meh";
      // "Settlement Administrator <info@…> via mcsv.net": how an email app shows the service that sent it.
      const viaLine = !l.email && /\bvia\s*$/i.test(src.slice(Math.max(0, l.index - 6), l.index)) && /^[a-z0-9.-]+$/.test(l.raw);
      if (l.email || viaLine) { fine = true; say = `${shown} is an email service's sending ${l.email ? "address" : "domain"}, used by many senders. It isn't where you file.`; aside.add(say); }
      else if (isOn(l.host, ESP_UNSUB_HOSTS) && UNSUB_PATH.test(linkPath(l.raw) || "") && UNSUB_SAYS.test(ctx) && !UNSUB_MONEY.test(ctx)) {
        fine = true; say = `${l.host} is an email service's unsubscribe link. It isn't where you file.`; aside.add(say);
      } else say = `${l.host} is an email service's tracking link, which can lead anywhere, so we can't see where it goes. Don't use it to file; type the official address yourself.`;
    }
    else if (isOn(l.host, ESP_VIEW_HOSTS) && !l.email && ESP_VIEW_SAYS.test(ctx)) {
      kind = "esp"; tone = "meh"; say = `${l.host} is an email service's web copy of an email. Anyone with an account can publish one, so we can't check it; don't use it to file. Type the official address yourself${h ? `: ${h}` : ""}.`;
    }
    else if (isOn(l.host, MONITOR_HOSTS) || (l.host === "equifax.com" && /^\/activate/.test(linkPath(l.raw) || ""))) {
      kind = "monitor"; tone = "meh";
      say = `${l.host} is a credit-monitoring company's site. Settlements deliver monitoring through companies like this, but get the enrollment steps from the official site${h ? `, ${h}` : ""}, typed in yourself.`;
    }
    else if (isOn(l.host, SOCIAL_HOSTS) && !l.email && FOLLOW_SAYS.test(ctx) && !BRAND_WORDS.test(linkPath(l.raw) || "") && !UNSUB_MONEY.test(ctx) && !LINK_ASKS.test(ctx)) {
      kind = "social"; tone = "meh"; say = `${l.host} is a social media page in the message's sign-off. Settlements don't take claims there; file only on the official site${h ? `, ${h}` : ""}.`;
    }
    else if (NEWS_HOSTS.some(x => onHost(l.host, x))) { kind = "news"; tone = "meh"; say = `${l.host} is a news site about settlements, not where you file.`; }
    else if (isOn(l.host, COUNSEL_HOSTS) && !COUNSEL_ACT.test(ctx)) {
      // A law firm's page that talks about claims or payouts isn't just naming class counsel.
      kind = "counsel"; tone = "meh"; fine = !BRAND_WORDS.test(linkPath(l.raw) || "");
      say = `${l.host} is a law firm's site. Lawyers' sites aren't where you file; use the official settlement site${h ? `, ${h}` : ""}.`;
      if (fine) aside.add(say);
    }
    else if ((about = ment.map(m => m.s).find(x => ownHosts.get(x).has(l.host)))) {
      kind = "named"; tone = "meh"; fine = true; say = `${l.host} is the site the ${about.short} settlement is about, not where you file. File only through the official site${offHost(about) ? `, ${offHost(about)}` : ""}.`;
      aside.add(say);
    }
    else if (isOn(l.host, CHAT_HOSTS)) {
      kind = "chat"; tone = strongM.length ? "bad" : "meh";
      say = `${l.host} is a chat or social media site. Settlement administrators don't take claims or pay through chat or social media; file only on the official site${h ? `, ${h}` : ""}.`;
    }
    else if (isOn(l.host, KNOWN_HOSTS) && !companySite(l) && (!/^(?:paypal|venmo|zellepay)\.com$/.test(l.host) || l.email || /^\/?$/.test(linkPath(l.raw) || "/"))) {
      kind = "known"; tone = "meh"; say = `${l.host} is a well-known company's site (a credit bureau or a payment service), not the settlement's. We can't check where a link there leads; file only on the official site${h ? `, ${h}` : ""}.`;
    }
    else if (isOn(l.host, REFERENCE_HOSTS)) { kind = "reference"; tone = "meh"; say = `${l.host} is a site for reading court records or documents, not where you file. We can't check where a link there leads; file only on the official site${h ? `, ${h}` : ""}.`; }
    else if (companySite(l)) { kind = "company"; tone = "meh"; say = `${l.host} looks like the company's own website, not the settlement site. We can't check where it leads; file only on the official site${h ? `, ${h}` : ""}.`; }
    else if (brandy) { kind = "lookalike"; tone = "bad"; say = `${l.host} uses the company's name but isn't the official settlement site.`; }
    else if (!l.email && courtish(l.host) && !BRAND_WORDS.test(l.host) && !BRAND_WORDS.test(linkPath(l.raw) || "") &&
      /\b(?:court|docket|records?|clerk|case (?:file|information|search)|filings|pacer|documents?|orders?)\b/.test(ctx) && !LINK_ASKS.test(ctx)) {
      kind = "reference"; tone = "meh"; say = `${l.host} looks like a court's or a court clerk's site, for reading court records, not where you file. We can't check where a link there leads; file only on the official site${h ? `, ${h}` : ""}.`;
    }
    // An unsubscribe link on a service we don't know: can't be checked, but nothing in it asks for anything.
    else if (!l.email && UNSUB_SAYS.test(ctx) && !UNSUB_MONEY.test(ctx) && /unsub|opt-?out|optout/.test(l.raw) && !BRAND_WORDS.test(l.host)) {
      kind = "unsub"; tone = "meh"; say = `${l.host} looks like an unsubscribe link, but not on an email service we know, so we can't check where it goes. Don't use it to file; type the official address yourself${h ? `: ${h}` : ""}.`;
    }
    else if (!l.email && !COUNSEL_ACT.test(ctx) && (COUNSEL_CONTEXT.test(sentenceBefore(l.index)) || COUNSEL_CONTEXT.test(fold(src.slice(Math.max(0, l.index - 300), l.index).split("\n").slice(-4).join(" "))))) {
      kind = "counsel"; tone = "meh";
      say = `We can't confirm ${l.host} is a law firm's site, and lawyers' sites aren't where you file. Use the official settlement site${h ? `, ${h}` : ""}.`;
    }
    else if (isOn(l.host, FREEMAIL) && l.email) {
      // From a free email account, naming the real case: a scam, unless it's the reader forwarding it to themselves.
      kind = "freemail"; tone = strongM.length && (!fromLine || !forwarded) ? "bad" : "meh";
      say = fromLine ? `It was sent from a free email account (${shown}), not the settlement's. Settlement administrators send notices from their own domains${forwarded ? "; if you forwarded it to yourself, check who sent the original" : ""}.`
        : `${shown} is a free email account, not the settlement's. Settlement administrators send notices from their own domains and never ask you to write to a free email account.`;
    } else if (rcptCtx && !brandy && !l.lookalike && !embedsOfficial) {
      kind = "unknown"; tone = "meh"; say = `${shown} is named as the address this email was sent to, but we can't confirm it's yours. Don't reply to it or send anything there.`;
    } else if (strongM.length && (!l.glued || (TLDS.has(tld) && !SENTENCE_WORD.has(tld)))) {
      const s = strongM[0].s, sh = offHost(s);
      kind = "other"; tone = "bad"; say = `${l.host} is not the official ${s.short} settlement site${sh ? ` (${sh})` : ""}. A message that names the real case but sends you elsewhere is a common scam.`;
    } else { kind = "unknown"; tone = "meh"; say = `${l.host}: we can't confirm this link. Don't enter information there.`; }
    // A link that passes you on to another address is never fine, whatever site it starts on (a .gov site, an
    // administrator, Classback): where it ends up is the address it passes on to, read as a link of its own.
    if (redirect && (fine || tone === "good")) { kind = "redirect"; tone = "meh"; fine = false; say = `This ${l.host} link passes you on to another address, so we can't see where it ends up. Type the official address yourself${h ? `: ${h}` : ""}.`; }
    // A site we vouch for that isn't the settlement's (Classback's, a government's, an administrator's, a law firm's, the
    // site the case is about): a link there with anything but plain words and short numbers after "?" or "#"
    // ("?source=efta-claimdesk.xn--p1ai", a long token) may pass you on somewhere we can't see. (Classback's site takes no
    // query at all.)
    else if ((fine || tone === "good") && /^(?:own|gov|admin|named|counsel)$/.test(kind) && !l.email && !plainQuery(l.raw)) {
      kind = "redirect"; tone = "meh"; fine = false; say = `This ${l.host} link carries more in its address than we can check, so we can't see where it ends up. Type the official address yourself${h ? `: ${h}` : ""}.`;
    }
    // A link on a site we vouch for that isn't the settlement's (Classback's, an administrator's company site, a
    // government's), that passes you on or carries more than we can check, offered as where to file or get paid in a
    // message that names the real case: not the official site, wherever it ends up. A scam, as a link straight there is.
    if (kind === "redirect" && strongM.length && !official && !claim && (isOn(l.host, OWN_HOSTS) || adm || /\.gov$/.test(l.host) || isOn(l.host, COUNSEL_HOSTS)) && (LINK_FILE_ACT.test(ctx) || LINK_MONEY_ACT.test(ctx))) {
      tone = "bad"; say = `${say} It isn't the official ${strongM[0].s.short} settlement site${h ? ` (${h})` : ""}, and a message that names the real case but sends you elsewhere to file is a common scam.`;
    }
    // ".." in a link's path ("…/unsubscribe/../../ls/click?upn=…", "…/%2e%2e/out?to=…") steps out of the page it seems to
    // name: made to hide where it goes. No real notice's link holds it.
    if (!l.email && /(?:^|[\/\\]|%2f|%5c)(?:\.|%2e){2}(?:[\/\\]|%2f|%5c|$)/i.test(String(l.raw).replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/?#\\]*/, "").split(/[?#]/)[0])) {
      kind = "disguised"; tone = "bad"; fine = false; say = `The link hides where it goes: “..” in its address steps out of the page it seems to name, so it isn't the page it looks like. Don't open it; type the official address yourself.`;
    }
    // A site only the compatibility reading gives ("kroger-payouts.com㏇krogersavingsclubsettlement.com" is a subdomain of
    // the official site once "㏇" is read as "co.") isn't where a browser goes: never vouched for.
    if (l.nfkc && (fine || tone === "good")) { kind = "unparsed"; tone = "meh"; fine = false; say = `“${l.nfkc}” reads as ${l.host} only once its look-alike characters are read as plain ones, and a browser doesn't read it that way, so we can't check where it goes. Type the official address yourself${h ? `: ${h}` : ""}.`; }
    // An address a link passes you on to: a scam sign when it's made to deceive (a look-alike, a disguised or a bare
    // number address), or when the message names the real case and the link, whatever site it starts on (Classback's, an
    // administrator's, a government's), ends at an ordinary site that isn't the official one: the same as a link straight
    // there, and as a redirect through any other site. Otherwise one we can't check.
    // Nor is it ever vouched for: where you end up is up to the page of the link that passes you on, which we can't see
    // ("https://kroger-payouts.com／.krogersavingsclubsettlement.com" opens kroger-payouts.com, whatever its path names).
    // That link's own reason already says not to use it, so a site we know that it names gets no reason of its own.
    let quiet = false;
    if (l.via) {
      if (tone === "bad" && !/^(?:lookalike|disguised|ip|other)$/.test(kind)) tone = "meh";
      if (tone === "good" || fine) { tone = "meh"; fine = false; quiet = true; }
      else say = `The ${l.via} link passes you on to ${shown}. ${say}`;
    }
    links.push(Object.assign({ kind, fine }, l));
    if (!quiet) reasons.push({ tone, text: say });
    place.set(keyOf(l), kind === "official" || (kind === "admin" && tone === "good") ? "<site>" : kind === "gov" ? "<gov>" : kind === "own" ? "<own>" :
      kind === "esp" && fine ? (l.email ? "<esp>" : "<unsub>") : kind === "counsel" && fine ? "<counsel>" : kind === "named" ? "<named>" : "<addr>");
  });
  // An address a browser can't open whose text starts as a site we know (the official site, its claim host, Classback's or
  // an administrator's) and, past a character no address holds (a right-to-left letter, a symbol), names another site
  // ("https://krogersavingsclubsettlement.comاkroger-payouts.com/claim"): made to read as the official site while it names
  // another, so a person or a linkifier that goes anywhere goes to the other one. Disguised, as a look-alike is.
  scan.unparsed.slice(0, 10).forEach(u => {
    let dec = u; try { dec = decodeURIComponent(u); } catch (e) { /* kept as written */ }
    const g = GLUED_HOSTS.exec(dec.normalize("NFC"));
    const first = g && bareHost(g[1]), second = g && bareHost(g[2]);
    const known = first && ([...offs.keys()].some(o => onHost(first, o)) || claims.has(first) || isOn(first, OWN_HOSTS) || !!adminFor(first));
    if (known && second !== first && (TLDS.has(second.split(".").pop()) || /^[a-z]{2}$/.test(second.split(".").pop())) && !/^(?:www\.)?[a-z0-9-]+\.(?:html?|php|aspx?|pdf|jpe?g|png)$/.test(second)) {
      reasons.push({ tone: "bad", text: `The link is disguised: “${u}” starts like ${first}, but a character no web address holds joins it to ${second}, so it isn't ${first}'s address. Don't open it; type the official address yourself.` });
    } else reasons.push({ tone: "meh", text: `“${u}” looks like a web address we can't check. Don't open it; type the official address yourself.` });
  });
  // Links the text doesn't show ("Click here", a QR code, an attachment, an app), and replies that unlock a link.
  // (Read once for the records a message names, and kept for the next message about the same records.)
  const ownJoined = ment.map(m => ownText(m.s)).join("\n");
  let om = ownMemo.get(ownJoined);
  if (!om) { if (ownMemo.size >= 40) ownMemo.clear(); om = { own: ownSet(sentencesOf(ownJoined).join("\n")), gate: null, lines: new Map() }; ownMemo.set(ownJoined, om); }
  const own = om.own;
  const hiddenSeen = new Set();
  esNames = new Set(ment.flatMap(m => [m.s.caption, m.s.short, m.s.name, adminOf(m.s) ? adminOf(m.s)[1] : null].concat(m.s.aliases || [])).filter(x => typeof x === "string").flatMap(x => fold(x).split(/[^a-z'-]+/)).filter(x => x.length > 1 && !ES_NAME_DENY.test(x)));
  esPhrases = [...new Set(ment.flatMap(m => [m.s.caption, m.s.short, m.s.name, adminOf(m.s) ? adminOf(m.s)[1] : null, typeof m.s.administrator === "string" ? m.s.administrator : null].concat(m.s.aliases || [])).filter(x => typeof x === "string" && x.length >= 3).map(x => fold(x).replace(/\s*\([^)]*\)\s*$/, "").trim()).filter(x => x.length >= 3))].sort((a, b) => b.length - a.length).map(p => [p, new RegExp(String.raw`(?<![a-z0-9'-])${escRe(p)}(?![a-z0-9'-])`, "g")]);
  const srcSentences = sentencesOf(src), readSentences = srcSentences.slice(0, MAX_SENTENCES);
  if (found.length > MAX_LINKS) reasons.push({ tone: "meh", text: `It has more links than we can check (${found.length}). Don't open any of them; type the official address yourself.` });
  readSentences.forEach(t0 => {
    const split = ownSplit(own, t0);
    if (split && !split.label) return;
    const t = split ? split.label : t0;
    const hides = (re, noLink) => {
      // (A global pattern's failed test leaves lastIndex at 0.)
      if (!may(re, t)) { if (re.global && !noLink) re.lastIndex = 0; return false; }
      if (!noLink) return re.test(t);
      for (const m of t.matchAll(globalOf(re))) if (!SHOWN_AFTER.test(t.slice(m.index + m[0].length, m.index + m[0].length + 120)) && !ON_THE_SITE.test(t.slice(m.index + m[0].length, m.index + m[0].length + 60))) return true;
      return false;
    };
    HIDDEN.forEach(([code, re, noLink, say]) => { if (!hiddenSeen.has(code) && hides(re, noLink) && !(code === "qr" && QR_FILE.test(t) && !QR_TIED.test(t))) { hiddenSeen.add(code); reasons.push({ tone: "meh", text: say }); } });
  });
  // Addresses written so they can't be followed, over the whole text ("goodrxclaims . com" ends a "sentence" at its dot).
  // A plain dot with spaces counts only before an ending in lower case: "Contact the administrator. US residents..." and
  // "Kroger. Co-pays..." are two sentences.
  // Letters spaced out ("e f t a p a y o u t . c o m") are read joined up, too: a person types them back together.
  const spacedOut = new Set();
  const unspaced = unconfuse(src).replace(/\b(?:[a-z0-9] ){2,}[a-z0-9]\b/gi, w => { const j = w.replace(/ /g, ""); spacedOut.add(j.toLowerCase()); return j; });
  for (const m of unspaced.matchAll(OBFUSCATED_ANY_CASE)) {
    const sep = m[0].slice(m[0].indexOf(m[1]) + m[1].length, m[0].length - m[2].length);
    if (/^\s*\.\s*$/.test(sep) && m[2] !== m[2].toLowerCase() && !spacedOut.has(m[1].toLowerCase()) && !spacedOut.has(m[2].toLowerCase())) continue;
    const host = `${m[1].toLowerCase()}.${m[2].toLowerCase()}`;
    if (STOP.has(m[1].toLowerCase()) || offs.has(host) || offs.has(host.replace(/^www\./, ""))) continue;
    if (!hiddenSeen.has("obf:" + host)) { hiddenSeen.add("obf:" + host); reasons.push({ tone: "meh", text: `“${spacedOut.has(m[1].toLowerCase()) ? host : m[0].trim()}” is a web address written so it can't be checked or followed. Don't type it in; use only the official address.` }); }
  }
  // (G8) A QR code in a notice that links the official site only advises: the site it names is where to file.
  const officialLinked = links.some(l => l.kind === "official");
  // (G9) A request for money, a fee or a share, a secret or an ID that goes somewhere other than the official site (a host
  // or an email address that isn't the settlement's, its claim site, a .gov site or its administrator's; a phone number or
  // a payment app's handle in the same sentence): a scam, whatever else the message says.
  // (G10) Where it goes counts as off-site against a settlement we track (named, or linked by its own site); for one we
  // don't, only a destination suspicious in itself does.
  const trackedCtx = ment.length > 0 || links.some(l => l.kind === "official");
  const off = offsiteAsk(readSentences, links, trackedCtx, S);
  if (off) reasons.push({ tone: "bad", text: `It asks for ${off.what} to go to ${off.dest}, which isn't the official settlement site or its administrator. Real settlements never take money, and take details only on their official site: this is a scam.` });
  // (Not one tied to getting paid or to a detail: "Scan the QR code to receive your payment".)
  const qrTied = hiddenSeen.has("qr") && readSentences.some(t => QR_CODE.test(t) && QR_TIED.test(t));
  if (hiddenSeen.has("qr") && officialLinked && !qrTied) aside.add(QR_SAY);
  const hidden = [...hiddenSeen].some(c => c !== "qr" || !officialLinked || qrTied);
  // Words spelled with letters from another alphabet, text in another language, and text past what the checker reads.
  if (mixedScript(src)) reasons.push({ tone: "bad", text: "Some words mix in letters from another alphabet (such as Cyrillic, Greek or Armenian) or look-alike letters (such as small capitals) that look like English ones. Scams do that to slip past filters." });
  if (HIDDEN_IN_WORD.test(src)) reasons.push({ tone: "bad", text: "Some words have invisible characters hidden inside them. Scams do that to slip past filters." });
  if (DOTTED_WORDS.test(src) && (src.match(DOTTED_WORDS_G) || []).length >= 2) reasons.push({ tone: "meh", text: "Some words are spelled out with dots between their letters (such as \u201cP.a.y\u201d). Scams do that to slip past filters, so we can't check what it asks for." });
  // ("https://official-site.com" + U+202E + "/pot.yap-x": the letters after it show reversed, as "x-pay.top/", so the link
  // reads as another site than the one it opens.)
  if (BIDI_IN_LINK.test(src)) reasons.push({ tone: "bad", text: "A link has a hidden character that shows the letters after it reversed, so what you read isn't the address it opens. Scams do that to disguise links; don't open it." });
  if (src.split(/[.!?\n]+/).slice(0, MAX_SENTENCES).some(unreadable)) reasons.push({ tone: "meh", text: UNREADABLE_SAY });
  if (readSentences.some(foreignSentence)) reasons.push({ tone: "meh", text: "Part of it isn't in English. We can only read English messages, so we can't check what it asks for." });
  if (cut) reasons.push({ tone: "meh", text: whole.length > MAX_TEXT ? `It's very long, so we read only the first ${String(MAX_TEXT).replace(/\B(?=(\d{3})+$)/g, ",")} characters and can't vouch for the rest.`
    : "It's very long once its characters are read out, so we read only the first part and can't vouch for the rest." });
  else if (srcSentences.length > MAX_SENTENCES) reasons.push({ tone: "meh", text: `It's very long, so we read only its first ${String(MAX_SENTENCES).replace(/\B(?=(\d{3})+$)/g, ",")} sentences and can't vouch for the rest.` });
  // The gate (default-deny): every sentence read with each address and phone number replaced by where it leads.
  const recPhones = new Set();
  ment.forEach(m => {
    const r = recText(m.s);
    if (!r.phones) { r.phones = []; peopleStrings(m.s).forEach(([, t]) => r.phones.push(...contactPhones(t))); }
    r.phones.forEach(v => recPhones.add(v));
  });
  const placeOf = l => place.get(keyOf(l)) || "<addr>";
  // A settlement's own name ("Bank of America debit card and ATM disputes") is what the case is about, not an ask.
  const caseNames = ment.flatMap(m => [m.s.name, m.s.short, m.s.caption]).filter(n => typeof n === "string" && n.length >= 10).map(n => [new RegExp(escRe(n), "gi"), n.toLowerCase()]);
  const asciiName = new Map();
  // The administrator of a settlement the message names ("Questions? Contact the Settlement Administrator, Angeion
  // Group.", "c/o Angeion Group") is who a real notice sends questions to: read as "the settlement administrator".
  const adminNames = [...new Set(ment.flatMap(m => { const a = adminOf(m.s); return [typeof m.s.administrator === "string" ? m.s.administrator : null, a ? a[1] : null]; })
    .filter(n => typeof n === "string" && n.trim().length >= 3).map(n => n.trim().replace(/[,.]?\s+(?:llc|inc|ltd|l\.l\.c|co)\.?$/i, "")))].sort((a, b) => b.length - a.length)
    .map(n => [new RegExp(String.raw`\b${escRe(n)}(?:,?\s+(?:llc|inc|ltd|l\.l\.c)\.?)?(?![\w@.-]{0,60}\.[a-z])`, "gi"), n.toLowerCase()]);
  // (A name in plain ASCII is replaced only in a text that holds it, ignoring case: one pattern a name over a long text
  // read every name of every settlement it names.)
  const unname = t => {
    let x = t, low = null;
    for (const [list, by] of [[caseNames, "the case"], [adminNames, "the settlement administrator"]]) for (const [re, lit] of list) {
      let ascii = asciiName.get(lit);
      if (ascii === undefined) { ascii = /^[\x00-\x7f]*$/.test(lit); asciiName.set(lit, ascii); }
      if (ascii) { if (low === null) low = x.toLowerCase(); if (!low.includes(lit)) continue; }
      // (A case's name is plain ASCII text: it's replaced where the lowercased text holds it, as its pattern would, without
      // running the pattern. Lowercasing keeps every character where it was and makes an ASCII letter only of an ASCII
      // letter, except for "İ" and the Kelvin sign: a text with either is read by the pattern.)
      if (ascii && by === "the case" && !/[\u0130\u212a]/.test(x)) {
        let out = "", outLow = "", from = 0;
        for (let k = low.indexOf(lit); k >= 0; k = low.indexOf(lit, from)) { out += x.slice(from, k) + by; outLow += low.slice(from, k) + by; from = k + lit.length; }
        // (The lowercased text changes the same way: "the case" is already lowercase.)
        x = out + x.slice(from); low = outLow + low.slice(from);
        continue;
      }
      // ("Kroll Settlement Administration, LLC. If you chose...": the full stop after "LLC" still ends the sentence.)
      const y = x.replace(re, (m, ...a) => { const at = a[a.length - 2], src = a[a.length - 1]; return by + (/\.$/.test(m) && /^(?:\s*$|\s+[A-Z])/.test(src.slice(at + m.length, at + m.length + 3)) ? "." : ""); });
      if (y !== x) { x = y; low = null; }
    }
    return x;
  };
  const gift = ment.some(m => (m.strong || ment.length === 1) && /\b(?:gift|prepaid) cards?\b/i.test([m.s.name, m.s.short].concat(m.s.aliases || []).join(" ")));
  // What the settlement's own information says the claim form needs ("Your iPhone's serial number", "The Notice ID and
  // Confirmation Code"), word by word, for the gate to read "You will need your device's serial number" against; and the
  // company's names, for "Log in to your Kroger account".
  const needWords = new Set(), collectWords = new Set(), brands = new Set(companyBrands), collectList = [];
  ment.filter(m => m.strong || ment.length === 1).forEach(m => {
    const rt = recText(m.s);
    if (!rt.need) {
      const r = m.s, list = v => (Array.isArray(v) ? v : []), nw = [], cl = [], cw = [];
      [].concat(list(r.needs), list(r.whosIn), [r.proofDetail], list(r.ready).flatMap(f => (f && typeof f === "object" ? [f.label, f.help] : [])))
        .filter(x => typeof x === "string").forEach(x => words(x).forEach(w => { if (!G_LINK_WORD.has(w)) nw.push(stem(w)); }));
      [].concat(list(r.needs), [r.proofDetail], list(r.ready).flatMap(f => (f && typeof f === "object" ? [f.label, f.help] : [])))
        .filter(x => typeof x === "string").forEach(x => { cl.push(x); words(x).forEach(w => cw.push(stem(w))); });
      rt.need = { nw, cl, cw, brands: list(r.aliases).filter(a => typeof a === "string").map(a => a.toLowerCase().replace(/[^a-z0-9]/g, "")) };
    }
    rt.need.nw.forEach(w => needWords.add(w)); rt.need.cl.forEach(x => collectList.push(x)); rt.need.cw.forEach(w => collectWords.add(w)); rt.need.brands.forEach(b => brands.add(b));
  });
  const clKey = collectList.join("\u0001");
  if (!om.lines.has(clKey)) om.lines.set(clKey, docLines(collectList));
  const collectLines = om.lines.get(clKey);
  // The record's own text as the gate reads it, each address said as where it leads in this message: kept for the next
  // message about the same records, and used again only while every address in it still leads to the same place.
  let gateOwn = null;
  if (om.gate && om.gate.deps.every(([k, v]) => (place.get(k) || "<addr>") === v)) gateOwn = om.gate.own;
  else {
    const deps = [], placeRec = l => { const k = keyOf(l), v = place.get(k) || "<addr>"; deps.push([k, v]); return v; };
    gateOwn = ownSet(sentencesOf(gateSubst(nameAdmins(unname(ownJoined)), placeRec, recPhones)).join("\n"));
    om.gate = { deps, own: gateOwn };
  }
  const gated = gateFails(gateSubst(nameAdmins(unname(src)), placeOf, recPhones), gateOwn, { gift, needWords, collectWords, collectLines, brands });
  // (The request reader reads the case's and the administrator's names as names, in the message and the record's text.)
  // (Only what stands in front of "Settlement Administrator" and the like is read as a name: a case's own name elsewhere
  // ("your Bank of America online banking") is read as written.)
  // (And a settlement's own name holding a word scams use, "Vanilla gift cards (CA)", "Nonbank ATM fees", is read as "the
  // case" wherever it stands; a name the record lists as another name for it, only before "settlement" or "lawsuit". Not a
  // bank's name alone: "your Bank of America online banking" is a login.)
  if (om.riskNames === undefined) {
    const lits = new Set(), alts = new Set();
    ment.forEach(m => {
      [m.s.name, m.s.short, m.s.caption].forEach(n => { if (typeof n === "string" && n.length >= 8 && RISK_NAME.test(n.toLowerCase())) lits.add(fold(n)); });
      (Array.isArray(m.s.aliases) ? m.s.aliases : []).forEach(a => { if (typeof a === "string" && a.length >= 6 && RISK_NAME.test(a.toLowerCase())) alts.add(fold(a)); });
    });
    // (One pattern for all of them, longest first, read once a sentence.)
    const byLen = set => [...set].sort((a, b) => b.length - a.length).map(escRe);
    om.riskNames = lits.size || alts.size ? new RegExp([...byLen(lits)].concat(alts.size ? [String.raw`\b(?:${byLen(alts).join("|")})(?=\s+(?:settlements?|class actions?|lawsuits?|litigation|case)\b)`] : []).join("|"), "g") : null;
  }
  const riskNames = om.riskNames;
  const renameRisk = x => x.replace(riskNames, "the case");
  const rename = x => { const y = riskNames ? renameRisk(x) : x; return y.includes("settlement ") || y.includes("claims ") || y.includes("claim ") || y.includes("class action ") ? nameAdmins(y) : y; };
  if (!om.ownN) om.ownN = ownSet(sentencesOf(ownJoined).map(rename).join("\n"));
  // (G10) For a settlement we don't track, its own addresses: an email on the domain of the site the message links. (For
  // one we track, a detail sent by email is read as before.)
  const siteHosts = links.filter(l => !l.email && (l.kind === "official" || l.kind === "admin" || (!trackedCtx && l.kind === "unknown"))).map(l => l.host.replace(/^www\./, ""));
  const ownMails = siteHosts.length && !trackedCtx ? links.filter(l => l.email && siteHosts.some(h => onHost(l.host, h) || onHost(h, l.host))).map(l => `${l.email}@${l.host}`.toLowerCase()) : [];
  const asks = scanRequests(src, { own: om.ownN, rename, documented: t => detailDocumented(collectLines, t), ownMails }), asked = new Set(asks.filter(x => !x.negated).map(x => x.a.code));
  // Postage to mail a paper claim form is what mailing a form costs: said, but it doesn't keep a match from showing.
  if (asked.has("postage")) { asked.delete("postage"); aside.add(ASKS.postage.text); }
  // (G8) Given a tracked settlement named by its case number or site, every link official and nothing hidden, only a risk
  // element keeps the green verdict away: paying or owing, a detail asked for anywhere but the official site, the payment
  // or the claim tied to a step off it, a loss threatened within hours, an address that isn't official. What only advises
  // is said, and doesn't: a number to call or text that nothing ties to those, a code entered on the official site, a
  // phone number or a mailing address we can't check, a detail that goes on the official claim form.
  for (const c of ADVISE_ASKS) if (asked.has(c)) { asked.delete(c); aside.add(ASKS[c].text); }
  // ("Send your Social Security number by reply" says which detail; the gate's "It mentions your Social Security number"
  // would say it twice.)
  // A step whose only part the checker can't place is an address that has its own reason ("File a claim at
  // www.northwinddatasettlement.com") says nothing more.
  const tracked = !!h;
  const askIsAddr = !!gated.ask && /<addr>/.test(gated.ask) && gateAllowed(gated.ask.replace(/<addr>/g, "<site>"), { gift, needWords, collectWords, collectLines, brands });
  // ("Call ... to get paid" said by the request reader already says the callback reason.)
  // (What keeps the green verdict away is said first: advice comes after it, within the three said.)
  gated.filter(code => !(/^ids(?:form)?$/.test(code) && asked.has("byreply")) && !(code === "ask" && askIsAddr) && !(code === "callmoney" && asked.has("phone")))
    .sort((a, b) => ADVISE_GATE.has(a) - ADVISE_GATE.has(b)).slice(0, 3).forEach(code => {
    // The step the gate couldn't place is quoted in its own reason, in place of the general one.
    reasons.push({ tone: "meh", text: code === "ask" ? (gated.ask ? askSay(gated.ask, src, tracked) : `It asks you to do something we can't check. ${ASK_END(tracked)}`) : GATE_SAY[code] });
    if (ADVISE_GATE.has(code)) aside.add(GATE_SAY[code]);
  });
  // "Send your Social Security number by reply" already names the detail it wants, so the softer reasons for that
  // same detail ("Asks for your Social Security number", "date of birth", "bank details") would say it twice.
  const SAID_BY_REPLY = new Set(["ssn", "identity", "bankdetails", "detail"]);
  asks.forEach(({ a, negated }) => {
    if (negated) { if (a.good) reasons.push({ tone: "good", text: a.good }); }
    else if (!(asked.has("byreply") && SAID_BY_REPLY.has(a.code)) && !(a.code === "callnum" && gated.includes("callmoney"))) reasons.push({ tone: a.tone, text: a.text });
  });
  if (!gated.includes("phone") && !gated.includes("callmoney") && !asked.has("phone") && !asked.has("callnum") && !asked.has("byphone") && phoneIn(fold(src))) { reasons.push({ tone: "meh", text: HELPLINE_SAY }); aside.add(HELPLINE_SAY); }
  const names = ms => ms.slice(0, 4).map(m => m.s.short).join(", ");
  if (strongM.length) {
    const also = ment.filter(m => m.s !== strongM[0].s);
    reasons.unshift({ tone: "good", text: `It names a real settlement we list, ${strongM[0].s.short}, by its ${strongM[0].why.filter(w => !w.startsWith("the words")).join(" and ")}.${also.length ? ` It also mentions ${names(also)}.` : ""}` });
  } else if (ment.length === 1) reasons.unshift({ tone: "meh", text: `It may be about ${ment[0].s.short} (it uses ${ment[0].why.join(", ")}), but it doesn't give the case number or the official website, so we can't confirm it.` });
  else if (ment.length > 1) reasons.unshift({ tone: "meh", text: `It mentions ${ment.length} settlements we list (${names(ment)}), but gives no case number or official website, so we can't tell which one, if any, it's really about.` });
  else if (/\b(?:case|civil action|docket)\s*(?:no\.?|number|#)|\b\d{1,2}:\d{2}-?[a-z]{2,4}-?\d{1,6}\b/i.test(src)) reasons.unshift({ tone: "meh", text: "It names a case that isn't one of the settlements we list, so we can't check it against an official site. Look up the case number on the court's website yourself before clicking anything." });
  else reasons.unshift({ tone: "meh", text: "It isn't one of the settlements we list, and it doesn't name a case number. A real notice names the court and the case number; look those up yourself before clicking anything." });
  if (subject && !links.length && (strongM.length || ment.length === 1)) reasons.push({ tone: "meh", text: `No links found${strongM.length ? ", and anyone can copy a case number, so we can't confirm it" : ""}. To file, type the official address yourself: ${h || "the official site isn't up yet"}.` });
  const bad = reasons.some(r => r.tone === "bad"), meh = reasons.some(r => r.tone === "meh" && !aside.has(r.text) && !/mentions \d+ settlements|No links found/.test(r.text));
  // "Points to the official site of a settlement we list" needs: the real case named, a link to its official site,
  // every link going there (or to a .gov site, the administrator, or a site the settlement is about), nothing hidden, nothing asked for at all, and
  // nothing the checker couldn't place (an amount, a phone number to call, a detail, an action, another language).
  // Under all the patterns, scanRequests' last net withholds it for any sentence that tells the reader to do something
  // with money, a card, an account, a code or an ID that nothing placed: the green verdict is never the default.
  // A case number alone is public, and copying it is how a scam borrows a real case.
  const kind = bad ? "scam" : strongM.length && !meh && !asked.size && links.some(l => l.kind === "official") && links.every(l => l.fine) ? "real" : "unclear";
  if (kind === "real" && G_POSTAL.test(fold(src))) reasons.push({ tone: "meh", text: ADDRESS_SAY });
  if (kind === "unclear" && strongM.length && !meh && links.length && !links.some(l => l.kind === "official")) reasons.push({ tone: "meh", text: `None of its links go to the official site${h ? ` (${h})` : ""}, so we can't confirm it.` });
  // Once a red reason says what the message asks for (to pay, to use a payment app or a gift card, a card, a password, a
  // code, details by reply or by phone), the vaguer orange ones about the same things say it again: they go. What's
  // left says something else (a look-alike address, a free email account, a link we can't see, what it may be about).
  if (kind === "scam" && reasons.some(r => r.tone === "bad" && BAD_ASK_TEXTS.has(r.text))) {
    for (let i = reasons.length - 1; i >= 0; i--) if (reasons[i].tone === "meh" && (GENERIC_MEH.has(reasons[i].text) || /^It asks you to (?:\u201c|do something we can't check)/.test(reasons[i].text))) reasons.splice(i, 1);
  }
  // Lead with what decided the verdict, each reason once.
  const said = new Set();
  for (let i = reasons.length - 1; i >= 0; i--) { if (said.has(reasons[i].text)) reasons.splice(i, 1); else said.add(reasons[i].text); }
  const order = kind === "scam" ? { bad: 0, meh: 1, good: 2 } : kind === "real" ? { good: 0, meh: 1, bad: 2 } : { meh: 0, bad: 1, good: 2 };
  reasons.sort((a, b) => order[a.tone] - order[b.tone]);
  // Everything checks out but a phone number or a mailing address we can't check: still "couldn't check" (kind
  // "unclear"), but the headline says what did check, and the subline warns as the green verdict's does.
  // Or everything checks out but one instruction the gate couldn't place (and perhaps a phone number or an address):
  // the headline says what did check, the reason quotes the instruction, and the subline warns.
  const contactSay = new Set([GATE_SAY.phone, GATE_SAY.postal, ASKS.callnum.text]), askText = gated.ask ? askSay(gated.ask, src, tracked) : `It asks you to do something we can't check. ${ASK_END(tracked)}`;
  const onlyThese = say => kind === "unclear" && strongM.length > 0 && !hidden && links.some(l => l.kind === "official") && links.every(l => l.fine) &&
    [...asked].every(c => c === "callnum") && reasons.every(r => r.tone !== "meh" || aside.has(r.text) || say.has(r.text) || /mentions \d+ settlements|No links found/.test(r.text));
  // (Since G8 a phone number or an address we can't check only advises, so "with contact details we can't check" is no
  // longer an outcome of its own: such a message gets the green verdict, with the advice said.)
  const askOnly = !!gated.ask && ASK_MILD.test(gated.ask) && !ASK_SPICY.test(gated.ask) && onlyThese(new Set([...contactSay, askText])) && reasons.some(r => r.text === askText);
  const headline = kind === "scam" ? WORDING.scam : kind === "real" ? WORDING.real : askOnly ? WORDING.realAsk : WORDING.unclear;
  const subline = kind === "real" || askOnly ? WORDING.realSub : null;
  const contactAdvised = [GATE_SAY.phone, GATE_SAY.address, ASKS.callnum.text, HELPLINE_SAY].some(t => aside.has(t)) || reasons.some(r => r.text === ADDRESS_SAY);
  const advice = kind === "scam" ? `Don't tap its links, reply or pay anything. ${WORDING.never}${h ? ` The real ${subject.short} settlement site is ${h}. Type it into your browser yourself.` : ""}`
    : kind === "real" ? `${WORDING.never} Type ${h || "the official address"} into your browser yourself rather than tapping a link, and file only there.${contactAdvised ? " Call or write only with the phone number and address the official site gives." : ""}`
    : askOnly ? `${WORDING.never} Type ${h} into your browser yourself rather than tapping a link, and do only what the official site tells you there.`
    : links.length && links.every(l => l.kind === "own") && !hidden && !asked.size
      ? `Its links go to Classback's own site. File only on each settlement's official site. ${WORDING.never}`
    : `${links.length || hidden ? "Don't enter information through its links." : "Don't call, reply or send anything it asks for."} ${WORDING.never}${h ? ` If it's about ${subject.short}, the official site is ${h}; type it yourself.` : " Search for the company's settlement on Classback, or look up the case on the court's website."}`;
  return { kind, headline, subline, advice, reasons, links, mentions: ment };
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
    // The address at the end of the line is in its last word (a pattern over the whole line went back through every
    // "www." in a long one).
    const lastWord = prev.split(/\s+/).pop(), url = lastWord.match(SCAN_URL_END), first = cur.split(" ")[0];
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
// The title (the calendar's SUMMARY, which alerts and lock screens show) never names the settlement: a case name (a
// behavioral health clinic, a dialysis provider, a genetic test) can say something private. The name is in the notes.
// A claim form opens "by" its date, as the website and the check say it: the date is the latest it's due to open.
// UIDs stay as they were, so re-adding a file updates the same events.
const CALENDAR_TITLES = {
  deadline: "Settlement claim deadline (Classback)",
  opens: "Settlement claim form opens by this date (Classback)",
  update: "Settlement: last day to update your details (Classback)",
  redeem: "Settlement payment: redeem it by today (Classback)"
};
function settlementEvents(s, today) {
  const st = effStatus(s, today), out = [];
  const add = (date, kind, what, alarms) => {
    if (!isDay(date) || date < today) return;
    const description = [`${what}: ${s.name} settlement.`, s.officialUrl ? `File on the official site: ${s.officialUrl}` : "",
      "Confirm the date on the official settlement site; it can change. Added from Classback, an independent guide."].filter(Boolean).join("\n\n");
    out.push({ uid: `${s.id}-${kind}@claimwell`, date, title: CALENDAR_TITLES[kind], description, url: s.officialUrl || null, alarms });
  };
  if (st === "soon") add(s.opens, "opens", "Claim form opens by this date", [0]);
  if (st === "open" || st === "soon") add(s.deadline, "deadline", "Claim deadline", [7, 1]);
  if (st === "auto") add(s.deadline, "update", "Last day to update your details", [7]);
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

return { isoDay, daysBetween, isDay, addDays, effStatus, unconfirmed, fold, words, stems, validate, checkRecord, loadDocument, newerDocument, LIST_LIMITS, TOO_FEW, siteHosts, checkDownload, qkey, screenAnswers, verdict,
  eligibility, stateFits, classify, stateOptions, doorsFor, topicOptions, steps, pickName, pickerGroups, pickedIds, checkPath, checkSteps, STATE_VERSION, blankState, sanitizeState, finishState,
  parseMoney, estLabel, paperwork, PAPERWORK_LEVELS, buildIndex, search, editDistance, findLinks, scanRequests, mentions, analyzeMessage, warmUp, needAudit, tidyScan,
  peopleStrings, plainTextProblem, contactDetails, newContacts,
  settlementEvents, calendarFile, CALENDAR_TITLES, US_STATES, isStateCode, stateCode, zip5, zipPlace, zipFill, zipMismatch,
  VER, verLine, URGENT_DAYS, newDoors };
});
