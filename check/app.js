/* frame:start */
if (window.top !== window.self) (function () {
  try { window.top.location.replace(window.location.href); } catch (e) { /* a cross-origin parent can block this */ }
  var note = document.createElement("main"), p = document.createElement("p"), a = document.createElement("a");
  note.setAttribute("style", "max-width:34em;margin:64px auto;padding:0 20px;font:16px/1.5 system-ui,sans-serif");
  p.textContent = "This Classback page was opened inside another website. To keep you safe, it only works in its own tab.";
  a.href = window.location.href; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Open Classback in a new tab";
  note.appendChild(p); note.appendChild(a);
  document.body.textContent = "";
  document.body.appendChild(note);
  throw new Error("Classback doesn't run inside another site's frame.");
})();
/* frame:end */
(function () {
"use strict";
const E = window.ClaimwellEngine;
const TODAY_ISO = E.isoDay(new Date());
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const fmt = s => { const d = new Date(s + "T00:00:00"); return `${MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };
const short = s => { const d = new Date(s + "T00:00:00"); return `${MON[d.getMonth()]} ${d.getDate()}`; };
const monYear = s => { const d = new Date(s + "T00:00:00"); return `${MON[d.getMonth()]} ${d.getFullYear()}`; };
const daysUntil = s => E.daysBetween(TODAY_ISO, s);
const money = n => { n = Number(n); return "$" + n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
const STATES = { AL:"Alabama",AK:"Alaska",AZ:"Arizona",AR:"Arkansas",CA:"California",CO:"Colorado",CT:"Connecticut",DE:"Delaware",FL:"Florida",GA:"Georgia",HI:"Hawaii",ID:"Idaho",IL:"Illinois",IN:"Indiana",IA:"Iowa",KS:"Kansas",KY:"Kentucky",LA:"Louisiana",ME:"Maine",MD:"Maryland",MA:"Massachusetts",MI:"Michigan",MN:"Minnesota",MS:"Mississippi",MO:"Missouri",MT:"Montana",NE:"Nebraska",NV:"Nevada",NH:"New Hampshire",NJ:"New Jersey",NM:"New Mexico",NY:"New York",NC:"North Carolina",ND:"North Dakota",OH:"Ohio",OK:"Oklahoma",OR:"Oregon",PA:"Pennsylvania",RI:"Rhode Island",SC:"South Carolina",SD:"South Dakota",TN:"Tennessee",TX:"Texas",UT:"Utah",VT:"Vermont",VA:"Virginia",WA:"Washington",WV:"West Virginia",WI:"Wisconsin",WY:"Wyoming",DC:"District of Columbia",PR:"Puerto Rico",GU:"Guam",VI:"U.S. Virgin Islands" };
// How each settlement was checked. The engine's shared map (the website and the app use the same words) wins when it
// has one; these are the same words for an engine that doesn't yet. Checks are automated: never a claim that a person
// reviewed anything.
const VER_WORDS = {
  official: { label: "Official site", short: "Checked against the official settlement site" },
  partial: { label: "Partly checked", short: "Checked against official sources, but not every page of the official settlement site could be read" },
  secondary: { label: "Secondary source", short: "Details come from a settlement tracker, not the official site. Confirm them before filing" }
};
function ver(k) {
  const own = VER_WORDS[k] || VER_WORDS.partial, m = (E.VER && E.VER[k]) || own;
  const words = m.short || own.short;
  return { label: String(m.label || own.label),
    text: d => (typeof words === "function" ? String(words(d)) : `${String(words).replace(/\.$/, "")}. Last checked ${fmt(d)}.`) };
}
// "Closing soon": one threshold, the engine's when it exports it (the website and the app use the same one).
const URGENT_DAYS = typeof E.URGENT_DAYS === "number" && E.URGENT_DAYS > 0 ? E.URGENT_DAYS : 14;
const STALE_DAYS = 7;       // a record not re-checked in a week gets a visible warning on its card
const STALE_FILE_DAYS = 2;  // the daily refresh should never leave the whole list older than this
const RM = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);

/* ---------- data and saved state ---------- */
let S = [], DOC = null, IX = null, TOPICS = [], TOPIC_LABEL = {}, PAYS = [];
// Saved answers keep their old key, so what earlier versions saved still loads.
const KEY = "claimwell-live-v3", OLD_KEY = "claimwell-live-v2";
// "off" once the person turns "Save my answers on this device" off: from then on everything lives in this tab only
// (sessionStorage), not saved for a later visit. (A browser that restores a closed tab can bring that back with it, so
// the page never promises it's gone when the tab closes.) The flag itself holds nothing personal.
const PREF_KEY = "classback-save";
// What the engine's saved-state check doesn't carry yet: claims filed by mail (date mailed, tracking number).
const EXTRA_KEY = "classback-check-extra";
// PINs and confirmation codes from a notice: kept in this tab only, never with the saved answers.
const SECRET_KEY = "classback-check-secrets";
// The site's newsletter card note (claimwell-site/assets/newsletter-card.js): "signed-up" once any newsletter form is
// sent. On the site's other pages site.js writes it; this page doesn't load site.js, so a sign-up here writes it below.
// It holds nothing personal and is never sent anywhere; "Erase everything on this device" removes it too.
const NL_KEY = "classback-newsletter-card";
// Saved answers not opened for longer than this are erased the next time the page is opened. Nothing can erase them
// before then (no code runs while the page is closed), so the page says it that way.
const EXPIRE_DAYS = 180;
const storage = name => { try { return window[name] || null; } catch (e) { return null; } };
const LS = storage("localStorage"), SS = storage("sessionStorage");
const getItem = (st, k) => { try { return st ? st.getItem(k) : null; } catch (e) { return null; } };
const setItem = (st, k, v) => { try { if (st) st.setItem(k, v); } catch (e) { /* full or blocked: nothing more to do */ } };
const delItem = (st, k) => { try { if (st) st.removeItem(k); } catch (e) { /* blocked */ } };
const readJSON = (st, k) => { try { return JSON.parse(getItem(st, k) || "null"); } catch (e) { return null; } };  // corrupt: as if empty
let remember = getItem(LS, PREF_KEY) !== "off";
let P = E.blankState();
let X = { mail: {} };
function readSaved() {
  const where = remember ? [[LS, KEY], [LS, OLD_KEY]] : [[SS, KEY]];
  for (const [st, k] of where) { const raw = readJSON(st, k); if (raw) return raw; }
  return null;
}
// A PIN or a notice's confirmation code: the record says so (ready[].secret), or, for records from before that field,
// its label does. Shown masked, and never written anywhere that outlives this tab.
// A card or account number counts too (a gift card's number is as good as its money).
const SECRET_RE = /\bpin\b|confirmation code|passcode|password|\bcard numbers?\b|\baccount numbers?\b/i;
const isSecretField = f => f.secret === true || (f.secret !== false && SECRET_RE.test(`${f.label} ${String(f.key).replace(/_/g, " ")}`));
let SECRET = new Set();
const secretId = (sid, k) => sid + "\n" + k;
function splitSecrets(sheet) {
  const keep = {}, secrets = {};
  Object.keys(sheet || {}).forEach(sid => {
    const o = sheet[sid] || {}; keep[sid] = {};
    Object.keys(o).forEach(k => { if (SECRET.has(secretId(sid, k))) { if (o[k]) (secrets[sid] ||= {})[k] = o[k]; } else keep[sid][k] = o[k]; });
  });
  return { keep, secrets };
}
// The Check tab (or Quick check) shows the start of the check without moving the person (goHome). Until they move on
// from the start ("Continue with 3", "Take the full check", Back or Forward to a question or the results, "Pick up
// where you left off", Start over), what's saved is still where they were (ui.homePlace), so a later visit opens there: on that question, or
// on the results with their welcome back. A look at the letter checker from the start ("Yes, I got one") keeps it too.
const keptPlace = () => ui.homeFrom && ui.homePlace && !P.done && !ui.newOnly && atStart() ? ui.homePlace : null;
let saveT;
const save = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 150); };
function saveNow() {
  clearTimeout(saveT);
  const { keep, secrets } = splitSecrets(P.sheet), st = remember ? LS : SS;
  setItem(st, KEY, JSON.stringify(Object.assign({}, P, keptPlace(), { sheet: keep })));
  setItem(st, EXTRA_KEY, JSON.stringify(X));
  if (Object.keys(secrets).length) setItem(SS, SECRET_KEY, JSON.stringify(secrets)); else delItem(SS, SECRET_KEY);
}
function eraseSaved() { [LS, SS].forEach(st => [KEY, OLD_KEY, EXTRA_KEY, SECRET_KEY].forEach(k => delItem(st, k))); }
// Turning saving off moves everything into this tab and removes it from the browser's lasting storage; on, the reverse.
function setRemember(on) {
  remember = on;
  if (on) { delItem(LS, PREF_KEY); [KEY, EXTRA_KEY].forEach(k => delItem(SS, k)); }
  else { setItem(LS, PREF_KEY, "off"); [KEY, OLD_KEY, EXTRA_KEY].forEach(k => delItem(LS, k)); }
  saveNow();
}
// The extras, read as warily as the engine reads the rest: known fields only, short strings, real dates.
function cleanExtra(raw) {
  const out = { mail: {} };
  if (raw && typeof raw === "object" && raw.mail && typeof raw.mail === "object") Object.keys(raw.mail).forEach(sid => {
    const m = raw.mail[sid];
    if (!/^[a-z0-9-]{1,80}$/.test(sid) || !m || typeof m !== "object") return;
    out.mail[sid] = { on: m.on === true, date: E.isDay(m.date) ? m.date : "", track: typeof m.track === "string" ? m.track.slice(0, 60) : "" };
  });
  return out;
}
const ui = { firstVisit: true, open: new Set(), sheetOpen: new Set(), q: "", letter: "", letterResult: null, scan: null, newIds: new Set(), returning: false, prevVisit: null, zipAuto: null,
  prevSeen: null, newOnly: false, newChecked: false, fromCheck: false, more: new Set(), entered: new Set(), justFiled: null, freshFiled: null, expired: null, reveal: new Set(), searchSaid: "", tallySaid: -1, step: null, searchN: 0,
  lastPct: null, navDir: null, noticeOpen: false, navHash: null, routeHash: "", ruledOpen: false, homeFrom: null, homePlace: null, bannerSeen: false, broadShown: false,
  pickQ: "", pickN: 0, pickSaid: "", pickKept: new Set() };  // the names step: what's in its search box (never saved), and what was tapped
let BYID = new Map();
const byId = id => BYID.get(id);
const filedRec = id => P.filed.find(f => f.sid === id);
const effStatus = s => E.effStatus(s, TODAY_ISO);
const classify = () => E.classify(S, P, TODAY_ISO);
const openCount = () => S.filter(s => effStatus(s) === "open").length;
// The check leaves out settlements we couldn't re-confirm lately (engine.js unconfirmed); the line under it says so.
// The open settlements the check asks about. This line counts them, and so does "Ask me about the other 50 open ones" on
// the results (othersBtn), so the two always agree. The check also asks about the few not open yet or paying by
// themselves; neither number counts those.
const openInCheck = () => S.filter(s => effStatus(s) === "open" && !E.unconfirmed(s));
const checkCovers = () => {
  const n = openInCheck().length, all = openCount();
  return n === all ? `The check covers all ${all} open settlements on Classback.`
    : `The check covers ${n} of the ${all} open settlements on Classback. It leaves out ${all - n} we couldn't re-confirm lately; search still shows ${all - n === 1 ? "it" : "them"}.`;
};
// The possible matches in My claims: the check's, and any found earlier that we couldn't re-confirm since (its card says
// when it was last checked).
const myMatches = C => C.matches.concat(C.unconfirmed.filter(r => r.e.kind === "likely" || r.e.kind === "possible")).map(r => r.s);
// Easiest first: claims before automatic payments, then by paperwork (Easy, Moderate, Thorough), the quickest, the soonest.
const easyFirst = (a, b) => ((effStatus(a) === "auto") - (effStatus(b) === "auto")) || (paper(a).rank - paper(b).rank) || (a.effort.minutes - b.effort.minutes) || (a.deadline || "9999").localeCompare(b.deadline || "9999");
const byDeadline = (a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999") || easyFirst(a, b);
// Closing soon: still open, not filed, and the deadline within URGENT_DAYS.
const isUrgent = s => effStatus(s) === "open" && !filedRec(s.id) && !!s.deadline && daysUntil(s.deadline) <= URGENT_DAYS;
// The class period in months, when the door's own note doesn't already give the years.
function periodNote(s) {
  const cp = s.classPeriod, note = (s.door && s.door.note) || "";
  if (!Array.isArray(cp) || !E.isDay(cp[0]) || !E.isDay(cp[1]) || /\b(19|20)\d{2}\b/.test(note)) return "";
  return `${monYear(cp[0])} to ${monYear(cp[1])}`;
}
// Why a settlement is on the list: what it covers (the door's note and the class period), never just the answer back.
// The answer comes first, as it was asked, because a note alone ("Claim denied between May 2023 and Jul 2026") doesn't
// say whose claim or what; the class period isn't repeated when the answer already gives the years.
function coverLine(s) {
  const d = s.door || {}, label = String(d.label || "").trim();
  const period = /\b(19|20)\d{2}\b/.test(label) ? "" : periodNote(s);
  const covers = [d.note, period].filter(Boolean).join(", ");
  return [label, covers].filter(Boolean).join(" · ");
}
function whyText(row) {
  const { s, e } = row;
  const covers = coverLine(s);
  if (e.kind === "likely") return { tone: "", text: "From your answers, you may be included" };
  if (e.kind === "ruled_out") return { tone: "out", text: "Ruled out by your answers: " + e.reason };
  if (e.kind === "unsure") return { tone: "unsure", text: P.door[s.id] === "unsure" && covers ? `You weren't sure: ${covers}` : "Some answers were \"not sure\"" };
  return { tone: "", text: P.door[s.id] === "yes" && covers ? covers : "From your answers" };
}

/* ---------- card pieces ---------- */
// Where a settlement stands: a coloured dot beside plain words (chip), and a line about the date (when).
function statusParts(s) {
  const es = effStatus(s), f = filedRec(s.id);
  if (f) return { chip: `<span class="chip filed">Filed ${short(f.filedOn)}</span>`, when: "Tracking in My claims" };
  if (es === "auto") return { chip: `<span class="chip auto">Paid automatically</span>`, when: s.deadline && daysUntil(s.deadline) >= 0 ? `No claim needed · update details by ${fmt(s.deadline)}` : "No claim needed" };
  // Closed in the list though its deadline is ahead: Classback stopped listing it (publish.py), and claims may still be open.
  if (es === "ended" && s.deadline && daysUntil(s.deadline) >= 0) return { chip: `<span class="chip ended">Not listed as open</span>`, when: `Claim deadline ${fmt(s.deadline)}` };
  if (es === "ended") return { chip: `<span class="chip ended">Closed</span>`, when: s.deadline ? `Deadline was ${fmt(s.deadline)}` : "No longer taking claims" };
  if (es === "soon") return { chip: `<span class="chip notyet">Claim form not open yet</span>`, when: `Opens by ${fmt(s.opens)}` };
  if (!s.deadline) return { chip: `<span class="chip open">Open</span>`, when: "No deadline listed; check the official site" };
  const d = daysUntil(s.deadline), left = d === 0 ? "Last day" : `${d} day${d === 1 ? "" : "s"} left`;
  return { chip: d <= URGENT_DAYS ? `<span class="chip soonish">Closing soon · ${left}</span>` : `<span class="chip open">${left}</span>`, when: `Deadline ${fmt(s.deadline)}` };
}
const SVG_PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.4-5.5-6.4-10.9a6.4 6.4 0 0 1 12.8 0C18.4 15.5 12 21 12 21z"/><circle cx="12" cy="10.1" r="2.3"/></svg>';
const SVG = d => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${d}</svg>`;
const ICON = {
  mail: SVG('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'),
  find: SVG('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
  back: SVG('<path d="M15 18l-6-6 6-6"/>'),
  next: SVG('<path d="M9 6l6 6-6 6"/>'),
  check: SVG('<path d="M6 12.5l4 4 8-9"/>'),
  share: SVG('<path d="M12 3v12"/><path d="M7.5 7.5L12 3l4.5 4.5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>'),
  cal: SVG('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>')
};
const okMark = (draw, sm) => `<span class="okmark${sm ? " sm" : ""}${draw ? " draw" : ""}" aria-hidden="true">${ICON.check}</span>`;
// The claim form's own address when the record has one, and only on the official site's host or one of its claim
// hosts (the contract's rule, checked here again); otherwise the official site.
const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch (e) { return ""; } };
const httpsUrl = u => typeof u === "string" && /^https:\/\/[^\s<>"]+$/.test(u);
const fileUrl = s => (httpsUrl(s.claimUrl) && E.siteHosts(s).includes(hostOf(s.claimUrl)) ? s.claimUrl : httpsUrl(s.officialUrl) ? s.officialUrl : "");
const officialLink = (s, primary, text, big) => s.officialUrl && /^https:\/\//.test(s.officialUrl) ? `<a class="btn ${big ? "big" : "sm"} ${primary ? "primary" : ""}" href="${esc(big ? fileUrl(s) : s.officialUrl)}" target="_blank" rel="noopener noreferrer">${esc(text || "Official site")} <span aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span></a>` : `<span class="help">Official site not launched yet</span>`;
// On a result: straight to the claim form, or to the official site when the record has no form of its own (or takes claims
// by mail only). A secondary button: checking who's included comes first. A site that rejects older browsers says so
// beside it, as the settlement's own page does.
function officialForm(s) {
  const url = fileUrl(s);
  if (!url) return "";
  const form = url === s.claimUrl && !(s.filing && s.filing.mailOnly === true);
  return `<a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Official ${form ? "form" : "site"} <span aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span></a>`;
}
// The paperwork level (Easy, Moderate, Thorough) in the engine's words, as in the app and on the website.
const paper = s => E.paperwork(s) || E.paperwork({ paperwork: { level: "moderate", docsRaise: false } });
// The paperwork level as a dot and its word, with the time it takes ("Easy · about 2 min").
function levelDot(s) {
  const e = s.effort, pw = paper(s);
  return `<span class="lvl ${pw.level}" title="${esc(pw.line)}">${esc(pw.label)}${e.minutes ? ` · about ${e.minutes} min` : ""}</span>`;
}
// What a card says it may pay, by the website's rule for its cards and pages (claimwell-site/build.js, hook and payHook).
// An amount ("About $25 per iPhone") is shown as the record writes it. With no amount yet, never the data's bare "Equal
// share; amount not set": the share of the fund when the record has one plain fund total ("Share of a $17M fund"),
// otherwise when the amount is set, with how it's shared on a muted line under it. (Here, not in engine.estLabel: the
// installed 1.0 app reads that.)
const AMOUNT = /^(?:(?:about|estimated|around|up to)\s+)?(?:\$\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:\s*(?:–|-|to)\s*\$\d{1,3}(?:,\d{3})*(?:\.\d+)?)?|\d+(?:\.\d+)?%|\d+x\b)/i;
const FUND_SHARE = /^(?:a |about a )?share of (?:the |a )?(?:\$[\d.,]+\s*(?:M|million)?\s*)?fund\b[;,]?\s*/i;
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
// The total fund as a short figure ("$17M", "$850,000", "$167.5M"), only when the record's fund is one plain amount: never
// a range, an estimate ("About…", "so far"), a cap, credits or another group's fund.
function fundFigure(fund) {
  const f = typeof fund === "string" ? fund.trim() : "";
  const m = f.match(/^\$(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+(?:\.\d+)?)(\s*(?:million|M)\b)?/i);
  if (!m) return "";
  const after = f.slice(m[0].length).trim();
  if (after && !/^(?:\(class judgment amount\)|plus interest\b[^$]*|cash fund|settlement fund|for cash benefits)$/i.test(after)) return "";
  const n = Number(m[1].replace(/,/g, "")) * (m[2] ? 1e6 : 1);
  if (!(n >= 10000)) return "";
  const mil = n / 1e6;
  if (mil >= 1 && Math.abs(mil * 1000 - Math.round(mil * 1000)) < 1e-6) return `$${Number(mil.toFixed(3))}M`;
  return m[2] ? `$${m[1]}M` : `$${m[1].replace(/\.00$/, "")}`;
}
// "a $17M fund", "an $850,000 fund", "an $18M fund": the article as the number is said.
const fundArticle = fig => { const lead = fig.slice(1).split(/[,.M]/)[0]; return /^8/.test(lead) || lead === "11" || lead === "18" ? "an" : "a"; };
function moneyLine(s) {
  const t = E.estLabel(s) || "";
  if (AMOUNT.test(t) || !/not set|\bshare\b|based on|depends/i.test(t)) return { figure: t, how: "" };
  const how = t.replace(/[;,]?\s*(amount )?not set( yet)?\.?$/i, "").trim();
  const when = effStatus(s) === "auto" ? "amount not set yet" : "amount set after the deadline";
  const fig = fundFigure(s.fund);
  if (!fig) return { figure: cap(when), how: how ? cap(how) : "", none: true };
  const rest = cap(how.replace(FUND_SHARE, "").replace(/^(?:about )?(?:a )?share (?=based on\b)/i, "").trim());
  return { figure: `Share of ${fundArticle(fig)} ${fig} fund`, how: rest ? `${rest}; ${when}` : cap(when) };
}
// Long court language is cut to the whole sentences that fit in about 200 characters; the full text is one tap away.
function brief(text, max = 200) {
  const t = String(text || "");
  if (t.length <= max) return { head: t, rest: "" };
  let head = "";
  for (const part of t.split(/(?<=[.!?])\s+(?=[A-Z0-9$(])/)) { const next = (head + " " + part).trim(); if (next.length > max) break; head = next; }
  if (!head) head = t.slice(0, max - 40).replace(/[\s,;(]+\S*$/, "") + "…";
  return { head, rest: t };
}
function freshness(s) {
  const age = -daysUntil(s.checked);
  if (age <= STALE_DAYS || effStatus(s) === "ended") return "";
  return `<div class="stale"><b>Last checked ${age} days ago.</b> Deadlines and amounts can change. Confirm on the official site before filing.</div>`;
}
// What a card offers: its questions while they can still matter, and the filing sheet while a claim can be filed (or
// its form is about to open). An automatic payment, a closed settlement or a claim already filed has no filing sheet.
const canAsk = s => s.questions.length > 0 && effStatus(s) !== "ended" && !filedRec(s.id);
const canFile = s => (effStatus(s) === "open" || effStatus(s) === "soon") && !filedRec(s.id);
// A link to one settlement (#file=<id>) opens the next thing to do: its questions while they're unanswered (or rule the
// person out), otherwise its filing sheet; nothing for an automatic payment or a claim already filed.
function openFor(id) {
  const s = byId(id);
  if (!s) return;
  ui.open.delete(id); ui.sheetOpen.delete(id);
  if (canAsk(s) && E.verdict(s, P).kind !== "yes") ui.open.add(id);
  else if (canFile(s)) ui.sheetOpen.add(id);
}
// One settlement as a card. why: { tone, text } or a plain string; opt.start marks the one to do first; opt.still: drawn
// again where it already is (no entrance); opt.whyFrom
// "check" means the why line is worked out again from the answers whenever the card is redrawn on its own; opt.quiet:
// its steps are secondary buttons (a suggestion, or a settlement a scam names), so the page keeps one primary action;
// opt.row: the results group it's drawn in ("matches", "unsure", "ruledOut", or "none" for a suggestion), so an answer
// that moves it to another group redraws the list (refreshCard).
function card(s, why, opt = {}) {
  const es = effStatus(s), f = filedRec(s.id), open = ui.open.has(s.id), sheet = ui.sheetOpen.has(s.id), v = ver(s.verification);
  const isNew = ui.newIds.has(s.id), v8 = E.verdict(s, P), st = statusParts(s), pw8 = paper(s), pay8 = moneyLine(s);
  const legal = [s.caption, s.caseNo && `No. ${s.caseNo}`, s.court].filter(Boolean).map(esc).join(" · ");
  const pay = brief(s.payout), w = typeof why === "string" ? { tone: "", text: why } : why;
  const asks = canAsk(s), files = canFile(s);
  // One primary action per card. With a "yes" and the questions open, it's the verdict's own "2. Get ready to file"; with
  // the questions closed again, the card's step 2 (not "1. Review my answers").
  const yesNext = v8.kind === "yes" && files;
  // On the results, never on one the answers ruled out or one a scam message names.
  const toForm = opt.row && opt.row !== "ruledOut" && !opt.quiet && es === "open" && !f ? officialForm(s) : "";
  return `
  <article class="card${opt.start ? " start" : ""}${opt.still ? " still" : ""}" id="card-${s.id}" aria-labelledby="t-${s.id}"${opt.whyFrom ? ` data-why="${opt.whyFrom}"` : w ? ` data-whytext="${esc(w.text)}" data-whytone="${esc(w.tone)}"` : ""}${opt.quiet ? " data-quiet" : ""}${opt.row ? ` data-row="${opt.row}"` : ""}>
    <div class="cardmain">
      ${opt.start ? `<span class="starthere">Start here</span>` : ""}
      <h3 class="title" id="t-${s.id}">${esc(s.name)}</h3>
      <div class="meta">${st.chip}${levelDot(s)}${onlyIn(s) ? `<span class="where">${SVG_PIN}${esc(onlyIn(s))}</span>` : ""}${isNew ? `<span class="newtag">New</span>` : ""}</div>
      <div class="money${pay8.none ? " none" : ""}">${esc(pay8.figure)}${pay8.how ? `<span class="money-how">${esc(pay8.how)}</span>` : ""}</div>
      ${w && w.text ? "" : s.whosIn && s.whosIn[0] ? `<p class="who1">${esc(s.whosIn[0])}</p>` : ""}
      <p class="sub"><span>${st.when}</span><span>${esc(s.effort.docs)}</span><span>Checked ${short(s.checked)}</span></p>
      ${pw8.raise ? `<div class="raise">${esc(pw8.raiseText)}</div>` : ""}
      ${freshness(s)}
      ${w && w.text ? `<p class="why${w.tone ? " " + w.tone : ""}">${esc(w.text)}</p>` : ""}
      <details class="more"><summary>Who qualifies, proof and sources</summary>
        <div class="whosin"><ul>${s.whosIn.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div class="facts">
          <div><div class="label">Paperwork and proof</div><div><b>${esc(pw8.line)}</b>. ${esc(s.proofDetail)}${pw8.raise ? ` <b>${esc(pw8.raiseText)}.</b>` : ""}</div></div>
          <div><div class="label">Payout, summarized</div><div>${esc(pay.head)}${pay.rest ? `<details class="fullterms"><summary>Read the full summary</summary>${esc(pay.rest)}</details>` : ""}</div></div>
          <div><div class="label">Fund · administrator</div><div>${esc(s.fund || "Not stated")} · ${esc(s.administrator || "Not stated")}</div></div>
          <div><div class="label">Court case</div><div class="legal">${legal || "Not stated"}</div></div>
        </div>
        <p class="help">A settlement isn't a court finding that the company did anything wrong.</p>
        <div class="prov"><span class="vbadge ${esc(s.verification)}">${esc(v.label)}</span><span>${esc(v.text(s.checked))}${s.caveat ? " " + esc(s.caveat) : ""}</span></div>
      </details>
      <div class="actions">
        ${asks ? `<button type="button" class="btn sm disclose ${open || sheet || opt.quiet || yesNext ? "" : "primary"}" id="bq-${s.id}" data-toggle="${s.id}" aria-expanded="${open}">${v8.kind === "yes" ? "1. Review my answers" : "1. Check if I'm included"}</button>` : ""}
        ${files ? `<button type="button" class="btn sm disclose ${sheet || opt.quiet ? "" : (!open && yesNext) || !asks ? "primary" : ""}" id="bf-${s.id}" data-sheet="${s.id}" aria-expanded="${sheet}">${asks ? "2. " : ""}Get ready to file</button>` : ""}
        ${es === "auto" && !f ? officialLink(s, false, "Update my address") : ""}
        ${f ? `<a class="btn sm" href="#mine">See in My claims</a>` : ""}
        ${toForm}
      </div>
      ${toForm && browserBlocked(s) ? `<p class="help oldnote">${esc(BROWSER_NOTE)}</p>` : ""}
    </div>
    ${open && asks ? screener(s, opt.quiet) : ""}
    ${sheet && files ? readySheet(s) : ""}
    <div class="cardfoot"><a href="../settlements/${esc(s.id)}/">Details &amp; share <span aria-hidden="true">→</span></a><button type="button" class="linkbtn" data-share="${s.id}" aria-label="Share the ${esc(s.short)} settlement page">${ICON.share}Share</button></div>
  </article>`;
}
// Being ruled out is never a dead end. On the results: back up to them (what's left, or, with nothing left, the zero
// state's suggestions and ways to look further), as a secondary action: with something left, its cards have the
// primary ones, and with nothing left the zero state's ways have the page's one ("Ask me about all topics", or "Search
// a company"), so ruling out two or three cards never adds a primary button each. On one settlement's own view, the
// quick check as the primary action; anywhere else (a search, My claims), the check as a secondary one.
function wayOn(quiet) {
  const results = route() === "check" && P.done, C = results ? classify() : null, left = C ? C.matches.length + C.unsure.length : 0;
  const primary = !quiet && route() === "file";
  return `<div><a class="btn sm${primary ? " primary" : ""}" href="#check" data-wayon>${left ? "Back to my results" : "Find other settlements"}</a></div>`;
}
function screener(s, quiet) {
  const a = E.screenAnswers(s, P);
  const qs = a.map(({ q, k, v, implied }, i) => `
    <div class="q"><div id="q-${s.id}-${i}">${esc(q.q)}</div>
      <div class="seg" role="group" aria-labelledby="q-${s.id}-${i}">${[["yes", "Yes"], ["no", "No"], ["unsure", "Not sure"]].map(([val, l]) => `<button type="button" id="ans-${s.id}-${i}-${val}" data-ans="${s.id}" data-k="${k}" data-v="${val}" aria-pressed="${v === val}">${l}</button>`).join("")}</div>
      ${implied ? `<div class="help">${implied === "elsewhere" ? "Filled in from your answer on another settlement" : "Filled in from your answer in the quick check"}. Change it if that's not right.</div>` : ""}
      ${v === "unsure" ? `<div class="help">How to check: ${esc(q.unsure || "Open \"Who qualifies\" above, and read the class definition on the official site.")}</div>` : ""}
    </div>`).join("");
  const v = E.verdict(s, P); let out;
  if (v.kind === "pending") out = `<div class="verdict pending">Answer ${v.left === v.total ? (v.total > 1 ? "the questions" : "the question") : `${v.left} more`} to see where you stand.</div>`;
  else if (v.kind === "no") out = `<div class="verdict no"><h4>From your answers, this settlement probably doesn't include you</h4><div>${esc(v.reason)}</div><div>The official notice has the full definition.</div><div class="help">We've taken it off your matches. Change an answer above if it's wrong.</div>${wayOn(quiet)}</div>`;
  else if (v.kind === "maybe") out = `<div class="verdict maybe"><h4>Possibly. Check first</h4><ul>${v.unsure.map(q => `<li>${esc(q.unsure || q.q)}</li>`).join("")}</ul></div>`;
  else {
    const es = effStatus(s), next = es === "auto" ? " It pays automatically, so there's no claim to file: keep your address current with the administrator."
      : es === "soon" ? ` The claim form opens by ${fmt(s.opens)}.` : s.deadline ? ` If you decide to file, the deadline is ${fmt(s.deadline)}.` : "";
    out = `<div class="verdict yes"><h4>${okMark(true, true)}From your answers, you may be included</h4><div>Our questions are a short guide. The official notice has the full definition, and the settlement administrator decides.${next}</div>${canFile(s) ? `<div><button type="button" class="btn sm primary" data-sheet-open="${s.id}">2. Get ready to file</button></div>` : ""}</div>`;
  }
  return `<div class="section"><h4>Check the class definition</h4>${qs}${out}</div>`;
}
// Placeholders are profile fields or this record's form fields (the contract checks both); a function replacer
// keeps "$" in names from being read as a replacement pattern.
function fillTemplate(s) {
  const vals = P.sheet[s.id] || {};
  return s.template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => {
    if (k in P.profile) return P.profile[k] || `[your ${k === "name" ? "name" : k}]`;
    const f = s.ready.find(x => x.key === k);
    return vals[k] || (f ? `[${f.label.toLowerCase()}]` : m);
  });
}
// The old-browser note (the data contract's exact words), for administrators whose claim site turns older browsers
// away. Highlighted when this browser looks older than that site accepts: iPhone and iPad below iOS 18.5 (whatever the
// browser: the site reads only the system version), and Safari on a Mac below 26.3.
const BROWSER_NOTE = "This administrator's claim site rejects older browsers. If you see Unsupported Browser, use Chrome, Edge or Firefox on a computer or Android phone, update your iPhone to iOS 18.5 or later, or mail the paper form.";
function oldBrowser(ua) {
  const ios = /(iPhone|iPad|CPU) OS (\d+)_(\d+)/.exec(ua);
  if (ios) return +ios[2] < 18 || (+ios[2] === 18 && +ios[3] < 5);
  const mac = /Macintosh/.test(ua) && !/Chrome|Chromium|CriOS|Firefox|FxiOS|Edg\//.test(ua) && /Version\/(\d+)\.(\d+)(?:\.\d+)? (?:Mobile\/\S+ )?Safari/.exec(ua);
  if (mac) return +mac[1] < 26 || (+mac[1] === 26 && +mac[2] < 3);
  return false;
}
// Under the first question and the letter checker's button, as under every start button on the website.
const AGREE = `<p class="help agree">By continuing you agree to the <a href="../terms/">Terms of use</a> and <a href="../privacy/">Privacy policy</a>.</p>`;
const OLD_BROWSER = oldBrowser(String((window.navigator || {}).userAgent || ""));
// filing.oldBrowsersBlocked, from the data; records from before that field: Angeion's portal, which does it today.
const browserBlocked = s => s.filing && typeof s.filing === "object" ? s.filing.oldBrowsersBlocked === true : /\bangeion\b/i.test(s.administrator || "");
function formNotes(s) {
  const notes = (Array.isArray(s.formNotes) ? s.formNotes : []).filter(t => typeof t === "string" && t.trim() && t.trim() !== BROWSER_NOTE);
  const items = notes.map(t => `<li class="fnote">${esc(t)}</li>`);
  if (browserBlocked(s)) items.unshift(`<li class="fnote${OLD_BROWSER ? " warn" : ""}">${OLD_BROWSER ? "<b>Your browser looks older than this site accepts.</b> " : ""}${esc(BROWSER_NOTE)}</li>`);
  return items.length ? `<ul class="fnotes" aria-label="Before you open the form">${items.join("")}</ul>` : "";
}
// Everything filled in for this claim as one block to paste: the details, then this form's fields (never a PIN or code).
function detailsText(s) {
  const p = P.profile, vals = P.sheet[s.id] || {};
  const lines = [["First name", p.first], ["Last name", p.last], ["Street address", p.street], ["Apt, suite or unit", p.street2], ["City", p.city], ["State", p.state], ["ZIP code", p.zip], ["Email", p.email], ["Phone", p.phone]];
  s.ready.forEach(f => { if (!isSecretField(f) && vals[f.key]) lines.push([f.label, vals[f.key]]); });
  return lines.filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${String(v).trim()}`).join("\n");
}
// Your details in a claim's sheet: once they're filled in, one summary row that opens to the fields.
function profileBlock(s) {
  const p = P.profile, form = `${detailsForm(`pf-${s.id}`, true)}`;
  const filled = ["first", "last", "street", "zip", "city", "state"].every(k => String(p[k] || "").trim());
  if (!filled) return `<div class="pblock"><h5>Your details</h5>${form}</div>`;
  const line = [[p.first, p.last].join(" "), [p.street, p.street2].filter(Boolean).join(", "), `${p.city}, ${p.state} ${p.zip}`, p.email].filter(x => String(x).trim()).join(" · ");
  return `<details class="pblock psum"><summary><span class="label">Your details</span><span class="pline">${esc(line)}</span><span class="pedit">Edit</span></summary>${form}</details>`;
}
// The Show/Hide button for a PIN or code: its name always starts with the word it shows (WCAG 2.5.3), and the name
// itself carries the state, so it has no aria-pressed ("Hide PIN, pressed" would say it twice and contradict itself).
const revealWord = shown => shown ? "Hide" : "Show";
// A PIN or code is a text field masked with dots (.masked), never a password field: a password field that leaves the
// page after typing ("I filed this") makes Chrome and Safari offer to save the PIN as this site's password, which would
// keep it long after this tab. A browser that can't draw the dots keeps the password field, so it's never shown bare.
const MASK_CSS = !!(window.CSS && CSS.supports && CSS.supports("-webkit-text-security", "disc"));
const secretType = shown => (shown || MASK_CSS ? "text" : "password");
const revealName = (shown, label) => `${revealWord(shown)} ${label}`.trim();
// What a sheet's first control does, for screen readers (its heading is heard as the focus lands on it).
function sheetFirst(s) {
  if (effStatus(s) === "soon") return `The claim form opens by ${fmt(s.opens)}. The first button adds that date to your calendar.`;
  return fileUrl(s) && /^https:\/\//.test(s.officialUrl || "") ? "The first link opens the official site in a new tab." : "";
}
function readySheet(s) {
  const vals = P.sheet[s.id] || {}, soon = effStatus(s) === "soon";
  const rows = [];
  s.ready.forEach(f => {
    const id = `sh-${s.id}-${f.key}`, v = vals[f.key] || "";
    if (f.src === "choice") rows.push(`<div class="frow"><label for="${id}">${esc(f.label)}</label><select class="sel" id="${id}" data-sheetval="${s.id}" data-k="${f.key}"><option value="">Choose…</option>${f.options.map(o => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select><span></span><div class="help">${esc(f.help)}</div></div>`);
    else if (isSecretField(f)) {
      const shown = ui.reveal.has(id);
      rows.push(`<div class="frow"><label for="${id}">${esc(f.label)}</label><input class="inp${shown ? "" : " masked"}" type="${secretType(shown)}" id="${id}" data-sheetval="${s.id}" data-k="${f.key}" value="${esc(v)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" maxlength="1000"><span class="pair"><button type="button" class="btn sm" id="rv-${id}" data-reveal="${id}" data-label="${esc(f.label)}" aria-controls="${id}" aria-label="${esc(revealName(shown, f.label))}">${revealWord(shown)}</button><button type="button" class="btn sm" data-copy="${id}" aria-label="Copy ${esc(f.label)}">Copy</button></span><div class="help">Where to find it: ${esc(f.help)} Kept in this tab only, never saved with your answers.</div></div>`);
    } else rows.push(`<div class="frow"><label for="${id}">${esc(f.label)}</label><input class="inp" id="${id}" data-sheetval="${s.id}" data-k="${f.key}" value="${esc(v)}" autocomplete="off" maxlength="1000"><button type="button" class="btn sm" data-copy="${id}" aria-label="Copy ${esc(f.label)}">Copy</button><div class="help">Where to find it: ${esc(f.help)}</div></div>`);
  });
  const also = Array.isArray(s.formAlso) && s.formAlso.length ? `<div class="alsoask"><h5>The form will also ask</h5><ul>${s.formAlso.filter(x => typeof x === "string").map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "";
  const tmpl = s.template ? `<div class="tmpl"><span class="label">${esc(s.templateFor ? `Message to send ${s.templateFor}` : "Message you can send")}</span><p id="tmpl-${s.id}">${esc(fillTemplate(s))}</p><div><button type="button" class="btn sm" data-copytext="tmpl-${s.id}">Copy message</button></div></div>` : "";
  const go = soon
    ? `<p class="opens">The claim form opens by <b>${fmt(s.opens)}</b>.</p><button type="button" class="btn sm primary" data-cal="${s.id}">${ICON.cal}Add it to my calendar</button>`
    : `${officialLink(s, true, "Open the official site", true)}<button type="button" class="btn" data-copyall="${s.id}">Copy all my details</button>`;
  return `<div class="section sheet" id="sheet-${s.id}"><h4 id="sh-h-${s.id}" tabindex="-1">What to have ready for the official form</h4>
    <div class="handoff">${go}</div>
    ${formNotes(s)}
    <p class="help" style="margin:0">You file and sign on the official site yourself; nothing is sent from here. File only if you're in the class: claim forms are usually signed under penalty of perjury, and administrators check claims. Never type a Social Security number or bank password here.</p>
    ${profileBlock(s)}${rows.length ? `<div class="frows">${rows.join("")}</div>` : ""}${also}${tmpl}
    ${soon ? "" : `<div class="filedrow"><button type="button" class="btn sm" data-filed="${s.id}">I filed this</button><span class="help">Use it once you've submitted the official form, to track the payment in My claims.</span>${s.deadline && daysUntil(s.deadline) > 1 ? `<button type="button" class="btn sm ghost" data-cal="${s.id}">${ICON.cal}Add the deadline to my calendar</button>` : ""}</div>`}</div>`;
}

/* ---------- view: guided check, built from each settlement's door question ---------- */
// The steps: the names to tap, then the questions about the ones tapped, or (the full check) a letter or email about a
// settlement?, then the engine's steps by topic. The "everyone" step stands alone only with 3 or more settlements; with fewer, they're asked on the topics step. The engine's "new" step
// (settlements since the last visit) is used on its own, from the welcome-back banner.
const broadDoors = () => E.doorsFor("broad", S, P, TODAY_ISO).shown;
function curSteps() {
  if (ui.newOnly) return [{ id: "new" }];
  let st = E.checkSteps(S, Object.assign({}, P, { seen: null }), TODAY_ISO, TOPICS).filter(x => x.id !== "new" && x.id !== "letter");
  if (broadDoors().length < 3) st = st.filter(x => x.id !== "broad");
  const names = st.filter(x => x.id === "pick"), rest = st.filter(x => x.id !== "pick");
  return names.concat(E.checkPath(P) === "full" || !names.length ? [{ id: "letter" }] : [], rest);
}
// The full check's steps, letter first, whichever way the person is on: what "Take the full check" would ask from here.
const fullSteps = () => [{ id: "letter" }].concat(E.steps(S, Object.assign({}, P, { seen: null }), TODAY_ISO, TOPICS).filter(x => x.id !== "new" && x.id !== "letter" && (x.id !== "broad" || broadDoors().length >= 3)));
// Where the full check goes on from outside it: the questions for everyone, on their own step or (fewer than 3) on the
// topics, so they're never jumped over.
const broadFirst = st => (st.find(x => x.id === "broad") || st.find(x => x.id === "topics") || st[0]).id;
// On the first step, whichever it is (the names; the letter question while the list has nothing open to name).
const atStart = () => P.step == null || P.step === curSteps()[0].id;
// An address inside one of the two ways through the check takes that way: a topic's (a link, or the browser's history)
// the full check, the tapped names' own questions the short one. The letter and "everyone" steps come before any topic,
// so for someone who hasn't started, an old link to them opens the names instead.
function pathTo(id) {
  if (/^(?:topics$|t:)/.test(id) || (/^(?:letter|broad)$/.test(id) && E.checkPath(P))) P.path = "full";
  else if (id === "picked" && E.pickedIds(S, P, TODAY_ISO).length) P.path = "picks";
}
function stepIndex(st) { const i = st.findIndex(x => x.id === P.step); return i < 0 ? 0 : i; }
// A check saved on the "new since your last visit" step (left, or reloaded, part-way through it) opens on the results
// it was started from: that step is offered only from the results, and its answers are kept.
function settleSavedStep(p) {
  if (!p.done && p.step === "new") { p.done = true; p.step = null; }
  return p;
}
// A question that isn't in the check (a topic since unpicked, "new" once there's nothing new, an old or mistyped link):
// a topic's question goes to the topics, anything else to the first question.
function validStep(id) {
  const st = curSteps();
  if (st.some(x => x.id === id)) return id;
  const topics = st.find(x => x.id === "topics");
  return (topics && /^(t:|broad$|new$)/.test(id) ? topics : st[0]).id;
}
// Settlements added to the list since the last visit (not necessarily opened since: one can be months old when it's
// added) that fit the person's topics (or everyone's): the engine's "new" step when it lists them, otherwise worked
// out here the same way.
function newDoors() {
  if (!Array.isArray(ui.prevSeen)) return [];
  const seen = new Set(ui.prevSeen);
  let eng = null;
  try { eng = E.steps(S, Object.assign({}, P, { seen: ui.prevSeen }), TODAY_ISO, TOPICS).find(x => x.id === "new"); } catch (e) { eng = null; }
  const list = eng && (eng.ids || eng.doors || eng.shown || eng.settlements);
  if (Array.isArray(list)) return list.map(x => (typeof x === "string" ? byId(x) : x && x.id ? byId(x.id) : null)).filter(s => s && s.door && effStatus(s) !== "ended" && !E.unconfirmed(s));
  return S.filter(s => s.door && effStatus(s) !== "ended" && !E.unconfirmed(s) && !seen.has(s.id) && (s.door.group === "broad" || P.topics.includes(s.door.group)))
    .sort((a, b) => a.door.label.localeCompare(b.door.label));
}
// The settlements a step asks about.
function stepDoors(step) {
  if (step.id === "new") return newDoors();
  if (step.id === "picked") return step.ids.map(byId).filter(Boolean);
  if (step.id === "topics") { const b = broadDoors(); return b.length < 3 ? b : []; }
  // Everyday ones first; settlements you'd know about from a notice (a breach letter, a postcard with an ID) after them.
  const shown = step.topic ? E.doorsFor(step.topic, S, P, TODAY_ISO).shown : [];
  return shown.map((s, k) => [s, k]).sort((a, b) => ((a[0].proof === "notice_id") - (b[0].proof === "notice_id")) || a[1] - b[1]).map(x => x[0]);
}
// How far along: the questions up to the topics are the first 40%, the topic questions share the rest, each counting
// as begun once it shows (so the last one, "Last question", is well along, never still at 40%). The topics are known
// once they're picked, so the bar only ever moves forward.
function progressPct(st, i) {
  if (st[i].id === "pick") return 0;
  const k = st.findIndex(x => x.id === "topics");
  if (k < 0) return Math.round(100 * (i + 0.5) / st.length);
  if (i <= k) return Math.round(40 * i / (k + 1));
  return Math.round(40 + 60 * (i - k) / (st.length - k));
}
// About how long is left, from what's still to answer (a topic's questions count once it's picked).
function timeLeft(st, i) {
  // On the names: the questions about the ones tapped, or (none tapped) the whole full check, as the button then says.
  const ids = st[i].id === "pick" ? E.pickedIds(S, P, TODAY_ISO) : null;
  let secs = 0;
  (ids ? (ids.length ? [{ id: "picked", ids }] : fullSteps()) : st.slice(i)).forEach(x => {
    const n = Math.min(stepDoors(x).length, 12);
    if (x.id === "letter") secs += 8;
    else if (x.id === "topics") secs += 15 + n * 4 + (P.topics.length ? 0 : 80);  // topics not picked yet: about three, a few questions each
    else secs += 6 + n * 4;
  });
  if (!ids && i === st.length - 1 && st[i].id !== "topics" && st[i].id !== "letter") return "Last question";
  return secs < 50 ? "Less than a minute left" : `About ${Math.round(secs / 60)} min left`;
}
/* ---------- your details, split the way claim forms ask for them ---------- */
// Each part is its own field with the browser's autocomplete word for it, all inside one <form>, so Safari and Chrome
// can fill the whole name and address from the person's saved contact card in one tap. The ZIP code comes before city
// and state because typing it fills those two in (zipFillNow, below). The same fields, order and words as the app.
// Personal fields get the phone's matching keyboard; claim-specific fields (in the sheet) don't use AutoFill.
// maxlength matches what the saved-state check keeps (300 characters), so nothing is cut quietly on the next visit. State
// has none: a whole state name from AutoFill must fit before it becomes its code.
const DETAIL_FIELDS = [
  { k: "first", label: "First name", ac: "given-name", attrs: 'autocapitalize="words" maxlength="300"' },
  { k: "last", label: "Last name", ac: "family-name", attrs: 'autocapitalize="words" maxlength="300"' },
  { k: "street", label: "Street address", ac: "address-line1", attrs: 'autocapitalize="words" maxlength="300"', help: "Where you want a check to arrive." },
  { k: "street2", label: "Apt, suite or unit (optional)", ac: "address-line2", attrs: 'maxlength="300"' },
  { k: "zip", label: "ZIP code", ac: "postal-code", attrs: 'inputmode="numeric" maxlength="10"' },
  { k: "city", label: "City", ac: "address-level2", attrs: 'autocapitalize="words" maxlength="300"' },
  { k: "state", label: "State", ac: "address-level1", attrs: 'autocapitalize="characters" placeholder="NY"' },
  { k: "email", label: "Email", ac: "email", attrs: 'type="email" inputmode="email" autocapitalize="off" maxlength="300"', help: "Payment links are usually emailed here." },
  { k: "phone", label: "Phone", ac: "tel", attrs: 'type="tel" inputmode="tel" maxlength="300"' }
];
const ZIP_NOTE = "Filled from your ZIP code", STATE_HINT = "Use the 2-letter state code, like NY or CA.", ZIP_HELP = "Fills in your city and state.";
// What the notes around city and state say now. zipAuto: what a ZIP code filled in during this visit (a field the
// person has since edited isn't in it). focused: the field being typed in (a half-typed city or state isn't wrong yet).
// table: the ZIP code table once it has loaded. miss: a saved city or state that isn't where the ZIP code is (the ZIP
// code changed later, say): "94105 is in San Francisco, CA." for a wrong state, the softer "is usually" for a different
// city, since a ZIP code can cover several towns. It offers the place; nothing changes unless "Use that" is tapped.
function detailNotes(p, zipAuto, focused, table) {
  const a = zipAuto || {}, fromZip = ["city", "state"].some(k => a[k] && p[k] === a[k]);
  const st = String(p.state || "").trim();
  const miss = table && focused !== "city" && focused !== "state" ? E.zipMismatch(p, E.zipPlace(table, p.zip)) : null;
  return { zip: fromZip ? ZIP_NOTE : "", miss,
    // The format hint gives way to the ZIP code's hint, which names the right state and fixes it in one tap.
    state: st && !E.isStateCode(st) && (focused !== "state" || st.length >= 2) && !(miss && miss.kind === "state") ? STATE_HINT : "",
    help: !fromZip && (!String(p.city || "").trim() || !st) };
}
// id: the form's id, and the start of each field's. copy: a Copy button beside each field (a claim's sheet).
function detailsForm(id, copy) {
  const p = P.profile, n = detailNotes(p, ui.zipAuto, null, zipLoaded);
  // Screen readers hear these through the page's live region (say(), below), so they're announced as they change.
  const notes = `<p class="zipnote">${n.zip}</p><p class="statehint">${n.state}</p>` +
    `<div class="zipmiss${n.miss ? ` ${n.miss.kind}` : ""}"${n.miss ? "" : " hidden"}><p class="zipmisstext">${n.miss ? esc(n.miss.text) : ""}</p>` +
    `<button type="button" class="btn sm usezip" data-zipuse="${id}"${n.miss ? ` aria-label="Use ${esc(n.miss.place.city)}, ${esc(n.miss.place.state)}"` : ""}>Use that</button></div>`;
  const field = f => {
    const fid = `${id}-${f.k}`, warn = f.k === "state" && n.state;
    const help = f.k === "zip" ? `<p class="help ziphelp"${n.help ? "" : " hidden"}>${ZIP_HELP}</p>` : f.help ? `<p class="help">${esc(f.help)}</p>` : "";
    return `<div class="dfield f-${f.k}"><label for="${fid}">${esc(f.label)}</label><div class="drow"><input class="inp${warn ? " warn" : ""}" id="${fid}" name="${f.ac}" autocomplete="${f.ac}" data-profile="${f.k}" value="${esc(p[f.k])}" autocorrect="off" spellcheck="false" ${f.attrs}${warn ? ' aria-invalid="true"' : ""}>` +
      `${copy ? `<button type="button" class="btn sm" data-copy="${fid}" aria-label="Copy ${esc(f.label)}">Copy</button>` : ""}</div>${help}</div>${f.k === "state" ? notes : ""}`;
  };
  return `<form class="details${copy ? " withcopy" : ""}" id="${id}" name="${id}" aria-label="Your details" autocomplete="on" novalidate>${DETAIL_FIELDS.map(field).join("")}</form>`;
}
// Details saved by earlier versions of this page (one name line, one address line) split into the separate fields
// once, by the same rules as the app (claimwell-app/src/lib/profile.ts). Nothing is dropped: an address that doesn't
// split cleanly goes into Street address whole, for the person to tidy.
function migrateProfile(p) {
  const q = Object.assign({}, p);
  if (!q.first && !q.last && q.name && q.name.trim()) {
    const parts = q.name.trim().split(/\s+/);
    q.last = parts.length > 1 ? parts.pop() : "";
    q.first = parts.join(" ");
  }
  if (!q.street && q.address && q.address.trim()) {
    // "12 Oak St, Apt 4, Springfield, IL 62704" -> street, apt, city, state, ZIP; anything else stays in street.
    const parts = q.address.split(",").map(x => x.trim()).filter(Boolean);
    const tail = parts.length >= 3 ? parts[parts.length - 1].match(/^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/) : null;
    if (tail) {
      q.street = parts[0]; q.street2 = parts.slice(1, -2).join(", "); q.city = parts[parts.length - 2];
      q.state = tail[1].toUpperCase(); q.zip = tail[2];
    } else q.street = q.address.trim();
  }
  return q;
}
// The one-line name and address kept in step with the parts (message templates use {name} and {address}).
function deriveProfile(p) {
  p.name = [p.first, p.last].filter(Boolean).join(" ").trim();
  const line1 = [p.street, p.street2].filter(Boolean).join(", ");
  const line2 = [p.city, [p.state, p.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  p.address = [line1, line2].filter(Boolean).join(", ");
  return p;
}

const optBtn = (attrs, on, label, note, tag) => `<button type="button" class="opt" ${attrs} aria-pressed="${on}"><span class="box" aria-hidden="true">${on ? "✓" : ""}</span><span><b>${esc(label)}</b>${tag ? `<span class="only">${esc(tag)}</span>` : ""}${note ? `<small>${esc(note)}</small>` : ""}</span></button>`;
// "California only" for a one-state settlement; the rest cover the whole US.
const onlyIn = s => !s.states || !s.states.length ? "" : s.states.length === 1 ? `${STATES[s.states[0]] || s.states[0]} only` : `${s.states.join(", ")} only`;
function doorRow(s) {
  const v = P.door[s.id];
  return `<div class="door">${optBtn(`id="d-${s.id}" data-door="${s.id}"`, v === "yes", s.door.label, s.door.note, onlyIn(s))}<button type="button" class="unsure" id="du-${s.id}" data-doorunsure="${s.id}" aria-pressed="${v === "unsure"}" aria-label="Not sure about ${esc(s.door.label)}">Not sure</button></div>`;
}
const choiceBtn = (act, icon, label, note) => `<button type="button" class="choice" id="c-${act}" data-act="${act}"><span class="tile">${icon}</span><span><b>${esc(label)}</b><small>${esc(note)}</small></span><span class="chev">${ICON.next}</span></button>`;
const MAX_DOORS = 6;  // a long list shows this many, then "Show N more" (answered ones always show)
// Save on this device, or only in this tab: said plainly under the check and in My claims. Off means what the code
// guarantees (this tab, not the next visit): a restored tab brings this tab's storage back with it.
const SAVE_OFF = "Off: your answers are kept in this tab only, not saved for your next visit.";
function saveBar(extra) {
  return `<div class="savebar"><label class="switch"><input type="checkbox" role="switch" id="remember" ${remember ? "checked" : ""}><span>Save my answers on this device</span></label>
    <p class="help">${remember ? `So you never answer twice. If you don't come back for ${EXPIRE_DAYS} days, they're erased the next time you open this page.` : SAVE_OFF}${extra ? " " + extra : ""}</p></div>`;
}
// The start of the check (its first question) with answers still in it: back here from the Check tab, Quick check, Back
// or "Change my answers". The answers are kept, so it says so in one line, with the way back to where the person was
// and a fresh start: above the names, in the row of the "See my N possible matches" link, or after the letter question's
// choices. (A screen reader lands on the question and then hears that the answers are kept: ui.step.) With matches, the "See my N possible matches"
// link above the question already leads back to the results.
// (Names only being tapped for the first time aren't earlier answers yet.)
const hasAnswers = () => Object.keys(P.door).length > 0 || Object.keys(P.answers).length > 0 || P.topics.length > 0 || (P.picks.length > 0 && !!(P.path || ui.prevVisit));
function keptNote(n) {
  if (!hasAnswers()) return "";
  const from = ui.homeFrom;
  const back = from && from !== "done" ? `<button type="button" class="linkbtn" data-act="resume">Resume<span class="sr"> where you left off</span></button>`
    : from === "done" && !n ? `<button type="button" class="linkbtn" data-act="finish">See my results</button>` : "";
  return `<div class="keptnote"><span${n ? ' class="sr"' : ""}>Answers kept.</span>${back}<button type="button" class="linkbtn" data-act="eraseanswers">Start over</button></div>`;
}
/* The names to tap (engine.js pickerGroups). A tap only picks which questions come next: it goes in P.picks, never in
   P.door, so it's never read as an answer. */
const PICK_TITLE = { used: "Bought, used or dealt with", notice: "Got a letter or notice from one of these?" };
const PICK_SHOWN = 6;  // names a group shows before "Show all 28"; a tapped one always shows
const tapped = n => n.ids.some(id => P.picks.includes(id));
const allNames = () => E.pickerGroups(S, TODAY_ISO).flatMap(g => g.names);
const pickCount = () => allNames().filter(tapped).length;
// Every settlement under a ticked name is in P.picks, so a name two settlements share is asked about whole, also when the
// second joined the list after the tap. Ticked: tapped, or already answered about ("yes" or "not sure", in the full check
// or before this step existed), so untapping it, which withdraws that answer, is always a choice, never a tap made by
// accident and undone. Done as saved answers load, as the names open and on Continue. It only adds to P.picks; P.door is
// as it was. (300: the most the saved picks keep, engine.js MAX_PICKS.)
function pickAnswered() {
  const add = allNames().filter(n => tapped(n) || n.ids.some(id => P.door[id])).flatMap(n => n.ids).filter(id => !P.picks.includes(id));
  if (add.length) P.picks = P.picks.slice(0, Math.max(0, 300 - add.length)).concat(add).slice(0, 300);
}
// Under a name: where it applies and, when none of its settlements takes a claim today, why, in the cards' own words
// (statusParts), so a tap on one never looks like a form waiting to be filled in.
function pickNote(n) {
  const ss = n.ids.map(byId).filter(Boolean), all = v => ss.length > 0 && ss.every(s => effStatus(s) === v);
  const opens = all("soon") ? ss.map(s => s.opens).filter(Boolean).sort()[0] : "";
  const st = all("auto") ? "Paid automatically" : all("soon") ? (opens ? `Opens by ${fmt(opens)}` : "Claim form not open yet") : "";
  return [onlyIn(n), st].filter(Boolean).join(" · ");
}
// The picture on each name: the settlement's object (objects.js), as on the rest of the site. The site build writes which
// object each settlement has, and its files, into a meta tag (claimwell-site/build.js checkPage; a cached script can't
// then name a file that's gone); opened on its own, this page has none and shows the tiles without pictures. Decoration:
// hidden from screen readers, the name says everything.
const PICS = new Map(((document.querySelector('meta[name="classback-objects"]') || {}).content || "").split(";").filter(Boolean).flatMap(x => {
  const [name, avif, webp, ids] = x.split("|");
  return ids.split(" ").map(id => [id, { name, avif, webp }]);
}));
const picOf = n => PICS.get(n.ids[0]) || PICS.get("*") || null;  // "*": the plain document, for one the build didn't know
// A picture waits until it's near the screen, except the first few; one already drawn is put back at once, so a search or
// "Show all" never makes it blink.
const picSeen = new Set();
const PICS_NOW = 4;
function pickPic(o, now) {
  if (!o) return "";
  const eager = now || picSeen.has(o.name);
  return `<picture><source srcset="${o.avif}" type="image/avif"><img src="${o.webp}" alt="" width="48" height="48"${eager ? "" : ' loading="lazy"'} decoding="${eager ? "sync" : "async"}"></picture>`;
}
function pickChip(n, k, now) {
  const only = pickNote(n), o = picOf(n);
  return `<button type="button" class="pk${o ? ` o-${o.name}` : ""}${k == null ? "" : ` fresh" style="--k:${Math.min(k, 16)}`}" id="pk-${n.ids[0]}" data-pick="${n.ids.join(" ")}"${o ? ` data-obj="${o.name}"` : ""} aria-pressed="${tapped(n)}"><span class="box" aria-hidden="true">${ICON.check}</span><span class="pic" aria-hidden="true">${pickPic(o, now)}</span><span class="nm">${esc(n.name)}${only ? ` <small>${esc(only)}</small>` : ""}</span></button>`;
}
// The groups, or the names a search finds (by the same search as the site's, so "Ralphs" finds Kroger). opened: the
// group whose "Show all" was just pressed; its new names arrive one after another.
function pickGroups(opened) {
  const r = ui.pickQ.trim() ? E.search(ui.pickQ, IX, true) : null;
  const hits = r && !r.empty ? new Set((r.best.length ? r.best : r.partial).map(x => x.s.id)) : null;
  ui.pickN = 0;
  // The pictures on screen now are in the browser's memory: this drawing puts them back at once (pickPic).
  document.querySelectorAll("#picks .pk img").forEach(x => { if (x.complete && x.naturalWidth) picSeen.add(x.closest(".pk").dataset.obj); });
  const out = E.pickerGroups(S, TODAY_ISO).map(g => {
    const first = n => g.names.indexOf(n) < PICK_SHOWN || tapped(n) || ui.pickKept.has(n.ids[0]);
    const all = !!hits || ui.more.has("pick-" + g.id);
    const list = hits ? g.names.filter(n => n.ids.some(id => hits.has(id))) : all ? g.names : g.names.filter(first);
    if (!list.length) return "";
    const from = ui.pickN; ui.pickN += list.length;
    let k = 0;
    return `<section class="pkgroup" aria-labelledby="pkg-${g.id}"><h3 class="label" id="pkg-${g.id}">${PICK_TITLE[g.id]}</h3><div class="pks" id="pks-${g.id}">${list.map((n, i) => pickChip(n, opened === g.id && !first(n) ? k++ : null, from + i < PICS_NOW)).join("")}</div>${all || list.length === g.names.length ? "" : `<button type="button" class="linkbtn" id="pkm-${g.id}" data-pickmore="${g.id}">Show all ${g.names.length}<span class="sr"> names: ${PICK_TITLE[g.id]}</span></button>`}${g.id === "notice" && !hits ? `<button type="button" class="linkbtn quiet" id="c-letteryes" data-act="letteryes">Check a letter or email</button>` : ""}</section>`;
  }).join("");
  return out || `<p class="pknone">No match in the quick check. Try another name, or take the full check.</p>`;
}
const pickGo = (n, bump) => n ? `Continue with <span class="ct${bump ? " bump" : ""}">${n}</span>` : "Take the full check";
// A phone cuts the full hint mid-word ("Find a company or proc": at 320 px always, at 360 to 375 px in any font a little
// wider than ours), so phones get a shorter one that fits in all of them. The label a screen reader reads is the same on
// every screen.
const pickHint = () => (typeof matchMedia === "function" && matchMedia("(max-width: 480px)").matches ? "Company or product" : "Find a company or product");
const vPick = () => `<form class="searchbox pkfind" id="pickform" role="search">${ICON.find}<label class="sr" for="pq">Find a company or product</label><input id="pq" type="search" value="${esc(ui.pickQ)}" placeholder="${pickHint()}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" maxlength="120"></form>
      <div class="picks" id="picks">${pickGroups()}</div>
      <p class="help pkfine">It doesn't mean a settlement covers you. Classback isn't affiliated with these companies.</p>
      <div id="pk-skip"${allNames().some(tapped) ? "" : " hidden"}><button type="button" class="linkbtn" data-act="fullcheck">Take the full check instead</button></div>`;
// After a tap: the name, the count on the button, the time left and the link to the full check change where they are, so
// nothing moves under the finger.
function refreshPick(btn) {
  const on = btn.dataset.pick.split(" ").some(id => P.picks.includes(id)), n = pickCount();
  btn.setAttribute("aria-pressed", String(on)); btn.classList.toggle("just", on);
  const go = document.getElementById("next-btn"), skip = document.getElementById("pk-skip"), left = document.querySelector(".stagehead .label");
  if (go) go.innerHTML = pickGo(n, true);
  if (left) left.textContent = timeLeft(curSteps(), 0);
  if (skip) skip.hidden = !n;
}
// "Show all 28": the group opens to its full height, and focus goes to the first name that wasn't showing.
function showAllNames(id) {
  const old = document.getElementById("pks-" + id), h = old ? old.offsetHeight : 0;
  ui.more.add("pick-" + id);
  document.getElementById("picks").innerHTML = pickGroups(id);
  const box = document.getElementById("pks-" + id), first = box.querySelector(".fresh");
  if (first) first.focus({ preventScroll: true });
  if (RM() || !box.animate) return;
  box.classList.add("growing");
  const done = () => box.classList.remove("growing");
  box.animate([{ height: h + "px" }, { height: box.offsetHeight + "px" }], { duration: 320, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }).finished.then(done, done);
}
// Screen readers hear how many names a search leaves once typing pauses, never the names one by one.
let pickSayT;
function announcePicks() {
  clearTimeout(pickSayT);
  pickSayT = setTimeout(() => {
    if (!document.getElementById("pq")) return;
    const q = ui.pickQ.trim(), msg = !q ? "" : ui.pickN ? `${plural(ui.pickN, "name")} for ${q}` : `No match in the quick check for ${q}`;
    if (msg && msg !== ui.pickSaid) say(msg);
    ui.pickSaid = msg;
  }, 700);
}
function vCheck() {
  // Where the person was before going back to the start (goHome) is offered only on the start itself.
  if (P.done) { ui.homeFrom = null; return vResults(); }
  const st = curSteps(), i = stepIndex(st), step = st[i];
  P.step = step.id;
  if (i > 0) ui.homeFrom = null;
  if (step.id === "pick") pickAnswered();
  if (step.id === "broad" || (step.id === "topics" && stepDoors(step).length)) ui.broadShown = true;
  const n = classify().matches.length;
  let eyebrow = "", title, sub, body, picked = false, one = false;
  if (step.id === "pick") {
    title = "Tap the ones you've used or had a letter from";
    sub = "A tap only picks which settlements we ask about.";
    body = vPick();
  } else if (step.id === "letter") {
    title = `${i ? "Did" : "First, did"} you get a letter or email about a settlement?`;
    sub = "A postcard, letter or email that names a settlement. We'll see if it's one we list, and look for warning signs.";
    body = `<div class="choices">${choiceBtn("letteryes", ICON.mail, "Yes, I got one", "Check it before you click anything in it")}${choiceBtn("letterno", ICON.find, "No, help me find some", "A few everyday questions")}</div>${i ? "" : keptNote(n)}`;
  } else if (step.id === "topics") {
    const opts = E.topicOptions(S, P, TODAY_ISO, TOPICS), fold = stepDoors(step);
    title = "Which of these are part of your life?";
    sub = "Pick all that apply. We'll only ask about settlements in the ones you pick.";
    body = `<div class="opts">${opts.map(o => optBtn(`id="tp-${o.topic}" data-topic="${o.topic}"`, P.topics.includes(o.topic), TOPIC_LABEL[o.topic], o.examples.join(", ") + (o.count > o.examples.length ? ` and ${o.count - o.examples.length} more` : ""))).join("")}</div>
      <div><button type="button" class="linkbtn" data-act="alltopics">Not sure? Ask me about all of them</button></div>
      ${fold.length ? `<div class="also"><h3 class="label">And ${fold.length > 1 ? "these apply" : "this applies"} to lots of people</h3><div class="doors">${fold.map(doorRow).join("")}</div></div>` : ""}`;
    picked = P.topics.length > 0 || fold.some(s => P.door[s.id]);
  } else {
    const shown = stepDoors(step);
    eyebrow = step.id === "new" ? (ui.prevVisit ? `New since ${short(ui.prevVisit)}` : "New since your last visit") : step.id === "picked" ? "Your picks" : step.topic === "broad" ? "Applies to lots of people" : TOPIC_LABEL[step.topic];
    // One settlement reads as one ("Does this fit you?"), never a plural question over a single answer.
    one = shown.length === 1;
    title = step.id === "new" ? `${plural(shown.length, "new settlement")} since your last visit. ${one ? "Does it fit you?" : "Do any fit you?"}` : step.id === "picked" ? "Do the details fit?" : step.topic === "broad" ? (one ? "Does this sound familiar?" : "Do any of these sound familiar?") : one ? "Does this fit you?" : "Do any of these fit you?";
    sub = (step.id !== "picked" ? "" : one ? "You picked this one. " : "You picked these. ") + (one ? "Choose it if it fits." : "Choose each one that fits.") + " Use \"Not sure\" if you might have, and we'll show it separately." + (st.findIndex(x => x.topic) === i ? " Most settlements are nationwide; the few limited to certain states are marked." : "");
    const cut = step.id !== "picked" && !ui.more.has(step.id) && shown.length > MAX_DOORS + 2 && !shown.slice(MAX_DOORS).some(s => P.door[s.id]);
    const list = cut ? shown.slice(0, MAX_DOORS) : shown;
    body = `<div class="doors">${list.map(doorRow).join("")}</div>${cut ? `<div><button type="button" class="linkbtn" id="more-${step.id.replace(/\W/g, "")}" data-more="${step.id}">Show ${shown.length - MAX_DOORS} more</button></div>` : ""}`;
    picked = shown.some(s => P.door[s.id]);
  }
  const last = i === st.length - 1, pct = progressPct(st, i), from = ui.lastPct == null ? pct : Math.min(ui.lastPct, pct);
  ui.lastPct = pct;
  // What a screen reader hears after the question itself (focus is on it): the topic and the time left, which are only
  // in the small caption above it.
  const left = timeLeft(st, i).replace(/(\d+) min\b/, (m, k) => `${k} minute${k === "1" ? "" : "s"}`);
  const kept = step.id === "pick" ? keptNote(n) : "";
  ui.step = { n: i + 1, title, matches: n, context: [eyebrow, left, kept && "Your earlier answers are kept"].filter(Boolean).join(". ") + "." };
  // Coming back part-way through: the first view after the page loads says the answers were kept, with a fresh start
  // beside it (the results have their own welcome; the start of the check has its own note, keptNote). In the card,
  // after the answers, as keptNote is: a screen reader hears the question first, and on a phone the question stays
  // above the Back / Next bar on that first view, with the band (and "Free") above it.
  const welcome = ui.prevVisit && !ui.bannerSeen && !ui.newOnly && i > 0
    ? `<div class="banner"><span>Welcome back. We kept your answers from ${fmt(ui.prevVisit)}.</span><button type="button" class="btn sm ghost" data-act="eraseanswers">Start over</button></div>` : "";
  return `
  <section class="stage" aria-labelledby="qh">
    <div class="progress" aria-hidden="true"><div style="width:${from}%" data-to="${pct}"></div></div>
    <div class="stagehead">${kept ? "" : `<span class="label">${esc(timeLeft(st, i))}${eyebrow ? ` · ${esc(eyebrow)}` : ""}</span>`}${n ? `<button type="button" class="linkbtn" data-act="finish">See my ${plural(n, "possible match", "possible matches")}</button>` : ""}${kept}</div>
    <div class="qbody"><h2 id="qh" tabindex="-1">${esc(title)}</h2>${sub ? `<p class="sub">${esc(sub)}</p>` : ""}${body}${welcome}</div>
    ${step.id === "letter" && !i ? "" : `<div class="stepnav"><button type="button" class="btn ghost back" data-act="back"${i === 0 ? " disabled" : ""}>${ICON.back}<span class="bl">Back</span></button>
      ${step.id === "letter" ? "</div>" : step.id === "pick" ? `<div class="go solo"><button type="button" class="btn primary" data-act="next" id="next-btn">${pickGo(pickCount())}</button></div></div>` : `<div class="go">${picked ? "" : `<button type="button" class="btn ghost" data-act="next" id="none-btn">${one ? "Not for me" : "None of these"}</button>`}<button type="button" class="btn primary" data-act="next" id="next-btn">${last && step.id !== "topics" ? `<span>See <span class="wide">my </span>results</span>` : "Next"}</button></div></div>`}`}
  </section>
  ${ui.expired ? `<p class="help" style="margin:12px 4px 0">Your saved answers from ${fmt(ui.expired)} were erased, because this page wasn't opened for more than ${EXPIRE_DAYS} days.</p>` : ""}
  ${i === 0 ? AGREE : ""}
  ${saveBar(checkCovers())}`;
}
// One line that says why the list matters: what closes soon, what's quick, what states a payment amount.
function hookLine(list) {
  const urgent = list.filter(isUrgent).length, quick = list.filter(s => s.effort.minutes <= 5 && effStatus(s) !== "auto").length, stated = list.filter(s => s.est && s.est.hi != null).length;
  const parts = [];
  if (urgent) parts.push(`<b class="warn">${urgent} close${urgent === 1 ? "s" : ""} within ${URGENT_DAYS} days</b>`);
  if (quick) parts.push(`<b>${quick}</b> take${quick === 1 ? "s" : ""} 5 minutes or less`);
  if (stated) parts.push(`<b>${stated}</b> state${stated === 1 ? "s" : ""} a payment amount`);
  return parts.join(" · ");
}
// The settlements the check asked about (an unticked one counts as a no): the zero state doesn't offer them again.
function askedIds() {
  const out = new Set();
  curSteps().forEach(st => { if (st.id !== "letter") stepDoors(st).forEach(s => out.add(s.id)); });
  return out;
}
// A settlement you can only file with the ID or PIN from a notice it mailed you: its proof is the notice, its online form
// logs in with the notice's ID (filing.login, from settlements-extras.json), or what to have ready is the ID from it.
const noticeGated = s => s.proof === "notice_id" || !!(s.filing && s.filing.login === "notice-id") || /\bfrom (?:your|the) notice\b/i.test((s.effort && s.effort.docs) || "");
// A settlement for the owners or buyers of one product (a car model, a device, a brand of tea): it fits too few people to
// suggest to someone who hasn't said they have it.
const OWNED = new Set(["Product", "Auto", "Food & drink"]);
const forOwners = s => OWNED.has(s.category);
// For someone with no matches: up to three open, nationwide settlements from topics the check didn't ask about, that
// anyone they cover can file without a notice and without owning a particular product. The widest first: the ones
// everyone is asked about, then those whose form needs no login at all, then the easiest paperwork, the soonest deadline.
function reachPicks() {
  const asked = askedIds(), login = s => (s.filing && s.filing.login === "none" ? 0 : 1);
  return S.filter(s => s.door && effStatus(s) === "open" && !E.unconfirmed(s) && !asked.has(s.id) && !(s.states && s.states.length) && !noticeGated(s) && !forOwners(s) && E.eligibility(s, P).kind === "none")
    .sort((a, b) => (a.door.group === "broad" ? 0 : 1) - (b.door.group === "broad" ? 0 : 1) || login(a) - login(b) || paper(a).rank - paper(b).rank || byDeadline(a, b)).slice(0, 3);
}
// A suggestion's line says what it covers in a neutral tone: the person hasn't said it fits them, so no ✓.
const pickWhy = s => ({ tone: "info", text: `It covers: ${[s.door.note, periodNote(s)].filter(Boolean).join(", ") || s.door.label}` });
// The results heading and its one-line hook, from the answers as they are now. refreshCard keeps them in step after an
// answer inside a card. picks: the zero state's suggestions, when it shows them.
const resultsHead = (n, u, anim) => n ? `You may qualify for ${countUp(n, anim)} settlement${n > 1 ? "s" : ""}` : u ? `${countUp(u, anim)} worth checking` : "Nothing matched yet";
function resultsHook(C, picks) {
  if (C.matches.length) return hookLine(C.matches.map(r => r.s));
  if (C.unsure.length) return "You weren't sure about these. Each one's questions check the class definition in about a minute.";
  const more = !picks || !picks.length ? "" : picks.every(s => s.door.group === "broad") ? " These apply to lots of people, and we add new ones as we find them." : " Here are a few more open nationwide, and we add new ones as we find them.";
  return `That's common: each settlement covers specific purchases, accounts or notices.${more || " We add new ones as we find them."}`;
}
// The newsletter sign-up under the results (or in the zero state): afterRender puts a copy of the footer's form in its
// slot, from "check", and the footer's own steps aside while it's there, so the page has one sign-up form on screen.
const nlPanel = () => `<section class="panel nlpanel" aria-labelledby="nl-res-h"><h3 id="nl-res-h">Get new settlements by email</h3><p>New class action settlements and closing claim deadlines, about twice a month. When you come back${remember ? "" : " with saving on"}, we'll show what was added since this visit.</p><div data-nl-slot="check"><a href="../newsletter/">Sign up for the newsletter</a></div></section>`;
// The phone apps, offered under the results. The site build sets APP_PAGE once an app is in a store, and APP_STORES to
// the listing of each store it's live in (checkPage() in claimwell-site/build.js); both are empty here, and then there
// is no panel. Answers aren't shared between devices, and the panel says so.
const APP_PAGE = "../app/";
const APP_STORES = {"ios":"https://apps.apple.com/app/id6841149177","android":"https://play.google.com/store/apps/details?id=com.vaulith.classback"};
// A tab the Classback app itself opened: from=app in the address, or the note the site's other pages keep for the tab
// (classback-from-app, which this page only reads) says so for sure: "1". There the app is never offered. The note's
// other value, "2", is site.js's guess for a tab that began on a page the app can open with no referrer, which is
// mostly people who came from an email, a text or a bookmark: they are offered the app like anyone else.
const inAppTab = (search, note) => note === "1" || /[?&]from=app(?:&|$)/.test(search);
// This phone's store listing, where the app is the first ask (owner, 2026-12-28): an iPhone or Android phone whose
// store has the app. Empty on a computer, for a store without the app, and in a tab the app opened.
const phoneStore = (ua, search, note) => { const k = /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/i.test(ua) ? "android" : ""; return (k && !inAppTab(search, note) && APP_STORES[k]) || ""; };
// Asked once, as the page loads. Where the browser won't let the note be read there's no telling about the tab: no
// phone's store then (the computer's order), and the address alone says whether the app opened it.
const [PHONE_STORE, IN_APP] = (() => { try { const note = sessionStorage.getItem("classback-from-app"); return [phoneStore(navigator.userAgent || "", location.search, note), inAppTab(location.search, note)]; } catch (e) { return ["", inAppTab(location.search, null)]; } })();
// n: how many matches there are to keep up with. On a phone the button goes straight to its store and is the main one.
const appPanel = n => !APP_PAGE || IN_APP ? "" : `<section class="panel apppanel${PHONE_STORE ? " first" : ""}" aria-labelledby="app-res-h"><h3 id="app-res-h">${n ? "Get reminders before these deadlines" : "Get the Classback app"}</h3><p>The free Classback app keeps your matches and claims in one place and can remind you a week and a day before the deadline of each claim you haven't filed yet. No account. Your answers stay on this device, so the app asks them again.</p><a class="btn${PHONE_STORE ? " primary" : ""}" href="${PHONE_STORE || APP_PAGE}"${PHONE_STORE ? ' rel="external noopener"' : ""}>Get the app</a></section>`;
// The two asks under the results. On a computer: the sign-up, then the app, and the app only with matches (reminders
// are for claims there are to file). On a phone whose store has the app: the app first, whatever the results, then the
// sign-up. In a tab the app opened: the sign-up alone.
const asks = n => PHONE_STORE ? appPanel(n) + nlPanel() : nlPanel() + (n ? appPanel(n) : "");
const countUp = (n, anim) => `<span aria-hidden="true" class="countup"${anim && n > 1 ? ` data-to="${n}"` : ""}>${n}</span><span class="sr">${n}</span>`;
// After the names: the rest of the settlements in the check, still there to ask about (the full check, answers kept).
// primary: with nothing matched, it's the page's main way on.
function othersBtn(primary) {
  if (E.checkPath(P) !== "picks") return "";
  const picked = new Set(E.pickedIds(S, P, TODAY_ISO)), n = openInCheck().filter(s => !picked.has(s.id)).length;
  const left = allNames().flatMap(x => x.ids).filter(id => !picked.has(id)).length;
  return left ? `<button type="button" class="btn${primary ? " primary" : ""}" id="others-btn" data-act="others">Ask me about the ${n ? `other ${n} open one${n === 1 ? "" : "s"}` : "rest"}</button>` : "";
}
function vResults() {
  const C = classify();
  const enter = !ui.entered.has("results"); ui.entered.add("results");
  const urgent = C.matches.filter(r => isUrgent(r.s)).sort((a, b) => byDeadline(a.s, b.s));
  const rest = C.matches.filter(r => !isUrgent(r.s)).sort((a, b) => easyFirst(a.s, b.s));
  const n = C.matches.length, u = C.unsure.length;
  const newN = ui.returning ? newDoors().length : 0;
  const welcome = ui.returning ? `<div class="banner"><span>Welcome back. We kept your answers from ${fmt(ui.prevVisit)}.${ui.newIds.size ? ` <b>${plural(ui.newIds.size, "new settlement")} match${ui.newIds.size > 1 ? "" : "es"} them.</b>` : ""}${newN ? ` ${plural(newN, "settlement")} added since then.` : ui.newIds.size ? "" : ui.newChecked ? " You've looked at the new ones." : " No new matches since then."}</span>${newN ? `<button type="button" class="btn sm primary" data-act="seenew">Check the new ${newN > 1 ? "ones" : "one"}</button>` : ""}</div>` : "";
  const cls = enter ? "cards enter" : "cards";
  const cards = (rows, startFirst, row) => rows.map((r, k) => card(r.s, whyText(r), { start: startFirst && k === 0, whyFrom: "check", row })).join("");
  const picks = n || u ? [] : reachPicks();
  const head = resultsHead(n, u, enter), hook = resultsHook(C, picks);
  // The heading is read when focus lands on it; the announcement adds only what it doesn't say.
  ui.step = { results: true, title: n ? `You may qualify for ${plural(n, "settlement")}.` : u ? `${u} worth checking.` : "Nothing matched yet.",
    extra: n && urgent.length ? `${urgent.length} close${urgent.length === 1 ? "s" : ""} within ${URGENT_DAYS} days.` : "" };
  const unsureGroup = u ? `<section class="group" aria-labelledby="g-unsure"><h3 class="label" id="g-unsure">Worth checking · you weren't sure</h3><div class="${cls}">${cards(C.unsure, !n, "unsure")}</div></section>` : "";
  let body;
  if (n) body = `${urgent.length ? `<section class="group" aria-labelledby="g-soon"><h3 class="label soon" id="g-soon">Closing soon · within ${URGENT_DAYS} days</h3><div class="${cls}">${cards(urgent, true, "matches")}</div></section>` : ""}
    ${rest.length ? `<section class="group" aria-labelledby="g-easy"><h3 class="label" id="g-easy">${urgent.length ? "Then, easiest first" : "Easiest first"}</h3><div class="${cls}">${cards(rest, !urgent.length, "matches")}</div></section>` : ""}${unsureGroup}`;
  else if (u) body = unsureGroup;
  else {
    const allPicked = E.topicOptions(S, P, TODAY_ISO, TOPICS).every(o => P.topics.includes(o.topic));
    // "Cover lots of people" only when every suggestion is one of the broad ones; otherwise they're just more to look at.
    const reachLabel = picks.every(s => s.door.group === "broad") ? "Settlements that cover lots of people" : "A few more open nationwide";
    // One primary action: asking about the topics left (or, once all were asked, searching), never each suggestion too.
    // After the names, the rest are offered by number instead, and first: someone who tapped a name or two and didn't fit
    // has most of the check still ahead, so the way on is above the suggestions, not under them.
    const others = othersBtn(true), first = allPicked && !others;
    body = `${others ? `<div class="zero-ways lead">${others}</div>` : ""}${picks.length ? `<section class="group" aria-labelledby="g-reach"><h3 class="label" id="g-reach">${reachLabel}</h3><div class="${cls}">${picks.map(s => card(s, pickWhy(s), { quiet: true, row: "none" })).join("")}</div></section>` : ""}
      <div class="zero-ways">${others || allPicked ? "" : `<button type="button" class="btn primary" data-act="alltopics-go">Ask me about all topics</button>`}<a class="btn${first ? " primary" : ""}" href="#search">Search a company</a><a class="btn" href="#letter">Check a letter</a></div>
      ${asks(0)}`;
  }
  // With settlements to show, the sign-up and the app (asks) come after them, before what the answers ruled out.
  if ((n || u) && othersBtn()) body += `\n  <div class="row others">${othersBtn()}</div>`;
  if (n || u) body += `\n  ${asks(n)}`;
  return `${welcome}
  <div class="vhead"><h2 id="rh" tabindex="-1" data-n="${n}" data-u="${u}">${n ? okMark(enter, false) : ""}<span>${head}</span></h2></div>
  <p class="hook"${hook ? "" : " hidden"}>${hook}</p>
  <div class="row" style="margin:-6px 0 6px"><button type="button" class="btn sm ghost" data-act="restart">Change my answers</button></div>
  ${body}
  ${C.ruledOut.length ? `<details class="group ruled"${ui.ruledOpen ? " open" : ""}><summary class="label">Ruled out by your answers (${C.ruledOut.length})</summary><div class="cards">${C.ruledOut.map(r => card(r.s, whyText(r), { whyFrom: "check", row: "ruledOut" })).join("")}</div></details>` : ""}
  <div class="row erasebar"><button type="button" class="linkbtn quiet" data-act="eraseanswers">Start over</button></div>
  <details class="group more narrow-only"><summary>Where these facts come from</summary><p class="help">${esc(dataSummary())}</p></details>`;
}

/* ---------- view: my claims ---------- */
// Dates for the person's own calendar: each settlement's deadline (or opening day), plus any payment's redeem-by date.
// The calendar titles don't name the settlement (they can show on a lock screen); the descriptions do. Each date also
// carries, for this page only, the settlement it belongs to (name) and what the date is (what): the "Deadline
// reminders" list shows those, since every title reads the same.
const CAL_WHAT = { deadline: "Claim deadline", opens: "Claim form opens by this date", update: "Last day to update your details", redeem: "Redeem your payment by this date" };
const calKind = uid => (/-(deadline|opens|update|redeem)@claimwell$/.exec(String(uid)) || [])[1] || "deadline";
function calEvents(list) {
  const out = [];
  list.forEach(s => E.settlementEvents(s, TODAY_ISO).forEach(e => out.push(Object.assign({}, e, { name: s.short || s.name, what: CAL_WHAT[calKind(e.uid)] }))));
  P.filed.forEach(f => {
    if (f.paid || !f.expiry || daysUntil(f.expiry) < 0) return;
    const s = byId(f.sid);
    out.push({ uid: `${f.sid}-redeem@claimwell`, date: f.expiry, title: "Redeem your settlement payment (Classback)",
      description: `${s ? s.name : f.name || "Your"} settlement. Settlement payments expire. Redeem or deposit yours before this date. Added from Classback, an independent guide.`, url: s && s.officialUrl || null, alarms: [14, 3],
      name: s ? s.short || s.name : f.name || "A filed claim", what: CAL_WHAT.redeem });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function calendarList() {
  const ms = myMatches(classify());
  return calEvents(ms.filter(s => !filedRec(s.id)));
}
// The "Deadline reminders" list and its button: each date named by its settlement and what it is, never by the
// calendar's own title. Redrawn in place when a date changes (a redeem-by date, an answer inside a card).
function remindersBody() {
  const rem = calendarList();
  if (!rem.length) return `<p>No dates yet. They appear once you have matches to file.</p>`;
  return `<ul class="remlist">${rem.map(r => `<li><span class="d">${short(r.date)}</span><span><span class="n">${esc(r.name)}</span><span class="w">${esc(r.what)}</span></span></li>`).join("")}</ul>
      <div class="row"><button class="btn sm" type="button" data-act="calendar">${ICON.cal}Add ${rem.length === 1 ? "this date" : `these ${rem.length} dates`} to my calendar</button></div>`;
}
function refreshReminders() {
  const el = document.getElementById("rembody"), html = el && remindersBody();
  if (el && el.innerHTML !== html) el.innerHTML = html;
}
function downloadCalendar(ev) {
  ev = ev || calendarList();
  if (!ev.length) { toast("No dates to add yet."); return; }
  const url = URL.createObjectURL(new Blob([E.calendarFile(ev, TODAY_ISO)], { type: "text/calendar" }));
  const a = document.createElement("a"); a.href = url; a.download = "classback-dates.ics";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast("Calendar file saved. Open it to add the dates.");
}
function payOptions(s) { const f = s.ready.find(x => x.key === "pay"); return f ? f.options : PAYS; }
// A filed claim's settlement (or what was saved about it, once it has left the list) and how it was sent.
function trackerCtx(f) {
  const gone = !byId(f.sid);
  const s = byId(f.sid) || { id: f.sid, name: f.name || "A settlement no longer in our list", short: f.name || f.sid, administrator: f.administrator || null, officialUrl: f.officialUrl || null, hearing: null, ready: [] };
  return { gone, s, mail: X.mail[f.sid] || { on: false, date: "", track: "" } };
}
// Where the claim is: filed (or mailed), the court's final approval, payments sent, paid to you.
function trackerStages(f, c) {
  const { s, mail } = c;
  const hearing = s.hearing, hearingPassed = hearing && daysUntil(hearing) < 0;
  // The court's final approval, when the record has its date (settlements-extras.json), says so outright.
  const approved = E.isDay(s.finalApproval) && daysUntil(s.finalApproval) <= 0;
  const stages = [
    { t: mail.on ? "Mailed" : "Filed", d: short(mail.on && mail.date ? mail.date : f.filedOn), done: true },
    { t: "Court final approval", d: approved ? `approved ${short(s.finalApproval)}` : hearing ? `hearing ${short(hearing)}` : "date not set", done: approved || hearingPassed || !!f.paid },
    { t: "Payments sent", d: "usually weeks to months later", done: !!f.paid },
    { t: "Paid to you", d: f.paid ? money(f.paidAmt || 0) : "", done: !!f.paid }
  ];
  return stages.map(x => `<div class="${x.done ? "done" : ""}">${x.t}<small>${esc(x.d)}</small></div>`).join("");
}
// What to do next for a filed claim, from what's filled in so far.
function trackerAlerts(f, c) {
  const { gone, s, mail } = c;
  const al = [];
  if (gone) al.push({ c: "", i: "i", t: "This settlement has left our list, usually because its deadline passed. Leaving our list doesn't affect your claim: keep tracking the payment here." });
  if (!f.paid) {
    const digital = f.pay && f.pay !== "Paper check" && f.pay !== "Account credit";
    if (!f.conf && !mail.on) al.push({ c: "", i: "•", t: "Add the claim confirmation from the administrator's email or the last page of the form. You'll need it if anything goes wrong." });
    if (mail.on && !mail.date) al.push({ c: "", i: "•", t: "Add the day you mailed it. Certified mail with a return receipt is your proof it arrived." });
    if (digital) al.push({ c: "", i: "•", t: `Payment will come by email from ${s.administrator || "the administrator"}. These emails often land in spam, and the payment link expires. When it arrives, enter the "redeem by" date below, then add it to your calendar.` });
    if (f.pay === "Paper check") al.push({ c: "", i: "•", t: "Checks expire. Cash or deposit it as soon as it arrives; the void date is printed on it." });
    if (f.pay === "Account credit") al.push({ c: "", i: "•", t: "The credit goes to the account you named on the form. Check your statements after payments go out." });
    if (!f.pay) al.push({ c: "", i: "•", t: "Pick the payment method you chose on the form, so you know what to watch for." });
    if (f.expiry) { const d = daysUntil(f.expiry); al.push({ c: d <= 14 ? "hot" : "", i: "!", t: d >= 0 ? `Redeem your payment by ${fmt(f.expiry)}: ${d} day${d === 1 ? "" : "s"} left.` : `The redeem-by date (${fmt(f.expiry)}) has passed. Contact ${s.administrator || "the administrator"} through the official site; they can sometimes reissue it.` }); }
    al.push({ c: "", i: "•", t: `Moving? Update your address with ${s.administrator || "the administrator"} on the official site so a check or notice can reach you.` });
  } else al.push({ c: "ok", i: "✓", t: `Paid ${money(f.paidAmt || 0)}. Nice.` });
  return al.map(a => `<div class="alert ${a.c}"><span aria-hidden="true">${a.i}</span><span>${esc(a.t)}</span></div>`).join("");
}
const canCalRedeem = f => !f.paid && E.isDay(f.expiry) && daysUntil(f.expiry) >= 0;
function trackerRow(f) {
  const c = trackerCtx(f), { s, mail } = c;
  const opts = payOptions(s).includes(f.pay) || !f.pay ? payOptions(s) : payOptions(s).concat([f.pay]);
  const fresh = ui.freshFiled === f.sid;
  const proof = mail.on
    ? `<div><label for="tm-${s.id}">Mailed on</label><input class="inp" type="date" id="tm-${s.id}" data-mail="${s.id}" data-k="date" value="${esc(mail.date)}"></div>
       <div><label for="tt-${s.id}">Mail tracking number (optional)</label><input class="inp" id="tt-${s.id}" data-mail="${s.id}" data-k="track" value="${esc(mail.track)}" autocomplete="off" maxlength="60"></div>`
    : `<div class="wide"><label for="tc-${s.id}">Claim confirmation (shown after you submit, not the code on your notice)</label><input class="inp" id="tc-${s.id}" data-track="${s.id}" data-k="conf" value="${esc(f.conf || "")}" autocomplete="off" maxlength="120" placeholder="Paste your confirmation number"></div>`;
  return `
  <article class="trow${fresh ? " fresh" : ""}" id="trow-${s.id}" aria-labelledby="tt-h-${s.id}">
    ${fresh ? `<div class="filedok">${okMark(true, true)}<span><b>Marked as filed.</b> ${mail.on ? "Add the day you mailed it." : "Paste the confirmation while it's still on your screen."}</span></div>` : ""}
    <div class="trow-head"><div style="min-width:0"><h3 class="title" id="tt-h-${s.id}" tabindex="-1">${esc(s.name)}</h3><div class="caption">${esc(s.administrator || "")}${s.administrator ? " · " : ""}filed ${fmt(f.filedOn)}</div></div>${officialLink(s, false)}</div>
    <div class="stages">${trackerStages(f, c)}</div>
    <label class="switch"><input type="checkbox" role="switch" id="tmail-${s.id}" data-mailon="${s.id}" ${mail.on ? "checked" : ""}><span>Filed by mail</span></label>
    <div class="tfields">
      ${proof}
      <div><label for="tp-${s.id}">Payment method you chose</label><select class="sel" id="tp-${s.id}" data-track="${s.id}" data-k="pay"><option value="">Choose…</option>${opts.map(o => `<option ${o === f.pay ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></div>
      <div><label for="te-${s.id}">Redeem-by date (from the payment email or check)</label><input class="inp" type="date" id="te-${s.id}" data-track="${s.id}" data-k="expiry" value="${esc(f.expiry || "")}"></div>
    </div>
    <div class="alerts">${trackerAlerts(f, c)}</div>
    <div class="row">${f.paid ? `<button type="button" class="btn sm" id="ud-${s.id}" data-unpaid="${s.id}">Undo paid</button>` : `<label class="sr" for="pa-${s.id}">Amount received</label><input class="inp" id="pa-${s.id}" placeholder="Amount, e.g. 24.50" inputmode="decimal" maxlength="20" style="max-width:200px"><button type="button" class="btn sm" id="mp-${s.id}" data-paid="${s.id}">Mark paid</button>`}${f.paid ? "" : `<button type="button" class="btn sm" data-calredeem="${s.id}"${canCalRedeem(f) ? "" : " hidden"}>${ICON.cal}Add the redeem-by date to my calendar</button>`}<button type="button" class="linkbtn" data-unfile="${s.id}">Not filed after all</button></div>
  </article>`;
}
// After a tracker field changes: its stages, notes and calendar button are redrawn where they are. A full redraw would
// pull focus back into the field just left, so a Tab or a tap on the next field would land in the old one again.
function refreshTracker(sid) {
  const row = document.getElementById("trow-" + sid), f = filedRec(sid);
  if (!row || !f) return;
  const c = trackerCtx(f), st = row.querySelector(".stages"), al = row.querySelector(".alerts"), cal = row.querySelector("[data-calredeem]");
  if (st) st.innerHTML = trackerStages(f, c);
  if (al) al.innerHTML = trackerAlerts(f, c);
  if (cal) cal.hidden = !canCalRedeem(f);
  refreshReminders();  // a redeem-by date added, changed or cleared: the reminders list and its count follow
}
function vMine() {
  const C = classify(), ms = myMatches(C);
  const enter = !ui.entered.has("mine"); ui.entered.add("mine");
  const cls = enter ? "cards enter" : "cards";
  const toFile = ms.filter(s => !filedRec(s.id) && effStatus(s) !== "auto").sort((a, b) => (isUrgent(b) - isUrgent(a)) || (isUrgent(a) ? byDeadline(a, b) : easyFirst(a, b)));
  const autos = ms.filter(s => effStatus(s) === "auto");
  const unsure = C.unsure.map(r => r.s).filter(s => !filedRec(s.id));
  const filed = P.filed.slice().sort((a, b) => b.filedOn.localeCompare(a.filedOn));
  const paid = filed.filter(f => f.paid).reduce((a, f) => a + (+f.paidAmt || 0), 0);
  const t = { quick: toFile.filter(s => s.effort.minutes <= 5).length };
  const nothing = !ms.length && !filed.length && !unsure.length;
  ui.step = { title: "My claims." };
  return `
  <div class="vhead"><h2 class="rh" id="rh" tabindex="-1">My claims</h2>${nothing ? "" : `<a class="btn sm ghost" href="#check">Change my answers</a>`}</div>
  ${nothing ? "" : `<div class="strip">
    <div><div class="label">To file</div><div class="big">${toFile.length}</div><div class="small">${t.quick} take 5 minutes or less</div></div>
    <div><div class="label">Worth checking</div><div class="big">${unsure.length}</div><div class="small">you weren't sure</div></div>
    <div><div class="label">Filed</div><div class="big">${filed.length}</div><div class="small">${filed.filter(f => !f.paid).length} waiting for payment</div></div>
    <div><div class="label">Paid to you</div><div class="big">${money(paid)}</div></div>
  </div>`}
  ${nothing ? `<div class="empty"><h3>Nothing here yet</h3><p>Take the quick check. Your matches, the details each form needs, and your filed claims will collect here.</p><a class="btn primary" href="#check">Start the quick check</a></div>` : ""}
  ${toFile.length ? `<section class="group" aria-labelledby="g-tofile"><h3 class="label" id="g-tofile">Your possible matches · closing soon first, then easiest</h3><div class="${cls}">${toFile.map((s, k) => card(s, null, { start: k === 0 })).join("")}</div></section>` : ""}
  ${unsure.length ? `<section class="group" aria-labelledby="g-munsure"><h3 class="label" id="g-munsure">Worth checking · you weren't sure</h3><div class="${cls}">${unsure.map(s => card(s)).join("")}</div></section>` : ""}
  ${autos.length ? `<section class="group" aria-labelledby="g-auto"><h3 class="label" id="g-auto">Paid automatically · just keep your address current</h3><div class="${cls}">${autos.map(s => card(s)).join("")}</div></section>` : ""}
  ${filed.length ? `<section class="group" aria-labelledby="g-filed"><h3 class="label" id="g-filed">Filed · tracking your payment</h3><div class="cards">${filed.map(trackerRow).join("")}</div></section>` : ""}
  <section class="group" aria-labelledby="g-details"><h3 class="label" id="g-details" tabindex="-1">Your details</h3>
    <div class="panel"><p>Filled in once, used on every claim's form details. Kept on this device.</p>
      ${detailsForm("me", false)}</div></section>
  <section class="group" aria-labelledby="g-dates"><h3 class="label" id="g-dates">Deadline reminders</h3>
    <div class="panel">
      <p>Add these dates to your own calendar, with alerts a week and a day before each deadline. Nothing is sent to us, and no one else reminds you. Calendar alerts can show on a lock screen, so they don't name the settlement; each entry's notes do.</p>
      <div class="rembody" id="rembody">${remindersBody()}</div>
    </div></section>
  <section class="group" aria-labelledby="g-data"><h3 class="label" id="g-data">Your data</h3>
    <div class="panel"><p>Everything Classback keeps is on this device: your answers, your details and your claims. None of it is sent to us. PINs and confirmation codes from a notice are kept in this tab only, never saved with your answers. The newsletter is separate: if you sign up, your email address goes through our sign-up service on Google Cloud to Resend, our email provider, and this browser keeps a note that you did, so the site stops offering it.</p>
      ${saveBar("")}
      <div class="row"><button class="btn sm" type="button" data-act="eraseanswers">Start the check over</button><button class="btn sm" type="button" data-act="erase">Erase everything on this device</button></div></div></section>`;
}

/* ---------- view: letter ---------- */
const SAMPLE = `Subject: You're owed money — Toyota Airbag Settlement

Our records show you owned or leased a Toyota Corolla, Avalon or Tacoma and may be eligible for a payment from the Toyota airbag settlement.

To receive your payment, verify your identity and pay the $4.99 processing fee at:
https://toyota-airbag-payout.example/verify

Official settlement website: https://www.airbagcontrolunitsettlement.com/`;
// Settlements people learn about from a notice (a breach letter, a postcard with an ID): a list to find who wrote.
const noticeBased = () => S.filter(s => s.door && effStatus(s) !== "ended" && (s.door.group === "notice" || s.proof === "notice_id")).sort((a, b) => a.short.localeCompare(b.short));
// The letter checker's reasons: warning signs first, then the rest in the engine's order. A long list shows the first
// few, and the others are one tap away, so the verdict and what to do stay in view.
const REASONS_SHOWN = 5;
function reasonList(reasons) {
  const IC = { good: "✓", bad: "!", meh: "?" };
  const row = x => `<div class="check ${esc(x.tone)}"><span class="ic" aria-hidden="true">${IC[x.tone] || "?"}</span><span>${esc(x.text)}</span></div>`;
  const all = reasons.filter(x => x.tone === "bad").concat(reasons.filter(x => x.tone !== "bad"));
  const cut = all.length > REASONS_SHOWN + 1 ? REASONS_SHOWN : all.length, rest = all.slice(cut);
  return `<div class="checks">${all.slice(0, cut).map(row).join("")}</div>${rest.length ? `<details class="more"><summary>Show ${plural(rest.length, "more reason")}</summary><div class="checks">${rest.map(row).join("")}</div></details>` : ""}`;
}
// The settlements a message names. Under a scam warning they're the real ones, to file on their official sites only: a
// neutral line (never the ✓ of a match) and quiet buttons, so nothing there reads as backing the message.
function letterMentions(r, enter) {
  const n = Math.min(r.mentions.length, 3), scam = r.kind === "scam";
  if (!n) return "";
  const head = scam ? (n > 1 ? `The real settlements it names (${n}) · file only on their official sites` : "The real settlement it names · file only on its official site")
    : r.mentions.length > 1 ? `Settlements it mentions (${r.mentions.length})` : "The settlement it mentions";
  const why = m => ({ tone: "info", text: scam ? (m.strong ? "Named in the message" : "The message may be about this one") : m.strong ? "Named in your message" : "Possibly what your message is about" });
  return `<section class="group" aria-labelledby="g-ment"><h3 class="label" id="g-ment">${head}</h3><div class="cards${enter}">${r.mentions.slice(0, 3).map(m => card(m.s, why(m), { quiet: scam })).join("")}</div></section>`;
}
// A case we don't list can still be real. How to find out from the court or the administrator, never from the message.
const NOT_LISTED = `<div class="notlisted"><h4>How to find out if it's real</h4><ol>
      <li><b>Leave the message alone for now.</b> Don't tap its links, call its numbers or reply.</li>
      <li><b>Find the case in it.</b> A real notice usually names the court and the case number.</li>
      <li><b>Ask the court.</b> Find the court's own website or phone number yourself, not in the message, then look the case up there, or ask the clerk's office, to see if that case number exists and has a settlement.</li>
      <li><b>Then ask the administrator.</b> Use the settlement website or phone number the court's papers give, and ask if the notice is theirs.</li>
      <li><b>Stop if it asks for a fee</b>, a password, a bank login or a gift card. Real settlements never do.</li></ol></div>`;
const LETTER_EMPTY = "Paste or type the letter's text first.";
function vLetter() {
  const r = ui.letterResult; let res = "";
  if (r) {
    const enter = ui.entered.has("letter:" + r.headline + r.mentions.length) ? "" : " enter"; ui.entered.add("letter:" + r.headline + r.mentions.length);
    // The engine's subline (what its headline doesn't prove) always sits right under the headline.
    // A message that names nothing we track: the search is one tap away, right under the advice that suggests it.
    const find = r.kind === "unclear" && !r.mentions.length ? `<div class="letter-acts"><a class="btn sm" href="#search">${ICON.find}Search a company</a></div>${NOT_LISTED}` : "";
    res = `<div class="lverdict ${r.kind}"><div class="lv-ic" aria-hidden="true">${r.kind === "scam" ? "!" : r.kind === "real" ? SVG_LINK : "?"}</div><div><h3 id="lv-h" tabindex="-1">${esc(r.headline)}</h3>${r.subline ? `<p class="lv-sub">${esc(r.subline)}</p>` : ""}<p>${esc(r.advice)}</p>${find}</div></div>
      <section class="group" aria-labelledby="g-why"><h3 class="label" id="g-why">Why we think so</h3>${reasonList(r.reasons)}
        <p class="help">This checks the wording and links of what you pasted, and it can be wrong. The official settlement site is the final word.</p></section>
      ${letterMentions(r, enter)}`;
  }
  const scan = ui.scan || {}, notices = noticeBased();
  const resume = ui.fromCheck || (!P.done && (P.step === "pick" || P.step === "letter"));
  ui.step = { title: "Is your settlement letter real?" };
  return `
  <div class="vhead"><h2 class="rh" id="rh" tabindex="-1">Is your settlement letter real?</h2></div>
  <p class="muted rh-intro" style="margin:-4px 0 14px;max-width:62ch">${LETTER_INTRO}</p>
  <form class="letter" id="letterform"><label class="flabel" for="letter-text">Paste the email, or type what the letter says, including any website address</label>
    <textarea id="letter-text"${ui.letterErr ? ' aria-invalid="true" aria-describedby="letter-err"' : ""}>${esc(ui.letter)}</textarea>
    <p class="fielderr" id="letter-err"${ui.letterErr ? "" : " hidden"}>${LETTER_EMPTY}</p>
    ${OCR_BASE ? `<p class="help scanhelp">${SVG_LOCK}Read in your browser. The photo isn't saved or sent.</p>` : ""}
    ${scan.reading ? `<div class="reading" role="status"><div class="rd-page" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><b></b></div><div><strong>Reading the text…</strong><span>Right here in your browser, so nothing is uploaded. The first scan takes a little longer.</span></div></div>` : ""}
    ${scan.note ? `<div class="scannote"><span class="ic" aria-hidden="true">!</span><div><p>${esc(scan.note)}</p><button class="btn sm" type="button" data-act="scan">${SVG_CAMERA}Try another photo</button></div></div>` : ""}
    <div class="letter-acts"><button class="btn primary" type="submit">Check it</button>${OCR_BASE && !scan.reading ? `<button class="btn" type="button" id="scan-btn" data-act="scan">${SVG_CAMERA}Scan a letter or screenshot</button>` : ""}<button class="btn" type="button" id="sample-btn" data-act="sample">Try a sample scam email</button></div>
    ${AGREE}
    ${OCR_BASE ? `<input id="letter-photo" type="file" accept="image/*" hidden>` : ""}
  </form>${res}
  ${notices.length ? `<details class="group find"${ui.noticeOpen ? " open" : ""}><summary>Or find who sent it (${notices.length} settlements that send notices)</summary>
    <label class="sr" for="nq">Company that sent the notice</label><input class="inp filterbox" id="nq" type="search" placeholder="Type the company's name" autocomplete="off" autocapitalize="off" spellcheck="false">
    <div class="atoz" id="notice-list">${notices.map(s => `<a href="#file=${esc(s.id)}" data-name="${esc(E.fold ? E.fold(s.short + " " + s.name) : (s.short + " " + s.name).toLowerCase())}">${esc(s.short)}</a>`).join("")}</div></details>` : ""}
  ${resume ? `<div class="resume"><p>${r ? "Done here?" : "Don't have it handy?"} Pick up the quick check where you left off.</p><button type="button" class="btn primary" data-act="resume">Continue the quick check</button></div>` : ""}`;
}

/* ---------- letter: scan a photo or screenshot ---------- */
// The text reader (Tesseract.js, Apache License 2.0) is copied into the site from npm by claimwell-site/build.js, which
// names its folder in <meta name="classback-ocr">; without that tag (this page opened on its own) there's no scan
// button. It loads from the site itself, only when someone picks a photo. The photo is read in this browser, in a Web
// Worker that runs under this page's own Content-Security-Policy (so it can't connect anywhere but this site), with
// nothing cached or stored, and the worker is ended once the text is read. "accept=image/*" also offers the camera
// on phones.
const OCR_BASE = (document.querySelector('meta[name="classback-ocr"]') || {}).content || "";
const SVG_CAMERA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const SVG_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/></svg>';
const SVG_LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
// What the letter checker does, in one sentence: under the page's h1 on wide screens, and in the view on phones.
const LETTER_INTRO = `${OCR_BASE ? "Paste the text, or scan a photo or screenshot of it." : "Paste the text."} We'll tell you if it names a settlement we list, where the links it can see point, and any warning signs.`;
const SCAN_NO_TEXT = "Couldn't find any text in that photo. Try a clearer, straight-on photo, or paste the text.";
const SCAN_NOT_READ = "Couldn't read that photo here. Try another photo, or paste the text.";
// About 5 megapixels: plenty for a letter's text, and quick to read on a phone.
const SCAN_MAX_PIXELS = 5e6;
let scanSeq = 0, readerLoad = null;
function loadReader() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!readerLoad) readerLoad = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = OCR_BASE + "tesseract.min.js";
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error("the text reader didn't start")));
    s.onerror = () => { readerLoad = null; s.remove(); reject(new Error("the text reader didn't load")); };
    document.head.appendChild(s);
  });
  return readerLoad;
}
// The photo the right way up (a phone camera often stores it sideways with a tag saying so), scaled down if it's
// bigger than the reader needs. If the browser can't do that, the reader gets the file as it is.
async function photoForReader(file) {
  if (typeof createImageBitmap !== "function") return file;
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) { return file; }
  const k = Math.min(1, Math.sqrt(SCAN_MAX_PIXELS / (bmp.width * bmp.height)));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  const blob = await new Promise(r => c.toBlob(r, "image/png"));
  c.width = c.height = 0;
  return blob || file;
}
async function readPhoto(file) {
  const T = await loadReader();
  // Every path is this site's own copy: the reader's defaults point at a CDN, and the page's policy would block that.
  const worker = await T.createWorker("eng", T.OEM.LSTM_ONLY, {
    workerPath: OCR_BASE + "worker.min.js", corePath: OCR_BASE + "core/", langPath: OCR_BASE + "lang", cacheMethod: "none", gzip: true
  });
  try { const { data } = await worker.recognize(await photoForReader(file)); return data.text || ""; }
  finally { worker.terminate(); }
}
async function scanPhoto(file) {
  if (!file) return;
  const id = ++scanSeq;
  ui.scan = { reading: true }; render(); say("Reading the text in your photo.");
  let text = "", failed = false;
  try { text = E.tidyScan(await readPhoto(file)); } catch (err) { console.error(err); failed = true; }
  if (id !== scanSeq) return;
  // No text: say so, with the way on, and keep keyboard focus on the scan button.
  if (!text) { ui.scan = { note: failed ? SCAN_NOT_READ : SCAN_NO_TEXT }; render("scan-btn"); say(ui.scan.note); return; }
  ui.scan = null; ui.letterErr = false; ui.letter = text; ui.letterResult = E.analyzeMessage(text, S);
  render("scan-btn");
  say(`Text read from your photo and put in the box. ${ui.letterResult.headline}`);
  const v = document.querySelector(".lverdict");
  if (v) glideTo(v, "start");
}

/* ---------- view: search ---------- */
function searchResults(q, typing) {
  const live = S.filter(s => effStatus(s) !== "ended");
  ui.searchN = 0;
  if (!q.trim()) return `<section class="group" aria-labelledby="g-az"><h3 class="label" id="g-az">Every settlement on our list, A to Z</h3><div class="atoz">${live.map(s => s.short).sort((a, b) => a.localeCompare(b)).map(n => `<button type="button" data-q="${esc(n)}">${esc(n)}</button>`).join("")}</div></section>`;
  const r = E.search(q, IX, typing);
  if (r.empty) return `<div class="empty"><h3>Type a company, product or store</h3><p>For example Hyundai, GoodRx, ATM, Kroger, or an everyday word like "dog" or "apartment".</p></div>`;
  const keep = x => effStatus(x.s) !== "ended";
  const best = r.best.filter(keep), partial = r.partial.filter(keep);
  const fix = r.fixes.length ? `<p class="fixnote">Showing results for ${r.fixes.map(f => `“${esc(f.to)}”`).join(", ")} instead of ${r.fixes.map(f => `“${esc(f.from)}”`).join(", ")}.</p>` : "";
  if (best.length) { ui.searchN = best.length; return `${fix}<section class="group" aria-labelledby="g-res"><h3 class="label" id="g-res" tabindex="-1">${best.length} result${best.length === 1 ? "" : "s"} for “${esc(q)}”</h3><div class="cards">${best.map(x => card(x.s)).join("")}</div></section>`; }
  if (partial.length) { ui.searchN = partial.length; return `${fix}<section class="group" aria-labelledby="g-res"><h3 class="label" id="g-res" tabindex="-1">Nothing matches all of “${esc(q)}”. These match part of it</h3><div class="cards">${partial.map(x => card(x.s)).join("")}</div></section>`; }
  return `<div class="empty"><h3>No open settlement for “${esc(q)}” in our list</h3><p>We list ${live.length} settlements. Try the company's name, a product or a store, or take the quick check: it asks about everyday things, so you don't need a name.</p><div class="row"><a class="btn primary" href="#check">Start the quick check</a><a class="btn" href="#letter">Check a letter</a></div></div>`;
}
// Screen readers hear the count once typing pauses, never the result cards themselves.
let searchSayT;
function announceSearch() {
  clearTimeout(searchSayT);
  searchSayT = setTimeout(() => {
    const q = ui.q.trim();
    const msg = !q ? "" : ui.searchN ? `${plural(ui.searchN, "result")} for ${q}` : `No open settlement matches ${q}`;
    if (msg && msg !== ui.searchSaid) say(msg);
    ui.searchSaid = msg;
  }, 700);
}
function vSearch() {
  ui.step = { title: "Search a company." };
  return `
  <div class="vhead"><h2 class="rh" id="rh" tabindex="-1">Search a company</h2></div>
  <form class="searchbox" id="searchform" role="search"><label class="sr" for="q">Company or product</label><input id="q" type="search" value="${esc(ui.q)}" placeholder="e.g. Hyundai, GoodRx, ATM, Kroger" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" maxlength="120"><button class="btn primary" type="submit">Search</button></form>
  <div id="results">${searchResults(ui.q, false)}</div>`;
}
/* ---------- view: one settlement (#file=<id>, from its page on the website) ---------- */
function vFile(id) {
  const s = byId(id);
  if (!s || effStatus(s) === "ended") {
    ui.step = { title: "That settlement isn't open in our list." };
    return `<div class="empty"><h2 id="rh" tabindex="-1">That settlement isn't open in our list</h2><p>Its deadline may have passed, or the link is out of date. The quick check shows the open settlements on our list you may qualify for.</p><div class="row"><a class="btn primary" href="#check">Start the quick check</a><a class="btn" href="#search">Search a company</a></div></div>`;
  }
  const n = s.questions.length, es = effStatus(s), f = filedRec(s.id);
  const asks = n ? `Answer ${n > 1 ? `${n} quick questions` : "one quick question"} to check the class definition` : "";
  const hook = f ? `You marked this one as filed on ${fmt(f.filedOn)}. Track its payment in My claims.`
    : es === "auto" ? "This one pays automatically: no claim to file. Keep your address current with the administrator."
    : es === "soon" ? `${asks ? asks + ". " : ""}Its claim form opens by ${fmt(s.opens)}.`
    : `${asks ? asks + ", then" : "Check who's included, then"} get ready to file on the official site.`;
  ui.step = { title: `${s.name}.` };
  return `
  <div class="vhead"><h2 class="rh" id="rh" tabindex="-1">Check one settlement</h2></div>
  <p class="hook">${esc(hook)}</p>
  <div class="cards">${card(s, null)}</div>
  <p class="help" style="margin-top:16px">Not the one? <a href="#check">Take the quick check</a> to see what else you may qualify for, or <a href="#search">search a company</a>.</p>`;
}

/* ---------- rail and data panel ---------- */
// The rail lists the possible matches (and any claim filed from elsewhere, like a search), and the My claims badge
// counts exactly those, so the badge and the rail agree with "See my N possible matches" (which leaves out one we
// couldn't re-confirm lately). "Worth checking" ones are a
// line of their own: they're not matches yet.
function renderRail() {
  const el = document.getElementById("railmine"), C = classify();
  const list = myMatches(C).sort((a, b) => (isUrgent(b) - isUrgent(a)) || easyFirst(a, b));
  const also = P.filed.filter(f => !list.some(s => s.id === f.sid));
  const n = list.length + also.length, u = C.unsure.filter(r => !filedRec(r.s.id)).length;
  ["minecount", "minecount2"].forEach(id => { const c = document.getElementById(id); c.hidden = !n; c.textContent = n; c.setAttribute("aria-label", plural(n, "settlement")); });
  if (!el) return;
  // Where those are: in My claims, unless they're already in the view beside the rail (the results, My claims itself).
  const here = route() === "mine" || (route() === "check" && P.done);
  const unsure = u ? `${plural(u, "settlement")} worth checking${n ? " too" : ""}.${here ? "" : ` ${u > 1 ? "They're" : "It's"} in My claims.`}` : "";
  // Empty, it only says where matches will show: beside the check, not beside the letter checker, search or My claims.
  const panel = el.closest(".panel"); if (panel) panel.hidden = !n && !unsure && route() !== "check";
  if (!n) { el.innerHTML = `<p>${unsure || "Your possible matches show up here as you answer."}</p>`; return; }
  const rows = list.map(s => [s.short, filedRec(s.id) ? "filed" : effStatus(s) === "auto" ? "auto" : isUrgent(s) ? `${daysUntil(s.deadline)} days left` : s.effort.minutes + " min", isUrgent(s)])
    .concat(also.map(f => [(byId(f.sid) || {}).short || f.name || "A filed claim", "filed", false]));
  el.innerHTML = `<ul class="mylist">${rows.map(([name, what, soon]) => `<li><span>${esc(name)}</span><span${soon ? ' class="soon"' : ""}>${esc(what)}</span></li>`).join("")}</ul>${unsure ? `<p>${unsure}</p>` : ""}<a class="btn sm" href="#mine">Open My claims</a>`;
}
// The rail's summary counts what the check asks about the way the line under the check does ("We check all 59
// settlements open right now") and the website's settlement list does: the open ones, plus any opening soon or paying
// automatically.
function dataSummary() {
  if (!DOC) return "";
  const checks = S.map(s => s.checked).sort();
  const open = S.filter(s => effStatus(s) === "open").length, more = S.filter(s => /^(soon|auto)$/.test(effStatus(s))).length;
  return `${plural(open, "open settlement")}${more ? `, plus ${more} opening soon or paying automatically` : ""}. Each card shows the day it was last checked and where its facts came from${checks.length ? `; the oldest check is ${fmt(checks[0])}` : ""}. The checks are automated: software, including AI, compares the key facts with the official settlement website where it can be read; otherwise the card names its source.${DOC.rejected.length ? ` ${DOC.rejected.length} more ${DOC.rejected.length > 1 ? "are" : "is"} hidden because ${DOC.rejected.length > 1 ? "their" : "its"} data was incomplete.` : ""}`;
}
function renderData() {
  const c = { official: 0, partial: 0, secondary: 0 }; S.forEach(s => { if (s.verification in c) c[s.verification]++; });
  const gen = DOC.generated;
  const tag = document.getElementById("datatag"), want = `Real settlements · ${gen ? `updated ${fmt(gen)}` : "update date unknown"}`;
  if (tag.textContent !== want) tag.textContent = want;
  document.getElementById("datasum").textContent = dataSummary();
  const col = { official: "var(--dot-good)", partial: "var(--dot-mod)", secondary: "var(--dot-soon)" };
  document.getElementById("bars").innerHTML = ["official", "partial", "secondary"].map(k => `<div class="bar"><span>${esc(ver(k).label)}</span><b>${c[k]}</b><div class="track"><div class="fill" style="width:${S.length ? (c[k] / S.length) * 100 : 0}%;background:${col[k]}"></div></div></div>`).join("");
}
function fileBanner() {
  const gen = DOC && DOC.generated, age = gen ? -daysUntil(gen) : null;
  if (gen && age <= STALE_FILE_DAYS) return "";
  return `<div class="banner warn"><span>${gen ? `This list was last updated ${fmt(gen)}, ${age} days ago.` : "We can't tell when this list was last updated."} Deadlines can change, so confirm each one on the official site before filing.</span></div>`;
}

/* ---------- routing ---------- */
// #check, #mine, #letter, #search; #check/<step> for each question (so the browser's Back goes to the last question);
// #file=<settlement id> for one settlement, from its page on the website.
const ROUTES = ["check", "mine", "letter", "search"];
function parseHash() {
  let h = location.hash.slice(1);
  try { h = decodeURIComponent(h); } catch (e) { /* a malformed link: treat it as typed */ }
  // The skip link's target (#view; #main on the site's other pages) is a place on this page, not a route: the view
  // showing stays (followed as a link, it would otherwise switch whoever is in My claims or the letter checker to the check).
  if (h === "view" || h === "main") h = ui.routeHash; else ui.routeHash = h;
  let m;
  if ((m = /^file=([a-z0-9-]{1,80})$/.exec(h))) return { route: "file", id: m[1] };
  if ((m = /^check\/([\w:-]{1,40})$/.exec(h))) return { route: "check", step: m[1] };
  return { route: ROUTES.includes(h) ? h : "check", step: null };
}
const route = () => parseHash().route;
// The page's h1 (and the browser tab) say what this view is for.
const HEADS = {
  check: ["See which settlements you may qualify for", "You don't need to remember everything you've bought. Answer a few quick questions, and we'll show what closes soon, the easiest claims, and what each claim form will ask.", ""],
  mine: ["My claims", "Your possible matches, what each claim form will ask, and the claims you've filed, kept on this device.", "My claims"],
  letter: ["Is your settlement letter real?", LETTER_INTRO, "Is my settlement letter real?"],
  search: ["Search a company", "Type a company, product or store to see its open settlements.", "Search a company"],
  file: ["Check one settlement", "Who this settlement covers, what it may pay, and what to do next on its official site.", "Check one settlement"]
};
const BASE_TITLE = document.title;
function setHead(r) {
  const [h, lede, t] = HEADS[r] || HEADS.check, ph = document.getElementById("ph"), pl = document.getElementById("plede");
  if (ph && ph.textContent !== h) ph.textContent = h;
  if (pl) { if (pl.textContent !== lede) pl.textContent = lede; pl.hidden = r === "check" || !HEADS[r]; }
  const title = t ? `${t} | Classback` : BASE_TITLE;
  if (document.title !== title) document.title = title;
}
// The view's own words in the h1, lede and tab title as soon as this script runs, before the data arrives: the header
// changes once, early, and not again when the view appears. What's under it shows in the same moment (body.ready), so
// it appears where it will stay instead of moving up under a shorter header.
setHead(route());
document.body.classList.add("ready");
const VIEWS = { check: vCheck, mine: vMine, letter: vLetter, search: vSearch, file: () => vFile(parseHash().id) };
function render(focusId) {
  const view = document.getElementById("view");
  try {
    const r = route();
    document.querySelectorAll("#ways a, #tabbar a").forEach(a => { if (a.getAttribute("href") === "#" + r) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    // On the website, the site's header above (claimwell-site/build.js) marks the quick check as the current page;
    // the letter checker is its "Check a letter", and My claims and search are neither.
    document.querySelectorAll(".cb-top nav a").forEach(a => { const h = a.getAttribute("href") || "";
      if (r === "check" ? h === "#check" : r === "letter" && /(?:^|\/)letter\/$/.test(h)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    // Phones: the page's h1 and lede (the view's own words, set by setHead) step aside once the person has done something
    // on this visit, and each view then carries its heading itself (.rh). Never as the page loads, on any view: the
    // header the page was first drawn with stays, so nothing below it jumps (a layout shift of a quarter of the screen).
    document.body.classList.toggle("compact", !ui.firstVisit);
    setHead(r);
    const y = window.scrollY;
    view.innerHTML = fileBanner() + VIEWS[r]();
    renderRail();
    window.scrollTo(0, y);
    afterRender();
    if (focusId) { const f = document.getElementById(focusId); if (f) f.focus({ preventScroll: true }); }
    checkSavedPlace();
  } catch (err) {
    // Never leave someone locked out: offer a fresh start that keeps their filed claims and details.
    console.error(err);
    view.innerHTML = `<div class="empty"><h3>Something went wrong showing this page</h3><p>Your saved answers may come from an older version of Classback. Starting over clears your answers but keeps your filed claims and your details.</p><button class="btn primary" type="button" data-act="reset">Start over</button></div>`;
  }
}
// The Back / Next bar's height as drawn, for the margin that keeps a focused answer clear of it (--navh, in the styles),
// and the phone's tab bar's (--tabh), which the Back / Next bar sits right on. Rounded down, so the two always meet.
function fitStepnav() {
  const nav = document.querySelector(".stepnav"), bar = document.getElementById("tabbar");
  if (nav) document.documentElement.style.setProperty("--navh", Math.ceil(nav.getBoundingClientRect().height) + "px");
  if (bar && getComputedStyle(bar).position === "fixed") document.documentElement.style.setProperty("--tabh", Math.floor(bar.getBoundingClientRect().height) + "px");
}
window.addEventListener("resize", fitStepnav);
// How much of the bottom of the screen stays covered: the Back / Next bar while it's sticky, and the phone's tab bar
// while it's fixed (on a short screen both sit in the page instead, and cover nothing).
function coverBelow() {
  let h = 0;
  document.querySelectorAll(".stepnav, #tabbar").forEach(el => { const p = getComputedStyle(el).position; if (p === "sticky" || p === "fixed") h += el.getBoundingClientRect().height; });
  return h;
}
// ...and of the top: the website's header while it stays on screen (on a computer; on a phone it scrolls away).
function coverAbove() {
  const top = document.querySelector(".cb-top");
  if (!top) return 0;
  const p = getComputedStyle(top).position;
  return p === "sticky" || p === "fixed" ? Math.max(0, top.getBoundingClientRect().bottom) : 0;
}
// Where a step change leaves the page: at the top, so the page's own heading shows too, while the new question and its
// first answer (or the results heading and a line under it) fit above the bars there. Otherwise, on a short screen (a
// phone turned sideways, a short laptop window, a page zoomed in), the step card (or the results) at the top of the
// screen: the top of the page would show only the header and the Back / Next bar, with the question below them. Where
// the website's header stays on screen (wider than a phone held upright), the card goes just below it, so its time left
// and topic line isn't hidden under the header.
const STEP_ROOM = 72;
function toStep() {
  window.scrollTo(0, 0);
  const h = document.getElementById("qh") || document.getElementById("rh"), box = document.querySelector(".stage") || document.getElementById("view");
  if (!h || !box || !h.getClientRects().length) return;
  const first = box.querySelector(".qbody .opt, .qbody .choice, .qbody .pk");
  const need = first ? first.getBoundingClientRect().bottom : h.getBoundingClientRect().bottom + STEP_ROOM;
  if (need <= innerHeight - coverBelow()) return;
  window.scrollTo(0, Math.max(0, Math.round(box.getBoundingClientRect().top - coverAbove()) - 12));
}
// What happens once a view is in the page: the progress bar grows to its new width, the match count counts up (once),
// and the newsletter panel (under the results, or in the zero state) borrows the footer's newsletter form.
function afterRender() {
  fitStepnav();
  // A list's entrance plays once: after it, the lists drop the class, so nothing in them can play it again.
  const entering = [...document.querySelectorAll(".cards.enter")];
  if (entering.length) setTimeout(() => entering.forEach(c => c.classList.remove("enter")), 900);
  const bar = document.querySelector(".progress > div[data-to]");
  if (bar && bar.style.width !== bar.dataset.to + "%") requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = bar.dataset.to + "%"; }));
  if (!RM()) document.querySelectorAll(".countup[data-to]").forEach(el => {
    const to = +el.dataset.to, t0 = performance.now(); el.removeAttribute("data-to");
    const step = now => { const k = Math.min(1, (now - t0) / 900), v = Math.round(to * (1 - Math.pow(1 - k, 4))); el.textContent = Math.max(1, v); if (k < 1) requestAnimationFrame(step); };
    el.textContent = "1"; requestAnimationFrame(step);
  });
  // The form comes with what takes its place once it's sent (.nl-done).
  const slot = document.querySelector("[data-nl-slot]"), form = document.querySelector("footer [data-nl]");
  if (slot && form) {
    const f = form.cloneNode(true);
    f.querySelectorAll("[id]").forEach(el => { const old = el.id; el.id = old + "-zero"; const l = f.querySelector(`label[for="${old}"]`); if (l) l.htmlFor = el.id; });
    // Here its button is a secondary one: the results' cards (or, in the zero state, asking about more topics) are the
    // page's primary actions.
    f.querySelectorAll(".btn.primary").forEach(el => el.classList.remove("primary"));
    // Which form a sign-up came from (the build's hidden source field): this one is the check's, not the footer's.
    const src = f.querySelector("input[data-source]");
    if (src) src.value = slot.dataset.nlSlot;
    slot.replaceChildren(f);
  }
}
// A step change as one smooth move: the browser's View Transition where it has one (and motion is welcome), else at once.
function swap(update, dir) {
  document.documentElement.dataset.dir = dir || "fwd";
  if (document.startViewTransition && !RM() && document.visibilityState === "visible") {
    try { return document.startViewTransition(update).updateCallbackDone.catch(() => {}); } catch (e) { /* fall through */ }
  }
  update();
  return Promise.resolve();
}
// A smooth scroll to an element (at once with reduced motion). A browser can drop a smooth scroll that a key press
// started (Enter on "Check it"), so if the element still isn't on screen a moment later, it's brought there at once,
// never left under the phone's bars.
function glideTo(el, block) {
  el.scrollIntoView({ block, behavior: RM() ? "auto" : "smooth" });
  setTimeout(() => { if (!el.isConnected) return; const b = el.getBoundingClientRect(); if (b.top < coverAbove() || b.top + Math.min(b.height, 48) > innerHeight - coverBelow()) el.scrollIntoView({ block }); }, 700);
}
// Keyboard and screen reader users land on the new question (or the results heading), which is read as focus lands, and
// then hear one short line with what the heading doesn't say: the step, its topic, the time left, the matches so far.
function focusStep() {
  const h = document.getElementById("qh") || document.getElementById("rh");
  if (h) h.focus({ preventScroll: true });
  const st = ui.step;
  if (!st) return;
  if (st.results) { if (st.extra) say(st.extra); else hush(); }  // nothing to add: the last step's line doesn't linger
  else if (st.n) say(`Step ${st.n}. ${st.context}${st.matches ? ` ${plural(st.matches, "possible match", "possible matches")} so far.` : ""}`);
  ui.tallySaid = st.matches || 0;
}
const sameWords = (a, b) => [a, b].map(t => String(t || "").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim().toLowerCase()).reduce((x, y) => x === y);
// After a route change: the route's heading, or the page's h1 where that's the one showing. Its title is said only when
// the focused heading doesn't already say it (one settlement's name, under "Check one settlement").
function focusRoute() {
  if (ui.step && (ui.step.n || ui.step.results)) { focusStep(); return; }
  hush();  // the live region holds nothing from the view just left (a screen reader reading on would hear it)
  const rh = document.getElementById("qh") || document.getElementById("rh"), ph = document.getElementById("ph");
  const el = rh && rh.getClientRects().length ? rh : ph;
  if (el) el.focus({ preventScroll: true });
  if (ui.step && ui.step.title && !(el && sameWords(el.textContent, ui.step.title))) say(ui.step.title);
}
// The skip link: the view's question or heading where one shows, else the view itself (on a computer, the letter
// checker, search and My claims carry theirs in the page's h1, above the section tabs the link skips).
function skipToView() {
  const view = document.getElementById("view"), h = view && view.querySelector("#qh, #rh");
  const el = h && h.getClientRects().length ? h : view;
  if (el) el.focus();
}
// Moving through the check: each question (and the results) is a place in the browser's history.
// from: the question being left, so an in-page Back can step back through the browser's history instead of adding to it.
function stepTo(dir, from) {
  const h = "#check/" + (P.done ? "results" : P.step);
  if (location.hash !== h) history.pushState({ cb: 1, from: from || null }, "", h);
  ui.navHash = location.hash;
  swap(() => { render(); toStep(); }, dir).then(focusStep);
}
// Back, Forward, a tab or a link: browsers fire hashchange, popstate or both, so one handler takes whichever comes first.
function onNav() {
  if (!S.length || location.hash === ui.navHash) return;  // before the data loads, the first render reads the address itself
  // The skip link followed as a link (opened before this script ran its click handler): the view stays, the address
  // goes back to the view's, and the focus moves to it.
  if (/^#(?:view|main)$/.test(location.hash)) { history.replaceState(history.state, "", ui.navHash || "#check"); skipToView(); return; }
  ui.navHash = location.hash;
  const r = parseHash();
  if (r.route === "check" && r.step) {
    // Back or Forward to a question: show it as it was.
    if (r.step === "results") P.done = true;
    else { P.done = false; if (r.step === "new" && newDoors().length) ui.newOnly = true; else { ui.newOnly = false; pathTo(r.step); P.step = validStep(r.step); } }
    // A question no longer in the check: the address says where the person really is.
    if (!P.done && !ui.newOnly && P.step !== r.step) { history.replaceState(history.state, "", "#check/" + P.step); ui.navHash = location.hash; }
    const dir = ui.navDir; ui.navDir = null;
    save(); swap(() => { render(); toStep(); }, dir).then(focusStep);
    return;
  }
  if (r.route === "file") openFor(r.id);
  render(); toStep();
  if (r.route === "check") { const h = "#check/" + (P.done ? "results" : P.step); if (P.step || P.done) history.replaceState({ cb: 1 }, "", h); ui.navHash = location.hash; }
  if (r.route === "mine" && ui.justFiled) { landOnFiled(); return; }
  focusRoute();
}
window.addEventListener("hashchange", onNav);
window.addEventListener("popstate", onNav);
// The page puts each view at the top itself; the browser's own restore would put Back halfway down the previous list,
// with the question and its progress out of view.
try { if ("scrollRestoration" in history) history.scrollRestoration = "manual"; } catch (e) { /* not settable here */ }
// The tab for the view already showing adds no place in the history: it goes back to the top. In the check, past its
// first question or on the results, Check (and Quick check, in the section row or the site's header) goes back to the
// start of the check instead, with the answers kept (goHome).
document.addEventListener("click", e => {
  const a = e.target.closest && e.target.closest("#ways a, #tabbar a, .cb-top a.navcta");
  if (!a || !S.length || a.getAttribute("href") !== "#" + route()) return;
  e.preventDefault();
  if (route() === "check" && (P.done || !atStart())) { goHome(); return; }
  toStep(); focusRoute();
});
// A "no" verdict's way on (wayOn), on the results: up to their top, where the heading says what's left, without a new
// place in the browser's history (as the tab for the view showing). Anywhere else it's a plain link to the check.
document.addEventListener("click", e => {
  const a = e.target.closest && e.target.closest("a[data-wayon]");
  if (!a || !S.length || route() !== "check" || !P.done) return;
  e.preventDefault(); toStep(); focusRoute();
});
// After a button that redraws the view: focus the first of these that's on the page and showing (scrolled into view
// if it isn't), else the view's heading, so keyboard and screen reader users stay where they were, not at the top.
function focusFirst(ids) {
  const el = ids.map(id => id && document.getElementById(id)).find(x => x && x.getClientRects().length);
  if (!el) { focusRoute(); return; }
  el.focus({ preventScroll: true });
  const r = el.getBoundingClientRect();
  if (r.top < coverAbove() || r.bottom > innerHeight - coverBelow()) el.scrollIntoView({ block: "center" });
}
// The filed claim shown after this one in My claims (or before it, for the last): where focus goes once it's unfiled.
function afterUnfile(id) {
  const order = P.filed.slice().sort((a, b) => b.filedOn.localeCompare(a.filedOn)).map(f => f.sid), i = order.indexOf(id);
  return order[i + 1] || order[i - 1] || null;
}
// Just filed: the claim's row in My claims, with the confirmation field (or the mailing date) ready to fill.
function landOnFiled() {
  const id = ui.justFiled; ui.justFiled = null;
  const row = document.getElementById("trow-" + id), field = document.getElementById("tc-" + id) || document.getElementById("tm-" + id);
  if (row) row.scrollIntoView({ block: "start" });
  if (field && field.getBoundingClientRect().bottom > innerHeight - 90) field.scrollIntoView({ block: "center" });
  if (field) field.focus({ preventScroll: true });
  say("Marked as filed. Paste your claim confirmation, so you have it if anything goes wrong.");
}
let toastT;
function toast(t) { const el = document.getElementById("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => { el.classList.remove("show"); el.textContent = ""; }, 2200); }
// Copying on an iPhone: Safari only lets a page write to the clipboard during the tap itself, and some browsers (older
// iOS, the browsers inside other apps, a page not on https) have no Clipboard API or refuse it. So the copy starts right
// in the tap; without the API it uses the older copy command, still in the tap; if the API refuses, the older command
// is tried too. The button itself says "Copied" (a toast at the bottom can sit under the keyboard). If nothing works,
// the text is left selected in its field with a note saying how to copy it, never a silent failure.
let copyT;
function copyText(text, btn, source) {
  if (!text) { feedback(btn, "Nothing to copy", "Type it in first", false); return; }
  const ok = () => feedback(btn, "Copied ✓", "Copied", true);
  const fail = () => {
    let src = source;
    // Nothing on screen holds the text (a share link, "Copy all my details"): it goes in a field under the button, selected.
    if (!src && btn) {
      src = document.createElement("textarea"); src.className = "inp copyfield"; src.readOnly = true; src.value = text;
      const lines = text.split("\n").length; src.rows = Math.min(10, lines); src.wrap = lines > 1 ? "soft" : "off"; src.setAttribute("aria-label", "Text to copy");
      btn.parentNode.appendChild(src);
    }
    selectForCopy(src); feedback(btn, "Select and copy", "Couldn't copy here", false, src);
  };
  let pending = null;
  try { if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) pending = navigator.clipboard.writeText(text); } catch (e) { pending = null; }
  if (pending && typeof pending.then === "function") { pending.then(ok, () => (legacyCopy(text) ? ok() : fail())); return; }
  if (legacyCopy(text)) ok(); else fail();
}
// The copy command, from a hidden field that can't bring up the keyboard.
function legacyCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text; ta.setAttribute("readonly", ""); ta.setAttribute("aria-hidden", "true"); ta.tabIndex = -1;
  ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px";
  document.body.appendChild(ta);
  let done = false;
  try { ta.focus({ preventScroll: true }); ta.select(); ta.setSelectionRange(0, text.length); done = document.execCommand("copy") === true; } catch (e) { done = false; }
  ta.remove();
  return done;
}
// Leave the text selected where the person can see it, so the phone's own Copy works.
function selectForCopy(el) {
  if (!el) return;
  try {
    if (el.select) { el.focus({ preventScroll: true }); el.select(); el.setSelectionRange(0, el.value.length); return; }
    const r = document.createRange(); r.selectNodeContents(el); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  } catch (e) { /* nothing more to do */ }
}
// What the person sees: the tapped button changes for a moment, the toast says the same, and a failure also leaves a
// note under the field until the next copy.
function feedback(btn, label, said, good, failedOn) {
  toast(said);
  document.querySelectorAll(".copynote").forEach(n => n.remove());
  document.querySelectorAll(".copyfield").forEach(n => { if (n !== failedOn) n.remove(); });
  if (failedOn) {
    const note = document.createElement("div");
    note.className = "help copynote"; note.setAttribute("role", "status");
    const touch = typeof matchMedia !== "function" || matchMedia("(pointer: coarse)").matches;
    note.textContent = `Couldn't copy here. The text is selected: ${touch ? "press and hold it, then tap Copy." : "copy it with your keyboard (Ctrl+C, or ⌘C on a Mac)."}`;
    (failedOn.closest(".frow, .tmpl") || failedOn.parentNode).appendChild(note);
  }
  if (!btn) return;
  // The button says what happened for a moment (its name too, so a screen reader doesn't hear the old one), then gets
  // its own contents back, icon included, and its own name.
  // (ariaLabel is the aria-label attribute, reflected; a browser without that keeps the old name, nothing worse.)
  if (btn.dataset.html == null) { btn.dataset.html = btn.innerHTML; btn.dataset.aria = btn.ariaLabel || ""; }
  btn.textContent = label; btn.ariaLabel = label.replace(/\s*✓$/, ""); btn.classList.toggle("done", good);
  clearTimeout(copyT);
  copyT = setTimeout(() => {
    document.querySelectorAll("button[data-html]").forEach(b => {
      b.innerHTML = b.dataset.html; b.ariaLabel = b.dataset.aria || null;
      b.classList.remove("done"); delete b.dataset.html; delete b.dataset.aria;
    });
  }, failedOn ? 4000 : 1800);
}

// The new settlements have been looked at: the welcome-back banner stops offering them, and any that now match get the
// New tag.
function newSeen() {
  const ids = new Set(newDoors().map(s => s.id));
  classify().matches.forEach(r => { if (ids.has(r.s.id)) ui.newIds.add(r.s.id); });
  ui.prevSeen = S.filter(s => effStatus(s) !== "ended").map(s => s.id); ui.newChecked = true;
}
// full: "Take the full check instead", with names tapped (they stay tapped).
function goNext(full) {
  const st = curSteps(), i = stepIndex(st);
  if (st[i].id === "pick") {
    pickAnswered();  // a name tapped is asked about whole
    P.path = full || !E.pickedIds(S, P, TODAY_ISO).length ? "full" : "picks";
    ui.pickQ = "";  // back here later, every name shows again
  }
  ui.firstVisit = false; ui.bannerSeen = true;
  const after = curSteps(), j = after.findIndex(x => x.id === st[i].id);
  if (ui.newOnly || j < 0 || j >= after.length - 1) { if (ui.newOnly) newSeen(); ui.newOnly = false; P.done = true; }
  else P.step = after[j + 1].id;
  save(); stepTo("fwd", st[i].id);
}
function goBack() {
  const st = curSteps(), i = stepIndex(st);
  if (i <= 0) return;
  ui.bannerSeen = true;
  const to = st[i - 1].id;
  // When the browser's history holds that question just behind this one, step back through it (so Forward still works).
  if (history.state && history.state.cb && history.state.from === to) { ui.navDir = "back"; history.back(); return; }
  P.step = to; save(); stepTo("back");
}
// A card redrawn on its own after an answer or a toggle, so the rest of the list stays still (no flash, no replayed
// entrance). The results heading and the rail follow along; groups re-sort the next time the list is drawn.
// The results group a settlement is in now: "matches", "unsure", "ruledOut", or "none" (not on the list).
const rowOf = (C, id) => ["matches", "unsure", "ruledOut"].find(k => C[k].some(x => x.s.id === id)) || "none";
function refreshCard(id, focusId) {
  const el = document.getElementById("card-" + id), s = byId(id);
  if (!el || !s) { render(focusId); return; }
  const C = classify(), row = rowOf(C, id);
  // An answer that moves the card to another group on the results (ruled out, a match at last, a suggestion that now
  // fits): the whole list is drawn again, so its groups, its counts, "Start here" and, once nothing is left, the zero
  // state's suggestions and ways on are all right, with the card kept where it was on the screen.
  if (el.dataset.row && el.dataset.row !== row && route() === "check" && P.done) { redrawKeeping(id, focusId, row); return; }
  let why = null;
  if (el.dataset.why === "check") { const r = C[row] && C[row].find(x => x.s.id === id); why = r ? whyText(r) : null; }
  else if (el.dataset.whytext) why = { tone: el.dataset.whytone || "", text: el.dataset.whytext };
  // "Start here" never stays on a settlement the answers rule out (in My claims, say, where the list isn't redrawn).
  el.outerHTML = card(s, why, { start: el.classList.contains("start") && row !== "ruledOut", whyFrom: el.dataset.why, still: true, quiet: el.hasAttribute("data-quiet"), row: el.dataset.row });
  // The results heading and hook follow the counts, down to none ("Nothing matched yet").
  const rh = route() === "check" && P.done ? document.getElementById("rh") : null;
  if (rh && rh.dataset.n != null) {
    const n = C.matches.length, u = C.unsure.length, hook = document.querySelector(".hook");
    if (+rh.dataset.n !== n || +rh.dataset.u !== u) {
      rh.dataset.n = n; rh.dataset.u = u;
      rh.innerHTML = `${n ? okMark(false, false) : ""}<span>${resultsHead(n, u, false)}</span>`;
      if (hook) { const t = resultsHook(C, null); hook.innerHTML = t; hook.hidden = !t; }
    }
  }
  renderRail(); refreshReminders();
  // The button keeps the focus where it is; if the redraw left it under the site's header, it comes back into view.
  if (focusId) { const f = document.getElementById(focusId); if (f) { f.focus({ preventScroll: true }); if (f.getBoundingClientRect().top < coverAbove()) f.scrollIntoView({ block: "nearest" }); } }
}
// The results drawn again around a card that just moved group, with the card kept where it was on the screen, so the
// eyes (and the finger) stay on the answer just given. Ruled out, its new place is the "Ruled out" list, opened. Then its
// verdict and the way on it offers ("Find other settlements", "2. Get ready to file") glide up into view if they're
// below the screen's bars, never taking the answer just given off the top.
function redrawKeeping(id, focusId, row) {
  const at = () => (focusId && document.getElementById(focusId)) || document.getElementById("card-" + id);
  const a = at(), top = a ? a.getBoundingClientRect().top : null;
  if (row === "ruledOut") ui.ruledOpen = true;
  render(focusId);
  const b = at();
  if (!b || top == null || !b.getClientRects().length) return;
  window.scrollBy(0, Math.round(b.getBoundingClientRect().top - top));
  const v = document.querySelector(`#card-${id} .verdict.no, #card-${id} .verdict.yes`);
  if (!v) return;
  const below = v.getBoundingClientRect().bottom - (innerHeight - coverBelow()) + 12, room = b.getBoundingClientRect().top - coverAbove() - 12;
  if (below > 0 && room > 0) window.scrollBy({ top: Math.round(Math.min(below, room)), behavior: RM() ? "auto" : "smooth" });
}
// Starts the check again from the first question, keeping the answers so they can be changed.
function restart() {
  P.done = false; P.step = null; ui.returning = false; ui.newOnly = false; ui.lastPct = null; ui.ruledOpen = false; ui.bannerSeen = true; ui.entered.delete("results"); save();
  history.pushState({ cb: 1 }, "", "#check/" + curSteps()[0].id); ui.navHash = location.hash;
  swap(() => { render(); toStep(); }, "back").then(focusStep);
}
// Back to the start of the check, the first question (the Check tab, or Quick check in the section row or the site's
// header, while already in the check): the answers stay, and the start says so (keptNote) with the way back to where
// the person was, ui.homeFrom. It changes what's showing, not where the person is: what's saved stays that place
// (ui.homePlace, keptPlace), so a later visit still opens on it. On a phone the page's band, with "Free", comes back.
// restart() adds a place in the browser's history, so Back returns to the question or the results.
function goHome() {
  ui.homeFrom = P.done || ui.newOnly ? "done" : P.step;
  ui.homePlace = { done: P.done, step: P.step };
  ui.firstVisit = true;
  restart();
}
// Shares a settlement's own page (never anyone's answers): the phone's share sheet, or the link copied.
function shareSettlement(s, btn) {
  const url = new URL(`../settlements/${s.id}/`, location.href).href;
  if (navigator.share) { navigator.share({ title: `${s.name} settlement`, text: "This settlement may cover you. The details and the deadline:", url }).catch(() => {}); return; }
  copyText(url, btn, null);
}
/* ---------- your details as they're typed: city and state from the ZIP code, in this browser ---------- */
// The ZIP code table (GeoNames data, built by claimwell-app/scripts/build-zip-table.js) is one file from this site,
// the same for everyone. The ZIP code itself never leaves the browser: it's looked up in that table here.
let zipTable = null, zipLoaded = null;
function loadZips() {
  if (!zipTable) {
    zipTable = fetch("zip-places.json").then(r => (r.ok ? r.json() : null)).then(d => (d && typeof d.table === "string" ? d.table : null), () => null)
      .then(t => { if (!t) zipTable = null; else zipLoaded = t; return t; });  // try again next time
  }
  return zipTable;
}
// Saved details with a ZIP code, shown in a form: load the table to check city and state fit it (see detailNotes).
function checkSavedPlace() {
  if (document.querySelector("form.details") && E.zip5(P.profile.zip) && (P.profile.city.trim() || P.profile.state.trim()) && !zipLoaded) {
    loadZips().then(t => { if (t) refreshDetails(document.activeElement); });
  }
}
// Something for screen readers to hear now, through one polite live region for the page.
let sayT;
function say(text) {
  const el = document.getElementById("said");
  if (!el) return;
  el.textContent = ""; clearTimeout(sayT);
  sayT = setTimeout(() => { el.textContent = text; }, 80);  // emptied first, so the same words are announced again
}
// The live region emptied (and anything about to be said dropped), so it never holds a message that's out of date.
function hush() {
  clearTimeout(sayT);
  const el = document.getElementById("said");
  if (el && el.textContent) el.textContent = "";
}
const said = { state: "", miss: "" };
const profileInputs = k => document.querySelectorAll(`input[data-profile="${k}"]`);
// Keep landlord-message templates in step with the details, without re-rendering (which would steal focus).
function updateTemplates() {
  document.querySelectorAll("[id^='tmpl-']").forEach(el => { const s = byId(el.id.slice(5)); if (s && s.template) el.textContent = fillTemplate(s); });
}
function profileInput(t) {
  const k = t.dataset.profile;
  let v = t.value;
  if (k === "state") { const c = E.stateCode(v); if (c !== v) { t.value = c; v = c; } }  // "ny" and "New York" become NY
  P.profile[k] = v;
  t.classList.remove("zipfilled");  // typing over a value the ZIP code filled in ends its glow
  profileInputs(k).forEach(el => { if (el !== t && el.value !== v) el.value = v; });  // the same field elsewhere on the page
  // A city or state the person changes after a ZIP code filled it in is theirs: a later ZIP code leaves it alone.
  if ((k === "city" || k === "state") && ui.zipAuto && ui.zipAuto[k] && v !== ui.zipAuto[k]) delete ui.zipAuto[k];
  deriveProfile(P.profile); save();
  if (k === "zip" && E.zip5(v)) zipFillNow(v, t.form);
  refreshDetails(document.activeElement);
}
// A 5-digit ZIP code (or a ZIP+4) fills in city and state where they're empty, or still hold what an earlier ZIP code
// filled in; never over what the person typed. GeoNames gives one place per ZIP code, its primary one: a suggestion
// that stays editable.
function zipFillNow(zip, form) {
  loadZips().then(table => {
    if (!table || P.profile.zip !== zip) return;  // no table, or they've typed on since
    // What's in the form counts too: the browser's AutoFill can set city and state a moment before it says so.
    const now = Object.assign({}, P.profile);
    if (form) ["city", "state"].forEach(k => { const el = form.querySelector(`[data-profile="${k}"]`); if (el && el.value.trim()) now[k] = el.value; });
    const fill = E.zipFill(now, E.zipPlace(table, zip), ui.zipAuto), keys = Object.keys(fill);
    if (!keys.length) return;
    ui.zipAuto = Object.assign({}, ui.zipAuto, fill);
    keys.forEach(k => {
      P.profile[k] = fill[k];
      profileInputs(k).forEach(el => { el.value = fill[k]; el.classList.remove("zipfilled"); void el.offsetWidth; el.classList.add("zipfilled"); });
    });
    deriveProfile(P.profile); save(); updateTemplates();
    refreshDetails(document.activeElement);
    say(`City and state filled from your ZIP code: ${[P.profile.city, P.profile.state].filter(Boolean).join(", ")}.`);
  });
}
// "Use that": the ZIP code's city and state, put in only when tapped. They then count as filled in from the ZIP code.
function takeZipPlace() {
  const m = zipLoaded && E.zipMismatch(P.profile, E.zipPlace(zipLoaded, P.profile.zip));
  if (!m) return;
  ["city", "state"].forEach(k => {
    const changed = P.profile[k] !== m.place[k];
    P.profile[k] = m.place[k];
    profileInputs(k).forEach(el => { el.value = m.place[k]; if (changed) { el.classList.remove("zipfilled"); void el.offsetWidth; el.classList.add("zipfilled"); } });
  });
  ui.zipAuto = { city: m.place.city, state: m.place.state };
  deriveProfile(P.profile); save(); updateTemplates();
  refreshDetails(null);
  say(`City and state are now ${m.place.city}, ${m.place.state}.`);
}
// The notes around city and state, in every details form on the page, without re-rendering it.
function refreshDetails(active) {
  const n = detailNotes(P.profile, ui.zipAuto, active && active.dataset ? active.dataset.profile : null, zipLoaded), missText = n.miss ? n.miss.text : "";
  document.querySelectorAll("form.details").forEach(f => {
    const z = f.querySelector(".zipnote"), s = f.querySelector(".statehint"), h = f.querySelector(".ziphelp"), st = f.querySelector('[data-profile="state"]');
    if (z && z.textContent !== n.zip) z.textContent = n.zip;
    if (s && s.textContent !== n.state) s.textContent = n.state;
    if (h) h.hidden = !n.help;
    if (st) { st.classList.toggle("warn", !!n.state); if (n.state) st.setAttribute("aria-invalid", "true"); else st.removeAttribute("aria-invalid"); }
    const m = f.querySelector(".zipmiss");
    if (m) {
      m.hidden = !n.miss;
      m.classList.toggle("state", !!n.miss && n.miss.kind === "state"); m.classList.toggle("city", !!n.miss && n.miss.kind === "city");
      const tx = m.querySelector(".zipmisstext"), b = m.querySelector(".usezip");
      if (tx.textContent !== missText) tx.textContent = missText;
      if (n.miss) b.setAttribute("aria-label", `Use ${n.miss.place.city}, ${n.miss.place.state}`);
    }
  });
  // Screen readers hear a hint when it appears or changes.
  if (missText && missText !== said.miss) say(`${missText} Use that, to fill in city and state.`);
  else if (n.state && n.state !== said.state) say(n.state);
  said.miss = missText; said.state = n.state;
}

function setTopic(t, on) {
  if (on) { if (!P.topics.includes(t)) P.topics.push(t); return; }
  P.topics = P.topics.filter(x => x !== t);
  S.forEach(s => { if (s.door && s.door.group === t) delete P.door[s.id]; });  // unpicking a topic withdraws its answers
}
// A name tapped, or tapped again: untapping it withdraws its answer too, as unpicking a topic does.
function setPick(ids, on) {
  P.picks = P.picks.filter(x => !ids.includes(x)).concat(on ? ids : []);
  if (!on) ids.forEach(id => { delete P.door[id]; });
}
// An answer in the check: redraw the step where it is, keep focus on the same button, and say a new match count.
function answered(focusId) {
  ui.firstVisit = false; save(); render(focusId);
  const b = document.getElementById(focusId); if (b) b.classList.add("just");
  const n = classify().matches.length;
  if (n !== ui.tallySaid) { if (n) say(`${plural(n, "possible match", "possible matches")} so far.`); ui.tallySaid = n; }
}
// The page's one skip link is the site header's (claimwell-site/build.js puts it first, to #view; #main on the site's
// other pages): it moves the focus to the view showing, without adding a place in the browser's history.
document.addEventListener("click", e => { if (e.target.closest && e.target.closest('a[href="#view"], a[href="#main"]')) { e.preventDefault(); skipToView(); } });
document.addEventListener("click", e => {
  const t = e.target.closest("button"); if (!t || !S.length) return;
  const act = t.dataset.act;
  if (act === "erase") {
    if (!confirm("Erase your answers, details and claims from this device? This can't be undone.")) return;
    clearTimeout(saveT); eraseSaved(); delItem(LS, NL_KEY); X = { mail: {} };
    P = E.finishState(E.sanitizeState(null, TODAY_ISO), S); ui.returning = false; ui.homeFrom = null; ui.newIds.clear(); ui.entered.clear(); ui.open.clear(); ui.sheetOpen.clear();
    ui.pickQ = ""; ui.pickKept.clear(); ui.more.clear(); ui.broadShown = false;
    saveNow(); location.hash = "check"; render(); toast("Erased from this device."); return;
  }
  // Start over: the answers and the matches they found go; filed claims and details stay. It lands on the fresh start,
  // with the band and "Free" (ui.firstVisit), and no "Welcome back" for answers that are gone (ui.prevVisit).
  if (act === "eraseanswers") {
    if (!confirm("Start the check over?\n\nThis clears your answers and the matches they found. Your filed claims and your details stay.")) return;
    Object.assign(P, { step: null, done: false, path: null, picks: [], states: [], statesAnswered: false, topics: [], door: {}, answers: {} });
    ui.returning = false; ui.newIds.clear(); ui.entered.clear(); ui.open.clear(); ui.newOnly = false; ui.lastPct = null;
    ui.pickQ = ""; ui.pickKept.clear(); ui.more.clear(); ui.broadShown = false;
    ui.prevVisit = null; ui.homeFrom = null; ui.firstVisit = true; saveNow();
    toast("Your answers are cleared."); restart(); return;
  }
  if (act === "calendar") { downloadCalendar(); return; }
  if (act === "reset") { const keep = { filed: P.filed, profile: P.profile, sheet: P.sheet, contact: P.contact }; P = Object.assign(E.blankState(), keep); ui.homeFrom = null; ui.pickQ = ""; ui.pickKept.clear(); ui.more.clear(); ui.broadShown = false; save(); location.hash = "check"; render(); return; }
  if (act === "letteryes") { ui.firstVisit = false; ui.fromCheck = true; location.hash = "letter"; return; }
  if (act === "letterno") { goNext(); return; }
  if (act === "fullcheck") { goNext(true); return; }
  if (act === "resume") {
    // "Pick up where you left off", in the note at the start of the check, or "Continue the quick check" in the letter
    // checker after "Yes, I got one" there: back to where the person was, the question they left or the results.
    if (ui.homeFrom) {
      const from = ui.homeFrom; ui.homeFrom = null; ui.fromCheck = false; ui.firstVisit = false;
      if (from === "done") P.done = true; else P.step = validStep(from);
      save(); if (route() === "check") stepTo("fwd"); else location.hash = "check/" + (P.done ? "results" : P.step);
      return;
    }
    ui.fromCheck = false; ui.firstVisit = false;
    if (P.done) { location.hash = "check/results"; return; }
    // From the names, back to them; from the letter question, on to the one after it.
    const st = curSteps(), k = st.findIndex(x => x.id === "letter");
    if (!P.step) P.step = st[0].id; else if (P.step === "letter") P.step = (st[k + 1] || st[0]).id;
    save(); location.hash = "check/" + P.step; return;
  }
  if (act === "seenew") { ui.newOnly = true; P.done = false; P.step = "new"; ui.lastPct = 0; stepTo(); return; }
  if (t.dataset.pick) {
    const ids = t.dataset.pick.split(" "), on = !ids.some(id => P.picks.includes(id)), had = ids.some(id => P.door[id]);
    setPick(ids, on); ui.pickKept.add(ids[0]); save();
    if (!on && had) render(t.id); else refreshPick(t);  // an answer withdrawn: the matches counted above change too
    // The new total, in place of whatever was said or about to be (a search's count too).
    clearTimeout(pickSayT); const n = pickCount(); say(n ? `${n} picked` : "None picked");
    return;
  }
  if (t.dataset.pickmore) { showAllNames(t.dataset.pickmore); return; }
  if (t.dataset.topic) { const k = t.dataset.topic; setTopic(k, !P.topics.includes(k)); answered(t.id); return; }
  if (t.dataset.door) { const id = t.dataset.door; P.door[id] === "yes" ? delete P.door[id] : (P.door[id] = "yes"); answered(t.id); return; }
  if (t.dataset.doorunsure) { const id = t.dataset.doorunsure; P.door[id] === "unsure" ? delete P.door[id] : (P.door[id] = "unsure"); answered(t.id); return; }
  if (t.dataset.more) { ui.more.add(t.dataset.more); const st = curSteps().find(x => x.id === t.dataset.more), list = st ? stepDoors(st) : []; render(); const b = list[MAX_DOORS] && document.getElementById("d-" + list[MAX_DOORS].id); if (b) b.focus(); return; }
  if (act === "alltopics") { E.topicOptions(S, P, TODAY_ISO, TOPICS).forEach(o => setTopic(o.topic, true)); answered("tp-" + ((E.topicOptions(S, P, TODAY_ISO, TOPICS)[0] || {}).topic)); return; }
  // "Ask me about the other 50 open ones", on the results after the names: the full check with every topic picked (that's
  // what the button says; any can be unpicked there) and every answer kept, from the questions for everyone.
  if (act === "others") {
    P.path = "full"; P = E.finishState(P, S);
    E.topicOptions(S, P, TODAY_ISO, TOPICS).forEach(o => setTopic(o.topic, true));
    P.done = false; P.step = broadFirst(curSteps()); ui.lastPct = null; ui.entered.delete("results"); save(); stepTo(); return;
  }
  // On to the topics' own questions; first the ones for everyone, when this visit hasn't shown them (a link straight to a topic).
  if (act === "alltopics-go") {
    P.path = "full";
    E.topicOptions(S, P, TODAY_ISO, TOPICS).forEach(o => setTopic(o.topic, true));
    const st = curSteps(), k = st.findIndex(x => x.id === "topics");
    P.done = false; P.step = !ui.broadShown && broadDoors().length ? broadFirst(st) : (st[k + 1] || st[k] || st[0]).id; ui.entered.delete("results"); save(); stepTo(); return;
  }
  if (act === "next") { goNext(); return; }
  if (act === "back") { goBack(); return; }
  if (act === "finish") { ui.firstVisit = false; if (ui.newOnly) newSeen(); ui.newOnly = false; P.done = true; save(); stepTo(); return; }
  if (act === "restart") { restart(); return; }
  if (act === "sample") { scanSeq++; ui.scan = null; ui.letterErr = false; ui.letter = SAMPLE; ui.letterResult = E.analyzeMessage(SAMPLE, S); render(); letterVerdict(); return; }
  // Opens the phone's or computer's own photo picker (on a phone it offers the camera too); scanPhoto reads the choice.
  if (act === "scan") { const input = document.getElementById("letter-photo"); if (input) input.click(); return; }
  // A company from the A to Z list: its results replace the list, and focus moves to their heading (which says the
  // count, so it isn't announced again).
  if (t.dataset.q) {
    ui.q = t.dataset.q; render();
    if (document.getElementById("g-res")) { focusFirst(["g-res"]); ui.searchSaid = `${plural(ui.searchN, "result")} for ${ui.q.trim()}`; }
    else { focusFirst(["q"]); ui.searchSaid = ""; announceSearch(); }
    return;
  }
  if (t.dataset.toggle) { const id = t.dataset.toggle; ui.open.has(id) ? ui.open.delete(id) : ui.open.add(id); refreshCard(id, t.id); return; }
  if (t.dataset.sheet) { const id = t.dataset.sheet; ui.sheetOpen.has(id) ? ui.sheetOpen.delete(id) : ui.sheetOpen.add(id); refreshCard(id, t.id); return; }
  // "2. Get ready to file" in the verdict: the card's sheet opens, scrolls up to the top of the screen, and its heading takes
  // the focus (the card's own "2. Get ready to file" is above it then, under the site's header). The heading is read as
  // focus lands, then what the first control does.
  if (t.dataset.sheetOpen) {
    const id = t.dataset.sheetOpen, s = byId(id); ui.open.delete(id); ui.sheetOpen.add(id); refreshCard(id);
    const c = document.getElementById("sheet-" + id), h = document.getElementById("sh-h-" + id);
    if (h) h.focus({ preventScroll: true });
    if (c) glideTo(c, "start");
    say(s ? sheetFirst(s) : ""); return;
  }
  if (t.dataset.ans) { ui.firstVisit = false; (P.answers[t.dataset.ans] ||= {})[t.dataset.k] = t.dataset.v; save(); refreshCard(t.dataset.ans, t.id); const v = E.verdict(byId(t.dataset.ans), P); if (v.kind !== "pending") say(v.kind === "yes" ? "From your answers, you may be included." : v.kind === "no" ? "From your answers, this settlement probably doesn't include you." : "Possibly. Check first."); return; }
  if (t.dataset.reveal) {
    const id = t.dataset.reveal, shown = !ui.reveal.has(id), label = t.dataset.label || "";
    shown ? ui.reveal.add(id) : ui.reveal.delete(id);
    const f = document.getElementById(id); if (f) { f.classList.toggle("masked", !shown); f.type = secretType(shown); }
    t.textContent = revealWord(shown); t.setAttribute("aria-label", revealName(shown, label));
    say(`${label} is ${shown ? "showing" : "hidden"}.`); return;
  }
  // Copy straight away, inside the tap: iPhone Safari refuses a clipboard write that comes later.
  if (t.dataset.copy) { const el = document.getElementById(t.dataset.copy); copyText(el ? el.value.trim() : "", t, el); return; }
  if (t.dataset.copyall) { const s = byId(t.dataset.copyall); copyText(s ? detailsText(s) : "", t, null); return; }
  if (t.dataset.zipuse) { takeZipPlace(); return; }
  if (t.dataset.copytext) { const el = document.getElementById(t.dataset.copytext); copyText(el ? el.textContent.trim() : "", t, el); return; }
  if (t.dataset.share) { const s = byId(t.dataset.share); if (s) shareSettlement(s, t); return; }
  if (t.dataset.cal) { const s = byId(t.dataset.cal); if (s) downloadCalendar(E.settlementEvents(s, TODAY_ISO)); return; }
  if (t.dataset.calredeem) { downloadCalendar(calEvents([]).filter(x => x.uid === `${t.dataset.calredeem}-redeem@claimwell`)); return; }
  if (t.dataset.filed) {
    const id = t.dataset.filed, s = byId(id);
    if (!filedRec(id)) { const pay = (P.sheet[id] || {}).pay || ""; P.filed.push({ sid: id, filedOn: TODAY_ISO, conf: "", pay, expiry: "", paid: false, paidAmt: null, name: s ? s.name : "", administrator: s && s.administrator || "", officialUrl: s && s.officialUrl || "" }); }
    ui.sheetOpen.delete(id); ui.open.delete(id); ui.justFiled = id; ui.freshFiled = id; ui.entered.add("mine"); save();
    if (route() === "mine") { render(); window.scrollTo(0, 0); landOnFiled(); } else location.hash = "mine";
    return;
  }
  // Each of these redraws My claims; focus goes to what took the button's place, never back to the top of the page.
  if (t.dataset.unfile) {
    const id = t.dataset.unfile, s = byId(id), next = afterUnfile(id);
    P.filed = P.filed.filter(f => f.sid !== id); delete X.mail[id]; save(); render();
    focusFirst([`bf-${id}`, `bq-${id}`, next && `tt-h-${next}`, "g-details"]);
    say(`${s ? s.short || s.name : "That claim"} is no longer marked as filed.`); return;
  }
  if (t.dataset.paid) { const id = t.dataset.paid, f = filedRec(id); const v = E.parseMoney((document.getElementById("pa-" + id) || {}).value); if (v === null) { toast("Enter the amount, like 24.50"); return; } f.paid = true; f.paidAmt = v; save(); render(); focusFirst([`ud-${id}`]); say(`Marked as paid: ${money(v)}.`); return; }
  if (t.dataset.unpaid) { const id = t.dataset.unpaid, f = filedRec(id); f.paid = false; f.paidAmt = null; save(); render(); focusFirst([`mp-${id}`]); say("No longer marked as paid."); return; }
});
// The letter checker's answer: focus its heading (read as focus lands), then say only what the heading doesn't: the
// engine's subline and the advice. The headline is heard once.
function letterVerdict() {
  const r = ui.letterResult, h = document.getElementById("lv-h");
  if (!r || !h) return;
  h.focus({ preventScroll: true });
  glideTo(h, "center");
  say(`${r.subline ? `${r.subline} ` : ""}${r.advice}`);
}
document.addEventListener("change", e => {
  const t = e.target;
  if (t.id === "letter-photo") { const file = t.files && t.files[0]; t.value = ""; scanPhoto(file); return; }
  if (t.id === "remember") { setRemember(t.checked); render(t.id); say(t.checked ? "Your answers will be saved on this device." : "Saving is off. Your answers are kept in this tab only, not saved for your next visit."); return; }
  if (t.dataset.mailon) { const id = t.dataset.mailon; const m = X.mail[id] || { on: false, date: "", track: "" }; m.on = t.checked; X.mail[id] = m; save(); render(t.id); return; }
  if (t.dataset.mail && t.type === "date") { const m = X.mail[t.dataset.mail]; if (m) { m.date = E.isDay(t.value) ? t.value : ""; save(); refreshTracker(t.dataset.mail); } return; }
  if (t.dataset.track) { const f = filedRec(t.dataset.track); if (f) { f[t.dataset.k] = t.dataset.k === "expiry" ? (E.isDay(t.value) ? t.value : "") : t.value; save(); refreshTracker(t.dataset.track); } return; }
  if (t.dataset.sheetval && t.tagName === "SELECT") { (P.sheet[t.dataset.sheetval] ||= {})[t.dataset.k] = t.value; save(); }
});
let searchT;
document.addEventListener("input", e => {
  const t = e.target;
  if (t.id === "letter-text") { ui.letter = t.value; if (ui.letterErr && t.value.trim()) clearLetterErr(); }
  if (t.id === "q") {  // results as you type, without re-rendering the box (keeps focus and the keyboard up)
    ui.q = t.value; clearTimeout(searchT);
    searchT = setTimeout(() => { const box = document.getElementById("results"); if (box) { box.innerHTML = searchResults(ui.q, true); announceSearch(); } }, 120);
  }
  if (t.id === "pq") {  // the names, narrowed as you type (never saved)
    ui.pickQ = t.value; clearTimeout(searchT);
    searchT = setTimeout(() => { const box = document.getElementById("picks"); if (box) { box.innerHTML = pickGroups(); announcePicks(); } }, 120);
  }
  if (t.id === "nq") {  // the list of settlements that send notices, narrowed as you type
    const q = E.fold ? E.fold(t.value).trim() : t.value.toLowerCase().trim(); let n = 0;
    document.querySelectorAll("#notice-list a").forEach(a => { const hit = !q || a.dataset.name.includes(q); a.hidden = !hit; if (hit) n++; });
    clearTimeout(searchSayT); searchSayT = setTimeout(() => say(q ? (n ? plural(n, "settlement") + " shown." : "None match. Try another spelling.") : ""), 700);
  }
  if (t.dataset.profile) profileInput(t);
  if (t.dataset.sheetval && t.tagName === "INPUT") { (P.sheet[t.dataset.sheetval] ||= {})[t.dataset.k] = t.value; save(); }
  if (t.dataset.track && t.dataset.k === "conf") { const f = filedRec(t.dataset.track); if (f) { f.conf = t.value; save(); } }
  if (t.dataset.mail && t.dataset.k === "track") { const m = X.mail[t.dataset.mail]; if (m) { m.track = t.value.slice(0, 60); save(); } }
  updateTemplates();
});
document.addEventListener("toggle", e => { if (e.target.classList && e.target.classList.contains("find")) ui.noticeOpen = e.target.open; if (e.target.classList && e.target.classList.contains("ruled")) ui.ruledOpen = e.target.open; }, true);
// The browser's AutoFill can report a value with "change" alone; anything new is taken the same way as typing.
document.addEventListener("change", e => { const t = e.target; if (t.dataset && t.dataset.profile && t.value !== P.profile[t.dataset.profile]) profileInput(t); });
// The ZIP code table is fetched from this site the first time a ZIP code field is used, so it's ready by the 5th digit.
document.addEventListener("focusin", e => { const t = e.target; if (t.dataset && t.dataset.profile === "zip") loadZips(); });
document.addEventListener("focusout", e => { const t = e.target; if (t.dataset && (t.dataset.profile === "state" || t.dataset.profile === "city")) refreshDetails(e.relatedTarget); });
// The page's own forms (the letter and the search) are handled here. The newsletter sign-up (in the footer, and copied
// under the results or into the zero state) posts to its own address (in a new tab, or in this one inside another
// app's built-in browser: inAppBrowser, below), so it's left alone. A form with no address (your details)
// never submits, so nothing typed into it ends up in the page's address.
// The letter checker with nothing in it: a message in red under the box, tied to it for screen readers, gone as soon as
// something is typed (without drawing the view again, which would take the keyboard away).
function clearLetterErr() {
  ui.letterErr = false;
  const ta = document.getElementById("letter-text"), p = document.getElementById("letter-err");
  if (ta) { ta.removeAttribute("aria-invalid"); ta.removeAttribute("aria-describedby"); }
  if (p) p.hidden = true;
}
function onSubmit(e) {
  const id = e.target.id;
  if (id !== "letterform" && id !== "searchform") { if (!e.target.getAttribute("action")) e.preventDefault(); return; }
  e.preventDefault();
  if (e.target.id === "letterform") { scanSeq++; ui.scan = null; ui.letter = document.getElementById("letter-text").value; ui.letterResult = ui.letter.trim() ? E.analyzeMessage(ui.letter, S) : null; ui.letterErr = !ui.letterResult; render(); if (ui.letterResult) letterVerdict(); else { const ta = document.getElementById("letter-text"); if (ta) ta.focus(); say(LETTER_EMPTY); } }
  if (e.target.id === "searchform") { ui.q = document.getElementById("q").value; render("q"); ui.searchSaid = ""; announceSearch(); }
}
document.addEventListener("submit", onSubmit);
// "Search" on a phone's keyboard, in the names' search box: the results are already there, so the keyboard steps aside.
document.addEventListener("submit", e => { const q = document.getElementById("pq"); if (e.target.id === "pickform" && q && window.matchMedia && matchMedia("(pointer: coarse)").matches) q.blur(); });
// A sign-up with either newsletter form here (the results' or the footer's) leaves the same note as anywhere else on the
// site, so the subscribe pop-up on the other pages doesn't offer it again. (Saving off keeps answers in this tab; this
// note isn't an answer, and the privacy policy's Newsletter section describes it.)
// Nobody is on the list until they press the link we email them, so every form here gives way to what to do next
// (a moment later: hiding a form while it's being sent could stop the send).
// The browser built into another app is the exception. There a new tab may not open, or may open without what was
// typed, and this page can't tell which. So there the form is sent in this tab (its target comes off as it's sent) and
// the person lands on the sign-up service's own answer, which is true either way. The forms stay as they are, because
// nothing here knows that anything was sent, and the button's hidden "(opens in a new tab)" is left out (.same-tab in
// the styles). The answers stay where they were saved (this device, or this tab with saving off) for the way back.
// Any other browser, and any browser without JavaScript, sends it as before.
// Whether this is the browser built into another app, by its description of itself: the same line as the site's other
// pages (claimwell-site/assets/site.js inAppBrowser says how it tells; the tests compare the two).
const inAppBrowser = ua => /Instagram|FBAN|FBAV|FB_IAB|Barcelona|musical_ly|BytedanceWebview|TikTok|Snapchat|Pinterest|LinkedInApp|\bLine\/|; wv\)/.test(ua) || (/iPhone|iPad|iPod/.test(ua) && !/Safari\//.test(ua));
if (inAppBrowser(navigator.userAgent || "")) document.documentElement.classList.add("same-tab");
document.addEventListener("submit", e => {
  const form = e.target;
  if (!form.matches || !form.matches("form.nl-form")) return;
  setItem(LS, NL_KEY, "signed-up");
  if (inAppBrowser(navigator.userAgent || "")) { form.removeAttribute("target"); return; }
  setTimeout(() => {
    document.querySelectorAll("[data-nl]").forEach(w => { const f = w.querySelector("form"), d = w.querySelector("[data-nl-done]"); if (f && d) { f.hidden = true; d.hidden = false; } });
    const done = form.parentNode && form.parentNode.querySelector("[data-nl-done]");
    if (done) done.focus({ preventScroll: true });
  }, 0);
}, true);

// The letter checker compiles its patterns the first time it reads a message. Once the page has shown, it reads a made-up
// notice a part at a time whenever the page is idle (E.warmUp), so a first paste is quick. It changes no verdict.
function warmChecker() {
  if (typeof E.warmUp !== "function") return;
  const idle = f => (typeof requestIdleCallback === "function" ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 1500));
  let part = 0;
  const step = () => { if (E.warmUp(S, part++)) idle(step); };
  idle(step);
}
// optional: a missing or unreadable file is null instead of an error.
const getJSON = (u, optional) => fetch(u).then(r => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); })
  .catch(e => { if (optional) return null; throw e; });
// The fields added after the 1.0 apps shipped (searchName, filing, formNotes, claimUrl and the rest) are published next
// to the list in settlements-extras.json, with the pipeline's own merge (extras.js, ClassbackExtras). Either missing,
// the list is used as it is; the claim link is still checked against the settlement's own hosts when it's shown.
// The extras also say which settlements we couldn't re-confirm (staleSince, engine.js unconfirmed). Without them that's
// worked out from the list, as the phone app does (UNCONFIRMED_DAYS in claimwell-app/src/lib/data.ts), so the check
// still leaves those out.
const UNCONFIRMED_DAYS = 14;
function withExtras(data, extras, schema) {
  if (XM && extras && extras.settlements && typeof extras.settlements === "object") return XM.mergeDocument(data, extras, schema);
  if (!data || !Array.isArray(data.settlements) || !E.isDay(data.generated)) return data;
  return { ...data, settlements: data.settlements.map(r => (r && E.isDay(r.checked) && E.daysBetween(r.checked, data.generated) > UNCONFIRMED_DAYS ? { ...r, staleSince: r.checked } : r)) };
}
const XM = typeof ClassbackExtras === "object" && ClassbackExtras && typeof ClassbackExtras.mergeDocument === "function" ? ClassbackExtras : null;
Promise.all([getJSON("real-settlements.json"), getJSON("settlement.schema.json"), XM ? getJSON("settlements-extras.json", true) : null]).then(([data, schema, extras]) => {
  DOC = E.loadDocument(withExtras(data, extras, schema), schema);
  if (DOC.rejected.length) console.warn("Skipped settlements that don't fit the data contract:", DOC.rejected);
  S = DOC.records; BYID = new Map(S.map(s => [s.id, s]));
  SECRET = new Set(); S.forEach(s => (s.ready || []).forEach(f => { if (f.src !== "choice" && isSecretField(f)) SECRET.add(secretId(s.id, f.key)); }));
  TOPICS = schema.$defs.topic.enum; TOPIC_LABEL = schema.$defs.topic["x-labels"]; PAYS = schema.$defs.paymentMethod.enum;
  IX = E.buildIndex(S, DOC.synonyms);
  // Saved answers not opened for more than 180 days are erased now, not loaded.
  let raw = readSaved();
  if (raw && E.isDay(raw.lastVisit) && E.daysBetween(raw.lastVisit, TODAY_ISO) > EXPIRE_DAYS) { ui.expired = raw.lastVisit; eraseSaved(); raw = null; }
  P = settleSavedStep(E.finishState(E.sanitizeState(raw, TODAY_ISO), S));
  P.path = E.checkPath(P);  // answers saved before the names step: the full check, where they were
  pickAnswered();
  P.profile = deriveProfile(migrateProfile(P.profile));  // one-line details saved by earlier versions, split once
  X = raw ? cleanExtra(readJSON(remember ? LS : SS, EXTRA_KEY)) : { mail: {} };
  // PINs and codes: this tab's copy wins; any an earlier version saved for good move here on the next save.
  const sec = readJSON(SS, SECRET_KEY);
  if (sec && typeof sec === "object") Object.keys(sec).forEach(sid => { const o = sec[sid]; if (!BYID.has(sid) || !o || typeof o !== "object") return; Object.keys(o).forEach(k => { if (SECRET.has(secretId(sid, k)) && typeof o[k] === "string") (P.sheet[sid] ||= {})[k] = o[k].slice(0, 1000); }); });
  // Returning visitor: name the open settlements that are new since last time and match their saved answers. (The
  // page's header stays as it is until they do something: ui.firstVisit is about this visit, so it doesn't jump.)
  const hadAnswers = Object.keys(P.door).length || Object.keys(P.answers).length || P.topics.length || P.picks.length || P.done;
  if (P.lastVisit && P.lastVisit < TODAY_ISO && hadAnswers) {
    ui.returning = P.done; ui.prevVisit = P.lastVisit; ui.prevSeen = Array.isArray(P.seen) ? P.seen.slice() : null;
    if (Array.isArray(P.seen)) { const seen = new Set(P.seen); classify().matches.forEach(r => { if (!seen.has(r.s.id)) ui.newIds.add(r.s.id); }); }
  }
  P.seen = S.filter(s => effStatus(s) !== "ended").map(s => s.id); P.lastVisit = TODAY_ISO; save();
  // Where the link points: a question (#check/<step>) or one settlement (#file=<id>).
  const r = parseHash();
  if (r.route === "check" && r.step) { if (r.step === "results") P.done = true; else if (r.step !== "new") { P.done = false; pathTo(r.step); P.step = validStep(r.step); } }
  if (r.route === "file") openFor(r.id);
  renderData(); render();
  warmChecker();
  if (r.route === "check") history.replaceState({ cb: 1 }, "", "#check/" + (P.done ? "results" : P.step));
  ui.navHash = location.hash;
  if (r.route === "file") focusRoute();
}, err => {
  console.error(err);
  document.getElementById("view").innerHTML = `<div class="empty"><h2>The settlement list didn't load</h2><p>Check your connection and reload the page.</p></div>`;
  document.getElementById("datasum").textContent = "Data unavailable.";
});
})();