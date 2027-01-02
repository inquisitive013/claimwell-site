/* Classback public site: small extras on top of pages that work without JavaScript.
   Nothing here sends anything itself. On a page the build marks for it, it loads the visit counter, Cloudflare Web
   Analytics, unless the browser asks not to be tracked (see "visit counter" below). What it stores, in this browser
   only: a note for the newsletter pop-up (newsletter-card.js) after a sign-up, so it doesn't come back, and, for the
   tab, that a page was opened from the Classback app, or may have been, so the counter stays off in that tab and a
   tab the app did open is never asked for the app. */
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
/* visits:start */
function visitAllowed(v) {
  if (!v || typeof v.token !== "string" || !/^[a-f0-9]{32}$/.test(v.token)) return false;
  if (!v.canonicalHost || v.host !== v.canonicalHost) return false;
  if (v.gpc === true) return false;
  if (v.dnt === "1" || v.dnt === "yes" || v.dnt === 1) return false;
  if (v.fromApp) return false;
  if (/[?&]q=/.test(v.search || "") || /[?&]q=/.test(v.referrer || "")) return false;
  return true;
}
function fromApp(search, referrer) {
  return /[?&]from=app(?:&|$)/.test(search || "") || /^android-app:\/\/com\.vaulith\.classback(?:\/|$)/.test(referrer || "");
}
(function () {
  "use strict";
  var NOTE = "classback-from-app", seen = false, was;
  var app = fromApp(location.search, document.referrer), guess = (!!document.querySelector("script[data-app-opens]") && history.length <= 1 && !document.referrer);
  try {
    was = sessionStorage.getItem(NOTE); seen = was === "1" || was === "2";
    if (app || (guess && was !== "1")) sessionStorage.setItem(NOTE, app ? "1" : "2");
  } catch (e) { seen = true; }
  var tag = document.querySelector("script[data-visits]");
  if (!tag) return;
  var canon = document.querySelector('link[rel="canonical"]'), canonicalHost = "";
  try { canonicalHost = canon ? new URL(canon.href).host : ""; } catch (e) { /* no canonical address */ }
  var token = tag.getAttribute("data-visits");
  if (!visitAllowed({ token: token, host: location.host, canonicalHost: canonicalHost, gpc: navigator.globalPrivacyControl,
    dnt: navigator.doNotTrack || window.doNotTrack || navigator.msDoNotTrack, fromApp: app || guess || seen, search: location.search, referrer: document.referrer })) return;
  var s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.setAttribute("data-cf-beacon", JSON.stringify({ token: token, spa: false }));
  document.head.appendChild(s);
})();
/* visits:end */
(function () {
  "use strict";
  var pad = function (n) { return String(n).padStart(2, "0"); };
  var now = new Date();
  var today = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  try {
    var ny = {};
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).forEach(function (p) { ny[p.type] = p.value; });
    if (/^\d{4}-\d\d-\d\d$/.test(ny.year + "-" + ny.month + "-" + ny.day)) today = ny.year + "-" + ny.month + "-" + ny.day;
  } catch (e) { /* no time zone data: the visitor's own day */ }
  var days = function (iso) { return Math.round((new Date(iso + "T00:00:00") - new Date(today + "T00:00:00")) / 864e5); };

  var lim = document.querySelector("script[data-hot]"), HOT = lim ? +lim.getAttribute("data-hot") : -1, URGENT = lim ? +lim.getAttribute("data-urgent") : -1;
  document.querySelectorAll("[data-left]").forEach(function (el) {
    var n = days(el.getAttribute("data-left"));
    el.textContent = n > HOT && el.getAttribute("data-date") ? el.getAttribute("data-date") : n < 0 ? "deadline passed" : n === 0 ? "last day today" : n === 1 ? "1 day left" : n + " days left";
    el.classList.toggle("hot", n <= HOT);
    el.classList.toggle("urgent", n <= URGENT);
  });

  var closes = ((lim && lim.getAttribute("data-closes")) || "").split(" ").filter(Boolean);
  var gone = closes.filter(function (d) { return d < today; }).length;
  document.querySelectorAll("[data-until]").forEach(function (el) { if (el.getAttribute("data-until") < today) el.remove(); });
  var goneOf = function (el) { return el.hasAttribute("data-closes") ? el.getAttribute("data-closes").split(" ").filter(function (d) { return d && d < today; }).length : gone; };
  if (gone) document.querySelectorAll("[data-open]").forEach(function (el) {
    var n = Math.max(0, +el.getAttribute("data-open") - goneOf(el)), word = el.getAttribute("data-word");
    el.textContent = n + (word ? " " + word + (n === 1 ? "" : "s") : "");
  });
  document.querySelectorAll("[data-week]").forEach(function (el) {
    var n = closes.filter(function (d) { return d >= today && days(d) <= URGENT; }).length;
    if (!closes.length) return;
    el.textContent = n ? (n === 1 ? " closes" : " close") + " in the next 7 days" : "Soonest first";
    if (n) { var b = document.createElement("b"); b.className = "wk"; b.textContent = n; el.insertBefore(b, el.firstChild); }
  });
  if (gone) document.querySelectorAll("[data-none-at]").forEach(function (el) {
    if (+el.getAttribute("data-none-at") <= goneOf(el)) el.textContent = el.getAttribute("data-none");
  });
  if (gone) {
    document.querySelectorAll("[data-of]").forEach(function (el) { el.removeAttribute("data-of"); });
    document.querySelectorAll("[data-group]").forEach(function (g) {
      var n = g.querySelectorAll(".card:not([data-feat-dup])").length, c = g.querySelector(".count");
      if (c) c.textContent = n;
      if (!n) g.hidden = true;
    });
    var openChip = { cat: {}, level: {}, quick: {} };
    document.querySelectorAll("[data-group] .card[data-until]").forEach(function (c) {
      var add = function (k, v) { openChip[k][v] = (openChip[k][v] || 0) + 1; };
      ["cat", "level"].forEach(function (k) { add(k, c.getAttribute("data-" + k)); add(k, ""); });
      if (c.getAttribute("data-level") === "easy") add("quick", "easy");
      if (c.hasAttribute("data-id")) add("quick", "id");
    });
    ["cat", "level", "quick"].forEach(function (k) {
      document.querySelectorAll("[data-filter] button[data-" + k + "]").forEach(function (b) {
        var s = b.querySelector("span"), n = openChip[k][b.getAttribute("data-" + k)] || 0;
        if (s) s.textContent = n;
        if (!n && b.getAttribute("data-" + k)) b.hidden = true;
      });
    });
  }
  var pill = document.querySelector("[data-closing]");
  if (pill && pill.getAttribute("data-closing") < today) {
    pill.className = "pill ended"; pill.textContent = "Claim deadline passed";
    document.body.classList.add("claims-over");
    document.querySelectorAll("#file .btn.primary, .cd .btn.primary, [data-v] .btn.primary[target]").forEach(function (b) {
      b.classList.remove("primary");
      if (b.firstChild && b.firstChild.nodeType === 3) b.firstChild.nodeValue = "Official settlement site";
    });
  }

  document.querySelectorAll("[data-days]").forEach(function (el) {
    var n = days(el.getAttribute("data-days"));
    el.textContent = String(Math.max(0, n));
    el.classList.toggle("hot", n <= HOT);
    var unit = document.querySelector('[data-days-unit="' + el.getAttribute("data-days") + '"]');
    if (unit) unit.textContent = n < 0 ? "Deadline passed" : n === 0 ? "Last day to file" : n === 1 ? "day left to file" : "days left to file";
  });

  document.querySelectorAll("[data-quiz]").forEach(function (quiz) {
    quiz.hidden = false;
    var defn = quiz.parentNode.querySelector("[data-defn]");
    if (defn) defn.open = false;
    var items = Array.prototype.slice.call(quiz.querySelectorAll("[data-ok]"));
    var verdicts = quiz.querySelectorAll("[data-v]"), box = quiz.querySelector("[data-verdict]"), why = quiz.querySelector("[data-why]"), last = "";
    quiz.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-a]");
      if (!b) return;
      var li = b.closest("[data-ok]"), a = b.getAttribute("data-a"), hint = li.querySelector(".hint");
      li.setAttribute("data-answer", a);
      li.querySelectorAll("button[data-a]").forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
      li.querySelector(".why").hidden = a === "unsure" || a === li.getAttribute("data-ok");
      if (hint) hint.hidden = a !== "unsure";
      var answers = items.map(function (x) { return [x.getAttribute("data-answer"), x.getAttribute("data-ok")]; });
      var all = answers.every(function (p) { return p[0]; });
      var out = answers.some(function (p) { return p[0] && p[0] !== "unsure" && p[0] !== p[1]; }) ? "no"
        : !all ? "" : answers.some(function (p) { return p[0] === "unsure"; }) ? "unsure" : "yes";
      var miss = items.filter(function (x) { var a = x.getAttribute("data-answer"); return a && a !== "unsure" && a !== x.getAttribute("data-ok"); })[0];
      if (why && miss) why.textContent = miss.querySelector(".why").textContent;
      verdicts.forEach(function (v) { v.hidden = v.getAttribute("data-v") !== out; });
      document.body.classList.toggle("file-back", out === "no" || out === "unsure");
      if (out && out !== last && box) box.focus();
      last = out;
    });
  });

  var saidLine = function () {
    var say = document.querySelector("[data-said]");
    if (!say) { say = document.createElement("p"); say.className = "sr"; say.setAttribute("role", "status"); say.setAttribute("data-said", ""); (document.querySelector("main") || document.body).appendChild(say); }
    return say;
  };

  document.querySelectorAll("[data-share]").forEach(function (b) {
    if (!navigator.share && !(navigator.clipboard && navigator.clipboard.writeText)) return;
    b.hidden = false;
    var say = saidLine();
    b.addEventListener("click", function () {
      var text = b.getAttribute("data-share"), url = location.href.split("#")[0];
      if (navigator.share) { navigator.share({ title: document.title, text: text, url: url }).catch(function () {}); return; }
      navigator.clipboard.writeText(text + " " + url).then(function () {
        var l = b.querySelector(".lbl") || b;
        l.textContent = "Link copied";
        say.textContent = "";
        setTimeout(function () { say.textContent = "Link copied"; }, 50);
        setTimeout(function () { l.textContent = "Share"; }, 2000);
      }, function () {});
    });
  });

  document.querySelectorAll("[data-copy]").forEach(function (b) {
    if (!(navigator.clipboard && navigator.clipboard.writeText)) return;
    if (b.parentNode && b.parentNode.hidden) b.parentNode.hidden = false;
    var say = saidLine();
    b.addEventListener("click", function () {
      navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function () {
        b.textContent = "Link copied";
        say.textContent = "";
        setTimeout(function () { say.textContent = "Link copied"; }, 50);
        setTimeout(function () { b.textContent = "Copy link"; }, 2000);
      }, function () {});
    });
  });

  /* match:start */
  var STOP = " a an the of and or for in on at to my i me we our your you with by from is are was were be do did have has had it its this that any some about get got settlement settlements class action lawsuit lawsuits case claim claims ";
  var terms = function (q) {
    return String(q).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/&/g, " and ")
      .replace(/'s\b/g, "").replace(/[^a-z0-9]+/g, " ").split(" ").filter(function (w) { return w && STOP.indexOf(" " + w + " ") < 0; });
  };
  var matches = function (text, words) { var t = " " + text; return words.every(function (w) { return t.indexOf(" " + w) >= 0; }); };
  var one = function (a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (i >= Math.min(a.length, b.length)) return true;
    var x = a.slice(i + 1), y = b.slice(i + 1);
    return x === y || x === b.slice(i) || a.slice(i) === y || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  };
  var near = function (text, words) {
    var t = " " + text, list = text.split(" ");
    return words.every(function (w) {
      return t.indexOf(" " + w) >= 0 || (w.length >= 4 && list.some(function (c) { return c[0] === w[0] && (one(w, c) || one(w, c.slice(0, w.length))); }));
    });
  };
  /* match:end */
  window.CBMatch = { one: one };
  var box = document.querySelector("[data-filter]"), bar = document.querySelector("[data-findbar]");
  if (box) {
    box.hidden = false;
    if (bar) bar.hidden = false;
    var input = bar && bar.querySelector("input"), none = box.querySelector(".none"), said = box.querySelector("[data-count-line]");
    var cat = "", level = "", need = false, timer = 0, featured = document.querySelector("[data-featured]");
    var chips = Array.prototype.slice.call(box.querySelectorAll("button[data-cat]"));
    var levels = Array.prototype.slice.call(box.querySelectorAll("button[data-level]"));
    var quick = Array.prototype.slice.call(box.querySelectorAll("button[data-quick]"));
    var total = document.querySelectorAll("[data-group] .card").length;
    var apply = function (loose) {
      var words = input ? terms(input.value) : [], shown = 0, test = loose === true ? near : matches;
      var narrowed = !!(cat || level || need || words.length);
      chips.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-cat") === cat ? "true" : "false"); });
      levels.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-level") === level ? "true" : "false"); });
      quick.forEach(function (b) { b.setAttribute("aria-pressed", (b.getAttribute("data-quick") === "id" ? need : level === "easy") ? "true" : "false"); });
      document.querySelectorAll("[data-group]").forEach(function (g) {
        var inGroup = 0, n = g.querySelector(".count");
        g.querySelectorAll(".card").forEach(function (c) {
          var hit = (narrowed || !c.hasAttribute("data-feat-dup")) && (!cat || c.getAttribute("data-cat") === cat) && (!level || c.getAttribute("data-level") === level) && (!need || c.hasAttribute("data-id")) && test(c.getAttribute("data-text"), words);
          c.hidden = !hit;
          if (hit) inGroup++;
        });
        g.hidden = !inGroup;
        if (n) n.textContent = inGroup;
        shown += inGroup;
      });
      if (!shown && words.length && loose !== true) return apply(true);
      if (none) none.hidden = shown > 0;
      if (featured) featured.hidden = narrowed;
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (said) said.textContent = shown === total || !narrowed ? "" : !shown ? "Nothing matches" : loose === true ? "No exact match. Showing " + shown + " close match" + (shown > 1 ? "es" : "") : "Showing " + shown + " of " + (said.getAttribute("data-of") || total);
      }, 500);
      return shown;
    };
    if (input) input.addEventListener("input", function () { apply(); });
    quick.forEach(function (b) { b.addEventListener("click", function () {
      if (b.getAttribute("data-quick") === "id") { need = !need; if (need) level = ""; } else { level = level === "easy" ? "" : "easy"; need = false; }
      apply();
    }); });
    chips.forEach(function (b) { b.addEventListener("click", function () { cat = b.getAttribute("data-cat"); apply(); }); });
    levels.forEach(function (b) { b.addEventListener("click", function () { level = b.getAttribute("data-level"); apply(); }); });
    var params = new URLSearchParams(location.search), q = params.get("q"), lv = params.get("level");
    if (lv && levels.some(function (b) { return b.getAttribute("data-level") === lv; })) level = lv;
    if (q && input) {
      var match = chips.filter(function (b) { return b.getAttribute("data-cat") && terms(b.getAttribute("data-cat")).join(" ") === terms(q).join(" "); })[0];
      if (match) cat = match.getAttribute("data-cat"); else input.value = q;
    }
    if (level || q) {
      var shownNow = apply();
      var first = shownNow ? said : none;
      if (q && first && window.innerWidth < 760) {
        if (said && shownNow) said.textContent = shownNow === total ? "" : "Showing " + shownNow + " of " + (said.getAttribute("data-of") || total);
        var top = document.querySelector("header.top"), cover = (top ? top.offsetHeight : 0) + (bar && getComputedStyle(bar).position === "sticky" ? bar.offsetHeight : 0);
        window.scrollTo({ top: Math.max(0, first.getBoundingClientRect().top + window.pageYOffset - cover - 12), behavior: "instant" });
      }
    }
  }

  var stores = document.querySelector("[data-store-redirect]");
  if (stores) {
    var ua = navigator.userAgent || "", mine = storeOf(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1 ? "ios" : "");
    var own = mine && stores.querySelector(".store-badge." + mine), target = mine && stores.getAttribute("data-" + mine + "-url");
    if (own) { own.classList.add("mine"); stores.insertBefore(own, stores.firstChild); }
    if (location.hash !== "#stay" && target && /^https:\/\/(apps\.apple\.com|play\.google\.com)\//.test(target)) { location.replace(target); return; }
  }

  var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (calm || !("IntersectionObserver" in window)) return;

  var revealer = new IntersectionObserver(function (entries) {
    var n = 0;
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      revealer.unobserve(e.target);
      e.target.style.transitionDelay = Math.min(n++, 3) * 50 + "ms";
      e.target.classList.add("rv-in");
    });
  }, { rootMargin: "0px 0px -6% 0px" });
  var foldY = window.innerHeight;
  document.querySelectorAll(".cards > li, .featured, .trust li, .topics li, .how, .steps4 li, .rules li, .faq details, .panel, .band, .price-card, .closer, .block, .shead, .group > h2, .nlcard").forEach(function (el) {
    if (el.getBoundingClientRect().top > foldY) { el.classList.add("rv"); revealer.observe(el); }
  });
})();

