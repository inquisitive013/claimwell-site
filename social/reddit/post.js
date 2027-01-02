/* /social/reddit/: this week's Reddit post, for the Classback Team to paste. It reads ../index.json (the weekly entry's
   Reddit drafts: Monday's until Wednesday, the second one from Thursday), copies its text and opens Reddit's own post form with the title filled in. It never posts. */
"use strict";
const dayOf = now => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
// The Monday of a moment's week in New York, as weekly.js mondayOf dates the entry: "2026-12-28".
function weekOf(now) {
  const d = new Date(`${dayOf(now)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}
// What to show: { draft, note } or { note } when there's nothing to post.
function choose(index, now) {
  const w = index && index.weekly, c = (w && w.captions) || {}, monday = Array.isArray(c.reddit) && c.reddit[0];
  // The week's second post, from Thursday on. Without one there is nothing more to post: Monday's never goes out twice.
  const second = (new Date(`${dayOf(now)}T12:00:00Z`).getUTCDay() + 6) % 7 >= 3, draft = second ? c.redditMidweek : monday;
  if (index && index.paused) return { note: "Posts are paused, so there's nothing to post." };
  if (!draft) return { note: second ? "There's no second Reddit post this week, so there's nothing to post until Monday." : "There's no Reddit post this week: the draft didn't pass its checks." };
  if (w.week !== weekOf(now)) return { note: "This week's post isn't ready yet. Try again in an hour, and don't post last week's." };
  // The list is rebuilt every morning. One older than yesterday's could name a settlement that has closed since.
  if (!(Date.parse(dayOf(now)) - Date.parse(index.generated) <= 86400000)) return { note: "Our list hasn't been updated since yesterday, so a deadline may have passed. Don't post it today." };
  if (!/^https:\/\/old\.reddit\.com\/r\/\w{2,21}\/submit\?/.test(draft.link || "")) return { note: "This week's post has no working link to Reddit, so don't post it." };
  const day = new Date(`${w.week}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
  return { draft, note: `For r/${draft.subreddit}, week of ${day}${second ? ", the second post" : ""}. Post it once.` };
}
if (typeof module === "object") module.exports = { weekOf, choose };
else {
  const $ = id => document.getElementById(id);
  const say = (text, stop) => { $("status").textContent = text; $("status").classList.toggle("stop", Boolean(stop)); };
  fetch("../index.json", { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(index => {
    const { draft, note } = choose(index, new Date());
    say(note, !draft);
    if (!draft) return;
    $("title").textContent = draft.title;
    $("body").value = draft.body;
    $("open").href = draft.link;
    $("ready").hidden = false;
    $("go").addEventListener("click", async () => {
      $("body").focus();
      $("body").select();
      let copied = false;
      try { await navigator.clipboard.writeText(draft.body); copied = true; } catch { copied = document.execCommand("copy"); }
      if (copied) location.href = draft.link;
      else say("Your browser didn't allow the copy. The text is selected: copy it, then press \"Open Reddit only\".", true);
    });
  }).catch(() => say("The post couldn't load. Check your connection and reload the page.", true));
}
