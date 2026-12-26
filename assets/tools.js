/* Classback public site: the tools on two pages, on top of pages that work without JavaScript. Nothing here sends
   anything or stores anything. It runs once the page is ready, after site.js (both are deferred), whose word matching
   (window.CBMatch) the lookup uses.
   - /companies/: check several companies at once.
   - /embed/: copy the code for the deadlines box. */
document.addEventListener("DOMContentLoaded", function () {
  "use strict";
  var M = window.CBMatch;
  /* find:start */
  var PLAIN = " a an and of for the inc llc ltd plc corp corporation co company companies com settlement settlements class action lawsuit lawsuits claim claims ";
  var GENERIC = " motor motors store stores shop group holdings usa us services service online ";
  var SHARED = " bank american america united national first general credit health healthcare medical home homes blue data breach new state city community care insurance financial systems international global express food foods water cash app farm york ";
  var has = function (list, w) { return list.indexOf(" " + w + " ") >= 0; };
  var find = function (texts, name, M) {
    var lists = texts.map(function (t) { return t.split(" "); });
    var same = function (w, c) { return c === w; };
    var typo = function (w, c) { return c === w || c === w + "s" || c + "s" === w || (w.length >= 5 && c.length >= 6 && c[0] === w[0] && M.one(w, c)); };
    var all = function (words, eq) {
      return !words.length ? [] : lists.map(function (l, i) { return words.every(function (w) { return l.some(function (c) { return eq(w, c); }); }) ? i : -1; }).filter(function (i) { return i >= 0; });
    };
    var words = String(name).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/['\u2019]s\b/g, "s").replace(/(\w)&(?=\w)/g, "$1")
      .split(/[^a-z0-9]+/).filter(function (w) { return w && !has(PLAIN, w); });
    var core = words.filter(function (w) { return !has(GENERIC, w); });
    if (!core.length) return [];
    var own = core.filter(function (w) { return !has(SHARED, w); });
    var hits = all(words, same);
    if (!hits.length && own.length) hits = all(core, same);
    if (!hits.length && own.length) hits = all(core, typo);
    var lead = own.filter(function (w) { return w.length >= 3; })[0];
    if (!hits.length && lead) hits = all([lead], same);
    return hits;
  };
  /* find:end */
  if (M) document.querySelectorAll("[data-lookup]").forEach(function (look) {
    var input = look.querySelector("[data-lookup-in]"), out = look.querySelector("[data-lookup-out]"), said = look.querySelector("[data-lookup-said]");
    var rows = Array.prototype.slice.call(document.querySelectorAll(".az-row"));
    if (!input || !out || !rows.length) return;
    look.hidden = false;
    var texts = rows.map(function (r) { return r.getAttribute("data-co"); });
    var esc = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
    var timer = 0;
    var run = function () {
      var names = input.value.split(/[,;\n]+/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 25);
      out.textContent = "";
      if (!names.length) { said.textContent = ""; return; }
      var found = 0, missed = [];
      names.forEach(function (name) {
        var hits = find(texts, name, M).map(function (i) { return rows[i]; });
        if (!hits.length) { missed.push(name); return; }
        found += hits.length;
        var g = document.createElement("div");
        g.className = "lookup-hit";
        g.innerHTML = "<p class=\"lookup-h\"><b>" + esc(name) + "</b> · possible " + (hits.length === 1 ? "match" : "matches") + ", so check the company's name</p>";
        var ul = document.createElement("ul");
        ul.className = "cards";
        hits.forEach(function (r) { ul.appendChild(r.cloneNode(true)); });
        g.appendChild(ul);
        out.appendChild(g);
      });
      if (missed.length) {
        var m = document.createElement("div");
        m.className = "lookup-miss";
        m.innerHTML = "<p>No match for <b>" + missed.map(esc).join("</b>, <b>") + "</b>. Try a shorter name, or look through the list below.</p>" +
          "<p class=\"lookup-next\"><a class=\"btn primary\" href=\"#nl-az-h\">Email me new settlements</a> <a class=\"btn\" href=\"../check/\">Try the quick check</a></p>";
        out.appendChild(m);
      }
      said.textContent = "";
      var msg = found ? found + (found === 1 ? " possible match" : " possible matches") : "No matches";
      setTimeout(function () { said.textContent = msg; }, 50);
    };
    input.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(run, 250); });
    input.addEventListener("search", run);
  });
  document.querySelectorAll("[data-copy]").forEach(function (b) {
    var src = document.querySelector("[data-copy-src]");
    if (!src || !(navigator.clipboard && navigator.clipboard.writeText)) return;
    b.hidden = false;
    b.addEventListener("click", function () {
      navigator.clipboard.writeText(src.textContent).then(function () {
        var l = b.querySelector(".lbl") || b;
        l.textContent = "Copied";
        setTimeout(function () { l.textContent = "Copy the code"; }, 2000);
      }, function () {});
    });
  });
});
