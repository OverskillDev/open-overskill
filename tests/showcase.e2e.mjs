// Run after npm run build. Each case gets its own loopback server, temporary
// database and two independent browser profiles. No live keys or checkout.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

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

async function startStarter(t, mode = "demo") {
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
      OVERSKILL_MOCK: mode === "demo" ? "1" : "0", OVERSKILL_LIVE_ENABLED: "0" },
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
    if (me?.mode === mode && me.demoAvailable === (mode === "demo") && !me.authenticated) return origin;
    await delay(150);
  }
  assert.fail("An isolated starter server did not become ready in " + mode + " mode");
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
  const origin = await startStarter(t);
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
  await owner.getByRole("heading", { level: 1, name: /Your agency’s own/i }).waitFor();
  await gallery.locator("summary").click();
  await selected("Agencies");
  assert.equal(await link(owner.getByRole("navigation", {name: "Main navigation"}), "White label").getAttribute("href"), "/white-label");
  assert.equal(await owner.locator("#setup pre").innerText(), "npm ci --include=dev\nnpm run setup\nnpm run doctor -- --customer");
  assert.equal(await owner.locator("footer form").count(), 0);
  assert.equal(await gallery.getByRole("tab").count(), 3);
  await tab("Agencies").press("ArrowRight");
  await selected("Course creators");
  await tab("Course creators").press("ArrowLeft");
  await selected("Agencies");
  await tab(sample.tab).click();
  await selected(sample.tab);
  assert.equal(await gallery.getByRole("tab", { selected: true }).count(), 1);
  await owner.waitForURL(url => url.searchParams.get("example") === sample.id);
  await button(gallery, "Preview your builder name").click();
  const custom = "My <em>brand</em> & company";
  await gallery.getByLabel("Preview your builder name").fill(custom);
  await button(gallery, "Apply").click();
  await gallery.frameLocator("iframe").getByText(custom,{exact:false}).waitFor();
  assert.equal(await gallery.frameLocator("iframe").locator("header b span").innerText(),"MC");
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
  const studio = sample.id === "agency" ? "Juniper Studio" : sample.brand;
  if (sample.id === "agency") {
    await owner.getByLabel("Builder name").fill(studio);
    await owner.getByLabel("Initials",{exact:true}).fill("JNS");
  }
  assert.deepEqual(writes, ["/api/customer/demo"], "Choosing a preset must only change a draft");
  await button(owner, "Save changes").click();
  await owner.getByText(/Saved\. Changes/).waitFor();
  await snapshot(owner, sample.id + "-admin");

  const bob = await profile(390);
  await bob.goto(origin + "/workspace");
  await link(bob, studio + " home").waitFor();
  await bob.getByText("Continue as Bob").click();
  await button(bob, "Create demo workspace").click();
  await button(bob, sample.title).click();
  assert.ok((await bob.getByLabel("Describe your new app").inputValue()).includes(sample.prompt));
  await snapshot(bob, sample.id + "-prompt");
  await bob.setViewportSize({ width: 1360, height: 940 });
  await button(bob, "Build app").click();
  const preview = bob.frameLocator('iframe[title="App preview"]');
  await preview.getByRole("heading", { name: sample.preview, exact: true }).waitFor();
  await preview.locator("header b").filter({hasText:studio}).waitFor();
  if(sample.id==="agency") assert.equal(await preview.locator("header b span").innerText(),"JNS");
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
  const html = await published.text();
  for(const label of [sample.edit,studio,"Powered by Overskill"]) assert.ok(html.includes(label),label);
  assert.equal((await owner.request.get(url.href, { maxRedirects: 0 })).status(), 404);

  await button(bob, "Sign out").click();
  await bob.getByText("Continue as Bob").waitFor();
  assert.equal((await bob.request.get(url.href, { maxRedirects: 0 })).status(), 401);
  await bob.getByText("Continue as Bob").click();
  await bob.getByRole("heading", { name: sample.title, exact: true }).click();
  await changed.waitFor();
  assert.ok((await preview.locator("header b").innerText()).includes(studio));
  assert.equal(new URL(await link(bob, "Open demo").getAttribute("href"), origin).href, url.href);
  assert.equal(writes.filter(path => path === "/api/workspace/generate").length, 2);
  assert.equal(writes.filter(path => path.endsWith("/deploy")).length, 1);
  assert.equal(writes.includes("/api/workspace/purchases"), false);
  assert.deepEqual(errors, []);
});

for (const filesOnly of [true, false]) test(filesOnly
  ? "an owner imports both agent handoff files and checks each answer with no audience"
  : "an owner opens the working demo in a fresh browser with their saved brand and reimports the unsaved quiz", async t => {
  const brand = { name: "Harbor Studio", mark: "HS", assistant: "Scout",
    welcome: "Which campaign would you like to launch this week?", customColor: "#106b56" };
  const quiz = {
    title: "First class", headline: "Find your workout", question: "What would you like to try?",
    choices: [
      { label: "Strength", result: "Try a beginner weights class." },
      { label: "Balance", result: "Join our morning yoga class." },
    ],
    cta: "See class times",
  };
  const report = JSON.parse(execFileSync(process.execPath, ["scripts/agent-handoff.mjs"], {
    input: JSON.stringify(filesOnly ? { workflow: "files-only", brand, quiz } : { brand, quiz }), env: {}, timeout: 15000,
  }));
  assert.equal(report.stop, filesOnly ? "before_setup" : "at_unassigned_draft");

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = await startStarter(t);
  if (!filesOnly) {
    const plan = apply => JSON.parse(execFileSync(process.execPath, ["scripts/agent-brand.mjs",
      "--workflow", "website", "--port", new URL(origin).port, ...(apply ? ["--apply"] : [])], {
      input: JSON.stringify(brand), env: { PATH: process.env.PATH, HOME: process.env.HOME,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }, timeout: 45000,
    }));
    assert.equal(plan(false).status, "planned");
    assert.equal(plan(true).status, "saved");
  }
  const owner = await browser.newPage();
  await owner.goto(origin + "/admin");
  await button(owner, "Explore as Alice").click();
  await owner.locator("summary").filter({ hasText: "Move a brand between builders" }).click();
  const changes = [];
  owner.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/operator") changes.push(req.postDataJSON().action);
  });
  const file = (name, data) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
  const quizFile = file("campaign.quiz.json", report.files.quiz);
  if (filesOnly) {
    const [picker] = await Promise.all([owner.waitForEvent("filechooser"), button(owner, "Import both files").click()]);
    await picker.setFiles([file("builder-brand.json", report.files.brand), quizFile]);
    const preview = owner.getByRole("region", { name: "Review brand", exact: true });
    await button(preview, "Use in preview").click();
  }
  for(const [key,label] of Object.entries({name:"Builder name",mark:"Initials",assistant:"Assistant name",
      welcome:"Sign-in headline",customColor:"Brand hex color"})) {
    assert.equal(await owner.getByLabel(label, { exact:true }).inputValue(),brand[key]);
  }
  assert.deepEqual(changes, []);
  if (filesOnly) {
    await button(owner, "Save changes").click();
    await button(owner, "Review quiz").click();
  } else {
    const [download] = await Promise.all([owner.waitForEvent("download"), button(owner,"Download brand").click()]);
    assert.deepEqual(JSON.parse(readFileSync(await download.path())),report.files.brand);
    await button(owner,"Templates").click();
    const [picker] = await Promise.all([owner.waitForEvent("filechooser"), button(owner,"Import quiz").click()]);
    await picker.setFiles(quizFile);
  }
  await owner.getByRole("heading", { name: "Review imported quiz" }).waitFor();
  assert.equal(await owner.getByLabel("Question", { exact: true }).inputValue(), quiz.question);
  const visitor = owner.getByRole("complementary", { name: "Visitor preview" });
  for (const choice of quiz.choices) {
    await button(visitor, choice.label).click();
    await visitor.getByText(choice.result, { exact: true }).waitFor();
    await visitor.getByText(quiz.cta, { exact: true }).waitFor();
  }
  for (const name of ["All active creators", "Selected creators"]) {
    assert.equal(await owner.getByLabel(name, { exact: true }).isChecked(), false);
  }
  assert.deepEqual(changes, filesOnly ? ["settings"] : []);
});

