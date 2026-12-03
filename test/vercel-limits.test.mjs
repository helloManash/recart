// Vercel Hobby allows at most 12 serverless functions per deployment (api/*.js routes + middleware.js).
// A 13th fails the production deploy, so catch it here.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? (f === "_lib" ? [] : walk(join(d, f))) : f.endsWith(".js") ? [join(d, f)] : []));
test("no more than 12 Vercel functions", () => {
  const n = walk("api").length + (existsSync("middleware.js") ? 1 : 0);
  assert.ok(n <= 12, `${n} functions; merge some (Hobby limit is 12)`);
});
