// Run after npm run build. Each case gets its own loopback server, temporary
// database and two independent browser profiles. No live keys or checkout.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const cases = [
  { id: "academy", tab: "Course creators", brand: "Crumb Studio", title: "The Bread Club",
    prompt: "Sourdough 101", preview: "Sourdough 101", choice: "Mark lesson complete", edit: "Weekly bake tracker" },
  { id: "agency", tab: "Agencies", brand: "Forma Studio", title: "Brand launch",
    prompt: "client portal", preview: "Client approvals", choice: "Approve artwork", edit: "Delivery checklist" },
  { id: "coaching", tab: "Coaches", brand: "Rally Studio", title: "Coaching calendar",
    prompt: "coaching scheduler", preview: "Choose a time", choice: "9:00 am", edit: "Session prep checklist" },
];
const button = (root, name) => root.getByRole("button", { name, exact: true });
const link = (root, name) => root.getByRole("link", { name, exact: true });

async function startDemo(t) {
  assert.ok(existsSync(".next/BUILD_ID"), "Run npm run build first");
  const dir = mkdtempSync(join(tmpdir(), "showcase-"));
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { PATH: process.env.PATH, HOME: dir, NEXT_TELEMETRY_DISABLED: "1",
      OPEN_OVERSKILL_ORIGIN: origin, OPEN_OVERSKILL_DATA_DIR: join(dir, "db"),
      OVERSKILL_MOCK: "1", OVERSKILL_LIVE_ENABLED: "0" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, "exit");
      server.kill();
      // A keep-alive browser connection must not leave an orphaned test server.
      const timer = setTimeout(()=>server.kill("SIGKILL"), 5000);
      try { await closed; } finally { clearTimeout(timer); }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 120 && server.exitCode === null; i++) {
    const me = await fetch(origin + "/api/customer/me", { redirect: "error" })
      .then(r => r.ok && r.json()).catch(() => null);
    if (me?.demoAvailable && !me.authenticated) return origin;
    await delay(150);
  }
  assert.fail("An isolated local demo server did not become ready");
}

async function snapshot(page, name) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    name + " overflows at " + page.viewportSize().width);
  if (process.env.WHITE_LABEL_SHOTS) {
    await page.screenshot({ path: join(process.env.WHITE_LABEL_SHOTS, name + ".png") });
  }
}

