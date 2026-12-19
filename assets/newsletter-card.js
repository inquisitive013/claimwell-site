/* Classback public site: the newsletter card. Loaded (deferred) only on the pages that may show it, where build.js
   (newsletterCard) puts it in a <template>; its styles (newsletter-card.css) load only when it's about to show, so a
   page pays nothing for it up front. Nothing here sends anything; what it keeps in this browser is below. */
(function () {
  "use strict";
  var KEY = "classback-newsletter-card", DAYS_AWAY = 30, WAIT = 30000, AT = 0.6, SCROLL_WAIT = 8000;
  var keep = function (where) { try { var s = window[where], k = KEY + "-test"; s.setItem(k, "1"); s.removeItem(k); return s; } catch (e) { return null; } };
  var local = keep("localStorage"), session = keep("sessionStorage");
  var get = function (s) { try { return s.getItem(KEY); } catch (e) { return null; } };
  var put = function (s, v) { try { s.setItem(KEY, v); } catch (e) { /* full or blocked: nothing more to do */ } };
  var tpl = document.querySelector("template[data-nlp]");
  if (!tpl || !local || !session || !tpl.content) return;
  var away = function () {
    var v = get(local);
    if (v === "signed-up" || get(session)) return true;
    return /^\d+$/.test(v || "") && Math.abs(Date.now() - Number(v)) < DAYS_AWAY * 864e5;
  };
  if (away()) return;
  var card = null, timer = 0, reached = false, done = false, styled = false;
  var spent = 0, since = document.hidden ? 0 : Date.now();
  var read = function () { return spent + (since ? Date.now() - since : 0); };
  var arm = function (atLeast) {
    clearTimeout(timer);
    if (card || done || document.hidden) return;
    timer = setTimeout(function () { if (read() >= (reached ? SCROLL_WAIT : WAIT) - 50) ready(); else arm(); }, Math.max(atLeast || 0, (reached ? SCROLL_WAIT : WAIT) - read()));
  };
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { spent = read(); since = 0; clearTimeout(timer); } else { since = Date.now(); arm(1500); }
  });
  if (tpl.hasAttribute("data-nlp-scroll")) {
    var onScroll = function () {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      if (max <= 0 || window.pageYOffset / max < AT) return;
      window.removeEventListener("scroll", onScroll);
      reached = true; arm();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
  }
  arm();
  function ready() {
    if (styled) return show();
    var link = document.createElement("link");
    link.rel = "stylesheet"; link.href = tpl.getAttribute("data-nlp-css");
    link.onload = function () { styled = true; show(); };
    link.onerror = function () { done = true; };
    document.head.appendChild(link);
  }
  var back = null;
  document.addEventListener("focusin", function (e) { if (!card || !card.contains(e.target)) back = e.target; });
  var bands = [].slice.call(document.querySelectorAll(".nlb")), bandIn = [], formSeen = false, panel = document.querySelector(".s-aside .cd"), seen = false, frame = 0;
  var busy = function () { var i = card && card.querySelector("input[type=email]"); return !!card && (card.contains(document.activeElement) || (i && i.value)); };
  var overlaps = function (el) {
    if (!el || !card) return false;
    var a = el.getBoundingClientRect(), b = card.getBoundingClientRect(), up = card.classList.contains("in") && !card.classList.contains("aside") ? 0 : 24;
    return a.width > 0 && a.right > b.left - 8 && a.left < b.right + 8 && a.bottom > b.top - up - 8 && a.top < b.bottom - up + 8;
  };
  var place = function () {
    frame = 0;
    if (!card) return;
    var aside = !busy() && (formSeen || overlaps(panel));
    card.classList.toggle("aside", aside);
    document.body.classList.toggle("nlp-on", !aside);
    if (!aside && !seen) { seen = true; put(session, "shown"); }
  };
  var soon = function () { if (!frame) frame = requestAnimationFrame(place); };
  function show() {
    if (card || done || away()) return;
    var frag = tpl.content.cloneNode(true), main = document.querySelector("main");
    card = frag.querySelector("[data-nlp-card]");
    if (main && main.parentNode) main.parentNode.insertBefore(frag, main.nextSibling); else document.body.appendChild(frag);
    var r = card.getBoundingClientRect();
    if (r.width * r.height > 0.26 * window.innerWidth * window.innerHeight) { card.parentNode.removeChild(card); card = null; done = true; return; }
    card.querySelector("[data-nlp-close]").addEventListener("click", function () { close(true); });
    var form = card.querySelector("form"), said = card.querySelector("[data-nlp-done]");
    form.addEventListener("submit", function () {
      setTimeout(function () {
        form.hidden = true;
        said.textContent = "Almost done. Check your email for the link to confirm your sign-up.";
        var later = function () { if (document.hidden) { document.addEventListener("visibilitychange", later, { once: true }); return; } setTimeout(function () { close(false); }, 6000); };
        later();
      }, 0);
    });
    card.addEventListener("focusout", function () { setTimeout(place, 0); });
    if (bands.length && "IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { bandIn[bands.indexOf(e.target)] = e.isIntersecting; });
        formSeen = bandIn.indexOf(true) >= 0; place();
      });
      bands.forEach(function (b) { io.observe(b); });
    }
    if (panel) { window.addEventListener("scroll", soon, { passive: true }); window.addEventListener("resize", soon); }
    place();
    requestAnimationFrame(function () { requestAnimationFrame(function () { if (card) card.classList.add("in"); }); });
  }
  function close(closed) {
    if (!card) return;
    if (closed) put(local, String(Date.now()));
    var c = card, inside = c.contains(document.activeElement);
    card = null; done = true;
    c.classList.remove("in");
    document.body.classList.remove("nlp-on");
    if (inside) {
      if (back && back !== document.body && document.contains(back)) back.focus({ preventScroll: true });
      else document.activeElement.blur();
    }
    setTimeout(function () { if (c.parentNode) c.parentNode.removeChild(c); }, 400);
  }
  window.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || !card || document.querySelector("details.menu[open]")) return;
    close(true);
  }, true);
})();
