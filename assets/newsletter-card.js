/* Classback public site: the subscribe pop-up. Loaded (deferred) only on the pages that have it, where build.js
   (newsletterCard) puts it in a <template>; its styles (newsletter-card.css) load only when it's about to show, so a
   page pays nothing for it up front. Nothing here sends anything; what it keeps in this browser is below. */
(function () {
  "use strict";
  var KEY = "classback-newsletter-card", APP = "classback-from-app", DAYS_AWAY = 14, SETTLE = 5000, DESK_WAIT = 12000, PHONE_WAIT = 20000, AT = 0.35, MOST = 0.45;
  var tpl = document.querySelector("template[data-nlp]");
  if (!tpl || !tpl.content) return;
  var keep = function (where) { try { var s = window[where], k = KEY + "-test"; s.setItem(k, "1"); s.removeItem(k); return s; } catch (e) { return null; } };
  var local = keep("localStorage"), session = keep("sessionStorage");
  var get = function (s, k) { try { return s ? s.getItem(k || KEY) : null; } catch (e) { return null; } };
  var put = function (s, v) { try { if (s) s.setItem(KEY, v); } catch (e) { /* full or blocked: nothing more to do */ } };
  var touch = window.matchMedia("(max-width: 760px), (pointer: coarse)"), calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  var NAME = "Newsletter sign-up pop-up", note = get(session, APP), inApp = /[?&](?:utm_source|from)=app(?:&|$)/.test(location.search) || note === "1", fromApp = inApp || note === "2";
  var ask = document.querySelector("template[data-app-first]"), ua = navigator.userAgent;
  var shop = ask && session && !inApp && ask.getAttribute("data-" + (/iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/i.test(ua) ? "android" : ""));
  var away = function () {
    var v = get(local);
    if (!local || !session || fromApp || v === "signed-up" || get(session)) return true;
    return /^\d+$/.test(v || "") && Math.abs(Date.now() - Number(v)) < DAYS_AWAY * 864e5;
  };

  var box = null, sent = false, back = null, css = null, turned = false;
  var tall = function () { return box.offsetHeight + 8 > MOST * window.innerHeight; };
  function styles(done) {
    if (!css) {
      css = document.createElement("link");
      css.rel = "stylesheet"; css.href = tpl.getAttribute("data-nlp-css");
      document.head.appendChild(css);
    }
    if (css.sheet) return done(true);
    css.addEventListener("load", function () { done(true); }, { once: true });
    css.addEventListener("error", function () { done(false); }, { once: true });
  }

  function open(asked) {
    if (box) return true;
    var sheet = touch.matches;
    back = document.activeElement;
    box = document.createElement(sheet ? "section" : "dialog");
    box.className = "nlp " + (sheet ? "sheet" : "modal");
    box.setAttribute("aria-label", NAME);
    box.appendChild(tpl.content.cloneNode(true));
    var first = sheet && shop && ask.content.firstElementChild.cloneNode(true), w = box.querySelector(".nl-w");
    var alone = function () { first.remove(); first = null; box.classList.remove("app"); box.setAttribute("aria-label", NAME); };
    if (first) {
      first.querySelector("a").href = shop;
      w.parentNode.insertBefore(first, w);
      box.classList.add("app");
      box.setAttribute("aria-label", first.querySelector("h2").textContent);
    }
    var main = document.querySelector("main");
    if (main && main.parentNode) main.parentNode.insertBefore(box, main.nextSibling); else document.body.appendChild(box);
    if (sheet) {
      for (;;) {
        for (var t = 1; t < 5 && tall(); t++) box.classList.add("tight" + t);
        if (!tall()) break;
        if (!first) { box.parentNode.removeChild(box); box = null; return false; }
        alone(); box.className = "nlp sheet";
      }
    }
    [].forEach.call(box.querySelectorAll("[data-nlp-close]"), function (b) { b.addEventListener("click", close); });
    box.addEventListener("submit", function (e) {
      sent = true;
      if (e.target.target) setTimeout(function () { if (!box) return; if (first) alone(); box.classList.add("sent"); box.querySelector(".nlp-no").textContent = "Close"; }, 0);
    });
    put(session, "shown");
    var input = box.querySelector("input[type=email]");
    if (sheet) {
      document.body.classList.add("nlp-on");
      requestAnimationFrame(function () { requestAnimationFrame(function () { if (box) box.classList.add("in"); }); });
      if (window.visualViewport) { window.visualViewport.addEventListener("resize", lift); window.visualViewport.addEventListener("scroll", lift); }
      if (turn) turn.addEventListener(turnOf, turning);
      if (asked) input.focus({ preventScroll: true });
    } else {
      box.tabIndex = -1;
      var down = false;
      box.addEventListener("pointerdown", function (e) { down = e.target === box; });
      box.addEventListener("click", function (e) { if (down && e.target === box) close(); });
      box.addEventListener("cancel", function (e) { e.preventDefault(); close(); });
      box.addEventListener("close", gone);
      box.showModal();
      (asked ? input : box).focus({ preventScroll: true });
    }
    return true;
  }
  var turn = screen.orientation && screen.orientation.addEventListener ? screen.orientation : "onorientationchange" in window ? window : null, turnOf = turn === window ? "orientationchange" : "change";
  function turning() {
    setTimeout(function () {
      if (!box || !box.classList.contains("sheet") || !tall() || box.querySelector("input[type=email]").value) return;
      turned = true; close();
    }, 300);
  }
  function lift() {
    var v = window.visualViewport;
    if (box) box.style.setProperty("--kb", Math.max(0, window.innerHeight - v.height - v.offsetTop) + "px");
  }
  function shut() { if (!sent && !turned && get(local) !== "signed-up") put(local, String(Date.now())); }
  function close() {
    if (!box || box.classList.contains("out")) return;
    shut();
    box.classList.remove("in"); box.classList.add("out");
    document.body.classList.remove("nlp-on");
    var b = box, sheet = b.classList.contains("sheet"), end = function () { if (b.close && b.open) b.close(); else gone(); };
    if (sheet && b.contains(document.activeElement)) restore();
    if (calm.matches) end(); else setTimeout(end, sheet ? 320 : 160);
  }
  function restore() { if (back && back !== document.body && document.contains(back)) back.focus({ preventScroll: true }); else if (document.activeElement) document.activeElement.blur(); }
  function gone() {
    if (!box) return;
    var b = box, modal = b.classList.contains("modal");
    shut();
    box = null; sent = turned = false;
    if (turn) turn.removeEventListener(turnOf, turning);
    if (b.parentNode) b.parentNode.removeChild(b);
    if (window.visualViewport) { window.visualViewport.removeEventListener("resize", lift); window.visualViewport.removeEventListener("scroll", lift); }
    if (modal) restore();
  }
  window.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && box && box.classList.contains("sheet") && !document.querySelector("details.menu[open]")) close();
  }, true);

  [].forEach.call(document.querySelectorAll("a[data-subscribe]"), function (a) {
    a.addEventListener("pointerdown", function () { styles(function () { /* ready for the click */ }); });
    a.addEventListener("click", function (e) {
      if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      styles(function (ok) { if (!ok || !open(true)) location.href = a.href; });
    });
  });

  if (away()) return;
  var spent = 0, since = document.hidden ? 0 : Date.now(), timer = 0, over = false;
  var read = function () { return spent + (since ? Date.now() - since : 0); };
  var forms = [].slice.call(document.querySelectorAll("form.nl-form")), inView = [];
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { inView[forms.indexOf(e.target)] = e.isIntersecting; }); });
    forms.forEach(function (f) { io.observe(f); });
  }
  var busy = function () {
    var a = document.activeElement;
    if (a && /^(input|textarea|select)$/i.test(a.tagName)) return true;
    if (forms.some(function (f) { var i = f.querySelector("input[type=email]"); return i && i.value; })) return true;
    if (document.querySelector("details.menu[open], .back.on")) return true;
    if ([].some.call(document.querySelectorAll("[data-quiz]"), function (q) { return q.querySelector('[aria-pressed="true"]') && !q.querySelector("[data-v]:not([hidden])"); })) return true;
    return touch.matches && inView.indexOf(true) >= 0;
  };
  var far = function () { var max = document.documentElement.scrollHeight - window.innerHeight; return max > 0 && window.pageYOffset / max >= AT; };
  function stop() { over = true; clearTimeout(timer); window.removeEventListener("scroll", look); document.removeEventListener("mouseout", leave); }
  function look(left) {
    if (over || box || document.hidden) return;
    var t = read(), due = t >= (touch.matches ? PHONE_WAIT : DESK_WAIT) || (t >= SETTLE && (far() || left === true));
    if (!due || busy()) return;
    if (away()) return stop();
    stop();
    styles(function (ok) { if (ok && !busy() && !away()) open(false); });
  }
  function leave(e) { if (!e.relatedTarget && e.clientY <= 0 && !touch.matches) look(true); }
  function tick() { clearTimeout(timer); if (!over) timer = setTimeout(function () { look(); tick(); }, 1000); }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { spent = read(); since = 0; clearTimeout(timer); } else { since = Date.now(); tick(); }
  });
  window.addEventListener("scroll", look, { passive: true });
  document.addEventListener("mouseout", leave);
  tick();
})();
