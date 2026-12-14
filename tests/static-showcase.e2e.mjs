// SHOWCASE_DIR is the fresh output from npm run build:showcase.
// All browser requests are served from these files, including direct links.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { join, isAbsolute } from "node:path";
import { readFileSync, readdirSync } from "node:fs";

test("the standalone page needs no account, backend, or outside resources", async t=>{
  const dir = process.env.SHOWCASE_DIR;
  assert.ok(dir && isAbsolute(dir), "Set SHOWCASE_DIR to the absolute directory of a static build");
  const origin = "https://openoverskill.com";
  const files = new Set(readdirSync(dir,{recursive:true}));
  const browser = await chromium.launch();
  t.after(()=>browser.close());
  const errors = [];
  const ctx = await browser.newContext({serviceWorkers:"block",reducedMotion:"reduce"});
  await ctx.route("**/*", route=>{
    const url = new URL(route.request().url());
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if(url.origin !== origin || !files.has(file) || route.request().method() !== "GET"){
      errors.push(url.origin + url.pathname);
      return route.abort();
    }
    return route.fulfill({path:join(dir,file)});
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror",e=>errors.push(e.message));
  const image = readFileSync(join(dir,"share.png"));
  assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1200,630]);
  for (const [id,label,change] of [
    ["agency","Agencies","Delivery checklist"],
    ["coaching","Coaches","Session prep checklist"],
    ["academy","Course creators","Weekly bake tracker"]
  ]) {
    await page.goto(origin+"/?example="+id+"#examples",{waitUntil:"networkidle"});
    await page.getByRole("tab",{name:label,selected:true}).waitFor();
    assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"),origin+"/share.png");
    assert.equal(await page.getByRole("link",{name:"Set up this example"}).getAttribute("href"),"#setup");
    for(const href of await page.locator("a").evaluateAll(links=>links.map(a=>a.href))){
      const target=new URL(href);
      if(target.origin === origin) assert.equal(target.pathname,"/");
    }
    const preview=page.frameLocator("iframe");
    await page.getByRole("button",{name:"Try this edit"}).click();
    await preview.getByRole("heading",{name:change}).waitFor();
    await page.getByRole("button",{name:"Undo edit"}).click();
    await preview.getByRole("heading",{name:change}).waitFor({state:"detached"});
    await page.getByRole("button",{name:"Preview your builder name"}).click();
    await page.getByLabel("Preview your builder name").fill("Green & Gold");
    await page.getByRole("button",{name:"Apply",exact:true}).click();
    await preview.getByText("Green & Gold",{exact:false}).waitFor();
    assert.ok(!page.url().includes("Green"));
    for(const width of [320,390,740,768,1050,1360]){
      await page.setViewportSize({width,height:900});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),id+" overflow "+width);
    }
  }
  assert.deepEqual(errors,[]);
});