(function () {
  "use strict";
  document.querySelectorAll("details.menu").forEach(function (m) {
    document.addEventListener("click", function (e) { if (m.open && !m.contains(e.target)) m.open = false; });
    m.addEventListener("focusout", function (e) { if (m.open && e.relatedTarget && !m.contains(e.relatedTarget)) m.open = false; });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || !m.open) return;
      var inside = m.contains(document.activeElement);
      m.open = false;
      if (inside) m.querySelector("summary").focus();
    });
  });
})();

function inAppBrowser(ua) { return /Instagram|FBAN|FBAV|FB_IAB|Barcelona|musical_ly|BytedanceWebview|TikTok|Snapchat|Pinterest|LinkedInApp|\bLine\/|; wv\)/.test(ua) || (/iPhone|iPad|iPod/.test(ua) && !/Safari\//.test(ua)); }
if (inAppBrowser(navigator.userAgent || "")) document.documentElement.classList.add("same-tab");
document.addEventListener("submit", function (e) {
  var form = e.target;
  if (!form.matches || !form.matches("form.nl-form")) return;
  try { localStorage.setItem("classback-newsletter-card", "signed-up"); } catch (err) { /* blocked: the pop-up can't come up by itself either */ }
  if (inAppBrowser(navigator.userAgent || "")) { form.removeAttribute("target"); return; }
  setTimeout(function () {
    var done = form.parentNode && form.parentNode.querySelector("[data-nl-done]");
    if (!done) return;
    form.hidden = true; done.hidden = false;
    done.focus({ preventScroll: true });
  }, 0);
}, true);

function storeOf(ua) { return /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/i.test(ua) ? "android" : ""; }
(function () {
  "use strict";
  var store = storeOf(navigator.userAgent || ""), inApp = fromApp(location.search, document.referrer);
  try { inApp = inApp || sessionStorage.getItem("classback-from-app") === "1"; } catch (e) { inApp = true; }
  document.querySelectorAll("[data-phone-app]").forEach(function (line) {
    var own = store && line.querySelector(".store-badge." + store);
    line.hidden = inApp || (!!store && !own);
    if (own) line.querySelectorAll(".store-badge").forEach(function (b) { b.hidden = b !== own; });
  });
  var signedUp = function () { try { return localStorage.getItem("classback-newsletter-card") === "signed-up"; } catch (e) { return false; } };
  var ask = document.querySelector("body:not(.claims-over) [data-back]"), tapped = null, left = 0, from;
  if (ask && !inApp) {
    var badge = store && ask.querySelector(".store-badge." + store);
    document.addEventListener("click", function (e) {
      var a = e.target.closest('a[target][rel$="external noopener"]');
      if (a) { tapped = a; left = 0; }
    });
    var trip = function (e) {
      if (document.hidden || e.type === "pagehide") { left = left || Date.now(); return; }
      var a = left && Date.now() - left >= 2e4 && tapped, signed = signedUp();
      tapped = null; left = 0;
      if (!a || ask.classList.contains("on") || document.querySelector(".nlp") || (signed && !badge)) return;
      if (badge) {
        ask.querySelectorAll(".store-badge").forEach(function (b) { b.hidden = b !== badge; });
        ask.querySelector("[data-back-app]").hidden = false;
        ask.querySelector("[data-back-nl]").hidden = true;
        ask.querySelector("[data-subscribe]").hidden = signed;
      }
      from = a; ask.classList.add("on"); ask.hidden = false;
    };
    document.addEventListener("visibilitychange", trip);
    window.addEventListener("pagehide", trip);
    window.addEventListener("pageshow", trip);
    var shut = function (e) {
      if (e.key ? e.key !== "Escape" : !e.target.closest("[data-back-x], [data-subscribe]")) return;
      var inside = ask.contains(document.activeElement);
      ask.hidden = true;
      if (inside) from.focus({ preventScroll: true });
    };
    ask.addEventListener("click", shut);
    ask.addEventListener("keydown", shut);
  }
  var dock = document.querySelector("[data-dock]"), hero = document.querySelector("[data-hero]"), signed = signedUp();
  if (!dock || !hero) return;
  var app = !inApp && store && dock.querySelector('a[data-dock-app="' + store + '"]'), words = dock.querySelector("p[data-dock-app]");
  if (!("IntersectionObserver" in window) || (signed && !app)) return;
  if (app) {
    Array.prototype.forEach.call(dock.querySelectorAll("[data-dock-nl]"), function (el) { el.hidden = true; });
    app.hidden = words.hidden = false;
    words.querySelector("a").hidden = signed;
    dock.setAttribute("aria-label", "The Classback app");
  }
  var closed = false, pastHero = false, away = [];
  var update = function () {
    var on = !closed && pastHero && !away.length;
    dock.classList.toggle("show", on); document.body.classList.toggle("dock-on", on);
  };
  var x = dock.querySelector("[data-dock-x]");
  if (x) x.addEventListener("click", function () { closed = true; update(); });
  document.addEventListener("submit", function (e) { if (e.target.matches && e.target.matches("form.nl-form")) { closed = true; update(); } }, true);
  new IntersectionObserver(function (e) { pastHero = !e[0].isIntersecting && e[0].boundingClientRect.top < 0; update(); }).observe(hero);
  var ends = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { away = away.filter(function (el) { return el !== e.target; }).concat(e.isIntersecting ? [e.target] : []); });
    update();
  });
  document.querySelectorAll(".nlcard, .closer, footer.foot").forEach(function (el) { ends.observe(el); });
})();

