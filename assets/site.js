/* Classback public site: small extras on top of pages that work without JavaScript.
   Nothing here stores or sends anything. */
(function () {
  "use strict";
  var pad = function (n) { return String(n).padStart(2, "0"); };
  var now = new Date();
  var today = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  var days = function (iso) { return Math.round((new Date(iso + "T00:00:00") - new Date(today + "T00:00:00")) / 864e5); };

  // Keep "N days left" right even when the page was built a few days ago.
  document.querySelectorAll("[data-left]").forEach(function (el) {
    var n = days(el.getAttribute("data-left"));
    el.textContent = n < 0 ? "deadline passed" : n === 0 ? "last day today" : n === 1 ? "1 day left" : n + " days left";
    el.classList.toggle("hot", n <= 14);
  });

  // The countdown on a settlement page.
  document.querySelectorAll("[data-days]").forEach(function (el) {
    var n = days(el.getAttribute("data-days"));
    el.textContent = String(Math.max(0, n));
    el.classList.toggle("hot", n <= 14);
    var unit = document.querySelector('[data-days-unit="' + el.getAttribute("data-days") + '"]');
    if (unit) unit.textContent = n < 0 ? "Deadline passed" : n === 0 ? "Last day to file" : n === 1 ? "day left to file" : "days left to file";
  });

  // Quick check on a settlement page.
  document.querySelectorAll("[data-quiz]").forEach(function (quiz) {
    quiz.hidden = false;
    var items = Array.prototype.slice.call(quiz.querySelectorAll("[data-ok]"));
    var verdicts = quiz.querySelectorAll("[data-v]");
    quiz.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-a]");
      if (!b) return;
      var li = b.closest("[data-ok]"), a = b.getAttribute("data-a");
      li.setAttribute("data-answer", a);
      li.querySelectorAll("button[data-a]").forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
      li.querySelector(".why").hidden = a === "unsure" || a === li.getAttribute("data-ok");
      var answers = items.map(function (x) { return [x.getAttribute("data-answer"), x.getAttribute("data-ok")]; });
      var out = answers.some(function (p) { return p[0] && p[0] !== "unsure" && p[0] !== p[1]; }) ? "no"
        : answers.some(function (p) { return p[0] === "unsure"; }) ? "unsure"
        : answers.every(function (p) { return p[0] === p[1]; }) ? "yes" : "";
      verdicts.forEach(function (v) { v.hidden = v.getAttribute("data-v") !== out; });
    });
  });

  // Share a settlement with someone it might apply to.
  document.querySelectorAll("[data-share]").forEach(function (b) {
    if (!navigator.share && !(navigator.clipboard && navigator.clipboard.writeText)) return;
    b.hidden = false;
    b.addEventListener("click", function () {
      var text = b.getAttribute("data-share"), url = location.href.split("#")[0];
      if (navigator.share) { navigator.share({ title: document.title, text: text, url: url }).catch(function () {}); return; }
      navigator.clipboard.writeText(text + " " + url).then(function () {
        b.textContent = "Link copied";
        setTimeout(function () { b.textContent = "Share"; }, 2000);
      }, function () {});
    });
  });

  // Filter the settlement list as you type, by topic, or by paperwork level (Easy, Moderate, Thorough); topic pages
  // have the level chips only. ?q= from the home page's search or topic links fills in the search, and ?level=easy
  // picks a level. While a filter is on, the Featured card steps aside so the matches come first (it's still in its
  // own group).
  var box = document.querySelector("[data-filter]");
  if (box) {
    box.hidden = false;
    var input = box.querySelector("input"), none = box.querySelector(".none"), cat = "", level = "";
    var featured = document.querySelector("[data-featured]");
    var chips = Array.prototype.slice.call(box.querySelectorAll("button[data-cat]"));
    var levels = Array.prototype.slice.call(box.querySelectorAll("button[data-level]"));
    var fold = function (s) {
      return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").toLowerCase().trim();
    };
    var apply = function () {
      var words = input ? fold(input.value).split(/\s+/).filter(Boolean) : [], shown = 0;
      chips.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-cat") === cat ? "true" : "false"); });
      levels.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-level") === level ? "true" : "false"); });
      document.querySelectorAll("[data-group]").forEach(function (g) {
        var inGroup = 0;
        g.querySelectorAll(".card").forEach(function (c) {
          var t = " " + c.getAttribute("data-text");
          var hit = (!cat || c.getAttribute("data-cat") === cat) && (!level || c.getAttribute("data-level") === level) &&
            words.every(function (w) { return t.indexOf(" " + w) >= 0; });
          c.hidden = !hit;
          if (hit) inGroup++;
        });
        g.hidden = !inGroup;
        shown += inGroup;
      });
      if (none) none.hidden = shown > 0;
      if (featured) featured.hidden = !!(cat || level || words.length);
    };
    if (input) input.addEventListener("input", apply);
    chips.forEach(function (b) { b.addEventListener("click", function () { cat = b.getAttribute("data-cat"); apply(); }); });
    levels.forEach(function (b) { b.addEventListener("click", function () { level = b.getAttribute("data-level"); apply(); }); });
    var params = new URLSearchParams(location.search), q = params.get("q"), lv = params.get("level");
    if (lv && levels.some(function (b) { return b.getAttribute("data-level") === lv; })) level = lv;
    if (q && input) {
      var match = chips.filter(function (b) { return b.getAttribute("data-cat") && fold(b.getAttribute("data-cat")) === fold(q); })[0];
      if (match) cat = match.getAttribute("data-cat"); else input.value = q;
    }
    if (level || q) apply();
  }

  // /app/: send a phone to its store, but only for a store where the app is live (the page lists only those). Everyone
  // else, and anyone who opens /app/#stay, sees the page with both stores and the 2-minute check.
  var stores = document.querySelector("[data-store-redirect]");
  if (stores && location.hash !== "#stay") {
    var ua = navigator.userAgent || "";
    var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    var target = ios ? stores.getAttribute("data-ios-url") : /Android/i.test(ua) ? stores.getAttribute("data-android-url") : null;
    if (target && /^https:\/\/(apps\.apple\.com|play\.google\.com)\//.test(target)) { location.replace(target); return; }
  }

  // Motion from here on: only when the person hasn't asked for less of it.
  var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (calm || !("IntersectionObserver" in window)) return;

  // The numbers in the hero count up once when they come into view. The page already shows the real numbers, and
  // each one's width is held while it counts, so nothing around it moves.
  var counter = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      counter.unobserve(e.target);
      var el = e.target, m = el.textContent.match(/^(\D*)(\d+)(.*)$/);
      if (!m) return;
      var end = +m[2], t0 = null;
      el.style.minWidth = el.getBoundingClientRect().width + "px";
      var step = function (t) {
        if (t0 === null) t0 = t;
        var p = Math.min(1, (t - t0) / 1200), eased = 1 - Math.pow(1 - p, 4);
        el.textContent = m[1] + Math.round(end * eased) + m[3];
        if (p < 1) requestAnimationFrame(step); else el.style.minWidth = "";
      };
      requestAnimationFrame(step);
    });
  }, { threshold: 0.6 });
  document.querySelectorAll("[data-count]").forEach(function (el) { counter.observe(el); });

  // Sections and cards rise in as they scroll into view. Browsers with scroll-driven animations do this in CSS; for the
  // rest, only what starts below the fold is hidden here, and shown as it arrives.
  if (!(window.CSS && CSS.supports && CSS.supports("animation-timeline: view()"))) {
    var revealer = new IntersectionObserver(function (entries) {
      var n = 0;
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        revealer.unobserve(e.target);
        e.target.style.transitionDelay = Math.min(n++, 5) * 60 + "ms";
        e.target.classList.add("rv-in");
      });
    }, { rootMargin: "0px 0px -8% 0px" });
    var foldY = window.innerHeight;
    document.querySelectorAll(".cards > li, .featured, .trust li, .topics li, .steps4 li, .rules li, .faq details, .dark, .nl-card, .price-card, .closer, .block, .shead, .group > h2, .source").forEach(function (el) {
      if (el.getBoundingClientRect().top > foldY) { el.classList.add("rv"); revealer.observe(el); }
    });
  }

  // The phone picture leans gently toward the pointer on desktop.
  if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    document.querySelectorAll("[data-tilt]").forEach(function (el) {
      var area = el.closest(".dark, .hero") || el, raf = 0;
      area.addEventListener("pointermove", function (e) {
        if (raf) return;
        raf = requestAnimationFrame(function () {
          raf = 0;
          var r = el.getBoundingClientRect();
          var x = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width * 1.5)));
          var y = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height * 1.2)));
          el.style.setProperty("--ry", (x * 7).toFixed(2) + "deg");
          el.style.setProperty("--rx", (-y * 5).toFixed(2) + "deg");
        });
      });
      area.addEventListener("pointerleave", function () { el.style.setProperty("--ry", "0deg"); el.style.setProperty("--rx", "0deg"); });
    });
  }
})();

// The phone-only bar at the bottom of the home page shows once the hero has scrolled away, and steps aside for the
// closing call to action so the two never stack up. (Outside the block above, so it works with reduced motion too.)
(function () {
  "use strict";
  var dock = document.querySelector("[data-dock]"), hero = document.querySelector("[data-hero]");
  if (!dock || !hero || !("IntersectionObserver" in window)) return;
  var pastHero = false, atEnd = false;
  var update = function () { dock.classList.toggle("show", pastHero && !atEnd); };
  new IntersectionObserver(function (e) { pastHero = !e[0].isIntersecting && e[0].boundingClientRect.top < 0; update(); }).observe(hero);
  var end = document.querySelector(".closer");
  if (end) new IntersectionObserver(function (e) { atEnd = e[0].isIntersecting; update(); }).observe(end);
})();