test("agency shares a qualifier with two creators, updates access, withdraws and preserves independent copies", async t => {
  const origin = await startStarter(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [], posts = [];
  async function profile(width) {
    const page = await browser.newPage({ viewport:{ width, height:940 }, serviceWorkers:"block", reducedMotion:"reduce" });
    page.setDefaultTimeout(18000);
    page.on("pageerror", ex => errors.push(ex.message));
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) { errors.push("External request to " + url.origin); return route.abort(); }
      if (req.method() === "POST") posts.push(url.pathname);
      return route.continue();
    });
    return page;
  }
  const owner = await profile(1360);
  await owner.goto(origin + "/admin?example=agency");
  await button(owner, "Explore as Alice").click();
  await button(owner, "Load Forma Studio").click();
  await button(owner, "Save changes").click();
  await owner.getByText(/Saved\. Changes/).waitFor();
  await button(owner, "Templates").click();
  await button(owner, "New template").click();
  const title = "Growth strategy quiz";
  await owner.getByLabel("Template name").fill(title);
  await owner.getByLabel("Headline", { exact:true }).fill("Find your growth strategy");
  await button(owner,"Get more leads").click();
  await snapshot(owner,"library-editor");
  await button(owner,"Publish template").click();
  await button(owner,"Edit " + title).waitFor();
  await snapshot(owner,"library-published");
  async function personalize(page, business, destination) {
    await button(page, "Use " + title).click();
    const modal = page.getByRole("dialog");
    await modal.getByLabel("Business name").fill(business);
    await modal.getByLabel("Question", {exact:true}).fill("Which service suits " + business + "?");
    await modal.getByLabel("Booking or funnel URL").fill(destination);
    await button(modal, "Book more calls").click();
    return modal;
  }
  async function client(persona, width, business, destination, accent) {
    const page = await profile(width);
    await page.goto(origin + "/workspace");
    await page.getByText("Continue as " + persona).click();
    await button(page, "Create demo workspace").click();
    const modal = await personalize(page, business, destination);
    await modal.getByText(accent,{exact:true}).click();
    await snapshot(page, "library-personalize-" + persona);
    assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth+1));
    await button(modal, "Build from template").click();
    await modal.waitFor({state:"hidden"});
    const preview = page.frameLocator('iframe[title="App preview"]');
    await preview.getByText(business, {exact:true}).waitFor();
    await preview.getByText("Which service suits " + business + "?",{exact:true}).waitFor();
    await preview.getByRole("radio",{name:"Book more calls"}).check();
    await preview.getByText(/Give interested visitors/).waitFor();
    await preview.locator("summary").click();
    await preview.getByText(destination, {exact:true}).waitFor();
    await preview.getByText(destination, {exact:true}).scrollIntoViewIfNeeded();
    await snapshot(page,"library-preview-" + persona);
    await button(page,"Publish demo").click();
    await page.getByText(/Demo publishing complete/).waitFor();
    const href = new URL(await link(page,"Open demo").getAttribute("href"), origin);
    assert.equal(href.origin,origin);
    return { page, href:href.href };
  }
  const [bob, cara] = await Promise.all([
    client("Bob",1360,"Northwind Design","https://book.example.com/northwind","Lagoon"),
    client("Cara",390,"Alpine Studio","https://funnel.example.com/alpine","Peach"),
  ]);
  assert.notEqual(bob.href, cara.href);
  for (const [page,url] of [[owner,bob.href],[bob.page,cara.href],[cara.page,bob.href]]) {
    assert.equal((await page.request.get(url)).status(),404);
  }
  // Leave a third draft open. Changing the audience must invalidate it even
  // though both clients can continue using their existing apps.
  await button(bob.page,"New app").click();
  const stale = await personalize(bob.page,"Old draft","https://book.example.com/old");
  await button(owner,"Edit " + title).click();
  await owner.getByLabel("Headline", {exact:true}).fill("A new strategy");
  await owner.getByLabel("Selected creators").check();
  await owner.getByLabel(/Cara Demo/).check();
  await button(owner,"Publish version 2").click();
  await owner.getByText(/Version 2 published/).waitFor();
  await button(stale,"Build from template").click();
  await stale.getByText(/no longer available/).waitFor();
  await button(stale,"Refresh workspace").click();
  await stale.waitFor({state:"hidden"});
  const bobTitle = "Northwind Design · " + title;
  await bob.page.getByRole("heading",{name:bobTitle}).waitFor();
  assert.equal(await button(bob.page,"Use " + title).count(),0);
  await cara.page.getByRole("navigation",{name:"Workspace"}).getByRole("button",{name:/^Your apps/}).click();
  await button(cara.page,"Refresh templates").click();
  await button(cara.page,"Use " + title).waitFor();
  await cara.page.getByText("A new strategy",{exact:true}).waitFor();
  owner.once("dialog",d=>d.accept());
  await button(owner,"Withdraw " + title).click();
  await owner.getByText(/Template withdrawn/).waitFor();
  await button(cara.page,"Refresh templates").click();
  await cara.page.getByText(/No templates are shared/).waitFor();
  assert.equal(await button(cara.page,"Use " + title).count(),0);
  await cara.page.getByRole("heading",{name:"Alpine Studio · " + title}).waitFor();
  await bob.page.getByRole("heading",{name:bobTitle}).click();
  await button(bob.page,"Edit campaign").click();
  await bob.page.getByLabel("Booking or funnel URL").fill("https://book.example.com/revised");
  await button(bob.page,"Apply changes").click();
  await bob.page.getByRole("dialog").waitFor({state:"hidden"});
  await button(bob.page,"Publish demo").click();
  await bob.page.getByText(/Demo publishing complete/).waitFor();
  const hostname = "quiz.northwind.test";
  const domains = bob.page.getByRole("dialog",{name:"Custom domains"});
  await button(bob.page,"Custom domains").click();
  await domains.getByText(/Demo only.*fictional \.test domain/).waitFor();
  await domains.getByLabel("Domain name").fill(hostname);
  assert.ok(await button(domains,"Connect domain").isDisabled());
  await domains.getByLabel("I manage this domain").check();
  await button(domains,"Connect domain").click();
  await domains.getByText("routing.demo.test",{exact:true}).waitFor();
  await snapshot(bob.page,"library-domain-dns");
  await button(domains,"Simulate verification").click();
  await domains.getByText("Verified",{exact:true}).waitFor();
  await domains.getByText("Active",{exact:true}).waitFor();
  assert.equal(await button(domains,"Add another").count(),0);
  assert.equal(await link(domains,"Visit site").count(),0);
  await snapshot(bob.page,"library-domain-verified");
  await button(domains,"Close domains").click();
  await button(bob.page,"Sign out").click();
  await bob.page.getByText("Continue as Bob").waitFor();
  assert.equal((await bob.page.request.get(bob.href)).status(),401);
  await bob.page.getByText("Continue as Bob").click();
  await bob.page.getByRole("heading",{name:bobTitle}).click();
  await button(bob.page,"Custom domains").click();
  await domains.getByRole("heading",{name:hostname}).waitFor();
  await domains.getByText("Active",{exact:true}).waitFor();
  assert.equal(await link(domains,"Visit site").count(),0);
  await button(domains,"Remove domain").click();
  const confirmation = domains.getByLabel("Type the domain to confirm");
  await confirmation.fill("other.northwind.test");
  assert.ok(await button(domains,"Confirm removal").isDisabled());
  await confirmation.fill(hostname);
  await button(domains,"Confirm removal").click();
  await domains.getByLabel("Domain name").waitFor();
  await button(domains,"Close domains").click();
  assert.equal(posts.filter(path=>path.endsWith("/domains")).length,3);
  const html = async client => (await client.page.request.get(client.href)).text();
  assert.match(await html(bob), /Find your growth strategy[^]*book\.example\.com\/revised/);
  assert.match(await html(cara), /Find your growth strategy[^]*funnel\.example\.com\/alpine/);
  assert.doesNotMatch(await html(cara), /Northwind|revised|A new strategy/);
  assert.equal(posts.filter(path=>path==="/api/workspace/generate").length,4);
  assert.equal(posts.includes("/api/workspace/purchases"),false);
  assert.deepEqual(errors,[]);
});