window.addEventListener("pageswap", function (e) {
  if (!e.viewTransition || !e.activation || !e.activation.entry) return;
  var own = document.querySelector(".s-art img");
  if (own) own.style.viewTransitionName = "none";
  var m = /\/settlements\/([\w-]+)\/$/.exec(new URL(e.activation.entry.url).pathname);
  var a = m && [].filter.call(document.querySelectorAll('.card h3 a[href$="settlements/' + m[1] + '/"], .wall a[href$="settlements/' + m[1] + '/"]'), function (x) { var b = x.closest("li, .card").getBoundingClientRect(); return b.height && b.bottom > 0 && b.top < innerHeight; })[0];
  var t = a && a.closest("li, .card").querySelector("img"), r = t && t.getBoundingClientRect();
  if (!r || r.bottom < 0 || r.top > innerHeight) return;
  t.style.viewTransitionName = "s-tile";
  e.viewTransition.finished.finally(function () { t.style.viewTransitionName = ""; });
});

(function () {
  "use strict";
  var dock = document.querySelector("[data-file-dock]"), seen = [];
  if (!dock || !("IntersectionObserver" in window)) return;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { seen = seen.filter(function (x) { return x !== e.target; }).concat(e.isIntersecting ? [e.target] : []); });
    dock.classList.toggle("away", seen.length > 0);
  });
  document.querySelectorAll("#file .btn.primary, [data-v] .btn.primary").forEach(function (b) { io.observe(b); });
})();

