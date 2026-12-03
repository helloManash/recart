// Deploys web/ (static) and api/ (functions) to the Vercel project "recart" through the Vercel REST API (no Vercel CLI needed).
// Usage: VERCEL_TOKEN=... node scripts/vercel-deploy.mjs   (run from the repo root)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
const T = process.env.VERCEL_TOKEN, ROOT = process.cwd();
if (!T) { console.log("VERCEL_TOKEN is not set"); process.exit(1); }
const H = { authorization: `Bearer ${T}` };
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = [];
for (const p of walk(join(ROOT, "web"))) files.push({ file: relative(join(ROOT, "web"), p), data: readFileSync(p) });
// Serverless functions (api/*.js; files under api/_lib are helpers, not routes) and package.json for "type": "module".
for (const p of walk(join(ROOT, "api"))) files.push({ file: relative(ROOT, p), data: readFileSync(p) });
files.push({ file: "middleware.js", data: readFileSync(join(ROOT, "middleware.js")) }); // sign-in gate for every page and API
files.push({ file: "package.json", data: readFileSync(join(ROOT, "package.json")) });
const vj = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
delete vj.outputDirectory; delete vj.buildCommand; delete vj.installCommand; delete vj.framework;
files.push({ file: "vercel.json", data: Buffer.from(JSON.stringify(vj, null, 2)) });
const list = [];
for (const f of files) {
  const sha = createHash("sha1").update(f.data).digest("hex");
  const r = await fetch("https://api.vercel.com/v2/files", { method: "POST", headers: { ...H, "content-type": "application/octet-stream", "x-vercel-digest": sha, "content-length": String(f.data.length) }, body: f.data });
  if (!r.ok) { console.log("upload fail", f.file, r.status, (await r.text()).slice(0, 200)); process.exit(1); }
  list.push({ file: f.file, sha, size: f.data.length });
}
console.log("uploaded", list.length, "files");
const r = await fetch("https://api.vercel.com/v13/deployments?skipAutoDetectionConfirmation=1", { method: "POST", headers: { ...H, "content-type": "application/json" },
  body: JSON.stringify({ name: "recart", files: list, ...(process.env.VERCEL_TARGET === "preview" ? {} : { target: "production" }), projectSettings: { framework: null, buildCommand: null, installCommand: null, outputDirectory: null } }) });
const d = await r.json();
if (!r.ok) { console.log("deploy fail", r.status, JSON.stringify(d).slice(0, 400)); process.exit(1); }
console.log("deployment", d.id, d.readyState, "https://" + d.url);
for (let i = 0; i < 40; i++) {
  await new Promise((s) => setTimeout(s, 3000));
  const s = await (await fetch(`https://api.vercel.com/v13/deployments/${d.id}`, { headers: H })).json();
  if (["READY", "ERROR", "CANCELED"].includes(s.readyState)) { console.log("state", s.readyState, "aliases:", (s.alias || []).join(", ")); if (s.readyState !== "READY") process.exit(1); break; }
}
