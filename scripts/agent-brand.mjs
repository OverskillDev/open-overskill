#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { get } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { brandInputHint, demoPalette, planBrand, prepareBrand } from "./agency-brand.mjs";

const labels = {
  name: "Builder name", mark: "Initials", assistant: "Assistant name",
  welcome: "Sign-in headline", customColor: "Brand hex color",
  support: "Support email", instructions: "Design instructions",
  appLimit: "Saved apps", dailyLimit: "Builds per day",
};

function options(args) {
  let apply = false, website = false, port;
  for (let i = 0; i < args.length; i++) {
    if (!apply && args[i] === "--apply") apply = true;
    else if (!website && args[i] === "--workflow" && args[i+1] === "website") { website = true; i++; }
    else if (!port && args[i] === "--port" && /^[1-9]\d{0,4}$/.test(args[i+1]) && Number(args[i+1]) <= 65535) port = args[++i];
    else throw new Error();
  }
  return { apply, website, origin: new URL("http://127.0.0.1:" + (port || "3577")).origin };
}

async function readInput(exporting = false) {
  if (process.stdin.isTTY) throw new Error();
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 12_000) throw new Error();
    chunks.push(chunk);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const input = JSON.parse(text);
  // The export accepts one flat object. As in Admin's importer, a colon
  // outside a string must correspond to one distinct field after parsing.
  if (exporting && (!input || typeof input !== "object" || Array.isArray(input) ||
      text.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1 !== Object.keys(input).length)) throw new Error();
  return input;
}

// A direct, bounded loopback GET. No environment files, user-supplied URLs,
// redirects, proxy settings, or browser session in the planning step.
async function requireDemo(origin, website) {
  const path = website ? "/api/agent/setup?workflow=website" : "/api/agent/setup";
  const response = await new Promise((resolve, reject) => {
    get(origin + path, { agent: false, signal: AbortSignal.timeout(30_000) }, resolve).on("error", reject);
  });
  let text = "";
  for await (const chunk of response.setEncoding("utf8")) {
    text += chunk;
    if (text.length > 32_768) throw new Error();
  }
  const data = JSON.parse(text);
  if (response.statusCode !== 200 || data?.mode !== "demo" || data.liveActions !== false) throw new Error();
  // Older starters ignore the query and return the sample tour. Never treat
  // that successful HTTP response as permission to continue a website review.
  if (website) {
    if (data.version !== 2 || data.workflow !== "website" ||
        !isDeepStrictEqual(data.pages, { admin: "/admin", workspace: "/workspace", help: "/help" }) ||
        !isDeepStrictEqual(data.steps, ["preview_brand", "save_in_demo_if_requested", "download_brand",
          "import_quiz", "verify_every_answer", "stop_at_unassigned_draft"]) ||
        !isDeepStrictEqual(data.stop, { quiz: "unsaved", audience: "none", publish: false })) throw new Error();
  } else if (data.version !== 1 || Object.hasOwn(data, "workflow")) throw new Error();
}

// Settings, templates and access share a revision. Conservatively preserve
// the entire installation after ANY previous change, even if a logo is absent.
export function brandAction(report, settings) {
  if (report?.plan !== "demo" || report.status !== "active" || typeof report.settings?.name !== "string" ||
      !Number.isSafeInteger(report.revision) || report.revision < 0) throw new Error();
  if (Object.keys(labels).every(key => report.settings[key] === settings[key])) return "unchanged";
  return report.revision || report.settings.logo ? "preserve" : "save";
}

