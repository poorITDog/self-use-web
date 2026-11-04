// GitHub gist sync: connect, auto-sync on boot, restore on a second device.
// api.github.com is mocked with request interception — no network needed.
import { createRequire } from "module";
import { spawnSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
try {
  createRequire(import.meta.url).resolve("puppeteer-core");
} catch {
  const r = spawnSync("npm", ["install", "--no-save", "puppeteer-core@24"], { cwd: root, stdio: "inherit" });
  if (r.status !== 0) process.exit(1);
}
const puppeteer = (await import("puppeteer-core")).default;

const TOKEN = "ghp_testtoken123";
let gist = null; // { id, content, updated_at }
const calls = [];

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/local/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox"]
});

let failed = 0;
function check(cond, name) {
  console.log((cond ? "✓ " : "✗ ") + name);
  if (!cond) failed++;
}

async function newDevice() {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.hostname !== "api.github.com") {
      if (url.hostname === "127.0.0.1") return req.continue();
      return req.abort();
    }
    const auth = req.headers()["authorization"] || "";
    calls.push(req.method() + " " + url.pathname);
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" };
    if (req.method() === "OPTIONS") return req.respond({ status: 204, headers: cors });
    if (auth !== "Bearer " + TOKEN) return req.respond({ status: 401, headers: cors, body: "{}" });
    const json = (obj, status = 200) => req.respond({ status, headers: cors, contentType: "application/json", body: JSON.stringify(obj) });
    const view = () => ({ id: gist.id, updated_at: gist.updated_at, files: { "solara-v1.json": { content: gist.content, truncated: false } } });
    if (url.pathname === "/user") return json({ login: "pooritdog" });
    if (url.pathname === "/gists" && req.method() === "GET") return json(gist ? [view()] : []);
    if (url.pathname === "/gists" && req.method() === "POST") {
      const body = JSON.parse(req.postData());
      gist = { id: "g1", content: body.files["solara-v1.json"].content, updated_at: new Date().toISOString() };
      return json(view(), 201);
    }
    if (url.pathname === "/gists/g1" && req.method() === "PATCH") {
      const body = JSON.parse(req.postData());
      gist.content = body.files["solara-v1.json"].content;
      gist.updated_at = new Date(Date.now() + 1000).toISOString();
      return json(view());
    }
    if (url.pathname === "/gists/g1") return gist ? json(view()) : json({}, 404);
    return json({}, 404);
  });
  await page.goto("http://127.0.0.1:8765/index.html", { waitUntil: "domcontentloaded" });
  return { ctx, page };
}

// Device A: add a habit, connect GitHub.
const a = await newDevice();
await a.page.evaluate(() => {
  const s = { settings: { theme: "sunshine" }, habits: [{ id: "h1", name: "晨跑", type: "yesno", target: 1, group: "早上", frequency: [0,1,2,3,4,5,6], color: "#E8902A", updatedAt: Date.now(), createdAt: Date.now() }], syncUpdatedAt: Date.now() };
  localStorage.setItem("solara-v1", JSON.stringify(s));
});
await a.page.reload({ waitUntil: "domcontentloaded" });
await a.page.evaluate(() => document.querySelector('[data-nav="settings"]').click());
await a.page.evaluate(() => document.querySelector('[data-settings="sync"]').click());
await a.page.waitForSelector("#ghToken");
check(!!(await a.page.$('a[href*="github.com/settings/tokens/new?scopes=gist"]')), "setup links to token page with gist scope");
await a.page.type("#ghToken", TOKEN);
await a.page.evaluate(() => document.querySelector('[data-sync="gh-connect"]').click());
await a.page.waitForFunction(() => !!document.querySelector('[data-sync="gh-disconnect"]'), { timeout: 8000 });
check(!!gist, "connect creates a gist");
check(gist && JSON.parse(gist.content).habits.some((h) => h.name === "晨跑"), "gist holds local habits");
check(gist && !gist.content.includes(TOKEN), "token is never uploaded");

// Reload A: boots and syncs silently (no prompts, no UI needed).
calls.length = 0;
await a.page.reload({ waitUntil: "domcontentloaded" });
await new Promise((r) => setTimeout(r, 1500));
check(calls.some((c) => c === "GET /gists/g1"), "boot auto-syncs with stored token");

// Device B: fresh install, paste the same token → data restored.
const b = await newDevice();
await b.page.evaluate(() => document.querySelector('[data-nav="settings"]').click());
await b.page.evaluate(() => document.querySelector('[data-settings="sync"]').click());
await b.page.waitForSelector("#ghToken");
await b.page.type("#ghToken", TOKEN);
await b.page.evaluate(() => document.querySelector('[data-sync="gh-connect"]').click());
await b.page.waitForFunction(() => {
  const s = JSON.parse(localStorage.getItem("solara-v1") || "{}");
  return (s.habits || []).some((h) => h.name === "晨跑");
}, { timeout: 8000 }).then(() => check(true, "second device restores data")).catch(() => check(false, "second device restores data"));

// Edit on B pushes to gist.
await b.page.evaluate(() => document.querySelector('[data-nav="habits"]').click());
await b.page.waitForSelector(".habit-checkin-row [data-toggle]");
await b.page.evaluate(() => document.querySelector(".habit-checkin-row [data-toggle]").click());
await new Promise((r) => setTimeout(r, 3500));
check(JSON.parse(gist.content).checkins.length === 1, "edit on second device pushes check-in");

// Bad token is rejected and not stored.
const c = await newDevice();
await c.page.evaluate(() => document.querySelector('[data-nav="settings"]').click());
await c.page.evaluate(() => document.querySelector('[data-settings="sync"]').click());
await c.page.waitForSelector("#ghToken");
await c.page.type("#ghToken", "ghp_wrong");
await c.page.evaluate(() => document.querySelector('[data-sync="gh-connect"]').click());
await new Promise((r) => setTimeout(r, 1000));
check(await c.page.evaluate(() => !localStorage.getItem("solara-github")), "invalid token not stored");

await browser.close();
console.log(failed ? `\n${failed} failed` : "\nAll GitHub sync checks passed.");
process.exit(failed ? 1 : 0);