// Open the downloaded HTML in a fresh browser profile without scripts or network.
async function playOfflineQuiz(browser, path, viewport, headline, cta) {
  const url = pathToFileURL(path).href;
  const offline = await browser.newContext({ viewport, offline:true, javaScriptEnabled:false, serviceWorkers:"block" });
  const unexpected = [];
  offline.on("request", request => {
    if (request.url() !== url) unexpected.push(request.url());
  });
  try {
    const quiz = await offline.newPage();
    quiz.setDefaultTimeout(8000);
    await quiz.goto(url);
    await quiz.getByRole("heading",{name:headline, exact:true}).waitFor();
    assert.match(await quiz.locator("header").innerText(), /Peak Athletics/);
    assert.match(await quiz.locator("footer").innerText(), /Private sample studio/);
    assert.equal(await quiz.locator("a,form,script,iframe,[src],[href]").count(),0);
    await quiz.getByText("I’d like a group class",{exact:true}).click();
    await quiz.getByText("Try a beginner class. Ask the coach which session fits your schedule.",{exact:true}).waitFor();
    const answer = quiz.locator('details[name="answer"][open]');
    await answer.getByText(cta,{exact:true}).click();
    await answer.getByText("Tuesday at 10 am",{exact:true}).click();
    assert.equal(await answer.locator('details[name="time"][open] p').innerText(),"Sample only. Nothing was booked or sent.");
  } finally {
    await offline.close();
  }
  assert.deepEqual(unexpected,[]);
}

function checkInstalledCopy(text) {
  assert.doesNotMatch(text,/Quiz import is still in testing|can’t import (?:your quiz|this (?:file|quiz)) yet|test build|template sharing .*still in testing/i);
  assert.match(text,/The version on GitHub may differ/);
  assert.match(text,/In Admin, you can share templates with selected clients/);
}

test("installed agency can keep one playable quiz for Admin and offers JSON for older installations", async t => {
  // No hosted identity, checkout or API access. Only the UI mode changes.
  const origin = await startStarter(t, "live");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block"});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>{
    const req=route.request();
    if (new URL(req.url()).origin===origin && req.method()==="GET") return route.continue();
    errors.push("Unexpected request");
    return route.abort();
  });
  await page.goto(origin+"/?example=agency#agency",{waitUntil:"networkidle"});
  const text = await page.locator("main").textContent();
  checkInstalledCopy(text);
  assert.doesNotMatch(text,/Explore as Alice|Continue as Bob|git clone|import that same file|Run the artwork approval demo/i);
  const agency = page.locator("#agency");
  assert.match(await agency.innerText(),/This installation lets an administrator turn a downloaded quiz into a template/);
  assert.match(await agency.locator("#quiz-transfer").innerText(),/Templates → Import quiz.*select that same file/);
  assert.equal(await link(agency,"Open agency admin").getAttribute("href"),"/admin");
  assert.ok(await page.locator("#access").getByText("Paid pilot · Not open yet",{exact:true}).isVisible());
  assert.equal(await link(agency,"Open agency admin").getAttribute("target"),"_blank");
  await snapshot(page,"agency-import-setup-390");
  await agency.getByText("Edit this client’s quiz",{exact:true}).click();
  await agency.getByLabel("Quiz headline",{exact:true}).fill("Find your first class");
  await agency.getByLabel("Quiz question",{exact:true}).fill("What would you like to learn?");
  await agency.getByText("Edit answers and results",{exact:true}).click();
  await agency.getByLabel("Answer 1",{exact:true}).fill("How to use the equipment");
  await agency.getByLabel("Result 1",{exact:true}).fill("Book a gym orientation.");
  const [playable] = await Promise.all([page.waitForEvent("download"),button(agency,"Download offline quiz").click()]);
  assert.equal(playable.suggestedFilename(),"peak-athletics-first-appointment.html");
  assert.match(readFileSync(await playable.path(),"utf8"),/<h1>Find your first class<\/h1>/);
  for(const wording of ["What would you like to learn?","How to use the equipment","Book a gym orientation."]) {
    assert.ok(readFileSync(await playable.path(),"utf8").includes(wording));
  }
  await agency.getByText(/Open the file to play the quiz, or choose Import quiz/).waitFor();
  await agency.getByText("Need a JSON file?",{exact:true}).click();
  const [file] = await Promise.all([page.waitForEvent("download"),button(agency,"Download quiz data (JSON)").click()]);
  assert.equal(file.suggestedFilename(),"consultation-first-appointment.quiz.json");
  const copy=JSON.parse(readFileSync(await file.path(),"utf8")).content;
  assert.equal(copy.headline,"Find your first class");
  assert.equal(copy.question,"What would you like to learn?");
  assert.deepEqual(copy.choices[0],{label:"How to use the equipment",result:"Book a gym orientation."});
  await agency.getByText(/Prepared .*Import quiz.*check the headline/).waitFor();
  await link(page.locator("#access"),"See quiz setup").click();
  await page.waitForURL(url=>url.hash==="#setup");
  assert.match(await page.locator("#setup").innerText(),/Admin changes can affect real clients[\s\S]*Download offline quiz[\s\S]*Select the file you just played[\s\S]*Selected creators/);
  await snapshot(page,"agency-import-instructions-390");
  assert.deepEqual(errors,[]);
});