for (const sample of cases) test("showcase to isolated creator and saved app · " + sample.id, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = await startDemo(t);
  const errors = [], writes = [];
  async function profile(width) {
    const context = await browser.newContext({
      viewport: { width, height: 940 }, reducedMotion: "reduce", serviceWorkers: "block",
    });
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) {
        errors.push("Unexpected external request to " + url.origin);
        return route.abort();
      }
      if (req.method() === "POST") writes.push(url.pathname);
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(22000);
    page.on("pageerror", error => errors.push(error.message));
    return page;
  }

  const owner = await profile(1360);
  // Exercise the real copy handler without replacing the developer's clipboard.
  await owner.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async text => { window.copiedExample = text; } },
  }));
  const gallery = owner.locator("#examples");
  const tab = name => gallery.getByRole("tab", { name, exact: true });
  const selected = name => gallery.getByRole("tab", { name, exact: true, selected: true }).waitFor();
  await owner.goto(origin + "/?example=unknown&prompt=unused",{waitUntil:"networkidle"});
  await owner.getByRole("heading", { level: 1, name: /open sourced/i }).waitFor();
  await selected("Course creators");
  assert.equal(await gallery.getByRole("tab").count(), 3);
  await tab("Course creators").press("ArrowRight");
  await selected("Agencies");
  await tab("Agencies").press("ArrowLeft");
  await selected("Course creators");
  await tab(sample.tab).click();
  await selected(sample.tab);
  assert.equal(await gallery.getByRole("tab", { selected: true }).count(), 1);
  await owner.waitForURL(url => url.searchParams.get("example") === sample.id);
  await button(gallery, "Preview your builder name").click();
  const custom = "My <em>brand</em> & company";
  await gallery.getByLabel("Preview your builder name").fill(custom);
  await button(gallery, "Apply").click();
  await gallery.frameLocator("iframe").getByText(custom,{exact:false}).waitFor();
  assert.equal(await gallery.frameLocator("iframe").locator("em").count(),0);
  await button(gallery, "Copy example link").click();
  await owner.waitForFunction(() => !!window.copiedExample);
  const shared = new URL(await owner.evaluate(() => window.copiedExample));
  assert.equal(shared.origin, origin);
  assert.deepEqual([...shared.searchParams], [["example", sample.id]]);
  await owner.goto("about:blank"); // Avoid a same-document hash change when following the copied URL.
  await owner.goto(shared.href,{waitUntil:"networkidle"});
  await selected(sample.tab);
  await snapshot(owner, sample.id + "-home");
  await owner.setViewportSize({ width: 360, height: 810 });
  await button(gallery, "Try this edit").click();
  await gallery.getByText(sample.edit, { exact: true }).first().waitFor();
  assert.equal(await gallery.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  await snapshot(owner, sample.id + "-mobile");

  await link(gallery, "Set up this example").click();
  await owner.waitForURL(origin + "/admin?example=" + sample.id);
  await button(owner, "Explore as Alice").click();
  await button(owner, "Load " + sample.brand).click();
  assert.equal(await owner.getByLabel("Builder name").inputValue(), sample.brand);
  assert.deepEqual(writes, ["/api/customer/demo"], "Choosing a preset must only change a draft");
  await button(owner, "Save changes").click();
  await owner.getByText(/Saved\. Changes/).waitFor();
  await snapshot(owner, sample.id + "-admin");

  const bob = await profile(390);
  await bob.goto(origin + "/workspace");
  await link(bob, sample.brand + " home").waitFor();
  await bob.getByText("Continue as Bob").click();
  await button(bob, "Create demo workspace").click();
  await button(bob, sample.title).click();
  assert.ok((await bob.getByLabel("Describe your new app").inputValue()).includes(sample.prompt));
  await snapshot(bob, sample.id + "-prompt");
  await bob.setViewportSize({ width: 1360, height: 940 });
  await button(bob, "Build app").click();
  const preview = bob.frameLocator('iframe[title="App preview"]');
  await preview.getByRole("heading", { name: sample.preview, exact: true }).waitFor();
  await preview.getByLabel(sample.choice).check();
  const changed = preview.getByRole("heading", { name: sample.edit, exact: true });
  assert.equal(await changed.count(), 0);
  await button(bob, "Try example edit").click();
  assert.ok((await bob.locator("#edit-prompt").inputValue()).toLowerCase().includes(sample.edit.toLowerCase()));
  await button(bob, "Send app changes").click();
  await changed.waitFor();
  const tasks = preview.getByRole("group", { name: sample.edit }).getByRole("checkbox");
  assert.equal(await tasks.count(), 3);
  await tasks.first().check();
  await button(bob, "Publish demo").click();
  await bob.getByText(/Demo publishing complete/).waitFor();
  const url = new URL(await link(bob, "Open demo").getAttribute("href"), origin);
  assert.equal(url.origin, origin);
  assert.match(url.pathname, /^\/api\/workspace\/apps\/[^/]+\/preview$/);
  assert.equal(url.searchParams.get("published"), "1");
  await snapshot(bob, sample.id + "-published");
  const published = await bob.request.get(url.href, { maxRedirects: 0 });
  assert.equal(published.status(), 200);
  assert.ok((await published.text()).includes(sample.edit));
  assert.equal((await owner.request.get(url.href, { maxRedirects: 0 })).status(), 404);

  await button(bob, "Sign out").click();
  await bob.getByText("Continue as Bob").waitFor();
  assert.equal((await bob.request.get(url.href, { maxRedirects: 0 })).status(), 401);
  await bob.getByText("Continue as Bob").click();
  await bob.getByRole("heading", { name: sample.title, exact: true }).click();
  await changed.waitFor();
  assert.equal(new URL(await link(bob, "Open demo").getAttribute("href"), origin).href, url.href);
  assert.equal(writes.filter(path => path === "/api/workspace/generate").length, 2);
  assert.equal(writes.filter(path => path.endsWith("/deploy")).length, 1);
  assert.equal(writes.includes("/api/workspace/purchases"), false);
  assert.deepEqual(errors, []);
});