(function () {
  "use strict";
  var head = document.querySelector("header.top"), find = document.querySelector(".find-bar"), dock = document.querySelector(".dock");
  var box = function (el, t) {
    if (!el || el.contains(t) || getComputedStyle(el).visibility !== "visible") return null;
    var b = el.getBoundingClientRect();
    return b.height && b.bottom > 0 && b.top < innerHeight ? b : null;
  };
  var nudge = function (t) {
    for (var i = 0; i < 3; i++) {
      var r = t.getBoundingClientRect(), h = box(head, t), f = box(find, t), d = box(dock, t), n = box(document.querySelector(".nlp.sheet.in, .back:not([hidden])"), t);
      var cover = Math.max(h ? h.bottom : 0, f && getComputedStyle(find).position === "sticky" && h && f.top <= h.bottom + 1 ? f.bottom : 0);
      var low = Math.min(d && r.bottom > d.top ? d.top : Infinity, n && r.bottom > n.top && r.right > n.left && r.left < n.right ? n.top : Infinity);
      var dy = low < Infinity ? r.bottom - low + 12 : cover && r.top < cover ? r.top - cover - 12 : 0;
      if (!dy) return;
      window.scrollBy({ top: dy, behavior: "instant" });
    }
  };
  document.addEventListener("focusin", function (e) {
    var t = e.target;
    var row = t.closest(".wall, .chips"), item = row && t.closest(".chips") ? t : row && t.closest("li");
    requestAnimationFrame(function () {
      if (item && row.scrollWidth > row.clientWidth && item.scrollIntoView) item.scrollIntoView({ block: "nearest", inline: "start", behavior: "instant" });
      if (document.activeElement === t) nudge(t);
    });
  });
})();