for (const [engine, width] of [[chromium, 1360], [webkit, 375]]) {
  test("agency plays a downloaded quiz and gives one client the same quiz via HTML or JSON · " + engine.name(), async t => {
    const origin = await startStarter(t);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const requests = [], errors = [];
    async function profile() {
      const context = await browser.newContext({
        viewport:{ width, height:width < 500 ? 812 : 940 }, serviceWorkers:"block",
        reducedMotion:width < 500 ? "reduce" : "no-preference",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(18000);
      context.on("weberror",e=>errors.push(e.error().name));
      await context.route("**/*", route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) { errors.push("External request"); return route.abort(); }
        if (req.method() === "POST") requests.push(url.pathname);
        return route.continue();
      });
      return page;
    }
    const showcase = await profile();
    const agencyUrl = origin + "/?example=agency#agency";
    await showcase.goto(agencyUrl, {waitUntil:"networkidle"});
    const agency = showcase.locator("#agency");
    const title = "First appointment", headline = "Find your first class", cta = "Choose a time";
    const visitor = agency.getByRole("region",{name:"Visitor preview"});
    await agency.getByRole("heading",{name:"One template, two client quizzes",exact:true}).waitFor();
    await agency.getByText(/Your builder name appears on both quizzes.*Edits change only the selected client’s copy/).waitFor();
    await agency.getByText(/host the builder on your domain.*turn your templates into apps for their customers.*your brand appears alongside “Powered by Overskill/i).waitFor();
    await agency.getByText(/Local demo.*import that same file in Admin/).waitFor();
    await agency.getByText(/Admin saves your brand and templates.*AI, payments and bookings are off/).waitFor();
    checkInstalledCopy(await showcase.locator("main").textContent());
    const example = agency.getByRole("link",{name:"Try the sample quiz",exact:true});
    assert.equal(await example.getAttribute("href"),"#sample-quiz");
    const offer = agency.getByText(/Approved agencies would pay for the builder/);
    assert.match(await offer.innerText(),/The paid pilot hasn’t opened.*invite clients.*Clients would buy their own AI credits/);
    assert.ok(await offer.evaluate(el=>el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().bottom<=innerHeight),"show hosted availability before scrolling");
    await visitor.getByText("Visitor view",{exact:true}).waitFor();
    await visitor.getByText("quiz.peak.example",{exact:true}).waitFor();
    const access = showcase.locator("#access");
    assert.ok(await access.getByRole("heading",{name:"Give a client your quiz"}).isVisible());
    assert.match(await access.locator("#starter-scope").innerText(),/offline quiz into a reusable template.*choose who gets a copy/);
    assert.ok(await access.getByText("Paid pilot · Not open yet",{exact:true}).isVisible());
    assert.equal(await access.getByRole("link").first().innerText(),"Share a quiz with a demo client");
    assert.equal(await link(access,"Get the code on GitHub").getAttribute("aria-describedby"),"starter-scope");
    assert.equal(await link(access,"Ask about the pilot").getAttribute("href"),"/white-label#eligibility");
    const setup = showcase.locator("#setup");
    const setupLink = width < 500 ? link(showcase,"Share a quiz with a demo client") : link(showcase,"Get the code");
    await setupLink.click();
    await showcase.waitForURL(url=>url.hash==="#setup");
    assert.match(await setup.innerText(), /Give one client your quiz/);
    assert.doesNotMatch(await setup.innerText(),/Brand launch|artwork|coaching|invite a tester/i);
    const setupAdmin = link(setup,"Open quiz setup in a new tab");
    assert.equal(await setupAdmin.getAttribute("href"),"/admin?example=agency&walkthrough=quiz");
    assert.equal(await setupAdmin.getAttribute("rel"),"noopener noreferrer");
    assert.equal(await setupAdmin.getAttribute("target"),"_blank");
    await snapshot(showcase,"quiz-steps-"+width);
    await link(setup,"Edit this client’s quiz").press("Enter");
    await showcase.waitForURL(url=>url.hash==="#quiz-editor");
    await agency.getByLabel("Quiz headline",{exact:true}).waitFor();
    assert.equal(await agency.locator("#quiz-editor").evaluate(node=>node.open),true);
    await agency.getByLabel("Builder name",{exact:true}).fill("Private sample studio");
    assert.equal(await agency.getByLabel("Starting template").locator("option:checked").innerText(),title);
    await agency.getByLabel("Quiz headline",{exact:true}).fill(headline);
    await agency.getByLabel("Button text",{exact:true}).fill(cta);
    if (width < 500) await button(agency,"Try quiz").click();
    await button(visitor,"I’d like a group class").click();
    await button(visitor,cta).click();
    await button(visitor,"Tuesday at 10 am").click();
    await visitor.getByRole("status").getByText(/Tuesday at 10 am.*Nothing was booked or sent/).waitFor();
    await button(agency,"Cedar Fitness").click();
    await visitor.getByRole("heading",{name:"Which training session should you try?",exact:true}).waitFor();
    await button(agency,"Peak Athletics").click();
    await visitor.getByRole("heading",{name:headline,exact:true}).waitFor();

    const folder = mkdtempSync(join(tmpdir(),"agency-quiz-"));
    t.after(() => rmSync(folder,{recursive:true,force:true}));
    async function downloadQuiz(label, filename) {
      const [file] = await Promise.all([showcase.waitForEvent("download"), button(agency,label).click()]);
      assert.equal(file.suggestedFilename(),filename);
      const path = join(folder,filename);
      await file.saveAs(path);
      return path;
    }
    const offlinePath = await downloadQuiz("Download offline quiz","peak-athletics-first-appointment.html");
    await playOfflineQuiz(browser,offlinePath,showcase.viewportSize(),headline,cta);
    if (width < 500) await button(visitor,"Go to editor").click();
    await snapshot(showcase,"agency-export-"+width);
    assert.equal(await button(agency,"Download quiz data (JSON)").count(),0);
    await agency.getByText("Need a JSON file?",{exact:true}).press("Enter");
    await button(agency,"Cedar Fitness").click();
    const gymFile = await downloadQuiz("Download quiz data (JSON)","fitness-first-appointment.quiz.json");
    assert.equal(JSON.parse(readFileSync(gymFile)).content.headline,"Which training session should you try?");
    await agency.getByLabel("Starting template").selectOption({label:"Funnel health check"});
    await button(visitor,"At checkout").click();
    await button(visitor,"Get the funnel checklist").click();
    assert.equal(await visitor.getByRole("list",{name:"Funnel checklist"}).getByRole("listitem").count(),3);
    assert.match(await visitor.innerText(),/This checklist helps Cedar Fitness/);
    assert.doesNotMatch(await visitor.innerText(),/calendar|appointment|sample times|live quiz could link/i);
    await button(agency,"Peak Athletics").click();
    assert.equal(await agency.getByLabel("Starting template").locator("option:checked").innerText(),"First appointment");
    const jsonPath = await downloadQuiz("Download quiz data (JSON)","consultation-first-appointment.quiz.json");
    await agency.getByText(/consultation-first-appointment\.quiz\.json for Peak Athletics/).waitFor();
    const sample = readFileSync(jsonPath);
    const exported = JSON.parse(sample);
    assert.equal(exported.content.title,title);
    assert.equal(exported.content.headline,headline);
    assert.equal(exported.content.question,"What would you like to try first?");
    assert.deepEqual(exported.content.choices.map(choice=>choice.label),
      ["I’m just exploring","I’d like a group class","I’m already a client"]);
    assert.equal(exported.content.cta,cta);
    assert.doesNotMatch(sample.toString(),/Private sample studio|Peak|Cedar|\.example\b|https?:|destination|recipients|audience/i);
    assert.equal(showcase.url(),agencyUrl.replace("#agency","#quiz-editor"));
    assert.deepEqual(requests,[]);
    const instructions = await agency.getByText("Templates → Import quiz",{exact:true}).locator("..").innerText();
    assert.match(instructions,/Download offline quiz.*one playable file.*Templates → Import quiz.*same file/);
    const openAdmin = link(agency,"Open agency admin");
    assert.equal(await openAdmin.getAttribute("rel"),"noopener noreferrer");
    if (width >= 500) await setupLink.click();
    const [owner] = await Promise.all([showcase.context().waitForEvent("page"), (width < 500 ? openAdmin : setupAdmin).click()]);
    owner.setDefaultTimeout(15000);
    await owner.waitForURL(origin + "/admin?example=agency&walkthrough=quiz");
    assert.ok(await owner.evaluate(()=> window.opener === null && document.referrer === ""));
    assert.equal(await agency.getByLabel("Quiz headline",{exact:true}).inputValue(),headline);
    assert.equal(await agency.getByLabel("Builder name",{exact:true}).inputValue(),"Private sample studio");
    await owner.getByText(/Alice runs this demo agency/).waitFor();
    await button(owner,"Explore as Alice").click();
    await owner.getByRole("heading",{name:"Share your quiz with a client"}).waitFor();
    assert.doesNotMatch(await owner.locator("body").innerText(), /Brand launch|Private sample studio|Find your first class/);
    await button(owner,"Load Forma Studio").click();
    assert.equal(await button(owner,"Continue to Templates").count(),0);
    assert.ok(await button(owner,"Templates").isDisabled());
    assert.match(await owner.getByLabel("Design instructions").inputValue(), /short quiz/);
    await button(owner,"Save changes").click();
    await owner.getByText(/Saved\. Changes/).waitFor();
    const next = owner.getByRole("heading",{name:/Forma Studio · Set up your demo client/});
    await next.waitFor();
    assert.ok(await next.evaluate(el=>el === document.activeElement && el.getBoundingClientRect().top >= 0 &&
      el.getBoundingClientRect().bottom < innerHeight));
    const handoff = next.locator("..");
    await owner.evaluate(() => {
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText: async text=> { window.demoCopy = text; }}});
    });
    await button(handoff,"Copy workspace link").click();
    await handoff.getByText("Workspace link copied.").waitFor();
    const workspaceUrl = await owner.evaluate(()=>window.demoCopy);
    assert.equal(workspaceUrl,await handoff.locator("code").innerText());
    assert.equal(workspaceUrl,origin+"/workspace");
    assert.match(await handoff.innerText(), /Continue as Bob.*account reference.*Credits & account/s);
    if (width < 500) assert.equal(await handoff.evaluate(el=>el.getAnimations().length),0);
    await owner.waitForFunction(()=>!document.getAnimations().some(a=>a.playState==="running"));
    assert.ok(await handoff.evaluate(el => el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().bottom<=innerHeight));
    await snapshot(owner,"quiz-client-setup-"+width);
    const client = await profile();
    await client.goto(workspaceUrl);
    await client.getByText("Continue as Bob").click();
    await button(client,"Create demo workspace").click();
    await client.getByLabel("Describe your new app").waitFor();
    await button(client,"Credits & account").click();
    const bobRef = await client.getByText(/^Account reference /).locator("code").innerText();
    assert.ok(bobRef);
    await client.getByRole("navigation",{name:"Workspace"}).getByRole("button",{name:/^Your apps/}).click();
    await button(owner,"Continue to Templates").click();
    await owner.getByText(/select the file you saved with/).waitFor();
    assert.equal(await button(owner,"Templates").getAttribute("aria-pressed"),"true");
    assert.ok(await owner.getByRole("heading",{name:"Campaign templates",exact:true}).evaluate(el=>el===document.activeElement));
    const input = owner.getByLabel("Offline quiz or quiz JSON file");
    assert.match(await input.getAttribute("accept"),/\.html.*\.json/);
    const send = buffer => input.setInputFiles({name:"agency.quiz.json",mimeType:"application/json",buffer});
    async function importQuiz(file) {
      const [picker] = await Promise.all([owner.waitForEvent("filechooser"), button(owner,"Import quiz").click()]);
      await picker.setFiles(file);
    }
    const saved = () => requests.filter(path=>path==="/api/operator").length;
    await button(owner,"Import quiz").waitFor();
    await snapshot(owner,"quiz-examples-"+width);
    const before = saved();

    // Pass the agent's actual stdout to Admin. Trying each outcome and
    // downloading a copy must leave sharing and publication to the owner.
    const qualifier = {
      title: "Café growth check",
      headline: "Where could your café win more business?",
      question: "Which customers would you like to reach?",
      choices: [
        { label: "Morning commuters", result: "Offer a coffee and croissant for pickup before 9 am." },
        { label: "Nearby cafés & offices", result: "Send a tasting menu for next week’s team lunch." },
      ],
      cta: "Plan my campaign",
    };
    const prepared = execFileSync(process.execPath, ["scripts/agent-quiz.mjs"], {
      input: JSON.stringify(qualifier), env: { PATH: process.env.PATH, HOME: folder }, timeout: 15000,
    });
    assert.deepEqual(JSON.parse(prepared), { format: "open-overskill-quiz", version: 1, content: qualifier });
    await importQuiz({name:"cafe.quiz.json", mimeType:"application/json", buffer:prepared});
    await owner.getByRole("heading",{name:"Review imported quiz"}).waitFor();
    for (const name of ["All active creators", "Selected creators"]) {
      assert.equal(await owner.getByLabel(name).isChecked(), false);
    }
    const qualifierPreview = owner.getByRole("complementary",{name:"Visitor preview"});
    for (const {label,result} of qualifier.choices) {
      await button(qualifierPreview,label).click();
      await qualifierPreview.getByText(result,{exact:true}).waitFor();
    }
    const [copy] = await Promise.all([owner.waitForEvent("download"), button(owner,"Download draft").click()]);
    assert.deepEqual(JSON.parse(readFileSync(await copy.path())), JSON.parse(prepared));
    await button(owner,"Cancel").click();
    await button(owner,"Import quiz").waitFor();
    assert.equal(await button(owner,"Edit "+qualifier.title).count(),0);
    assert.equal(saved(),before);

    const bad = Buffer.concat([readFileSync(offlinePath), Buffer.from("private extra note")]);
    await importQuiz({name:"changed.html",mimeType:"text/html",buffer:bad});
    await owner.getByRole("alert").filter({hasText:/original file from Download offline quiz/}).waitFor();
    assert.doesNotMatch(await owner.locator("body").innerText(),/private extra note/);
    assert.equal(await owner.getByRole("heading",{name:"Review imported quiz"}).count(),0);
    assert.equal(saved(),before);
    await send(Buffer.alloc(16385));
    await owner.getByRole("alert").filter({hasText:/16 KB/}).waitFor();
    await send(Buffer.from('{"confidential-secret"'));
    await owner.getByRole("alert").filter({hasText:/UTF-8/}).waitFor();
    assert.doesNotMatch(await owner.locator("body").innerText(),/confidential-secret/);
    assert.equal(saved(),before);

    await button(owner,"Customize "+title).click();
    await button(owner,"I’m already a client").click();
    await owner.getByRole("complementary",{name:"Visitor preview"}).getByText(/Schedule a follow-up/).waitFor();
    await button(owner,"Cancel").click();
    // Exercise the original JSON transfer on mobile and the same file the
    // owner just played on desktop. Both paths must require a fresh audience.
    await importQuiz(width < 500 ? jsonPath : offlinePath);
    await owner.getByText(/Match Bob’s account reference/).waitFor();
    await owner.getByText(/Only the quiz wording came over/).waitFor();
    const review = owner.getByRole("heading",{name:"Review imported quiz"});
    await owner.waitForFunction(()=>document.activeElement?.textContent === "Review imported quiz");
    assert.ok(await review.isVisible());
    assert.doesNotMatch(await owner.locator("body").innerText(),/Private sample studio|Peak Athletics|Cedar Fitness/);
    if (width < 500) assert.equal(await owner.getByText(/Only the quiz wording came over/).evaluate(el=>el.getAnimations().length),0);
    await snapshot(owner,"quiz-wording-review-"+width);
    await owner.getByRole("heading",{name:"Review imported quiz"}).waitFor();
    assert.equal(await owner.getByLabel("Headline",{exact:true}).inputValue(),headline);
    assert.equal(await owner.getByLabel("Button text",{exact:true}).inputValue(),cta);
    assert.ok(!await owner.getByLabel("All active creators").isChecked());
    assert.ok(!await owner.getByLabel("Selected creators").isChecked());
    await button(owner,"Publish template").click();
    await owner.getByRole("alert").filter({hasText:/Choose who/}).waitFor();
    assert.equal(saved(),before);
    await owner.getByLabel("Selected creators").check();
    await owner.locator("label").filter({hasText:"Bob Demo"}).filter({hasText:bobRef}).getByRole("checkbox").check();
    await button(owner,"Publish template").click();
    await button(owner,"Download "+title).waitFor();
    await owner.getByText(/Version 1 · 1 selected/).waitFor();
    await owner.getByText(/Publishing a template doesn’t put an app online/).waitFor();
    const saveQuiz = async title => {
      const file = owner.waitForEvent("download");
      await button(owner,"Download "+title).click();
      const receipt = await file;
      assert.match(receipt.suggestedFilename(),/^[a-z0-9-]+\.quiz\.json$/);
      const bytes = readFileSync(await receipt.path());
      const data = JSON.parse(bytes);
      assert.deepEqual(Object.keys(data).sort(),["content","format","version"]);
      assert.equal(data.format,"open-overskill-quiz");
      assert.equal(data.version,1);
      assert.equal(data.content.title,title);
      assert.deepEqual(Object.keys(data.content).sort(),["choices","cta","headline","question","title"]);
      assert.ok(data.content.choices.every(choice=>Object.keys(choice).sort().join()==="label,result"));
      assert.doesNotMatch(bytes.toString(),/Bob Demo|recipients|destination|https?:|@|[0-9a-f]{8}-[0-9a-f]{4}-/i);
      if (width===1360 && process.env.WHITE_LABEL_SHOTS) {
        await receipt.saveAs(join(process.env.WHITE_LABEL_SHOTS, receipt.suggestedFilename()));
      }
      return bytes;
    };
    const bytes = await saveQuiz(title);
    assert.deepEqual(JSON.parse(bytes),exported,"The published template preserves only the edited quiz wording");
    const previous = saved();
    await send(Buffer.from(JSON.stringify({...JSON.parse(bytes),recipients:["private-account"]})));
    await owner.getByRole("alert").filter({hasText:/fields/}).waitFor();
    assert.doesNotMatch(await owner.locator("body").innerText(),/private-account/);
    await importQuiz({name:"first.quiz.json",mimeType:"application/json",buffer:bytes});
    const heading = owner.getByRole("heading",{name:"Review imported quiz"});
    await heading.waitFor();
    await owner.waitForFunction(()=>document.activeElement?.textContent === "Review imported quiz");
    assert.equal(await owner.getByLabel("Template name").inputValue(),"Copy of "+title);
    assert.equal(await owner.getByLabel("All active creators").isChecked(),false);
    assert.equal(await owner.getByLabel("Selected creators").isChecked(),false);
    const summary = owner.getByRole("region",{name:"Ready to share"});
    const useHeadline = button(owner,"Use headline as name");
    const titleInput = owner.getByLabel("Template name");
    const headlineInput = owner.getByLabel("Headline",{exact:true});
    await owner.getByText(/has the same wording/).waitFor();
    assert.equal(await summary.count(),0);
    await headlineInput.fill("x".repeat(57));
    assert.ok(await useHeadline.isDisabled());
    await headlineInput.fill("FIRST  appointment");
    assert.ok(await useHeadline.isDisabled());
    await headlineInput.fill("x".repeat(56));
    assert.ok(await useHeadline.isEnabled());
    await headlineInput.fill(headline);
    await snapshot(owner,"quiz-import-"+width);
    await button(owner,"Publish template").click();
    await owner.getByRole("alert").filter({hasText:/Choose who/}).waitFor();
    assert.equal(saved(),previous);
    await button(owner,"Cancel").click();
    const alternate = JSON.parse(bytes);
    alternate.content.choices[0].result = "Choose a morning visit.";
    await send(Buffer.from(JSON.stringify(alternate)));
    await heading.waitFor();
    await owner.getByText(/has different wording/).waitFor();
    assert.equal(await titleInput.inputValue(),"Copy of "+title);
    const renamed = "Consultation planner";
    await headlineInput.fill(renamed);
    await useHeadline.click();
    assert.equal(await titleInput.inputValue(),renamed);
    assert.ok(await titleInput.evaluate(el=>document.activeElement===el));
    assert.equal(await summary.count(),0);
    assert.equal(saved(),previous);
    await owner.getByLabel("All active creators").check();
    await summary.getByText(renamed,{exact:true}).waitFor();
    assert.match(await summary.innerText(),/including future clients/);
    await owner.getByLabel("Selected creators").check();
    await summary.waitFor({state:"detached"});
    await owner.getByRole("textbox",{name:"Result 1",exact:true}).fill(exported.content.choices[0].result);
    await owner.getByLabel("Headline",{exact:true}).fill("Plan your first consultation");
    await owner.getByLabel("All active creators").check();
    await button(owner,"Publish template").click();
    const editedCard = owner.getByRole("article").filter({has:button(owner,"Edit "+renamed)});
    await editedCard.getByText(exported.content.question,{exact:true}).waitFor();
    assert.equal(saved(),previous+1);
    assert.deepEqual(await saveQuiz(title),bytes);
    await owner.getByText(/Version 1 · 1 selected/).waitFor();
    await button(owner,"Customize Funnel health check").click();
    await button(owner,"At checkout").click();
    await owner.getByRole("complementary",{name:"Visitor preview"}).getByText(/Test checkout on your phone/).waitFor();
    await button(owner,"Publish template").click();
    await button(owner,"Download Funnel health check").waitFor();
    await saveQuiz("Funnel health check");
    await button(owner,"Customize "+title).click();
    assert.equal(await owner.getByLabel("Template name").inputValue(),"Copy of "+title);
    await owner.getByLabel("Template name").fill("FIRST  appointment");
    await button(owner,"Publish template").click();
    await owner.getByRole("alert").filter({hasText:/Another quiz uses this name/}).waitFor();
    await button(owner,"Cancel").click();
    await send(bytes);
    await heading.waitFor();
    await owner.getByLabel("Template name").fill("Offer review");
    await owner.getByLabel("Selected creators").check();
    await owner.getByLabel(/Bob Demo/).check();
    // An unrelated builder edit wins in another tab. Preserve the quiz as
    // wording only and force fresh audience selection after importing it.
    const newer = await owner.context().newPage();
    await newer.goto(origin+"/admin");
    await newer.getByLabel("Sign-in headline").fill("Plan a client campaign");
    await newer.getByLabel("Builder name").fill("Juniper Studio");
    await button(newer,"Save changes").click();
    await newer.getByText(/Saved\. Changes/).waitFor();
    await newer.close();
    await button(owner,"Publish template").click();
    await owner.getByRole("alert").filter({hasText:/Download draft before reloading/}).waitFor();
    assert.equal(await owner.getByLabel("Template name").inputValue(),"Offer review");
    const savedDraft = owner.waitForEvent("download");
    await button(owner,"Download draft").click();
    const draftBytes = readFileSync(await (await savedDraft).path());
    const expected = JSON.parse(bytes);
    expected.content.title = "Offer review";
    assert.deepEqual(JSON.parse(draftBytes),expected);
    await owner.reload();
    await button(owner,"Templates").click();
    await button(owner,"Edit "+renamed).waitFor();
    assert.equal(await button(owner,"Edit Offer review").count(),0);
    await send(draftBytes);
    await heading.waitFor();
    assert.equal(await owner.getByLabel("Template name").inputValue(),"Offer review");
    assert.equal(await owner.getByLabel("Selected creators").isChecked(),false);
    assert.equal(await owner.getByLabel("All active creators").isChecked(),false);
    await button(owner,"Cancel").click();
    await snapshot(owner,"quiz-library-"+width);
    const idea = client.getByLabel("Describe your new app");
    await idea.fill("Unsent idea from this client");
    const refresh = button(client,"Refresh templates");
    assert.equal(await refresh.count(),1,"A client already signed in can find a newly shared quiz without reloading");
    await client.route("**/api/workspace?view=templates",r=>r.fulfill({status:503,json:{}}),{times:1});
    await refresh.click();
    await client.getByText(/Couldn’t check templates/).waitFor();
    assert.equal(await idea.inputValue(),"Unsent idea from this client");
    const response = client.waitForResponse(r=>r.url()===origin+"/api/workspace?view=templates");
    await refresh.click();
    const library = await (await response).json();
    assert.deepEqual(library.templates.map(t=>t.title).sort(),[title,renamed,"Funnel health check"].sort());
    for (const key of ["user","apps","credential","operator"]) assert.ok(!(key in library));
    await button(client,"Use "+title).waitFor();
    await button(client,"Use "+renamed).waitFor();
    await client.getByRole("link",{name:"Juniper Studio home"}).waitFor();
    await client.waitForFunction(()=>document.title.includes("Juniper Studio"));
    assert.equal(await idea.inputValue(),"Unsent idea from this client");
    await button(client,"Use "+title).scrollIntoViewIfNeeded();
    await snapshot(client,"quiz-refresh-"+width);
    const other = await profile();
    await other.goto(origin+"/workspace");
    await other.getByText("Continue as Cara").click();
    await button(other,"Create demo workspace").click();
    await button(other,"Use "+renamed).waitFor();
    assert.equal(await button(other,"Use "+title).count(),0);
    assert.equal(await button(other,"Download "+renamed).count(),0);
    await button(client,"Use "+title).click();
    const modal = client.getByRole("dialog");
    const business = "River Studio", destination = "https://book.example.com/river";
    assert.equal(await modal.getByLabel("Booking or funnel URL").inputValue(),"");
    await modal.getByLabel("Business name").fill(business);
    await modal.getByLabel("Booking or funnel URL").fill(destination);
    await button(modal,"Build from template").click();
    await modal.waitFor({state:"hidden"});
    const preview = link(client,"Open preview in new tab");
    await preview.waitFor();
    const url = new URL(await preview.getAttribute("href"),origin);
    assert.equal(url.origin,origin);
    assert.match(url.pathname,/^\/api\/workspace\/apps\/[^/]+\/preview$/);
    const result = await client.request.get(url.href,{maxRedirects:0});
    assert.equal(result.status(),200);
    const html = await result.text();
    for(const text of [business,destination,headline,cta,"Built with Juniper Studio · Powered by Overskill"]) assert.ok(html.includes(text),text);
    assert.doesNotMatch(html,/Private sample studio|Peak|Cedar/);
    assert.equal((await other.request.get(url.href,{maxRedirects:0})).status(),404);
    assert.equal(requests.filter(path=>path==="/api/workspace/generate").length,1);
    assert.equal(requests.includes("/api/workspace/purchases"),false);
    assert.deepEqual(errors,[]);
  });
}