async function applyBrand(origin, settings, website) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ args: ["--no-proxy-server"] });
  try {
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    let login = false, save = false;
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || url.username || url.password) return route.abort();
      const path = url.pathname + url.search;
      let body;
      if (request.method() === "POST") {
        try { body = request.postDataJSON(); } catch { return route.abort(); }
      }
      if (request.method() === "GET") {
        if (!["/admin", "/api/customer/me", "/api/operator?page=0"].includes(path) &&
            !url.pathname.startsWith("/_next/static/")) return route.abort();
      } else if (request.method() === "POST" && login && path === "/api/customer/demo" &&
          isDeepStrictEqual(body, { persona: "alice" })) {
        login = false;
      } else if (request.method() === "POST" && save && path === "/api/operator?page=0" &&
          isDeepStrictEqual(body, { action: "settings", revision: 0, settings: { ...settings, color: demoPalette } })) {
        save = false;
      } else return route.abort();
      // Playwright does not route subsequent hops in a redirect chain.
      const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      if (!response || (response.status() >= 300 && response.status() < 400)) return route.abort();
      await route.fulfill({ response });
    });
    const page = await context.newPage();
    const operator = method => page.waitForResponse(r =>
      r.url() === origin + "/api/operator?page=0" && r.request().method() === method);
    const button = name => page.getByRole("button", { name, exact: true });
    const [identity] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + "/api/customer/me"), page.goto(origin + "/admin"),
    ]);
    const me = await identity.json();
    if (!identity.ok() || me.mode !== "demo" || me.demoAvailable !== true || me.authenticated !== false) throw new Error();
    login = true;
    const [initial] = await Promise.all([operator("GET"), button("Explore as Alice").click()]);
    if (!initial.ok()) throw new Error();
    const action = brandAction(await initial.json(), settings);
    if (action !== "save") return action;
    await button(demoPalette).click();
    for (const [key, label] of Object.entries(labels)) {
      await page.getByLabel(label, { exact: true }).fill(String(settings[key]));
    }
    await requireDemo(origin, website);
    save = true;
    const [saved] = await Promise.all([operator("POST"), button("Save changes").click()]);
    if (!saved.ok()) throw new Error();
    await page.getByText("Saved. Changes apply to new requests.", { exact: true }).waitFor();
    const [reopened] = await Promise.all([operator("GET"), page.reload()]);
    if (!reopened.ok() || brandAction(await reopened.json(), settings) !== "unchanged") throw new Error();
    return "saved";
  } finally {
    await browser.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const exporting = args.includes("--export");
  let error = "Pass JSON on stdin. Options are --apply, --port PORT and --workflow website.";
  try {
    if (exporting) {
      error = "Use --export by itself to prepare a brand file.";
      if (args.length !== 1) throw new Error();
      error = "For brand export, provide name and only optional mark, assistant, welcome and customColor once each.";
      process.stdout.write(prepareBrand(await readInput(true)));
      return;
    }
    const { apply, origin, website } = options(args);
    error = "Supply a JSON object with public builder settings only. See SETUP_WITH_AN_AGENT.md.";
    const input = await readInput();
    const settings = planBrand(input);
    if (website) {
      error = "Pass only the public builder name from the website brand object.";
      if (!Object.hasOwn(input, "name") || Object.keys(input).length !== 1) throw new Error();
    }
    error = website ? "Cannot confirm website review. Check the port and matching starter guide. Stop before the sample tour." :
      "Cannot confirm the local demo. Check the port and run npm run doctor -- --customer.";
    await requireDemo(origin, website);
    const links = { admin: origin + "/admin", workspace: origin + "/workspace", help: origin + "/help" };
    error = "Could not confirm the brand. Check Playwright Chromium and inspect Admin before retrying.";
    const status = apply ? await applyBrand(origin, settings, website) : "planned";
    const keys = Object.keys(labels);
    const defaults = keys.filter(key => !Object.hasOwn(input, key));
    console.log(JSON.stringify({
      status, mode: "demo", links,
      supplied: keys.filter(k => Object.hasOwn(input, k)),
      defaults,
      // Only omitted demo fields may appear with values. Never echo user text.
      ...(!apply && { defaultValues: Object.fromEntries(defaults.map(key => [key, settings[key]])) }),
      ...(status === "preserve" && { error: "This installation has prior changes. Review the brand in Admin." }),
    }));
    if (status === "preserve") process.exitCode = 1;
  } catch (cause) {
    // Never print raw Playwright, schema or network errors. They may contain
    // form values, response bodies, request headers or local file paths.
    const message = brandInputHint(cause) ?? error;
    if (exporting) console.error(message);
    else console.log(JSON.stringify({ status: "error", error: message }));
    process.exitCode = 1;
  }
}

// Node may resolve a linked script to a different path than argv[1].
// Early Node 24 releases still need the path comparison.
const isMain = import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href);
if (isMain) await main();
