// The full settlement records: real-settlements.json with settlements-extras.json applied.
//
// The fields added after apps were built with schema version 3 (settlement.schema.json "x-addedAfterLaunch": searchName,
// filing, formNotes, claimUrl, finalApproval, staleSince, ready[].secret and the rest) never go into
// real-settlements.json, because app 1.0.1 refuses a whole record that carries a field it doesn't know, and the website
// publishes that file to it with only door.note changed, on settlements we couldn't re-confirm (claimwell-site/feed.js).
// Publish writes them to settlements-extras.json, by settlement id. Every reader that
// wants them (the website build, the 2-minute check, newsletters and social posts, newer apps) merges the two with this
// file, so they all read the same records the pipeline checked. It is the same rule as the pipeline's
// claimwell_pipeline/contract.py merge_record and publish.load_published, and tests/test_feed.py holds the two equal.
//
// Node:    const X = require("./claimwell-pipeline/extras.js"); const doc = X.loadMerged(repoRoot);
// Browser: <script src="extras.js"></script> then ClassbackExtras.mergeDocument(list, extras, schema)
// No dependencies, nothing fetched. A missing or empty extras file leaves the list as it is.
"use strict";
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClassbackExtras = api;
})(typeof self !== "undefined" ? self : this, function () {
  const EXTRAS_NAME = "settlements-extras.json";
  const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

  // added: the schema's "x-addedAfterLaunch" ({settlement: [...], readyField: [...]}).
  function mergeRecord(legacy, extra, added) {
    if (!isObj(extra) || !Object.keys(extra).length) return legacy;
    const fields = new Set(added.settlement || []), readyKeys = new Set(added.readyField || []);
    const out = Object.assign({}, legacy);
    for (const k of Object.keys(extra)) if (fields.has(k)) out[k] = extra[k];
    const patches = isObj(extra.ready) ? extra.ready : {};
    if (Object.keys(patches).length && Array.isArray(out.ready)) {
      out.ready = out.ready.map(f => {
        const patch = isObj(f) ? patches[String(f.key)] : undefined;
        if (!isObj(patch)) return f;
        const g = Object.assign({}, f);
        for (const k of Object.keys(patch)) if (readyKeys.has(k)) g[k] = patch[k];
        // Added payment options apply only while the field still offers exactly the options they stand in for.
        if (Array.isArray(patch.options) && ((patch.replaces == null && g.options == null) || sameList(patch.replaces, g.options))) {
          g.options = patch.options.slice();
        }
        return g;
      });
    }
    return out;
  }

  // doc: real-settlements.json; extrasDoc: settlements-extras.json (or null); schema: settlement.schema.json.
  function mergeDocument(doc, extrasDoc, schema) {
    const added = (schema && schema["x-addedAfterLaunch"]) || {};
    const entries = isObj(extrasDoc) && isObj(extrasDoc.settlements) ? extrasDoc.settlements : {};
    const settlements = (Array.isArray(doc && doc.settlements) ? doc.settlements : []).map(r => {
      if (!isObj(r)) return r;
      let m = mergeRecord(r, isObj(entries[r.id]) ? entries[r.id] : null, added);
      // Publish removes a caveat after its caveatUntil day; an extras file that lags the list can still carry the date.
      if (m.caveatUntil && !m.caveat) { m = Object.assign({}, m); delete m.caveatUntil; }
      return m;
    });
    return Object.assign({}, doc, { settlements });
  }

  // Node only: read the three files from a folder (the repository root, or wherever they were published together).
  // module.require rather than require(): the phone app bundles this file (Metro), which would otherwise try to pack
  // Node's fs into the app; the app only ever calls mergeDocument, with the extras built into it.
  function loadMerged(dir) {
    if (typeof module !== "object" || !module || typeof module.require !== "function") throw new Error("loadMerged needs Node; use mergeDocument");
    const fs = module.require("fs"), path = module.require("path");
    const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const extrasPath = path.join(dir, EXTRAS_NAME);
    return mergeDocument(read("real-settlements.json"), fs.existsSync(extrasPath) ? read(EXTRAS_NAME) : null, read("settlement.schema.json"));
  }

  return { EXTRAS_NAME, mergeRecord, mergeDocument, loadMerged };
});