for (const engine of [chromium, webkit]) test(engine.name() + " · reuse the agency's tracker without sharing a workspace", async t => {
  const origin = await startStarter(t);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const client = async name => {
    const page = await browser.newPage({viewport:{width:390,height:844}, reducedMotion:"reduce"});
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + "/workspace");
    await page.getByText("Continue as " + name).click();
    await button(page, "Create demo workspace").click();
    return page;
  };
  const first = await client("Bob");
  await button(first, "Progress tracker").click();
  await button(first, "Build app").click();
  const frame = first.frameLocator('iframe[title="App preview"]');
  await frame.getByRole("heading", {name:"Your first week"}).waitFor();
  await frame.getByLabel("Plan your next visit").check();
  await frame.getByText("1 of 3 complete").waitFor();
  await frame.getByLabel("Book a welcome tour").check();
  await frame.getByLabel("Try a beginner class").check();
  await frame.getByText(/All steps complete/).waitFor();
  await button(frame, "Start again").click();
  await frame.getByText("0 of 3 complete").waitFor();
  await button(first, "Reuse tracker").click();
  const brief = await first.getByLabel("Reusable tracker prompt").inputValue();
  assert.doesNotMatch(brief, /Cedar Fitness/);
  const second = await client("Cara");
  await second.getByLabel("Describe your new app").fill(brief.replace("Sample Client", "Peak Athletics"));
  await button(second, "Build app").click();
  await second.frameLocator('iframe[title="App preview"]').getByText("Peak Athletics").waitFor();
  await frame.getByText("Cedar Fitness").waitFor();
  await snapshot(second, engine.name() + "-tracker");
});

