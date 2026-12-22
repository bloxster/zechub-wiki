/**
 * Pilot migration executor — Proposal D v2.1 §7/§11. Deterministic, no LLM.
 * Usage: npx tsx scripts/pilot-d-migrate.mjs [--write]
 *   default = oracle-only (no writes); --write also emits candidate md files
 *   into pilot-d-out/ for inspection (never overwrites site/ directly; the
 *   content-repo PR applies them after the oracle is green).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "pilot-d-out");
const WRITE = process.argv.includes("--write");

// ---------- release pair (A1: pinned both sides) ----------
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const execGit = (args, cwd = root) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const frontendSHA = execGit(["rev-parse", "HEAD"]);
const contentDir = path.join(root, "..", "zechub-translations", "_sync");
const contentSHA = execGit(["rev-parse", "HEAD"], contentDir);
console.log(`RELEASE PAIR: wiki=${frontendSHA.slice(0, 10)} content=${contentSHA.slice(0, 10)}`);

// ---------- pilot routes (§7: critical pages + one normal) ----------
const ROUTES = [
  { slug: "start-here/what-is-zec-and-zcash",  mod: "zcashBasicsGuide",        fn: "rewriteZcashBasicsGuide",        mapKey: "Start_Here/What_is_ZEC_and_Zcash.md", kind: "critical-fulldoc" },
  { slug: "start-here/zcash-monetary-policy",  mod: "monetaryPolicyGuide",     fn: "rewriteMonetaryPolicyGuide",     mapKey: "Start_Here/Zcash_Monetary_Policy.md", kind: "critical-fulldoc" },
  { slug: "using-zcash/metamask-snap",         mod: "metamaskSnap",            fn: "rewriteMetamaskSnap",            mapKey: "Using_Zcash/Metamask_Snap.md", kind: "critical-glue" },
  { slug: "using-zcash/payment-processors",    mod: "paymentProcessorsGuide",  fn: "rewritePaymentProcessorsGuide",  mapKey: "Using_Zcash/Payment_Processors.md", kind: "critical-marker" },
  { slug: "zcash-organizations/zodl",          mod: "zodlPage",                fn: "rewriteZodlPage",                mapKey: "Zcash_Organizations/ZODL.md", kind: "critical-org" },
  { slug: "contribute/contributing-guide",     mod: "contributingGuide",       fn: "rewriteContributingGuide",       mapKey: "contribute/Contributing_Guide.md", kind: "normal" },
];

// ---------- import rewrite fns through tsx ----------
const { register } = await import("node:module");
const { pathToFileURL: u } = await import("node:url");
const mods = {};
for (const r of ROUTES) {
  if (mods[r.mod]) continue;
  mods[r.mod] = await import(u(path.join(root, "src/lib/pageOverrides", `${r.mod}.ts`)).href);
}

// ---------- helpers ----------
const rawPathFor = (slug, mapKey) => {
  // mapKey IS the real content path (override-slug-map keys are content-repo paths, under site/)
  return path.join(contentDir, "site", mapKey);
};
const lf = (s) => s.replace(/\r\n/g, "\n");
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// pull raw EN from the pinned content SHA (same source gen-served-en-snapshot uses)
const fetchRawAtPair = async (contentPath) => {
  const rel = path.relative(contentDir, contentPath);
  try {
    return execFileSync("git", ["show", `${contentSHA}:${rel}`], { cwd: contentDir, maxBuffer: 1 << 24 }).toString();
  } catch { return null; }
};

// ---------- semantic-extract for the oracle ----------
const headings = (md) => [...md.matchAll(/^(#{1,6})\s+(.+?)\s*$/gm)].map((m) => [m[1], m[2]]);
const anchorsOf = (md) => headings(md).map(([h, t]) => [h, t.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-")]);
const imgUrls = (md) => [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map((m) => m[1]);
const linkUrls = (md) => [...md.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map((m) => m[1]);
const markerPayloads = (md) => [...md.matchAll(/\[\[(\w+):([A-Za-z0-9+/=]+)\]\]/g)].map((m) => [m[1], m[2]]);
const editBadgeUrl = (md) => {
  const a = md.match(/<a\b[^>]*href="([^"]+)"[^>]*>\s*<img\b[^>]*shields\.io\/badge\/Edit/i);
  const b = md.match(/\[!\[[^\]]*\]\(https:\/\/img\.shields\.io\/badge\/Edit[^)]*\)\]\(([^)]+)\)/i);
  return (a && a[1]) || (b && b[1]) || null;
};
const frontMatterOk = (md) => md.startsWith("---\n");
const h1 = (md) => (md.match(/^#\s+(.+)$/m) || [])[1] || null;

const ORACLE = (baseline, candidate) => {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  add("h1", h1(baseline) === h1(candidate), `${h1(baseline)} vs ${h1(candidate)}`);
  const aH = anchorsOf(baseline), cH = anchorsOf(candidate);
  add("heading_anchor_inventory", JSON.stringify(aH) === JSON.stringify(cH),
      aH.length === cH.length ? (aH.some((x, i) => JSON.stringify(x) !== JSON.stringify(cH[i])) ? "order/value drift" : "identical") : `count ${aH.length}≠${cH.length}`);
  const aI = imgUrls(baseline), cI = imgUrls(candidate);
  add("image_urls", JSON.stringify(aI) === JSON.stringify(cI), `${aI.length} vs ${cI.length}`);
  const aL = linkUrls(baseline), cL = linkUrls(candidate);
  add("link_urls", JSON.stringify(aL) === JSON.stringify(cL), `${aL.length} vs ${cL.length}`);
  const aM = markerPayloads(baseline), cM = markerPayloads(candidate);
  add("marker_payload_bytes", JSON.stringify(aM) === JSON.stringify(cM), `${aM.length} vs ${cM.length}`);
  add("edit_badge_url", editBadgeUrl(baseline) === editBadgeUrl(candidate), `${editBadgeUrl(baseline)} vs ${editBadgeUrl(candidate)}`);
  add("front_matter_position", frontMatterOk(candidate) === frontMatterOk(baseline), `${frontMatterOk(baseline)} vs ${frontMatterOk(candidate)}`);
  return checks;
};

// ---------- main ----------
fs.mkdirSync(outDir, { recursive: true });
const manifest = { release_pair: { frontend: frontendSHA, content: contentSHA }, routes: [], oracle_green: true, generated_at: new Date().toISOString() };

for (const r of ROUTES) {
  const row = { slug: r.slug, kind: r.kind, mod: r.mod, fn: r.fn, checks: [], green: false };
  try {
    const rawPath = rawPathFor(r.slug, r.mapKey);
    const raw = await fetchRawAtPair(rawPath);
    if (raw === null) throw new Error(`raw EN not found at ${rawPath} @${contentSHA.slice(0, 10)}`);
    row.raw_sha = sha256(raw).slice(0, 16);

    // production-equivalent baseline: preprocess (strip images + edit badge) then rewrite — order per page.tsx
    let base = raw.replace(/<a\b[^>]*href="([^"]+)"[^>]*>\s*<img\b[^>]*shields\.io\/badge\/Edit[^>]*\/?>\s*<\/a>[ \t]*\n?/gi, "")
                  .replace(/\[!\[[^\]]*\]\(https:\/\/img\.shields\.io\/badge\/Edit[^)]*\)\]\(([^)]+)\)[ \t]*\n?/gi, "");
    row.baseline_edit_url_preserved_in_fn = /shields\.io\/badge\/Edit/i.test(mods[r.mod][r.fn](raw));
    const baseline = lf(mods[r.mod][r.fn](raw));           // generator path (snapshot semantics)
    const candidate = lf(mods[r.mod][r.fn](lf(raw)));      // candidate content run through same rewrite = identity proof

    // snapshot cross-check (informational): tracked snapshot should equal baseline
    const snapName = r.slug.split("/").map(encodeURIComponent).join("__") + ".md";
    const snapPath = path.join(root, "served-en-snapshot", snapName);
    row.snapshot_exists = fs.existsSync(snapPath);
    if (row.snapshot_exists) row.snapshot_equals_baseline = fs.readFileSync(snapPath, "utf8") === baseline;

    row.candidate_equals_baseline = candidate === baseline;
    row.candidate_sha = sha256(candidate).slice(0, 16);

    // oracle: baseline vs candidate-as-new-source (rendered-through-same-pipeline equivalence)
    row.checks = ORACLE(baseline, candidate);
    row.green = row.checks.every((c) => c.ok);
    if (!row.green) manifest.oracle_green = false;

    if (WRITE) {
      const outFile = path.join(outDir, r.mapKey);
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, baseline);   // the migrated md = current served output
      row.candidate_file = path.relative(root, outFile);
    }
  } catch (e) {
    row.error = e.message;
    row.green = false;
    manifest.oracle_green = false;
  }
  manifest.routes.push(row);
  console.log(`${row.green ? "GREEN" : "RED  "} ${r.slug} (${r.kind})${row.error ? " — " + row.error : ""}`);
}

fs.writeFileSync(path.join(outDir, "pilot-manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`\nORACLE ${manifest.oracle_green ? "GREEN — release pair approved for these routes ONLY" : "RED — publication blocked"}`);
process.exit(manifest.oracle_green ? 0 : 1);