for (const engine of [chromium, webkit]) test(engine.name() + " · share an agency tracker with two contractors and withdraw it without changing their apps", async t => {
  const origin = await startStarter(t);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const errors = [], posts = [];
  const width = engine === webkit ? 390 : 1360;
  async function profile() {
    const context = await browser.newContext({viewport:{width,height:910}, reducedMotion:"reduce", serviceWorkers:"block"});
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    await context.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) { errors.push("Unexpected external request"); return route.abort(); }
      if (request.method() === "POST") posts.push(url.pathname);
      return route.continue();
    });
    return context.newPage();
  }
  const title = "Get ready for your estimate";
  const steps = ["Pick two days for a visit", "List the projects you want to discuss", "Write down a question for your estimator"];
  const prompt = (business, items) => ["Build a progress tracker.", "Client: " + business, "Title: " + title,
    ...items.map(item => "- " + item)].join("\n");
  const owner = await profile();
  await owner.goto(origin + "/admin?example=agency");
  await button(owner, "Explore as Alice").click();
  await button(owner, "Load Forma Studio").click();
  await button(owner, "Save changes").click();
  await owner.getByText(/Saved\. Changes/).waitFor();

  async function client(name, business, items) {
    const page = await profile();
    await page.goto(origin + "/workspace");
    await page.getByText("Continue as " + name).click();
    await button(page, "Create demo workspace").click();
    await button(page, "Build app").waitFor();
    return {page, name, business, items, preview:page.frameLocator('iframe[title="App preview"]')};
  }
  const bob = await client("Bob", "Summit Roofing", ["Choose a weekday evening for your visit", ...steps.slice(1)]);
  const cara = await client("Cara", "Valley Exteriors", [...steps.slice(0, 2), "Pick two material samples to discuss"]);
  await owner.reload();
  await button(owner, "Trackers").click();
  const library = owner.locator("#tracker-library"), editor = owner.locator("#tracker-editor");
  await owner.locator("#tracker-file").setInputFiles({
    name:"estimate.tracker.txt", mimeType:"text/plain", buffer:Buffer.from(prompt("Sample Client", steps)),
  });
  assert.equal(await editor.getByLabel("Tracker title").inputValue(), title);
  assert.equal(await editor.getByLabel("Steps", {exact:true}).inputValue(), steps.join("\n"));
  const recipient = name => editor.getByRole("checkbox", {name:new RegExp(name + " Demo")});
  await recipient("Bob").waitFor();
  assert.equal(await editor.locator("input:checked").count(), 0);
  assert.ok(await button(editor, "Share tracker").isDisabled());
  await recipient("Bob").check();
  await snapshot(owner, "tracker-audience-" + width);
  await button(editor, "Share tracker").click();
  await button(library, "Edit " + title).waitFor();

  const section = page => page.getByRole("region", {name:"Agency trackers", exact:true});
  async function refresh(page, version) {
    const [response] = await Promise.all([
      page.waitForResponse(origin + "/api/workspace?view=templates"), button(page, "Refresh templates").click(),
    ]);
    assert.equal(response.status(), 200);
    const library = await response.json();
    const home = await (await page.request.get(origin + "/api/workspace")).json();
    assert.deepEqual(home.trackers, library.trackers);
    if (!version) {
      assert.equal(library.trackers, undefined);
      await section(page).waitFor({state:"hidden"});
      return;
    }
    const [item] = library.trackers;
    assert.ok(item.id);
    assert.deepEqual(library.trackers, [{id:item.id, title, steps, version}]);
    await section(page).getByText(title, {exact:true}).waitFor();
    return {id:item.id, version};
  }
  await refresh(bob.page, 1);
  await refresh(cara.page, null);
  await button(library, "Edit " + title).click();
  assert.ok(await recipient("Bob").isChecked());
  assert.ok(!await recipient("Cara").isChecked());
  await recipient("Cara").check();
  await button(editor, "Share new version").click();
  await button(library, "Withdraw " + title).waitFor();
  const shared = await refresh(bob.page, 2);
  assert.deepEqual(await refresh(cara.page, 2), shared);

  const read = async (page, url, status) => {
    const response = await page.request.get(url, {maxRedirects:0});
    assert.equal(response.status(), status);
    return response.text();
  };
  async function checkTracker(root, business, items) {
    await root.getByText(business, {exact:true}).waitFor();
    await root.getByText("Forma Studio", {exact:true}).waitFor();
    await root.getByRole("heading", {name:title, exact:true}).waitFor();
    await root.getByText("Powered by Overskill", {exact:true}).waitFor();
    assert.deepEqual(await root.locator("label").allTextContents(), items);
  }
  for (const c of [bob, cara]) {
    const {page, business, preview} = c;
    const before = posts.filter(path => path === "/api/workspace/generate").length;
    await button(section(page), "Use tracker").click();
    const clientName = page.getByLabel("Client name for tracker");
    await clientName.fill("Sample Client");
    assert.ok(await button(page, "Use in new app").isDisabled());
    await clientName.fill(business);
    await section(page).scrollIntoViewIfNeeded();
    await snapshot(page, "tracker-client-" + c.name + "-" + width);
    await button(page, "Use in new app").click();
    assert.equal(await page.getByLabel("Describe your new app").inputValue(), prompt(business, steps));
    assert.equal(posts.filter(path => path === "/api/workspace/generate").length, before);
    const [build] = await Promise.all([
      page.waitForResponse(origin + "/api/workspace/generate"), button(page, "Build app").click(),
    ]);
    assert.equal(build.status(), 202);
    assert.deepEqual(build.request().postDataJSON().tracker, shared);
    await checkTracker(preview, business, steps);
    await button(page, "Publish demo").click();
    const url = new URL(await link(page, "Open demo").getAttribute("href"), origin);
    assert.equal(url.origin, origin);
    assert.equal(url.searchParams.get("published"), "1");
    c.href = url.href;
    c.original = await read(page, c.href, 200);
    assert.ok(c.original.includes(business));
  }
  assert.notEqual(bob.href, cara.href);
  for (const [c, peer] of [[bob, cara], [cara, bob]]) {
    const {page, preview, business, items} = c;
    await button(page, "Edit tracker").click();
    const edit = page.locator("#edit-prompt");
    assert.equal(await edit.inputValue(), prompt(business, steps));
    await edit.fill(prompt(business, items));
    await button(page, "Send app changes").click();
    await link(page, "Previous demo").waitFor();
    await preview.getByLabel(items.find(item => !steps.includes(item)), {exact:true}).waitFor({state:"attached"});
    await checkTracker(preview, business, items);
    assert.equal(await read(page, c.href, 200), c.original);
    await button(page, "Publish demo").click();
    await link(page, "Open demo").waitFor();
    c.saved = await read(page, c.href, 200);
    assert.notEqual(c.saved, c.original);
    assert.equal(await read(peer.page, peer.href, 200), peer.saved ?? peer.original);
    await read(peer.page, c.href, 404);
    await read(owner, c.href, 404);
    await button(page, "Reuse tracker").click();
    assert.equal(await page.getByLabel("Reusable tracker prompt").inputValue(), prompt("Sample Client", items));
    await page.getByRole("navigation", {name:"Workspace"}).getByRole("button", {name:/^Your apps/}).click();
    await refresh(page, 2);
  }

  // A client can have an edited but unsubmitted copy open when the agency withdraws it.
  await button(section(bob.page), "Use tracker").click();
  await bob.page.getByLabel("Client name for tracker").fill(bob.business);
  await button(bob.page, "Use in new app").click();
  const unsent = prompt(bob.business, [...steps, "Ask which colors are available"]);
  const composer = bob.page.getByLabel("Describe your new app");
  await composer.fill(unsent);
  await button(library, "Withdraw " + title).click();
  const [withdrawal] = await Promise.all([
    owner.waitForResponse(r => new URL(r.url()).pathname === "/api/operator" && r.request().method() === "POST"),
    button(owner, "Confirm withdrawal").click(),
  ]);
  assert.ok(withdrawal.ok());
  await owner.getByText("Tracker withdrawn. Built apps are unchanged.", {exact:true}).waitFor();
  const [refusal] = await Promise.all([
    bob.page.waitForResponse(origin + "/api/workspace/generate"), button(bob.page, "Build app").click(),
  ]);
  assert.equal(refusal.status(), 409);
  assert.deepEqual(refusal.request().postDataJSON().tracker, shared);
  await bob.page.getByText(/This version is no longer shared/).waitFor();
  assert.equal(await composer.inputValue(), unsent);
  assert.ok(await button(bob.page, "Build app").isDisabled());
  await snapshot(bob.page, "tracker-withdrawn-" + width);
  bob.page.once("dialog", dialog => dialog.accept());
  await button(bob.page, "Clear tracker").click();
  for (const {page, preview, name, business, items, href, saved} of [bob, cara]) {
    await refresh(page, null);
    const home = await (await page.request.get(origin + "/api/workspace")).json();
    assert.deepEqual(home.apps.map(app => app.prompt), [prompt(business, items)]);
    await button(page, "Sign out").click();
    const signIn = page.getByText("Continue as " + name);
    await signIn.waitFor();
    await read(page, href, 401);
    await signIn.click();
    await page.getByRole("heading", {name:business + " · " + title, exact:true}).click();
    await checkTracker(preview, business, items);
    const open = link(page, "Open demo");
    assert.equal(new URL(await open.getAttribute("href"), origin).href, href);
    assert.equal(await read(page, href, 200), saved);
    const [visitor] = await Promise.all([page.context().waitForEvent("page"), open.click()]);
    await checkTracker(visitor, business, items);
    await visitor.getByLabel(items[2], {exact:true}).check();
    await visitor.getByText("1 of 3 complete", {exact:true}).waitFor();
    await snapshot(visitor, "tracker-after-withdrawal-" + name + "-" + width);
    await visitor.close();
  }
  assert.equal(posts.filter(path => path === "/api/workspace/generate").length, 5);
  assert.equal(posts.filter(path => path.endsWith("/deploy")).length, 4);
  assert.equal(posts.includes("/api/workspace/purchases"), false);
  assert.deepEqual(errors, []);
});

for (const engine of [chromium, webkit]) test(engine.name() + " · monthly tracker handoff from one agency to two separate clients", async t => {
  const origin = await startStarter(t);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const width = engine === webkit ? 390 : 1360;
  const errors = [];
  async function profile() {
    const context = await browser.newContext({viewport:{width,height:910}, reducedMotion:"reduce", serviceWorkers:"block"});
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      // The workspace checks for an existing receipt on entry. Never allow a payment write.
      if (url.origin !== origin || (url.pathname.includes("/purchases") && route.request().method() !== "GET")) {
        errors.push("Unexpected request to " + url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    return context.newPage();
  }
  const owner = await profile();
  await owner.goto(origin + "/admin?example=agency");
  await button(owner, "Explore as Alice").click();
  await button(owner, "Load Forma Studio").click();
  await button(owner, "Save changes").click();
  await owner.getByText(/Saved\. Changes/).waitFor();
  const clients = [
    {name:"Bob", business:"Cedar Fitness", counts:["120","96","54","35"], answer:"I missed my visit",
      title:"Plan your return visit", steps:["Pick a new day for your visit", "Confirm the new time with the front desk", "Set a reminder before you leave"]},
    {name:"Cara", business:"Peak Athletics", counts:["100","86","76","27"], answer:"I want a coach",
      title:"Your first week", steps:["Bring one goal to your coaching session", "Try your first workout", "Plan your next visit"]},
  ];
  for (const c of clients) {
    const page = c.page = await profile();
    await page.goto(origin + "/workspace");
    await page.getByText("Continue as " + c.name).click();
    await button(page, "Create demo workspace").click();
    await button(page, "Build app").waitFor();
    c.id = (await (await page.request.get(origin + "/api/customer/me")).json()).user.id;
  }
  await owner.reload();
  const requests = [];
  owner.on("request", req => { if (new URL(req.url()).pathname.startsWith("/api/")) requests.push(req); });
  const answer = owner.getByRole("combobox", {name:"Sample answer", exact:true});
  const prepare = button(owner, "Prepare tracker");
  const editor = owner.locator("#tracker-editor");
  const counts = owner.getByRole("group", {name:"This month"}).locator("input");
  for (const {name, id, title, steps, counts:values, answer:label} of clients) {
    await button(owner, "Templates").click();
    await button(owner, "Monthly membership review").click();
    assert.deepEqual(await counts.evaluateAll(fields => fields.map(field => field.value)), ["","","",""]);
    requests.length = 0;
    if (name === "Bob") {
      await button(owner, "Load sample counts").click();
      await answer.selectOption({label});
      await counts.nth(0).fill("121");
      assert.equal(await answer.inputValue(), "");
      assert.ok(await prepare.isDisabled());
      await counts.nth(0).fill("1");
      assert.ok(await prepare.isHidden());
      await button(owner, "Load sample counts").click();
      await button(owner, "Compare previous month").click();
      await owner.getByLabel("Previous leads", {exact:true}).fill("199");
      assert.ok(await answer.isHidden() && await prepare.isHidden());
      await button(owner, "Clear counts").click();
      for (const field of await counts.all()) await field.fill("92");
      assert.ok(await answer.isHidden() && await prepare.isHidden());
    }
    for (const [index, value] of values.entries()) await counts.nth(index).fill(value);
    assert.ok(await prepare.isDisabled());
    await answer.selectOption({label});
    assert.ok((await answer.boundingBox()).height >= 44);
    assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await prepare.scrollIntoViewIfNeeded();
    await snapshot(owner, "agency-review-" + name + "-" + width);
    await prepare.click();
    assert.equal(await editor.getByLabel("Tracker title").inputValue(), title);
    assert.equal(await editor.getByLabel("Steps", {exact:true}).inputValue(), steps.join("\n"));
    assert.equal(await editor.locator("input:checked").count(), 0);
    assert.ok(await button(editor, "Share tracker").isDisabled());
    let dismissed = false;
    owner.once("dialog", async dialog => { dismissed = dialog.type() === "confirm"; await dialog.dismiss(); });
    await button(owner, "Templates").click();
    assert.ok(dismissed && await editor.isVisible());
    await editor.getByRole("checkbox", {name:name + " Demo"}).check();
    assert.equal(requests.length, 0, "Review and preparation should stay in the tab");
    await button(editor, "Share tracker").click();
    await button(owner, "Edit " + title).waitFor();
    const writes = requests.filter(req => req.method() === "POST");
    assert.equal(writes.length, 1);
    const payload = writes[0].postDataJSON();
    assert.deepEqual(payload, {action:"tracker", title, steps, recipients:[id], revision:payload.revision});
  }
  for (const {page, name, business, title, steps} of clients) {
    const [response] = await Promise.all([
      page.waitForResponse(origin + "/api/workspace?view=templates"), button(page, "Refresh templates").click(),
    ]);
    const {trackers} = await response.json();
    assert.deepEqual(trackers, [{id:trackers[0].id, title, steps, version:1}]);
    await button(page, "Use tracker").click();
    await page.getByLabel("Client name for tracker").fill(business);
    await button(page, "Use in new app").click();
    await button(page, "Build app").click();
    await page.frameLocator('iframe[title="App preview"]').getByRole("heading", {name:title}).waitFor();
    await button(page, "Publish demo").click();
    const [visitor] = await Promise.all([page.context().waitForEvent("page"), link(page, "Open demo").click()]);
    await visitor.getByText("Forma Studio", {exact:true}).waitFor();
    await visitor.getByText(business, {exact:true}).waitFor();
    assert.deepEqual(await visitor.locator("label").allTextContents(), steps);
    await visitor.getByLabel(steps[0], {exact:true}).check();
    await visitor.getByText("1 of 3 complete", {exact:true}).waitFor();
    await snapshot(visitor, "agency-review-visitor-" + name + "-" + width);
    await visitor.close();
  }
  assert.deepEqual(errors, []);
});
