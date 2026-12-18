// Run against a production build. Only ephemeral loopback services and synthetic identities.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { request } from "node:http";
import { createServer as https, request as tlsRequest } from "node:https";
import { createServer as tcp } from "node:net";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";

async function listen(server) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return server.address().port;
}
const encode = data=>Buffer.from(JSON.stringify(data)).toString("base64url");
const button = (page,name)=>page.getByRole("button",{name,exact:true});
async function checkOpenAction(page) {
  const open=button(page,"Open app");
  await open.waitFor();
  const form=await open.evaluate(el=>({
    action:el.form.getAttribute("action"),method:el.form.method,target:el.form.target,
    rel:el.form.rel,fields:Object.fromEntries(new FormData(el.form)),
  }));
  assert.match(form.action,/^\/api\/workspace\/apps\/[A-Za-z0-9_-]+$/);
  assert.equal(form.method,"get");
  assert.equal(form.target,"_blank");
  assert.match(form.rel,/noreferrer/);
  assert.deepEqual(Object.keys(form.fields),["view","release"]);
  assert.equal(form.fields.view,"open");
  assert.match(form.fields.release,/^[a-f0-9]{64}$/);
  assert.equal(await page.getByRole("link",{name:"Open app",exact:true}).count(),0);
  return form.fields.release;
}
const snapshot = async (page,name)=>{
  if(process.env.WHITE_LABEL_SHOTS) await page.screenshot({path:join(process.env.WHITE_LABEL_SHOTS,name+".png")});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),name+" overflows");
};

async function checkSetupSidebar(page) {
  const sidebar = page.locator("aside").filter({ has: button(page, "Sign out") });
  assert.ok(await button(sidebar, "Sign out").isVisible());
  assert.equal(await sidebar.locator("button").count(), 1, "Only sign-out is available before workspace setup");
  assert.equal(await sidebar.locator("nav, #workspace-balance").count(), 0);
  assert.equal(await sidebar.getByText(/^(Demo|Personal) workspace$/).count(), 0);
}

async function checkSetupNotice(page, demo) {
  const create = button(page, demo ? "Create demo workspace" : "Create workspace");
  await create.waitFor();
  await checkSetupSidebar(page);
  assert.equal(await create.getAttribute("aria-describedby"),"workspace-setup-notice workspace-setup-credits");
  const notice = page.locator("#workspace-setup-notice");
  assert.ok(await notice.isVisible());
  const creditText = await page.locator("#workspace-setup-credits").innerText();
  if (demo) {
    assert.doesNotMatch(await notice.innerText(), /sends Overskill/);
    assert.match(creditText, /local demo data with simulated credits only/);
  } else {
    assert.match(await notice.innerText(), /sends Overskill your verified email, a workspace name based on your profile name and a stable creator ID/);
    assert.match(creditText, /0 credits.*does not buy a pack/);
  }
}

async function checkGenerationNotice(control, demo) {
  await control.waitFor();
  const form = control.locator("xpath=ancestor::form[1]");
  if (demo) {
    const copy = await form.innerText();
    assert.match(copy, /simulated generation|Simulated edit|Local demo/);
    assert.doesNotMatch(copy, /negative balance|estimated hold/);
  } else {
    const id = await control.getAttribute("aria-describedby");
    assert.ok(id);
    const notice = form.locator("#"+id);
    assert.ok(await notice.isVisible());
    assert.match(await notice.innerText(), /Builds and edits use workspace credits.*exceed the estimated hold.*negative balance/);
  }
  assert.ok(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
}

// A private TLS edge in front of the actual hosted launcher. The two synthetic
// domains resolve only inside this browser. Node's provider and core requests
// stay on the local fixture even though deployment config uses the real API base.
async function hostedGateway(t,dir,tls,port,providerPort,env,draft) {
  const proxy=https(tls,(req,res)=>{
    if(draft) {
      // Observe requests at the TLS edge. Never inspect or rewrite the handoff.
      const onDraft=req.headers.host.split(":")[0].endsWith("."+draft.zone);
      const cookie=req.headers.cookie || "";
      draft.edge.push({onDraft,method:req.method,path:req.url,origin:req.headers.origin,
        customer:cookie.includes("__Host-open_overskill_customer="),
        login:cookie.includes("__Host-open_overskill_login="),
        upstream:!!(req.headers["x-overskill-draft"] || req.headers["x-api-key"] || req.headers.authorization)});
    }
    const upstream=request({host:"127.0.0.1",port,method:req.method,path:req.url,
      headers:{...req.headers,"x-forwarded-proto":"https"}},async response=>{
      // Delay the real browser response at the local edge. Playwright's
      // route.fetch runs in Node, outside Chromium's test-only DNS rules.
      const hold=draft?.publicationRead;
      if (hold && req.method==="GET" && "https://"+req.headers.host+req.url===hold.url) {
        delete draft.publicationRead;
        hold.ready.resolve(response.statusCode);
        await hold.release.promise;
      }
      res.writeHead(response.statusCode,response.headers);
      response.pipe(res);
    });
    upstream.on("error",()=>{ res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  const origin="https://builder.agency.test:"+await listen(proxy);
  t.after(()=>{proxy.closeAllConnections();proxy.close();});
  mkdirSync(env.OPEN_OVERSKILL_DATA_DIR,{mode:0o700});
  Object.assign(env,{NODE_ENV:"production",PORT:String(port),OPEN_OVERSKILL_HOSTED:"1",
    OPEN_OVERSKILL_ORIGIN:origin,OVERSKILL_API_BASE:"https://www.overskill.com",
    OPEN_OVERSKILL_APP_DOMAINS:"1",
    OPEN_OVERSKILL_CREATOR_SUBJECTS:draft ? JSON.stringify([{subject:"creator",label:"Northwind"},{subject:"second",label:"Cedar"}]) :
      '["creator","second"]',OVERSKILL_PARTNER_EMBED_ORIGINS:origin});
  const preload=join(dir,"local-transport.mjs");
  writeFileSync(preload,`
    import { Socket } from "node:net";
    const connect=Socket.prototype.connect;
    Socket.prototype.connect=function(...args) {
      const options=Array.isArray(args[0]) ? args[0][0] : args[0];
      if (options?.host!=="127.0.0.1") throw new Error("Only loopback test sockets are permitted");
      return connect.apply(this,args);
    };
    const localFetch=globalThis.fetch;
    globalThis.fetch=async(input,init)=>{
      const req=new Request(input,init);
      const url=new URL(req.url);
      const asset=url.origin===${JSON.stringify(draft?.worker || "")};
      if (!asset && url.origin!==process.env.OPEN_OVERSKILL_OIDC_ISSUER &&
          !(url.origin==="https://www.overskill.com" && url.pathname.startsWith("/api/v1/"))) {
        throw new Error("Unexpected endpoint in local hosted test");
      }
      return localFetch("https://127.0.0.1:${providerPort}"+(asset?"/_fixture/preview":"")+url.pathname+url.search,{
        method:req.method,headers:req.headers,signal:req.signal,redirect:"error",
        body:req.body ? await req.arrayBuffer() : undefined
      });
    };
  `,{mode:0o600});
  return {origin,command:["--import",preload,"scripts/hosted.mjs"]};
}

// The only private-draft doubles are Core's issuer and the generated app.
// All browser traffic goes through the production launcher over local TLS.
function verifiedPreview(job) {
  return {preview_verification_id:job==="job2"?817615403:817615402,source_digest:digest("compiled source for "+job)};
}
async function privateDraftProvider({req,res,path,raw,state,origin,appId}) {
  const {draft}=state;
  const noStore={"Cache-Control":"private, no-store","CDN-Cache-Control":"no-store","Cloudflare-CDN-Cache-Control":"no-store"};
  assert.ok(!req.headers.cookie && !req.headers.authorization && !req.headers.referer);
  assert.equal(path,req.url);
  if(path==="/api/v1/creator_previews") {
    assert.equal(req.method,"POST");
    assert.ok(req.headers["x-api-key"]==="child-fixture" && !req.headers["x-overskill-draft"]);
    assert.match(req.headers["content-type"],/^application\/json\b/);
    assert.equal(state.builds,draft.jobId==="job2"?2:1);
    assert.deepEqual(JSON.parse(raw),{app_id:appId,job_id:draft.jobId});
    const expiry=Math.floor(Date.now()/1000)+30;
    const grant="v1."+expiry+"."+randomBytes(32).toString("hex");
    draft.grants.add(grant);
    res.writeHead(200,{...noStore,"Content-Type":"application/json",Vary:"X-API-Key, Authorization"});
    // File grants are refreshed on every request. The approved file deadline is stable.
    draft.submitBy ??= Date.now()+120_000;
    const publication_window=draft.submitBy===false ? undefined : {
      checked_at:new Date().toISOString(),
      submit_by:new Date(draft.submitBy).toISOString(),
      expires_at:new Date(draft.submitBy+900_000).toISOString(),
    };
    return res.end(JSON.stringify({schema:"creator_preview_v1",app_id:appId,job_id:draft.jobId,publication_window,
      ...(state.agencyPilot ? draft.previewOverride ?? verifiedPreview(draft.jobId) : {}),
      origin:draft.worker,grant,expires_at:new Date(expiry*1000).toISOString()}));
  }
  const grant=req.headers["x-overskill-draft"];
  assert.ok(!req.headers["x-api-key"] && draft.grants.has(grant) && Number(grant.split(".")[1])>Date.now()/1000);
  assert.ok(["GET","HEAD"].includes(req.method) && !raw);
  const file=path.slice("/_fixture/preview".length);
  const assets={
    "/index.html":["text/html; charset=utf-8",`<!doctype html><html><head><title>Private agency preview</title><link rel="stylesheet" href="/quiz.css"><script src="/quiz.js" defer></script></head><body><h1>Private planner</h1></body></html>`],
    "/quiz.js":["text/javascript; charset=utf-8",draft.jobId==="job2"
      ? "document.querySelector('h1').textContent='Calendar added';"
      : "document.querySelector('h1').textContent='Private planner ready';"],
    "/quiz.css":["text/css; charset=utf-8","body { --draft-loaded: yes; color: #345; }"],
  };
  const asset=assets[file==="/"?"/index.html":file];
  if(!asset) { res.writeHead(404,noStore);return res.end(); }
  draft.assets.push({method:req.method,file});
  res.writeHead(200,{...noStore,"Content-Type":asset[0],"Content-Security-Policy":"frame-ancestors "+origin});
  res.end(req.method==="HEAD"?undefined:asset[1]);
}

async function browserRead(page,path,expected=200) {
  // Use the page's origin, DNS, TLS and cookies for the same request a user makes.
  const result=await page.evaluate(async path=>{
    const response=await fetch(path,{cache:"no-store"});
    return {status:response.status,data:await response.json()};
  },path);
  assert.equal(result.status,expected);
  return result.data;
}
async function assertSession(page,origin) {
  const cookies=await page.context().cookies(origin);
  const session=cookies.find(cookie=>cookie.name.endsWith("open_overskill_customer"));
  assert.ok(session?.secure && session.httpOnly && session.sameSite==="Lax");
  assert.equal(session.domain,new URL(origin).hostname);
  assert.ok(!cookies.some(cookie=>cookie.name.endsWith("open_overskill_login")));
}

async function selectAgencyLogo(owner) {
  const file=owner.getByLabel("Agency logo",{exact:true});
  const preview=owner.getByAltText("Agency logo preview",{exact:true});
  // The file name and declared type aren't evidence of raster content.
  await file.setInputFiles({name:"fake.png",mimeType:"image/png",buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')});
  await owner.getByRole("alert").filter({hasText:/PNG or JPEG/}).waitFor();
  assert.equal(await preview.count(),0);
  // An asymmetric two-leaf mark. Check the saved pixels for letterboxing,
  // so a blank, stretched or default image cannot satisfy the test.
  const png=await owner.evaluate(()=>{
    const canvas=document.createElement("canvas");
    canvas.width=256; canvas.height=128;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="#63e4ce";
    ctx.beginPath(); ctx.moveTo(0,0); ctx.quadraticCurveTo(128,0,128,128);
    ctx.quadraticCurveTo(0,128,0,0); ctx.fill();
    ctx.fillStyle="#439881";
    ctx.beginPath(); ctx.moveTo(256,0); ctx.quadraticCurveTo(128,0,128,128);
    ctx.quadraticCurveTo(256,128,256,0); ctx.fill();
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await file.setInputFiles({name:"juniper-original.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
  await preview.waitFor();
  assert.equal(await owner.locator("form").getByRole("alert").count(),0);
  assert.ok(!(await browserRead(owner,"/api/operator")).settings.logo);
}

const agencyHex="#341c72";
function assertContrast(foreground,background) {
  function luminance(hex) {
    assert.match(hex,/^#[0-9a-f]{6}$/i);
    const [r,g,b]=hex.slice(1).match(/../g).map(pair=>{
      const c=parseInt(pair,16)/255;
      return c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4;
    });
    return 0.2126*r+0.7152*g+0.0722*b;
  }
  const a=luminance(foreground), b=luminance(background);
  assert.ok((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)>=4.5,"Insufficient contrast for "+foreground+" on "+background);
}
async function assertAgencyColor(page,signIn=false) {
  if(signIn) await page.getByRole("link",{name:"Continue securely"}).waitFor();
  const {accent,onAccent,strong,background,buttonColors}=await page.locator("main").evaluate(main=>{
    const style=getComputedStyle(main);
    const custom=name=>style.getPropertyValue(name).trim().toLowerCase();
    // Convert computed rgb() to the same hex representation as the picker.
    const ctx=document.createElement("canvas").getContext("2d");
    const hex=value=>{ctx.fillStyle=value;return ctx.fillStyle;};
    const login=main.querySelector('a[href="/api/customer/login"]');
    const button=login && getComputedStyle(login);
    return {accent:custom("--accent"),onAccent:custom("--on-accent"),strong:custom("--accent-strong"),
      background:hex(style.backgroundColor),buttonColors:button && [hex(button.color),hex(button.backgroundColor)]};
  });
  assert.equal(accent,agencyHex);
  assert.equal(onAccent,"#ffffff");
  assertContrast(strong,background);
  if(signIn) {
    assert.deepEqual(buttonColors,[onAccent,accent]);
    assertContrast(...buttonColors);
  }
}
async function verifySavedSignIn(owner,origin,open,logo,managed,headline) {
  const handoff=owner.getByRole("region",{name:"Check client sign-in"});
  await handoff.waitFor();
  await owner.waitForFunction(()=>document.activeElement?.id==="client-sign-in");
  assert.match(await handoff.innerText(),/Juniper Studio/);
  await owner.getByText("Brand preview",{exact:true}).waitFor();
  await owner.getByText("Assistant · Fern",{exact:true}).waitFor();
  assert.equal(await owner.getByRole("link",{name:"Open builder"}).count(),0);
  assert.equal(await owner.locator("header").getByRole("link",{name:"Account",exact:true}).getAttribute("href"),"/workspace");
  assert.equal(await button(handoff,"Go to Creators").count(),managed?1:0);
  assert.equal(await handoff.getByRole("link",{name:"Client help"}).getAttribute("href"),"/help");
  assert.equal(await handoff.locator("code").innerText(),origin+"/workspace");
  const size=owner.viewportSize();
  await owner.setViewportSize({width:390,height:844});
  await handoff.scrollIntoViewIfNeeded();
  await snapshot(owner,"agency-invite-handoff");
  await owner.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{
      configurable:true,value:{writeText:async address=>{window.copiedWorkspace=address;}}
    });
  });
  let copied;
  try {
    await button(handoff,"Copy workspace link").click();
    await handoff.getByText("Workspace link copied.",{exact:true}).waitFor();
    copied=await owner.evaluate(()=>window.copiedWorkspace);
    assert.equal(copied,origin+"/workspace");
  } finally {
    await owner.evaluate(()=>{delete navigator.clipboard; delete window.copiedWorkspace;});
    await owner.setViewportSize(size);
  }
  // Follow only the copied address with no administrator session or sign-in hint.
  const guest=await open(390);
  try {
    await guest.goto(copied);
    await guest.getByRole("heading",{name:headline,exact:true}).waitFor();
    await guest.getByRole("link",{name:"Continue securely"}).waitFor();
    await assertAgencyLogo(guest,logo);
    await snapshot(guest,"agency-client-sign-in");
    await guest.goto(origin+"/help");
    await guest.locator('a[href="mailto:team@example.invalid"]').first().waitFor();
    await guest.getByText("Should I pay again if my payment is processing, failed or expired?",{exact:true}).waitFor();
  } finally { await guest.context().close(); }
  assert.ok(await handoff.isVisible());
}

async function assertAgencyLogo(page,logo) {
  const mark=page.locator("img[data-agency-logo]").first();
  await mark.waitFor();
  assert.ok(await mark.getAttribute("src")===logo);
  await page.waitForFunction(src=>Array.from(document.querySelectorAll('link[rel~="icon"]')).some(link=>link.getAttribute("href")===src),logo);
  const pixels=await mark.evaluate(async img=>{
    await img.decode();
    const canvas=document.createElement("canvas");
    canvas.width=img.naturalWidth; canvas.height=img.naturalHeight;
    const ctx=canvas.getContext("2d");
    ctx.drawImage(img,0,0);
    const alpha=y=>ctx.getImageData(32,y,1,1).data[3];
    return [img.naturalWidth,img.naturalHeight,alpha(24),alpha(64),alpha(104)];
  });
  assert.deepEqual(pixels,[128,128,0,255,0]);
}

async function restoreFixture(dir, env) {
  const { DatabaseSync, backup } = await import("node:sqlite");
  const restored = join(dir, "restored");
  mkdirSync(restored, {mode:0o700});
  const file = join(restored, "customers-live.sqlite");
  const original = new DatabaseSync(join(env.OPEN_OVERSKILL_DATA_DIR, "customers-live.sqlite"), {readOnly:true});
  try { await backup(original, file); } finally { original.close(); }
  chmodSync(file, 0o600);
  const receipt = JSON.parse(execFileSync(process.execPath, ["scripts/check-restore.mjs","--live",restored], {env}));
  assert.ok(receipt.verified);
  assert.equal(receipt.counts.verifiedCreators, 2);
  assert.equal(receipt.counts.agencyTemplates, 1);
  for (const field of ["pendingRenewals","writeLocks","unsettledCreators","unsettledApps","activePurchases"]) {
    assert.equal(receipt.counts[field],0,field);
  }
  // This is a private synthetic copy. Retire restored sessions before
  // starting it, then require fresh signed login through the TLS edge.
  const db = new DatabaseSync(file);
  try {
    db.exec("BEGIN IMMEDIATE; DELETE FROM renewal_grants; DELETE FROM customer_sessions; DELETE FROM oidc_attempts; COMMIT");
  } finally { db.close(); }
  env.OPEN_OVERSKILL_DATA_DIR = restored;
}

const campaignHost="quiz.northwind.example.org";
const domainPath="managed_apps/app-demo/custom_domains";

// The simulated core service owns this state across launcher restarts. The
// browser never visits the campaign hostname or contacts a DNS provider.
function domainFixture(state,method,endpoint,body,send) {
  const op=method+" "+(endpoint.slice(domainPath.length)||"/");
  state.domainCalls.push(op);
  const target="proxy.overskill.app";
  const records=[{type:"CNAME",name:"quiz",value:target,ttl:300,recommended:true}];
  const detail=()=>({...state.domain,is_apex:false,dns_records:records,
    verified_at:state.domain.operational?state.domain.created_at:null,
    ssl_active_at:state.domain.operational?state.domain.created_at:null,
    verification_error:null,ssl_error:null,purchase_method:"external"});
  if(op!=="POST /") assert.deepEqual(body,{});
  if(op==="GET /") {
    return send({custom_domains:state.domain?[state.domain]:[],cname_target:target,can_add_more:!!state.hasDomainSlot && !state.domain});
  }
  if(op==="POST /") {
    assert.deepEqual(body,{domain:campaignHost});
    assert.ok(!state.domain);
    state.domain={id:73,domain:campaignHost,url:"https://"+campaignHost,created_at:new Date().toISOString(),
      primary:false,active:true,operational:false,verification_status:"pending",ssl_status:"pending",
      dns_records_complete:true};
    return send({custom_domain:detail(),dns_records:records,dns_records_complete:true,cname_target:target},201);
  }
  assert.ok(state.domain);
  if(op==="GET /73") return send({custom_domain:detail()});
  if(op==="POST /73/check_status") {
    Object.assign(state.domain,{operational:true,verification_status:"verified",ssl_status:"active"});
    return send({custom_domain:detail(),cloudflare_status:"active",ssl_status:"active"});
  }
  if(op==="POST /73/set_primary") {
    assert.equal(state.domain.operational,true);
    state.domain.primary=true;
    return send({custom_domain:state.domain,message:campaignHost+" set as primary domain"});
  }
  if(op==="DELETE /73") {
    assert.equal(state.domain.primary,true);
    state.domain=null;
    return send({success:true,message:"Domain "+campaignHost+" removed"});
  }
  throw new Error("Unexpected domain operation "+op);
}

async function verifyCampaignConversation(page,edited) {
  // Scope to the actual chat entries. The campaign badge above them also
  // shows the client's name, and the pending edit may appear before polling.
  const conversation=page.locator("section").filter({has:page.getByRole("heading",{name:"Build conversation",exact:true})}).last();
  const messages=conversation.getByRole("article");
  const user=messages.filter({has:page.getByText("YOU",{exact:true})});
  await user.nth(edited?1:0).waitFor();
  assert.equal(await user.count(),edited?2:1);
  const original=await user.first().innerText();
  assert.match(original,/Garden planner/);
  assert.match(original,/Grow the garden business this season\?/);
  assert.ok(original.includes("https://calendar.example.com/juniper"));
  if(edited) await user.nth(1).getByText("Add a calendar",{exact:true}).waitFor();
  const history=(await messages.allInnerTexts()).join("\n");
  assert.doesNotMatch(history,/Build a responsive|campaign configuration|Display the business|After selection, show|Treat these values|Never execute|Wide margins|[{}]|"(?:business|choices|destination)"\s*:/i);
}

// Address strings for local comparisons. The test never opens these paths.
const testIntake="https://overskill.com/fixtures/intake";
const testBooking="https://overskill.com/fixtures/booking";
const reviewNote=page=>button(page,"Review agency note");
const agencyNote=page=>page.getByRole("region",{name:"Agency note",exact:true});
async function openAgencyNote(page,version,rows,templateVersion=1) {
  await reviewNote(page).click();
  const panel=agencyNote(page);
  const field=panel.getByRole("textbox",{name:"Note for your agency",exact:true});
  await field.waitFor();
  assert.ok(await field.evaluate(el=>el.tagName==="TEXTAREA" && el.readOnly));
  const text=await field.inputValue();
  assert.equal(text.split("\n")[0],version+" · Template version "+templateVersion);
  const lines=text.split("\n").filter(line=>/Answer \d/.test(line));
  assert.equal(lines.length,rows.length);
  rows.forEach((expected,i)=>{
    assert.ok(lines[i].includes("Answer "+(i+1)),lines[i]);
    for (const value of expected) assert.ok(lines[i].includes(value),lines[i]);
  });
  assert.doesNotMatch(text,/https?:|@|\.example|\/fixtures\/|note-canary|Cedar|Peak|Bob|Cara|Forma|Juniper|Northwind|Garden planner|Grow the garden|Add a calendar|Project fit quiz|Funnel review|job2|[a-f0-9]{32}/i);
  const saved=page.getByRole("region",{name:"Saved quiz links"});
  for(const label of await saved.locator("strong, code").allTextContents()) assert.ok(!text.includes(label));
  if(version==="Published demo") assert.doesNotMatch(text,/Client saw|Right page only|Published app/);
  return {panel,field,text};
}

// The preview and clipboard must agree even if the first copy is refused.
async function verifyAgencyCopy(page,version,rows,shot,templateVersion=1) {
  const sent=[], session=new URL("/api/workspace?view=session",page.url()).href;
  const track=req=>{if(req.method()!=="GET" || req.url()!==session) sent.push(req.method()+" "+req.url());};
  await page.evaluate(()=>{
    window.noteCopies=[];
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{
      window.noteCopies.push(text);
      if(window.noteCopies.length===1) throw Error("Clipboard unavailable");
    }}});
  });
  page.on("request",track);
  try {
    const {panel,field,text}=await openAgencyNote(page,version,rows,templateVersion);
    assert.deepEqual(await page.evaluate(()=>window.noteCopies),[]);
    await field.evaluate(el=>el.scrollIntoView({block:"center"}));
    await snapshot(page,shot);
    assert.ok(await field.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await button(panel,"Copy note").click();
    await panel.getByText("Copy the selected text manually.",{exact:true}).waitFor();
    assert.ok(await field.evaluate(el=>document.activeElement===el && el.selectionStart===0 && el.selectionEnd===el.value.length));
    await button(panel,"Copy note").click();
    await panel.getByText("Copied. Paste it into a private message to your agency outside the builder.",{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.noteCopies),[text,text]);
    await button(panel,"Close note").click();
    await panel.waitFor({state:"hidden"});
    assert.deepEqual(sent,[]);
  } finally {
    page.off("request",track);
    await page.evaluate(()=>{delete navigator.clipboard;delete window.noteCopies;});
  }
}

async function verifyManualDelivery(page,form,progress) {
  const pending=form.getByRole("combobox",{name:"What did you confirm?"});
  const pick=i=>form.getByLabel("Quiz answer").selectOption(String(i));
  const compare=async value=>{
    await form.getByLabel("Address from published app").fill(value);
    await button(form,"Compare address").click();
  };
  // The first result points to a practice address.
  assert.equal(await pending.count(),0);
  const requests=[];
  const track=req=>{if(req.method()!=="GET" || req.url().startsWith("https://overskill.com/")) requests.push(req.method());};
  const storage=()=>page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href]));
  const initial=await storage(),size=page.viewportSize();
  page.on("request",track);
  try {
    await pick(1);
    await compare(testBooking);
    await verifyLinkChecks(progress,"Published app",0,1,1);
    assert.equal(await pending.count(),0);
    await compare(testIntake);
    await verifyLinkChecks(progress,"Published app",1,0,1);
    assert.equal(await pending.inputValue(),"");
    await pending.selectOption("page");
    await progress.getByText(/· Right page only/).waitFor();
    const partial=await openAgencyNote(page,"Published app",[["Practice only"],["Address matches","Right page only"],["Unchecked"]]);
    assert.doesNotMatch(partial.text,/Client saw test/);
    await pending.selectOption("lead");
    await progress.getByText(/· Client saw test lead/).waitFor();
    assert.equal(await agencyNote(page).count(),0);
    await pick(2);
    assert.equal(await pending.count(),0);
    await compare(testBooking);
    assert.equal(await pending.inputValue(),"");
    await pending.selectOption("issue");
    const warning=progress.getByText("Hold traffic · 1 delivery issue",{exact:true});
    await warning.waitFor();
    await compare(testBooking);
    assert.equal(await pending.inputValue(),"issue");
    await compare(testIntake);
    assert.equal(await pending.count(),0);
    await warning.waitFor();
    await openAgencyNote(page,"Published app",[["Practice only"],["Address matches","Client saw test lead"],["Check address","Needs follow-up"]]);
    await compare(testBooking);
    assert.equal(await agencyNote(page).count(),0);
    assert.equal(await pending.inputValue(),"issue");
    await progress.scrollIntoViewIfNeeded();
    await snapshot(page,"agency-delivery-follow-up");
    await button(page,"Preview").click();
    await verifyLinkChecks(progress,"Preview",0,0,0);
    assert.equal(await pending.count(),0);
    assert.doesNotMatch(await progress.innerText(),/Your check|Client saw|Hold traffic/);
    await button(page,"Published app").click();
    await button(page,"Review quiz links").click();
    await button(page,"Review quiz links").click();
    await button(page,"Check a button address").click();
    await pick(2);
    assert.equal(await pending.inputValue(),"issue");
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:"reduce"});
    await progress.scrollIntoViewIfNeeded();
    await snapshot(page,"agency-delivery-warning");
    await verifyAgencyCopy(page,"Published app",[["Practice only"],["Address matches","Client saw test lead"],["Address matches","Needs follow-up"]],"agency-note-follow-up-phone");
    await pending.selectOption("booking");
    await progress.getByText(/· Client saw test booking/).waitFor();
    assert.doesNotMatch(await progress.innerText(),/Hold traffic/);
    await pending.scrollIntoViewIfNeeded();
    await snapshot(page,"agency-delivery-phone");
    assert.ok(await pending.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    const resolved=await openAgencyNote(page,"Published app",[["Practice only"],["Address matches","Client saw test lead"],["Address matches","Client saw test booking"]]);
    assert.doesNotMatch(resolved.text,/Needs follow-up|Right page only/);
    await compare(testBooking);
    assert.equal(await agencyNote(page).count(),0);
    assert.equal(await pending.inputValue(),"");
    await pending.selectOption("booking");
    await compare(testIntake);
    assert.equal(await pending.count(),0);
    assert.doesNotMatch(await progress.innerText(),/Client saw test booking/);
    await pick(1);
    assert.equal(await pending.inputValue(),"lead");
    await pending.selectOption("");
    assert.doesNotMatch(await progress.innerText(),/Client saw test lead/);
    const corrected=await openAgencyNote(page,"Published app",[["Practice only"],["Address matches"],["Check address"]]);
    assert.doesNotMatch(corrected.text,/Client saw test/);
    await button(corrected.panel,"Close note").click();
    assert.equal(await storage(),initial);
    assert.deepEqual(requests,[]);
  } finally {
    page.off("request",track);
    await page.emulateMedia({reducedMotion:null});
    await page.setViewportSize(size);
  }
}

async function verifyCampaignDomain(page,state,stage) {
  const firstRead=state.domainCalls.length;
  const tracked=state.trackedReads;
  await page.getByRole("button",{name:/Garden planner/}).click();
  await verifyCampaignConversation(page,true);
  if(stage==="connect") {
    // The publication is simulated. Only the creator's local address comparison
    // is exercised here. We don't visit a destination or verify a booking.
    const review=button(page,"Review quiz links");
    await review.click();
    const saved=page.getByRole("region",{name:"Saved quiz links"}).getByRole("listitem").first();
    const address=await saved.locator("code").innerText();
    assert.equal(address,"https://calendar.example.com/juniper");
    await button(page,"Check a button address").click();
    const form=page.getByRole("form",{name:"Check a button address"});
    const progress=page.getByRole("region",{name:"Link comparison progress"});
    const preview=button(page,"Preview"), published=button(page,"Published app");
    await published.click();
    assert.equal(await published.getAttribute("aria-pressed"),"true");
    assert.equal(await preview.getAttribute("aria-pressed"),"false");
    await form.getByRole("combobox",{name:"Quiz answer"}).selectOption("0");
    await form.getByRole("textbox",{name:"Address from published app"}).fill(address);
    await button(form,"Compare address").click();
    await verifyLinkChecks(progress,"Published app",0,0,1);
    await preview.click();
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    assert.equal(await published.getAttribute("aria-pressed"),"false");
    await form.getByRole("textbox",{name:"Address from preview"}).waitFor();
    await verifyLinkChecks(progress,"Preview",0,0,0);
    await published.click();
    await verifyLinkChecks(progress,"Published app",0,0,1);
    await verifyManualDelivery(page,form,progress);
    await review.click();
  }
  await button(page,"Custom domains").click();
  const dialog=page.getByRole("dialog",{name:"Custom domains"});
  const domainName=dialog.getByRole("textbox",{name:"Domain name"});
  const visit=dialog.getByRole("link",{name:"Visit site"});
  if(stage==="connect") {
    // Today's pack-only creator has no custom-domain slots. A later
    // explicit provider entitlement is simulated independently of payment.
    await dialog.getByText(/Buying build credits won’t add domains/).waitFor();
    assert.equal(await domainName.count(),0);
    assert.equal(await visit.count(),0);
    await snapshot(page,"campaign-domain-no-slot");
    await button(dialog,"Close domains").click();
    await checkOpenAction(page);
    assert.deepEqual(state.domainCalls.slice(firstRead),["GET /"]);
    state.hasDomainSlot=true;
    await button(page,"Custom domains").click();
    await domainName.fill(campaignHost);
    await dialog.getByRole("checkbox",{name:"I manage this domain"}).check();
    await button(dialog,"Connect domain").click();
    await dialog.getByText("CNAME",{exact:true}).first().waitFor();
    await dialog.getByText("proxy.overskill.app",{exact:true}).first().waitFor();
    assert.equal(await visit.count(),0);
    await snapshot(page,"campaign-domain-dns");
    await button(dialog,"Check status").click();
    await visit.waitFor();
    await button(dialog,"Make primary").click();
  }
  await dialog.getByText("Primary",{exact:true}).waitFor();
  assert.equal(await visit.evaluate(link=>link.href),"https://"+campaignHost+"/");
  assert.equal(await button(dialog,"Add another").count(),0);
  assert.ok(state.domainCalls.slice(firstRead).includes("GET /"));
  assert.ok(state.trackedReads>tracked);
  if(stage==="restart") {
    await page.setViewportSize({width:390,height:844});
    await snapshot(page,"campaign-domain-mobile");
    await page.setViewportSize({width:1360,height:920});
  }
  if(stage==="remove") {
    // Headless Chromium considers both tabs visible. Dispatch the visibility
    // events a tab switch would send, with a real second editor for removal.
    const other=await page.context().newPage();
    const visibility=hidden=>page.evaluate(hidden=>{
      if(hidden) Object.defineProperty(document,"hidden",{configurable:true,value:true});
      else delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },hidden);
    const refresh=button(dialog,"Refresh domains");
    const returnToDomains=async()=>{
      await page.bringToFront();
      await visibility(false);
      await refresh.waitFor();
      assert.equal(await visit.count(),0);
      assert.equal(await dialog.getByText(campaignHost,{exact:true}).count(),0);
      await dialog.getByRole("status").filter({hasText:"Domain settings may have changed"}).waitFor();
      assert.ok(await refresh.evaluate(el=>el===document.activeElement));
      await snapshot(page,state.domain?"campaign-domain-refresh":"campaign-domain-refresh-mobile");
      await page.keyboard.press("Enter");
    };
    try {
      await visit.focus();
      await visibility(true);
      await other.goto(page.url());
      await other.getByRole("button",{name:/Garden planner/}).click();
      await button(other,"Custom domains").click();
      const second=other.getByRole("dialog",{name:"Custom domains"});
      await second.getByText("Primary",{exact:true}).waitFor();
      const unchanged=state.domainCalls.length;
      await returnToDomains();
      await visit.waitFor();
      assert.equal(await visit.evaluate(link=>link.href),"https://"+campaignHost+"/");
      assert.deepEqual(state.domainCalls.slice(unchanged),["GET /","GET /73"]);
      await snapshot(page,"campaign-domain-unchanged");
      await page.setViewportSize({width:390,height:844});
      await visit.focus();
      await visibility(true);
      await other.bringToFront();
      await button(second,"Remove domain").click();
      await second.getByRole("textbox",{name:"Type the domain to confirm"}).fill(campaignHost);
      await button(second,"Confirm removal").click();
      await second.getByRole("textbox",{name:"Domain name"}).waitFor();
      assert.equal(await second.getByRole("link",{name:"Visit site"}).count(),0);
      assert.equal(state.domain,null);
      const removed=state.domainCalls.length;
      await returnToDomains();
      await domainName.waitFor();
      assert.equal(await visit.count(),0);
      assert.deepEqual(state.domainCalls.slice(removed),["GET /"]);
      await snapshot(page,"campaign-domain-after-return");
      await page.setViewportSize({width:1360,height:920});
    } finally { await other.close(); }
    assert.ok(state.domainCalls.includes("GET /73"));
    assert.deepEqual(state.domainCalls.filter(op=>!op.startsWith("GET ")),[
      "POST /","POST /73/check_status","POST /73/set_primary","DELETE /73",
    ]);
  }
  await button(dialog,"Close domains").click();
}

async function verifyStoppedCampaignEdits(page,state,appId) {
  // Sign back in after session retirement. Both edits target the same quiz,
  // which already has a confirmed publication from before the restart.
  await page.setViewportSize({width:1360,height:920});
  await page.getByRole("link",{name:"Continue securely"}).click();
  const reopen=()=>page.getByRole("button",{name:/Garden planner/}).click();
  await reopen();
  await checkOpenAction(page);
  const path="/api/workspace/apps/"+appId;
  const url="https://published.example.invalid/";
  const live=page.getByRole("dialog",{name:"Live version",exact:true});
  const visit=live.getByRole("link",{name:"Open live site",exact:true});
  state.stoppedEdits={
    job3:{prompt:"Add morning appointments",status:"failed"},
    job4:{prompt:"Show Saturday sessions",status:"cancelled"},
  };
  for(const [jobId,{prompt,status}] of Object.entries(state.stoppedEdits)) {
    if(status==="cancelled") await page.setViewportSize({width:390,height:844});
    const builds=state.builds;
    await page.locator("#edit-prompt").fill(prompt);
    await button(page,"Send app changes").click();
    const heading=page.getByRole("heading",{name:"Edit "+status,exact:true});
    await heading.waitFor();
    await page.reload();
    await reopen();
    await heading.waitFor();
    await page.getByRole("status").filter({hasText:/Your previous version may still be live\./}).waitFor();
    const {app}=await browserRead(page,path);
    assert.equal(app.id,appId);
    assert.equal(app.jobId,jobId);
    assert.equal(app.status.status,status);
    assert.doesNotMatch(JSON.stringify(app),/preview\.example\.invalid/,"stale preview must stay out of the returned app");
    assert.equal(app.unpublishedChanges,true);
    assert.equal(app.publishedUrl,null);
    assert.ok(await button(page,"Publish").isDisabled());
    assert.equal(await page.locator("iframe").count(),0,"a stopped edit has no new preview");
    assert.equal(await page.getByRole("link",{name:"Open preview in new tab"}).count(),0);
    assert.equal(await button(page,"Copy public link").count(),0);
    assert.equal(await button(page,"Open app").count(),0);
    await snapshot(page,"campaign-edit-"+status);

    const before=state.trackedReads;
    await button(page,"Check live site").click();
    await visit.waitFor();
    assert.equal(await visit.getAttribute("href"),url);
    assert.doesNotMatch(await live.innerText(),/latest edits are still in the draft/i);
    assert.equal(state.trackedReads,before+1);
    await snapshot(page,"campaign-live-after-"+status);
    state.releaseStatus="unavailable";
    await button(live,"Check again").click();
    await live.getByRole("alert").waitFor();
    assert.equal(await visit.count(),0);
    assert.ok(!(await live.innerText()).includes(url));
    state.releaseStatus="deployed";
    await button(live,"Check again").click();
    await visit.waitFor();
    assert.equal(await visit.getAttribute("href"),url);
    await button(live,"Close site check").click();
    assert.equal(state.builds,builds+1,"return and release checks must never retry an edit");
    assert.equal(state.publishes,1,"checking an earlier release never republishes");
  }
}

async function verifySecondCreator(second,first,owner,origin,firstWorkspace,state) {
  const appId=firstWorkspace.apps[0].id;
  const {purchase}=await browserRead(first,"/api/workspace/purchases");
  assert.ok(purchase.id && purchase.creditsGranted && purchase.readAvailable);
  await second.goto(origin+"/");
  await second.getByText("Continue securely").click();
  await second.setViewportSize({width:360,height:812});
  await button(second,"Create workspace").click();
  const review=second.getByRole("heading",{name:"Workspace setup needs review"});
  await review.waitFor();
  const current=await browserRead(second,"/api/workspace");
  assert.equal(current.setupStatus,"review");
  assert.equal(current.provisioned,false);
  await second.getByText(current.user.id,{exact:true}).waitFor();
  await checkSetupSidebar(second);
  assert.equal(await button(second,"Create workspace").count(),0);
  assert.equal(await button(second,"Buy existing pack").count(),0);
  assert.ok(await second.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await snapshot(second,"setup-review-mobile");
  await owner.goto(origin+"/admin");
  const row=owner.getByTestId("creator-row").filter({hasText:current.user.id});
  const locate=button(row,"Locate existing workspace"), recover=button(row,"Recover lost access");
  for (let attempt=0;attempt<2;attempt++) {
    await button(owner,"Creators").click();
    await locate.waitFor();
    assert.equal(await recover.count(),0);
    await locate.click();
    await recover.waitFor();
    assert.equal(state.calls.filter(p=>p==="partner/creators/lookup").length,attempt+1);
    assert.equal(state.calls.filter(p=>p.endsWith("/recover_api_key")).length,attempt);
    assert.equal((await browserRead(second,"/api/workspace")).setupStatus,"review");
    const dialog=owner.waitForEvent("dialog");
    const click=recover.click();
    const prompt=await dialog;
    assert.ok(prompt.message().includes(current.user.id));
    await prompt.accept();
    await click;
    if (!attempt) {
      // Core replaced the key, but the first response was lost. Locating
      // the new binding and explicit consent are both required again.
      await owner.getByRole("alert").filter({hasText:"No access change confirmed"}).waitFor();
      await button(second,"Check workspace status").click();
      await review.waitFor();
      await owner.getByRole("link",{name:"Reload settings"}).click();
    }
  }
  await row.getByText("Workspace · Ready",{exact:true}).waitFor();
  assert.equal(state.created,2);
  assert.equal(state.calls.filter(p=>p.endsWith("/recover_api_key")).length,2);
  assert.equal(state.secondKeyId,94);
  await button(second,"Check workspace status").click();
  await second.setViewportSize({width:1360,height:920});
  await second.getByRole("heading",{name:"Add credits. Bring your idea to life."}).waitFor();
  await button(second,"Buy existing pack").waitFor();
  await assertSession(second,origin);
  const other=await browserRead(second,"/api/workspace");
  assert.equal(other.user.id,current.user.id);
  assert.equal(other.user.email,"second@example.invalid");
  assert.notEqual(other.user.id,firstWorkspace.user.id);
  assert.ok(other.provisioned && !other.operator);
  assert.deepEqual(other.apps,[]);
  assert.doesNotMatch(JSON.stringify(other),/Garden planner|creator@example|child-fixture|renewed-fixture|second-fixture/);
  const empty=await browserRead(second,"/api/workspace/credits");
  assert.equal(empty.creditAccount.teamId,79);
  assert.equal(empty.balance.credits,0);

  assert.equal((await browserRead(second,"/api/workspace/apps/"+appId,404)).code,"app_not_found");
  const domains="/api/workspace/apps/"+appId+"/domains";
  assert.equal((await browserRead(second,domains,404)).code,"app_not_found");
  const denied=await second.evaluate(async ({path,id,domain})=>{
    const response=await fetch(path,{method:"POST",
      headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":id},
      body:JSON.stringify({action:"add",domain,confirm:true})});
    return response.status;
  },{path:domains,id:other.user.id,domain:campaignHost});
  assert.equal(denied,404);
  // The purchase endpoint always chooses the session's latest receipt and
  // accepts no identity selector. A direct receipt path is also unavailable.
  assert.deepEqual(await browserRead(second,"/api/workspace/purchases?id="+purchase.id),{purchase:null});
  assert.equal(await second.evaluate(async id=>(await fetch("/api/workspace/purchases/"+id)).status,purchase.id),404);
  const refused=await second.evaluate(async id=>{
    const response=await fetch("/api/workspace/generate",{method:"POST",
      headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":id},
      body:JSON.stringify({prompt:"Build a landing page"})});
    return [response.status,(await response.json()).code];
  },other.user.id);
  assert.deepEqual(refused,[402,"credits_required"]);
  assert.deepEqual((await browserRead(second,"/api/workspace")).apps,[]);

  const funded=await browserRead(first,"/api/workspace/credits");
  assert.equal(funded.creditAccount.teamId,78);
  assert.equal(funded.balance.credits,998);
  assert.deepEqual((await browserRead(first,"/api/workspace")).apps.map(app=>app.id),[appId]);
  assert.equal((await browserRead(first,"/api/workspace/purchases")).purchase.id,purchase.id);
  const report=await browserRead(owner,"/api/operator");
  assert.equal(report.total,3); // The admin and two creators. No account for the denied login.
  assert.deepEqual(report.members.filter(member=>member.state==="ready").map(member=>member.id).sort(),
    [firstWorkspace.user.id,other.user.id].sort());
}

const receiptCard=page=>page.locator('section[aria-labelledby="purchase-heading"]');
const whopLinks=page=>page.locator('a[href^="https://whop.com/"]');

// Current pack-funded Core contract. Keep spendable and pending amounts
// separate, including when the response is HTTP 200 but cannot be trusted.
function creatorMeter({paid,reversal,meter:{spent,held,fault,otherCredits=0}}) {
  const grant=paid && reversal!=="refunded"?1000:0;
  const spendable=grant+otherCredits-spent, reserved=paid?held:0;
  const metric=(value,source)=>({status:"known",value,unit:"credits",source});
  const now=Date.now(), through=new Date(now).toISOString();
  return {
    schema_version:1,team_id:fault==="foreign"?79:78,status:"ready",period:"30d",
    window:{from:new Date(now-30*86400000).toISOString(),through},observed_at:through,
    snapshot_consistency:"request_local_non_atomic",
    metrics:{
      gross_recorded_generation_debits:metric(spent,"credit_transaction_and_token_ledger_entry"),
      spendable:metric(spendable,"team_credit_balance_excluding_expired_sources"),
      reservations:metric(reserved,"credit_transaction_pending_reservations"),
      available_for_admission:metric(fault==="inconsistent"?spendable:spendable-reserved,"team_spendable_minus_pending_reservations"),
    },
    whop:null,auto_billing:{status:"not_reported",topup_enabled:null,tier_upgrade_enabled:null,overage_enabled:null},
    trial:{status:"requires_app_context"},refunds:{status:"not_reported"},net_charge:{status:"not_reported"},spending_cap:null,
  };
}

async function checkDraftHelp(page,link,drafts) {
  const here=page.url();
  assert.equal(await link.getAttribute("target"),"_blank");
  assert.match(await link.getAttribute("title"),/new tab/);
  const [guide]=await Promise.all([page.waitForEvent("popup"),link.click()]);
  try {
    await guide.getByRole("heading",{name:"How can we help?"}).waitFor();
    const answer=guide.locator("details").filter({hasText:"I paid just before the builder paused."});
    await answer.locator("summary").click();
    await answer.locator("p").waitFor();
    assert.match(await answer.locator("p").innerText(),/^No\. .*original receipt and balance.*Refresh purchase.*refund.*Builds and edits stay paused/);
    assert.equal(guide.url(),new URL("/help",here).href);
    assert.equal(await guide.evaluate(()=>window.opener===null && !document.referrer),true);
    for(const tab of [page,guide]){
      const state=await tab.evaluate(()=>JSON.stringify([location.href,localStorage,sessionStorage,history.state]));
      for(const text of drafts) assert.ok(!state.includes(text));
    }
  } finally { await guide.close(); }
  await page.bringToFront();
  assert.equal(page.url(),here);
}

async function verifyCreatorMeter(page,state) {
  const meter=state.meter, sidebar=page.locator("#workspace-balance");
  const amount=value=>sidebar.locator("strong").filter({hasText:new RegExp("^\\s*"+value+"(?:\\s*credits)?\\s*$","i")}).waitFor();
  const dialog=page.getByRole("dialog");
  const question=dialog.getByLabel("Question",{exact:true});
  const business=dialog.getByLabel("Business name");
  const booking=dialog.getByLabel("Booking or funnel URL");
  const destination="https://calendar.example.com/juniper";
  const draft="Grow the garden business this season?";
  const edit="What is your garden's next priority?";
  const submit=label=>button(dialog,label);
  await amount(750);
  await sidebar.filter({hasText:/available after holds/i}).filter({hasText:/1,000 before holds · 250 on hold/i}).waitFor();
  await button(page,"Credits & account").click();
  const summary=page.locator("#first-app-balance");
  await summary.filter({hasText:/available after holds/i}).filter({hasText:/750\s*credits/i}).waitFor();
  assert.match(await summary.innerText(),/1,000 before holds · 250 on hold/i);
  const creditsPanel=page.locator(".credit-account-notice");
  async function checkUsageWindow() {
    const through=creditsPanel.locator("time").nth(1);
    const iso=new Date(await through.getAttribute("datetime")).toISOString();
    assert.ok((await through.textContent()).endsWith(" at "+iso.slice(11,16)+" UTC"));
    assert.ok((await creditsPanel.textContent()).includes("Usage can appear after a build finishes, even when no credits are on hold. Refresh here before starting more work."));
  }
  await checkUsageWindow();
  // With no pending holds, even a small remaining credit or debt must
  // agree with the detailed meter. These are exact binary fractions.
  for(const sign of [1,-1]) {
    Object.assign(meter,{held:0,spent:1000-sign/4096});
    await button(page,"Refresh balance").click();
    const shown=(sign/4096).toLocaleString("en-US",{maximumSignificantDigits:15});
    await amount(shown);
    assert.ok((await summary.innerText()).includes(shown));
    assert.ok((await page.locator(".credit-account-notice").textContent()).includes(shown+" credits"));
    await checkUsageWindow();
  }
  Object.assign(meter,{held:250,spent:0});
  await button(page,"Refresh balance").click();
  await amount(750);
  await button(page,"Build your first app").click();
  await button(page,"Use Project fit quiz").click();
  await business.fill("Garden planner");
  await question.fill(draft);
  await booking.fill(destination);

  // A positive check on entry is no substitute for checking again on POST.
  // A definitive refusal must neither consume a slot nor leave a retry hold.
  async function refuseAndRecover(fault,editing=false) {
    const before=await browserRead(page,"/api/workspace");
    const label=editing?"Apply changes":"Build from template";
    const held=fault==="reserved", reversed=fault==="reversed";
    meter.fault=fault;
    if(held) meter.held=1000-meter.spent+(editing?10:0);
    if(reversed) state.reversal="refunded";
    let recoveryReads=0;
    const observe=req=>{if(new URL(req.url()).pathname==="/api/workspace/build-receipt") recoveryReads++;};
    page.on("request",observe);
    const [reply]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/api/workspace/generate") && r.request().method()==="POST"),
      page.waitForResponse(r=>r.url().endsWith("/api/workspace/credits")),
      submit(label).click(),
    ]);
    assert.equal(reply.status(),reversed?402:held?409:503);
    const body=await reply.json();
    assert.equal(body.code,reversed?"credits_required":held?"credits_reserved":"credits_unavailable");
    assert.match(body.error,/No build was requested/);
    const requestId=reply.request().postDataJSON().requestId;
    const refresh=button(dialog,"Refresh credits");
    await refresh.waitFor();
    const belowZero="Your workspace balance is below zero.";
    await dialog.getByRole("status").filter({hasText:reversed?belowZero:held?/reserved for work in progress/i:/balance is unavailable/i}).waitFor();
    if(held && editing) {
      await amount(-10);
      assert.ok(!(await dialog.innerText()).includes(belowZero));
    }
    page.off("request",observe);
    assert.equal(recoveryReads,0);
    assert.ok(await submit(label).isDisabled());
    assert.ok(await question.isEditable());
    assert.equal(await question.inputValue(),editing?edit:draft);
    assert.equal(await business.inputValue(),"Garden planner");
    assert.equal(await booking.inputValue(),destination);
    assert.equal(await page.locator("#submission-check").count(),0);
    assert.equal(await page.evaluate(id=>sessionStorage.getItem("open-overskill:build:"+id),before.user.id),null);
    const missing=await browserRead(page,"/api/workspace/build-receipt?requestId="+requestId,404);
    assert.equal(missing.code,"receipt_unavailable");
    const after=await browserRead(page,"/api/workspace");
    assert.deepEqual(after.limits,before.limits);
    assert.deepEqual(after.apps,before.apps);
    assert.equal(state.calls.filter(p=>p==="generation_queue").length,editing?1:0);
    if(reversed) {
      // Inspect the reversed receipt in a second tab without discarding the draft.
      await amount(-260);
      const tab=await page.context().newPage();
      try {
        await tab.goto(new URL("/workspace",page.url()).href);
        await button(tab,"Review credits & account").waitFor();
        assert.ok((await tab.locator("body").innerText()).includes(belowZero));
        assert.equal(await button(tab,"View existing credit packs").count(),0);
        await button(tab,"Review credits & account").click();
        await tab.locator("#purchase-heading").filter({hasText:"Payment reversed"}).waitFor();
        await verifyOriginalReceipt(tab,state);
        await tab.getByText(/Check unexpected charges with support before buying another pack\./).first().waitFor();
        assert.equal(await tab.getByRole("link",{name:"Review billing help",exact:true}).getAttribute("href"),"/help#negative-balance");
        const credits=await browserRead(tab,"/api/workspace/credits");
        assert.equal(credits.balance.credits,-260);
        assert.equal(credits.meter.metrics.gross_recorded_generation_debits.value,260);
        assert.equal(await whopLinks(tab).count(),0);
        await tab.getByRole("link",{name:"Review billing help",exact:true}).click();
        const guidance=tab.locator("#negative-balance");
        await guidance.getByRole("heading",{name:"Why is my balance below zero?"}).waitFor();
        assert.match(await guidance.innerText(),/pending holds.*spendable balance.*before buying another pack/s);
        assert.match(await guidance.innerText(),/New builds and edits pause.*saved apps and receipts.*published app offline/s);
        assert.match(await guidance.innerText(),/Don’t pay again.*original purchase.*agency privately.*below zero reduces the credits available from a later pack/s);
      } finally { await tab.close(); }
      meter.otherCredits=1000; // Separate funding leaves the original receipt reversed.
    }
    meter.fault=null;
    meter.held=editing?0:250;
    await refresh.click();
    await dialog.locator('button[type="submit"]:enabled').waitFor();
    assert.equal(await question.inputValue(),editing?edit:draft);
    assert.equal(state.builds,editing?1:0);
  }
  await refuseAndRecover("foreign");
  await refuseAndRecover("inconsistent");
  await refuseAndRecover("reserved");
  await submit("Build from template").click();
  await amount(700);
  assert.equal(state.builds,1);
  await button(page,"Your apps").click();
  const saved=page.getByRole("button",{name:/Garden planner/});
  await saved.waitFor();
  // An explicit check can report a running job without dispatching another one.
  const check=button(page,"Refresh saved apps");
  await Promise.all([page.waitForResponse(r=>r.url().includes("/api/workspace/apps/") && r.request().method()==="GET"),check.click()]);
  await saved.getByText("Building",{exact:true}).waitFor();
  assert.equal(state.builds,1);
  // Finish while the dashboard has stopped polling. Reopening that same job
  // must refresh the newly settled balance without a manual credits read.
  Object.assign(meter,{spent:260,held:0,running:false});
  await saved.click();
  await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
  await amount(740);
  // Another job reserves the remaining balance during an agency outage.
  // A restored plan cannot make those credits spendable or lose this edit.
  await page.locator("#edit-prompt").fill("Keep this unsent change");
  state.status="approval_required";
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await page.getByRole("heading",{name:"This builder is read-only"}).waitFor();
  meter.held=740;
  state.status="active";
  const [receipt]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith("/api/workspace/purchases") && r.request().method()==="GET"),
    button(page,"Refresh access").click(),
  ]);
  assert.equal((await receipt.json()).purchase.receiptId,state.purchaseId);
  await amount(0);
  await sidebar.filter({hasText:/740 before holds · 740 on hold/i}).waitFor();
  assert.ok(await button(page,"Send app changes").isDisabled());
  assert.equal(await page.locator("#edit-prompt").inputValue(),"Keep this unsent change");
  assert.equal(state.builds,1);
  await snapshot(page,"agency-resumed-with-holds");
  await button(page,"Credits & account").click();
  await page.getByRole("button",{name:/^Return to Garden planner/}).click();
  await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
  assert.equal(await page.locator("#edit-prompt").inputValue(),"Keep this unsent change");
  assert.ok(await button(page,"Send app changes").isDisabled());
  assert.equal(state.builds,1);
  meter.held=0;
  await button(page,"Refresh credits").click();
  await amount(740);
  assert.ok(await button(page,"Send app changes").isEnabled());
  await page.locator("#edit-prompt").fill("");
  await button(page,"Edit campaign").click();
  await question.fill(edit);
  await checkGenerationNotice(submit("Apply changes"), false);
  await refuseAndRecover("reserved",true);
  await refuseAndRecover("reversed",true);
  await amount(740);
  await submit("Apply changes").click();
  await sidebar.filter({hasText:/740 before holds · 740 on hold/i}).waitFor();
  // Zero available during work is temporary. A completed edit that uses
  // the final credit must offer funding while preserving the saved preview.
  await button(page,"Your apps").click();
  await saved.getByText("Building",{exact:true}).waitFor();
  meter.running=false;
  await check.click();
  await saved.getByText("Draft",{exact:true}).waitFor();
  await amount(0);
  assert.equal(state.builds,2);
  assert.doesNotMatch(await sidebar.innerText(),/on hold|available after holds/i);
  await saved.click();
  await button(page,"View existing credit packs").waitFor();
  await amount(0);
  assert.doesNotMatch(await sidebar.innerText(),/on hold|available after holds/i);
  await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
  await page.locator("#edit-prompt").fill("Another change");
  assert.ok(await button(page,"Send app changes").isDisabled());
  assert.ok(await button(page,"Edit campaign").isDisabled());
  assert.ok(await button(page,"Publish").isEnabled());
  await button(page,"View existing credit packs").click();
  await button(page,"Buy existing pack").waitFor();
  await checkDraftHelp(page,receiptCard(page).getByRole("link",{name:"Get billing help"}),["Another change"]);
  await page.getByRole("navigation",{name:"Workspace"}).getByRole("button",{name:/Your apps/}).click();
  await saved.click();
  await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
  assert.equal(await page.locator("#edit-prompt").inputValue(),"Another change");
  assert.ok(await button(page,"Send app changes").isDisabled());
  const credits=await browserRead(page,"/api/workspace/credits");
  assert.equal(credits.meter.metrics.gross_recorded_generation_debits.value,1000);
  assert.equal(credits.meter.metrics.reservations.value,0);
  assert.equal(credits.balance.credits,0);
  assert.equal(state.calls.filter(p=>p==="generation_queue").length,2);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,2); // One quote decline and one confirmed purchase.
  assert.ok(!state.calls.includes("usage"),"An invalid meter must not fall back to a legacy balance");
}

async function verifyInstallationDraft(owner,offer,fixture) {
  const draft=offer.getByRole("region",{name:"Draft for sales@overskill.com"});
  assert.match(await offer.innerText(),/requires two consenting clients.*buy a pack with approval.*Pack review.*save and try a quiz for free.*Quiz only/);
  assert.match(await draft.innerText(),/Leave out passwords, API keys, payment details and client information/);
  const email=draft.getByRole("link",{name:"Open email draft"});
  const copy=button(draft,"Copy message");
  const requests=[], copied=[];
  const watch=req=>requests.push(req.method()+" "+req.url());
  owner.on("request",watch);
  try {
    await owner.evaluate(()=>{
      window.draftCopies=[];
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{
        if(window.denyCopy) throw Error("Clipboard unavailable");
        window.draftCopies.push(text);
      }}});
    });
    // Change just one option at a time. Each change must retire the previous
    // confirmation. Only fixed questions belong in an unsigned sales draft.
    for(const [subscriber,two] of [[false,false],[true,false],[true,true],[false,true]]) {
      const plan=offer.getByRole("radio",{name:subscriber?"I already subscribe to Overskill":"I’m comparing plans"});
      const clients=offer.getByRole("radio",{name:two?"Two clients":"One client"});
      if(copied.length) {
        await plan.check();
        await clients.check();
      }
      assert.ok(await plan.isChecked() && await clients.isChecked());
      assert.equal(await draft.getByRole("status").innerText(),"");
      const subject=subscriber?"White label for an existing subscription":"White label eligibility";
      const opening=subscriber?"We already subscribe to Overskill. Does our current plan qualify for white label?"
        :"Which plan would our agency need for white label?";
      const question=two
        ?"Could our agency qualify for a supervised pilot with two clients and a separate administrator? How do we confirm consent for Pack review and Quiz only? Who handles billing and refunds?"
        :"We’re planning for one client. What can we try locally while we look for a second client?";
      const text=await draft.locator('p[aria-live="polite"]').innerText();
      assert.equal(text,opening+" "+question+" Please reply with the exact agency workspace number, price, renewal and cancellation terms, domain setup, and how to get approval and activate it before installation.");
      assert.equal(await email.getAttribute("href"),
        "mailto:sales@overskill.com?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(text));
      await owner.evaluate(()=>{window.denyCopy=true;});
      await copy.click();
      await draft.getByText("Select the message above and copy it manually.").waitFor();
      assert.deepEqual(await owner.evaluate(()=>window.draftCopies),copied);
      if(subscriber && two) await snapshot(owner,fixture?"first-agency-hosting-mobile":"first-agency-demo-mobile");
      await owner.evaluate(()=>{window.denyCopy=false;});
      await copy.click();
      await draft.getByText("Message copied. Nothing was sent.").waitFor();
      copied.push(text);
      assert.deepEqual(await owner.evaluate(()=>window.draftCopies),copied);
    }
    assert.deepEqual(requests,[]);
  } finally {
    owner.off("request",watch);
    await owner.evaluate(()=>{delete navigator.clipboard;delete window.draftCopies;delete window.denyCopy;});
  }
}

async function verifySalesDraft(owner, pending) {
  const subject=pending?"White label activation":"White label eligibility";
  const message=pending
    ? "Please confirm activation and the approved number of creators for operator workspace 45. What steps remain before I invite clients?"
    : "Please confirm whether operator workspace 45 qualifies for white label. Which plan and terms apply, and how many creators can I invite?";
  const draft=owner.getByRole("region",{name:"Draft for sales@overskill.com"});
  await draft.getByText(message,{exact:true}).waitFor();
  const email=draft.getByRole("link",{name:"Open email draft"});
  assert.equal(await email.getAttribute("href"),
    "mailto:sales@overskill.com?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(message));
  const requests=[];
  const watch=req=>requests.push(req.method());
  owner.on("request",watch);
  try {
    await owner.evaluate(deny=>{
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{
        if(deny) throw Error();
        window.copiedDraft=text;
      }}});
    },pending);
    await button(draft,"Copy message").click();
    if(pending) await draft.getByText("Select the message above and copy it manually.").waitFor();
    else {
      await draft.getByText("Message copied. Nothing was sent.").waitFor();
      assert.equal(await owner.evaluate(()=>window.copiedDraft),message);
    }
    assert.deepEqual(requests,[]);
  } finally {
    owner.off("request",watch);
    await owner.evaluate(()=>{delete navigator.clipboard;delete window.copiedDraft;});
  }
}

async function verifyOperatorOffer(owner,state) {
  const size=owner.viewportSize();
  await owner.setViewportSize({width:375,height:920});
  const ultra="https://www.overskill.com/account/billing/white_label/45";
  const check=button(owner,"Check activation");
  const planLinks=owner.getByRole("link",{name:/Review billing|Review Ultra/});
  // A verified team in the response cannot make a generic or altered link safe.
  for (const upgrade_url of [
    "https://www.overskill.com/checkout?billing=monthly&plan=ultra_s1_25k_monthly",
    ultra.replace("/45","/999"),
    ultra+"?team_id=999",
    ultra.replace("www.overskill.com","untrusted.example.invalid"),
    [ultra],
  ]) {
    state.offer={upgrade_url};
    await check.click();
    await owner.getByText(/No verified link is available/).waitFor();
    assert.equal(await planLinks.count(),0);
    assert.equal((await browserRead(owner,"/api/operator")).upgradeUrl,undefined);
  }
  state.offer={upgrade_url:ultra,sales_email:"untrusted@example.invalid"};
  await check.click();
  const review=owner.getByRole("link",{name:"Review Ultra"});
  await review.waitFor();
  assert.equal(await review.getAttribute("href"),ultra);
  assert.equal((await browserRead(owner,"/api/operator")).upgradeUrl,ultra);
  const guidance=await owner.locator("main").innerText();
  assert.match(guidance,/administrator of workspace 45.*select it first.*different or new workspace.*stop and contact support/);
  assert.match(guidance,/Don’t pay twice/);
  assert.match(guidance,/restore the agency plan first.*verify their account and renew access/);
  await verifySalesDraft(owner,false);
  await snapshot(owner,"operator-eligibility-mobile");

  // A different operator workspace must clear the earlier draft and every billing link.
  state.offer={team_id:999,upgrade_url:ultra};
  await check.click();
  await owner.getByRole("alert").filter({hasText:"Contact support before paying again."}).waitFor();
  assert.equal(await owner.locator('a[href^="mailto:"],a[href^="https://www.overskill.com"]').count(),0);
  assert.doesNotMatch(await owner.locator("main").innerText(),/999|workspace 45|Draft for sales/i);
  state.offer={upgrade_url:"https://www.overskill.com/account/billing"};
  await owner.reload();
  const billing=owner.getByRole("link",{name:"Review billing"});
  await billing.waitFor();
  await owner.getByRole("heading",{name:"Check this workspace’s billing"}).waitFor();
  const help=owner.locator("summary").filter({hasText:"unsure about your plan"});
  await help.waitFor();
  assert.equal(await owner.getByRole("link",{name:"Open email draft"}).count(),0);
  assert.match(await owner.locator("main").innerText(),/pending payments.*Don’t pay twice.*same workspace.*Check activation/);
  assert.ok((await billing.boundingBox()).y < (await help.boundingBox()).y);
  await snapshot(owner,"operator-review-billing-mobile");
  await help.focus();
  await help.press("Enter");
  await verifySalesDraft(owner,false);
  assert.equal(await review.count(),0);
  state.offer={upgrade_url:ultra};
  state.operatorPlan="enterprise";
  state.status="approval_required";
  await check.click();
  await owner.getByText("Operator workspace 45 · enterprise",{exact:false}).waitFor();
  await verifySalesDraft(owner,true);
  assert.equal(await owner.getByRole("link",{name:/Review billing|Review Ultra/}).count(),0);
  await snapshot(owner,"operator-approval-mobile");
  await owner.setViewportSize(size);
  delete state.offer;
}

// The original buyer can come back through the agency's sign-in link without
// the provider's return query or any reminder from the checkout tab.
async function verifyOrderReview(page,state,heading) {
  const card=receiptCard(page);
  await card.getByRole("heading",{name:heading,exact:true}).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(),/Finish your credit purchase|Choose an existing Overskill pack|Review and pay on Whop|Try a template before buying|Continue to Whop to pay|Add credits\. Bring your idea to life/);
  assert.equal(await page.locator("#credit-packs").count(),0);
  assert.equal(await whopLinks(page).count(),0);
  assert.equal(await button(page,"Continue on Whop").count(),0);
  await verifyOriginalReceipt(page,state,"/help#payment-pending");
  assert.match(await card.innerText(),/Don’t pay again/);
  await button(card,"Refresh purchase").waitFor();
}

async function verifyBuilderCheckoutHold(page,owner,state,open) {
  // An operator lapse is independent of the local pause toggle. Leave the
  // receipt pending and verify that both the browser and API stop offering it.
  state.status="contact_sales";
  await owner.goto(new URL("/admin",owner.url()).href);
  await owner.getByRole("heading",{name:"Check this workspace’s billing"}).waitFor();
  await button(page,"Refresh limits").click();
  await page.getByRole("heading",{name:"This builder is read-only"}).waitFor();
  await page.getByRole("heading",{name:"Checkout on hold"}).waitFor();
  assert.equal(await whopLinks(page).count(),0);
  assert.equal(await button(page,"Buy existing pack").count(),0);
  const held=await browserRead(page,"/api/workspace/purchases");
  assert.equal(held.purchase.receiptId,state.purchaseId);
  assert.equal(held.purchase.checkoutUrl,null);
  assert.equal((await browserRead(page,"/api/workspace/packs")).checkoutAvailable,false);
  assert.doesNotMatch(await page.locator("body").innerText(),/Review billing|Ultra|contact_sales|Operator workspace/);
  await page.reload();
  await page.getByRole("heading",{name:"Checkout on hold"}).waitFor();
  assert.equal(await whopLinks(page).count(),0);
  await snapshot(page,"agency-read-only-receipt");
  state.status="active";
  await button(owner,"Check activation").click();
  await owner.getByText("Operator access confirmed").waitFor();
  await button(page,"Refresh access").click();
  await whopLinks(page).waitFor();
  assert.equal(await whopLinks(page).getAttribute("href"),"https://whop.com/checkout/fixture");
  assert.equal((await browserRead(page,"/api/workspace/purchases")).purchase.receiptId,state.purchaseId);

  // The client checks again in two tabs. The pending read saves first, but
  // the other response reports progress on the very same order.
  const tab=await page.context().newPage();
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const origin=new URL(page.url()).origin;
  const timer=setTimeout(()=>entered.reject(Error("Expected a concurrent receipt refresh")),15000);
  try {
    await tab.goto(origin+"/help");
    const confirm=page.waitForResponse(r=>r.url()===origin+"/api/workspace/purchases");
    state.processing=true;
    state.beforeReceipt=()=>{delete state.beforeReceipt;entered.resolve();return release.promise;};
    await button(page,"Refresh purchase").click();
    await entered.promise;
    state.status="contact_sales";
    state.processing=false;
    const older=(await browserRead(tab,"/api/workspace/purchases?refresh=other")).purchase;
    assert.equal(older.purchaseStatus,"pending");
    assert.equal(older.receiptId,held.purchase.receiptId);
    assert.equal(older.checkoutUrl,null);
    state.status="active";
    state.processing=true;
    release.resolve();
    const latest=(await (await confirm).json()).purchase;
    assert.equal(latest.id,older.id);
    assert.equal(latest.purchaseStatus,"processing");
    assert.equal(latest.checkoutUrl,null);
    await verifyOrderReview(page,state,"Payment processing");
    await snapshot(page,"agency-concurrent-confirmation");
    const fresh=await open(375);
    try {
      await fresh.goto(origin+"/workspace");
      await fresh.getByRole("link",{name:"Continue securely"}).click();
      await verifyOrderReview(fresh,state,"Payment processing");
      await fresh.waitForURL(origin+"/workspace");
      await button(fresh,"Resume quiz").waitFor();
      await snapshot(fresh,"agency-processing-sign-in");
      await fresh.getByRole("navigation",{name:"Workspace"}).getByRole("button",{name:/Your apps/}).click();
      await button(fresh,"Review purchase").waitFor();
      assert.equal(await button(fresh,"View existing credit packs").count(),0);
      await button(fresh,"Review purchase").click();
      await verifyOrderReview(fresh,state,"Payment processing");
      state.delayedPayment="failed";
      await button(fresh,"Refresh purchase").click();
      await verifyOrderReview(fresh,state,"Payment failed");
      await fresh.getByRole("link",{name:"Review purchase",exact:true}).press("Enter");
      await fresh.waitForFunction(()=>document.activeElement?.id==="purchase-heading");
      await snapshot(fresh,"agency-failed-payment");
    } finally {
      delete state.delayedPayment;
      await fresh.context().close();
    }
  } finally {
    state.status="active";
    state.processing=false;
    delete state.beforeReceipt;
    clearTimeout(timer);
    release.resolve();
    await tab.close();
  }
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
}
async function verifyBuilderEditHold(page,state) {
  // Simulate a lapse after the funded editor has loaded. The write is refused
  // before reservation. It must not leave a recovery reference or lose the draft.
  const before=await browserRead(page,"/api/workspace");
  state.status="approval_required";
  const refusal=page.waitForResponse(r=>r.url().endsWith("/api/workspace/generate") && r.request().method()==="POST");
  await button(page,"Send app changes").click();
  assert.equal((await refusal).status(),403);
  await page.getByRole("heading",{name:"This builder is read-only"}).waitFor();
  assert.ok(await button(page,"Send app changes").isDisabled());
  assert.ok(await button(page,"Publish").isDisabled());
  assert.equal(await page.locator("#submission-check").count(),0);
  assert.equal(await page.evaluate(id=>sessionStorage.getItem("open-overskill:build:"+id),before.user.id),null);
  assert.equal(await page.locator("#edit-prompt").inputValue(),"Add a calendar");
  const held=await browserRead(page,"/api/workspace");
  assert.deepEqual(held.limits,before.limits);
  assert.deepEqual(held.apps.map(a=>a.id),before.apps.map(a=>a.id));
  assert.deepEqual(held.templates,[]);
  assert.equal(state.builds,1); assert.equal(state.publishes,0);
  await snapshot(page,"agency-read-only-editor");
  state.status="active";
  await button(page,"Refresh access").click();
  await page.locator("#workspace-restriction").waitFor({state:"hidden"});
  assert.equal(await page.locator("#edit-prompt").inputValue(),"Add a calendar");
}
async function verifyOriginalReceipt(page,state,help="/help") {
  const card=receiptCard(page);
  const value=label=>card.locator("dt").filter({hasText:label}).locator("..").locator("dd");
  assert.equal((await value("Receipt reference").innerText()).trim(),state.purchaseId);
  assert.match(await value("Original price").innerText(),/\$10\.00/);
  assert.match(await value("Original pack").innerText(),/1,?000/);
  assert.ok((await value("Requested (UTC)").innerText()).trim());
  assert.equal(await card.getByRole("link",{name:"Get billing help"}).getAttribute("href"),help);
  assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
}

// Commit the operation in simulated Core. Recovery tests drop the connection
// before the starter sees a response. The draft test uses a normal receipt.
const digest=value=>createHash("sha256").update(value).digest("hex");
function sortedBody(value) {
  if(Array.isArray(value)) return value.map(sortedBody);
  if(!value || typeof value!=="object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,sortedBody(value[k])]));
}
function acceptOperation(req,res,state,kind,body,appId) {
  const key=req.headers["idempotency-key"];
  assert.equal(req.method,"POST");
  assert.ok(req.headers["x-api-key"]==="child-fixture");
  assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key));
  assert.ok(!state.operations.has(kind),"Duplicate billable write");
  assert.ok(![...state.operations.values()].some(op=>op.key===key),"Reused operation key");
  const target=kind==="build"?null:appId;
  if(kind==="deploy") {
    if(state.agencyPilot) {
      const reviewed=verifiedPreview("job2");
      assert.deepEqual(body,{track_deployment:true,expected_job_id:"job2",
        expected_preview_verification_id:String(reviewed.preview_verification_id),expected_source_digest:reviewed.source_digest});
    } else assert.deepEqual(body,{track_deployment:true});
  } else {
    assert.equal(body.app_id??null,target);
    if(state.firstBuildChoice==="refresh") {
      assert.equal(kind,"build");
      const copy=JSON.parse(body.prompt.split("\n").at(-1));
      assert.equal(copy.question,pilotQuiz.revised);
      assert.equal(copy.destination,"https://book.example.com/new-project");
    } else if(["resume","adopt"].includes(state.firstBuildChoice)) {
      assert.ok(["build","edit"].includes(kind));
      const copy=JSON.parse(body.prompt.split("\n").at(-1));
      assert.equal(copy.question,kind==="build"?pilotQuiz.question:pilotQuiz.revised);
      assert.equal(copy.destination,pilotQuiz.destination);
    } else assert.equal(body.prompt,kind==="build"?"Garden planner":"Add a calendar");
    if(state.draft) {
      assert.equal(body.required_preview,"inline_v1");
      assert.equal(body.required_model_policy,state.agencyPilot?"lite_low_v1":undefined);
    }
    if(state.agencyPilot) {
      assert.equal(kind,state.builds===1?"build":"edit");
      // Edits retain the saved app model. Only creation sets it.
      assert.equal(body.ai_model,kind==="build"?"overskill-lite":undefined);
      assert.equal(body.thinking_effort,"low");
    }
  }
  const receipt={schema:"creator_operation_v1",kind,state:"accepted",binding_id:21,team_id:78,
    key_sha256:digest(key),payload_sha256:digest(JSON.stringify([kind,target,sortedBody(body)])),
    app_id:appId,job_id:kind==="deploy"?null:state.draft?.jobId ?? "job"+state.builds,
    message_id:kind==="deploy"?null:100+state.builds,deployment_id:kind==="deploy"?56:null};
  if(kind==="deploy" && state.declinePublication) {
    receipt.state="rejected";
    receipt.deployment_id=null;
    state.operations.set(kind,{key,receipt,reads:0,visible:false});
    res.writeHead(422,{"Content-Type":"application/json","Cache-Control":"private, no-store"});
    return res.end(JSON.stringify({error:"The publish request was not queued."}));
  }
  state.operations.set(kind,{key,receipt,reads:0,visible:false});
  if(state.conflictingReply) {
    // Simulate a queue acknowledgement accompanied by a refusal. Sending
    // another write here could create two bills or two public releases.
    const reference=kind==="build" ? {job_id:receipt.job_id} :
      kind==="edit" ? {app_id:appId,message_id:receipt.message_id} : {deployment_id:receipt.deployment_id};
    res.writeHead(422,{"Content-Type":"application/json","Cache-Control":"private, no-store"});
    return res.end(JSON.stringify({error:"declined",...reference}));
  }
  if(state.draft) {
    res.writeHead(202,{"Content-Type":"application/json","Cache-Control":"private, no-store"});
    // Core acknowledges the tracked publication separately from the saved
    // operation receipt. Only the subsequent status read can confirm the URL.
    if(kind==="deploy") return res.end(JSON.stringify({
      deployment_id:receipt.deployment_id,status:"queued",tracking:"request-v1",
      status_url:"/api/v1/managed_apps/"+appId+"/status?deployment_id="+receipt.deployment_id,
    }));
    return res.end(JSON.stringify({...receipt,status:"queued"}));
  }
  res.destroy();
}
function readOperation(req,res,state,kind,raw,send) {
  const op=state.operations.get(kind);
  assert.ok(op,"No write for this receipt");
  assert.equal(req.method,"GET");
  assert.ok(req.url==="/api/v1/creator_operation_receipts/"+kind && !raw);
  assert.ok(req.headers["x-api-key"]==="child-fixture" && req.headers["idempotency-key"]===op.key);
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("Vary","X-API-Key, Idempotency-Key");
  op.reads++;
  if(op.visible) return send(op.receipt);
  if(state.conflictingReply) {
    return send({...op.receipt,state:"rejected",status:"queued",app_id:null,
      job_id:null,message_id:null,deployment_id:null});
  }
  if(kind==="build") return send({},404);
  return send({...op.receipt,state:"submitting",job_id:null,message_id:null,deployment_id:null});
}

async function continueFromReceipt(page,state) {
  await page.getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
  await button(page,"Build your first app").waitFor();
  await page.getByText(state.purchaseId,{exact:true}).waitFor();
  assert.equal(await whopLinks(page).count(),0);
  await button(page,"Build your first app").click();
}

// Exercise the same authenticated mutation boundary even when a supervised
// workspace intentionally offers no button for the action.
function pilotRefusal(page,userId,path,input,action) {
  return workspaceRefusal(page,userId,path,input,"supervised_"+action+"_closed");
}
async function workspaceRefusal(page,userId,path,input,code) {
  const result=await page.evaluate(async ({userId,path,input})=>{
    const reply=await fetch("/api/workspace/"+path,{method:"POST",
      headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":userId},
      body:JSON.stringify(input)});
    return {status:reply.status,code:(await reply.json()).code};
  },{userId,path,input});
  assert.deepEqual(result,{status:403,code});
}

async function verifyWaitingForPayment(page,state) {
  const card=receiptCard(page);
  await card.getByRole("heading",{name:"Waiting for payment confirmation",exact:true}).waitFor();
  assert.equal(await page.getByRole("link",{name:"Review purchase",exact:true}).getAttribute("href"),"#purchase-heading");
  await verifyOriginalReceipt(page,state,"/help#payment-pending");
  assert.match(await card.innerText(),/Don’t pay again/);
  await button(card,"Refresh purchase").waitFor();
  assert.equal(await whopLinks(page).count(),0);
  for(const label of ["Continue on Whop","Buy existing pack","Build your first app","View balance"]) {
    assert.equal(await button(page,label).count(),0,label);
  }
  assert.doesNotMatch(await page.locator("body").innerText(),/Checkout ready|Choose an existing Overskill pack|Review and pay on Whop|Continue to Whop to pay|Finish your credit purchase/);
  assert.equal(await page.locator("#credit-packs").count(),0);
}

// Run the operator's actual command against the same stopped, signed volume
// the browser used. Even a successful local match must not consume a slot.
function checkPilotOffer(command,env,expected) {
  const dir=env.OPEN_OVERSKILL_DATA_DIR;
  const files=()=>readdirSync(dir).sort().map(name=>[name,
    createHash("sha256").update(readFileSync(join(dir,name))).digest("hex")]);
  const before=files();
  const result=spawnSync(process.execPath,[...command,"check","--offer"],{env,encoding:"utf8",timeout:15000});
  assert.ifError(result.error);
  assert.deepEqual(files(),before,"Checking a proposed step must leave the client volume intact");
  const rejected=expected.startsWith("offer_");
  assert.deepEqual(JSON.parse(result.stdout),rejected ? {ok:false,reason:expected} :
    {ok:true,command:"check",offer:{stage:expected,localMatch:true,remoteChecked:false}});
  assert.equal(result.status,rejected?1:0);
}

const pilotQuiz={title:"First appointment",question:"Which project should we start?",revised:"Which project needs a calendar?",destination:"https://book.example.com/project"};
async function saveFirstQuiz(page,state) {
  assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,0);
  await button(page,"Try a template").click();
  await button(page,"Use "+pilotQuiz.title).click();
  const editor=page.getByRole("dialog");
  await editor.getByLabel("Business name").fill("Northwind Design");
  await editor.getByLabel("Question",{exact:true}).fill(pilotQuiz.question);
  await editor.getByLabel("Booking or funnel URL").fill(pilotQuiz.destination);
  await button(editor,"Save & review credits").click();
  await button(page,"Resume quiz").waitFor();
  state.savedQuiz=(await browserRead(page,"/api/workspace")).quizDraft;
  assert.equal(state.savedQuiz.title,pilotQuiz.title);
  assert.ok(state.savedQuiz.revision);
  assert.equal(state.builds,0);
}

async function verifyProtectedBrief(page,prompt) {
  const text=await prompt.inputValue();
  assert.ok(text.trim());
  for(const name of ["A service estimator","A client portal","A course companion"]) {
    const idea=button(page,name);
    await idea.waitFor();
    // A native click would replace the client's unsent brief if enabled.
    await idea.evaluate(node=>node.click());
    assert.equal(await prompt.inputValue(),text,name+" replaced the unsent brief");
    assert.ok(await idea.isDisabled());
  }
}

async function verifyQuizApproval(page,state,origin,restart) {
  await page.setViewportSize({width:390,height:844});
  await button(page,"Resume quiz").click();
  const editor=page.getByRole("dialog");
  const submit=button(editor,"Build from template"), refresh=button(editor,"Refresh approval");
  const question=editor.getByLabel("Question",{exact:true}), url=editor.getByLabel("Booking or funnel URL");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await question.inputValue(),pilotQuiz.question);
  assert.equal(await url.inputValue(),pilotQuiz.destination);
  await question.fill(pilotQuiz.revised);
  const unsaved="https://book.example.com/new-project";
  await url.fill(unsaved);
  const writes=[];
  page.on("request",r=>{if(r.method()!=="GET") writes.push([r.method(),new URL(r.url()).pathname]);});
  async function unchanged() {
    assert.equal(await question.inputValue(),pilotQuiz.revised);
    assert.equal(await url.inputValue(),unsaved);
    assert.deepEqual(writes,[]);
    assert.equal(state.builds,0);
    assert.equal(state.publishes,0);
    assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
    assert.deepEqual((await browserRead(page,"/api/workspace")).quizDraft,state.savedQuiz);
  }
  assert.ok(await submit.isDisabled());
  await submit.scrollIntoViewIfNeeded();
  await snapshot(page,"agency-quiz-awaiting-approval");
  assert.ok(await refresh.isVisible(),"A funded client needs to check approval without closing the quiz");
  assert.ok((await refresh.boundingBox()).height>=44);
  assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const read=path=>page.waitForResponse(r=>r.url()===origin+"/api/workspace"+path && r.request().method()==="GET" && r.ok());
  const check=async expected=>{
    const [access,receipt]=await Promise.all([read("?view=access"),read("/purchases"),read("/credits"),refresh.click()]);
    assert.equal((await access.json()).limits.supervised.build,expected);
    assert.equal((await receipt.json()).purchase.receiptId,state.purchaseId);
  };
  await check("closed");
  assert.ok(await submit.isDisabled());
  await unchanged();

  // Keep the same dialog open as the loopback host approves one build.
  await restart(state.purchaseId);
  assert.ok(await submit.isDisabled());
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  state.beforeReceipt=()=>{delete state.beforeReceipt;entered.resolve();return release.promise;};
  try {
    const checking=check("one");
    await Promise.race([entered.promise,checking]);
    assert.equal(await refresh.getAttribute("aria-busy"),"true");
    assert.equal(await refresh.locator("svg").evaluate(el=>getComputedStyle(el).animationName),"none");
    assert.ok(await button(editor,"Save for later").isDisabled());
    assert.ok(await submit.isDisabled());
    await submit.evaluate(b=>b.form.requestSubmit());
    assert.deepEqual(writes,[]);
    release.resolve();
    await checking;
  } finally { release.resolve();delete state.beforeReceipt; }
  await submit.and(editor.locator(":enabled")).waitFor();
  await unchanged();
  await snapshot(page,"agency-quiz-approval-ready");

  // A previously approved screen must stop offering the build on a failed
  // receipt check. The same editor can recheck the original order and recover.
  await page.route(origin+"/api/workspace/purchases",route=>route.fulfill({status:503,json:{}}),{times:1});
  await refresh.click();
  await editor.getByRole("status").filter({hasText:"Don’t pay again"}).waitFor();
  assert.ok(await submit.isDisabled());
  await submit.evaluate(b=>b.form.requestSubmit());
  await unchanged();
  await snapshot(page,"agency-quiz-approval-retry");
  await check("one");
  await submit.and(editor.locator(":enabled")).waitFor();
  await unchanged();

  await submit.click();
  await button(page,"View private draft").waitFor();
  assert.deepEqual(writes,[["POST","/api/workspace/generate"]]);
  const home=await browserRead(page,"/api/workspace");
  assert.equal(home.quizDraft,undefined);
  assert.equal(home.limits.supervised.build,"used");
  assert.equal(state.builds,1);
  assert.equal(state.publishes,0);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
}

async function verifyFirstBuildChoice(page,state,origin,restart,owner) {
  const adopt=state.firstBuildChoice==="adopt";
  await button(page,"Continue on Whop").waitFor();
  // Start from a pending order without a payment-return URL or an explicit
  // account selection. The first positive balance must not hide the receipt.
  if(state.firstBuildChoice==="resume") {
    await page.goto(origin+"/workspace");
    await receiptCard(page).getByRole("heading",{name:"Payment pending",exact:true}).waitFor();
  }
  state.paid=true;
  await button(page,"Refresh purchase").click();
  await page.getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
  await button(receiptCard(page),"View balance").click();
  await page.getByRole("region",{name:"Workspace credits",exact:true}).filter({hasText:/1,000/}).waitFor();
  await receiptCard(page).getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
  if(state.firstBuildChoice==="refresh") return verifyQuizApproval(page,state,origin,restart);
  await restart(state.purchaseId);
  const prompt=page.getByLabel("Describe your new app"), build=button(page,"Build app");
  const editor=page.getByRole("dialog"), submit=button(editor,"Build from template");
  const writes=[], dialogs=[], resume=adopt || state.firstBuildChoice==="resume";
  let accept=false;
  page.on("request",req=>{
    if(req.method()==="POST" && req.url()===origin+"/api/workspace/generate") writes.push(req.postDataJSON());
  });
  page.on("dialog",dialog=>{
    dialogs.push(dialog.message());
    return accept && dialog.type()==="confirm" ? dialog.accept() : dialog.dismiss();
  });
  const unchanged=async count=>{
    assert.equal(dialogs.length,count);
    assert.match(dialogs.at(-1),/one approved build/i);
    assert.match(dialogs.at(-1),/saved quiz/i);
    const home=await browserRead(page,"/api/workspace");
    assert.deepEqual(home.quizDraft,state.savedQuiz);
    assert.equal(home.limits.supervised.build,"one");
    assert.equal(state.builds,0);
    assert.deepEqual(writes,[]);
  };
  if(resume) {
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:"reduce"});
  }
  await prompt.fill("Garden planner");
  await verifyProtectedBrief(page,prompt);
  await button(page,"Resume quiz").waitFor();
  await page.getByRole("heading",{name:"Continue your quiz",exact:true}).waitFor();
  await snapshot(page,"agency-saved-choice-"+state.firstBuildChoice);
  await build.click();
  await unchanged(1);
  assert.match(dialogs[0],/new prompt/i);
  assert.equal(await prompt.inputValue(),"Garden planner");
  if(resume) {
    await button(page,"Use "+pilotQuiz.title).click();
    await editor.getByLabel("Business name").fill("New campaign");
    const url=editor.getByLabel("Booking or funnel URL");
    await url.fill("https://book.example.com/new");
    await submit.click();
    await unchanged(2);
    assert.match(dialogs[1],/fresh template/i);
    assert.equal(await url.inputValue(),"https://book.example.com/new");
    await button(editor,"Cancel").click();
    await button(page,"Resume quiz").click();
    assert.equal(await editor.getByLabel("Question",{exact:true}).inputValue(),pilotQuiz.question);
    assert.equal(await url.inputValue(),pilotQuiz.destination);
    await snapshot(page,"agency-saved-choice-resumed");
    await submit.click();
  } else {
    accept=true;
    await build.click();
  }
  await button(page,"View private draft").waitFor();
  assert.equal(dialogs.length,2);
  assert.equal(writes.length,1);
  assert.equal(writes[0].draftRevision,resume?state.savedQuiz.revision:undefined);
  assert.equal(writes[0].setAsideDraftRevision,resume?undefined:state.savedQuiz.revision);
  const home=await browserRead(page,"/api/workspace");
  assert.deepEqual(home.quizDraft,resume?undefined:state.savedQuiz);
  assert.equal(home.limits.supervised.build,"used");
  assert.equal(state.builds,1);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  if(!resume) return;

  // Returning focus from a cross-origin preview starts an access check between
  // pointerdown and click. Keep the first click, but block writes until approval.
  const [app]=home.apps;
  if(adopt) {
    await owner.goto(origin+"/admin");
    await button(owner,"Templates").click();
    await publishAgentRevision(owner,pilotQuiz.title,pilotQuiz.revised);
    assert.equal(await button(page,"Review template update").count(),0);
    await page.goto(origin+"/workspace");
    await page.getByRole("heading",{name:app.name,exact:true}).waitFor();
    assert.equal(await agencyUpdates(page).count(),0);
  }
  await page.setViewportSize({width:1360,height:920});
  await restart(state.purchaseId,{stage:"edit",appId:state.draft.appId,expectedJobId:app.jobId,previewReviewed:true});
  if(adopt) {
    const offer=agencyUpdates(page).getByRole("button");
    await offer.waitFor();
    assert.match(await offer.innerText(),/v1 → v2/);
    assert.match(await agencyUpdates(page).innerText(),/uses your approved edit and credits.*separate approval/);
    await snapshot(page,"agency-approved-return");
    await offer.click();
    await button(page,"Review template update").waitFor();
    assert.equal(state.builds,1);
    assert.equal(writes.length,1);
  } else await page.getByRole("heading",{name:app.name,exact:true}).click();
  const frame=page.frameLocator('iframe[title="App preview"]');
  await button(page,"View private draft").click();
  await frame.getByRole("heading",{name:"Private planner ready"}).click();
  assert.ok(await page.evaluate(()=>document.activeElement?.tagName==="IFRAME"));
  const accessUrl=origin+"/api/workspace?view=access";
  const access=await browserRead(page,"/api/workspace?view=access");
  assert.equal(access.limits.builds,1);
  assert.equal(access.limits.supervised.continuation.stage,"edit");
  const question=editor.getByLabel("Question",{exact:true});
  const apply=button(editor,"Apply changes");
  const noWrite=async()=>{
    assert.ok(await apply.isDisabled());
    // Also exercise native form submission without clicking a disabled button.
    await apply.evaluate(el=>el.form.requestSubmit());
    assert.equal(writes.length,1);
    assert.equal(state.builds,1);
    assert.equal(state.publishes,0);
  };
  let releaseAccess;
  const held=new Promise(resolve=>releaseAccess=resolve);
  const cap=async route=>{
    await held;
    await route.fulfill({json:{...access,limits:{...access.limits,dailyLimit:1}}});
  };
  await page.route(accessUrl,cap,{times:1});
  try {
    await Promise.all([page.waitForRequest(accessUrl),button(page,adopt?"Review template update":"Edit campaign").click()]);
    await editor.waitFor({timeout:4000});
    if(adopt) {
      assert.equal(await question.inputValue(),pilotQuiz.revised);
      await editor.getByRole("checkbox",{name:"I checked the answers and links"}).check();
    } else {
      assert.equal(await question.inputValue(),pilotQuiz.question);
      await question.fill(pilotQuiz.revised);
    }
    await noWrite();
    await snapshot(page,adopt?"agency-update-checking-access":"agency-editor-checking-access");
  } finally {
    releaseAccess();
  }
  await page.locator("#supervised-pilot").filter({hasText:"reached the daily build limit"}).waitFor();
  await noWrite();
  // A subsequent foreground check restores access without losing the draft.
  await Promise.all([page.waitForResponse(accessUrl),page.evaluate(()=>window.dispatchEvent(new Event("focus")))]);
  await apply.and(editor.locator(":enabled")).waitFor();
  assert.equal(await question.inputValue(),pilotQuiz.revised);
  assert.equal(writes.length,1);
  assert.equal(state.builds,1);
  await apply.click();
  await page.locator("#supervised-pilot").filter({hasText:"Your first build request has been used"}).waitFor();
  await button(page,"View private draft").click();
  await frame.getByRole("heading",{name:"Calendar added"}).waitFor();
  const [updated]=(await browserRead(page,"/api/workspace")).apps;
  assert.equal(updated.id,app.id);
  assert.equal(updated.jobId,"job2");
  assert.equal(updated.campaign.question,pilotQuiz.revised);
  assert.equal(updated.campaign.version,adopt?2:1);
  assert.equal(writes[1].adoptTemplate,adopt?true:undefined);
  if(adopt) assert.deepEqual(writes[1].campaign.routes,updated.campaign.choices.map(()=>null));
  assert.equal(updated.campaign.destination,pilotQuiz.destination);
  assert.equal(await button(page,"Edit campaign").count(),0);
  assert.equal(writes.length,2);
  assert.equal(writes[1].appId,app.id);
  assert.equal(writes[1].expectedJobId,app.jobId);
  assert.equal(state.builds,2);
  assert.equal(state.publishes,0);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
}

// A supervised handoff leaves this tab. The checkout below is intercepted
// entirely in the test browser. The loopback fixture never receives payment.
async function verifyPromptCheckout(page,state,origin) {
  const handoff=button(page,"Continue on Whop");
  const lose=page.getByRole("checkbox",{name:"I’ve kept what I need. I’m ready to leave this tab.",exact:true});
  const prompt=page.locator("#new-app-prompt");
  const apps=page.getByRole("button",{name:/^Your apps/});
  const account=button(page,"Credits & account");
  const order=async()=> (await browserRead(page,"/api/workspace/purchases")).purchase;
  const url="https://whop.com/checkout/fixture";
  const departures=[];
  await page.context().route("https://whop.com/**",route=>{
    const req=route.request();
    departures.push([req.method(),req.url()]);
    return route.fulfill({contentType:"text/html",body:"<h1>Simulated checkout</h1>"});
  });
  const marker="CedarPromptOnlyInThisTab";
  let leaked=false;
  page.on("request",r=>{ if((r.url()+" "+(r.postData()||"")).includes(marker)) leaked=true; });
  async function review(text,returning) {
    await apps.click();
    await prompt.waitFor();
    if(returning) assert.equal(await prompt.inputValue(),text);
    else {
      assert.equal(await prompt.inputValue(),"");
      await button(page,"A client portal").click();
      assert.match(await prompt.inputValue(),/client portal/);
      await button(page,"A service estimator").click();
      assert.match(await prompt.inputValue(),/service estimator/);
      await prompt.fill(text);
      assert.ok(await button(page,"Build app").isDisabled());
    }
    await verifyProtectedBrief(page,prompt);
    if(!returning) {
      await prompt.fill("");
      assert.ok(await button(page,"A client portal").isEnabled());
      await prompt.fill(text);
    }
    await account.click();
  }
  async function guard() {
    await handoff.waitFor();
    await page.getByText("Keep your unsent work",{exact:true}).waitFor();
    await lose.waitFor();
    assert.ok(!await lose.isChecked());
    assert.ok(await handoff.isDisabled());
    assert.equal(await whopLinks(page).count(),0);
    assert.deepEqual(departures,[]);
    assert.equal(await page.evaluate(s=>JSON.stringify([localStorage,sessionStorage,history.state]).includes(s),marker),false);
  }
  const fresh=marker+" first gym schedule\nShow the next three classes.";
  await review(fresh,false);
  await button(page,"Buy existing pack").click();
  await guard();
  const original=await order();
  assert.equal(original.receiptId,state.purchaseId);
  assert.equal(original.checkoutUrl,url);
  await page.evaluate(()=>{
    window.copiedIdeas=[];
    navigator.clipboard.writeText=async text=>{ window.copiedIdeas.push(text); };
  });
  await button(page,"Copy app idea").click();
  await page.getByText("App idea copied. Paste it somewhere private before continuing.",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copiedIdeas),[fresh]);
  await lose.evaluate(n=>n.scrollIntoView({block:"center",behavior:"instant"}));
  await snapshot(page,"agency-copy-before-payment");
  assert.ok(!await lose.isChecked());
  assert.ok(await handoff.isDisabled());
  await lose.check();
  await handoff.and(page.locator(":enabled")).waitFor();
  // The receipt check can finish after the buyer has returned to the
  // composer. Do not let that delayed response navigate away from new text.
  const checked=Promise.withResolvers(), release=Promise.withResolvers();
  const timer=setTimeout(()=>checked.reject(Error("Expected an order check")),12000);
  state.beforeReceipt=()=>{ delete state.beforeReceipt;checked.resolve();return release.promise; };
  try {
    const response=page.waitForResponse(r=>r.url()===origin+"/api/workspace/purchases" && r.request().method()==="GET");
    await handoff.click();
    await checked.promise;
    await apps.click();
    await prompt.waitFor();
    assert.equal(await prompt.inputValue(),fresh);
    await prompt.fill(fresh+" later");
    release.resolve();
    const latest=await (await response).json();
    assert.equal(latest.purchase.checkoutUrl,url);
    await account.click();
    await guard();
    await lose.check();
  } finally { clearTimeout(timer);release.resolve();delete state.beforeReceipt; }
  // Leaving Credits clears permission to discard. Returning restores the text.
  await review(fresh+" later",true);
  await guard();
  await page.reload();
  await handoff.waitFor();
  assert.equal(await lose.count(),0);
  const resumed=marker+" revised class list";
  await review(resumed,false);
  await guard();
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error("Copy unavailable");};});
  await button(page,"Copy app idea").click();
  await page.getByText("Copy from Your apps instead.",{exact:true}).waitFor();
  assert.ok(await handoff.isDisabled());
  const size=page.viewportSize();
  await page.setViewportSize({width:390,height:844});
  await lose.evaluate(n=>n.scrollIntoView({block:"center",behavior:"instant"}));
  await snapshot(page,"agency-unsent-before-checkout");
  await page.setViewportSize(size);
  await lose.check();
  await handoff.and(page.locator(":enabled")).waitFor();
  state.buildUnavailable=true;
  await handoff.click();
  await receiptCard(page).getByRole("heading",{name:"Checkout on hold"}).waitFor();
  assert.equal((await order()).checkoutUrl,null);
  assert.deepEqual(departures,[]);
  state.buildUnavailable=false;
  await button(page,"Refresh purchase").click();
  await guard();
  await review(resumed,true);
  await guard();
  assert.equal((await order()).id,original.id);
  assert.equal(state.calls.filter(c=>c==="creator_credit_pack_checkouts").length,1);
  await lose.check();
  const reads=state.calls.filter(c=>c==="creator_credit_pack_checkouts/"+state.purchaseId).length;
  await handoff.click();
  await page.getByRole("heading",{name:"Simulated checkout"}).waitFor();
  assert.equal(page.url(),url);
  assert.deepEqual(departures,[["GET",url]]);
  assert.ok(state.calls.filter(c=>c==="creator_credit_pack_checkouts/"+state.purchaseId).length>reads);
  await page.goto(origin+"/workspace?purchase_id="+original.receiptId);
  await verifyWaitingForPayment(page,state);
  assert.equal((await order()).id,original.id);
  assert.equal(state.calls.filter(c=>c==="creator_credit_pack_checkouts").length,1);
  assert.equal(state.builds,0);
  assert.equal(state.publishes,0);
  assert.equal(leaked,false);
}

async function verifyPilotPayment(page,state,restart,checkBalanceRecovery) {
  const home=await browserRead(page,"/api/workspace");
  const limits=async()=> (await browserRead(page,"/api/workspace?view=limits")).limits.supervised;
  const payment=async()=> (await browserRead(page,"/api/workspace/purchases")).purchase;
  const refuseBuild=()=>pilotRefusal(page,home.user.id,"generate",{prompt:"Garden planner",requestId:randomUUID()},"build");
  await button(page,"Continue on Whop").waitFor();
  assert.equal(await whopLinks(page).count(),0);
  const pending=await payment();
  assert.equal(pending.receiptId,state.purchaseId);
  assert.equal(pending.purchaseStatus,"pending");
  assert.equal(pending.checkoutUrl,"https://whop.com/checkout/fixture");
  assert.deepEqual(await limits(),{checkout:"used",build:"closed"});
  // A once-valid link must be checked again at handoff. Both an older
  // catalog and a temporary outage must preserve the receipt without a link.
  const workspaceUrl=page.url();
  for(const fault of ["olderCore","buildUnavailable"]){
    state[fault]=true;
    await button(page,"Continue on Whop").click();
    await receiptCard(page).getByRole("heading",{name:"Checkout on hold"}).waitFor();
    assert.equal(page.url(),workspaceUrl);
    assert.equal(await button(page,"Continue on Whop").count(),0);
    const held=await payment();
    assert.equal(held.receiptId,pending.receiptId);
    assert.equal(held.checkoutUrl,null);
    assert.equal(held.readAvailable,true);
    state[fault]=false;
    await button(page,"Refresh purchase").click();
    await button(page,"Continue on Whop").waitFor();
    const recovered=await payment();
    assert.equal(recovered.receiptId,pending.receiptId);
    assert.equal(recovered.checkoutUrl,pending.checkoutUrl);
    assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  }
  const origin=new URL(page.url()).origin;
  await page.goto(origin+"/workspace?purchase_id="+pending.receiptId);
  await verifyWaitingForPayment(page,state);
  await page.waitForURL(origin+"/workspace");
  await page.reload();
  await verifyWaitingForPayment(page,state);
  assert.equal((await payment()).creditsGranted,false);
  assert.deepEqual(await limits(),{checkout:"used",build:"closed"});
  state.processing=true;
  await button(page,"Refresh purchase").click();
  const card=receiptCard(page);
  await card.getByRole("heading",{name:"Payment processing",exact:true}).waitFor();
  await page.waitForURL(origin+"/workspace");
  assert.match(await card.innerText(),/Don’t pay again/);
  assert.equal(await button(card,"View balance").count(),0);
  assert.equal(await button(page,"Continue on Whop").count(),0);
  assert.equal(await whopLinks(page).count(),0);
  const processing=await payment();
  assert.equal(processing.id,pending.id);
  assert.equal(processing.receiptId,pending.receiptId);
  assert.equal(processing.checkoutUrl,null);
  assert.equal(processing.readAvailable,true);
  assert.equal(processing.creditsGranted,false);
  await card.scrollIntoViewIfNeeded();
  await snapshot(page,"agency-credit-processing");
  // A balance read can arrive before the provider confirms this order.
  state.pilotBalance=true;
  assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,1000);
  await refuseBuild();
  // Leave the page alone. It must recognize confirmation on the same order.
  state.processing=false;
  state.paid=true;
  await page.getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.equal(state.builds,0);
  await page.getByText(state.purchaseId,{exact:true}).waitFor();
  assert.equal(await button(page,"Build your first app").count(),0);
  const size=page.viewportSize();
  await page.setViewportSize({width:390,height:844});
  await button(card,"View balance").click();
  const credits=page.getByRole("region",{name:"Workspace credits",exact:true});
  await credits.filter({hasText:/1,000/}).waitFor();
  if(checkBalanceRecovery) {
    const jump=credits.getByRole("link",{name:"Workspace limits"});
    await jump.waitFor();
    assert.equal(await jump.getAttribute("href"),"#workspace-limits");
    assert.equal(await button(page.locator("#workspace-limits"),"Refresh limits").count(),1);
  }
  assert.ok(await credits.evaluate(n=>document.activeElement===n && n.getBoundingClientRect().top>=0 && n.getBoundingClientRect().top<innerHeight));
  await snapshot(page,"agency-confirmed-balance");
  await page.setViewportSize(size);
  const paid=await payment();
  assert.equal(paid.id,pending.id);
  assert.equal(paid.receiptId,state.purchaseId);
  assert.equal(paid.creditsGranted,true);
  assert.equal(paid.readAvailable,true);
  assert.deepEqual(await limits(),{checkout:"used",build:"closed"});
  async function checkConfirmedBalance(approved) {
    const summary=page.locator("#first-app-balance");
    const note=summary.locator("#balance-next-step");
    const refresh=button(summary,"Refresh balance");
    const refreshAndWait=async()=>{
      await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==="/api/workspace/credits"),refresh.click()]);
      await refresh.waitFor();
    };
    await page.setViewportSize({width:390,height:844});
    for(const [mode,reason] of [["empty",/no credits available/i],["held",/on hold for work/i],
      ["negative",/below zero/i],["unavailable",/not be verified/i]]) {
      state.pilotFunding=mode;
      await refreshAndWait();
      await note.filter({hasText:reason}).waitFor();
      assert.match(await note.innerText(),/Payment confirmed.*Refresh balance.*Don’t pay again/s);
      assert.doesNotMatch(await note.innerText(),/approved|needs approval/i);
      for(const label of ["Buy existing pack","Continue on Whop","Build your first app"]) assert.equal(await button(page,label).count(),0);
      if(mode==="held"){
        await button(card,"View balance").click();
        assert.equal(await credits.getAttribute("aria-describedby"),"balance-next-step");
        assert.match(await summary.innerText(),/1,000 before holds · 1,000 on hold/);
        await summary.scrollIntoViewIfNeeded();
        assert.ok(await summary.evaluate(n=>n.scrollWidth<=n.clientWidth+1 && n.querySelector("#balance-next-step").getBoundingClientRect().bottom<=innerHeight));
        await snapshot(page,approved?"balance-held-after":"balance-held-before");
      }
    }
    delete state.pilotFunding;
    await refreshAndWait();
    await note.filter({hasText:approved?"first build is approved":"first build still needs approval"}).waitFor();
    assert.equal(await button(summary,"Build your first app").count(),approved?1:0);
    await summary.scrollIntoViewIfNeeded();
    await snapshot(page,approved?"balance-ready-after":"balance-ready-before");
    await page.setViewportSize(size);
    assert.equal((await payment()).receiptId,paid.receiptId);
    assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
    assert.equal(state.builds,0);
  }
  if(checkBalanceRecovery) await checkConfirmedBalance(false);
  await refuseBuild();
  // Approve only the verified receipt on the same installation. A delayed
  // pending snapshot at admission still has to stop a previously green UI.
  await restart(paid.receiptId);
  await page.getByLabel("Describe your new app").waitFor();
  assert.equal((await browserRead(page,"/api/workspace")).user.id,home.user.id);
  assert.deepEqual(await limits(),{checkout:"used",build:"one"});
  const reads=()=>state.calls.filter(p=>p==="creator_credit_pack_checkouts/"+state.purchaseId).length;
  const before=reads();
  state.stalePayment=true;
  try { await refuseBuild(); } finally { state.stalePayment=false; }
  assert.ok(reads()>before);
  assert.deepEqual(await limits(),{checkout:"used",build:"closed"});
  assert.equal(state.builds,0);
  const fresh=await payment();
  assert.equal(fresh.receiptId,paid.receiptId);
  assert.equal(fresh.readAvailable,true);
  assert.deepEqual(await limits(),{checkout:"used",build:"one"});
  await page.reload();
  await page.getByLabel("Describe your new app").waitFor();
  if(checkBalanceRecovery) {
    await button(page,"Credits & account").click();
    await checkConfirmedBalance(true);
    await button(page,"Build your first app").click();
    await page.getByLabel("Describe your new app").waitFor();
  }
}

async function verifyDeclinedFirstBuild(page,state,origin,restart) {
  await page.setViewportSize({width:390,height:844});
  const initial=await browserRead(page,"/api/workspace");
  const {purchase:order}=await browserRead(page,"/api/workspace/purchases");
  assert.deepEqual(initial.limits.supervised,{checkout:"used",build:"one"});
  assert.equal(order.receiptId,state.purchaseId);
  assert.equal(order.purchaseStatus,"completed");
  assert.equal(order.creditsGranted,true);
  const idea="  Garden planner\nFor the whole family.  ";
  const marker="For the whole family.";
  const copied=()=>page.evaluate(()=>window.copiedIdeas);
  const writes=[], exposed=[];
  const observe=req=>{
    const path=new URL(req.url()).pathname;
    if(req.url().includes(encodeURIComponent(marker)) ||
      (path!=="/api/workspace/generate" && req.postData()?.includes(marker))) exposed.push(path);
    if(path.startsWith("/api/workspace/") && req.method()!=="GET") writes.push(path);
  };
  const notice=page.locator("#supervised-pilot");
  const review=button(notice,"Review receipt");
  const dashboard=async()=>{
    await notice.getByRole("heading",{name:"First build declined",exact:true}).waitFor();
    await page.getByRole("heading",{name:/^Your apps\s*0$/}).waitFor();
    await review.waitFor();
    assert.match(await notice.innerText(),/No app was created/);
    assert.doesNotMatch(await page.locator("main").innerText(),/Further edits|before submitting again|Your next idea belongs here/i);
    assert.equal(await page.getByLabel("Describe your new app").count(),0);
    assert.equal(await button(page,"Build app").count(),0);
    const home=await browserRead(page,"/api/workspace");
    assert.equal(home.user.id,initial.user.id);
    assert.deepEqual(home.apps,[]);
    assert.equal(home.limits.apps,0);
    assert.equal(home.limits.builds,0);
    assert.deepEqual(home.limits.supervised,{checkout:"used",build:"used",buildDeclined:true});
    assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,1000);
  };
  const receipt=async()=>{
    await review.click();
    const card=receiptCard(page);
    await card.getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
    await card.getByText(order.receiptId,{exact:true}).waitFor();
    await button(card,"Refresh purchase").click();
    await button(card,"Refresh purchase").and(page.locator(":enabled")).waitFor();
    assert.equal(await whopLinks(page).count(),0);
    for(const label of ["Build your first app","Buy existing pack","Continue on Whop"])
      assert.equal(await button(page,label).count(),0,label);
    const {purchase}=await browserRead(page,"/api/workspace/purchases");
    assert.equal(purchase.id,order.id);
    assert.equal(purchase.receiptId,order.receiptId);
    assert.equal(purchase.purchaseStatus,"completed");
    assert.equal(purchase.checkoutUrl,null);
    assert.equal(purchase.creditsGranted,true);
    await card.scrollIntoViewIfNeeded();
  };
  page.context().on("request",observe);
  try {
    state.declineFirstBuild=true;
    await page.evaluate(()=>{
      window.copiedIdeas=[];
      navigator.clipboard.writeText=async text=>{window.copiedIdeas.push(text);};
    });
    await page.getByLabel("Describe your new app").fill(idea);
    const [reply]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+"/api/workspace/generate" && r.request().method()==="POST"),
      button(page,"Build app").click(),
    ]);
    assert.equal(reply.status(),402);
    assert.equal((await reply.json()).code,"build_rejected");
    await dashboard();
    await notice.scrollIntoViewIfNeeded();
    await snapshot(page,"agency-first-build-declined-phone");
    const copy=button(notice,"Copy app idea");
    const field=notice.getByLabel("App idea in this tab",{exact:true});
    const absent=async()=>{
      assert.equal(await copy.count(),0);
      assert.equal(await field.count(),0);
      assert.ok(!await page.evaluate(s=>document.body.innerText.includes(s),marker));
    };
    assert.equal(await copy.count(),1);
    assert.deepEqual(await copied(),[]);
    assert.equal(await field.count(),0);
    await copy.click();
    await notice.getByText(/App idea copied/).waitFor();
    assert.deepEqual(await copied(),[idea]);
    assert.equal(await field.count(),0);
    await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error("Unavailable");};});
    await copy.click();
    await field.waitFor();
    assert.equal(await field.inputValue(),idea);
    assert.ok(await field.evaluate(t=>t.readOnly && document.activeElement===t && t.selectionStart===0 && t.selectionEnd===t.value.length));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(await copied(),[idea]);
    await snapshot(page,"manual-copy-phone");
    await button(notice,"Hide text").click();
    assert.equal(await field.count(),0);
    await page.setViewportSize({width:1360,height:900});
    await button(notice,"Show text").focus();
    await page.keyboard.press("Enter");
    await field.waitFor();
    assert.equal(await field.inputValue(),idea);
    await snapshot(page,"manual-copy-desktop");
    await page.setViewportSize({width:390,height:844});
    const help=notice.getByRole("link",{name:"Get billing help",exact:true});
    assert.equal(await help.getAttribute("href"),"/help#build-declined-help");
    const [guide]=await Promise.all([page.waitForEvent("popup"),help.click()]);
    try {
      await guide.setViewportSize(page.viewportSize());
      await guide.waitForURL(origin+"/help#build-declined-help");
      const section=guide.locator("#build-declined-help");
      await section.waitFor();
      assert.match(await section.innerText(),/receipt/i);
      await section.scrollIntoViewIfNeeded();
      await snapshot(guide,"agency-first-build-declined-help-phone");
    } finally { await guide.close(); }
    await receipt();
    await absent();
    await snapshot(page,"agency-first-build-declined-receipt-phone");
    await button(notice,"Refresh saved apps").click();
    await dashboard();

    assert.equal(await field.count(),0);
    await button(notice,"Show text").click();
    assert.equal(await field.inputValue(),idea);
    assert.ok(!await page.evaluate(s=>JSON.stringify([localStorage,sessionStorage,history.state]).includes(s),marker));
    assert.deepEqual(exposed,[]);
    await page.reload();
    await dashboard();
    await absent();

    // The same spent approval must still permit a read-only return on the original disk.
    await restart(order.receiptId,{},"offer_stage_used");
    await dashboard();
    await absent();
    await button(page,"Refresh saved apps").click();
    await dashboard();
    await receipt();

    // Model an older response with the same paid receipt and spent attempt,
    // but no refusal evidence. Never alter the actual hosted journal.
    const workspaceURL=origin+"/api/workspace";
    const purchaseURL=workspaceURL+"/purchases";
    const home=await browserRead(page,"/api/workspace");
    const payment=await browserRead(page,"/api/workspace/purchases");
    delete home.limits.supervised.buildDeclined;
    delete payment.supervised.buildDeclined;
    const older=route=>route.request().method()==="GET"
      ? route.fulfill({json:route.request().url()===workspaceURL?home:payment})
      : route.continue();
    await page.route(workspaceURL,older);
    await page.route(purchaseURL,older);
    try {
      await Promise.all([page.waitForResponse(purchaseURL),page.reload()]);
      await notice.getByRole("heading",{name:"Check your first build",exact:true}).waitFor();
      await page.getByRole("heading",{name:/^Your apps\s*0$/}).waitFor();
      assert.doesNotMatch(await notice.innerText(),/First build declined|No app was created/i);
      assert.equal(await button(page,"Build app").count(),0);
      await absent();
      await review.waitFor();
      await notice.scrollIntoViewIfNeeded();
      await snapshot(page,"agency-first-build-without-proof-phone");
    } finally {
      await page.unroute(workspaceURL,older);
      await page.unroute(purchaseURL,older);
    }
    await button(page,"Refresh saved apps").click();
    await dashboard();
    assert.deepEqual(exposed,[]);
    assert.deepEqual(writes,["/api/workspace/generate"]);
    assert.equal(state.calls.filter(p=>p==="generation_queue/creator_operation_v1").length,1);
    assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
    assert.equal(state.operations.size,0);
    assert.equal(state.builds,0);
    assert.equal(state.publishes,0);
  } finally { page.context().off("request",observe); }
}

function signedPilotBackup(command,env,dir) {
  const archive=join(dir,"archive");
  const saved=JSON.parse(execFileSync(process.execPath,[...command,"backup",archive],{env,encoding:"utf8"}));
  return {archive,saved};
}

async function verifyMissingPilotReceipt(page,state,origin,open) {
  const closed=async tab=>{
    assert.equal(await tab.getByRole("heading",{name:"Payment confirmed",exact:true}).count(),0);
    assert.equal(await tab.getByText(state.purchaseId,{exact:true}).count(),0);
    assert.equal(await whopLinks(tab).count(),0);
    for(const label of ["Check original order","Refresh purchase","Continue on Whop","Buy existing pack",
      "Create workspace","New app","Build your first app","Build app"]) assert.equal(await button(tab,label).count(),0,label);
  };
  const empty=async tab=>{
    const {purchase,supervised}=await browserRead(tab,"/api/workspace/purchases");
    assert.equal(purchase,null);
    assert.deepEqual(supervised,{checkout:"closed",build:"closed",restored:true});
    assert.deepEqual(await browserRead(tab,"/api/workspace/purchases?view=history"),{receipts:[],next:null});
    const credits=await browserRead(tab,"/api/workspace/credits");
    assert.equal(credits.creditAccount.teamId,78);
    assert.equal(credits.balance.credits,1000);
  };
  await empty(page);
  // A positive live balance doesn't imply an order exists in this older journal.
  // The buyer must land here without having to find the account tab first.
  const title="No purchase record in this backup";
  const notice=page.getByRole("region",{name:title,exact:true});
  await notice.getByRole("heading",{name:title,exact:true}).waitFor();
  assert.match(await notice.innerText(),/Don’t pay again/);
  assert.equal(await notice.getByRole("link",{name:"Get billing help",exact:true}).getAttribute("href"),"/help#restored-pilot");
  await page.getByRole("region",{name:"Workspace credits",exact:true}).filter({hasText:/1,000/}).waitFor();
  assert.equal(await button(page,"Credits & account").getAttribute("aria-current"),"page");
  await closed(page);
  await page.setViewportSize({width:390,height:844});
  await notice.scrollIntoViewIfNeeded();
  await snapshot(page,"agency-restored-missing-order");
  await page.getByRole("button",{name:/^Your apps/}).click();
  await page.getByRole("heading",{name:"No saved apps in this backup",exact:true}).waitFor();
  assert.equal(await page.getByRole("heading",{name:"Draft a new idea"}).count(),0);
  assert.equal(await page.getByLabel("Describe your new app").count(),0);
  await closed(page);

  // Even the real fixture's return reference cannot confirm a missing order.
  const returned=await open(390);
  await returned.goto(origin+"/workspace?purchase_id="+state.purchaseId);
  await returned.getByRole("link",{name:"Continue securely"}).click();
  const warning=returned.locator('#purchase-return-warning[role="alert"]');
  await warning.getByRole("heading",{name:"Check your payment reference",exact:true}).waitFor();
  assert.match(await warning.innerText(),/Don’t pay again/);
  assert.equal(await receiptCard(returned).count(),0);
  await empty(returned);
  await closed(returned);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.equal(state.calls.filter(p=>p==="partner/teams").length,1);
  assert.equal(state.created,1);
  assert.equal(state.builds,0);
  assert.equal(state.publishes,0);
}

async function verifyPilotRestore({page,owner,state,origin,dir,env,command,stop,start,restart,restorePilot,open}) {
  const withApp=restorePilot==="app";
  if(withApp) {
    await page.getByLabel("Describe your new app").fill("Garden planner");
    await button(page,"Build app").click();
    await button(page,"View private draft").waitFor();
    await restart(state.purchaseId,{stage:"edit",appId:state.draft.appId,expectedJobId:state.draft.jobId,previewReviewed:true});
  }
  const before=await browserRead(page,"/api/workspace");
  const original=(await browserRead(page,"/api/workspace/purchases")).purchase;
  if(withApp) {
    assert.equal(before.apps.length,1);
    assert.equal(before.limits.supervised.continuation.stage,"edit");
    assert.equal(before.limits.supervised.continuation.state,"one");
  } else assert.equal(before.limits.supervised.build,"one");
  assert.equal(original.receiptId,state.purchaseId);
  assert.equal(original.creditsGranted,true);
  await Promise.all([owner.goto("about:blank"),page.goto("about:blank")]);
  await stop();

  // Keep the still-valid test approval in the environment deliberately. A
  // signed recovery copy must stay closed even after a fresh invitation.
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[...command,...args],{env,encoding:"utf8"}));
  const {archive,saved}=state.beforePaymentBackup ?? signedPilotBackup(command,env,dir);
  assert.equal(saved.counts.verifiedCreators,1);
  assert.ok(saved.counts.activeSessions>=2);
  env.OPEN_OVERSKILL_DATA_DIR=join(dir,"restored");
  const restored=cli("restore",archive);
  assert.equal(restored.sha256,saved.sha256);
  assert.equal(restored.counts.activeSessions,0);
  assert.equal(restored.counts.writeLocks,saved.counts.writeLocks+1);
  assert.equal(cli("check").ok,true);
  checkPilotOffer(command,env,"offer_restored");
  await start();

  await Promise.all([owner.goto(origin+"/admin"),page.goto(origin+"/workspace")]);
  for(const tab of [owner,page]) assert.equal((await browserRead(tab,"/api/customer/me")).authenticated,false);
  state.subject="creator";
  const login=page.getByRole("link",{name:"Continue securely"});
  await login.click();
  await page.getByText(/This account isn’t on the guest list/).waitFor();
  state.subject="owner";
  await owner.getByText("Sign in securely").click();
  const notice=owner.locator("#restored-pilot");
  await owner.getByRole("heading",{name:"Restored pilot",exact:true}).waitFor();
  assert.match(await notice.innerText(),/Restored pilot/);
  assert.equal((await browserRead(owner,"/api/operator")).restoredPilot,true);
  await notice.scrollIntoViewIfNeeded();
  if(withApp) {
    state.status="contact_sales";
    await owner.reload();
    await notice.waitFor();
    await owner.getByText(/Client invitations need an active plan/).waitFor();
    assert.equal(await owner.getByRole("link",{name:/Review Ultra|Review billing/}).count(),0);
    await snapshot(owner,"agency-restored-inactive");
    state.status="active";
    await button(owner,"Check activation").click();
  } else await snapshot(owner,"agency-restored-owner");
  await button(owner,"Creators").click();
  await button(owner,"Reinvite Northwind").click();
  await button(owner,"Remove access for Northwind").waitFor();
  await button(owner,"Reinvite Cedar").waitFor();

  // The signed backup has Northwind's workspace but predates Cedar's setup.
  // Restoring access cannot authorize creating a replacement on this copy.
  await button(owner,"Reinvite Cedar").click();
  await button(owner,"Remove access for Cedar").waitFor();
  for(const label of ["Northwind","Cedar"]) {
    const message=await owner.getByRole("article",{name:label,exact:true}).getByLabel("Message to client").inputValue();
    assert.match(message,/same verified account.*backup.*account reference.*can’t create a new workspace/s);
    assert.doesNotMatch(message,/Create workspace|finish setup|0 credits|buy a pack|paid credits/i);
  }
  await owner.goto("about:blank");
  state.subject="second";
  const peer=await open(withApp?1360:390);
  const requests=[];
  peer.on("request",req=>{
    if(req.method()==="POST" && req.url()===origin+"/api/workspace/provision") requests.push(req.url());
  });
  await peer.goto(origin+"/workspace");
  await peer.getByRole("link",{name:"Continue securely"}).click();
  const recovery=peer.locator("#supervised-pilot");
  await recovery.getByRole("heading",{name:"Restored pilot",exact:true}).waitFor();
  assert.equal(await recovery.getByRole("link",{name:"Recovery help"}).getAttribute("href"),"/help#restored-pilot");
  assert.equal(await button(peer,"Create workspace").count(),0);
  const missing=peer.getByRole("region",{name:"Check your original workspace",exact:true});
  await button(missing,"Copy reference").waitFor();
  await snapshot(peer,withApp?"agency-restore-missing-desktop":"agency-restore-missing-mobile");
  await Promise.all([
    peer.waitForResponse(r=>r.url()===origin+"/api/workspace" && r.request().method()==="GET" && r.status()===200),
    button(missing,"Check workspace status").click(),
  ]);
  await missing.waitFor();
  assert.deepEqual(requests,[]);
  const pending=await browserRead(peer,"/api/workspace");
  assert.notEqual(pending.user.id,before.user.id);
  assert.equal(pending.provisioned,false);
  assert.equal(pending.limits.supervised.restored,true);
  assert.deepEqual(pending.apps,[]);
  const priorCalls=state.calls.length;
  await workspaceRefusal(peer,pending.user.id,"provision",{},"pilot_restored");
  assert.deepEqual(state.calls.slice(priorCalls),[],"Restored setup must stop before any Core request");
  assert.deepEqual(requests,[origin+"/api/workspace/provision"]);
  const stillPending=await browserRead(peer,"/api/workspace");
  assert.equal(stillPending.provisioned,false);
  assert.equal(stillPending.setupStatus,pending.setupStatus);
  assert.equal(state.calls.filter(p=>p==="partner/teams").length,1);
  assert.equal(state.created,1);
  await peer.context().close();

  state.subject="creator";
  await login.click();
  const pilot=page.locator("#supervised-pilot");
  const heading=pilot.getByRole("heading",{name:"Restored pilot",exact:true});
  await heading.waitFor();
  assert.equal(await pilot.getByRole("link",{name:"Recovery help"}).getAttribute("href"),"/help#restored-pilot");
  const home=await browserRead(page,"/api/workspace");
  assert.equal(home.user.id,before.user.id);
  assert.equal(home.provisioned,true);
  if(restorePilot==="before-payment") {
    assert.equal(home.setupStatus,"ready");
    assert.deepEqual(home.apps,[]);
    return verifyMissingPilotReceipt(page,state,origin,open);
  }
  assert.deepEqual(home.limits.supervised,{checkout:"used",build:withApp?"used":"closed",restored:true});
  assert.deepEqual(home.apps.map(app=>[app.id,app.jobId]),before.apps.map(app=>[app.id,app.jobId]));
  await button(page,"Credits & account").click();
  await receiptCard(page).getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
  await page.locator('button[aria-busy="false"]').filter({hasText:"Refresh purchase"}).waitFor();
  const [refresh]=await Promise.all([
    page.waitForResponse(r=>r.url()===origin+"/api/workspace/purchases"),
    button(page,"Refresh purchase").click(),
  ]);
  const {purchase,supervised}=await refresh.json();
  assert.equal(supervised.restored,true);
  assert.equal(purchase.id,original.id);
  assert.equal(purchase.receiptId,original.receiptId);
  assert.equal(purchase.creditsGranted,true);
  await page.locator('button[aria-busy="false"]').filter({hasText:"Refresh purchase"}).waitFor();
  await page.getByRole("region",{name:"Workspace credits"}).filter({hasText:withApp ? /999/ : /1,000/}).waitFor();
  await heading.waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(),/wait for (?:your administrator|approval)|one new build is approved/i);
  for(const label of ["Buy existing pack","Continue on Whop","Build your first app"]) assert.equal(await button(page,label).count(),0);
  assert.equal(await whopLinks(page).count(),0);
  await page.setViewportSize({width:390,height:844});
  await pilot.scrollIntoViewIfNeeded();
  if (withApp) {
    await button(page,"Your apps").first().click();
    const [app]=home.apps;
    await page.getByRole("heading",{name:app.name,exact:true}).click();
    await button(page,"View private draft").click();
    await page.frameLocator('iframe[title="App preview"]').getByRole("heading",{name:"Private planner ready"}).waitFor();
    await heading.waitFor();
    await verifyPilotSpent(page,state,home,app,true);
    await snapshot(page,"agency-restored-app");
  } else {
    await snapshot(page,"agency-restored-client");
    await pilot.getByRole("link",{name:"Recovery help"}).click();
    await page.locator("#restored-pilot").getByText("No purchase record in this backup",{exact:true}).waitFor();
    await snapshot(page,"agency-recovery-help");
    await page.goto(origin+"/workspace");
    await heading.waitFor();
  }
  await pilotRefusal(page,home.user.id,"generate",{prompt:"Garden planner",requestId:randomUUID()},"build");
  await pilotRefusal(page,home.user.id,"purchases",{packId:purchase.packId,credits:purchase.credits,
    priceCents:purchase.priceCents,previousPurchaseId:purchase.id},"purchase");
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.equal(state.created,1);
  assert.equal(state.builds,withApp?1:0);
  assert.equal(state.publishes,0);
}

async function verifyPilotSpent(page,state,home,app,restored=false) {
  assert.deepEqual(home.limits.supervised,{checkout:"used",build:"used",...(restored && {restored:true})});
  assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,999);
  assert.equal(await button(page,"Send app changes").count(),0);
  assert.equal(await button(page,"Publish").count(),0);
  const {purchase}=await browserRead(page,"/api/workspace/purchases");
  assert.equal(purchase.receiptId,state.purchaseId);
  await pilotRefusal(page,home.user.id,"generate",{prompt:"Another planner",requestId:randomUUID()},"build");
  await pilotRefusal(page,home.user.id,"generate",{prompt:"Add a calendar",appId:app.id,expectedJobId:app.jobId,requestId:randomUUID()},"build");
  await pilotRefusal(page,home.user.id,"apps/"+app.id+"/deploy",{expectedJobId:app.jobId},"publish");
  await pilotRefusal(page,home.user.id,"purchases",{packId:purchase.packId,credits:purchase.credits,
    priceCents:purchase.priceCents,previousPurchaseId:purchase.id},"purchase");
  assert.deepEqual([...state.operations.keys()],["build"]);
  assert.equal(state.operations.get("build").receipt.schema,"creator_operation_v1");
}

async function checkSignedInAccount(page,{id,email},shot) {
  const dialog=page.getByRole("dialog",{name:"Your signed-in account"});
  const trigger=button(page,"Check account");
  const writes=[];
  const observe=r=>{if(r.method()!=="GET") writes.push(r.url());};
  const sidebar=page.locator("aside").filter({has:trigger});
  const checkClosed=async()=>{
    await page.locator("#account-check-heading").waitFor({state:"detached"});
    assert.ok(await trigger.evaluate(el=>document.activeElement===el));
    const contents=await sidebar.textContent();
    assert.ok(!contents.includes(email) && !contents.includes(id));
  };
  const before=page.url();
  page.on("request",observe);
  try {
    await trigger.focus();
    await checkClosed();
    await trigger.press("Enter");
    await dialog.waitFor();
    await dialog.getByText(email,{exact:true}).waitFor();
    await dialog.getByText(id,{exact:true}).waitFor();
    assert.doesNotMatch(await dialog.innerText(),/Northwind|Cedar|parent-fixture|child-fixture/);
    assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement) && el.scrollWidth<=el.clientWidth+1 &&
      document.documentElement.scrollWidth<=innerWidth+1));
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
      value:{writeText:async text=>{window.copiedReference=text;}}}));
    await button(dialog,"Copy reference").press("Enter");
    await dialog.getByText(/Reference copied/).waitFor();
    assert.equal(await page.evaluate(()=>window.copiedReference),id);
    await snapshot(page,shot);
    await page.keyboard.press("Escape");
    await checkClosed();
    await trigger.click();
    await dialog.waitFor();
    assert.equal(await dialog.getByText(/Reference copied/).count(),0);
    await page.mouse.click(3,3);
    await checkClosed();
    await trigger.click();
    await button(dialog,"Close").click();
    await checkClosed();
    assert.equal(page.url(),before);
    assert.deepEqual(writes,[]);
  } finally {
    page.off("request",observe);
    await page.evaluate(()=>{delete navigator.clipboard;delete window.copiedReference;});
  }
}

test("hosted agency matches two first sign-ins by reference before either workspace is created",t=>
  run(t,{fixture:true,hosted:true,operationReceipts:true,privateDraft:true,agencyPilot:true,scenario:verifyFirstInvitations}));
async function verifyFirstInvitations(owner,first,origin,open,state) {
  state.status="active";
  state.clientName="Alex Lee";
  await owner.goto(origin+"/admin");
  await owner.getByRole("link",{name:"Sign in securely"}).click();
  await button(owner,"Creators").click();
  const clients=[
    {label:"Northwind",subject:"creator",page:first,role:"Pack review"},
    {label:"Cedar",subject:"second",page:await open(320),role:"Quiz only"},
  ];
  const references=new Map(), requests=[];
  for(const {label,subject,page,role} of clients) {
    await button(owner,"Invite "+label).click();
    const row=owner.getByRole("article",{name:label,exact:true});
    await row.getByText("Preview invitation",{exact:true}).click();
    assert.ok((await row.innerText()).includes(role));
    const invitation=await row.getByLabel("Message to client").inputValue();
    assert.match(invitation,/Continue securely.*Copy reference.*privately.*confirm.*Create workspace/);
    assert.match(invitation,/Already signed in.*Check account/);
    assert.doesNotMatch(invitation,/Alex Lee|Northwind|Cedar|creator@example|second@example/);
    assert.match(invitation,subject==="creator" ? /Review pack prices/ : /quiz-only account/);
    await row.getByText("Preview invitation",{exact:true}).click();
    state.subject=subject;
    page.on("request",req=>{if(req.method()==="POST" && req.url().startsWith(origin+"/api/workspace/")) requests.push(req.url());});
    await page.goto(invitation.split("\n\n")[1]);
    await page.getByRole("link",{name:"Continue securely"}).click();
    await checkSetupNotice(page,false);
    assert.match(await page.locator("#workspace-setup-notice").innerText(),/Copy reference.*privately.*matches/);
    const client=await browserRead(page,"/api/workspace");
    assert.equal(client.setupStatus,"new");
    assert.equal(client.user.name,state.clientName);
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
      value:{writeText:async text=>{window.copiedReference=text;}}}));
    await button(page,"Copy reference").press("Enter");
    await page.getByText(/Reference copied/).waitFor();
    const reference=await page.evaluate(()=>window.copiedReference);
    assert.equal(reference,client.user.id);
    references.set(label,reference);
    await snapshot(page,"agency-first-reference-"+subject);
  }
  assert.equal(new Set(references.values()).size,2);
  await button(owner,"Refresh creators").click();
  await owner.getByText("Creator accounts refreshed.",{exact:true}).waitFor();
  await owner.setViewportSize({width:320,height:844});
  for(const {label} of clients) {
    const row=owner.getByRole("article",{name:label,exact:true}).and(owner.getByTestId("invitation-row"));
    await row.getByText(references.get(label),{exact:true}).waitFor();
    assert.match(await row.innerText(),/Match.*full reference.*privately/);
    await row.getByText("Preview return message",{exact:true}).click();
    const message=await row.getByLabel("Message to client").inputValue();
    assert.match(message,/Copy reference.*privately.*Create workspace/);
    for(const id of references.values()) assert.ok(!message.includes(id));
    await row.getByText("Preview return message",{exact:true}).click();
  }
  await owner.getByTestId("invitation-row").first().evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
  await snapshot(owner,"agency-first-reference-owner");
  assert.deepEqual(requests,[]);
  assert.equal(state.created,0);
  assert.equal(state.calls.includes("partner/teams"),false);

  // Only the first client proceeds. The other client's reminder stays in place.
  await button(first,"Create workspace").click();
  await button(first,"Checkout closed").waitFor();
  assert.equal(state.created,1);
  assert.deepEqual(requests,[origin+"/api/workspace/provision"]);
  await button(owner,"Refresh creators").click();
  const ready=owner.getByTestId("invitation-row").filter({hasText:"Northwind"});
  await owner.getByTestId("creator-row").filter({hasText:"Northwind"}).getByText("Workspace · Ready").waitFor();
  await ready.getByText("Preview return message",{exact:true}).click();
  const reminder=await ready.getByLabel("Message to client").inputValue();
  assert.doesNotMatch(reminder,/Copy reference|Create workspace/);
  assert.match(reminder,/Already signed in.*Check account/);
  assert.doesNotMatch(await ready.innerText(),/Match this full reference/);
  assert.match(await owner.getByTestId("invitation-row").filter({hasText:"Cedar"}).innerText(),/Match this full reference/);
  assert.equal(state.calls.includes("creator_credit_pack_checkouts"),false);

  // Both invitations point to the same workspace. Opening the first reminder in a
  // browser already signed in as the other client must leave the current identity intact.
  const second=clients[1].page;
  await button(second,"Create workspace").click();
  await button(second,"Your apps").waitFor();
  await second.goto(reminder.split("\n\n")[1]);
  await button(second,"Your apps").click();
  const expected=label=>({id:references.get(label),email:(label==="Cedar"?"second":"creator")+"@example.invalid"});
  await snapshot(second,"agency-return-private");
  const example=second.getByRole("region",{name:"Sample quiz"});
  await example.getByRole("radio",{name:"I’m just exploring"}).check();
  await example.getByText(/Start with a short introduction/).waitFor();
  await snapshot(second,"unassigned");
  await button(owner,"Builder").click();
  await owner.getByLabel("Builder name",{exact:true}).fill("Lighthouse Studio");
  await owner.getByLabel("Initials",{exact:true}).fill("LS");
  await button(owner,"Save changes").click();
  await owner.getByText(/Saved. Changes/).waitFor();
  await button(owner,"Templates").click();
  await button(owner,"New template").click();
  await owner.getByLabel("Template name").fill("Studio discovery");
  await owner.getByLabel("Question",{exact:true}).fill("What do you want your site to do?");
  await owner.getByLabel("Selected creators").check();
  const checkClient=name=>owner.getByRole("checkbox",{name:new RegExp(references.get(name))});
  await checkClient("Cedar").check();
  assert.equal(await checkClient("Northwind").isChecked(),false);
  await button(owner,"Publish template").click();
  await owner.getByText(/Version 1 published/).waitFor();
  const read=async tab=>browserRead(tab,"/api/workspace");
  const actual=await read(second);
  assert.equal(actual.templates.length,1);
  assert.equal(actual.templates[0].title,"Studio discovery");
  assert.ok(!actual.quizDraft);
  assert.equal((await read(first)).templates.length,0);
  await button(second,"Refresh templates").click();
  await button(second,"Use Studio discovery").waitFor();
  await second.getByRole("link",{name:"Lighthouse Studio home"}).waitFor();
  assert.equal(await example.count(),0);
  await snapshot(second,"assigned");
  await button(second,"Use Studio discovery").click();
  const dlg=second.getByRole("dialog");
  await dlg.getByLabel("Business name").fill("Cedar Digital");
  await dlg.getByLabel("Question",{exact:true}).fill("What needs work on your funnel?");
  await button(dlg,"Save for later").click();
  await button(second,"Resume quiz").waitFor();
  assert.equal(await button(second,"Your apps").getAttribute("aria-current"),"page");
  const originalDraft=(await read(second)).quizDraft;
  assert.ok(originalDraft);
  await button(owner,"Edit Studio discovery").click();
  await checkClient("Northwind").check();
  const scope=owner.locator("#template-review");
  await scope.getByText("Added · 1").waitFor();
  await scope.getByText("Kept · 1").waitFor();
  assert.match(await scope.innerText(),/Northwind/);
  assert.match(await scope.innerText(),/Cedar/);
  await scope.scrollIntoViewIfNeeded();
  await snapshot(owner,"admin-extend");
  await button(owner,"Share version 1").click();
  await owner.getByText(/Version 1 shared/).waitFor();
  await button(second,"Refresh templates").click();
  await button(second,"Resume quiz").waitFor();
  assert.deepEqual((await read(second)).quizDraft,originalDraft);
  const buyerData=await read(first);
  assert.equal(buyerData.templates[0].version,1);
  assert.equal(buyerData.templates[0].title,"Studio discovery");
  assert.ok(!buyerData.quizDraft);
  assert.ok(!JSON.stringify(buyerData.templates).includes("Cedar Digital"));
  await button(owner,"Edit Studio discovery").click();
  await owner.getByLabel("Question",{exact:true}).fill("What do you want new visitors to do?");
  await checkClient("Northwind").uncheck();
  await scope.getByText("Removed · 1").waitFor();
  await scope.scrollIntoViewIfNeeded();
  await snapshot(owner,"admin-replace");
  await button(owner,"Publish version 2").click();
  await owner.getByText(/Version 2 published/).waitFor();
  assert.equal((await read(first)).templates.length,0);
  await button(second,"Refresh templates").click();
  await button(second,"Review updated quiz").waitFor();
  const latest=await read(second);
  assert.equal(latest.quizDraft.revision,originalDraft.revision);
  assert.equal(latest.quizDraft.update.version,2);
  await snapshot(second,"client-review");
  assert.equal(await example.count(),0);
  assert.equal(requests.filter(x=>!x.endsWith("/provision")).length,1);
  assert.equal(state.builds,0);
  await checkSignedInAccount(second,expected("Cedar"),"agency-return-current");
  assert.equal((await browserRead(second,"/api/workspace")).user.id,references.get("Cedar"));
  await button(second,"Sign out").click();
  state.subject="creator";
  await second.getByRole("link",{name:"Continue securely"}).click();
  await button(second,"Your apps").click();
  await checkSignedInAccount(second,expected("Northwind"),"agency-return-original");
  assert.equal((await browserRead(second,"/api/workspace")).user.id,references.get("Northwind"));
  assert.equal(state.created,2);
  assert.deepEqual(requests,[origin+"/api/workspace/provision",origin+"/api/workspace/provision",origin+"/api/workspace/quiz-draft"]);
  assert.equal(state.calls.includes("creator_credit_pack_checkouts"),false);
}

test("hosted agency keeps a refused first setup with support across status checks and reloads",t=>
  run(t,{fixture:true,hosted:true,operationReceipts:true,privateDraft:true,agencyPilot:true,scenario:verifySetupSupport}));
async function verifySetupSupport(owner,client,origin,_open,state) {
  state.status="active";
  state.refuseAccountLink=true;
  await owner.goto(origin+"/admin");
  await owner.getByRole("link",{name:"Sign in securely"}).click();
  await button(owner,"Creators").click();
  const check=owner.getByRole("region",{name:"Check client sign-in"});
  await check.getByText(/default inbox/).waitFor();
  assert.equal(await check.locator("code").innerText(),origin+"/workspace");
  assert.match(await check.innerText(),/support@overskill\.com/);
  await button(owner,"Invite Northwind").click();
  await button(owner,"Remove access for Northwind").waitFor();

  state.subject="creator";
  const requests=[];
  const setup=req=>req.method()==="POST" && req.url()===origin+"/api/workspace/provision";
  client.on("request",req=>{if(setup(req)) requests.push(req);});
  await client.goto(origin+"/workspace");
  await client.getByRole("link",{name:"Continue securely"}).click();
  await checkSetupNotice(client,false);
  const initial=await browserRead(client,"/api/workspace");
  assert.equal(initial.setupStatus,"new");
  assert.equal(initial.user.email,"creator@example.invalid");
  assert.ok(initial.user.id && !initial.operator && !initial.provisioned);
  async function checkReference() {
    const id=client.locator("strong").and(client.getByText(initial.user.id,{exact:true}));
    await id.waitFor();
    assert.equal(await id.evaluate(el=>el.previousSibling?.textContent.trim()),"Account reference");
  }
  await checkReference();
  await client.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      writeText:async text=>{window.copiedReference=text;}
    }});
  });
  await button(client,"Copy reference").press("Enter");
  await client.getByText(/Reference copied/).waitFor();
  assert.equal(await client.evaluate(()=>window.copiedReference),initial.user.id);
  await client.evaluate(()=>{delete window.copiedReference;delete navigator.clipboard;});
  assert.equal(requests.length,0);
  await snapshot(client,"agency-account-before-setup");
  const [reply]=await Promise.all([
    client.waitForResponse(r=>setup(r.request())),
    button(client,"Create workspace").click(),
  ]);
  assert.equal(reply.request().headers()["x-open-overskill-customer"],initial.user.id);
  assert.deepEqual(reply.request().postDataJSON(),{});
  assert.equal(reply.status(),409);
  const refusal=await reply.json();
  assert.equal(refusal.code,"workspace_setup_failed");
  const privateDetails=/creator_account_link_required|creator@example\.invalid|already has|existing account|account linking/i;
  assert.doesNotMatch(JSON.stringify(refusal),privateDetails);

  async function checkHold() {
    await client.getByRole("heading",{name:"Workspace setup needs support",exact:true}).waitFor();
    await checkReference();
    await checkSetupSidebar(client);
    assert.equal(await button(client,"Create workspace").count(),0);
    assert.equal(await button(client,"Buy existing pack").count(),0);
    assert.equal(await client.locator("#supervised-pilot").count(),0);
    assert.equal(await client.getByRole("link",{name:"Contact support",exact:true}).getAttribute("href"),"/help#setup-support");
    assert.doesNotMatch(await client.locator("body").innerText(),privateDetails);
    const home=await browserRead(client,"/api/workspace");
    assert.equal(home.user.id,initial.user.id);
    assert.equal(home.provisioned,false);
    assert.equal(home.setupStatus,"failed");
    assert.deepEqual(home.apps,[]);
    assert.equal(requests.length,1);
    assert.equal(state.created,0);
    assert.equal(state.calls.filter(path=>path==="partner/teams").length,1);
  }
  await checkHold();
  await snapshot(client,"agency-setup-support");
  await client.setViewportSize({width:320,height:812});
  await client.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async()=>{throw Error();}}});
  });
  await button(client,"Copy reference").click();
  await client.getByText(/copy it manually/).waitFor();
  await checkReference();
  await snapshot(client,"agency-setup-support-manual");
  await client.evaluate(()=>{delete navigator.clipboard;});
  const [status]=await Promise.all([
    client.waitForResponse(r=>r.url()===origin+"/api/workspace" && r.request().method()==="GET"),
    button(client,"Check workspace status").click(),
  ]);
  assert.equal((await status.json()).setupStatus,"failed");
  await checkHold();
  await client.reload();
  await checkHold();
  await client.getByRole("link",{name:"Contact support",exact:true}).click();
  await client.waitForURL(origin+"/help#setup-support");
  const contact=client.locator("#setup-support");
  await contact.getByRole("heading",{name:"Still stuck?"}).waitFor();
  assert.equal(await contact.getByRole("link").getAttribute("href"),"mailto:support@overskill.com");
  assert.ok(!(await client.locator("body").innerText()).includes(initial.user.id));
  await snapshot(client,"agency-setup-help");
  assert.equal(requests.length,1);

  await owner.reload();
  await button(owner,"Creators").click();
  const invitation=owner.getByTestId("invitation-row").filter({hasText:initial.user.id});
  await invitation.getByText("Sign-in allowed",{exact:true}).waitFor();
  await owner.getByLabel("Account reference",{exact:true}).fill(initial.user.id);
  await button(owner,"Find client").click();
  await owner.getByText(/One match. Confirm the client/).waitFor();
  assert.equal(await owner.getByTestId("creator-row").count(),1);
  await owner.locator('[data-testid="creator-row"]:focus').waitFor();
  await invitation.getByText("Preview support message",{exact:true}).click();
  const reminder=await invitation.getByLabel("Message to client").inputValue();
  assert.match(reminder,/same verified account.*Check workspace status/);
  assert.doesNotMatch(reminder,/Create workspace|buy|pack|credit|Your apps|Northwind|Cedar/i);
  assert.ok(!reminder.includes(initial.user.id));
  assert.match(reminder,/Contact support@overskill\.com/);
  assert.deepEqual(reminder.match(/https?:\/\/\S+/g),[origin+"/workspace"]);
  assert.doesNotMatch(reminder,privateDetails);
  assert.doesNotMatch(await invitation.innerText(),/Pack review|Quiz only|Preview return message/);
  await invitation.scrollIntoViewIfNeeded();
  await snapshot(owner,"agency-support-message");
  const row=owner.getByTestId("creator-row").filter({hasText:initial.user.id});
  await row.getByText("Workspace · Setup needs support",{exact:true}).waitFor();
  assert.equal(await row.getByRole("button",{name:/Locate|Recover|Refresh workspace binding/}).count(),0);
  assert.doesNotMatch(await owner.locator("body").innerText(),privateDetails);
  const report=await browserRead(owner,"/api/operator");
  assert.equal(report.invitations.find(item=>item.memberId===initial.user.id).setupHeld,true);
  const member=report.members.find(m=>m.id===initial.user.id);
  assert.equal(member.state,"failed");
  assert.equal(member.recovery,undefined);
  assert.doesNotMatch(JSON.stringify(report),privateDetails);
  assert.equal(state.calls.some(path=>path==="partner/creators/lookup" || path.endsWith("/recover_api_key")),false);
  await row.scrollIntoViewIfNeeded();
  await snapshot(owner,"agency-client-setup-support");
}

async function verifyCapacityRetry(second,first,state,origin,home) {
  const create=button(second,"Create workspace");
  await create.waitFor();
  const initial=await browserRead(second,"/api/workspace");
  assert.equal(initial.user.email,"second@example.invalid");
  assert.notEqual(initial.user.id,home.user.id);
  const {purchase}=await browserRead(first,"/api/workspace/purchases");
  assert.ok(purchase.id && purchase.creditsGranted);
  const attempts=state.capacityAttempts=[];
  const requests=[];
  const isSetup=req=>req.method()==="POST" && req.url()===origin+"/api/workspace/provision";
  second.on("request",req=>{ if(isSetup(req)) requests.push(req); });
  async function submit(status) {
    const [reply]=await Promise.all([
      second.waitForResponse(r=>isSetup(r.request())),
      create.click()
    ]);
    assert.equal(reply.status(),status);
    assert.equal(reply.request().headers()["x-open-overskill-customer"],initial.user.id);
    assert.deepEqual(reply.request().postDataJSON(),{});
  }
  async function checkUnprovisioned(count) {
    const fresh=await browserRead(second,"/api/workspace");
    assert.equal(fresh.user.id,initial.user.id);
    assert.equal(fresh.setupStatus,"new");
    assert.equal(fresh.provisioned,false);
    assert.deepEqual(fresh.apps,[]);
    assert.equal(state.created,1);
    assert.equal(requests.length,count,"only a deliberate click may ask for setup");
    assert.equal(attempts.length,count,"status checks and reloads may not retry Core");
    assert.equal(await button(second,"Buy existing pack").count(),0);
  }
  for(const [status,error,message] of [
    [403,"creator_limit_reached","This agency has reached its workspace limit."],
    [429,"creator_rate_limited","Too many workspaces were requested at once. Wait one minute,"],
  ]) {
    const next=attempts.length+1;
    state.capacityRefusal={status,error};
    await submit(status);
    await checkUnprovisioned(next);
    await second.getByRole("alert").filter({hasText:message}).waitFor();
    await create.waitFor();
    await checkSetupSidebar(second);
    await second.reload();
    await create.waitFor();
    await checkSetupSidebar(second);
    await checkUnprovisioned(next);
  }
  // The local provider now has capacity and its rate window has cleared.
  state.capacityRefusal=null;
  await submit(200);
  await button(second,"Buy existing pack").waitFor();
  assert.equal(await button(second,"Credits & account").getAttribute("aria-current"),"page");
  assert.equal(await second.locator("#workspace-balance").count(),1);
  const ready=await browserRead(second,"/api/workspace");
  assert.equal(ready.user.id,initial.user.id);
  assert.equal(ready.setupStatus,"ready");
  assert.equal(requests.length,3);
  assert.deepEqual(attempts,Array(3).fill(state.secondExternal));
  assert.equal(state.created,2);
  assert.equal((await browserRead(second,"/api/workspace/credits")).balance.credits,0);
  assert.equal((await browserRead(second,"/api/workspace/purchases")).purchase,null);
  assert.equal((await browserRead(first,"/api/workspace/purchases")).purchase.id,purchase.id);
  assert.equal((await browserRead(first,"/api/workspace")).apps[0].jobId,home.apps[0].jobId);
}

async function verifyPrivateDraft(page,state,origin,open) {
  const {draft}=state;
  const restricted=value=>{
    const text=JSON.stringify(value);
    assert.ok(![draft.worker,"preview.example.invalid","child-fixture","parent-fixture","second-fixture",
      ...draft.grants,...[...state.operations.values()].map(op=>op.key)].some(value=>text.includes(value)),
      "A private upstream URL, key or grant reached the client");
  };
  function noStore(headers) {
    assert.match(headers["cache-control"],/private/);
    assert.match(headers["cache-control"],/no-store/);
    for(const key of ["cdn-cache-control","cloudflare-cdn-cache-control"]) assert.equal(headers[key],"no-store");
  }
  async function ready(scope) {
    await scope.getByRole("heading",{name:"Private planner ready",exact:true}).waitFor();
    assert.equal(await scope.locator("body").evaluate(node=>getComputedStyle(node).getPropertyValue("--draft-loaded").trim()),"yes");
    restricted(await scope.locator("html").innerHTML());
  }
  await assertSession(page,origin);
  assert.ok((await page.context().cookies(origin)).some(c=>c.name==="__Host-open_overskill_customer"));
  const workspaceResponses=[];
  page.on("response",reply=>{
    if(reply.ok() && reply.url().startsWith(origin+"/api/workspace")) workspaceResponses.push(reply);
  });
  await page.getByLabel("Describe your new app").fill("Garden planner");
  if(state.agencyPilot) await verifyBlockedPilotCredits(page,state,"build");
  await button(page,"Build app").click();
  await button(page,"View private draft").waitFor();
  const home=await browserRead(page,"/api/workspace");
  restricted(home);
  assert.equal(home.apps.length,1);
  const app=home.apps[0];
  assert.equal(app.jobId,draft.jobId);
  if(state.agencyPilot) await verifyPilotSpent(page,state,home,app);
  assert.equal(await page.locator("iframe").count(),0);
  assert.equal(draft.assets.length,0);
  const previewPath="/api/workspace/apps/"+app.id+"/preview";
  const handoff=step=>page.waitForResponse(reply=>reply.request().method()==="POST" &&
    new URL(reply.url()).pathname==="/__draft/"+step);
  const [prepare,exchange]=await Promise.all([handoff("prepare"),handoff("exchange"),button(page,"View private draft").click()]);
  const preview=new URL(prepare.url()).origin;
  const destination=new URL(preview);
  assert.equal(destination.protocol,"https:");
  assert.match(destination.hostname,/^d-[0-9a-f]{32}\.preview\.agency\.test$/);
  assert.equal(destination.port,new URL(origin).port);
  for(const [reply,step] of [[prepare,"prepare"],[exchange,"exchange"]]) {
    assert.equal(reply.url(),preview+"/__draft/"+step);
    assert.equal(reply.status(),204);
    noStore(reply.headers());
    assert.equal(reply.headers()["access-control-allow-origin"],origin);
    assert.equal(reply.headers()["access-control-allow-credentials"],"true");
  }
  const frame=page.locator('iframe[title="App preview"]');
  await ready(frame.contentFrame());
  assert.equal(await frame.getAttribute("src"),preview+"/");
  assert.equal(await frame.getAttribute("referrerpolicy"),"no-referrer");
  assert.deepEqual((await frame.getAttribute("sandbox")).split(" ").sort(),["allow-same-origin","allow-scripts"]);
  const link=page.getByRole("link",{name:"Open preview in new tab"});
  assert.equal(await link.getAttribute("href"),preview+"/");
  const [popup,shown]=await Promise.all([
    page.context().waitForEvent("page"),
    page.context().waitForEvent("response",r=>r.url()===preview+"/" && r.request().isNavigationRequest()),
    link.click(),
  ]);
  await ready(popup);
  assert.equal(popup.url(),preview+"/");
  assert.equal(await popup.evaluate(()=>window.opener===null && !document.referrer),true);
  assert.equal(shown.status(),200);
  noStore(shown.headers());
  assert.ok(shown.headers()["content-security-policy"].includes("frame-ancestors "+origin));
  assert.match(shown.headers()["content-security-policy"],/connect-src 'none'/);
  await snapshot(page,"hosted-private-draft");
  for(const file of ["/","/quiz.css","/quiz.js"]) {
    assert.ok(draft.assets.filter(a=>a.method==="GET" && a.file===file).length>=2,file+" must be rechecked in both documents");
  }
  const cookies=await page.context().cookies(preview);
  assert.ok(cookies.length && cookies.every(c=>c.domain===destination.hostname && c.secure && c.httpOnly &&
    c.name.startsWith("__Host-") && c.path==="/"));
  // The static page deliberately cannot issue fetch() calls. Exercise HEAD
  // separately at the same TLS edge with the first browser's draft cookie.
  async function head() {
    return new Promise((resolve,reject)=>{
      const req=tlsRequest({hostname:"127.0.0.1",port:destination.port,servername:destination.hostname,
        ca:draft.ca,method:"HEAD",path:"/quiz.js",agent:false,
        headers:{host:destination.host,cookie:cookies.map(c=>c.name+"="+c.value).join("; ")}},reply=>{
        reply.resume();
        reply.once("end",()=>resolve({status:reply.statusCode,headers:reply.headers}));
      });
      req.once("error",reject);
      req.end();
    });
  }
  const metadata=await head();
  assert.equal(metadata.status,200);
  noStore(metadata.headers);
  assert.ok(draft.assets.some(a=>a.method==="HEAD" && a.file==="/quiz.js"));
  for(const reply of [...workspaceResponses]) restricted(await reply.text());
  restricted(await page.evaluate(()=>[localStorage,sessionStorage,document.documentElement.innerHTML]));
  assert.ok(!draft.edge.some(r=>r.upstream || (r.onDraft && (r.customer || r.login))));
  assert.ok(draft.edge.some(r=>!r.onDraft && r.login && r.path.startsWith("/api/customer/callback")));
  assert.ok(draft.edge.some(r=>!r.onDraft && r.customer && r.path===previewPath));
  assert.deepEqual(draft.edge.filter(r=>r.onDraft && r.method==="POST").map(r=>[r.path,r.origin]),
    [["/__draft/prepare",origin],["/__draft/exchange",origin]]);

  // A second invited, provisioned customer receives neither an authorization
  // from the builder nor any static bytes by copying the first client's URL.
  const second=await open(1024);
  state.subject="second";
  await second.goto(origin+"/workspace");
  await second.getByRole("link",{name:"Continue securely"}).click();
  if(state.agencyPilot) {
    await button(second,"Create workspace").click();
    await second.locator("#supervised-pilot").filter({hasText:"Checkout and building are closed"}).waitFor();
    await second.getByRole("heading",{name:"Try a shared quiz"}).waitFor();
    assert.equal(await second.getByRole("button",{name:/^(New app|Build app|Buy pack)$/}).count(),0);
    const sample=second.getByRole("region",{name:"Sample quiz"});
    await sample.waitFor();
    assert.equal(await page.getByRole("region",{name:"Sample quiz"}).count(),0);
    const changes=[];
    const track=r=>{if(r.method()!=="GET")changes.push(r.method());};
    second.on("request",track);
    const size=second.viewportSize();
    await second.setViewportSize({width:390,height:844});
    await sample.getByRole("radio",{name:"I’m just exploring"}).check();
    await sample.getByRole("status").filter({hasText:"Start with a short introduction"}).waitFor();
    await second.keyboard.press("ArrowDown");
    await sample.getByRole("status").filter({hasText:"Choose a planning session"}).waitFor();
    assert.equal(await sample.locator("a,form,button").count(),0);
    assert.ok(await sample.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    await sample.scrollIntoViewIfNeeded();
    await snapshot(second,"waiting-sample");
    await sample.getByRole("radio",{name:"I’m already a client"}).check();
    await sample.getByRole("status").filter({hasText:"Schedule a follow-up"}).waitFor();
    second.off("request",track);
    assert.deepEqual(changes,[]);
    assert.ok(!(await browserRead(second,"/api/workspace")).quizDraft);
    await second.setViewportSize(size);
    await button(second,"Credits & account").click();
    await second.getByText(/Your quiz is free/).waitFor();
    assert.equal(await second.getByText("Pack ID fixture",{exact:true}).count(),0);
    await second.getByRole("button",{name:/^Your apps/}).click();
    await second.getByRole("heading",{name:"Try a shared quiz"}).waitFor();
  } else await verifyCapacityRetry(second,page,state,origin,home);
  state.subject="creator";
  const other=await browserRead(second,"/api/workspace");
  assert.notEqual(home.user.id,other.user.id);
  assert.equal(other.apps.length,0);
  if(state.agencyPilot) {
    assert.equal(other.provisioned,true);
    assert.equal(other.quizOnly,true);
    state.pilotPeer=other.user.id;
    assert.deepEqual(other.limits.supervised,{checkout:"closed",build:"closed"});
    assert.equal((await browserRead(second,"/api/workspace/purchases")).purchase,null);
    await pilotRefusal(second,other.user.id,"purchases",{packId:"fixture",credits:1000,priceCents:1000,previousPurchaseId:null},"purchase");
  }
  const status=await second.evaluate(async ({path,id,jobId})=>(await fetch(path,{
    method:"POST",headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":id},
    body:JSON.stringify({step:"begin",jobId}),
  })).status,{path:previewPath,id:other.user.id,jobId:app.jobId});
  assert.equal(status,404);
  async function denied(tab,path) {
    // Chromium may render its own error page for an empty HTTP 404.
    const url=preview+path;
    const [reply]=await Promise.all([
      tab.waitForResponse(r=>r.url()===url && r.request().isNavigationRequest()),
      tab.goto(url).catch(err=>{if(!err.message.includes("ERR_HTTP_RESPONSE_CODE_FAILURE")) throw err;}),
    ]);
    assert.equal(reply.status(),404);
    noStore(reply.headers());
    assert.ok(!reply.headers().location);
    assert.equal(await tab.getByText("Private planner ready").count(),0);
  }
  const served=draft.assets.length;
  await denied(second,"/");
  await denied(second,"/quiz.js");
  await denied(second,"/api/customer/me");
  assert.equal(draft.assets.length,served);
  await button(page,"Sign out").click();
  await page.getByRole("link",{name:"Continue securely"}).waitFor();
  assert.equal((await browserRead(page,"/api/customer/me")).authenticated,false);
  await denied(popup,"/");
  assert.equal((await head()).status,404);
  // Signing back in cannot revive a grant tied to the retired session.
  await page.getByRole("link",{name:"Continue securely"}).click();
  await page.locator("#workspace-balance").waitFor();
  assert.equal((await browserRead(page,"/api/workspace")).user.id,home.user.id);
  assert.equal((await head()).status,404);
  assert.equal(draft.assets.length,served);
  assert.equal(state.created,2);
  assert.equal(state.builds,1);
  assert.equal(state.publishes,0);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.equal(state.calls.filter(p=>p==="generation_queue/creator_operation_v1").length,1);
}

async function verifyStoppedPilotBuild(page,state,origin,id) {
  const path="/api/workspace/apps/"+id;
  const {app}=await browserRead(page,path);
  assert.equal(app.submissionState,"confirmed");
  assert.equal(app.status.job_id,app.jobId);
  const viewport=page.viewportSize();
  const stopped=page.locator('#build-stopped[role="status"]');
  const help=stopped.getByRole("link",{name:"Get help",exact:true});
  const writes=[];
  const record=request=>{
    if(request.url().startsWith(origin+"/api/workspace/") && request.method()!=="GET")
      writes.push(request.method()+" "+new URL(request.url()).pathname);
  };
  // Only replace the read for this app. The approval, original order and
  // server-side draft stay intact throughout the client's status checks.
  let result={...app.status,status:"failed",app:null,job_id:"another-job"};
  const read=route=>route.request().method()==="GET"
    ? route.fulfill({json:{app:{...app,status:result}}})
    : route.continue();
  await page.route(origin+path,read);
  page.context().on("request",record);
  try {
    // A stale reply for another job cannot label this one as failed.
    await button(page,"Refresh app").click();
    await page.getByText("Needs attention",{exact:true}).waitFor();
    assert.equal(await stopped.count(),0);
    for(const status of ["failed","cancelled"]) {
      result={...app.status,status,app:null};
      if(status==="cancelled") await page.setViewportSize({width:390,height:844});
      await button(page,status==="failed"?"Refresh app":"Check build status").click();
      await stopped.getByRole("heading",{name:"Build "+status,exact:true}).waitFor();
      assert.equal(await stopped.locator("code").innerText(),id);
      assert.match(await stopped.innerText(),/Don’t buy another pack/);
      assert.match(await stopped.innerText(),/contact your agency/i);
      assert.equal(await help.getAttribute("href"),"/help#build-stopped-help");
      assert.equal(await page.locator("#supervised-pilot").count(),0);
      assert.doesNotMatch(await page.locator("body").innerText(),/Refresh the app to check whether your draft is ready|Preview only|Your first build request has been used|One edit is approved/);
      for(const name of ["Send app changes","View private draft","Publish publicly","Buy existing pack"]) {
        assert.equal(await button(page,name).count(),0,name);
      }
      assert.equal(await page.locator('iframe[title="App preview"], #edit-prompt').count(),0);
      await snapshot(page,"pilot-build-"+status);
    }
    // Let the client read their agency's instructions alongside the app.
    // The contact link must not put the private reference in an email.
    const [guide]=await Promise.all([page.context().waitForEvent("page",{timeout:12000}),help.click({button:"middle"})]);
    try {
      await guide.setViewportSize({width:390,height:844});
      const advice=guide.locator("#build-stopped-help");
      await advice.getByRole("heading",{name:"My build failed or was cancelled",exact:true}).waitFor();
      assert.equal(guide.url(),origin+"/help#build-stopped-help");
      assert.equal(await advice.getByRole("link",{name:"Return to your workspace"}).getAttribute("href"),"/workspace");
      assert.equal(await guide.getByRole("link",{name:"team@example.invalid"}).getAttribute("href"),"mailto:team@example.invalid");
      await snapshot(guide,"pilot-build-help");
    } finally {
      await guide.close();
    }
    await button(stopped,"Review credits").click();
    await page.getByText("Credits belong to this workspace.",{exact:false}).waitFor();
    await button(page,"Return to "+app.name).click();
    await stopped.getByRole("heading",{name:"Build cancelled"}).waitFor();
  } finally {
    await page.unroute(origin+path,read);
  }
  await button(stopped,"Check build status").click();
  await button(page,"View private draft").waitFor();
  await button(page,"Send app changes").waitFor();
  assert.equal(await stopped.count(),0);
  page.context().off("request",record);
  assert.deepEqual(writes,[]);
  assert.equal(state.builds,1);
  assert.equal(state.publishes,0);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  await page.setViewportSize(viewport);
}

// A settled pack and an approval do not guarantee available credits. On a
// phone the sidebar is hidden, so the composer must explain how to recover.
async function verifyBlockedPilotCredits(page,state,kind) {
  const editing=kind==="edit";
  const field=page.locator(editing?"#edit-prompt":"#new-app-prompt");
  const submit=button(page,editing?"Send app changes":"Build app");
  const enabled=submit.and(page.locator(":enabled"));
  const notice=page.locator("#supervised-pilot");
  const refresh=button(page,"Refresh credits");
  const prompt=editing?"Add a calendar":"Garden planner";
  const viewport=page.viewportSize();
  const writes=[];
  const record=request=>{
    const path=new URL(request.url()).pathname;
    if(path.startsWith("/api/workspace/") && request.method()!=="GET") writes.push(path);
  };
  page.on("request",record);
  try {
    await page.setViewportSize({width:390,height:844});
    await enabled.waitFor();
    assert.equal(await page.locator("#workspace-balance").isVisible(),false);
    assert.equal(await refresh.count(),0);
    const before=state.calls.length;
    for(const [mode,message] of [
      ["held","Your credits are reserved for work in progress."],
      ["empty","You have no credits available for this "+kind+"."],
      ["unavailable","Your credit balance is unavailable."],
    ]) {
      state.pilotFunding=mode;
      const control=mode==="held"?button(notice,"Refresh limits"):refresh;
      const [reply]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname==="/api/workspace/credits"),
        control.click(),
      ]);
      const credits=await reply.json();
      if(mode==="unavailable") assert.equal(credits.telemetry,"unavailable");
      else {
        assert.equal(credits.telemetry,"creator_usage_v1");
        assert.equal(credits.meter.metrics.available_for_admission.value,0);
        assert.equal(credits.meter.metrics.reservations.value,mode==="held"?1000-state.builds:0);
      }
      await page.getByText(message).first().waitFor();
      await refresh.waitFor();
      assert.ok(await submit.isDisabled());
      assert.equal(await field.inputValue(),prompt);
      assert.equal(await button(page,"Buy existing pack").count(),0);
      assert.equal(await button(page,"Continue on Whop").count(),0);
      await refresh.scrollIntoViewIfNeeded();
      await snapshot(page,"pilot-"+kind+"-"+mode);
    }
    delete state.pilotFunding;
    await refresh.click();
    await enabled.waitFor();
    await notice.filter({hasText:editing?"One edit is approved":"One new build is approved"}).waitFor();
    assert.equal(await refresh.count(),0);
    assert.equal(await field.inputValue(),prompt);
    assert.equal(state.builds,editing?1:0);
    assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
    assert.ok(!state.calls.slice(before).includes("usage"));
    assert.deepEqual(writes,[],"Only the explicit submit after recovery may start work");
  } finally {
    delete state.pilotFunding;
    page.off("request",record);
    await page.setViewportSize(viewport);
  }
}

async function verifyPilotContinuation(page,state,origin,restart) {
  const readHome=()=>browserRead(page,"/api/workspace");
  const initial=await readHome();
  const [app]=initial.apps;
  const user=initial.user.id;
  const pay=async()=>(await browserRead(page,"/api/workspace/purchases")).purchase;
  const order=await pay();
  const publish=button(page,"Publish publicly");
  const edit=button(page,"Send app changes");
  const frame=page.frameLocator('iframe[title="App preview"]');
  const approval=(stage,job)=>({stage,appId:state.draft.appId,expectedJobId:job,previewReviewed:true,
    ...(stage==="publish" && {expectedPreviewVerificationId:verifiedPreview(job).preview_verification_id,
      expectedSourceDigest:verifiedPreview(job).source_digest})});
  const attemptEdit=job=>pilotRefusal(page,user,"generate",
    {appId:app.id,expectedJobId:job,requestId:randomUUID(),prompt:"Add a calendar"},"build");
  const attemptPublish=job=>pilotRefusal(page,user,"apps/"+app.id+"/deploy",{expectedJobId:job},"publish");
  async function reopen(stage,job,expected=stage) {
    await restart(order.receiptId,approval(stage,job),expected);
    const home=await readHome();
    assert.equal(home.user.id,user);
    assert.deepEqual(home.apps.map(a=>a.id),[app.id]);
    assert.equal(home.apps[0].jobId,job);
    assert.equal((await pay()).id,order.id);
    assert.equal((await pay()).receiptId,order.receiptId);
    assert.equal(home.limits.supervised.build,"used");
    assert.equal(home.limits.supervised.checkout,"used");
    await page.getByRole("heading",{name:app.name,exact:true}).click();
    await button(page,"View private draft").waitFor();
    return home.limits.supervised.continuation;
  }
  // A publication setting alone cannot turn the first approval into two.
  assert.equal(await reopen("publish",app.jobId,"offer_revision_mismatch"),undefined);
  assert.equal(await publish.count(),0);
  await attemptPublish(app.jobId);
  assert.equal(state.publishes,0);

  assert.deepEqual(await reopen("edit",app.jobId),
    {stage:"edit",appId:app.id,expectedJobId:app.jobId,state:"one"});
  await verifyStoppedPilotBuild(page,state,origin,app.id);
  assert.equal(await publish.count(),0);
  await attemptPublish(app.jobId);
  // A daily cap can temporarily prevent an approved edit. Show the reset
  // time and require a fresh access check before re-enabling the action.
  const accessUrl=origin+"/api/workspace?view=access";
  const access=await browserRead(page,"/api/workspace?view=access");
  assert.equal(access.limits.builds,1);
  const capped={...access,limits:{...access.limits,dailyLimit:1}};
  const notice=page.locator("#supervised-pilot");
  const cap=route=>route.fulfill({json:capped});
  await page.route(accessUrl,cap);
  try {
    await button(notice,"Refresh limits").click();
    await notice.filter({hasText:"reached the daily build limit"}).waitFor();
    assert.equal(await notice.locator("time").getAttribute("datetime"),access.limits.resetsAt);
    assert.ok(await edit.isDisabled());
    assert.equal(state.builds,1);
  } finally {
    await page.unroute(accessUrl,cap);
  }
  await button(notice,"Refresh limits").click();
  await notice.filter({hasText:"One edit is approved"}).waitFor();
  await button(page,"View private draft").click();
  await frame.getByRole("heading",{name:"Private planner ready"}).waitFor();
  await page.locator("#edit-prompt").fill("Add a calendar");
  await checkSignedInAccount(page,initial.user,"agency-return-edit");
  assert.equal(await page.locator("#edit-prompt").inputValue(),"Add a calendar");
  assert.equal(state.builds,1);
  await verifyBlockedPilotCredits(page,state,"edit");
  await snapshot(page,"one-approved-edit");
  await edit.click();
  const changed=page.locator("#supervised-pilot");
  await changed.filter({hasText:"Your first build request has been used"}).waitFor();
  await button(page,"View private draft").click();
  await frame.getByRole("heading",{name:"Calendar added"}).waitFor();
  const [updated]=(await readHome()).apps;
  assert.equal(updated.id,app.id);
  assert.equal(updated.jobId,"job2");
  assert.equal(state.builds,2);
  assert.equal(await edit.count(),0);
  assert.equal(await publish.count(),0);
  await attemptEdit(updated.jobId);
  await attemptPublish(updated.jobId);
  const usage=await browserRead(page,"/api/workspace/credits");
  assert.equal(usage.balance.credits,998);
  assert.equal(usage.meter.metrics.gross_recorded_generation_debits.value,2);
  await page.setViewportSize({width:390,height:900});
  assert.deepEqual(await reopen("publish",updated.jobId),
    {stage:"publish",appId:app.id,expectedJobId:updated.jobId,state:"one"});
  await attemptEdit(updated.jobId);
  assert.equal(await edit.count(),0);
  const reviewed=verifiedPreview(updated.jobId);
  const noReviewDetails=(value,proof=reviewed)=>{
    const text=JSON.stringify(value);
    assert.doesNotMatch(text,/preview_verification_id|source_digest|previewVerificationId|sourceDigest/i);
    for(const pin of [...Object.values(reviewed),...Object.values(proof)]) assert.ok(!text.includes(String(pin)));
  };
  const deployPath="/api/workspace/apps/"+app.id+"/deploy";
  async function requestPublish(reviewRef) {
    return page.evaluate(async ({user,deployPath,expectedJobId,reviewRef})=>{
      const reply=await fetch(deployPath,{method:"POST",
        headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":user},
        body:JSON.stringify({expectedJobId,reviewRef})});
      return {status:reply.status,headers:Object.fromEntries(reply.headers),data:await reply.json()};
    },{user,deployPath,expectedJobId:updated.jobId,reviewRef});
  }
  assert.equal(await publish.isDisabled(),true);
  assert.equal((await requestPublish()).status,409);
  assert.equal((await requestPublish("x".repeat(43))).status,409);
  // Intercept the HTML navigation after HEAD. A prepared ticket alone
  // cannot authorize publication until the listener serves the actual page.
  const previewPath=origin+"/api/workspace/apps/"+app.id+"/preview";
  // A failed iframe request also fires load. The builder must check its
  // listener, keep publication off and offer a retry with the same approval.
  const failedCheck=page.waitForResponse(r=>r.url()===previewPath && r.request().postDataJSON()?.step==="served");
  const draftRoot=/^https:\/\/d-[a-f0-9]{32}\.[^/]+\/$/;
  await page.route(draftRoot,route=>route.fulfill({status:409,contentType:"text/html",body:"Unavailable"}),{times:1});
  await button(page,"View private draft").click();
  const failed=await failedCheck;
  assert.equal(failed.status(),409);
  noReviewDetails(await failed.json());
  await page.getByRole("heading",{name:"Couldn’t open the draft"}).waitFor();
  assert.equal(await publish.isDisabled(),true);
  assert.equal(state.publishes,0);
  await snapshot(page,"approved-draft-retry");
  const finish=page.waitForResponse(r=>r.url()===previewPath && r.request().postDataJSON()?.step==="finish");
  let release;
  const pause=new Promise(resolve=>release=resolve);
  let started;
  const navigation=new Promise(resolve=>started=resolve);
  const stop=async route=>{started();await pause;await route.continue();};
  await page.route(draftRoot,stop,{times:1});
  let reviewRef;
  try {
    await button(page,"Try preview again").click();
    const response=await (await finish).json();
    noReviewDetails(response);
    reviewRef=response.reviewRef;
    assert.match(reviewRef,/^[A-Za-z0-9_-]{43}$/);
    await Promise.race([navigation,delay(6000).then(()=>{throw new Error("No private preview request")})]);
    assert.equal((await requestPublish(reviewRef)).status,409);
    assert.equal(state.publishes,0);
  } finally {
    release();
  }
  await frame.getByRole("heading",{name:"Calendar added"}).waitFor();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent==="Publish publicly"&&!b.disabled));
  // A fresh grant for the same completed job is insufficient if the service
  // lacks review metadata or the approved preview or source has changed.
  for(const proof of [{},{...reviewed,preview_verification_id:reviewed.preview_verification_id+1},
    {...reviewed,source_digest:digest("unreviewed source")}]) {
    const grants=state.draft.grants.size;
    state.draft.previewOverride=proof;
    try {
      const result=await requestPublish(reviewRef);
      assert.equal(result.status,409);
      assert.equal(result.data.code,"stale_publication");
      assert.ok(state.draft.grants.size>grants);
      noReviewDetails(result,proof);
      assert.equal(state.publishes,0);
      assert.equal(state.operations.has("deploy"),false);
    } finally {
      delete state.draft.previewOverride;
    }
    const home=await readHome();
    noReviewDetails(home);
    assert.equal(home.limits.supervised.continuation.state,"one");
    assert.equal(home.apps[0].deployState,"idle");
  }
  // An agency permission lasts an hour here. The approved files close
  // first. The UI must use the earlier deadline and preserve the one slot.
  const noticeBar=page.locator('[data-approval]');
  const deadline=noticeBar.locator("time");
  assert.equal(await deadline.getAttribute("datetime"),new Date(state.draft.submitBy).toISOString());
  const pendingText=page.getByText("Check each result and link before you publish.",{exact:true});
  // The published version must still match the draft the client viewed.
  // A rejected review hides both the stale approval and the unavailable
  // preview until the user checks the saved version again.
  await pendingText.waitFor();
  state.draft.previewOverride={...reviewed,source_digest:digest("changed after review")};
  try {
    const [stale]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+deployPath && r.request().method()==="POST"),
      page.waitForEvent("dialog").then(d=>d.accept()),publish.click(),
    ]);
    assert.equal(stale.status(),409);
    assert.equal((await stale.json()).code,"stale_publication");
    const warning=page.getByRole("alert").filter({hasText:"no longer matches"});
    await warning.waitFor();
    assert.ok(await button(warning,"Refresh state").evaluate(b=>b.getBoundingClientRect().height>=44));
    assert.equal(await noticeBar.count()+await publish.count()+await button(page,"View private draft").count(),0);
    assert.equal(await page.getByText(/One publication is approved|Choose View private draft/).count(),0);
    assert.equal((await readHome()).limits.supervised.continuation.state,"one");
    assert.equal(state.publishes,0);
    assert.equal(state.operations.has("deploy"),false);
    await warning.scrollIntoViewIfNeeded();
    await snapshot(page,"publication-approval-changed");
  } finally {
    delete state.draft.previewOverride;
  }
  await button(page.getByRole("alert"),"Refresh state").click();
  await button(page,"View private draft").waitFor();
  assert.ok(await publish.isDisabled());
  await button(page,"View private draft").click();
  await pendingText.waitFor();
  assert.equal(state.publishes,0);
  const reloadReview=async (submitBy)=>{
    state.draft.submitBy=submitBy;
    const check=page.waitForResponse(r=>r.url()===previewPath && r.request().postDataJSON()?.step==="served");
    const replacement=page.waitForResponse(r=>r.url()===previewPath && r.request().postDataJSON()?.step==="finish");
    await button(page,"Reload preview").click();
    const ack=await (await check).json();
    const token=(await (await replacement).json()).reviewRef;
    noReviewDetails(ack);
    assert.deepEqual(Object.keys(ack).sort(),["publication","served"]);
    assert.equal(ack.served,true);
    if(submitBy===false) assert.equal(ack.publication,null);
    else {
      assert.deepEqual(Object.keys(ack.publication).sort(),["checkedAt","submitBy"]);
      assert.equal(ack.publication.submitBy,new Date(submitBy).toISOString());
    }
    await frame.getByRole("heading",{name:"Calendar added"}).waitFor();
    return token;
  };
  const expiredReview=noticeBar.getByText(/The deadline to publish this version passed/);
  for(const [by,label] of [[false,"unknown"],[Date.now()-1000,"closed"]]){
    const unusable=await reloadReview(by);
    await (by===false?noticeBar.getByText(/can’t confirm the deadline/):expiredReview).waitFor();
    assert.ok(await publish.isDisabled());
    assert.equal(await deadline.count(),0);
    const rejected=await requestPublish(unusable);
    assert.equal(rejected.status,409);
    assert.equal(rejected.data.code,"stale_publication");
    assert.equal((await readHome()).limits.supervised.continuation.state,"one");
    assert.equal(state.publishes,0);
    const footer=page.getByText(by===false?/Publishing deadline unavailable/:/Publishing closed for this version/);
    await footer.waitFor();
    assert.equal(await page.getByRole("link",{name:/See publishing deadline/}).count(),0);
    await footer.scrollIntoViewIfNeeded();
    await snapshot(page,"publication-review-"+label);
    await noticeBar.scrollIntoViewIfNeeded();
    await snapshot(page,"publication-decision-"+label);
  }
  // Let a real native confirmation cross the server deadline. No request
  // may leave the page when the customer returns to the tab.
  const end=Date.now()+4000;
  const expiredRef=await reloadReview(end);
  await pendingText.waitFor();
  assert.equal(await deadline.getAttribute("datetime"),new Date(end).toISOString());
  const wrongWrites=[];
  const watch=r=>{if(r.url()===origin+deployPath && r.method()==="POST")wrongWrites.push(r.method());};
  page.on("request",watch);
  try {
    const confirmation=page.waitForEvent("dialog",{timeout:4500}).then(async dialog=>{
      assert.equal(dialog.type(),"confirm");
      await delay(Math.max(0,end-Date.now())+150);
      await dialog.accept();
    });
    await Promise.all([confirmation,publish.click()]);
    await expiredReview.waitFor({timeout:4000});
    assert.ok(await publish.isDisabled());
    assert.deepEqual(wrongWrites,[]);
  }finally{page.off("request",watch);}
  assert.equal((await requestPublish(expiredRef)).status,409);
  assert.equal(state.publishes,0);
  assert.equal((await readHome()).limits.supervised.continuation.state,"one");
  // A separate test approval and fresh document are required to continue.
  state.draft.submitBy=Date.now()+120_000;
  const oldRef=reviewRef;
  await reopen("publish",updated.jobId);
  assert.equal((await requestPublish(oldRef)).status,409);
  const fresh=page.waitForResponse(r=>r.url()===previewPath && r.request().postDataJSON()?.step==="finish");
  await button(page,"View private draft").click();
  reviewRef=(await (await fresh).json()).reviewRef;
  assert.notEqual(reviewRef,oldRef);
  await frame.getByRole("heading",{name:"Calendar added"}).waitFor();
  assert.equal((await requestPublish(oldRef)).status,409);
  assert.equal(state.publishes,0);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent==="Publish publicly"&&!b.disabled));
  const jump=page.getByRole("link",{name:/See publishing deadline/});
  await jump.scrollIntoViewIfNeeded();
  await snapshot(page,"publication-review-return");
  const address=page.url();
  await jump.focus();
  await page.keyboard.press("Enter");
  assert.ok(await noticeBar.evaluate(el=>el===document.activeElement));
  assert.equal(page.url(),address);
  assert.ok((await deadline.boundingBox()).y>=0);
  await snapshot(page,"one-approved-publication");
  const confirm=async yes=>{
    // A client clicks inside the cross-origin preview immediately before
    // publishing. Returning focus to the builder must preserve that click.
    await frame.getByRole("heading",{name:"Calendar added"}).click();
    assert.ok(await page.evaluate(()=>document.activeElement?.tagName==="IFRAME"));
    const dialog=page.waitForEvent("dialog",{timeout:4000}).then(async d=>{
      const message=d.message();
      if(yes && /Anyone with the link/.test(message)) await d.accept(); else await d.dismiss();
      assert.equal(d.type(),"confirm");
      assert.match(message,/Anyone with the link/);
    });
    await Promise.all([dialog,publish.click()]);
  };
  let releaseCheck;
  const checking=new Promise(resolve=>{releaseCheck=resolve;});
  const heldAccess=async route=>{await checking;await route.continue();};
  await page.route(accessUrl,heldAccess,{times:1});
  try {
    await confirm(false);
    await page.getByText("Checking your publishing access…",{exact:true}).waitFor();
    assert.equal(await publish.getAttribute("aria-disabled"),"true");
    assert.ok(await publish.evaluate(el=>el===document.activeElement));
    const unexpected=[];
    const dismiss=d=>{unexpected.push(d.type());void d.dismiss();};
    page.on("dialog",dismiss);
    try { await page.keyboard.press("Enter"); } finally { page.off("dialog",dismiss); }
    assert.deepEqual(unexpected,[]);
  } finally {
    releaseCheck();
  }
  await page.getByText("Check each result and link before you publish.",{exact:true}).waitFor();
  assert.ok(await publish.evaluate(el=>el===document.activeElement));
  const cancelled=page.waitForEvent("dialog").then(async d=>{
    await d.dismiss();assert.match(d.message(),/Anyone with the link/);
  });
  await Promise.all([cancelled,page.keyboard.press("Enter")]);
  assert.equal(state.publishes,0);
  assert.equal((await readHome()).limits.supervised.continuation.state,"one");
  const copyPublic=button(page,"Copy public link");
  assert.equal(await copyPublic.count(),0,"The reviewed private draft cannot be shared");
  state.releaseStatus="unconfirmed";
  const support=page.getByTestId("publish-support");
  assert.equal(await support.count(),0);
  const [sent]=await Promise.all([page.waitForResponse(r=>r.url()===origin+deployPath && r.request().method()==="POST"),confirm(true)]);
  if(state.declinePublication) {
    assert.equal(sent.status(),422);
    assert.equal((await sent.json()).code,"publication_rejected");
    const alert=page.getByRole("alert").filter({hasText:"Publication was declined."});
    await button(alert,"Refresh state").click();
    const checkSupport=async()=>{
      await support.waitFor();
      assert.match(await support.innerText(),/Publishing approval used.*Ask your agency.*Don’t pay or submit again/);
      assert.equal(await support.getByRole("link",{name:"What to send your agency"}).getAttribute("href"),"/help#publish-support");
      assert.equal(await copyPublic.count()+await button(page,"Open app").count()+await publish.count(),0);
      const home=await readHome();
      assert.equal(home.apps[0].jobId,updated.jobId);
      assert.equal(home.apps[0].deployState,"idle");
      assert.ok(!home.apps[0].publishedUrl && !home.apps[0].receiptCheck);
      assert.equal(home.limits.supervised.continuation.state,"used");
      assert.equal(state.publishes,1);
    };
    await alert.waitFor({state:"hidden"});
    await checkSupport();
    await reopen("publish",updated.jobId,"offer_stage_used");
    await checkSupport();
    await support.getByRole("link").click();
    await page.locator("#publish-support:target").waitFor();
    assert.equal(state.publishes,1);
    return;
  }
  assert.equal(sent.status(),202);
  assert.deepEqual(sent.request().postDataJSON(),{expectedJobId:updated.jobId,reviewRef});
  noReviewDetails([sent.headers(),await sent.json()]);
  assert.equal(await copyPublic.count(),0,"A request is not a publication");
  const live=button(page,"Open app");
  const help=page.getByRole("link",{name:"Publication help"});
  const saved=page.getByRole("heading",{name:app.name,exact:true});
  // The host accepted request 56 and may already be serving the app.
  // Neither a failed status read nor reopening the app loses its reference.
  const unconfirmed=page.getByRole("alert").filter({hasText:"Publication unconfirmed."});
  const checkLink=button(page,"Check link again");
  const checkUnconfirmed=async()=>{
    await unconfirmed.waitFor();
    assert.match(await unconfirmed.innerText(),/may already be live.*Don’t publish again or share a link.*your agency publication reference 56 and the time privately/);
    assert.equal(await live.count()+await copyPublic.count()+await publish.count()+await edit.count(),0);
    assert.equal(await button(page,"Check publication receipt").count()+await button(page,"Check request again").count(),0);
    assert.doesNotMatch(await page.locator("body").innerText(),/Publication failed|Publication is pending|One publication is approved/);
    assert.equal(await help.getAttribute("href"),"/help#publication-unconfirmed");
    assert.ok(await checkLink.evaluate(b=>b.getBoundingClientRect().height>=44));
    assert.equal(state.publishes,1);
  };
  await checkUnconfirmed();
  await unconfirmed.scrollIntoViewIfNeeded();
  await snapshot(page,"publication-unconfirmed");
  const [publicationGuide]=await Promise.all([page.context().waitForEvent("page",{timeout:12000}),help.click({button:"middle"})]);
  try {
    await publicationGuide.setViewportSize({width:390,height:844});
    const advice=publicationGuide.locator("#publication-unconfirmed");
    await advice.getByRole("heading",{name:"My publication is unconfirmed"}).waitFor();
    assert.equal(publicationGuide.url(),origin+"/help#publication-unconfirmed");
    assert.match(await advice.innerText(),/Check link again.*without publishing again/s);
    assert.match(await advice.innerText(),/publication reference and approximate time privately/);
    assert.equal(await publicationGuide.getByRole("link",{name:"team@example.invalid"}).getAttribute("href"),"mailto:team@example.invalid");
    await snapshot(publicationGuide,"publication-unconfirmed-help");
  } finally {
    await publicationGuide.close();
  }
  const appRead=origin+"/api/workspace/apps/"+app.id;
  const waitForRead=()=>page.waitForResponse(r=>r.url()===appRead && r.request().method()==="GET");
  const beforeHold=state.trackedReads;
  await page.route(appRead,r=>r.fulfill({status:503,json:{message:"Service unavailable"}}),{times:1});
  await checkLink.click();
  await unconfirmed.filter({hasText:"couldn’t refresh the status"}).waitFor();
  await checkUnconfirmed();
  state.releaseStatus="unavailable";
  await Promise.all([waitForRead(),checkLink.click()]);
  await checkUnconfirmed();
  assert.equal(state.trackedReads,beforeHold+1);
  await page.reload();
  await saved.waitFor();
  await page.getByText("Publication unconfirmed",{exact:true}).waitFor();
  state.releaseStatus="failed";
  await Promise.all([waitForRead(),button(page,"Refresh saved apps").click()]);
  await page.getByText("Publication failed",{exact:true}).waitFor();
  assert.equal(state.trackedReads,beforeHold+2);
  assert.equal(state.publishes,1);
  assert.equal(await copyPublic.count(),0);
  await snapshot(page,"saved-app-publication-failed");
  state.releaseStatus="unavailable";
  await Promise.all([waitForRead(),saved.click()]);
  await checkUnconfirmed();
  assert.equal(state.trackedReads,beforeHold+3);
  await snapshot(page,"publication-unconfirmed-reopened");
  state.releaseStatus="failed";
  await checkLink.click();
  // A worker failure may have no link at all. The status read keeps the
  // original request, even across reload, without creating another one.
  const failNotice=page.getByRole("alert").filter({hasText:"Publication failed."});
  const checkRequest=button(page,"Check request again");
  const checkFailure=async()=>{
    await failNotice.waitFor();
    assert.match(await failNotice.innerText(),/send your agency reference 56/);
    assert.equal(await live.count()+await copyPublic.count()+await publish.count()+await noticeBar.count(),0);
    assert.equal(await button(page,"Check link again").count()+await edit.count(),0);
    assert.doesNotMatch(await page.locator("body").innerText(),/Link unconfirmed|Check publication|Publication is pending|Hold off on sharing this link|One publication is approved/);
    assert.equal(await help.getAttribute("href"),"/help#publication-failed");
    assert.ok(await checkRequest.evaluate(b=>b.getBoundingClientRect().height>=44));
    assert.equal(state.publishes,1);
  };
  await checkFailure();
  await failNotice.scrollIntoViewIfNeeded();
  await snapshot(page,"publication-failed");
  const [guide]=await Promise.all([page.context().waitForEvent("page",{timeout:12000}),help.click({button:"middle"})]);
  try {
    await guide.setViewportSize({width:390,height:844});
    const advice=guide.locator("#publication-failed");
    await advice.getByRole("heading",{name:"My publication failed"}).waitFor();
    assert.equal(guide.url(),origin+"/help#publication-failed");
    assert.match(await advice.innerText(),/Check request again/);
    assert.match(await advice.innerText(),/Send your agency the publication reference and approximate time privately/);
    assert.match(await advice.innerText(),/email address under Still stuck\?/);
    assert.ok(await guide.getByRole("heading",{name:"Still stuck?",exact:true}).isVisible());
    assert.equal(await guide.getByRole("link",{name:"team@example.invalid"}).getAttribute("href"),"mailto:team@example.invalid");
    await snapshot(guide,"publication-failed-help");
  } finally {
    await guide.close();
  }
  await page.reload();
  await saved.waitFor();
  await page.getByText("Publication failed",{exact:true}).waitFor();
  await saved.click();
  await checkFailure();
  await attemptPublish(updated.jobId);
  const beforeRecheck=state.trackedReads;
  await checkRequest.focus();
  await Promise.all([
    page.waitForResponse(r=>r.url()===origin+"/api/workspace/apps/"+app.id && r.request().method()==="GET"),
    page.keyboard.press("Enter"),
  ]);
  await checkFailure();
  assert.equal(state.trackedReads,beforeRecheck+1);
  assert.ok(await checkRequest.evaluate(el=>el===document.activeElement));
  // Simulate a corrected status for that same tracked request.
  state.releaseStatus="deployed";
  await checkRequest.click();
  await live.waitFor();
  assert.equal(await help.count()+await checkRequest.count()+await failNotice.count(),0);
  assert.equal(state.publishes,1);
  const releaseRef = await checkOpenAction(page);
  assert.equal(await noticeBar.count(),0);
  await notice.filter({hasText:"Open the public link in a signed-out browser"}).waitFor();
  assert.equal(await page.getByText("Custom domains",{exact:true}).count(),0);
  await snapshot(page,"one-confirmed-publication");
  assert.equal(await copyPublic.count(),1,"The confirmed public page needs a copy action for signed-out testing");
  await page.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async url=>{
      if(!window.canCopyLink) throw new Error("Clipboard unavailable");
      window.copiedLink=url;
    }}});
  });
  await copyPublic.click();
  const manual=page.getByRole("textbox",{name:"Public app address",exact:true});
  await manual.waitFor();
  assert.equal(await manual.inputValue(),"https://published.example.invalid/");
  assert.ok(await manual.evaluate(field=>field.readOnly && document.activeElement===field &&
    field.selectionStart===0 && field.selectionEnd===field.value.length));
  assert.equal(await page.evaluate(()=>window.copiedLink),undefined);
  await snapshot(page,"public-link-manual");
  await page.evaluate(()=>{window.canCopyLink=true;});
  await copyPublic.focus();
  await page.keyboard.press("Enter");
  await page.getByText("Public link copied.",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.copiedLink),"https://published.example.invalid/");
  assert.equal(await manual.count(),0);
  assert.ok(await copyPublic.evaluate(b=>b===document.activeElement));
  await snapshot(page,"public-link-copied");
  // Leave the editor open while Core retires this publication. The old URL
  // still appears in the provider's general app summary.
  await page.evaluate(()=>{delete window.copiedLink;});
  const sentToRetired=[];
  await page.context().route("https://published.example.invalid/**",r=>{
    sentToRetired.push(r.request().url());
    return r.fulfill({contentType:"text/html",body:"<h1>Old address</h1>"});
  });
  state.releaseStatus="superseded";
  const beforeOpen=state.trackedReads;
  const [obsolete,blocked]=await Promise.all([
    page.waitForEvent("popup"),
    page.context().waitForEvent("response",r=>r.url()===origin+"/api/workspace/apps/"+app.id+"?view=open&release="+releaseRef),
    live.focus().then(()=>page.keyboard.press("Enter")),
  ]);
  assert.equal(blocked.status(),409);
  assert.equal(blocked.headers()["cache-control"],"no-store");
  await obsolete.getByRole("heading",{name:/couldn’t confirm this public link/}).waitFor();
  assert.doesNotMatch(await obsolete.locator("body").innerText(),/published\.example|job-|form data/i);
  assert.equal(await obsolete.evaluate(()=>window.opener),null);
  assert.ok(await obsolete.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await snapshot(obsolete,"retired-address");
  assert.deepEqual(sentToRetired,[],"Do not visit a retired publication");
  assert.equal(state.trackedReads,beforeOpen+1);
  assert.equal(state.publishes,1);
  await obsolete.close();
  const beforeCopy=state.trackedReads;
  await copyPublic.click();
  const expired=page.getByText(/couldn’t confirm this public link/i);
  await expired.waitFor({timeout:5000});
  const retryLink=button(page,"Check link again");
  await retryLink.waitFor({timeout:3000});
  assert.match(await expired.innerText(),/nothing was copied/i);
  assert.ok(await retryLink.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().height>=44));
  const noStaleGuidance=async()=>{
    assert.equal(await page.getByText(/first build request has been used|publication request accepted|refresh the app to check whether your draft is ready/i).count(),0);
    assert.equal(await page.getByText(/preview only · powered by/i).count(),0);
  };
  await noStaleGuidance();
  assert.equal(await page.evaluate(()=>window.copiedLink),undefined);
  assert.equal(await manual.count(),0);
  assert.equal(await live.count(),0);
  assert.equal(await copyPublic.count(),0);
  assert.equal(state.trackedReads,beforeCopy+1);
  await snapshot(page,"public-link-withdrawn");
  await page.keyboard.press("Enter");
  await page.getByText(/support.*reference/i).filter({hasText:/superseded/i}).waitFor({timeout:5000});
  await noStaleGuidance();
  assert.equal(state.trackedReads,beforeCopy+2);
  assert.equal(await live.count()+await copyPublic.count()+await manual.count(),0);
  assert.equal(await page.evaluate(()=>window.copiedLink),undefined);
  assert.ok(await retryLink.evaluate(el=>el===document.activeElement));
  await snapshot(page,"public-link-still-held");
  state.releaseStatus="deployed";
  const checkUrl=origin+"/api/workspace/apps/"+app.id+"?view=publication&release="+releaseRef;
  await retryLink.click();
  await live.waitFor();
  assert.equal(await retryLink.count(),0);
  assert.ok(await copyPublic.evaluate(el=>el===document.activeElement));
  assert.equal(await page.evaluate(()=>window.copiedLink),undefined);
  assert.equal(state.publishes,1);
  // A stable URL can now point to a new job in another tab. Even if
  // copying is denied, the old editor must not reveal a fallback address.
  await page.evaluate(()=>{window.canCopyLink=false;});
  await page.route(checkUrl,r=>r.fulfill({json:{id:app.id,jobId:"job-new",url:"https://published.example.invalid/"}}),{times:1});
  await copyPublic.click();
  await expired.waitFor();
  assert.equal(await manual.count(),0);
  assert.equal(await live.count(),0);
  await page.evaluate(()=>{window.canCopyLink=true;});
  // A malformed refresh must not revive the cached address.
  await page.route(origin+"/api/workspace/apps/"+app.id,r=>r.fulfill({json:{app:{id:"different-app"}}}),{times:1});
  await retryLink.click();
  await page.getByText(/couldn’t confirm the selected app/i).waitFor({timeout:5000});
  assert.equal(await live.count()+await copyPublic.count()+await manual.count(),0);
  assert.equal(await page.evaluate(()=>window.copiedLink),undefined);
  await retryLink.click();
  await live.waitFor();
  await copyPublic.click();
  await page.getByText("Public link copied.",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.copiedLink),"https://published.example.invalid/");
  assert.equal(state.publishes,1);
  // Leave this editor while the provider read is outstanding. A late
  // confirmation must not overwrite the clipboard from a different screen.
  await page.evaluate(()=>{delete window.copiedLink;});
  const linkGate={url:checkUrl,ready:Promise.withResolvers(),release:Promise.withResolvers()};
  state.draft.publicationRead=linkGate;
  try {
    await copyPublic.click();
    await page.getByText("Checking link…",{exact:true}).waitFor();
    const status=await Promise.race([linkGate.ready.promise,delay(16000,null,{ref:false})]);
    assert.equal(status,200,"Expected a successful publication check at the local edge");
    await button(page,"Your apps").first().click();
    await copyPublic.waitFor({state:"detached"});
  } finally {
    delete state.draft.publicationRead;
    linkGate.release.resolve();
  }
  await page.waitForLoadState("networkidle");
  assert.equal(await page.evaluate(()=>window.copiedLink),undefined);
  await page.evaluate(()=>{delete navigator.clipboard;delete window.copiedLink;delete window.canCopyLink;});
  await reopen("publish",updated.jobId,"offer_stage_used");
  await live.waitFor();
  assert.equal(await page.getByText("Public link copied.",{exact:true}).count(),0);
  await attemptPublish(updated.jobId);
  assert.equal(await publish.count(),0);
  assert.equal(await edit.count(),0);
  assert.equal(state.created,2);
  assert.equal(state.publishes,1);
  assert.equal(state.builds,2);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.deepEqual([...state.operations.keys()],["build","edit","deploy"]);
  assert.ok(state.trackedReads>0);
  assert.deepEqual(state.domainCalls,[]);
  return releaseRef;
}

// Keep the original buyer and a provisioned quiz-only peer through a signed,
// read-only recovery. The published destination is a local browser fixture.
async function verifyPublishedRestore({page,owner,state,origin,dir,env,command,stop,start,open,releaseRef}) {
  const before=await browserRead(page,"/api/workspace");
  const original=(await browserRead(page,"/api/workspace/purchases")).purchase;
  const [app]=before.apps;
  const destination="https://published.example.invalid/";
  assert.equal(before.apps.length,1);
  assert.equal(app.deployState,"published");
  assert.equal(app.publishedUrl,destination);
  assert.equal(app.publicationRef,releaseRef);
  assert.equal(original.receiptId,state.purchaseId);
  assert.equal(original.creditsGranted,true);
  assert.notEqual(state.pilotPeer,before.user.id);
  await Promise.all([owner.goto("about:blank"),page.goto("about:blank")]);
  await stop();
  state.restoreWrites=[];
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[...command,...args],{env,encoding:"utf8"}));
  const {archive,saved}=signedPilotBackup(command,env,dir);
  assert.equal(saved.counts.verifiedCreators,2);
  assert.ok(saved.counts.activeSessions>=2);
  env.OPEN_OVERSKILL_DATA_DIR=join(dir,"restored");
  const restored=cli("restore",archive);
  assert.equal(restored.sha256,saved.sha256);
  assert.equal(restored.counts.activeSessions,0);
  assert.equal(restored.counts.writeLocks,saved.counts.writeLocks+1);
  assert.equal(cli("check").ok,true);
  checkPilotOffer(command,env,"offer_restored");
  await start();

  await Promise.all([owner.goto(origin+"/admin"),page.goto(origin+"/workspace")]);
  for(const tab of [owner,page]) assert.equal((await browserRead(tab,"/api/customer/me")).authenticated,false);
  state.subject="owner";
  await owner.getByText("Sign in securely").click();
  await owner.getByRole("heading",{name:"Restored pilot",exact:true}).waitFor();
  await button(owner,"Creators").click();
  for(const label of ["Northwind","Cedar"]) {
    await button(owner,"Reinvite "+label).click();
    await button(owner,"Remove access for "+label).waitFor();
  }
  await owner.goto("about:blank");
  async function signIn(subject,width,id) {
    state.subject=subject;
    const tab=await open(width);
    await tab.goto(origin+"/workspace");
    await tab.getByRole("link",{name:"Continue securely"}).click();
    const notice=tab.locator("#supervised-pilot");
    await notice.getByRole("heading",{name:"Restored pilot",exact:true}).waitFor();
    assert.match(await notice.innerText(),/New workspaces, purchases, builds, edits and publishing are closed on this copy. Don’t pay again./);
    assert.equal(await notice.getByRole("link",{name:"Recovery help"}).getAttribute("href"),"/help#restored-pilot");
    const home=await browserRead(tab,"/api/workspace");
    assert.equal(home.user.id,id);
    assert.equal(home.provisioned,true);
    assert.equal(home.limits.supervised.restored,true);
    assert.equal(await button(tab,"New app").count(),0);
    return {tab,home};
  }
  const {tab:peer,home:other}=await signIn("second",1360,state.pilotPeer);
  await peer.getByRole("button",{name:/^Your apps/}).click();
  await peer.getByRole("heading",{name:"No saved apps in this backup"}).waitFor();
  assert.deepEqual(other.apps,[]);
  assert.equal((await browserRead(peer,"/api/workspace/purchases")).purchase,null);
  const path="/api/workspace/apps/"+app.id;
  const confirmation=path+"?view=publication&release="+releaseRef;
  await browserRead(peer,path,404);
  await browserRead(peer,confirmation,404);
  assert.equal(await peer.getByRole("button",{name:/^(Open app|Copy public link)$/}).count(),0);
  await snapshot(peer,"published-restore-peer");
  const {tab:client,home}=await signIn("creator",390,before.user.id);
  assert.deepEqual(home.apps,before.apps);
  await button(client,"Credits & account").click();
  await receiptCard(client).getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
  const ready=client.locator('button[aria-busy="false"]').filter({hasText:"Refresh purchase"});
  await ready.waitFor();
  const [refresh]=await Promise.all([
    client.waitForResponse(r=>r.url()===origin+"/api/workspace/purchases"),
    button(client,"Refresh purchase").click(),
  ]);
  const {purchase,supervised}=await refresh.json();
  assert.equal(supervised.restored,true);
  assert.equal(purchase.id,original.id);
  assert.equal(purchase.receiptId,original.receiptId);
  assert.equal(purchase.creditsGranted,true);
  await ready.waitFor();
  await client.getByRole("region",{name:"Workspace credits"}).filter({hasText:/998/}).waitFor();
  assert.equal(await whopLinks(client).count(),0);
  assert.equal(await button(client,"Buy existing pack").count(),0);
  await button(client,"Your apps").first().click();
  await client.getByRole("heading",{name:app.name,exact:true}).click();
  assert.equal(await checkOpenAction(client),releaseRef);
  const destinations=[];
  // Playwright does not route the second hop of a redirect. Chromium maps
  // this fictional host to NOTFOUND. Observe the requested destination and
  // exercise the copied address separately in a new, signed-out context.
  client.context().on("request",r=>{
    if(r.isNavigationRequest() && r.url().startsWith(destination)) destinations.push(r.url());
  });
  async function openPublished(status) {
    const reads=state.trackedReads;
    const [tab,response]=await Promise.all([
      client.waitForEvent("popup"),
      client.context().waitForEvent("response",r=>r.url()===origin+path+"?view=open&release="+releaseRef),
      button(client,"Open app").click(),
    ]);
    assert.equal(response.status(),status);
    assert.equal(response.headers().location,status===303 ? destination : undefined);
    assert.equal(response.headers()["cache-control"],"no-store");
    assert.equal(await tab.evaluate(()=>window.opener),null);
    assert.equal(state.trackedReads,reads+1);
    return tab;
  }
  state.releaseStatus="unavailable";
  const blocked=await openPublished(409);
  await blocked.getByRole("heading",{name:"We couldn’t confirm this public link"}).waitFor();
  assert.match(await blocked.locator("body").innerText(),/Close this tab and reopen the saved app.*Wait for a confirmed link before sharing. You don’t need to publish again./s);
  await snapshot(blocked,"published-restore-unavailable");
  await blocked.close();
  assert.deepEqual(destinations,[]);
  await button(client,"Copy public link").click();
  await client.getByText(/couldn’t confirm this public link.*nothing was copied/i).waitFor();
  const retry=button(client,"Check link again");
  await retry.waitFor();
  assert.equal(await client.getByRole("button",{name:/^(Open app|Copy public link|Publish publicly|Send app changes)$/}).count(),0);
  await snapshot(client,"published-restore-retry");
  state.releaseStatus="deployed";
  await retry.click();
  assert.equal(await checkOpenAction(client),releaseRef);
  await snapshot(client,"published-restore-recovered");
  await client.getByText("Your app is published.",{exact:true}).waitFor();
  assert.equal(await client.getByRole("button",{name:/^(Publish publicly|Send app changes)$/}).count(),0);
  const redirect=await openPublished(303);
  assert.deepEqual(destinations,[destination]);
  await redirect.close();
  await client.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async url=>{window.copiedLink=url;}}});
  });
  await button(client,"Copy public link").click();
  await client.getByText("Public link copied.",{exact:true}).waitFor();
  const copied=await client.evaluate(()=>window.copiedLink);
  assert.equal(copied,destination);
  const visitor=await open(390);
  await visitor.route(destination+"**",r=>r.fulfill({contentType:"text/html",body:"<h1>Published planner fixture</h1>"}));
  await visitor.goto(copied);
  await visitor.getByRole("heading",{name:"Published planner fixture"}).waitFor();
  assert.equal(visitor.url(),destination);
  await visitor.context().close();
  const latest=await browserRead(client,"/api/workspace");
  assert.equal(latest.apps.length,1);
  assert.equal(latest.apps[0].id,app.id);
  assert.equal(latest.apps[0].jobId,app.jobId);
  assert.equal(latest.apps[0].publicationRef,releaseRef);
  assert.deepEqual((await browserRead(peer,"/api/workspace")).apps,[]);
  assert.equal(state.created,2);
  assert.equal(state.publishes,1);
  assert.equal(state.builds,2);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.deepEqual([...state.operations.keys()],["build","edit","deploy"]);
  assert.deepEqual(state.domainCalls,[]);
  assert.deepEqual(state.restoreWrites,[],"Recovery must not send any new writes to Core");
}

async function verifyOperationReceipts(page,state,origin,open) {
  const other=await open(375), subject=state.subject;
  try {
    state.subject="second";
    await other.goto(origin+"/workspace");
    await other.getByRole("link",{name:"Continue securely"}).click();
    await button(other,"Create workspace").waitFor();
  } finally { state.subject=subject; }
  const outsider=(await browserRead(other,"/api/workspace")).user.id;
  let appId;
  const count=endpoint=>state.calls.filter(p=>p===endpoint).length;
  const held=page.locator("#held-request");
  const result=page.locator("#receipt-result");
  const verifyPrivate=value=>{
    const text=JSON.stringify(value);
    for(const {key,receipt} of state.operations.values()) {
      assert.ok(![key,receipt.key_sha256,receipt.payload_sha256,"child-fixture","parent-fixture"].some(s=>text.includes(s)),
        "Private operation data surfaced in the browser");
    }
  };
  async function readApp() {
    const home=await browserRead(page,"/api/workspace");
    verifyPrivate(home);
    assert.notEqual(home.user.id,outsider);
    assert.equal(home.apps.length,1);
    appId??=home.apps[0].id;
    assert.equal(home.apps[0].id,appId);
    return home.apps[0];
  }
  async function recover(kind,action) {
    const write=kind==="deploy"?"/api/workspace/apps/"+appId+"/deploy":"/api/workspace/generate";
    const [lost]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+write && r.request().method()==="POST"),
      button(page,action).click(),
    ]);
    assert.equal(lost.status(),502);
    verifyPrivate(await lost.json());
    const op=state.operations.get(kind);
    assert.ok(op,"Core did not accept the "+kind);
    const check=button(held,"Check "+(kind==="deploy"?"publication":kind)+" receipt");
    await check.waitFor();
    // Recover from the persisted hold, even after losing the in-memory state.
    await page.reload();
    await check.waitFor();
    assert.equal((await readApp()).receiptCheck,kind);
    const path="/api/workspace/apps/"+appId+"/reconcile";
    const endpoint="creator_operation_receipts/"+kind;
    const status=await other.evaluate(async({path,id})=>(await fetch(path,{
      method:"POST",headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":id},body:"{}",
    })).status,{path,id:outsider});
    assert.equal(status,404);
    assert.equal(count(endpoint),0,"No automatic or cross-customer lookup");
    async function lookup(expected) {
      const [reply]=await Promise.all([
        page.waitForResponse(r=>r.url()===origin+path && r.request().method()==="POST"),
        check.click(),
      ]);
      assert.deepEqual(reply.request().postDataJSON(),{});
      assert.ok(reply.ok());
      const response=await reply.json();
      verifyPrivate(response);
      assert.equal(response.state,expected);
      assert.equal(response.app.id,appId);
      if(kind!=="deploy") assert.ok(response.requestId===lost.request().postDataJSON().requestId);
    }
    await lookup("held");
    await result.filter({hasText:/Still waiting for confirmation/}).waitFor();
    await check.waitFor();
    assert.equal((await readApp()).receiptCheck,kind);
    assert.equal(op.reads,1);
    assert.equal(state.trackedReads,0);
    verifyPrivate(await page.locator("body").innerText());
    const prefix=state.conflictingReply?"disputed-":"operation-";
    if(process.env.WHITE_LABEL_SHOTS) await page.screenshot({
      path:join(process.env.WHITE_LABEL_SHOTS,prefix+kind+"-held.png"),mask:[page.locator("code")],
    });
    op.visible=true;
    await lookup("accepted");
    await held.waitFor({state:"hidden"});
    await result.filter({hasText:/accepted/i}).waitFor();
    await page.locator("#submission-check").waitFor({state:"hidden"});
    assert.equal(op.reads,2);
    if(kind==="deploy") {
      await page.getByText("Your app is published.").waitFor();
      assert.ok(state.trackedReads>0);
      await checkOpenAction(page);
    } else {
      await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
      if(kind==="edit") await page.getByText("Add a calendar",{exact:true}).first().waitFor();
    }
    const saved=await readApp();
    assert.ok(!saved.receiptCheck);
    assert.equal(saved.jobId,kind==="build"?"job1":"job2");
    if(kind==="deploy") assert.equal(saved.deployState,"published");
    verifyPrivate(await page.locator("body").innerText());
    await snapshot(page,prefix+kind+"-recovered");
  }
  await page.getByLabel("Describe your new app").fill("Garden planner");
  await recover("build","Build app");
  await page.locator("#edit-prompt").fill("Add a calendar");
  await recover("edit","Send app changes");
  await recover("deploy","Publish");
  assert.equal(state.created,1);
  assert.equal(count("creator_credit_pack_checkouts"),1);
  assert.equal(count("generation_queue"),0);
  assert.equal(count("managed_apps/app-demo/deploy"),0);
  assert.equal(count("generation_queue/creator_operation_v1"),2);
  assert.equal(count("managed_apps/app-demo/deploy/creator_operation_v1"),1);
  for(const kind of ["build","edit","deploy"]) assert.equal(count("creator_operation_receipts/"+kind),2);
}

// Let the local starter accept both writes, then lose only the browser's
// confirmations. Keep Core's own job responses intact throughout this test.
async function interruptBuildReplies(page,origin) {
  const generate=origin+"/api/workspace/generate", receiptPath="/api/workspace/build-receipt";
  const receipt=url=>url.origin===origin && url.pathname===receiptPath;
  const writes=[], reads=[];
  await page.route(generate,async route=>{
    const req=route.request(), {requestId,appId}=req.postDataJSON();
    const write={requestId,appId,method:req.method()};
    const index=writes.push(write);
    if(index>2 || (index===2 && !appId)) return route.abort("failed");
    const accepted=await route.fetch({maxRedirects:0});
    try {
      write.status=accepted.status();
      write.saved=(await accepted.json()).app;
    } finally { await accepted.dispose(); }
    if(index===1) return route.fulfill({status:202,contentType:"application/json",body:'{"app":'});
    return route.abort("failed");
  });
  await page.route(receipt,route=>{
    reads.push(route.request().method()+" "+route.request().url());
    if(reads.length===2) return route.fulfill({status:404,json:{code:"receipt_unavailable"}});
    return route.fallback();
  });
  const path=id=>receiptPath+"?requestId="+id;
  const read=id=>"GET "+origin+path(id);
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  return {
    async created() {
      assert.equal(writes.length,1);
      const [first]=writes;
      assert.equal(first.method,"POST");
      assert.equal(first.status,202);
      assert.match(first.requestId,uuid);
      assert.equal(first.saved.jobId,"job1");
      assert.deepEqual(reads,[read(first.requestId)]);
      await page.getByRole("heading",{name:"Garden planner",exact:true}).waitFor();
    },
    async edited(state,open) {
      const check=button(page,"Check build receipt");
      await check.waitFor();
      assert.equal(writes.length,2);
      const [first,edit]=writes;
      assert.equal(edit.method,"POST");
      assert.equal(edit.status,202);
      assert.match(edit.requestId,uuid);
      assert.notEqual(first.requestId,edit.requestId);
      assert.equal(edit.appId,first.saved.id);
      assert.equal(edit.saved.jobId,"job2");
      assert.ok(await button(page,"Send app changes").isDisabled());
      assert.ok(await button(page,"Publish").isDisabled());
      await page.getByRole("navigation",{name:"Workspace"}).getByRole("button",{name:/Your apps/}).click();
      await page.getByRole("heading",{name:"Garden planner",exact:true}).waitFor();
      await check.waitFor();
      assert.equal(await page.getByText("Unsent edit · this tab").count(),0,"a missing reply does not mean the edit was never sent");
      await page.reload();
      await check.waitFor();
      assert.deepEqual(reads,[read(first.requestId),read(edit.requestId)]);
      await page.locator("#submission-check").getByText(edit.requestId,{exact:true}).waitFor();
      await page.setViewportSize({width:375,height:812});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      if(process.env.WHITE_LABEL_SHOTS) await page.screenshot({
        path:join(process.env.WHITE_LABEL_SHOTS,"check-build-receipt.png"),
        mask:[page.locator("#submission-check code")],maskColor:"#696969",
      });
      await page.setViewportSize({width:1360,height:920});
      const prompt=page.getByLabel("Describe your new app");
      if(await prompt.isEditable()) await prompt.fill("Do not send another build");
      assert.ok(await button(page,"Build app").isDisabled());
      const [reply]=await Promise.all([page.waitForResponse(r=>r.url()===origin+path(edit.requestId)),check.click()]);
      assert.equal(reply.status(),200);
      const recovered=await reply.json();
      assert.equal(recovered.requestId,edit.requestId);
      assert.equal(recovered.app.id,first.saved.id);
      assert.equal(recovered.app.jobId,edit.saved.jobId);
      await check.waitFor({state:"hidden"});
      await page.getByRole("heading",{name:"Garden planner",exact:true}).waitFor();
      assert.deepEqual(reads,[read(first.requestId),read(edit.requestId),read(edit.requestId)]);
      await page.unroute(receipt);
      // An old reference cannot adopt the newer edit. Another signed-in
      // customer cannot use even the current reference to open this app.
      const stale=await browserRead(page,path(first.requestId),404);
      assert.equal(stale.code,"receipt_unavailable");
      const other=await open(375), subject=state.subject;
      try {
        state.subject="second";
        await other.goto(origin+"/workspace");
        await other.getByRole("link",{name:"Continue securely"}).click();
        await button(other,"Create workspace").waitFor();
        assert.deepEqual(await browserRead(other,path(edit.requestId),404),stale);
      } finally {
        state.subject=subject;
        await other.context().close();
      }
    },
    async published() {
      await page.unroute(generate);
      assert.equal(writes.length,2);
    }
  };
}

async function verifySupportDetails(page,card,purchase,manual=false) {
  const {user}=await browserRead(page,"/api/workspace");
  const expected=[
    "Account reference "+user.id, "Request reference "+purchase.id,
    ...(purchase.receiptId ? ["Receipt reference "+purchase.receiptId] : []),
    "Requested (UTC) "+purchase.createdAt, "Original pack 1000 credits", "Original price USD 10.00",
  ].join("\n");
  const toggle=card.getByText("Billing support details",{exact:true});
  await toggle.press("Enter");
  const field=card.getByLabel("Order details for support");
  assert.equal(await field.inputValue(),expected);
  const writes=[];
  const monitor=r=>{ if (r.method()!=="GET") writes.push(r.method()); };
  page.on("request",monitor);
  try {
    await page.evaluate(deny=>{
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{
        if(deny) throw Error();
        window.copiedDetails=text;
      }}});
    },manual);
    await button(card,"Copy support details").click();
    if (manual) {
      await card.getByText("Copy the selected text manually.",{exact:true}).waitFor();
      assert.equal(await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),expected);
    } else {
      await card.getByText("Copied. Nothing was sent.",{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.copiedDetails),expected);
    }
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(writes,[]);
    if(!purchase.receiptId) await snapshot(page,"request-support-mobile");
  } finally {
    page.off("request",monitor);
    await page.evaluate(()=>{delete navigator.clipboard;delete window.copiedDetails;});
    await toggle.click();
  }
}

async function verifyPendingReceipt(page,state,origin,open) {
  // A new browser has neither the first tab's checkout action nor a return
  // marker. Confirm it can review the very same order without paying again.
  const fresh=await open(375);
  const writes=[];
  fresh.on("request",r=>{
    if(r.method()==="POST" && new URL(r.url()).pathname==="/api/workspace/purchases") writes.push(r.method());
  });
  try {
    await fresh.goto(origin+"/workspace");
    await fresh.getByRole("link",{name:"Continue securely"}).click();
    await fresh.locator("#purchase-heading").filter({hasText:"Payment pending"}).waitFor();
    const card=receiptCard(fresh);
    await verifyOriginalReceipt(fresh,state,"/help#payment-pending");
    assert.match(await card.innerText(),/Already paid or unsure\? Don’t pay again/);
    assert.equal(await button(fresh,"Buy existing pack").count(),0);
    assert.match(await card.locator("button,a").first().innerText(),/Refresh purchase/);
    const check=fresh.waitForResponse(r=>new URL(r.url()).pathname==="/api/workspace/purchases" && r.request().method()==="GET");
    await button(card,"Refresh purchase").click();
    assert.equal((await (await check).json()).purchase.receiptId,state.purchaseId);
    await card.getByRole("link",{name:"Continue on Whop"}).waitFor();
    await verifyOriginalReceipt(fresh,state,"/help#payment-pending");
    await snapshot(fresh,"receipt-another-device");
    assert.deepEqual(writes,[]);
  } finally { await fresh.context().close(); }
  assert.match(await receiptCard(page).locator("button,a").first().innerText(),/Continue on Whop/);
  await page.setViewportSize({width:375,height:844});
  await verifyOriginalReceipt(page,state);
  const refresh=button(page,"Refresh purchase");
  const {purchase}=await browserRead(page,"/api/workspace/purchases");
  await verifySupportDetails(page,receiptCard(page),purchase);
  // The host saved the request, but the reply carrying the receipt was lost.
  const pending={...purchase,receiptId:null,checkoutUrl:null,checkoutState:"unknown",purchaseStatus:null,readAvailable:false};
  await page.route("**/api/workspace/purchases",route=>route.fulfill({json:{purchase:pending}}),{times:1});
  await refresh.click();
  await receiptCard(page).getByText("Request reference",{exact:true}).waitFor();
  assert.equal(await whopLinks(page).count(),0);
  await verifySupportDetails(page,receiptCard(page),pending,true);
  await refresh.click();
  await page.getByRole("link",{name:"Continue on Whop"}).waitFor();
  // Both a failed read from Core and a failed HTTP request to the starter
  // must retire an existing checkout link until the same receipt is readable.
  for(const failure of ["provider","transport"]) {
    state.unavailable=failure==="provider";
    if(failure==="transport") await page.route("**/api/workspace/purchases",
      route=>route.fulfill({status:503,json:{error:"Receipt temporarily unavailable"}}),{times:1});
    await refresh.click();
    await verifyOrderReview(page,state,"Purchase status unavailable");
    if(failure==="provider") await snapshot(page,"receipt-unavailable-mobile");
    state.unavailable=false;
    await refresh.click();
    await page.getByRole("link",{name:"Continue on Whop"}).waitFor();
    assert.equal(await whopLinks(page).getAttribute("href"),"https://whop.com/checkout/fixture");
    await verifyOriginalReceipt(page,state);
  }
  state.delayedPayment="expired";
  try {
    await refresh.click();
    await verifyOrderReview(page,state,"Checkout expired");
    await page.getByRole("link",{name:"Review purchase",exact:true}).click();
    await page.waitForFunction(()=>document.activeElement?.id==="purchase-heading");
    await snapshot(page,"agency-expired-payment");
  } finally { delete state.delayedPayment; }
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  await page.setViewportSize({width:1360,height:920});
}

// A provider return can arrive during an outage. Recheck this buyer's latest
// order without exposing a payment link or starting another checkout.
async function retryFirstReturn(page,state,shot) {
  const retry=button(page,"Check original order");
  await retry.waitFor({timeout:5000});
  assert.ok(await retry.isEnabled());
  assert.match(await page.locator("body").innerText(),/Don’t pay again/i);
  assert.equal(await whopLinks(page).count(),0);
  assert.equal(await button(page,"Continue on Whop").count(),0);
  assert.equal(await button(page,"Buy existing pack").count(),0);
  assert.equal(await button(page,"Build your first app").count(),0);
  assert.equal(await page.locator("#credit-packs").count(),0);
  await retry.scrollIntoViewIfNeeded();
  const hold=page.locator("#purchase-return-retry");
  assert.equal(await hold.getByRole("link",{name:"Get billing help"}).getAttribute("href"),"/help#payment-pending");
  assert.ok(await hold.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.ok(!(await hold.innerText()).includes(state.purchaseId));
  await snapshot(page,shot);
  const requests=[];
  const record=req=>{
    const url=new URL(req.url());
    if(url.pathname.startsWith("/api/workspace/purchases")) requests.push([req.method(),url.pathname+url.search]);
  };
  page.on("request",record);
  try {
    await retry.click();
    await verifyWaitingForPayment(page,state);
    assert.equal(await retry.count(),0);
    assert.deepEqual(requests,[["GET","/api/workspace/purchases"]]);
    assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
    assert.equal(state.builds,0);
  } finally { page.off("request",record); }
}

async function verifyCheckoutReturn(page,state,origin,open) {
  // A return query is only a hint. Never substitute another customer's
  // reference or expose a checkout from this account when IDs don't match.
  const warning=page.locator('#purchase-return-warning[role="alert"]');
  const order=state.purchaseId;
  for(const query of [randomUUID(),"",order+"&purchase_id="+order]) {
    await page.goto(origin+"/workspace?purchase_id="+query);
    await warning.getByText("Check your payment reference",{exact:true}).waitFor();
    assert.equal(await button(page,"Check original order").count(),0);
    assert.equal(await page.getByText("Billing support details",{exact:true}).count(),0);
    assert.equal(await button(page,"Previous purchases").count(),0);
    assert.equal(await warning.getByRole("link",{name:"Return to workspace"}).getAttribute("href"),"/workspace");
    assert.equal(await receiptCard(page).count(),0);
    assert.equal(await whopLinks(page).count(),0);
    assert.equal(await button(page,"Buy existing pack").count(),0);
    assert.ok(new URL(page.url()).searchParams.has("purchase_id"));
  }
  await snapshot(page,"receipt-return-mismatch");
  // A tab switching identities while the receipt is loading must forget
  // the ID and continue to hide the new account's unrelated checkout.
  await page.route("**/api/workspace/purchases", route=>route.fulfill({
    status:409,json:{code:"customer_session_changed"},
  }),{times:1});
  await page.goto(origin+"/workspace?purchase_id="+order);
  await page.waitForURL(origin+"/workspace?purchase_id=");
  await warning.waitFor();
  assert.equal(await whopLinks(page).count(),0);
  assert.equal(await receiptCard(page).count(),0);
  // A return may start in a new browser with no session. The issuer must
  // never receive the receipt as a login parameter. A different, unprovisioned
  // account cannot see this checkout or provision itself from the return.
  for (const subject of ["owner","creator"]) {
    state.subject=subject;
    const fresh=await open(375);
    await fresh.goto(origin+"/workspace?purchase_id="+order);
    // Fail the very first read after sign-in, before the tab has ever
    // matched or remembered an order.
    if(subject==="creator") await fresh.route("**/api/workspace/purchases",route=>route.fulfill({
      status:503,json:{code:"purchase_unavailable"},
    }),{times:1});
    await fresh.getByRole("link",{name:"Continue securely"}).click();
    if (subject==="owner") {
      await fresh.locator("#purchase-return-warning").waitFor();
      await checkSetupSidebar(fresh);
      assert.equal(await button(fresh,"Create workspace").count(),0);
      assert.equal(await whopLinks(fresh).count(),0);
      assert.ok(!(await fresh.locator("body").innerText()).includes(order));
    } else {
      await retryFirstReturn(fresh,state,"receipt-first-return-offline");
      await fresh.waitForURL(origin+"/workspace");
      await fresh.waitForFunction(id=>!JSON.stringify([sessionStorage,history.state]).includes(id),order,{timeout:3000});
      await snapshot(fresh,"pending-return-signin");
      await fresh.getByRole("link",{name:"Get billing help",exact:true}).click();
      await fresh.waitForURL(origin+"/help#payment-pending");
      const help=fresh.locator("#payment-pending");
      await help.getByRole("heading",{name:"Still waiting for payment confirmation?"}).waitFor();
      assert.match(await help.innerText(),/Don’t pay again.*Refresh purchase.*Billing support details/s);
      await help.getByRole("link",{name:"Return to your workspace"}).click();
      await verifyWaitingForPayment(fresh,state);
      await fresh.reload();
      await verifyWaitingForPayment(fresh,state);
    }
    await fresh.context().close();
  }
  // Before a matching provider return, the original tab can still resume
  // its interrupted checkout. A returning sibling must retire that link.
  const original=await page.context().newPage();
  try {
    await original.goto(origin+"/workspace");
    await original.getByRole("link",{name:"Continue on Whop"}).waitFor();
    // The builder has the right saved receipt, but Core cannot confirm it
    // on this return. The next read must check that same order.
    state.unavailable=true;
    try {
      const read=page.waitForResponse(r=>r.url()===origin+"/api/workspace/purchases");
      await page.goto(origin+"/workspace?purchase_id="+order+"&source=fixture#account");
      const reply=await read;
      assert.equal(reply.status(),200);
      const {purchase}=await reply.json();
      assert.equal(purchase.receiptId,order);
      assert.equal(purchase.readAvailable,false);
    } finally { state.unavailable=false; }
    // The old tab should retire its payment link as soon as the workspace
    // recognizes the order, even before a fresh status check is possible.
    await original.getByRole("link",{name:"Continue on Whop"}).waitFor({state:"detached"});
    await retryFirstReturn(page,state,"receipt-first-return-unavailable");
    await page.waitForURL(origin+"/workspace?source=fixture#account");
    assert.equal(await warning.count(),0);
    await verifyWaitingForPayment(original,state);
    await original.reload();
    await verifyWaitingForPayment(original,state);
  } finally { await original.close(); }
  await page.bringToFront();
  await page.reload();
  await verifyWaitingForPayment(page,state);
  await page.route("**/api/workspace/purchases",route=>route.fulfill({
    status:503,json:{code:"purchase_unavailable"},
  }),{times:1});
  await button(page,"Refresh purchase").click();
  await page.getByRole("heading",{name:"Purchase status unavailable"}).waitFor();
  assert.equal(await whopLinks(page).count(),0);
  await verifyOriginalReceipt(page,state,"/help#payment-pending");
  await button(page,"Refresh purchase").click();
  await verifyWaitingForPayment(page,state);
  await page.goto(origin+"/workspace");
  await verifyWaitingForPayment(page,state);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  assert.equal(state.builds,0);
}

async function paidAgencyWorkspace(page,state,home) {
  assert.equal(state.status,"active");
  assert.equal(home.builderAccess,"active");
  assert.equal(home.credential.expired,false);
  assert.equal(home.apps.length,1);
  const app=home.apps[0];
  assert.equal(app.publishedUrl,"https://published.example.invalid/");
  await button(page,"Credits & account").click();
  await page.locator("#purchase-heading").filter({hasText:"Payment confirmed"}).waitFor();
  await verifyOriginalReceipt(page,state);
  await page.locator("#workspace-balance").filter({hasText:/998/}).waitFor();
  const credits=await browserRead(page,"/api/workspace/credits");
  assert.equal(credits.creditAccount.teamId,78);
  assert.equal(credits.balance.credits,998);
  const {purchase}=await browserRead(page,"/api/workspace/purchases");
  assert.equal(purchase.receiptId,state.purchaseId);
  assert.equal(purchase.creditsGranted,true);
  return {customer:home.user.id,team:credits.creditAccount.teamId,app:app.id,job:app.jobId,
    campaign:app.campaign,order:purchase.id,receipt:purchase.receiptId,credits:credits.balance.credits};
}

async function verifyReversal(page,state) {
  await page.setViewportSize({width:375,height:844});
  await button(page,"Credits & account").click();
  await page.locator("#purchase-heading").filter({hasText:"Payment confirmed"}).waitFor();
  await verifyOriginalReceipt(page,state);
  assert.equal(await whopLinks(page).count(),0);
  // Today's catalog price cannot rewrite the original purchase.
  state.newPrice=1500;
  await button(page,"Refresh credit packs").click();
  await page.locator("article").getByText("$15.00",{exact:true}).waitFor();
  await verifyOriginalReceipt(page,state);
  const refresh=button(page,"Refresh purchase");
  const account=page.getByLabel("Creator workspace credits",{exact:true});
  state.reversal="partially_refunded";
  state.partialBalance=738;
  await refresh.click();
  await page.locator("#purchase-heading").filter({hasText:"Partial reversal"}).waitFor();
  await account.getByText(/balance: 738 credits/).waitFor();
  // A second adjustment keeps the same receipt status but changes the ledger.
  state.partialBalance=498;
  await refresh.click();
  await account.getByText(/balance: 498 credits/).waitFor();
  await verifyOriginalReceipt(page,state);
  assert.equal(await whopLinks(page).count(),0);
  // Hold one real, pre-reversal balance response until a fresh read has
  // already shown zero. Delivering it late must not enable a new build.
  const stale=await browserRead(page,"/api/workspace/credits");
  assert.equal(stale.balance.credits,498);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route("**/api/workspace/credits",async route=>{
    await gate;
    await route.fulfill({json:stale});
  },{times:1});
  const [held]=await Promise.all([
    page.waitForRequest(req=>new URL(req.url()).pathname==="/api/workspace/credits"),
    button(account,"Refresh usage and credits").click(),
  ]);
  try {
    state.reversal="refunded";
    await refresh.click();
    await page.locator("#purchase-heading").filter({hasText:"Payment reversed"}).waitFor();
    await account.getByText(/balance: 0 credits/).waitFor();
  } finally { release(); }
  await (await held.response())?.finished();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  assert.ok(await account.getByText(/balance: 0 credits/).isVisible());
  await verifyOriginalReceipt(page,state);
  assert.equal(await whopLinks(page).count(),0);
  await snapshot(page,"receipt-reversed-mobile");
  assert.match(await receiptCard(page).innerText(),/original price is what you paid/);
  await button(receiptCard(page),"View balance").click();
  assert.ok(await page.locator('section[aria-label="Workspace credits"]').evaluate(el=>document.activeElement===el));
  await page.getByRole("button",{name:/Your apps/}).click();
  await button(page,"View existing credit packs").waitFor();
  await page.getByLabel("Describe your new app").fill("Schedule a client appointment");
  assert.ok(await button(page,"Build app").isDisabled());
  assert.equal(state.builds,2);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
}

async function verifyHistory(page,state,origin) {
  await page.goto(origin+"/workspace");
  await button(page,"Credits & account").click();
  const latest=receiptCard(page), history=page.getByRole("region",{name:"Previous purchases"});
  const activity=page.getByRole("region",{name:"Build activity"});
  const slider=activity.getByRole("slider",{name:"Day of build activity"});
  await slider.waitFor();
  const data=(await browserRead(page,"/api/workspace?view=activity")).activity;
  assert.equal(data.total,2);
  assert.equal(data.days.length,30);
  assert.match(await slider.getAttribute("aria-valuetext"),/2 requests UTC$/);
  await slider.press("ArrowLeft");
  assert.match(await slider.getAttribute("aria-valuetext"),/0 requests UTC$/);
  await slider.press("End");
  await activity.scrollIntoViewIfNeeded();
  await snapshot(page,"client-build-activity");
  await button(page,"Previous purchases").click();
  await history.getByText(/No earlier confirmed/).waitFor();
  await button(page,"Previous purchases").click();

  // Five more fixture settlements, then an open order. Inspect the oldest
  // through both pages without disturbing the open checkout or its return.
  state.orders=[state.purchaseId];
  for(let i=1;i<=6;i++) {
    const result=page.waitForResponse(r=>r.url()===origin+"/api/workspace/purchases" && r.request().method()==="POST");
    await button(page,"Buy existing pack").click();
    const purchase=(await (await result).json()).purchase;
    assert.equal(purchase.receiptId,state.orders[i]);
    await latest.getByText(purchase.receiptId,{exact:true}).waitFor();
  }
  assert.equal(new Set(state.orders).size,7);
  const link=whopLinks(page);
  await link.waitFor();
  const checkout=await link.getAttribute("href");
  await button(page,"Previous purchases").click();
  await history.getByText(state.orders[5],{exact:true}).waitFor();
  assert.equal(await history.getByTestId("previous-receipt").count(),5);
  await button(history,"Older").click();
  await history.getByText(state.purchaseId,{exact:true}).waitFor();
  assert.equal(await history.getByTestId("previous-receipt").count(),1);
  assert.equal(await history.getByRole("link").count(),0);
  state.unavailableReceipt=state.purchaseId;
  await button(history,"Check status").click();
  await history.getByText(/Couldn’t verify the latest status/).waitFor();
  const older=await browserRead(page,"/api/workspace/purchases?view=history");
  const oldest=await browserRead(page,"/api/workspace/purchases?view=history&before="+encodeURIComponent(older.next));
  assert.equal(oldest.receipts[0].receiptId,state.purchaseId);
  await verifySupportDetails(page,history.getByTestId("previous-receipt"),oldest.receipts[0]);
  await history.getByText("Payment confirmed",{exact:true}).waitFor();
  state.unavailableReceipt=null;
  state.refundedReceipt=state.purchaseId;
  await button(history,"Check status").click();
  await history.getByText("Payment reversed",{exact:true}).waitFor();
  await page.getByText(/4,998 credits · Workspace 78/).waitFor();
  await page.setViewportSize({width:360,height:812});
  await history.scrollIntoViewIfNeeded();
  await snapshot(page,"earlier-while-open");
  assert.equal(await link.getAttribute("href"),checkout);
  await latest.getByText(state.orders.at(-1),{exact:true}).waitFor();
  await button(history,"Newer").click();
  await history.getByText(state.orders[5],{exact:true}).waitFor();
  assert.equal(await history.getByText(state.purchaseId).count(),0);
  await button(history,"Older").click();
  await history.getByText("Payment reversed",{exact:true}).waitFor();
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,7);
}

async function verifySessionRetirement(page,state,origin) {
  // A restored tab must check its own session without reading a different
  // customer's order or losing the current view on a transient host error.
  const check=origin+"/api/workspace?view=session";
  const show=()=>page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
  const latest=receiptCard(page);
  const reference=state.orders.at(-1);
  await latest.getByText(reference,{exact:true}).waitFor();
  await page.route(check,r=>r.fulfill({status:503,contentType:"application/json",body:"{}"}),{times:1});
  const [offline]=await Promise.all([page.waitForResponse(check),show()]);
  assert.equal(offline.status(),503);
  // The tab only reads response headers. Body completion is unbounded in
  // Playwright for unconsumed streams. The route test verifies the payload.
  const [valid]=await Promise.all([page.waitForResponse(check),
    page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")))]);
  assert.equal(valid.status(),200);
  assert.match(valid.headers()["cache-control"],/no-store/);
  assert.ok(valid.request().headers()["x-open-overskill-customer"]);
  assert.ok(await latest.getByText(reference,{exact:true}).isVisible());
  // End the session without navigating this document. The browser owns
  // both the cookie and the loopback-only DNS mapping for our TLS fixture.
  const status=await page.evaluate(async()=>(await fetch("/api/customer/logout",{method:"POST"})).status);
  assert.equal(status,200);
  // A visibility change also refreshes spending limits. Use only the
  // restoration event to test that the session check itself ends the view.
  const [ended]=await Promise.all([page.waitForResponse(check),show()]);
  assert.equal(ended.status(),401);
  await page.getByRole("link",{name:"Continue securely"}).waitFor();
  assert.equal(await latest.count(),0);
  assert.equal(await page.locator("iframe").count(),0);
  assert.ok(!state.orders.some(id=>page.url().includes(id)));
  const body=await page.locator("body").textContent();
  assert.ok(!state.orders.some(id=>body.includes(id)));
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,7);
}

// This same download travels with both packages, including the hosted kit
// that has no access to the demo server, its accounts or its database.
const sampleBrandFile=()=>readFileSync(new URL("./fixtures/builder-brand.json",import.meta.url));
test("local agency brand portability keeps installation settings and requires an explicit save",async t=>{
  const brand={name:"Juniper Studio",mark:"JS",assistant:"Fern",welcome:"What shall we build today?",color:"iris",customColor:agencyHex};
  const portable={format:"open-overskill-brand",version:1,...brand};
  const field=(page,label)=>page.getByLabel(label,{exact:true});
  const post=req=>req.method()==="POST" && new URL(req.url()).pathname==="/api/operator";
  async function admin(page,origin) {
    await page.goto(origin+"/admin");
    await button(page,"Explore as Alice").click();
    await field(page,"Builder name").waitFor();
  }
  async function save(page,status=200) {
    const [response]=await Promise.all([
      page.waitForResponse(res=>post(res.request())),button(page,"Save changes").click(),
    ]);
    assert.equal(response.status(),status);
    if(status===200) await page.getByText(/Saved. Changes apply/).waitFor();
    else assert.equal((await response.json()).code,"stale_settings");
  }
  async function expand(page) {
    const summary=page.locator("summary").filter({hasText:"Move a brand between builders"});
    if(!await summary.evaluate(el=>el.parentElement.open)) await summary.click();
  }
  async function download(page) {
    await expand(page);
    const [file]=await Promise.all([page.waitForEvent("download"),button(page,"Download brand").click()]);
    const name=file.suggestedFilename();
    assert.equal(name,"builder-brand.json");
    const buffer=readFileSync(await file.path());
    assert.deepEqual(JSON.parse(buffer.toString("utf8")),portable);
    return {name,mimeType:"application/json",buffer};
  }

  // Two real local installations with separate databases. Carry only the downloaded bytes.
  let file;
  await run(t,{scenario:async (source,_,origin)=>{
    await admin(source,origin);
    // Older demos could save brand text that is unsuitable for transfer.
    await field(source,"Builder name").fill("Studio @ Main");
    await save(source);
    await expand(source);
    const unexpected=[];
    const track=file=>unexpected.push(file.suggestedFilename());
    source.on("download",track);
    await button(source,"Download brand").click();
    const advice=source.getByRole("alert").filter({hasText:"Check Builder name before downloading"});
    await advice.waitFor();
    assert.doesNotMatch(await advice.innerText(),/Studio @ Main/);
    assert.equal(await field(source,"Builder name").inputValue(),"Studio @ Main");
    assert.deepEqual(unexpected,[]);
    source.off("download",track);
    await field(source,"Builder name").fill(brand.name);
    await field(source,"Initials").fill(brand.mark);
    await field(source,"Sign-in headline").fill(brand.welcome);
    await field(source,"Assistant name").fill(brand.assistant);
    await button(source,brand.color).click();
    await field(source,"Brand hex color").fill(brand.customColor);
    await field(source,"Support email").fill("source@example.invalid");
    await field(source,"Design instructions").fill("Use sample projects in the source builder.");
    await save(source);
    file=await download(source);
    assert.deepEqual(file.buffer,sampleBrandFile());
    if(process.env.WHITE_LABEL_SHOTS) writeFileSync(join(process.env.WHITE_LABEL_SHOTS,"brand-source.json"),file.buffer);
  }});

  await run(t,{scenario:async (owner,client,origin)=>{
    await admin(owner,origin);
    const name=field(owner,"Builder name"), use=button(owner,"Use in preview");
    const read=()=>browserRead(owner,"/api/operator");
    await name.fill("Cedar Creative");
    await field(owner,"Support email").fill("cedar@example.invalid");
    await field(owner,"Design instructions").fill("Keep the Cedar onboarding steps.");
    await field(owner,"Saved apps").fill("17");
    await field(owner,"Builds per day").fill("32");
    await selectAgencyLogo(owner);
    await save(owner);
    const target=await read();
    assert.ok(target.settings.logo);
    const writes=[];
    owner.on("request",req=>{ if(post(req)) writes.push(req.postDataJSON().revision); });
    const choose=async data=>{
      await expand(owner);
      const [picker]=await Promise.all([owner.waitForEvent("filechooser"),button(owner,"Import brand").click()]);
      assert.ok(await field(owner,"Brand file").evaluate((input,selected)=>input===selected,picker.element()));
      await picker.setFiles(data);
    };
    // Even a valid-looking brand must not carry installation-only fields.
    await choose({...file,buffer:Buffer.from(JSON.stringify({...portable,support:"source@example.invalid"}))});
    await owner.getByRole("alert").filter({hasText:/read that brand/}).waitFor();
    assert.equal(await use.count(),0);
    assert.equal(await name.inputValue(),target.settings.name);
    await choose(file);
    await use.waitFor();
    assert.equal(await owner.getByText(/Saved. Changes apply/).count(),0);
    const review=owner.getByRole("region",{name:"Review brand"});
    const comparison=await review.innerText();
    for(const value of [target.settings.name,brand.name,brand.customColor,brand.welcome,brand.assistant]) {
      assert.ok(comparison.includes(value),value);
    }
    assert.doesNotMatch(comparison,/source@example\.invalid|cedar@example\.invalid|data:image/);
    await review.scrollIntoViewIfNeeded();
    await snapshot(owner,"agency-brand-import-review-desktop");
    assert.equal(await name.inputValue(),target.settings.name);
    assert.ok(await button(owner,"Save changes").isDisabled());
    await button(owner,"Cancel import").click();
    await use.waitFor({state:"hidden"});
    assert.equal(await name.inputValue(),target.settings.name);

    await owner.setViewportSize({width:390,height:844});
    await choose(file);
    await use.scrollIntoViewIfNeeded();
    await snapshot(owner,"agency-brand-import-review-mobile");
    await use.click();
    assert.equal(await name.inputValue(),brand.name);
    assert.equal(await field(owner,"Support email").inputValue(),target.settings.support);
    assert.equal(await field(owner,"Design instructions").inputValue(),target.settings.instructions);
    assert.ok(await owner.getByAltText("Agency logo preview",{exact:true}).getAttribute("src")===target.settings.logo);
    await expand(owner);
    for(const label of ["Download brand","Import brand"]) assert.ok(await button(owner,label).isDisabled());
    await button(owner,"Discard").click();
    assert.equal(await name.inputValue(),target.settings.name);
    assert.equal(await field(owner,"Brand hex color").inputValue(),"");
    assert.deepEqual((await read()).settings,target.settings);

    // An unrelated save in another tab must survive the import and its stale revision.
    await choose(file);
    await use.click();
    assert.deepEqual(writes,[]);
    assert.equal((await read()).revision,target.revision);
    const other=await owner.context().newPage();
    await other.goto(origin+"/admin");
    await field(other,"Saved apps").fill("18");
    await save(other);
    await other.close();
    await save(owner,409);
    await owner.locator("#builder-save-review").filter({hasText:"Saved apps"}).waitFor();
    assert.equal(await name.inputValue(),brand.name);
    assert.equal(await field(owner,"Saved apps").inputValue(),"18");
    assert.equal((await read()).settings.name,target.settings.name);
    assert.deepEqual(writes,[target.revision]);
    await save(owner);
    assert.deepEqual(writes,[target.revision,target.revision+1]);
    await owner.reload();
    await name.waitFor();
    assert.deepEqual((await read()).settings,{...target.settings,...brand,appLimit:18});
    await download(owner);
    await client.goto(origin+"/workspace");
    await client.getByRole("heading",{name:brand.welcome,exact:true}).waitFor();
    await assertAgencyColor(client);
    await assertAgencyLogo(client,target.settings.logo);
    await snapshot(client,"agency-brand-import-saved-mobile");
  }});
});

test("hosted agency paired import saves only the brand until the owner chooses a quiz audience",t=>
  run(t,{fixture:true,hosted:true,campaign:true,scenario:verifyPairedImport}));
async function verifyPairedImport(owner,_,origin,_open,state) {
  state.status="active";
  await owner.goto(origin+"/admin");
  await owner.getByRole("link",{name:"Sign in securely"}).click();
  const field=label=>owner.getByLabel(label,{exact:true});
  const name=field("Builder name"), save=button(owner,"Save changes");
  await name.waitFor();
  const read=()=>browserRead(owner,"/api/operator");
  const initial=await read();
  const content={title:"First visit",headline:"Choose a first session",question:"How do you like to train?",
    choices:[{label:"On my own",result:"Start with a gym tour."},{label:"In a group",result:"Try a class."}],
    cta:"See available times"};
  const json=(name,data)=>({name,mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))});
  const profile=JSON.parse(sampleBrandFile().toString());
  const brand=json("identity.json",profile);
  const quiz=json("session.json",{format:"open-overskill-quiz",version:1,content});
  const review=owner.getByRole("region",{name:"Review brand",exact:true});
  const writes=[];
  owner.on("request",req=>{
    if(!["GET","HEAD","OPTIONS"].includes(req.method())) writes.push(req);
  });
  async function choose(files) {
    const summary=owner.locator("summary").filter({hasText:"Move a brand between builders"});
    if(!await summary.evaluate(el=>el.parentElement.open)) await summary.click();
    const [picker]=await Promise.all([owner.waitForEvent("filechooser"),button(owner,"Import both files").click()]);
    assert.ok(picker.isMultiple());
    assert.ok(await field("Brand and quiz files").evaluate((input,chosen)=>input===chosen,picker.element()));
    await picker.setFiles(files);
  }
  // Reject the entire selection, even when the first item was valid.
  const invalidQuiz=json("second.json",{format:"open-overskill-quiz",version:1,content,recipients:["private-recipient"]});
  const invalidBrand=json("third.json",{...profile,support:"private-recipient@example.invalid"});
  for(const files of [[brand],[brand,quiz,invalidQuiz],[brand,brand],[quiz,quiz],[quiz,invalidBrand],[brand,invalidQuiz]]) {
    await choose(files);
    const error=owner.getByRole("alert").filter({hasText:/^Choose one brand JSON/});
    await error.waitFor();
    assert.doesNotMatch(await error.innerText(),/private-recipient/);
    assert.equal(await review.count(),0);
    assert.equal(await name.inputValue(),initial.settings.name);
    assert.ok(await save.isDisabled());
  }
  await choose([quiz,brand]);
  await review.waitFor();
  const summary=await review.textContent();
  for(const text of [profile.name,content.title,content.question,"2 answers"]) assert.ok(summary.includes(text),text);
  await snapshot(owner,"paired-import-review");
  await button(review,"Cancel import").click();
  await review.waitFor({state:"hidden"});
  assert.ok(await save.isDisabled());
  await owner.setViewportSize({width:390,height:844});
  await choose([brand,quiz]);
  await review.scrollIntoViewIfNeeded();
  await snapshot(owner,"paired-import-review-phone");
  await button(review,"Use in preview").click();
  assert.equal(await name.inputValue(),profile.name);
  await button(owner,"Discard").click();
  assert.equal(await name.inputValue(),initial.settings.name);
  assert.equal(await button(owner,"Review quiz").count(),0);
  assert.equal((await read()).revision,initial.revision);
  await choose([quiz,brand]);
  await button(review,"Use in preview").click();
  assert.equal(writes.length,0);
  await save.click();
  await button(owner,"Review quiz").waitFor();
  const saved=await read();
  const {format,version,...appearance}=profile;
  assert.deepEqual(saved.settings,{...initial.settings,...appearance});
  assert.deepEqual(saved.templates,initial.templates);
  assert.equal(writes.length,1);
  assert.equal(new URL(writes[0].url()).pathname,"/api/operator");
  assert.deepEqual(writes[0].postDataJSON(),{action:"settings",revision:initial.revision,settings:saved.settings});
  // The owner checks access before inviting anyone. A successful read
  // must keep the two-file handoff in this tab, with no implicit writes.
  async function checkActivation() {
    const [res]=await Promise.all([
      owner.waitForResponse(r=>r.request().method()==="GET" && new URL(r.url()).pathname==="/api/operator"),
      button(owner,"Check activation").click(),
    ]);
    assert.equal(res.status(),200);
    await owner.locator("button:enabled").filter({hasText:"Check activation"}).waitFor();
  }
  // Keep the draft visible but disabled while the real read is pending.
  let resume, observed;
  const held=new Promise(resolve=>{resume=resolve});
  const started=new Promise(resolve=>{observed=resolve});
  await owner.route("**/api/operator?*",async route=>{
    observed();
    await held;
    await route.continue();
  },{times:1});
  const checking=checkActivation();
  try {
    await started;
    await owner.getByText("Checking operator access…",{exact:true}).waitFor();
    assert.equal(await button(owner,"Review quiz").isDisabled(),true);
    assert.equal(await owner.getByText(/Save your brand to continue/).count(),0);
  } finally {
    resume();
    await checking;
  }
  assert.equal(await button(owner,"Review quiz").count(),1,"An activation check lost the unassigned quiz");
  await owner.locator("#quiz-handoff:focus").waitFor();
  await snapshot(owner,"paired-activation");
  await checkActivation();
  assert.equal(writes.length,1);
  assert.equal((await read()).revision,saved.revision);
  async function checkDraft(source,title) {
    await button(source,"Review quiz").click();
    await owner.getByRole("heading",{name:"Review imported quiz"}).waitFor();
    assert.equal(await field("Template name").inputValue(),title);
    assert.equal(await owner.getByText("Set up two demo clients",{exact:true}).count(),0);
    assert.equal(await field("Question").inputValue(),content.question);
    assert.equal(await field("Button text").inputValue(),content.cta);
    assert.deepEqual(await owner.locator("textarea").evaluateAll(nodes=>nodes.map(n=>n.value)),content.choices.map(c=>c.result));
    for(const label of ["All active creators","Selected creators"]) assert.equal(await field(label).isChecked(),false);
    await button(owner,"Publish template").click();
    await owner.getByRole("alert").filter({hasText:/Choose who/}).waitFor();
  }
  await checkDraft(owner,content.title);
  assert.equal(writes.length,1);
  await field("All active creators").check();
  await button(owner,"Publish template").click();
  await owner.getByText(/Version 1 published/).waitFor();
  const published=await read();
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].postDataJSON(),{action:"template",revision:saved.revision,content,recipients:null});
  assert.equal(published.templates.length,initial.templates.length+1);
  // A repeat import with a matching brand opens an independent draft, never the existing template.
  await button(owner,"Builder").click();
  await choose([brand,quiz]);
  await checkDraft(review,"Copy of "+content.title);
  await owner.getByText(/has the same wording/).waitFor();
  assert.equal(await owner.getByRole("region",{name:"Ready to share"}).count(),0);
  await button(owner,"Cancel").click();
  await button(owner,"Import quiz").waitFor();
  const after=await read();
  assert.equal(after.revision,published.revision);
  assert.deepEqual(after.templates,published.templates);
  assert.equal(writes.length,2);

  // Approval can change between saving a brand and reviewing its quiz.
  // A subsequent activation must not bring that discarded draft back.
  await button(owner,"Builder").click();
  await choose([quiz,json("new-brand.json",{...profile,name:"Second Studio"})]);
  await button(review,"Use in preview").click();
  await save.click();
  await button(owner,"Review quiz").waitFor();
  state.status="approval_required";
  await checkActivation();
  await owner.getByText(/Activation is pending/).waitFor();
  state.status="active";
  await checkActivation();
  await name.waitFor();
  assert.equal(await button(owner,"Review quiz").count(),0);
  assert.equal(await name.inputValue(),"Second Studio");
  assert.deepEqual((await read()).templates,published.templates);
  assert.equal(writes.length,3);
  assert.equal(writes[2].postDataJSON().action,"settings");
}

test("agency keeps unsaved branding through validation and concurrent saves without replaying writes",t=>run(t,{scenario:verifyBrandRecovery}));
async function verifyBrandRecovery(owner,_,origin) {
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  const name=owner.getByLabel("Builder name",{exact:true});
  const assistant=owner.getByLabel("Assistant name");
  const save=button(owner,"Save changes");
  const preview=owner.getByAltText("Agency logo preview",{exact:true});
  const review=owner.locator("#builder-save-review[role=alert]");
  const read=()=>browserRead(owner,"/api/operator");
  const post=req=>req.method()==="POST" && new URL(req.url()).pathname==="/api/operator";
  await name.waitFor();
  const original=await read();
  const other=await owner.context().newPage();
  other.setDefaultTimeout(12000);
  const attempts=[];
  owner.on("request",req=>{ if(post(req)) attempts.push(req.postDataJSON().revision); });
  const saved=tab=>tab.getByText(/Saved. Changes apply/).waitFor();
  async function submit(status,code) {
    const [response]=await Promise.all([owner.waitForResponse(res=>post(res.request())),save.click()]);
    assert.equal(response.status(),status);
    if (code) assert.equal((await response.json()).code,code);
    if (status===200) await saved(owner);
  }
  async function saveElsewhere(label,value) {
    await other.goto(origin+"/admin");
    await other.getByLabel(label,{exact:true}).fill(value);
    await button(other,"Save changes").click();
    await saved(other);
  }

  // A server validation failure must keep both the fields and decoded image.
  await selectAgencyLogo(owner);
  const unsaved=await preview.getAttribute("src");
  await name.fill("   ");
  await assistant.fill("Fern");
  await submit(400,"invalid_setting");
  await review.filter({hasText:/Builder name/}).waitFor();
  assert.equal(await assistant.inputValue(),"Fern");
  assert.ok(await preview.getAttribute("src")===unsaved);
  assert.deepEqual((await read()).settings,original.settings);
  await name.fill("Juniper Studio");

  // A template in Alice's other tab advances the revision without changing the brand.
  await other.goto(origin+"/admin");
  await button(other,"Templates").click();
  await button(other,"New template").click();
  await button(other,"Publish template").click();
  await other.getByText(/Version 1 published/).waitFor();
  await submit(409,"stale_settings");
  await review.filter({hasText:/client and template list/}).waitFor();
  assert.equal(await name.inputValue(),"Juniper Studio");
  assert.ok(await preview.getAttribute("src")===unsaved);
  const roster=await read();
  assert.deepEqual(roster.settings,original.settings);
  assert.equal(roster.templates.length,1);
  assert.deepEqual(attempts,[original.revision,original.revision]);
  await submit(200);
  const branded=await read();
  assert.equal(branded.settings.name,"Juniper Studio");
  assert.equal(branded.settings.assistant,"Fern");
  assert.match(branded.settings.logo,/^data:image\/png;base64,/);
  assert.deepEqual(branded.templates,roster.templates);

  // Preserve an unrelated saved limit. Only an explicit save can apply our new headline.
  const headline=owner.getByLabel("Sign-in headline");
  await headline.fill("Build your client portal");
  await saveElsewhere("Saved apps","24");
  await submit(409,"stale_settings");
  await review.filter({hasText:/Saved apps/}).waitFor();
  assert.equal(await owner.getByLabel("Saved apps",{exact:true}).inputValue(),"24");
  assert.equal(await headline.inputValue(),"Build your client portal");
  assert.ok(await save.isEnabled());
  assert.equal((await read()).settings.welcome,branded.settings.welcome);
  await submit(200);
  const merged=await read();
  assert.equal(merged.settings.welcome,"Build your client portal");
  assert.equal(merged.settings.appLimit,24);
  assert.ok(merged.settings.logo===branded.settings.logo);

  // Compare both resolutions of the same-field conflict. Neither choice saves.
  await owner.setViewportSize({width:375,height:812});
  for(const keep of [true,false]) {
    const local=keep?"Juniper Creative":"Juniper Campaigns";
    const remote=keep?"Juniper Labs":"Juniper Agency";
    const helper=keep?"Ivy":"Sage";
    await name.fill(local);
    await assistant.fill(helper);
    await saveElsewhere("Builder name",remote);
    const before=await read();
    const count=attempts.length;
    await submit(409,"stale_settings");
    await review.getByRole("heading",{name:"Review newer settings"}).waitFor();
    assert.ok(await save.isDisabled());
    assert.ok((await review.innerText()).includes(local));
    assert.ok((await review.innerText()).includes(remote));
    assert.ok(await preview.getAttribute("src")===branded.settings.logo);
    await review.scrollIntoViewIfNeeded();
    if(keep) await snapshot(owner,"agency-brand-conflict-mobile");
    await button(review,keep?"Keep my edits":"Use saved values").click();
    await review.waitFor({state:"detached"});
    assert.equal(await name.inputValue(),keep?local:remote);
    assert.equal(await assistant.inputValue(),helper);
    assert.equal((await read()).revision,before.revision);
    assert.equal(attempts.length,count+1);
    await submit(200);
    const after=await read();
    assert.equal(after.settings.name,keep?local:remote);
    assert.equal(after.settings.assistant,helper);
    assert.ok(after.settings.logo===branded.settings.logo);
    assert.deepEqual(attempts.slice(count),[before.revision-1,before.revision]);
  }

  // A pending removal must never print the saved image as raw HTML data.
  await button(owner,"Remove logo").click();
  await other.goto(origin+"/admin");
  const image=await other.evaluate(()=>{
    const c=document.createElement("canvas");
    c.width=c.height=96;
    c.getContext("2d").fillRect(0,0,96,96);
    return c.toDataURL().split(",")[1];
  });
  await other.getByLabel("Agency logo",{exact:true}).setInputFiles({name:"square.png",mimeType:"image/png",buffer:Buffer.from(image,"base64")});
  await button(other,"Save changes").click();
  await saved(other);
  const otherLogo=(await read()).settings.logo;
  assert.ok(otherLogo && otherLogo!==branded.settings.logo);
  await submit(409,"stale_settings");
  await review.getByText("Your edit · No logo").waitFor();
  assert.doesNotMatch(await review.innerText(),/data:image|base64/);
  assert.ok(await save.isDisabled());
  await button(review,"Use saved values").click();
  assert.ok((await preview.getAttribute("src"))===otherLogo);
  assert.ok(await save.isDisabled());

  // The stale save is real. Simulate a plan lapse only on its recovery read.
  await name.fill("Pending name");
  await saveElsewhere("Assistant name","Hazel");
  const latest=await read();
  const count=attempts.length;
  await owner.route("**/api/operator?*",route=>route.request().method()==="GET"
    ? route.fulfill({json:{status:"contact_sales",plan:null}}) : route.continue());
  await submit(409,"stale_settings");
  await owner.getByRole("link",{name:"Reload settings"}).waitFor();
  assert.equal(await name.count(),0);
  assert.equal(await preview.count(),0);
  assert.equal(await review.count(),0);
  assert.equal(attempts.length,count+1);
  assert.equal((await browserRead(other,"/api/operator")).revision,latest.revision);
  await other.close();
}

async function verifyListProgress(_owner,page,origin) {
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob",{exact:true}).click();
  await button(page,"Create demo workspace").click();
  const idea=page.getByLabel("Describe your new app");
  const writes=[];
  page.on("request",r=>{
    if (r.method()==="POST" && r.url().startsWith(origin+"/api/workspace/")) writes.push(new URL(r.url()).pathname);
  });
  await idea.fill("Referral tracker");
  await button(page,"Build app").click();
  await button(page,"Your apps").click();
  const card=page.getByRole("button",{name:/Referral tracker/});
  await card.getByText("Building",{exact:true}).waitFor();
  const original=await browserRead(page,"/api/workspace");
  const app=original.apps[0], path=origin+"/api/workspace/apps/"+app.id;
  const refresh=button(page,"Refresh saved apps");
  const check=async()=>{
    const [response]=await Promise.all([page.waitForResponse(r=>r.url()===path),refresh.click()]);
    assert.equal(response.request().method(),"GET");
    assert.equal(response.request().headers()["x-open-overskill-customer"],original.user.id);
    await page.waitForFunction(()=>!document.querySelector('[aria-label="Refresh saved apps"]')?.disabled);
  };
  await idea.fill("Unsent idea for my next app");
  await page.route(path,r=>r.fulfill({status:503,json:{message:"Check again"}}),{times:1});
  await check();
  await card.getByText("Status unavailable",{exact:true}).waitFor();
  await card.scrollIntoViewIfNeeded();
  await snapshot(page,"saved-app-unavailable");
  assert.equal(await idea.inputValue(),"Unsent idea for my next app");
  await delay(Math.max(0,Date.parse(app.status.started_at)+6600-Date.now()));
  assert.equal((await browserRead(page,"/api/workspace")).apps[0].status.status,app.status.status);
  await check();
  await card.getByText("Draft",{exact:true}).waitFor();
  const finished=await browserRead(page,"/api/workspace");
  assert.equal(finished.apps.length,1);
  assert.equal(finished.apps[0].jobId,app.jobId);
  assert.equal(finished.apps[0].status.status,"completed");
  assert.equal(await idea.inputValue(),"Unsent idea for my next app");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await card.scrollIntoViewIfNeeded();
  await snapshot(page,"saved-app-ready");
  assert.deepEqual(writes,["/api/workspace/generate"]);
  await card.click();
  await page.frameLocator('iframe[title="App preview"]').locator("p").filter({hasText:"Referral tracker"}).waitFor();

  // Keep the check bounded even in a larger library. Simulate five concurrent
  // jobs and a held receipt, which requires its own deliberate action.
  await button(page,"Your apps").click();
  const pending=Array.from({length:5},(_,i)=>({...app,id:randomUUID(),name:"Draft "+i}));
  const held={...app,id:randomUUID(),name:"Review",submissionState:"unknown",receiptCheck:"build"};
  const checked=[];
  await page.route(origin+"/api/workspace",r=>r.fulfill({json:{...original,apps:[held,...pending]}}));
  await page.route(origin+"/api/workspace/apps/*",r=>{
    const id=r.request().url().split("/").pop();
    checked.push(id);
    const item=pending.find(a=>a.id===id);
    return r.fulfill({json:{app:item}});
  });
  const batch=async n=>{
    await refresh.click();
    await page.waitForFunction(()=>!document.querySelector('[aria-label="Refresh saved apps"]')?.disabled);
    assert.equal(checked.length,n);
    assert.ok(!checked.includes(held.id));
  };
  await batch(4);
  assert.equal(new Set(checked).size,4);
  await batch(8);
  assert.equal(new Set(checked).size,5);
  assert.deepEqual(writes,["/api/workspace/generate"]);
}

async function verifyTemplateRecovery(owner,_,origin) {
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"New template").click();
  await owner.getByLabel("Template name").fill("Agency quiz");
  await button(owner,"Publish template").click();
  const edit=button(owner,"Edit Agency quiz");
  await edit.waitFor();
  const read=()=>browserRead(owner,"/api/operator");
  const first=await read(), template=first.templates[0];
  const {headline,question,choices,cta}=template;
  const content={title:"Agency quiz",headline,question,choices,cta};
  const me=(await browserRead(owner,"/api/customer/me")).user;
  const change=async(update)=>{
    const revision=(await read()).revision;
    const result=await owner.evaluate(async({update,revision,id})=>{
      const res=await fetch("/api/operator",{method:"POST",
        headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":id},
        body:JSON.stringify({...update,revision})});
      return res.ok?"ok":(await res.json()).code;
    },{update,revision,id:me.id});
    assert.equal(result,"ok");
  };
  await edit.click();
  const field=owner.getByLabel("Question",{exact:true});
  const pending="Which program fits your schedule?";
  await field.fill(pending);
  // Fill every other slot while Alice has version 1 open in the editor.
  for(let i=1;i<25;i++) await change({action:"template",content:{...content,title:"Client quiz "+i},recipients:null});
  const full=await read();
  assert.equal(full.templates.length,25);
  const writes=[];
  const track=req=>{if(req.method()==="POST") writes.push(req.postDataJSON());};
  owner.on("request",track);
  const publish=button(owner,"Publish version 2");
  await publish.click();
  await button(owner,"Review latest template").click();
  await owner.getByRole("heading",{name:"Choose the audience again"}).waitFor();
  assert.deepEqual(await read(),full);
  assert.equal(writes.length,1);
  assert.equal(await field.inputValue(),pending);
  assert.ok(await publish.isDisabled());
  assert.equal(await owner.locator('input[name=audience]:checked').count(),0);
  await owner.getByLabel("All active creators").check();
  await publish.click();
  await owner.getByText(/Version 2 published/).waitFor();
  const updated=await read();
  assert.equal(updated.templates.length,25);
  assert.equal(updated.templates.find(t=>t.id===template.id).version,2);
  assert.equal(updated.templates.find(t=>t.id===template.id).question,pending);
  assert.deepEqual(writes.map(w=>w.id),[template.id,template.id]);
  owner.off("request",track);

  // A newer version or withdrawal is a different decision. Neither should
  // turn the draft into a new publication or overwrite another editor's work.
  for(const withdrawn of [false,true]){
    await edit.click();
    await field.fill("My private draft");
    const version=withdrawn?3:2;
    await change(withdrawn?{action:"withdraw",id:template.id,version}:
      {action:"template",id:template.id,version,content,recipients:null});
    const after=await read();
    const save=button(owner,"Publish version "+(version+1));
    await save.click();
    await button(owner,"Review latest template").click();
    await owner.getByRole("heading",{name:withdrawn?"This template was withdrawn":"This template changed"}).waitFor();
    assert.ok(await save.isDisabled());
    assert.equal(await field.inputValue(),"My private draft");
    assert.ok(await button(owner,"Download draft").isEnabled());
    assert.deepEqual(await read(),after);
    await button(owner,"Cancel").click();
  }
}

test("saved apps check a finished demo build and recover a missed status without another build",t=>run(t,{scenario:verifyListProgress}));
test("agency preserves the original quiz in a full library and stops on a newer or withdrawn version",t=>run(t,{scenario:verifyTemplateRecovery}));

test("hosted agency quiz link selects one version after sign-in without granting access, replacing a draft or hiding a payment return",t=>
  run(t,{fixture:true,hosted:true,operationReceipts:true,privateDraft:true,agencyPilot:true,scenario:verifyQuizLink}));
async function verifyQuizLink(owner,buyer,origin,open,state) {
  state.status="active";
  await owner.goto(origin+"/admin");
  await owner.getByRole("link",{name:"Sign in securely"}).click();
  await button(owner,"Creators").click();
  await button(owner,"Invite Northwind").click();
  await button(owner,"Invite Cedar").click();
  const invite=label=>owner.getByTestId("invitation-row").and(owner.getByRole("article",{name:label,exact:true}));
  const picker=row=>row.getByRole("combobox",{name:"Start with a quiz",exact:true});
  const message=row=>row.getByLabel("Message to client");
  await invite("Northwind").getByText("Preview invitation",{exact:true}).click();
  await message(invite("Northwind")).waitFor();
  assert.equal(await picker(invite("Northwind")).count(),0);
  await button(owner,"Templates").click();
  const calendar="First appointment", funnel="Funnel health check";
  for(const title of [calendar,funnel]) {
    await button(owner,"Customize "+title).click();
    if(title===calendar) await owner.getByLabel("All active creators").check();
    else {
      await owner.getByLabel("Selected creators").check();
      await owner.getByRole("checkbox",{name:/Northwind.*Awaiting first sign-in/}).check();
    }
    await button(owner,"Publish template").click();
    await button(owner,"Edit "+title).waitFor();
  }
  await owner.setViewportSize({width:375,height:812});
  const library=async()=> (await browserRead(owner,"/api/operator")).templates;
  async function copy(title,blocked=false) {
    const {id,version}=(await library()).find(item=>item.title===title);
    const link=origin+"/workspace#quiz="+id+"."+version;
    await owner.evaluate(deny=>Object.defineProperty(navigator,"clipboard",{configurable:true,
      value:{writeText:async value=>{if(deny) throw Error();window.quizUrl=value;}}}),blocked);
    const control=button(owner,"Copy quiz link for "+title);
    await control.press("Enter");
    if(blocked) {
      const fallback=owner.getByLabel("Quiz link for "+title,{exact:true});
      assert.equal(await fallback.inputValue(),link);
      await fallback.focus();
      assert.equal(await fallback.evaluate(el=>el.selectionEnd-el.selectionStart),link.length);
    } else {
      await owner.getByText(/Quiz link copied/).first().waitFor();
      assert.equal(await owner.evaluate(()=>window.quizUrl),link);
    }
    await owner.evaluate(()=>{delete navigator.clipboard;delete window.quizUrl;});
    return link;
  }
  const first=await copy(calendar,true), second=await copy(funnel);
  await snapshot(owner,"agency-quiz-link-copy");
  // Use the message a client actually receives. Only the owner sees the template
  // names. The optional quiz is a navigation hint, never an invitation grant.
  const ownerWrites=[];
  const track=r=>{if(r.method()==="POST" && r.url().startsWith(origin+"/api/")) ownerWrites.push(new URL(r.url()).pathname);};
  owner.on("request",track);
  async function preview(label,links,returning=false) {
    const row=invite(label), field=message(row), select=picker(row);
    const summary=row.getByText(returning?"Preview return message":"Preview invitation",{exact:true});
    await summary.waitFor();
    if(!await field.isVisible()) await summary.click();
    await select.waitFor();
    const options=await select.evaluate(el=>Array.from(el.options,o=>[o.value,o.label]));
    assert.deepEqual(options.map(([value])=>value).sort(),["",...links.map(link=>new URL(link).hash)].sort());
    assert.equal(options.find(([value])=>value==="")[1],"Workspace only");
    for(const link of links) {
      const hash=new URL(link).hash, name=options.find(([value])=>value===hash)[1];
      assert.ok(name.includes(link===first?calendar:funnel) && name.includes(hash.split(".").at(-1)));
    }
    assert.equal(await select.inputValue(),"");
    assert.deepEqual((await field.inputValue()).match(/https?:\/\/\S+/g),[origin+"/workspace"]);
    assert.doesNotMatch(await field.inputValue(),/Try this quiz/);
    return row;
  }
  async function sendableLink(row,link,buyerRole,returning=false) {
    const field=message(row), select=picker(row);
    await select.selectOption(new URL(link).hash);
    const text=await field.inputValue();
    assert.deepEqual(text.match(/https?:\/\/\S+/g),[link]);
    assert.match(text,/Try this quiz/);
    if (returning) {
      assert.match(text,/Open existing quiz/);
      assert.match(text,/Resume quiz/);
      if (link.endsWith(".2")) {
        assert.match(text,/Review template update/);
        assert.match(text,/Review updated quiz/);
      }
    } else assert.doesNotMatch(text,/Open existing quiz|Resume quiz/);
    assert.match(text,/Continue securely/);
    assert.match(text,/Check account/);
    if(!returning) assert.match(text,/Copy reference.*privately.*confirm.*Create workspace/);
    assert.match(text,buyerRole ? /Review pack prices/ : /quiz-only account/);
    assert.doesNotMatch(text.replace(link,""),/Funnel health check|First appointment|Northwind|Cedar|Casey|Blair|creator@example|second@example|pending_|[a-f0-9-]{36}/);
    await owner.evaluate(blocked=>Object.defineProperty(navigator,"clipboard",{configurable:true,
      value:{writeText:async text=>{if(blocked) throw Error();window.copiedInvitation=text;}}}),!buyerRole);
    try {
      await button(row,"Copy message").click();
      if(!buyerRole) await row.getByText(/Copy the selected message manually/).waitFor();
      else await row.getByText(/Message copied/).waitFor();
      const copied=buyerRole ? await owner.evaluate(()=>window.copiedInvitation) :
        await field.evaluate(el=>document.activeElement===el && el.value.slice(el.selectionStart,el.selectionEnd));
      assert.equal(copied,text);
      return copied.match(/https?:\/\/\S+/)[0];
    } finally {
      await owner.evaluate(()=>{delete navigator.clipboard;delete window.copiedInvitation;});
    }
  }
  await button(owner,"Creators").click();
  const north=await preview("Northwind",[first,second]);
  const northLink=await sendableLink(north,second,true);
  await picker(north).evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
  await snapshot(owner,"agency-quiz-invitation-phone");
  const cedarLink=await sendableLink(await preview("Cedar",[first]),first,false);
  assert.equal(await picker(north).inputValue(),new URL(second).hash);
  const peer=await open(320), writes=[];
  const card=page=>page.getByRole("region",{name:"Quiz from your agency"});
  const action=page=>button(card(page),"Try this quiz");
  const unavailable=page=>card(page).getByText("This quiz link is unavailable.",{exact:true}).waitFor();
  for(const [page,subject] of [[buyer,"creator"],[peer,"second"]]) {
    state.subject=subject;
    page.on("request",r=>{
      if(r.method()==="POST" && r.url().startsWith(origin+"/api/workspace/")) writes.push(new URL(r.url()).pathname);
    });
    // The second client opens the other invitation first. It cannot change access.
    await page.goto(northLink);
    await page.getByText("Sign in to check whether this quiz is available to you.").waitFor();
    assert.ok(!(await page.locator("body").innerText()).includes(funnel));
    await page.getByRole("link",{name:"Continue securely"}).click();
    await checkSetupNotice(page,false);
    assert.equal(page.url(),second);
    assert.equal(await card(page).count(),0);
    await button(page,"Create workspace").click();
    await card(page).waitFor();
  }
  await unavailable(peer);
  assert.ok(!(await peer.locator("body").innerText()).includes(funnel));
  assert.equal(await action(peer).count(),0);
  await button(peer,"Use "+calendar).waitFor();
  await snapshot(peer,"agency-quiz-link-other-client");
  await peer.goto(cedarLink);
  await action(peer).waitFor();
  assert.match(await card(peer).innerText(),/Version 1.*First appointment/s);
  await button(owner,"Refresh creators").click();
  await owner.getByText("Creator accounts refreshed.",{exact:true}).waitFor();
  // First sign-in replaces pending invitations with actual members. Select afresh.
  const returning=await preview("Northwind",[first,second],true);
  await preview("Cedar",[first],true);
  assert.equal(await sendableLink(returning,first,true,true),first);
  owner.off("request",track);
  assert.deepEqual(ownerWrites,[]);
  await action(buyer).waitFor();
  assert.match(await card(buyer).innerText(),/Version 1.*Funnel health check/s);
  await button(buyer,"Use "+calendar).waitFor();
  await button(buyer,"Use "+funnel).waitFor();
  assert.equal(await buyer.getByRole("dialog").count(),0);
  assert.deepEqual(writes,["/api/workspace/provision","/api/workspace/provision"]);
  const credits=async()=> (await browserRead(buyer,"/api/workspace/credits")).balance.credits;
  const draft=async()=> (await browserRead(buyer,"/api/workspace")).quizDraft;
  assert.equal(await credits(),0);
  await snapshot(buyer,"agency-quiz-link-zero");
  await action(buyer).press("Enter");
  const question=buyer.getByLabel("Question",{exact:true});
  assert.equal(await question.inputValue(),"Where do you lose the most people?");
  await buyer.getByLabel("Business name").fill("Northwind Design");
  await question.fill("Which funnel step should we fix?");
  await button(buyer,"Save & review credits").click();
  await button(buyer,"Checkout closed").waitFor();
  const saved=await draft();
  assert.equal(saved.title,funnel);
  assert.equal(saved.templateId,new URL(second).hash.slice(6,-2));
  await buyer.goto("about:blank");
  await buyer.goto(northLink);
  await button(card(buyer),"Resume quiz").waitFor();
  assert.equal(await action(buyer).count(),0);
  assert.deepEqual(await draft(),saved);
  await snapshot(buyer,"agency-link-existing-save");
  await buyer.goto(origin+"/workspace?purchase_id="+state.purchaseId+new URL(first).hash);
  await buyer.locator("#purchase-return-warning").waitFor();
  assert.equal(await card(buyer).count(),0);
  await buyer.goto(first);
  await action(buyer).click();
  assert.equal(await question.inputValue(),"Where are you in the process?");
  await button(buyer,"Cancel").click();
  await button(buyer,"Resume quiz").click();
  assert.equal(await question.inputValue(),"Which funnel step should we fix?");
  await button(buyer,"Cancel").click();
  assert.deepEqual(await draft(),saved);
  // A replaced or withdrawn link must not silently choose another version.
  await owner.reload();
  await button(owner,"Templates").click();
  await button(owner,"Edit "+funnel).click();
  await owner.getByLabel("Question",{exact:true}).fill("Which step is losing signups?");
  await button(owner,"Publish version 2").click();
  await button(owner,"Edit "+funnel).waitFor();
  await buyer.goto(second);
  await unavailable(buyer);
  assert.equal(await action(buyer).count(),0);
  const latest=await copy(funnel);
  await owner.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
    value:{writeText:async text=>{window.copiedUpdate=text;}}}));
  await button(owner,"Copy update message for "+funnel).click();
  await owner.getByText(/Update message copied/).waitFor();
  const general=await owner.evaluate(()=>window.copiedUpdate);
  assert.deepEqual(general.match(/https?:\/\/\S+/g),[latest]);
  assert.match(general,/use your invited account/);
  assert.match(general,/before a paid edit/);
  assert.doesNotMatch(general,/Local demo|same computer|Northwind|Cedar|Funnel health check/);
  await button(owner,"Creators").click();
  const update=await preview("Northwind",[first,latest],true);
  const updatedLink=await sendableLink(update,latest,true,true);
  await button(owner,"Templates").click();
  await buyer.goto(updatedLink);
  const review=button(card(buyer),"Review updated quiz");
  await review.waitFor();
  assert.equal(await action(buyer).count(),0);
  assert.match(await card(buyer).innerText(),/Version 2/);
  assert.equal((await draft()).revision,saved.revision);
  await snapshot(buyer,"agency-link-review-save");
  await review.press("Enter");
  const reviewDialog=buyer.getByRole("dialog");
  await reviewDialog.getByRole("heading",{name:"Review updated quiz",exact:true}).waitFor();
  await button(reviewDialog,"Use my saved question").click();
  assert.equal(await question.inputValue(),"Which funnel step should we fix?");
  await button(reviewDialog,"Cancel").click();
  await review.waitFor();
  assert.equal((await draft()).revision,saved.revision);
  owner.once("dialog",dialog=>dialog.accept());
  await button(owner,"Withdraw "+funnel).click();
  await button(owner,"Edit "+funnel).waitFor({state:"detached"});
  await button(owner,"Creators").click();
  await preview("Northwind",[first],true);
  assert.equal(buyer.url(),latest);
  await buyer.reload();
  await unavailable(buyer);
  assert.equal((await draft()).revision,saved.revision);
  assert.equal(await credits(),0);
  // Only the explicit save, resume and review calls touched the draft route.
  assert.deepEqual(writes.slice(2),Array(3).fill("/api/workspace/quiz-draft"));
  assert.equal(state.builds+state.publishes,0);
  assert.equal(state.paid,false);
}

test("WebKit demo quiz link arrives at the exact free editor without changing either role",t=>run(t,{engine:webkit,scenario:verifyDemoLink}));
async function verifyDemoLink(owner,bob,origin,open,state) {
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  for(const title of ["First appointment","Funnel health check"]) {
    await button(owner,"Customize "+title).click();
    await button(owner,"Publish template").click();
    await button(owner,"Edit "+title).waitFor();
  }
  const {templates}=await browserRead(owner,"/api/operator");
  const expected=templates.find(item=>item.title==="Funnel health check");
  const url=origin+"/workspace#quiz="+expected.id+"."+expected.version;
  const card=bob.getByRole("region",{name:"Quiz from your agency"});
  const writes=[];
  bob.on("request",r=>{if(r.method()==="POST"&&r.url().startsWith(origin+"/api/workspace/")) writes.push(new URL(r.url()).pathname);});
  await bob.goto(url);
  await bob.getByText("Continue as Bob",{exact:true}).click();
  await button(bob,"Create demo workspace").click();
  await button(card,"Try this quiz").waitFor();
  assert.equal(bob.url(),url);
  assert.match(await card.innerText(),/Funnel health check/);
  await snapshot(bob,"agency-quiz-link-webkit");
  await button(card,"Try this quiz").press("Enter");
  assert.equal(await bob.getByLabel("Question",{exact:true}).inputValue(),expected.question);
  await button(bob,"Cancel").click();
  await button(bob,"Refresh templates").click();
  await bob.getByText("2 templates available",{exact:true}).waitFor();
  assert.equal(bob.url(),url);
  await bob.reload();
  await button(card,"Try this quiz").waitFor();
  assert.equal(bob.url(),url);
  assert.equal((await browserRead(bob,"/api/workspace")).quizDraft,undefined);
  assert.equal((await browserRead(bob,"/api/workspace")).apps.length,0);
  await button(bob,"Sign out").click();
  await bob.getByText("Continue as Cara",{exact:true}).click();
  await button(bob,"Create demo workspace").click();
  await button(bob,"Use Funnel health check").waitFor();
  assert.equal(await card.count(),0);
  assert.equal(bob.url(),origin+"/workspace");
  assert.deepEqual(writes,["/api/workspace/provision","/api/workspace/provision"]);
  assert.equal(state.builds+state.publishes,0);
}

async function verifyAudienceExtension(owner,bob,origin,open) {
  const cara=await open(390);
  const title="First appointment", business="Cedar Fitness";
  const privateQuestion="Which class would you like to try?", booking="https://book.example.com/cedar-first";
  const home=client=>browserRead(client,"/api/workspace");
  const report=()=>browserRead(owner,"/api/operator");
  const box=(tab,id)=>tab.getByRole("checkbox",{name:new RegExp(id)});
  const question=tab=>tab.getByLabel("Question",{exact:true});
  const destination=tab=>tab.getByLabel("Booking or funnel URL");
  const edit=tab=>button(tab,"Edit "+title);
  const share=tab=>button(tab,"Share version 1");
  const publish=tab=>button(tab,"Publish version 2");
  async function enter(client,name) {
    await client.goto(origin+"/workspace");
    await client.getByText("Continue as "+name,{exact:true}).click();
    await button(client,"Create demo workspace").click();
    await button(client,"Build app").waitFor();
    return (await home(client)).user.id;
  }
  await owner.setViewportSize({width:375,height:812});
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  const content={title,headline:"Plan your first visit",question:"What would you like to try?",
    choices:[{label:"Group",result:"Join a class."},{label:"Solo",result:"Book a tour."}],cta:"See available times"};
  await owner.getByLabel("Offline quiz or quiz JSON file").setInputFiles({
    name:"visit.quiz.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({format:"open-overskill-quiz",version:1,content})),
  });
  await owner.getByRole("heading",{name:"Review imported quiz"}).waitFor();
  const guide=owner.locator("details").filter({has:owner.getByText("Set up two demo clients",{exact:true})});
  assert.equal(await question(owner).inputValue(),content.question);
  await owner.emulateMedia({reducedMotion:"reduce"});
  await guide.locator("summary").press("Enter");
  assert.equal(await guide.locator("code").innerText(),origin+"/workspace");
  assert.ok(await button(guide,"Copy workspace link").isVisible());
  assert.equal(await guide.locator(":scope > div").evaluate(el=>getComputedStyle(el).animationName),"none");
  await guide.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await snapshot(owner,"agency-two-demo-clients");
  for(const name of ["Selected creators","All active creators"]) assert.ok(!await owner.getByLabel(name).isChecked());
  await owner.getByLabel("Selected creators").check();
  const refresh=button(owner,"Refresh accounts");
  await refresh.waitFor();
  const first=await enter(bob,"Bob"), second=await enter(cara,"Cara");
  assert.notEqual(first,second);
  await refresh.click();
  for(const id of [first,second]) {
    await box(owner,id).waitFor();
    assert.ok(!await box(owner,id).isChecked());
  }
  assert.equal(await question(owner).inputValue(),content.question);
  assert.deepEqual((await report()).templates,[]);
  await box(owner,first).check();
  await button(owner,"Publish template").click();
  await edit(owner).waitFor();
  const initial=await report();
  const {recipients,...template}=initial.templates[0];
  assert.deepEqual(recipients,[first]);
  assert.equal(template.version,1);
  assert.deepEqual((await home(cara)).templates,[]);
  await button(bob,"Refresh templates").click();
  await button(bob,"Use "+title).click();
  await bob.getByLabel("Business name").fill(business);
  await question(bob).fill(privateQuestion);
  await destination(bob).fill(booking);
  await button(bob,"Save for later").click();
  await button(bob,"Resume quiz").waitFor();
  const saved=await home(bob);
  assert.equal(saved.quizDraft.title,title);

  // Both tabs start with the original one-client audience. Neither edits the wording.
  const stale=await owner.context().newPage();
  stale.setDefaultTimeout(12000);
  await stale.goto(origin+"/admin");
  await button(stale,"Templates").click();
  const writes=[];
  for(const tab of [owner,stale]) {
    tab.on("request",req=>{
      if(req.method()==="POST" && new URL(req.url()).pathname==="/api/operator") writes.push(req.postDataJSON());
    });
    await edit(tab).click();
    assert.equal(await tab.getByText("Set up two demo clients",{exact:true}).count(),0);
    await box(tab,second).check();
    assert.ok(await box(tab,first).isChecked());
    await share(tab).waitFor();
  }
  const review=owner.locator("#template-review");
  const membership=async (added,kept,removed)=>{
    assert.deepEqual(await review.locator("dt").allTextContents().then(items=>items.slice(-3)),
      ["Added · "+added,"Kept · "+kept,"Removed · "+removed]);
    assert.ok(await review.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    assert.doesNotMatch(await review.innerText(),/https:|@/);
  };
  await owner.getByRole("region",{name:"Sharing version 1"}).waitFor();
  assert.equal(await share(owner).getAttribute("aria-details"),"template-review");
  await membership(1,1,0);
  // A content edit or removing the original client is a new publication.
  async function checkWarning() {
    assert.equal(await share(owner).count(),0);
    assert.ok(await publish(owner).isEnabled());
    assert.equal(await publish(owner).getAttribute("aria-describedby"),"template-impact");
    assert.match(await owner.locator("#template-impact").innerText(),/Built apps stay unchanged.*review version 2.*replacing a saved quiz/s);
  }
  await question(owner).fill("Which visit works for your schedule?");
  await checkWarning();
  await owner.getByRole("region",{name:"Version 1 to version 2"}).waitFor();
  const questionChange=review.locator("div").filter({has:owner.locator("dt",{hasText:"Question"})}).last();
  assert.deepEqual(await questionChange.locator("dd bdi").allTextContents(),[template.question,"Which visit works for your schedule?"]);
  await membership(1,1,0);
  await review.scrollIntoViewIfNeeded();
  await snapshot(owner,"template-version-review");
  await question(owner).fill(template.question);
  await share(owner).waitFor();
  await box(owner,first).uncheck();
  await checkWarning();
  await membership(1,0,1);
  await box(owner,first).check();
  await membership(1,1,0);
  await share(owner).scrollIntoViewIfNeeded();
  assert.equal(await share(owner).getAttribute("aria-describedby"),"template-impact");
  const impact=owner.locator("#template-impact");
  assert.match(await impact.innerText(),/Keep version 1.*resume their saved quizzes.*only the template/s);
  assert.equal(await impact.locator("p").evaluate(el=>getComputedStyle(el).animationName),"none");
  assert.ok(await share(owner).evaluate(el=>matchMedia("(prefers-reduced-motion: reduce)").matches &&
    getComputedStyle(el).transitionDuration==="0s" && getComputedStyle(el).animationName==="none"));
  await snapshot(owner,"agency-share-existing-version-mobile");
  assert.deepEqual(writes,[]);
  await share(owner).click();
  await edit(owner).waitFor();
  await owner.getByText(/Version 1 shared/).waitFor();
  const expected={action:"extend_audience",id:template.id,version:1,recipients:[first,second],revision:initial.revision};
  // Removing and reselecting the original client can change checkbox order.
  const ordered=entry=>({...entry,recipients:[...entry.recipients].sort()});
  assert.deepEqual(writes.map(ordered),[ordered(expected)]);
  const shared=await report();
  assert.equal(shared.revision,initial.revision+1);
  assert.deepEqual(shared.templates.map(ordered),[ordered({...template,recipients:[first,second]})]);

  const [conflict]=await Promise.all([stale.waitForResponse(r=>r.request().method()==="POST" &&
    new URL(r.url()).pathname==="/api/operator"),share(stale).click()]);
  assert.equal(conflict.status(),409);
  assert.equal((await conflict.json()).code,"stale_settings");
  await button(stale,"Review latest template").click();
  await stale.getByRole("heading",{name:"Choose the audience again"}).waitFor();
  assert.equal(await stale.locator('input[name="audience"]:checked').count(),0);
  await stale.getByLabel("Selected creators").check();
  await box(stale,first).check();
  await box(stale,second).check();
  assert.ok(await publish(stale).isDisabled());
  assert.equal(await share(stale).count(),0);
  assert.deepEqual(writes.map(ordered),[ordered(expected),ordered(expected)]);
  assert.deepEqual((await report()).templates,shared.templates);
  assert.equal((await report()).revision,shared.revision);

  await bob.reload();
  await button(bob,"Resume quiz").click();
  assert.deepEqual((await home(bob)).quizDraft,saved.quizDraft);
  assert.equal(await bob.getByLabel("Business name").inputValue(),business);
  assert.equal(await question(bob).inputValue(),privateQuestion);
  assert.equal(await destination(bob).inputValue(),booking);
  await button(cara,"Refresh templates").click();
  await button(cara,"Use "+title).waitFor();
  const received=await home(cara);
  assert.deepEqual(received.templates,[template]);
  assert.equal(received.quizDraft,undefined);
  assert.equal(await button(cara,"Resume quiz").count(),0);
  for(const value of [business,privateQuestion,booking,first]) assert.ok(!JSON.stringify(received).includes(value));
  await button(cara,"Use "+title).click();
  assert.equal(await cara.getByLabel("Business name").inputValue(),"");
  assert.equal(await question(cara).inputValue(),template.question);
  assert.equal(await destination(cara).inputValue(),"");
  await snapshot(cara,"agency-second-client-clean-quiz");
}

test("agency owner shares an unchanged quiz with another client without replacing saved work",t=>run(t,{scenario:verifyAudienceExtension}));

for (const engine of [chromium,webkit]) test("agency copies a roofing quiz for a second business without sharing the original client’s work · "+engine.name(),t=>
  run(t,{engine,scenario:verifyRoofingCopy}));
async function verifyRoofingCopy(owner,bob,origin,open,state) {
  const cara=await open(390), writes=[];
  const capture=step=>snapshot(owner,"agency-roofing-"+owner.context().browser().browserType().name()+"-"+step);
  const home=page=>browserRead(page,"/api/workspace");
  const library=async()=>(await browserRead(owner,"/api/operator")).templates;
  const question=page=>page.getByLabel("Question",{exact:true});
  const booking=page=>page.getByLabel("Booking or funnel URL");
  const title="Roof inspection", variant="Storm damage inspection";
  const name=owner.getByLabel("Template name",{exact:true}), publish=button(owner,"Publish template");
  const selected=owner.getByLabel("Selected creators");
  const box=id=>owner.getByRole("checkbox",{name:new RegExp(id)});
  async function enter(page,person) {
    await page.goto(origin+"/workspace");
    await page.getByText("Continue as "+person,{exact:true}).click();
    await button(page,"Create demo workspace").click();
    await button(page,"Build app").waitFor();
    page.on("request",r=>{
      if(r.method()==="POST" && r.url().startsWith(origin+"/api/workspace/")) writes.push(new URL(r.url()).pathname);
    });
    return (await home(page)).user.id;
  }
  const first=await enter(bob,"Bob"), second=await enter(cara,"Cara");
  async function save(page,business,path) {
    await page.getByLabel("Business name").fill(business);
    await booking(page).fill("https://book.example.com/"+path);
    await button(page,"Save for later").click();
    await button(page,"Resume quiz").first().waitFor();
    return home(page);
  }
  await owner.setViewportSize({width:375,height:812});
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize First appointment").click();
  await name.fill(title);
  await owner.getByLabel("Headline",{exact:true}).fill("Plan your roof inspection");
  await question(owner).fill("What brings you to our roofing team?");
  for (const [i,[answer,result]] of [
    ["I see missing shingles","Tell us when you first noticed the gap."],
    ["There’s a water stain","Let us know which room needs a closer look."],
    ["I want a checkup","Choose a time to review the condition of your roof."],
  ].entries()) {
    await owner.getByLabel("Answer "+(i+1),{exact:true}).fill(answer);
    await owner.getByRole("textbox",{name:"Result "+(i+1),exact:true}).fill(result);
  }
  await selected.check();
  await box(first).check();
  await publish.click();
  const copy=button(owner,"Make a copy of "+title);
  await copy.waitFor();
  const [original]=await library();
  assert.deepEqual(original.recipients,[first]);
  await bob.goto(origin+"/workspace#quiz="+original.id+".1");
  await button(bob,"Try this quiz").click();
  await question(bob).fill("What should Summit check on your roof?");
  const saved=await save(bob,"Summit Roofing","summit");
  assert.equal(saved.quizDraft.title,title);

  await copy.press("Enter");
  await owner.getByRole("heading",{name:"New template copy"}).waitFor();
  assert.equal(await name.inputValue(),"Copy of "+title);
  assert.equal(await question(owner).inputValue(),original.question);
  assert.equal(await owner.locator('input[name=audience]:checked').count(),0);
  assert.ok(await publish.isDisabled());
  await capture("copy");
  async function chooseSecond() {
    await selected.check();
    await box(second).check();
    assert.ok(!await box(first).isChecked());
  }
  await chooseSecond();
  await name.fill(title);
  assert.ok(await publish.isDisabled());
  await owner.getByRole("alert").filter({hasText:"Give this copy a different name"}).waitFor();
  await name.fill(variant);
  const prompt="What changed after the storm?";
  await question(owner).fill(prompt);
  assert.deepEqual(await library(),[original]);
  // A second administrator tab changes access while the copy is being tailored.
  const admin=await owner.context().newPage();
  await admin.goto(origin+"/admin");
  await button(admin,"Creators").click();
  const row=admin.getByTestId("creator-row").filter({hasText:second});
  await button(row,"Pause").click();
  await button(row,"Resume").click();
  await button(row,"Pause").waitFor();
  await publish.click();
  await button(owner,"Review latest settings").click();
  await owner.getByRole("heading",{name:"Choose the audience again"}).waitFor();
  assert.equal(await owner.locator('input[name=audience]:checked').count(),0);
  assert.ok(await publish.isDisabled());
  assert.equal(await question(owner).inputValue(),prompt);
  await chooseSecond();
  await publish.scrollIntoViewIfNeeded();
  await capture("audience");
  await publish.click();
  await button(owner,"Edit "+variant).waitFor();
  const both=await library(), fresh=both.find(item=>item.id!==original.id);
  assert.equal(both.length,2);
  assert.deepEqual(both.find(item=>item.id===original.id),original);
  assert.deepEqual(fresh,{...original,id:fresh.id,title:variant,question:prompt,version:1,recipients:[second]});
  await owner.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async()=>{throw Error();}}}));
  await button(owner,"Copy quiz link for "+variant).click();
  const link=await owner.getByLabel("Quiz link for "+variant,{exact:true}).inputValue();
  assert.equal(link,origin+"/workspace#quiz="+fresh.id+".1");
  await cara.goto(link);
  await button(cara,"Try this quiz").click();
  assert.equal(await question(cara).inputValue(),prompt);
  assert.equal(await booking(cara).inputValue(),"");
  assert.equal(await cara.getByLabel("Business name").inputValue(),"");
  const other=await save(cara,"Valley Roofing","valley");
  assert.equal(other.quizDraft.templateId,fresh.id);
  assert.deepEqual(other.templates.map(t=>t.id),[fresh.id]);
  await bob.reload();
  await button(bob.getByRole("region",{name:"Quiz from your agency"}),"Resume quiz").click();
  assert.equal(await booking(bob).inputValue(),"https://book.example.com/summit");
  const reopened=await home(bob);
  assert.deepEqual(reopened.quizDraft,saved.quizDraft);
  assert.deepEqual(reopened.templates.map(t=>t.id),[original.id]);
  assert.deepEqual(writes,Array(3).fill("/api/workspace/quiz-draft"));
  assert.equal(state.builds+state.publishes,0);
  assert.equal(state.paid,false);
}

async function verifyManagedAudience(owner,_,origin) {
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").waitFor();
  const report=await browserRead(owner,"/api/operator");
  const client=()=>({id:randomUUID(),name:"Alex Lee",apps:0,builds:0,paused:0,state:"ready"});
  const north=client(), cedar=client();
  const first={label:"Northwind Design",ref:"first",active:true,memberId:north.id};
  const second={label:"Cedar Fitness",ref:"second",active:true};
  report.invitations=[first,second];
  report.members.push(north);
  report.total=report.members.length;
  const writes=[];
  // Simulate only the operator report. The second client has yet to sign in.
  await owner.route("**/api/operator**",route=>{
    if(route.request().method()==="POST"){
      const change=route.request().postDataJSON();
      writes.push(change);
      report.templates=[{...change.content,id:change.id??randomUUID(),version:(change.version??0)+1,recipients:change.recipients}];
      report.revision++;
    }
    return route.fulfill({json:report});
  });
  await owner.reload();
  await button(owner,"Templates").click();
  await button(owner,"New template").click();
  await owner.getByLabel("Template name").fill("Agency quiz");
  await owner.getByLabel("Selected creators").check();
  const boxes=owner.getByRole("checkbox");
  const northBox=owner.getByRole("checkbox",{name:new RegExp(first.label+".*"+north.id)});
  const cedarBox=owner.getByRole("checkbox",{name:new RegExp(second.label+".*"+cedar.id)});
  await northBox.check();
  assert.equal(await boxes.count(),1);
  // The two profile names match, and the member order differs from the invitation order.
  second.memberId=cedar.id;
  report.members.unshift(cedar);
  report.total=report.members.length;
  await button(owner,"Refresh accounts").click();
  await cedarBox.check();
  assert.equal(await boxes.count(),2);
  assert.ok(await northBox.isChecked());
  await button(owner,"Publish template").click();
  await button(owner,"Edit Agency quiz").waitFor();
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].recipients?.slice().sort(),[north.id,cedar.id].sort());

  first.active=false;
  report.revision++;
  await owner.setViewportSize({width:375,height:812});
  await owner.reload();
  await button(owner,"Creators").click();
  const invited=owner.getByTestId("invitation-row");
  assert.equal(await invited.filter({hasText:first.label}).locator("details").count(),0);
  const returning=invited.filter({hasText:second.label});
  await returning.getByText("Preview return message",{exact:true}).click();
  const reminder=await returning.getByLabel("Message to client").inputValue();
  assert.match(reminder,/same verified account/);
  assert.doesNotMatch(reminder,/Create workspace|0 credits|Northwind|Cedar|Alex Lee/);
  assert.ok(!reminder.includes(second.memberId));
  for(const {label,memberId} of report.invitations){
    await owner.getByTestId("invitation-row").filter({hasText:label}).getByText(memberId,{exact:true}).waitFor();
    await owner.getByTestId("creator-row").filter({hasText:memberId}).getByRole("heading",{name:label}).waitFor();
  }
  await button(owner,"Templates").click();
  await button(owner,"Edit Agency quiz").click();
  await button(owner,"Refresh accounts").waitFor();
  const removed=owner.getByTestId("unavailable-recipient").filter({hasText:north.id});
  await removed.filter({hasText:first.label}).waitFor();
  await owner.getByRole("alert").filter({hasText:"Remove unavailable recipients"}).waitFor();
  const publish=button(owner,"Publish version 2");
  assert.ok(await publish.isDisabled());
  assert.equal(await boxes.count(),1);
  assert.ok(await cedarBox.isChecked());
  await snapshot(owner,"agency-removed-recipient-mobile");
  await removed.getByRole("button",{name:/Remove recipient/}).click();
  await publish.click();
  await button(owner,"Edit Agency quiz").waitFor();
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].recipients,[cedar.id]);

  // Reinvitation preserves pauses. Only the other client needs free renewal.
  first.active=true;
  north.state="expired";
  second.pilotRole="quiz_only";
  cedar.state="unprovisioned";
  cedar.paused=1;
  await button(owner,"Creators").click();
  const refresh=()=>button(owner,"Refresh creators").click();
  async function support(slot,reason) {
    const row=invited.filter({hasText:slot.label});
    await row.getByText(reason,{exact:true}).waitFor();
    await row.getByText("Preview support message",{exact:true}).click();
    const text=await row.getByLabel("Message to client").inputValue();
    assert.match(text,/same verified account/);
    assert.match(text,/Don’t buy credits to restore access/);
    assert.deepEqual(text.match(/https?:\/\/\S+/g),[origin+"/workspace"]);
    assert.doesNotMatch(text,/Northwind|Cedar|Alex Lee|Create workspace|Copy reference|Try this quiz|finish setup/);
    assert.ok(!text.includes(north.id) && !text.includes(cedar.id));
    assert.equal(await row.locator("select").count(),0);
    return text;
  }
  await refresh();
  const expired=await support(first,"Client needs to renew access");
  assert.match(expired,/Renewal is free.*Verify your account.*Confirm renewal/);
  const paused=await support(second,"New actions paused");
  assert.match(paused,/New actions are paused/);
  assert.doesNotMatch(paused,/renewal|Verify your account|Your apps|Credits & account/i);
  await snapshot(owner,"agency-paused-expired-invitations");

  // One manager's access resumes while the other awaits a renewal lookup.
  north.recovery="lookup";
  cedar.paused=0;
  await refresh();
  const interrupted=await support(first,"Check interrupted renewal");
  assert.match(interrupted,/check your last renewal/);
  assert.doesNotMatch(interrupted,/Verify your account|Confirm renewal/);
  await returning.getByText("Preview return message",{exact:true}).click();
  assert.match(await returning.getByLabel("Message to client").inputValue(),/Copy reference.*Create workspace/);
  assert.equal(await returning.locator("select option").count(),2);
  assert.equal(writes.length,2);
}

async function verifyAgencyLimits(owner,page,origin,open) {
  const appLimit=owner.getByLabel("Saved apps",{exact:true});
  const dailyLimit=owner.getByLabel("Builds per day",{exact:true});
  const row=name=>owner.getByTestId("creator-row").filter({hasText:name});
  const bob=row("Bob Demo");
  const limits=page.locator("#workspace-limits");
  const restriction=page.locator("#workspace-restriction");
  const nav=page.getByRole("navigation",{name:"Workspace"});
  const dashboard=()=>nav.getByRole("button",{name:/Your apps/}).click();
  const newPrompt=page.getByLabel("Describe your new app");
  const build=button(page,"Build app");
  const send=button(page,"Send app changes");
  const firstApp=page.getByRole("button",{name:/Client intake portal/});
  async function setLimits(apps,builds) {
    await button(owner,"Builder").click();
    await appLimit.fill(String(apps));
    await dailyLimit.fill(String(builds));
    await button(owner,"Save changes").click();
    await owner.getByText(/Saved. Changes apply/).waitFor();
  }
  async function checkCounts(card,apps,builds) {
    await card.filter({hasText:"Saved apps"}).filter({hasText:apps})
      .filter({hasText:"Build requests today"}).filter({hasText:builds}).waitFor();
  }
  async function checkRestriction(title) {
    await restriction.filter({hasText:title}).waitFor();
    await restriction.locator('a[href="/help"]').waitFor();
    await button(restriction,"Refresh limits").waitFor();
    await restriction.scrollIntoViewIfNeeded();
  }
  // Check the server's decision even if a stale client submits a disabled action.
  async function refused(workspace,status,code,appId) {
    const expectedJobId=appId ? (await browserRead(page,"/api/workspace/apps/"+appId)).app.jobId : undefined;
    const result=await page.evaluate(async ({customer,appId,expectedJobId})=>{
      const response=await fetch("/api/workspace/generate",{method:"POST",
        headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":customer},
        body:JSON.stringify({prompt:"Request from another tab",appId,expectedJobId})});
      return [response.status,(await response.json()).code];
    },{customer:workspace.user.id,appId,expectedJobId});
    assert.deepEqual(result,[status,code]);
  }
  async function enter(client,name) {
    await client.goto(origin+"/workspace");
    await client.getByText("Continue as "+name,{exact:true}).click();
    await button(client,"Create demo workspace").click();
    await button(client,"Build app").waitFor();
  }

  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  assert.equal(await appLimit.inputValue(),"100");
  assert.equal(await dailyLimit.inputValue(),"50");
  await button(owner,"Templates").click();
  await button(owner,"Customize First appointment").click();
  await button(owner,"Publish template").click();
  await button(owner,"Edit First appointment").waitFor();
  await enter(page,"Bob");
  await button(nav,"Credits & account").click();
  await checkCounts(limits,"0 of 100","0 of 50");
  // A failed refresh must not grant permission on the last known counts.
  await page.route("**/api/workspace?view=limits",route=>route.fulfill({status:503,json:{}}),{times:1});
  await button(limits,"Refresh limits").click();
  await restriction.filter({hasText:"Check your workspace limits"}).waitFor();
  await setLimits(2,2);
  await button(limits,"Refresh limits").click();
  await checkCounts(limits,"0 of 2","0 of 2");
  await button(owner,"Creators").click();
  await checkCounts(bob,"0 / 2","0 / 2");
  await owner.getByTestId("operator-row").filter({hasText:"Administrator"}).waitFor();

  await dashboard();
  await newPrompt.fill("Client intake portal");
  await build.click();
  await page.locator("iframe").first().waitFor();
  await dashboard();

  // The agency fills the last available slot by lowering the limit while
  // Bob edits. He can still save his work without submitting a build.
  const quiz=page.getByRole("dialog");
  const business=quiz.getByLabel("Business name");
  const booking=quiz.getByLabel("Booking or funnel URL");
  const buildQuiz=button(quiz,"Build from template");
  const saves=[];
  const recordWrites=r=>{
    if (r.method()==="POST" && r.url().startsWith(origin+"/api/workspace/")) {
      saves.push(r.url().endsWith("/quiz-draft") ? r.postDataJSON().action : new URL(r.url()).pathname);
    }
  };
  page.on("request",recordWrites);
  await button(page,"Use First appointment").click();
  await business.fill("Cedar Fitness");
  await booking.fill("https://book.example.com/start");
  assert.ok(await buildQuiz.isEnabled());
  await setLimits(1,2);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await quiz.getByText("App limit reached. You can still save your quiz for free.").waitFor();
  assert.ok(await buildQuiz.isDisabled());
  await button(quiz,"Save for later").click();
  await button(page,"Resume quiz").waitFor();
  await page.reload();
  await button(page,"Resume quiz").click();
  assert.equal(await business.inputValue(),"Cedar Fitness");
  assert.equal(await booking.inputValue(),"https://book.example.com/start");
  assert.ok(await buildQuiz.isDisabled());
  await button(quiz,"Cancel").click();
  page.off("request",recordWrites);
  assert.deepEqual(saves,["save","resume"]);
  await checkRestriction("App limit reached");
  await newPrompt.fill("Consultation booking");
  assert.ok(await build.isDisabled());
  const first=await browserRead(page,"/api/workspace");
  assert.equal(first.apps.length,1);
  assert.equal(first.limits.builds,1);
  const id=first.apps[0].id;
  await refused(first,429,"workspace_app_limit");
  assert.ok((await firstApp.boundingBox()).y < (await newPrompt.boundingBox()).y);
  await restriction.scrollIntoViewIfNeeded();
  await snapshot(page,"agency-app-limit-mobile");

  // A full app library still permits edits, which count toward the daily cap.
  await firstApp.click();
  await page.locator("#edit-prompt").fill("Add a referral field");
  await send.click();
  await page.getByText("Add a referral field",{exact:true}).first().waitFor();
  await page.locator("iframe").first().waitFor();
  await checkRestriction("Daily build limit reached");
  assert.equal(await restriction.locator("time").getAttribute("datetime"),first.limits.resetsAt);
  await page.locator("#edit-prompt").fill("Add a referral bonus");
  assert.ok(await send.isDisabled());
  await refused(first,429,"daily_limit",id);
  await snapshot(page,"agency-daily-limit-mobile");
  await button(nav,"Credits & account").click();
  await checkCounts(limits,"1 of 1","2 of 2");
  assert.equal(await limits.locator("time").getAttribute("datetime"),first.limits.resetsAt);
  // With space in the library, the daily cap alone still blocks generation.
  await setLimits(2,2);
  await button(limits,"Refresh limits").click();
  await checkCounts(limits,"1 of 2","2 of 2");
  page.on("request",recordWrites);
  await button(page,"Resume quiz").click();
  await quiz.getByText("Daily build limit reached. You can still save your quiz for free.").waitFor();
  assert.ok(await buildQuiz.isDisabled());
  await booking.fill("https://book.example.com/revised");
  await button(quiz,"Save for later").click();
  await button(page,"Resume quiz").waitFor();
  page.off("request",recordWrites);
  assert.deepEqual(saves,["save","resume","resume","save"]);
  await setLimits(1,2);
  await button(nav,"Credits & account").click();
  await checkCounts(limits,"1 of 1","2 of 2");
  await limits.scrollIntoViewIfNeeded();
  await snapshot(page,"agency-usage-mobile");
  await button(owner,"Creators").click();
  await button(owner,"Refresh creators").click();
  await checkCounts(bob,"1 / 1","2 / 2");
  await bob.filter({hasText:"Ready"}).waitFor();
  await bob.scrollIntoViewIfNeeded();
  await snapshot(owner,"agency-creator-limits");
  await button(bob,"Pause").click();
  await button(bob,"Resume").waitFor();
  await button(limits,"Refresh limits").click();
  await dashboard();
  await checkRestriction("New actions are paused");
  assert.equal(await button(page,"Resume quiz").count(),0);
  assert.equal(await button(page,"Discard quiz").count(),0);
  await firstApp.click();
  await page.locator("iframe").first().waitFor();
  await page.getByText("Add a referral field",{exact:true}).first().waitFor();
  await checkRestriction("New actions are paused");
  assert.ok(await button(page,"Publish demo").isDisabled());
  await refused(first,403,"creator_paused",id);
  const paused=await browserRead(page,"/api/workspace");
  const {resetsAt,...usage}=paused.limits;
  assert.match(resetsAt,/T00:00:00\.000Z$/);
  assert.deepEqual(usage,{apps:1,appLimit:1,builds:2,dailyLimit:2,paused:true});
  assert.deepEqual(paused.apps.map(app=>app.id),[id]);

  // Another client inherits the same caps but has separate usage and access.
  const other=await open(390);
  await enter(other,"Cara");
  const clean=await browserRead(other,"/api/workspace");
  assert.notEqual(clean.user.id,first.user.id);
  assert.equal(clean.quizDraft,undefined);
  assert.deepEqual(clean.apps,[]);
  assert.deepEqual(clean.limits,{...paused.limits,apps:0,builds:0,paused:false});
  const view="/api/workspace?view=limits&userId="+encodeURIComponent(first.user.id);
  assert.deepEqual(await browserRead(other,view),{limits:clean.limits});
  assert.equal((await browserRead(other,"/api/workspace/apps/"+id,404)).code,"app_not_found");
  await other.getByLabel("Describe your new app").fill("Event registration");
  await button(other,"Build app").click();
  await other.getByRole("heading",{name:"Event registration"}).waitFor();
  await button(owner,"Refresh creators").click();
  await checkCounts(row("Cara Demo"),"1 / 1","1 / 2");
  await checkCounts(bob,"1 / 1","2 / 2");
  await bob.filter({hasText:"Paused"}).waitFor();
  await snapshot(owner,"agency-creator-access");

  // Raising the cap must not silently resume a paused account or reset usage.
  await setLimits(2,3);
  await button(nav,"Credits & account").click();
  await button(limits,"Refresh limits").click();
  await checkCounts(limits,"1 of 2","2 of 3");
  await dashboard();
  await checkRestriction("New actions are paused");
  await button(owner,"Creators").click();
  await button(bob,"Resume").click();
  await button(bob,"Pause").waitFor();
  await button(restriction,"Refresh limits").click();
  await restriction.waitFor({state:"hidden"});
  await button(page,"Resume quiz").click();
  assert.equal(await booking.inputValue(),"https://book.example.com/revised");
  assert.ok(await buildQuiz.isEnabled());
  await button(quiz,"Cancel").click();
  await newPrompt.fill("Consultation booking");
  await build.click();
  await page.getByRole("heading",{name:"Consultation booking"}).waitFor();
  await page.reload();
  await firstApp.waitFor();
  await page.getByRole("button",{name:/Consultation booking/}).waitFor();
  const final=await browserRead(page,"/api/workspace");
  assert.deepEqual(final.apps.map(app=>app.name).sort(),["Client intake portal","Consultation booking"]);
  assert.deepEqual(final.limits,{...paused.limits,apps:2,appLimit:2,builds:3,dailyLimit:3,paused:false});
  page.once("dialog",d=>d.accept());
  await button(page,"Discard quiz").click();
  await button(page,"Resume quiz").waitFor({state:"detached"});
  assert.equal((await browserRead(page,"/api/workspace")).quizDraft,undefined);
}

async function verifyUnsentAppDrafts(_owner,page,origin) {
  const first="Referral tracker", second="Client calendar";
  const firstDraft="Show the referral source", secondDraft="Show the next appointment";
  const prompt=page.locator("#edit-prompt");
  const idea=page.getByLabel("Describe your new app");
  const ideaDraft="Offer a second consultation";
  const help=page.getByRole("link",{name:"Help",exact:true});
  const sent=[];
  page.on("request",request=>{
    if(request.method()==="POST" && request.url()===origin+"/api/workspace/generate") sent.push(request.postDataJSON().prompt);
  });
  const preview=title=>page.frameLocator('iframe[title="App preview"]').locator("p").filter({hasText:title}).waitFor();
  const create=async title=>{
    assert.equal(await idea.inputValue(),"");
    await idea.fill(title);
    await button(page,"Build app").click();
    await preview(title);
    assert.equal(await prompt.inputValue(),"","a new app must start without another app's edit");
  };
  const reopen=async(title,expected)=>{
    await page.getByRole("heading",{name:title,exact:true}).click();
    await preview(title);
    assert.equal(await prompt.inputValue(),expected);
  };
  const signIn=()=>page.getByText("Continue as Bob",{exact:true}).click();
  await page.goto(origin+"/workspace");
  await signIn();
  await button(page,"Create demo workspace").click();
  await idea.waitFor();
  assert.equal(await help.getAttribute("target"),null);
  await idea.fill(ideaDraft);
  await checkDraftHelp(page,help,[ideaDraft]);
  assert.equal(await idea.inputValue(),ideaDraft);
  await idea.fill("");
  assert.equal(await help.getAttribute("target"),null);
  await create(first);
  await prompt.fill(firstDraft);
  await button(page,"Your apps").click();
  await create(second);
  await prompt.fill(secondDraft);
  await button(page,"Your apps").click();
  await reopen(first,firstDraft);
  await button(page,"Credits & account").click();
  await page.getByRole("heading",{name:"Your account",exact:true}).waitFor();
  await checkDraftHelp(page,help,[firstDraft,secondDraft]);
  await button(page,"Credits & account").click();
  await button(page,"Return to "+first).click();
  await preview(first);
  assert.equal(await prompt.inputValue(),firstDraft);
  await button(page,"Your apps").click();
  const markers=page.getByText("Unsent edit · this tab",{exact:true});
  assert.equal(await markers.count(),2);
  await button(page,"Credits & account").click();
  await button(page,"Back to your apps").click();
  await reopen(first,firstDraft);
  await button(page,"Your apps").click();
  await reopen(second,secondDraft);
  await button(page,"Sign out").click();
  await signIn();
  await page.getByRole("heading",{name:first,exact:true}).waitFor();
  assert.equal(await markers.count(),0);
  await reopen(first,"");
  assert.equal(await help.getAttribute("target"),null);
  await button(page,"Your apps").click();
  await reopen(second,"");
  assert.deepEqual(sent,[first,second],"only the two explicit builds should be submitted");
}

async function verifyCreditReturn(_owner,page,origin) {
  // Both titles are truncated to the same 64 characters. The older app has
  // its own unsent edit and must stay selected after the other tab finishes.
  const title="Build a daily class schedule with a free consultation link for A";
  const original=title+"ustin", other=title+"tlanta", draft="Move lunch to 12:30", newer="Add Saturday classes";
  const idea=page.getByLabel("Describe your new app");
  const prompt=page.locator("#edit-prompt");
  const preview=(tab,text)=>tab.frameLocator('iframe[title="App preview"]').locator("p").filter({hasText:text}).waitFor();
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob",{exact:true}).click();
  await button(page,"Create demo workspace").click();
  for(const text of [original,other]) {
    await idea.fill(text);
    await button(page,"Build app").click();
    await preview(page,text);
    await button(page,"Your apps").click();
  }
  const {apps}=await browserRead(page,"/api/workspace");
  assert.deepEqual(apps.map(a=>a.name),[title,title]);
  const target=apps.find(a=>a.prompt===original).id;
  const card=tab=>tab.getByRole("button").filter({hasText:original});
  await card(page).click();
  await preview(page,original);
  await prompt.fill(draft);
  await button(page,"Your apps").click();
  await card(page).getByText("Unsent edit · this tab").waitFor();
  assert.equal(await page.getByText("Unsent edit · this tab").count(),1);
  assert.ok(!(await page.locator("body").innerText()).includes(draft));
  await card(page).scrollIntoViewIfNeeded();
  await snapshot(page,"app-with-unsent-edit");
  await card(page).click();
  await preview(page,original);
  const writes=[];
  page.on("request",req=>{if(req.method()==="POST") writes.push(req.url());});
  await button(page,"Credits & account").click();
  const back=button(page,"Return to "+title);
  await back.waitFor();
  await page.setViewportSize({width:375,height:812});
  await page.emulateMedia({reducedMotion:"reduce"});
  await back.scrollIntoViewIfNeeded();
  await snapshot(page,"return-to-app-phone");
  const peer=await page.context().newPage();
  try {
    await peer.goto(origin+"/workspace");
    await card(peer).click();
    await preview(peer,original);
    await peer.locator("#edit-prompt").fill(newer);
    await button(peer,"Send app changes").click();
    await preview(peer,newer);
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+"/api/workspace/apps/"+target && r.request().method()==="GET"),
      back.click()
    ]);
    assert.equal(response.status(),200);
    await preview(page,newer);
    await page.getByText(/This app changed since you started typing/).waitFor();
    assert.equal(await prompt.inputValue(),draft);
    await snapshot(page,"review-returned-edit");
    await prompt.fill("");
    await button(page,"Your apps").click();
    await page.getByRole("heading",{name:title,exact:true}).first().waitFor();
    assert.equal(await page.getByText("Unsent edit · this tab").count(),0);
    assert.deepEqual(writes,[],"checking credits and returning must not submit anything");
  } finally { await peer.close(); }
}

async function verifyStalePromptEdit(_owner,page,origin) {
  const title="Agency referral tracker", newer="Add a referral field", draft="Show the appointment date";
  const preview=(tab,text)=>tab.frameLocator('iframe[title="App preview"]').locator("p").filter({hasText:text}).waitFor();
  const send=tab=>button(tab,"Send app changes");
  const isGenerate=req=>req.method()==="POST" && req.url()===origin+"/api/workspace/generate";
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob",{exact:true}).click();
  await button(page,"Create demo workspace").click();
  await page.getByLabel("Describe your new app").fill(title);
  await button(page,"Build app").click();
  await preview(page,title);
  const [initial]=(await browserRead(page,"/api/workspace")).apps;
  assert.equal(initial.status.status,"completed");
  const prompt=page.locator("#edit-prompt");
  await prompt.fill(draft);
  await button(page,"Credits & account").click();
  await page.getByRole("navigation",{name:"Workspace"}).getByRole("button",{name:/Your apps/}).click();
  const idea="Record campaign leads";
  await page.getByLabel("Describe your new app").fill(idea);
  await page.getByRole("heading",{name:title,exact:true}).click();
  await preview(page,title);
  assert.equal(await prompt.inputValue(),draft,"checking credits should keep the edit on this app");
  const writes=[];
  page.on("request",req=>{ if(isGenerate(req)) writes.push(req.postDataJSON()); });
  const submit=async(tab,text,jobId,status)=>{
    const [reply]=await Promise.all([
      tab.waitForResponse(r=>isGenerate(r.request())),
      send(tab).click()
    ]);
    const body=reply.request().postDataJSON();
    assert.equal(body.appId,initial.id);
    assert.equal(body.prompt,text);
    assert.equal(body.expectedJobId,jobId);
    assert.equal(reply.status(),status);
    return reply.json();
  };

  // Both tabs belong to Bob. Finish the other tab's edit before sending the
  // original prompt so the server's in-flight write lock cannot mask a stale view.
  const editor=await page.context().newPage();
  editor.setDefaultTimeout(16000);
  try {
    await editor.goto(origin+"/workspace");
    await editor.getByRole("heading",{name:title,exact:true}).click();
    await preview(editor,title);
    await editor.locator("#edit-prompt").fill(newer);
    const {app:edited}=await submit(editor,newer,initial.jobId,202);
    await preview(editor,newer);
    const before=await browserRead(editor,"/api/workspace");
    assert.equal(before.apps[0].status.status,"completed");
    assert.equal(before.apps[0].jobId,edited.jobId);
    assert.notEqual(edited.jobId,initial.jobId);
    await preview(page,title);
    assert.equal((await submit(page,draft,initial.jobId,409)).code,"workspace_changed");
    const refresh=page.getByRole("alert").getByRole("button",{name:/^Refresh (state|app)$/});
    await refresh.waitFor();
    assert.equal(await prompt.inputValue(),draft);
    assert.ok(await send(page).isDisabled());
    const held=await browserRead(page,"/api/workspace");
    assert.equal(held.apps[0].jobId,edited.jobId);
    assert.equal(held.apps[0].prompt,newer);
    assert.equal(held.limits.builds,before.limits.builds);
    await refresh.click();
    await preview(page,newer);
    assert.equal(await prompt.inputValue(),draft);
    await page.getByText(/This app changed since you started typing/).waitFor();
    assert.equal(writes.length,1,"refresh must not replay the stale edit");
    const {app:accepted}=await submit(page,draft,edited.jobId,202);
    await preview(page,draft);
    assert.equal(await prompt.inputValue(),"");
    assert.equal(writes.length,2);
    assert.notEqual(writes[0].requestId,writes[1].requestId);
    const final=await browserRead(page,"/api/workspace");
    assert.deepEqual(final.apps.map(app=>app.id),[initial.id]);
    assert.equal(final.apps[0].jobId,accepted.jobId);
    assert.notEqual(accepted.jobId,edited.jobId);
    assert.equal(final.apps[0].status.status,"completed");
    assert.equal(final.limits.builds,before.limits.builds+1);
    await button(page,"Your apps").click();
    assert.equal(await page.getByLabel("Describe your new app").inputValue(),idea);
  } finally { await editor.close(); }
}

async function verifyChangedQuote(page,state) {
  const price=value=>page.locator("article").getByText(value,{exact:true});
  const posts=[];
  page.on("request",req=>{
    if(req.method()==="POST" && new URL(req.url()).pathname==="/api/workspace/purchases") posts.push(req.postDataJSON());
  });
  state.newPrice=1250;
  await button(page,"Refresh credit packs").click();
  await price("$12.50").waitFor();
  // A current purchase read must not dismiss an obsolete price. Only the
  // customer can choose to place another order against the refreshed quote.
  state.newPrice=1125;
  const [conflict]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith("/api/workspace/purchases") && r.request().method()==="POST"),
    button(page,"Buy existing pack").click()
  ]);
  assert.equal(conflict.status(),409);
  assert.equal((await conflict.json()).code,"quote_changed");
  await price("$11.25").waitFor({timeout:5000});
  assert.equal(await price("$12.50").count(),0);
  const notice=page.getByRole("status").filter({hasText:"This pack changed"});
  await notice.waitFor();
  await button(page,"Refresh credit packs").click();
  await page.getByRole("button",{name:"Buy existing pack",disabled:false}).waitFor();
  assert.ok(await notice.isVisible());
  await snapshot(page,"quote-review");
  assert.equal(await whopLinks(page).count(),0);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,0);
  assert.deepEqual(posts.map(p=>p.priceCents),[1250]);

  // This time preflight passes. Core moves the price during its final
  // locked check, before a payment link exists. Read the rejected intent
  // before allowing another click, even if the offer gets cheaper.
  state.changeQuoteOnDispatch=true;
  const [declined, refreshed]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith("/api/workspace/purchases") && r.request().method()==="POST"),
    page.waitForResponse(r=>r.url().endsWith("/api/workspace/purchases") && r.request().method()==="GET"),
    button(page,"Buy existing pack").click()
  ]);
  assert.equal(declined.status(),409);
  assert.equal((await declined.json()).code,"quote_changed");
  const {purchase}=await refreshed.json();
  assert.equal(purchase.checkoutState,"rejected");
  assert.equal(purchase.checkoutUrl,null);
  assert.equal(purchase.priceCents,1125);
  await price("$10.00").waitFor();
  assert.equal(await price("$11.25").count(),0);
  await page.getByText(purchase.id,{exact:true}).first().waitFor();
  await page.getByRole("button",{name:"Buy existing pack",disabled:false}).waitFor();
  assert.ok(await notice.isVisible());
  assert.equal(await whopLinks(page).count(),0);
  assert.deepEqual(posts.map(p=>p.priceCents),[1250,1125]);
  assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
  await snapshot(page,"quote-changed-at-checkout");
  return posts;
}

async function verifyConcurrentQuiz(owner,page,origin) {
  const template="First appointment",name="Cedar Fitness";
  const main="https://book.example.com/first", updated="https://book.example.com/second";
  const rejected="https://book.example.com/older", latest="https://book.example.com/latest";
  const question="Which class fits your schedule?", revision="What would you like to try?";
  const answer="I’m just exploring", special="https://book.example.com/group";
  const url=tab=>tab.getByLabel("Booking or funnel URL");
  const prompt=tab=>tab.getByLabel("Question",{exact:true});
  const modal=page.getByRole("dialog"), compare=page.getByRole("heading",{name:"Compare your edits"});
  const requests=[];
  page.on("request",r=>{
    if(r.method()==="POST" && /\/api\/workspace\/(generate|quiz-draft)$/.test(r.url())) requests.push(r.postDataJSON());
  });
  const changes=()=>requests.filter(r=>r.action!=="resume");
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize "+template).click();
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+template).waitFor();
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob").click();
  await button(page,"Create demo workspace").click();
  await button(page,"Use "+template).click();
  await page.getByLabel("Business name").fill(name);
  await url(page).fill(main);
  await button(page,"Save for later").click();
  await button(page,"Resume quiz").click();
  const other=await page.context().newPage();
  other.setDefaultTimeout(16000);
  try {
    await other.goto(origin+"/workspace");
    await button(other,"Resume quiz").click();
    const mainText=tab=>tab.getByLabel("Main button text",{exact:true});
    await mainText(other).fill("Reserve the new time");
    await url(other).fill(updated);
    await button(other,"Save for later").click();
    await other.getByRole("dialog").waitFor({state:"hidden"});
    await prompt(page).fill(question);
    await url(page).fill(rejected);
    await button(page,"Save for later").click();
    await button(page,"Refresh workspace").click();
    await compare.waitFor();
    assert.equal(await modal.getByRole("checkbox").count(),2);
    assert.equal(await modal.locator("input:checked").count(),0);
    await page.getByLabel("Use my edit for Main button and URL").waitFor();
    await modal.getByText("Reserve the new time · "+updated,{exact:true}).waitFor();
    assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.getByLabel("Use my edit for Question").check();
    await snapshot(page,"quiz-mobile-compare-save");
    await button(page,"Review selected edits").click();
    assert.equal(await url(page).inputValue(),updated);
    assert.equal(await prompt(page).inputValue(),question);
    assert.equal(changes().length,2,"comparison cannot retry a draft save");
    const before=await browserRead(page,"/api/workspace");
    assert.equal(before.limits.builds,0);
    await button(page,"Save for later").click();
    await button(page,"Resume quiz").click();
    assert.equal(changes()[2].revision,before.quizDraft.revision);
    assert.equal(await mainText(page).inputValue(),"Reserve the new time");
    assert.equal(await url(page).inputValue(),updated);
    await button(page,"Build from template").click();
    await modal.waitFor({state:"hidden"});
    const preview=(tab,text)=>tab.frameLocator('iframe[title="App preview"]').getByText(text,{exact:true}).waitFor();
    await preview(page,question);
    await button(page,"Edit campaign").click();
    await prompt(page).fill(revision);
    await button(page,"Links by answer").click();
    await page.getByLabel("Custom link for "+answer).check();
    await page.getByLabel("Button text for "+answer).fill("See group classes");
    await page.getByLabel("URL for "+answer).fill(special);
    await other.reload();
    await other.getByRole("heading",{name:name+" · "+template}).click();
    await preview(other,question);
    await button(other,"Edit campaign").click();
    await url(other).fill(latest);
    await mainText(other).fill("Find a class");
    await prompt(other).fill("Which time works best?");
    await button(other,"Apply changes").click();
    await preview(other,"Which time works best?");
    const changed=await browserRead(other,"/api/workspace");
    const fresh=changed.apps[0];
    assert.equal(changed.limits.builds,2);
    await button(page,"Apply changes").click();
    await button(modal,"Refresh app").waitFor();
    assert.notEqual(changes().at(-1).expectedJobId,fresh.jobId);
    await button(modal,"Refresh app").click();
    await compare.waitFor();
    assert.equal(await modal.getByRole("checkbox").count(),2,"no option to restore the untouched outdated main link");
    assert.equal(await modal.locator("input:checked").count(),0);
    await page.getByLabel("Use my edit for Question").check();
    await page.getByLabel("Use my edit for Link for "+answer).check();
    await snapshot(page,"quiz-mobile-compare-edit");
    await button(page,"Review selected edits").click();
    assert.equal(await prompt(page).inputValue(),revision);
    assert.equal(await url(page).inputValue(),latest);
    assert.equal(await page.getByLabel("URL for "+answer).inputValue(),special);
    assert.equal(changes().length,5);
    assert.deepEqual((await browserRead(page,"/api/workspace")).limits,changed.limits);
    assert.ok(await page.evaluate(values=>values.every(value=>![location.href,JSON.stringify(sessionStorage),JSON.stringify(localStorage)].some(s=>s.includes(value))),[special,revision,rejected]));
    await button(page,"Apply changes").click();
    await preview(page,revision);
    assert.equal(changes().length,6);
    assert.equal(changes().at(-1).expectedJobId,fresh.jobId);
    const after=await browserRead(page,"/api/workspace");
    assert.equal(after.limits.builds,3);
    assert.equal(after.apps[0].id,fresh.id);
    assert.equal(after.apps[0].campaign.destination,latest);
    assert.equal(after.apps[0].campaign.cta,"Find a class");
    assert.deepEqual(after.apps[0].campaign.routes[0],{cta:"See group classes",destination:special});
    await button(page,"Edit campaign").click();
    assert.equal(await prompt(page).inputValue(),revision);
    assert.equal(await compare.count(),0);
    await button(page,"Cancel").click();

    // No prior revision exists in either tab. Keep the first saved link
    // and offer only what the other editor entered.
    for (const tab of [page,other]) {
      await tab.goto(origin+"/workspace");
      await button(tab,"Use "+template).click();
      await tab.getByLabel("Business name").fill(name);
    }
    await url(other).fill(latest);
    await button(other,"Save for later").click();
    await other.getByRole("dialog").waitFor({state:"hidden"});
    await prompt(page).fill(question);
    await button(page,"Save for later").click();
    await button(modal,"Refresh workspace").click();
    await compare.waitFor();
    assert.equal(await modal.getByRole("checkbox").count(),1);
    await button(modal,"Keep latest version").click();
    assert.notEqual(await prompt(page).inputValue(),question);
    assert.equal(await url(page).inputValue(),latest);
    assert.equal(changes().length,7);
    await button(modal,"Cancel").click();
  } finally {await other.close();}
}

test("a client can compare stale quiz drafts and app edits without replaying a build or reverting a newer booking link",t=>run(t,{scenario:verifyConcurrentQuiz}));

test("a client reviews an updated quiz and reassigns a saved button only after checking the new answers",t=>
  run(t,{scenario:verifyUpdatedQuiz}));
test("WebKit keeps a client’s saved wording when quiz answers move",t=>
  run(t,{engine:webkit,scenario:verifyUpdatedQuiz}));
async function verifyUpdatedQuiz(owner,page,origin) {
  const title="First appointment", business="Cedar Fitness";
  const question="Which class fits your schedule?", updated="How can we help you get started?";
  const main="https://book.example.com/cedar", special="https://book.example.com/intro";
  const cta="Book an introduction";
  const home=()=>browserRead(page,"/api/workspace");
  const modal=page.getByRole("dialog");
  const field=name=>modal.getByLabel(name,{exact:true});
  const review=button(page,"Review updated quiz");
  const posts=[],drafts=[];
  page.on("request",req=>{
    if(req.method()!=="POST") return;
    const path=new URL(req.url()).pathname;
    if(path==="/api/workspace/quiz-draft") drafts.push(req.postDataJSON());
    else if(path.startsWith("/api/workspace/")) posts.push(path);
  });
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize "+title).click();
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+title).waitFor();
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob").click();
  await button(page,"Create demo workspace").click();
  await button(page,"Use "+title).click();
  const [original]=(await home()).templates;
  assert.equal(original.version,1);
  const [first,second,third]=original.choices;
  const mainText=field("Main button text"), myButton="Choose a visit";
  await mainText.fill(myButton);
  const custom=choice=>field("Custom link for "+choice.label);
  const url=field("Booking or funnel URL");
  const color=modal.getByRole("radio",{name:"Peach",exact:true});
  await field("Business name").fill(business);
  await field("Question").fill(question);
  await color.check();
  await url.fill(main);
  await button(modal,"Links by answer").click();
  await custom(first).check();
  await field("Button text for "+first.label).fill(cta);
  await field("URL for "+first.label).fill(special);
  await button(modal,"Save for later").click();
  await button(page,"Resume quiz").waitFor();
  const saved=await home();
  assert.deepEqual(drafts[0].campaign.routes,[{cta,destination:special},null,null]);

  // The agency moves the first answer. Reusing links by position would
  // now send someone who chose the second answer to the wrong calendar.
  await button(owner,"Edit "+title).click();
  await owner.getByLabel("Question",{exact:true}).fill(updated);
  const choices=[second,first,third];
  for(const [i,item] of choices.slice(0,2).entries()) {
    await owner.getByLabel("Answer "+(i+1),{exact:true}).fill(item.label);
    await owner.getByRole("textbox",{name:"Result "+(i+1)}).fill(item.result);
  }
  const reordered=owner.locator("#template-review");
  assert.deepEqual(await reordered.locator("dt").allTextContents(),["Question","Answer 1","Result 1","Answer 2","Result 2"]);
  assert.deepEqual(await reordered.locator("dd bdi").allTextContents(),[
    original.question,updated,first.label,second.label,first.result,second.result,second.label,first.label,second.result,first.result]);
  assert.match(await reordered.innerText(),/Still shared with all active creators/);
  await reordered.scrollIntoViewIfNeeded();
  await snapshot(owner,"template-answer-review");
  await button(owner,"Publish version 2").click();
  await owner.getByText(/Version 2 published/).waitFor();
  await page.reload();
  await review.waitFor();
  const current=await home();
  assert.equal(current.quizDraft.revision,saved.quizDraft.revision);
  assert.deepEqual(current.quizDraft.update,{title,version:2});
  assert.deepEqual(current.templates,[{...original,version:2,question:updated,choices}]);
  for(const value of [question,main,special,business]) assert.ok(!JSON.stringify(current).includes(value));
  await snapshot(page,"quiz-update-offer-mobile");

  const preview=modal.getByRole("region",{name:"Campaign preview"});
  const mine=button(modal,"Use my saved question"), agency=button(modal,"Use agency question");
  async function checkFields(expected=updated) {
    assert.equal(await field("Business name").inputValue(),business);
    assert.equal(await field("Question").inputValue(),expected);
    await preview.getByText(expected,{exact:true}).waitFor();
    assert.ok(await color.isChecked());
    assert.equal(await url.inputValue(),main);
    const labels=await preview.getByRole("button").allTextContents();
    assert.deepEqual(labels.map(t=>t.trim()),choices.map(c=>c.label));
  }
  async function openReview() {
    await review.click();
    await modal.getByRole("heading",{name:"Review updated quiz",exact:true}).waitFor();
    await checkFields();
    assert.equal(await modal.getByRole("button",{name:/^(Build|Buy|Purchase|Checkout|Check out|Save & review credits)\b/i}).count(),0);
    assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await button(modal,"Links by answer").click();
    for(const item of choices) assert.equal(await custom(item).isChecked(),false);
    for(const item of choices) {
      await button(preview,item.label).click();
      await preview.getByText(item.result,{exact:true}).waitFor();
      assert.equal(await preview.locator("small").innerText(),main);
    }
  }
  await openReview();
  assert.equal(await agency.getAttribute("aria-pressed"),"true");
  assert.equal(await mine.getAttribute("aria-pressed"),"false");
  assert.ok((await mine.innerText()).includes(question));
  await field("Question").fill("bad@wording");
  await button(modal,"Replace saved quiz").click();
  assert.equal(await field("Question").evaluate(el=>el.validity.valid),false);
  await mine.press("Enter");
  assert.equal(await field("Question").evaluate(el=>el.validity.valid),true);
  assert.equal(await mine.getAttribute("aria-pressed"),"true");
  await checkFields(question);
  await agency.click();
  await checkFields();
  await field("Question").fill("Unsaved question?");
  await field("Business name").fill("Unsaved preview");
  await button(modal,"Cancel").click();
  await modal.waitFor({state:"hidden"});
  await review.waitFor();
  assert.deepEqual((await home()).quizDraft,current.quizDraft);
  const readUpdate={action:"review_update",revision:saved.quizDraft.revision,version:2};
  assert.deepEqual(drafts.slice(1),[readUpdate]);
  await page.reload();
  await openReview();
  await mine.click();
  assert.equal(await mainText.inputValue(),original.cta);
  await modal.getByRole("button",{name:/Use my saved button/}).click();
  assert.equal(await mainText.inputValue(),myButton);
  await modal.getByRole("button",{name:/Use agency button/}).click();
  assert.equal(await mainText.inputValue(),original.cta);
  await modal.getByRole("button",{name:/Use my saved button/}).click();
  await modal.evaluate(el=>el.scrollTop=0);
  await snapshot(page,"quiz-update-my-question");
  await checkFields(question);
  for(const item of choices) assert.equal(await custom(item).isChecked(),false);
  await custom(first).check();
  assert.equal(await field("URL for "+first.label).inputValue(),"");
  await field("Saved button for "+first.label).selectOption("0");
  assert.equal(await field("Saved button for "+first.label).inputValue(),"0");
  assert.equal(await field("URL for "+first.label).inputValue(),special);
  assert.equal(await field("Button text for "+first.label).inputValue(),cta);
  assert.equal(await custom(second).isChecked(),false);
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await snapshot(page,"quiz-update-reassign-mobile");
  assert.deepEqual((await home()).quizDraft,current.quizDraft);
  await button(modal,"Replace saved quiz").click();
  await modal.waitFor({state:"hidden"});
  await button(page,"Resume quiz").waitFor();
  assert.equal(await review.count(),0);
  const replaced=await home();
  assert.notEqual(replaced.quizDraft.revision,saved.quizDraft.revision);
  assert.equal(replaced.quizDraft.update,undefined);
  const replacement={action:"replace",revision:saved.quizDraft.revision,campaign:{
    id:original.id,version:2,business,question,color:"peach",destination:main,cta:myButton,
    routes:[null,{cta,destination:special},null],
  }};
  assert.deepEqual(drafts.slice(1),[readUpdate,readUpdate,replacement]);
  await page.reload();
  await button(page,"Resume quiz").click();
  await modal.getByRole("heading",{name:"Resume your quiz",exact:true}).waitFor();
  await checkFields(question);
  assert.equal(await mine.count()+await agency.count(),0);
  assert.ok(await custom(first).isChecked());
  assert.equal(await custom(second).isChecked(),false);
  for(const item of choices) {
    await button(preview,item.label).click();
    await preview.getByText(item.result,{exact:true}).waitFor();
    assert.equal(await preview.locator("small").innerText(),item===first ? special : main);
    await preview.getByText(item===first ? cta : myButton,{exact:true}).waitFor();
  }
  const after=await home();
  assert.deepEqual(after.quizDraft,replaced.quizDraft);
  assert.equal(after.limits.apps,0);
  assert.equal(after.limits.builds,0);
  assert.deepEqual(drafts.slice(1),[readUpdate,readUpdate,replacement,{action:"resume",revision:replaced.quizDraft.revision}]);
  assert.deepEqual(posts,["/api/workspace/provision"]);
}

async function verifyAgencyRepublish(owner,page,origin,open) {
  const name="Northwind Design", template="Consultation quiz";
  const first="Which service would you like to book?", next="Which package fits your project?";
  const booking="https://book.example.com/northwind", funnel="https://funnel.example.com/northwind";
  const question=tab=>tab.getByLabel("Question",{exact:true});
  const destination=tab=>tab.getByLabel("Booking or funnel URL");
  const preview=(tab,text)=>tab.frameLocator('iframe[title="App preview"]').getByText(text,{exact:true}).waitFor();
  const link=tab=>tab.getByRole("link",{name:"Open demo",exact:true});
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"New template").click();
  await owner.getByLabel("Template name").fill(template);
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+template).waitFor();

  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob").click();
  await button(page,"Create demo workspace").click();
  await button(page,"Use "+template).click();
  await page.getByLabel("Business name").fill(name);
  await question(page).fill(first);
  const notice=page.getByText(/Resume your quiz to add a booking or funnel link/);
  const buildQuiz=button(page,"Build from template");
  const saves=[];
  const recordSave=request=>{
    if(request.method()==="POST" && request.url()===origin+"/api/workspace/quiz-draft") saves.push(request.postDataJSON().action);
  };
  page.on("request",recordSave);
  assert.ok(await buildQuiz.isDisabled());
  await destination(page).fill("https://book.example.com/join?tracking=ignored");
  await button(page,"Save for later").click();
  assert.ok(await destination(page).evaluate(input=>!input.validity.valid));
  await destination(page).fill("");
  await button(page,"Links by answer").click();
  const custom=page.getByLabel(/^Custom link for /).first();
  await custom.check();
  await button(page,"Links by answer").click();
  await button(page,"Save for later").click();
  assert.ok(await page.getByLabel(/^URL for /).evaluate(input=>!input.validity.valid));
  assert.deepEqual(saves,[]);
  await custom.uncheck();
  await button(page,"Save for later").click();
  await notice.waitFor();
  await page.getByRole("heading",{name:"Continue your quiz"}).waitFor();
  await snapshot(page,"quiz-without-link-saved");
  assert.deepEqual(saves,["save"]);
  const unfinished=await browserRead(page,"/api/workspace");
  assert.equal(unfinished.quizDraft.needsDestination,true);
  assert.equal(unfinished.limits.apps,0);
  assert.equal(unfinished.limits.builds,0);
  assert.ok(!JSON.stringify(unfinished).includes(first));
  await button(page,"Sign out").click();
  await page.getByText("Continue as Cara").click();
  await button(page,"Create demo workspace").click();
  await button(page,"Use "+template).waitFor();
  assert.equal((await browserRead(page,"/api/workspace")).quizDraft,undefined);
  assert.equal(await button(page,"Resume quiz").count(),0);
  await button(page,"Sign out").click();
  await page.getByText("Continue as Bob").click();
  await notice.waitFor();
  await button(page,"Resume quiz").click();
  assert.equal(await destination(page).inputValue(),"");
  assert.equal(await question(page).inputValue(),first);
  assert.ok(await buildQuiz.isDisabled());
  await snapshot(page,"quiz-without-link-return");
  assert.deepEqual(saves,["save","resume"]);
  page.off("request",recordSave);
  await destination(page).fill(booking);
  assert.ok(await buildQuiz.isEnabled());
  await button(page,"Save for later").click();
  await button(page,"Resume quiz").waitFor();
  await notice.waitFor({state:"detached"});
  const originalSave=await browserRead(page,"/api/workspace");
  assert.equal(originalSave.quizDraft.title,template);
  assert.equal(originalSave.quizDraft.needsDestination,undefined);
  assert.equal(originalSave.limits.apps,0);
  assert.equal(originalSave.limits.builds,0);
  assert.ok(!JSON.stringify(originalSave).includes(booking));
  const stale=await page.context().newPage();
  stale.setDefaultTimeout(12000);
  await stale.goto(origin+"/workspace");
  await button(stale,"Resume quiz").click();
  assert.equal(await destination(stale).inputValue(),booking);
  await button(page,"Resume quiz").click();
  await destination(page).fill(funnel);
  await button(page,"Save for later").click();
  await page.getByRole("dialog").waitFor({state:"hidden"});
  await button(stale,"Build from template").click();
  await button(stale,"Refresh workspace").waitFor();
  const newer=await browserRead(stale,"/api/workspace");
  assert.notEqual(newer.quizDraft.revision,originalSave.quizDraft.revision);
  assert.deepEqual(newer.limits,originalSave.limits);
  await stale.close();
  await button(page,"Resume quiz").click();
  assert.equal(await destination(page).inputValue(),funnel);
  await button(page,"Cancel").click();
  page.once("dialog",dialog=>dialog.dismiss());
  await button(page,"Discard quiz").click();
  assert.equal((await browserRead(page,"/api/workspace")).quizDraft.revision,newer.quizDraft.revision);
  page.once("dialog",dialog=>dialog.accept());
  await button(page,"Discard quiz").click();
  await button(page,"Resume quiz").waitFor({state:"detached"});
  await page.reload();
  assert.equal((await browserRead(page,"/api/workspace")).quizDraft,undefined);
  await button(page,"Use "+template).click();
  await page.getByLabel("Business name").fill(name);
  await question(page).fill(first);
  await destination(page).fill(booking);
  await button(page,"Build from template").click();
  await preview(page,first);
  const [draft]=(await browserRead(page,"/api/workspace")).apps;
  const path="/api/workspace/apps/"+draft.id;
  const url=origin+path+"/preview?published=1";
  const published=async()=>{
    const response=await page.request.get(url);
    assert.equal(response.status(),200);
    return response.text();
  };
  assert.equal((await page.request.get(url)).status(),404);

  // Leave the original draft visible in the mobile tab. Both tabs share a
  // signed-in app owner, but only one has reviewed the new campaign.
  const editor=await page.context().newPage();
  const editorErrors=[];
  editor.on("pageerror",error=>editorErrors.push(error.message));
  editor.setDefaultTimeout(16000);
  await editor.setViewportSize({width:1360,height:920});
  await editor.goto(origin+"/workspace");
  await editor.getByRole("heading",{name:name+" · "+template}).click();
  await preview(editor,first);
  await button(editor,"Publish demo").click();
  assert.equal(await link(editor).getAttribute("href"),path+"/preview?published=1");
  const usingWebKit=page.context().browser().browserType()===webkit;
  async function checkDemoRefresh(tab,expected,shot) {
    const response=await tab.reload();
    assert.equal(tab.url(),url);
    if (!usingWebKit) {
      assert.equal(response.status(),200);
      await tab.getByText(expected,{exact:true}).waitFor();
      return;
    }
    assert.equal(response.status(),403);
    assert.match(response.headers()["content-type"],/^text\/html/);
    assert.equal(response.headers()["cache-control"],"no-store");
    await tab.getByRole("heading",{name:"Reopen the demo from your workspace"}).waitFor();
    const guide=await tab.locator("main").innerText();
    assert.match(guide,/Your apps.*Open demo/);
    assert.match(guide,/Previous demo/);
    assert.match(guide,/don’t need to publish again/);
    for (const text of [first,next,name,booking,funnel]) assert.ok(!guide.includes(text));
    assert.equal(await tab.locator("script,a,form,meta[http-equiv=refresh]").count(),0);
    await snapshot(tab,shot);
  }
  const [sample]=await Promise.all([editor.waitForEvent("popup"),link(editor).click()]);
  await sample.setViewportSize({width:1360,height:920});
  await sample.getByText(first,{exact:true}).waitFor();
  await checkDemoRefresh(sample,first,"agency-demo-refresh");
  await sample.close();
  await button(editor,"Custom domains").click();
  const domainEditor=editor.getByRole("dialog",{name:"Custom domains",exact:true});
  await domainEditor.getByLabel("Domain name").fill("quiz.northwind.test");
  await domainEditor.getByLabel("I manage this domain").check();
  await button(domainEditor,"Connect domain").click();
  await button(domainEditor,"Simulate verification").click();
  await domainEditor.getByText("Active",{exact:true}).waitFor();
  await button(domainEditor,"Close domains").click();
  await domainEditor.waitFor({state:"hidden"});
  assert.ok(await button(editor,"Custom domains").evaluate(node=>document.activeElement===node));
  const original=await published();
  assert.ok(original.includes(first) && original.includes(booking));
  await button(editor,"Edit campaign").click();
  await question(editor).fill(next);
  await destination(editor).fill(funnel);
  await button(editor,"Apply changes").click();
  await editor.getByRole("dialog").waitFor({state:"hidden"});
  assert.equal(await published(),original);
  await preview(editor,next);
  assert.equal(await published(),original);
  await snapshot(editor,"agency-unpublished-edit");
  const updated=await browserRead(editor,path);
  assert.notEqual(updated.app.jobId,draft.jobId);
  assert.equal(updated.app.deployState,"idle");
  assert.equal(updated.app.unpublishedChanges,true);
  const checkSite=button(editor,"Check demo site");
  const site=editor.getByRole("dialog",{name:"Published demo",exact:true});
  await checkSite.click();
  await site.getByText("quiz.northwind.test",{exact:true}).waitFor();
  await site.getByText("Verified",{exact:true}).waitFor();
  await site.getByText("Active",{exact:true}).waitFor();
  assert.equal(await site.getByRole("link").getAttribute("href"),path+"/preview?published=1");
  assert.equal(await site.getByRole("button").count(),2);
  assert.equal(await site.getByRole("textbox").count(),0);
  await snapshot(editor,"agency-saved-domain");
  await editor.keyboard.press("Escape");
  await site.waitFor({state:"hidden"});
  assert.ok(await checkSite.evaluate(node=>document.activeElement===node));
  await editor.setViewportSize({width:360,height:812});
  await checkSite.click();
  await site.getByText("quiz.northwind.test",{exact:true}).waitFor();
  await snapshot(editor,"agency-saved-domain-mobile");
  await button(site,"Close site check").click();
  await site.waitFor({state:"hidden"});
  assert.ok(await checkSite.evaluate(node=>document.activeElement===node));
  await editor.setViewportSize({width:1360,height:920});
  const checkUrl=origin+path+"/domains?previousFor="+encodeURIComponent(updated.app.jobId);
  for(const suffix of ["&domainId=1","&previousFor=another"]) {
    assert.equal((await editor.request.get(checkUrl+suffix)).status(),400);
  }
  assert.equal((await editor.request.get(origin+path+"/domains")).status(),409);
  const previous=editor.getByRole("link",{name:"Previous demo",exact:true});
  assert.equal(await previous.getAttribute("href"),path+"/preview?published=1");
  const [visitor]=await Promise.all([editor.context().waitForEvent("page",{timeout:12000}),previous.click()]);
  visitor.setDefaultTimeout(12000);
  await visitor.getByText(first,{exact:true}).waitFor();
  assert.equal(visitor.url(),url);

  const submit=async(status,jobId)=>{
    const [reply]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+path+"/deploy" && r.request().method()==="POST"),
      button(page,"Publish demo").click()
    ]);
    assert.deepEqual(reply.request().postDataJSON(),{expectedJobId:jobId});
    assert.equal(reply.status(),status);
    return reply.json();
  };
  await preview(page,first);
  assert.equal((await submit(409,draft.jobId)).code,"stale_publication");
  const refresh=button(page.getByRole("alert"),"Refresh state");
  await refresh.waitFor();
  assert.equal((await browserRead(page,path)).app.deployState,"idle");
  assert.equal(await published(),original);
  await snapshot(page,"agency-publish-stale-mobile");
  await refresh.click();
  await preview(page,next);
  assert.equal(await published(),original);
  const released=await submit(202,updated.app.jobId);
  assert.equal(released.app.deployState,"demo");
  assert.ok(!released.app.unpublishedChanges);
  assert.equal(await button(page,"Check demo site").count(),0);
  // The editor still shows the old draft. A fresh check must remove the
  // comparison link even when the republished app uses the same address.
  await checkSite.click();
  await site.getByRole("alert").waitFor();
  assert.equal(await site.getByRole("link").count(),0);
  assert.equal(await site.getByText("quiz.northwind.test",{exact:true}).count(),0);
  await button(site,"Close site check").click();
  assert.equal(await link(page).getAttribute("href"),path+"/preview?published=1");
  const replacement=await published();
  assert.ok(replacement.includes(next) && replacement.includes(funnel));
  assert.ok(!replacement.includes(first) && !replacement.includes(booking));
  await visitor.setViewportSize({width:360,height:812});
  await checkDemoRefresh(visitor,next,"agency-demo-refresh-mobile");
  await visitor.close();
  const [current]=await Promise.all([page.waitForEvent("popup",{timeout:12000}),link(page).click()]);
  await current.getByText(next,{exact:true}).waitFor({timeout:12000});
  assert.equal(current.url(),url);
  await snapshot(page,"agency-republished-mobile");
  const peer=await open(390);
  await peer.goto(origin+"/workspace");
  await peer.getByText("Continue as Cara").click();
  // Cara created her own workspace while Bob's quiz was still a draft.
  await button(peer,"Your apps").waitFor();
  assert.equal((await browserRead(peer,"/api/workspace")).apps.length,0);
  for (const foreign of [owner,peer]) {
    assert.equal((await foreign.request.get(url)).status(),404);
    assert.equal((await foreign.request.get(checkUrl)).status(),404);
  }
  assert.deepEqual(editorErrors,[]);
}

async function verifyAnswerLinks(owner,page,origin,open) {
  const template="First appointment", name="Northwind Design";
  const answers=["I’m just exploring","I have a specific project","I’m already a client"];
  const booking={cta:"Check appointment times",destination:"https://book.example.com/northwind"};
  const funnel={cta:"Explore our design packages",destination:"https://funnel.example.com/northwind"};
  const support={cta:"Visit client support",destination:"https://support.example.com/northwind"};
  const routes=[funnel,null,support], cleared=[null,null,null];
  const submissions=[], external=[];
  page.context().on("request",r=>{
    if(r.url()===origin+"/api/workspace/generate" && r.method()==="POST") submissions.push(r.postDataJSON().campaign);
    if(new URL(r.url()).hostname.endsWith(".example.com")) external.push(r.url());
  });
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize "+template).click();
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+template).waitFor();
  await page.setViewportSize({width:1360,height:920});
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob").click();
  await button(page,"Create demo workspace").click();
  await button(page,"Use "+template).click();
  const modal=page.getByRole("dialog"), sample=modal.getByRole("region",{name:"Campaign preview"});
  const disclosure=button(modal,"Links by answer"), build=button(modal,"Build from template");
  const templateLabel=await modal.locator("header > span").textContent();
  assert.match(templateLabel,/^Template v[1-9]\d* · First appointment$/);
  await checkGenerationNotice(build, true);
  const custom=i=>modal.getByRole("checkbox",{name:"Custom link for "+answers[i],exact:true});
  const label=i=>modal.getByLabel("Button text for "+answers[i]);
  const link=i=>modal.getByLabel("URL for "+answers[i]);
  const checkModal=async shot=>{
    assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1),shot+" dialog overflows");
    await snapshot(page,shot);
  };
  await modal.getByLabel("Business name").fill(name);
  await modal.getByLabel("Booking or funnel URL").fill(booking.destination);
  assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
  await disclosure.click();
  await custom(0).check();
  await label(0).fill(funnel.cta);
  // Invalid even though the browser accepts a URL with a query string.
  await link(0).fill(funnel.destination+"?campaign=spring");
  await disclosure.click();
  await build.click();
  assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
  assert.ok(await link(0).evaluate(el=>!el.validity.valid));
  assert.equal(submissions.length,0);
  await link(0).fill(funnel.destination);
  await custom(2).check();
  await label(2).fill(support.cta);
  await link(2).fill(support.destination);
  for(const i of [0,1,2]){
    const expected=routes[i]??booking;
    await button(sample,answers[i]).click();
    await sample.getByText(expected.cta,{exact:true}).waitFor();
    await sample.getByText(expected.destination,{exact:true}).waitFor();
  }
  await disclosure.scrollIntoViewIfNeeded();
  await checkModal("agency-routes-editor");
  await page.setViewportSize({width:375,height:812});
  await link(0).scrollIntoViewIfNeeded();
  await checkModal("agency-routes-mobile");
  await build.click();
  await modal.waitFor({state:"hidden"});
  assert.deepEqual(submissions.map(c=>c.routes),[routes]);

  // Select different answers without closing the previous result first.
  // Only one button and its matching destination should ever be visible.
  async function verifyChoice(view,index,expected) {
    await view.getByRole("radio",{name:answers[index],exact:true}).check();
    const summary=view.locator("summary:visible"), code=view.locator("code:visible");
    assert.equal(await summary.innerText(),expected.cta);
    if(!await code.count()) await summary.click();
    assert.equal(await code.innerText(),expected.destination);
    assert.equal(await view.locator("a[href]").count(),0);
  }
  const preview=page.frameLocator('iframe[title="App preview"]');
  for(const i of [0,1,2]) await verifyChoice(preview,i,routes[i]??booking);
  async function reviewLinks(expected,shot) {
    // Paste what the client can actually see, including after reopening or editing.
    await verifyChoice(preview,0,expected[0]??booking);
    const firstAddress=await preview.locator("code:visible").innerText();
    await verifyChoice(preview,2,expected[2]??booking);
    const lastAddress=await preview.locator("code:visible").innerText();
    const toggle=button(page,"Review quiz links");
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    await toggle.click();
    const review=page.getByRole("region",{name:"Saved quiz links"});
    await review.getByText(/Compare these saved settings/).waitFor();
    assert.equal(await review.locator("a,button,input").count(),0);
    const rows=review.getByRole("listitem");
    const copy=(await browserRead(page,"/api/workspace")).apps[0].campaign;
    assert.equal(templateLabel,"Template v"+copy.version+" · "+copy.title);
    await page.getByText(templateLabel,{exact:true}).waitFor();
    await review.getByText(copy.question,{exact:true}).waitFor();
    assert.equal(await rows.count(),answers.length);
    for(const [i,answer] of answers.entries()) {
      const row=rows.nth(i), route=expected[i]??booking;
      assert.equal(await row.locator("strong").innerText(),answer);
      assert.equal(await row.locator("p").innerText(),copy.choices[i].result);
      assert.ok((await row.innerText()).includes(route.cta));
      assert.equal(await row.locator("code").innerText(),route.destination);
    }
    const compareToggle=button(page,"Check a button address");
    await compareToggle.click();
    const form=page.getByRole("form",{name:"Check a button address"});
    const answer=form.getByLabel("Quiz answer");
    const address=form.getByLabel("Address from preview");
    const status=form.getByRole("status");
    const marker="cedar-client-review";
    const requests=[];
    const track=req=>requests.push({url:req.url(),body:req.postData(),method:req.method()});
    page.on("request",track);
    async function check(value,pattern) {
      await address.fill(value);
      await address.press("Enter");
      await status.getByText(pattern).waitFor();
      assert.equal(await address.inputValue(),"");
      assert.equal(await form.locator("a").count(),0);
    }
    try {
      assert.equal(await answer.inputValue(),"0");
      for(const control of [answer,address,button(form,"Compare address")]) {
        assert.ok(await control.evaluate(el=>el.getBoundingClientRect().height>=44),"Comparison control too short");
      }
      await check(firstAddress,/Matches the saved address/);
      await answer.selectOption({label:answers[1]});
      assert.equal(await status.innerText(),"");
      await check(firstAddress,expected[0]?/another answer/:/Matches the saved address/);
      if (!expected[0]) await check(funnel.destination,/Different address/);
      if(expected[0])assert.ok((await status.innerText()).includes(answers[0]));
      await check("https://book.example.com/"+marker,/Different address/);
      assert.equal((await form.innerText()).includes(marker),false);
      await check(booking.destination+"?source="+marker,/public HTTPS address/);
      await check(booking.destination+"#"+marker,/public HTTPS address/);
      await check(booking.destination+"/",/Different address/);
      await check(booking.destination.replace("book.","BOOK."),/Matches the saved address/);
      await address.fill("https://book.example.com/"+marker);
      await answer.selectOption({label:answers[2]});
      assert.equal(await address.inputValue(),"");
      assert.equal(await status.innerText(),"");
      await address.fill(lastAddress);
      await button(form,"Compare address").click();
      await status.getByText(/Matches the saved address/).waitFor();
      assert.equal(await address.inputValue(),"");
      assert.ok(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.waitForFunction(el=>{
        const r=el.getBoundingClientRect(), panel=el.closest("#saved-quiz-links").getBoundingClientRect();
        return r.top>=Math.max(0,panel.top)-1 && r.bottom<=Math.min(innerHeight,panel.bottom)+1;
      },await status.elementHandle(),{timeout:3000});
      await form.evaluate(el=>el.scrollIntoView({block:"center"}));
      await snapshot(page,shot+"-address-"+page.context().browser().browserType().name());
      await compareToggle.click();
      await compareToggle.click();
      assert.equal(await status.innerText(),"");
      await address.fill("https://book.example.com/"+marker);
      await toggle.click();
      assert.equal(await page.locator("#quiz-address-check input").count(),0);
      await toggle.click();
      await compareToggle.click();
      assert.equal(await address.inputValue(),"");
      assert.equal(await answer.inputValue(),"0");
      await compareToggle.click();
      assert.equal(await page.evaluate(key=>[localStorage,sessionStorage].some(storage=>JSON.stringify(storage).includes(key)),marker),false);
      assert.equal(requests.some(req=>req.method!=="GET" || req.url.includes(marker) || new URL(req.url).origin!==origin),false);
    } finally {
      page.off("request",track);
    }
    await toggle.evaluate(el=>el.scrollIntoView({block:"start"}));
    await snapshot(page,shot);
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
  }
  await reviewLinks(routes,"agency-review-links-mobile");
  const publish=button(page,"Publish demo"), published=page.getByRole("link",{name:"Open demo",exact:true});
  await publish.click();
  const href=await published.getAttribute("href");
  const visitor=await page.context().newPage();
  visitor.setDefaultTimeout(12000);
  await visitor.setViewportSize({width:375,height:812});
  await visitor.goto(origin+href);
  for(const i of [2,1,0]) await verifyChoice(visitor,i,routes[i]??booking);
  await snapshot(visitor,"agency-routes-visitor");
  const other=await open(390);
  await other.goto(origin+"/workspace");
  await other.getByText("Continue as Cara").click();
  await button(other,"Create demo workspace").click();
  await button(other,"Use "+template).waitFor();
  for(const library of [(await browserRead(owner,"/api/operator")).templates,(await browserRead(other,"/api/workspace")).templates]) {
    assert.equal(library[0].title,template);
    assert.doesNotMatch(JSON.stringify(library),/northwind|example\.com|routes/i);
  }
  assert.equal((await other.request.get(origin+href)).status(),404);

  // Withdraw the source before changing only the overrides in a saved copy.
  owner.once("dialog",d=>d.accept());
  await button(owner,"Withdraw "+template).click();
  await owner.getByText(/Template withdrawn/).waitFor();
  await page.setViewportSize({width:1360,height:920});
  await page.reload();
  await page.getByRole("heading",{name:name+" · "+template}).click();
  await reviewLinks(routes,"agency-review-links-reopened");
  await button(page,"Edit campaign").click();
  await disclosure.click();
  assert.equal(await custom(1).isChecked(),false);
  for(const i of [0,2]) {
    assert.ok(await custom(i).isChecked());
    assert.equal(await label(i).inputValue(),routes[i].cta);
    assert.equal(await link(i).inputValue(),routes[i].destination);
    await custom(i).uncheck();
  }
  await button(modal,"Apply changes").click();
  await modal.waitFor({state:"hidden"});
  assert.deepEqual(submissions.map(c=>c.routes),[routes,cleared]);
  for(const i of [0,1,2]) await verifyChoice(preview,i,booking);
  await reviewLinks(cleared,"agency-review-links-reset");
  await visitor.reload();
  await verifyChoice(visitor,2,support);
  await publish.click();
  assert.equal(await published.getAttribute("href"),href);
  await visitor.reload();
  for(const i of [2,1,0]) await verifyChoice(visitor,i,booking);
  assert.doesNotMatch(await visitor.content(),/funnel\.example\.com|support\.example\.com/);
  await snapshot(visitor,"agency-routes-updated");
  assert.deepEqual(external,[]);
}

// Start with the two files an agent returns, before any client has access.
// Use the saved brand so importing the pair cannot change builder settings.
async function inviteFromPrivateQuiz(owner,origin) {
  const initial=await browserRead(owner,"/api/operator");
  assert.ok(initial.invitations.length===2 && initial.invitations.every(slot=>!slot.active));
  const writes=[];
  const observe=req=>{if(req.method()==="POST" && new URL(req.url()).pathname==="/api/operator") writes.push(req.postDataJSON());};
  owner.context().on("request",observe);
  const size=owner.viewportSize();
  await owner.setViewportSize({width:375,height:812});
  await owner.getByText("Move a brand between builders").click();
  const [brand]=await Promise.all([owner.waitForEvent("download"),button(owner,"Download brand").click()]);
  const content={title:"New client assessment",headline:"Choose your first session",question:"What interests you?",
    choices:[{label:"A group",result:"Try a class."},{label:"A solo workout",result:"Take a tour."}],cta:"Find a time"};
  await owner.getByLabel("Brand and quiz files",{exact:true}).setInputFiles([
    {name:"builder-brand.json",mimeType:"application/json",buffer:readFileSync(await brand.path())},
    {name:"first-visit.quiz.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({format:"open-overskill-quiz",version:1,content}))},
  ]);
  await button(owner,"Review quiz").click();
  const question="What kind of session would you enjoy?";
  await owner.getByLabel("Question",{exact:true}).fill(question);
  await owner.getByLabel("Selected creators").check();
  const link=owner.getByRole("link",{name:"Open Creators in a new tab"});
  await link.waitFor();
  assert.equal(await link.getAttribute("href"),"/admin#creators");
  assert.equal(await owner.getByRole("checkbox").count(),0);
  assert.ok(await button(owner,"Publish template").isDisabled());
  await owner.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await link.locator("svg").evaluate(el=>getComputedStyle(el).transitionDuration),"0s");
  await link.focus();
  await snapshot(owner,"first-invitation-quiz");
  const [creators]=await Promise.all([owner.waitForEvent("popup"),link.press("Enter")]);
  creators.setDefaultTimeout(14000);
  await creators.waitForFunction(()=>document.activeElement?.id==="creator-heading");
  assert.equal(creators.url(),origin+"/admin#creators");
  assert.equal(await creators.evaluate(()=>window.opener),null);
  assert.equal(await button(creators,"Creators").getAttribute("aria-pressed"),"true");
  const signIn=creators.getByRole("region",{name:"Check client sign-in"});
  assert.equal(await signIn.locator("code").innerText(),origin+"/workspace");
  assert.match(await signIn.innerText(),/Juniper Studio/);
  assert.match(await signIn.innerText(),/team@example\.invalid/);
  assert.doesNotMatch(await signIn.innerText(),/default inbox/);
  const helpLink=signIn.getByRole("link",{name:"Client help"});
  const [help]=await Promise.all([creators.waitForEvent("popup"),helpLink.press("Enter")]);
  await help.waitForURL(origin+"/help#setup-support");
  await help.locator('#setup-support a[href="mailto:team@example.invalid"]').waitFor();
  assert.equal(await help.evaluate(()=>window.opener),null);
  await help.close();
  assert.ok(await helpLink.evaluate(link=>document.activeElement===link));
  assert.deepEqual(writes,[]);
  await snapshot(creators,"first-invitation-creators");
  return {creators,async finish(){
    await creators.close();
    await owner.bringToFront();
    assert.deepEqual(writes.map(change=>change.action),["invitation","invitation"]);
    const invited=await browserRead(owner,"/api/operator");
    assert.deepEqual(invited.templates,initial.templates);
    const pending=invited.invitations.find(slot=>slot.label==="Northwind").pendingRecipient;
    assert.ok(pending);
    await button(owner,"Refresh accounts").click();
    const client=owner.getByRole("checkbox",{name:/Northwind.*Awaiting first sign-in/});
    await client.waitFor();
    assert.equal(await owner.getByRole("checkbox").count(),2);
    assert.equal(await owner.locator("input:checked").count(),1);
    assert.ok(await owner.getByLabel("Selected creators").isChecked());
    assert.ok(await button(owner,"Publish template").isDisabled());
    assert.equal(await owner.getByLabel("Question",{exact:true}).inputValue(),question);
    assert.equal(await link.count(),0);
    assert.equal(writes.length,2);
    await client.check();
    assert.ok(await button(owner,"Publish template").isEnabled());
    await snapshot(owner,"first-invitation-selected");
    await button(owner,"Publish template").click();
    await button(owner,"Edit New client assessment").waitFor();
    assert.equal(writes.length,3);
    assert.deepEqual(writes[2],{action:"template",revision:invited.revision,content:{...content,question},recipients:[pending]});
    owner.context().off("request",observe);
    await owner.emulateMedia({reducedMotion:null});
    await owner.setViewportSize(size);
  }};
}

async function run(t,{fixture=false,campaign=false,hosted=false,operationReceipts=false,creatorUsage=false,privateDraft=false,agencyPilot=false,restorePilot=false,declineFirstBuild=false,declinePublication=false,promptCheckout=false,firstBuildChoice,scenario,engine=chromium}={}) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"white-label-browser-")));
  let server,browser;
  async function stop() {
    if(server && server.exitCode===null && server.signalCode===null) {
      const done=once(server,"exit");
      server.kill();
      await done;
    }
  }
  t.after(async()=>{await browser?.close();await stop();rmSync(dir,{recursive:true,force:true});});
  const temp=tcp(); const port=await listen(temp); temp.close();
  const local="http://127.0.0.1:"+port;
  let origin=local,command;
  const env={PATH:process.env.PATH,HOME:dir,NEXT_TELEMETRY_DISABLED:"1",OPEN_OVERSKILL_ORIGIN:origin,
    OPEN_OVERSKILL_DATA_DIR:join(dir,"db"), OVERSKILL_LIVE_ENABLED:"0", OVERSKILL_MOCK:"1"};
  const state={calls:[],paid:false,created:0,builds:0,publishes:0, errors:[], status:"contact_sales",subject:"owner",
    domainCalls:[],trackedReads:0,agencyPilot,declinePublication,firstBuildChoice};
  if(fixture) {
    if(creatorUsage) state.meter={spent:0,held:250};
    if(operationReceipts) {
      env.OPEN_OVERSKILL_OPERATION_RECEIPTS="1";
      state.operations=new Map();
      state.conflictingReply=operationReceipts==="conflicting";
    }
    if(privateDraft) {
      state.draft={appId:"AppDEMO",jobId:"job1",zone:"preview.agency.test",edge:[],grants:new Set(),assets:[]};
      state.draft.worker="https://preview-"+state.draft.appId.toLowerCase()+".overskill.app";
      env.OPEN_OVERSKILL_DRAFT_ZONE=state.draft.zone;
    }
    const cert=join(dir,"cert.pem"), key=join(dir,"key.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1,DNS:builder.agency.test,DNS:identity.example.test,DNS:*.preview.agency.test","-keyout",key,"-out",cert],{stdio:"pipe"});
    const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
    const jwk={...publicKey.export({format:"jwk"}),kid:"fixture",use:"sig",alg:"RS256"};
    const purchaseId=randomUUID();
    state.purchaseId=purchaseId;
    const appId=state.draft?.appId ?? "app-demo";
    const transcript=[];
    let auth;
    const tls={key:readFileSync(key),cert:readFileSync(cert)};
    if(privateDraft) state.draft.ca=tls.cert;
    const service=https(tls, async(req,res)=>{
      const send=(obj,code=200)=>{ res.writeHead(code,{"Content-Type":"application/json"}); res.end(JSON.stringify(obj)); };
      try {
        const url=new URL(req.url,issuer), path=url.pathname;
        let raw=""; for await(const chunk of req) raw+=chunk;
        if(hosted) {
          const sent=[url.href,url.searchParams.toString(),JSON.stringify(req.headers),raw].join("\n");
          assert.ok(!/logoPixels|juniper-original\.png|data(?:%3A|:)image|iVBORw0KGgo/i.test(sent),"Logo data reached a provider");
        }
        if(privateDraft && (path==="/api/v1/creator_previews" || path.startsWith("/_fixture/preview/")))
          return await privateDraftProvider({req,res,path,raw,state,origin,appId});
        if (path==="/.well-known/openid-configuration") return send({issuer,authorization_endpoint:issuer+"/authorize",token_endpoint:issuer+"/token",jwks_uri:issuer+"/jwks",response_types_supported:["code"],subject_types_supported:["public"],id_token_signing_alg_values_supported:["RS256"],code_challenge_methods_supported:["S256"]});
        if (path==="/authorize") {
          auth=url.searchParams;
          assert.ok(!url.href.includes(state.purchaseId) && !auth.has("purchase_id"));
          assert.equal(auth.get("redirect_uri"),origin+"/api/customer/callback");
          const result=state.cancelLogin ? "error=access_denied&error_description=provider-private-text" : "code=test";
          res.writeHead(302,{Location:auth.get("redirect_uri")+"?"+result+"&state="+auth.get("state")});return res.end();
        }
        if (path==="/jwks") return send({keys:[jwk]});
        if (path==="/token") {
          const params=new URLSearchParams(raw),now=Math.floor(Date.now()/1000);
          assert.equal(createHash("sha256").update(params.get("code_verifier")).digest("base64url"),auth.get("code_challenge"));
          if(auth.has("max_age")) { assert.equal(auth.get("max_age"),"0"); assert.equal(auth.get("prompt"),"login"); }
          const subject=state.subject;
          const name=subject==="second" ? state.clientName ?? "Casey" : subject==="creator" ? state.clientName ?? "Blair" : "Riley";
          const payload=encode({iss:issuer,sub:subject,aud:"client",iat:now,exp:now+300,auth_time:state.stale?now-700:now,nonce:auth.get("nonce"),email:subject+"@example.invalid",email_verified:!state.unverified,name});
          const base=encode({alg:"RS256",kid:"fixture"})+"."+payload;
          return send({access_token:"test",token_type:"Bearer",expires_in:300,id_token:base+"."+sign("RSA-SHA256",Buffer.from(base),privateKey).toString("base64url")});
        }
        const endpoint=path.replace(/^\/api\/v1\//,"");
        if(state.restoreWrites && !["GET","HEAD","OPTIONS"].includes(req.method)) state.restoreWrites.push([req.method,endpoint]);
        if(operationReceipts && endpoint.startsWith("creator_operation_receipts/")) {
          const kind=endpoint.slice("creator_operation_receipts/".length);
          assert.ok(["build","edit","deploy"].includes(kind));
          state.calls.push(endpoint);
          return readOperation(req,res,state,kind,raw,send);
        }
        state.calls.push(endpoint);
        // Resolve the caller by its scoped key, independently of whichever
        // browser most recently completed an identity-provider login.
        const second=req.headers["x-api-key"]==="second-fixture";
        if(second) {
          assert.ok(hosted && state.created===2);
          assert.ok(["creator_usage","usage","creator_credit_pack_checkouts/capabilities"].includes(endpoint));
        } else assert.equal(req.headers["x-api-key"],endpoint.startsWith("partner/")?"parent-fixture":state.renewed?"renewed-fixture":"child-fixture");
        const body=raw?JSON.parse(raw):{};
        if(endpoint==="partner/white_label") return send({
          version:1,team_id:45,plan:state.status==="contact_sales"?null:(state.operatorPlan || "ultra"),
          status:state.status,entitled:state.status!=="contact_sales",provisioning_enabled:state.status==="active",
          upgrade_url:"https://www.overskill.com/account/billing",...state.offer,
        });
        if(endpoint==="partner/creators/capabilities") {
          if (state.beforeSetup) await state.beforeSetup();
          return send({creator_identity:{version:1,key_recovery:"compare_and_swap",key_renewal:"expired_only",onboarding_profile:"api_creator_paid_v1"}});
        }
        if(endpoint==="partner/teams") {
          assert.equal(body.expected_onboarding_profile,"api_creator_paid_v1");
          assert.equal(body.api_key_scope,"read_write");
          assert.ok(body.external_creator_id);
          if(hosted && body.user_email==="second@example.invalid") {
            assert.notEqual(body.external_creator_id,state.external);
            state.capacityAttempts?.push(body.external_creator_id);
            if(state.capacityRefusal) {
              const {status,error}=state.capacityRefusal;
              if(status===429) res.setHeader("Retry-After","60");
              return send({error,message:status===429 ? "Wait one minute before creating another workspace." :
                "This partner has reached its approved creator limit."},status);
            }
            assert.equal(++state.created,2);
            state.secondExternal=body.external_creator_id;
            state.secondKeyId=92;
            state.secondExpires=new Date(Date.now()+86400000).toISOString();
            if(privateDraft) return send({team:{id:79},creator:{id:22,external_creator_id:state.secondExternal},
              api_key:{id:92,key:"second-fixture",scope:"read_write",expires_at:state.secondExpires}},201);
            return send({},502);
          }
          assert.equal(body.user_email,campaign || privateDraft?"creator@example.invalid":"owner@example.invalid");
          if(state.refuseAccountLink) return send({error:"creator_account_link_required",
            message:"This email already has an Overskill account. Verified account linking is required."},409);
          assert.equal(++state.created,1);
          state.expires=Date.now()+((operationReceipts || creatorUsage)?300000:20000);
          state.external=body.external_creator_id;
          return send({team:{id:78},creator:{id:21,external_creator_id:state.external},api_key:{id:90,key:"child-fixture",scope:"read_write",expires_at:new Date(state.expires).toISOString()}},201);
        }
        if(hosted && ["partner/creators/lookup","partner/creators/22/recover_api_key"].includes(endpoint)) {
          assert.equal(req.method,"POST");
          const lookup=endpoint.endsWith("/lookup");
          if (lookup) assert.deepEqual(body,{external_creator_id:state.secondExternal,user_email:"second@example.invalid"});
          else {
            assert.deepEqual(body,{expected_key_id:state.secondKeyId});
            state.secondKeyId++;
            if(state.secondKeyId===93)return send({},502);
          }
          return send({team:{id:79},creator:{id:22,external_creator_id:state.secondExternal},replayed:lookup,
            api_key:{id:state.secondKeyId,key:lookup?null:"second-fixture",scope:"read_write",recovery_required:lookup,expires_at:state.secondExpires}});
        }
        if(endpoint==="partner/creators/21/renew_api_key") {
          assert.equal(req.method,"POST");
          assert.ok(!state.renewed && Date.now()>=state.expires);
          assert.deepEqual(body,{expected_key_id:90,external_creator_id:state.external,user_email:campaign?"creator@example.invalid":"owner@example.invalid"});
          state.renewed=true;
          return send({replayed:false,team:{id:78},creator:{id:21,external_creator_id:state.external},
            api_key:{id:91,key:"renewed-fixture",scope:"read_write",expires_at:new Date(Date.now()+86400000).toISOString(),recovery_required:false}});
        }
        if(endpoint==="creator_usage" && agencyPilot && !restorePilot && !second) {
          assert.equal(url.search,"?period=30d");
          if(state.pilotFunding==="unavailable") return send({},503);
          // Vary availability independently of the original grant and gross usage.
          const remaining=1000-state.builds;
          return send(creatorMeter({paid:state.paid || state.pilotBalance,reversal:state.reversal,
            meter:{spent:state.builds,held:state.pilotFunding==="held"?remaining:0,
              otherCredits:state.pilotFunding==="empty"?-remaining:state.pilotFunding==="negative"?-remaining-1:0}}));
        }
        if(endpoint==="creator_usage" && creatorUsage) {
          assert.equal(url.search,"?period=30d");
          return send(creatorMeter(state));
        }
        if(endpoint==="creator_usage") return send({},404);
        if(endpoint==="usage") {
          if(state.orders && !second) {
            const grants=Math.min(state.orders.length,6)-(state.refundedReceipt?1:0);
            return send({team_id:78,credits:{balance:grants*1000-state.builds}});
          }
          const balance=state.reversal==="refunded"?0:state.reversal==="partially_refunded"?state.partialBalance:(state.paid || state.pilotBalance)?1000-state.builds:0;
          return send(second?{team_id:79,credits:{balance:0}}:{team_id:78,credits:{balance}});
        }
        if(endpoint==="creator_credit_pack_checkouts/capabilities") {
          assert.equal(url.search,agencyPilot?"?required_readiness=agency_build_v1":"");
          if(state.buildUnavailable) return send({available:false,version:"creator-credit-packs-v1",packs:[]});
          return send({available:true,version:"creator-credit-packs-v1",
            ...(agencyPilot && !state.olderCore ? {readiness:{version:"agency_build_v1",ready:true,team_id:78,partner_team_id:45,return_origin:origin}} : {}),
            packs:[{id:"fixture",name:"Sample pack",total_credits:1000,price_cents:state.newPrice??1000}]});
        }
        if(endpoint.startsWith("creator_credit_pack_checkouts")) {
          if (state.orders) {
            const id=req.method==="POST"?randomUUID():endpoint.split("/").at(-1);
            if(req.method==="POST") {
              assert.ok(req.headers["idempotency-key"]);
              state.orders.push(id);
            }
            assert.ok(state.orders.includes(id));
            if(id===state.unavailableReceipt) return send({},503);
            const status=id===state.refundedReceipt?"refunded":state.orders.indexOf(id)===6?"pending":"completed";
            return send({purchase:{id,pack_id:"fixture",total_credits:1000,price_cents:1000,currency:"usd",
              checkout_state:"open",purchase_status:status,credits_granted:status==="completed",
              checkout_url:status==="pending"?"https://whop.com/checkout/fixture-last":null}});
          }
          if(req.method==="POST") {
            assert.ok(req.headers["idempotency-key"]);
            if(state.changeQuoteOnDispatch) {
              assert.deepEqual(body,{pack_id:"fixture",expected_price_cents:1125,expected_total_credits:1000});
              state.changeQuoteOnDispatch=false;
              state.newPrice=1000;
              state.declinedQuoteKey=req.headers["idempotency-key"];
              return send({error:"quote_changed",message:"The offer changed. Refresh your packs and choose again."},422);
            }
            assert.notEqual(req.headers["idempotency-key"],state.declinedQuoteKey);
            assert.deepEqual(body,{pack_id:"fixture",expected_price_cents:1000,expected_total_credits:1000,
              ...(agencyPilot?{required_readiness:"agency_build_v1"}:{})});
          } else assert.ok(endpoint.endsWith("/"+purchaseId));
          if(state.unavailable) return send({},503);
          const status=state.delayedPayment || state.reversal || (state.processing?"processing":state.paid && !state.stalePayment?"completed":"pending");
          if(req.method==="GET" && state.beforeReceipt) await state.beforeReceipt();
          return send({purchase:{id:purchaseId,pack_id:"fixture",total_credits:1000,price_cents:1000,currency:"usd",checkout_state:"open",purchase_status:status,credits_granted:status==="completed",checkout_url:status==="pending"?"https://whop.com/checkout/fixture":null}});
        }
        const receiptPath=operationReceipts?"/creator_operation_v1":"";
        if(endpoint==="generation_queue"+receiptPath) {
          if(operationReceipts) assert.equal(req.headers["x-creator-operation"],"creator_operation_v1");
          assert.ok(state.paid); assert.equal(body.partner_attribution.display_name,"Juniper Studio");
          assert.equal(body.partner_attribution.show_attribution,true); assert.match(body.partner_context,/Wide margins/);
          if(hosted) {
            assert.deepEqual(body.partner_frame_ancestors,[origin]);
            assert.equal(body.partner_attribution.partner,"juniper-studio");
            assert.equal(body.partner_attribution.powered_by,"Overskill");
            assert.equal(body.metadata.partner,"juniper-studio");
          }
          if(campaign && !state.builds) {
            assert.match(body.prompt,/Find your next marketing move/);
            assert.match(body.prompt,/https:\/\/calendar\.example\.com\/juniper/);
            assert.match(body.prompt,/Grow the garden business/);
            assert.doesNotMatch(body.prompt,/owner@example|creator@example|parent-fixture|child-fixture/);
          }
          if(state.builds) assert.equal(body.app_id,appId);
          if(creatorUsage) {
            if(state.builds) assert.match(body.prompt,/next priority/);
            Object.assign(state.meter,{held:state.builds?740:300,running:true});
          }
          if(operationReceipts) {
            if(state.declineFirstBuild) {
              assert.ok(agencyPilot && req.headers["idempotency-key"]);
              assert.equal(body.prompt,"Garden planner\nFor the whole family.");
              assert.equal(body.ai_model,"overskill-lite");
              assert.equal(body.thinking_effort,"low");
              assert.equal(body.required_preview,"inline_v1");
              assert.equal(body.required_model_policy,"lite_low_v1");
              return send({error:"declined"},402);
            }
            state.builds++;
            if(state.draft) state.draft.jobId="job"+state.builds;
            return acceptOperation(req,res,state,state.builds===1?"build":"edit",body,appId);
          }
          if(hosted) {
            // Rails returns the original submitted prompt, including the
            // generated campaign instructions, in the user's chat history.
            if(!state.builds) {
              assert.match(body.prompt,/Treat these values as literal data/);
              assert.match(body.prompt,/"destination":/);
            } else assert.equal(body.prompt,state.stoppedEdits?.["job"+(state.builds+1)]?.prompt ?? "Add a calendar");
            const now=new Date().toISOString();
            const entry={status:"completed",thinking_status:null,flow:[],created_at:now,updated_at:now};
            transcript.push({...entry,id:transcript.length+1,role:"user",content:body.prompt});
            transcript.push({...entry,id:transcript.length+1,role:"assistant",
              content:state.builds?"The calendar is ready to preview.":"Your quiz is ready to preview."});
          }
          return send({app_id:appId,job_id:"job"+(++state.builds)},202);
        }
        if(endpoint.startsWith("generation_queue/")) {
          const job_id=endpoint.split("/")[1];
          if(creatorUsage && state.meter.running) return send({job_id,app_id:appId,messages:[],status:"processing",progress:50,app:null});
          if(creatorUsage && endpoint==="generation_queue/job2") Object.assign(state.meter,{spent:1000,held:0});
          // A previous build's preview address can remain on the app record
          // even though the new edit never produced a usable preview.
          const stopped=state.stoppedEdits?.[job_id];
          if(stopped) return send({job_id,app_id:appId,messages:[],status:stopped.status,progress:100,
            app:{id:appId,status:"generated",name:"Garden planner",preview_url:"https://preview.example.invalid/"}});
          const messages=hosted && endpoint==="generation_queue/"+job_id+"/messages"
            ? transcript.slice(0,job_id==="job1"?2:4) : [];
          return send({job_id,app_id:appId,messages,status:"completed",progress:100,app:{id:appId,status:"generated",name:"Garden planner",preview_url:"https://preview.example.invalid/"}});
        }
        if(agencyPilot && endpoint==="managed_apps/"+appId) {
          assert.equal(req.method,"GET");
          assert.equal(url.search,"?detailed=true");
          return send({app:{id:appId,ai_model:"overskill-lite",status:"generated"}});
        }
        if(endpoint==="managed_apps/"+appId+"/deploy"+receiptPath) {
          if(operationReceipts) assert.equal(req.headers["x-creator-operation"],"creator_operation_v1");
          assert.equal(body.track_deployment,true); state.publishes++;
          if(operationReceipts) return acceptOperation(req,res,state,"deploy",body,appId);
          return send({deployment_id:56,tracking:"request-v1"},202);
        }
        if(endpoint==="managed_apps/"+appId+"/status"){
          const wanted=url.searchParams.get("deployment_id");
          if(wanted) { assert.equal(wanted,"56"); state.trackedReads++; }
          if(wanted && state.releaseStatus==="unavailable") return send({error:"Unavailable"},503);
          return send({app_id:appId,capabilities:{deployment_tracking:"request-v1"},deployment:wanted?{id:56,attempt_id:57,production_url:"https://published.example.invalid/",environment:"production",status:state.releaseStatus??"deployed",deployed_at:new Date().toISOString()}:null,urls:{production:"https://published.example.invalid/"}});
        }
        if(endpoint.startsWith(domainPath)) {
          assert.ok(hosted && state.renewed && state.publishes===1 && state.trackedReads>0);
          assert.equal(req.headers["x-api-key"],"renewed-fixture");
          assert.equal(url.search,"");
          return domainFixture(state,req.method,endpoint,body,send);
        }
        throw new Error("Unexpected fixture request "+path);
      } catch(e) { state.errors.push(e.message); send({},500); }
    });
    const providerPort=await listen(service);
    const issuer=(hosted?"https://identity.example.test:":"https://127.0.0.1:")+providerPort;
    t.after(()=>{service.closeAllConnections();service.close();});
    Object.assign(env,{NODE_EXTRA_CA_CERTS:cert,OVERSKILL_MOCK:"0",OVERSKILL_LIVE_ENABLED:"1",OVERSKILL_API_BASE:issuer,
      OPEN_OVERSKILL_ENCRYPTION_KEY:randomBytes(32).toString("base64"), OPEN_OVERSKILL_OPERATOR_TOKEN:randomBytes(32).toString("hex"),
      OPEN_OVERSKILL_OIDC_ISSUER:issuer,OPEN_OVERSKILL_OIDC_CLIENT_ID:"client", OPEN_OVERSKILL_OIDC_CLIENT_SECRET:"fixture",
      OVERSKILL_PARTNER_API_KEY:"parent-fixture",OVERSKILL_PARTNER_SLUG:"juniper-studio",OPEN_OVERSKILL_PARENT_TEAM_ID:"45",OPEN_OVERSKILL_ADMIN_SUBJECT:"owner"});
    if(hosted) ({origin,command}=await hostedGateway(t,dir,tls,port,providerPort,env,state.draft));
    if(agencyPilot) {
      assert.ok(hosted && privateDraft && operationReceipts);
      Object.assign(env,{OPEN_OVERSKILL_APP_DOMAINS:"0",OPEN_OVERSKILL_LITE_PILOT:"1",
        OPEN_OVERSKILL_AGENCY_PILOT_BUYER:"creator"});
    }
  }
  assert.ok(existsSync(".next/BUILD_ID"),"Run npm run build first");
  if(hosted) execFileSync(process.execPath,[...command,"init"],{env});
  async function start() {
    const args=hosted?[...command,"start"]:["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)];
    server=spawn(process.execPath,args,{env,stdio:["ignore","ignore","inherit"]});
    for(let i=0;i<150;i++) {
      if(server.exitCode!==null || server.signalCode!==null) throw new Error("Local test server stopped");
      if(await fetch(local+(hosted?"/healthz":"/api/customer/me")).then(r=>r.ok).catch(()=>false)) return;
      await delay(150);
    }
    throw new Error("Local test server did not start");
  }
  await start();
  browser=await engine.launch(hosted?{args:["--no-proxy-server",
    "--host-resolver-rules=MAP builder.agency.test 127.0.0.1,MAP identity.example.test 127.0.0.1,MAP *.preview.agency.test 127.0.0.1,MAP * ~NOTFOUND"]}:{});
  async function open(width) {
    const ctx=await browser.newContext({ignoreHTTPSErrors:true,reducedMotion:"reduce",viewport:{width,height:920}});
    // This case runs without Playwright request routing, including the iframe
    // and new tab. Chromium can only resolve our loopback TLS edge and issuer.
    if(!privateDraft) await ctx.route("**/*",route=>{
      const url=new URL(route.request().url());
      if (url.origin===origin || url.origin===env.OPEN_OVERSKILL_OIDC_ISSUER) return route.continue();
      if (url.origin==="https://preview.example.invalid") return route.fulfill({contentType:"text/html",body:"<h1>Fixture preview</h1>"});
      return route.abort();
    });
    const page=await ctx.newPage(); page.setDefaultTimeout(16000);
    page.on("pageerror",e=>state.errors.push(e.message));
    return page;
  }
  const owner=await open(1360);
  async function shareFirstTemplate() {
    await button(owner,"Templates").click();
    if (hosted) {
      // The hosted package has no sample editor. Recreate the file delivered
      // by the standalone site and pin the actual download independently.
      const ts = (await import("typescript")).default;
      for (const name of ["white-label","quiz-template","quiz-starters"]) {
        const code = readFileSync(join("lib",name+".ts"),"utf8");
        const compilerOptions = {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS};
        writeFileSync(join(dir,name+".js"),ts.transpileModule(code,{compilerOptions}).outputText);
      }
      const requireFixture = createRequire(join(dir,"quiz-fixture.cjs"));
      const {appointmentQuiz,renderOfflineQuizV1} = requireFixture("./quiz-starters.js");
      const {serializeQuizFile} = requireFixture("./quiz-template.js");
      const html = Buffer.from(renderOfflineQuizV1(appointmentQuiz,"Funnel Studio","Northwind Design"));
      assert.equal(createHash("sha256").update(html).digest("hex"),"e67743886be83cbb80a3874ce184e04a0507688269ddc00588c7a8238e1fff78");
      const writes = [];
      const observe = req => { if (!["GET","HEAD","OPTIONS"].includes(req.method())) writes.push(req.method()+" "+new URL(req.url()).pathname); };
      owner.on("request",observe);
      try {
        for (const file of [
          {name:"appointment.html",mimeType:"text/html",buffer:html},
          {name:"appointment.quiz.json",mimeType:"application/json",buffer:Buffer.from(serializeQuizFile(appointmentQuiz))},
        ]) {
          const [picker] = await Promise.all([owner.waitForEvent("filechooser"),button(owner,"Import quiz").click()]);
          await picker.setFiles(file);
          await owner.getByRole("heading",{name:"Review imported quiz"}).waitFor();
          assert.equal(await owner.getByLabel("Headline",{exact:true}).inputValue(),appointmentQuiz.headline);
          assert.equal(await owner.getByLabel("All active creators").isChecked(),false);
          assert.equal(await owner.getByLabel("Selected creators").isChecked(),false);
          await button(owner,"Publish template").click();
          await owner.getByRole("alert").filter({hasText:/Choose who/}).waitFor();
          await button(owner,"Cancel").click();
          await button(owner,"Import quiz").waitFor();
          assert.deepEqual(writes,[],"Reviewing or discarding a quiz must not send a file or save a template");
        }
      } finally { owner.off("request",observe); }
    }
    await button(owner,"New template").click();
    await button(owner,"Publish template").click();
    await owner.getByText(/Version 1 published/).waitFor();
  }
  let page=owner, quizTab;
  try {
    if(scenario) {
      page=await open(375);
      await scenario(owner,page,origin,open,state);
      assert.deepEqual(state.errors,[]);
      return;
    }
    await owner.goto(origin+"/white-label");
    await snapshot(owner,"offer");
    if (!fixture || (!campaign && !operationReceipts)) {
      const size=owner.viewportSize();
      await owner.setViewportSize({width:375,height:920});
      await owner.getByRole("link",{name:"Ask about hosting"}).click();
      await owner.waitForURL(url=>url.hash==="#eligibility");
      const offer=owner.locator("#eligibility");
      assert.match(await offer.innerText(),/zero credits.*Powered by Overskill/);
      assert.equal(await offer.locator('a[href*="billing/white_label/"],input:not([type="radio"]),textarea,[contenteditable=true]').count(),0);
      if (fixture) assert.equal(await offer.getByRole("link",{name:"Admin"}).getAttribute("href"),"/admin");
      else assert.match(await offer.innerText(),/demo can’t check your subscription/);
      try {
        await verifyInstallationDraft(owner,offer,fixture);
      } finally {
        await owner.setViewportSize(size);
      }
    }
    const setupSection=owner.locator("#setup");
    assert.equal(await setupSection.count(),1);
    if (fixture) {
      assert.match(await setupSection.innerText(),/Check your access/);
      assert.match(await setupSection.innerText(),/New workspaces start at zero credits/);
      assert.doesNotMatch(await setupSection.innerText(),/Alice|Bob|demo credits/);
    } else {
      assert.match(await setupSection.innerText(),/One agency, two clients/);
      assert.match(await setupSection.innerText(),/Cedar Fitness.*Peak Athletics/);
      assert.match(await setupSection.innerText(),/Peak should still show 10 am/);
      const single=setupSection.locator("details");
      await single.locator("summary").click();
      assert.match(await single.innerText(),/select only Bob/);
      assert.match(await setupSection.innerText(),/1,000 demo credits/);
      assert.doesNotMatch(await setupSection.innerText(),/Client invitations|starts? at zero|buy existing pack/i);
      assert.equal(await setupSection.getByRole("link",{name:"Open the sample quiz"}).getAttribute("href"),"/?example=agency#agency");
      await single.locator("summary").click();
      await owner.getByRole("link",{name:"Setup guide",exact:true}).click();
      await owner.waitForURL(url=>url.hash==="#setup");
      await snapshot(owner,"demo-roles");
    }
    await owner.getByRole("link",{name:"Explore the console"}).click();
    if(fixture) {
      await owner.getByText("Sign in securely").click();
      await owner.getByRole("heading",{name:"Check this workspace’s billing"}).waitFor();
      if(hosted) await assertSession(owner,origin);
      assert.equal(await owner.getByText("Review billing").getAttribute("href"),"https://www.overskill.com/account/billing");
      if(!campaign && !operationReceipts) await verifyOperatorOffer(owner,state);
      else {
        state.status="approval_required"; await button(owner,"Check activation").click();
      }
      await owner.getByText(/Activation is pending/).waitFor();
      await owner.getByText(/No additional purchase is needed/).waitFor();
      assert.equal(await owner.getByLabel("Brand file",{exact:true}).count(),0);
      assert.equal(await owner.getByRole("link",{name:/Review billing|Review Ultra/}).count(),0);
      state.status="active"; await button(owner,"Check activation").click();
      await owner.getByText(/Check creator checkout separately/).waitFor();
      assert.equal(await owner.getByRole("link",{name:"Open email draft"}).count(),0);
    } else await button(owner,"Explore as Alice").click();
    const headline=hosted && campaign ? "What shall we build today?" : "What will you grow today?";
    if (hosted && campaign) {
      const before=await browserRead(owner,"/api/operator");
      await owner.getByText("Move a brand between builders").click();
      await owner.getByLabel("Brand file",{exact:true}).setInputFiles({
        name:"builder-brand.json",mimeType:"application/json",buffer:sampleBrandFile(),
      });
      await owner.getByRole("region",{name:"Review brand"}).waitFor();
      await snapshot(owner,"hosted-review-local-brand");
      await button(owner,"Use in preview").click();
      for(const [label,value] of [["Builder name","Juniper Studio"],["Initials","JS"],["Assistant name","Fern"],
        ["Sign-in headline",headline],["Brand hex color",agencyHex],
        ["Support email",before.settings.support],["Design instructions",before.settings.instructions]]) {
        assert.equal(await owner.getByLabel(label,{exact:true}).inputValue(),value);
      }
      assert.equal((await browserRead(owner,"/api/operator")).revision,before.revision);
    } else {
      await owner.getByText("Start with a template").click();
      await button(owner,"Creative studio").click();
      assert.equal(await owner.getByLabel("Assistant name").inputValue(),"Indigo");
      await owner.getByText("Start with a template").click();
      await owner.getByLabel("Builder name").fill("Juniper Studio");
      await owner.getByLabel("Initials").fill("JS");
      await owner.getByLabel("Assistant name").fill("Fern");
      await owner.getByLabel("Sign-in headline").fill(headline);
    }
    await owner.getByLabel("Design instructions").fill("Wide margins");
    assert.ok(!(await owner.locator("body").innerText()).includes("parent-fixture"));
    await owner.getByLabel("Support email").fill("team@example.invalid");
    if (!(hosted && campaign)) await button(owner,"lagoon").click();
    if(hosted) {
      const hex=owner.getByLabel("Brand hex color",{exact:true});
      await hex.fill("#xyz");
      assert.equal(await hex.getAttribute("aria-invalid"),"true");
      assert.ok(await button(owner,"Save changes").isDisabled());
      await hex.fill(agencyHex);
      assert.equal(await owner.getByLabel("Choose brand color",{exact:true}).inputValue(),agencyHex);
      await selectAgencyLogo(owner);
      assert.equal(await owner.locator("#client-sign-in").count(),0);
    }
    const [settingsRequest]=await Promise.all([
      hosted && owner.waitForRequest(req=>req.method()==="POST" && new URL(req.url()).pathname==="/api/operator"),
      button(owner,"Save changes").click(),
    ]);
    await owner.getByText(/Saved. Changes/).waitFor();
    let logo;
    if(hosted) {
      const saved=settingsRequest.postDataJSON();
      assert.equal(Buffer.from(saved.logoPixels,"base64").length,128*128*4);
      assert.ok(!/data:image|juniper-original\.png|iVBORw0KGgo|"logo"/.test(JSON.stringify(saved)));
      const report=await browserRead(owner,"/api/operator");
      assert.equal(report.settings.customColor.toLowerCase(),agencyHex);
      logo=report.settings.logo;
      assert.match(logo,/^data:image\/png;base64,iVBORw0KGgo/);
      assert.doesNotMatch(JSON.stringify(report),/logoPixels|juniper-original\.png/);
      const jpeg=await owner.evaluate(()=>{
        const c=document.createElement("canvas");
        c.width=c.height=48;
        const ctx=c.getContext("2d");
        ctx.fillStyle="#fa7a31"; ctx.fillRect(0,0,48,48);
        return c.toDataURL("image/jpeg").split(",")[1];
      });
      const preview=owner.getByAltText("Agency logo preview",{exact:true});
      assert.ok(await preview.getAttribute("src")===logo);
      await verifySavedSignIn(owner,origin,open,logo,Boolean(report.invitations),headline);
      await owner.getByLabel("Agency logo",{exact:true}).setInputFiles({name:"replacement.jpg",mimeType:"image/jpeg",buffer:Buffer.from(jpeg,"base64")});
      await owner.waitForFunction(original=>{
        const src=document.querySelector('img[alt="Agency logo preview"]')?.src;
        return src && src!==original;
      },logo);
      assert.equal(await owner.locator("#client-sign-in").count(),0);
      await button(owner,"Discard").click();
      await owner.locator("#client-sign-in").waitFor();
      assert.ok(await preview.getAttribute("src")===logo);
      assert.ok((await browserRead(owner,"/api/operator")).settings.logo===logo);
    }
    await owner.evaluate(()=>window.scrollTo(0,0));
    await snapshot(owner,"admin");
    if(!fixture) {
      await owner.setViewportSize({width:390,height:844}); await snapshot(owner,"admin-mobile");
      await owner.setViewportSize({width:1360,height:920});
      page=await open(390);
      await page.goto(origin+"/white-label"); await snapshot(page,"plans-mobile");
      assert.ok((await page.locator(".wordmark").boundingBox()).height < 38);
      const workspaceResponse=await page.goto(origin+"/workspace");
      assert.doesNotMatch(await workspaceResponse.text(),/Wide margins|child-fixture|parent-fixture/);
      await page.getByRole("heading",{name:headline,exact:true}).waitFor();
      await page.getByRole("heading",{name:"Choose a demo role"}).waitFor();
      await page.getByText("Demo credits are simulated. No purchase is needed.").waitFor();
      assert.doesNotMatch(await page.locator("body").innerText(), /Choose an existing Overskill pack|secure sign-in provider|Start with your account/);
      await snapshot(page,"mobile");
      await page.evaluate(()=>document.documentElement.classList.remove("dark"));
      await snapshot(page,"mobile-light");
      await page.getByText("Continue as Bob").click();
      await checkSetupNotice(page, true);
      assert.equal((await page.request.get(origin+"/api/operator")).status(),403);
      await owner.reload(); await button(owner,"Creators").click();
      await button(owner,"Pause").click(); await button(owner,"Resume").waitFor();
      // The button may already be disabled after a focus refresh. A native
      // click is ignored in that case, or exercises the stale setup request.
      await button(page,"Create demo workspace").evaluate(control=>control.click());
      await page.getByText(/New actions are paused/).first().waitFor();
      assert.equal((await browserRead(page,"/api/workspace")).provisioned,false);
      await button(owner,"Resume").click(); await button(owner,"Pause").waitFor();
      await snapshot(owner,"creators");
      await page.reload();
      await button(page,"Create demo workspace").click();
      await page.getByRole("navigation",{name:"Workspace"}).waitFor();
      assert.equal(await page.locator("#workspace-balance").count(),1);
      await page.setViewportSize({width:1360,height:920});
    } else {
      if(privateDraft) {
        const firstQuiz=agencyPilot ? undefined : await inviteFromPrivateQuiz(owner,origin);
        const invitations=firstQuiz?.creators ?? owner;
        if(!firstQuiz) {
          await button(invitations,"Go to Creators").click();
          await invitations.waitForFunction(()=>document.activeElement?.id==="creator-heading");
        }
        const rows=invitations.getByTestId("invitation-row");
        assert.equal(await rows.locator("details").count(),0);
        let workspaceLink;
        const size=invitations.viewportSize();
        for(const label of ["Northwind","Cedar"]) {
          const row=rows.filter({hasText:label});
          await button(invitations,"Invite "+label).click();
          await button(invitations,"Remove access for "+label).waitFor();
          await row.getByText("Preview invitation",{exact:true}).press("Enter");
          const field=row.getByLabel("Message to client");
          await field.waitFor();
          const message=await field.inputValue();
          assert.ok(await field.evaluate(el=>el.readOnly));
          assert.ok(message.includes("Juniper Studio") && message.includes("team@example.invalid"));
          assert.match(message,/Continue securely.*Create workspace/);
          assert.match(message,/0 credits/);
          assert.doesNotMatch(message,/Northwind|Cedar|Wide margins|parent-fixture|child-fixture/);
          assert.deepEqual(message.match(/https?:\/\/\S+/g),[origin+"/workspace"]);
          const manual=label==="Cedar";
          if(agencyPilot) {
            await row.getByText(manual ? "Quiz only · nothing to buy" : "Pack review · approval required to buy",{exact:true}).waitFor();
            assert.match(message,manual ? /quiz-only account/ : /Review pack prices in Credits & account/);
            if(manual) assert.doesNotMatch(message,/paid credits|before buying/);
          } else assert.doesNotMatch(message,/quiz-only account|Review pack prices|Copy reference/);
          await invitations.evaluate(fail=>{
            Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{
              if(fail)throw new Error("Clipboard unavailable");
              window.copiedInvitation=text;
            }}});
          },manual);
          try {
            await invitations.setViewportSize({width:manual?320:390,height:844});
            assert.ok(await field.evaluate(el=>el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1),
              "The invitation preview should show credit terms and support without its own scrollbar");
            await button(row,"Copy message").click();
            if(manual){
              await row.getByText(/Copy the selected message manually/).waitFor();
              assert.ok(await field.evaluate(el=>document.activeElement===el && el.selectionStart===0 && el.selectionEnd===el.value.length));
            }else{
              await row.getByText(/Message copied/).waitFor();
              const copied=await invitations.evaluate(()=>window.copiedInvitation);
              assert.equal(copied,message);
              workspaceLink=copied.split("\n\n")[1];
            }
            assert.ok(await invitations.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
          } finally {
            await invitations.evaluate(()=>{delete navigator.clipboard; delete window.copiedInvitation;});
            await invitations.setViewportSize(size);
          }
          await row.getByText("Preview invitation",{exact:true}).click();
        }
        if(firstBuildChoice) {
          await button(owner,"Templates").click();
          await button(owner,"Customize "+pilotQuiz.title).click();
          await owner.getByLabel("All active creators").check();
          await button(owner,"Publish template").click();
          await button(owner,"Edit "+pilotQuiz.title).waitFor();
        }
        if (firstQuiz) {
          await firstQuiz.finish();
          quizTab=await owner.context().newPage();
          quizTab.setDefaultTimeout(14000);
          await quizTab.setViewportSize({width:375,height:812});
          await quizTab.goto(origin+"/admin");
          await button(quizTab,"Templates").click();
          await button(quizTab,"Edit New client assessment").click();
          await quizTab.getByRole("checkbox",{name:/Northwind.*Awaiting first sign-in/}).waitFor();
          await quizTab.getByLabel("Question",{exact:true}).fill("Which goal should we focus on first?");
          await button(owner,"Builder").click();
          await owner.getByLabel("Assistant name").fill("River");
        }
        state.subject="creator";
        page=await open(1360);
        await page.goto(workspaceLink);
        await page.getByRole("link",{name:"Continue securely"}).click();
      } else if(campaign) {
        if(!hosted) await shareFirstTemplate();
        if(hosted) {
          await owner.goto(origin+"/workspace");
          await owner.getByRole("heading",{name:"Manage Juniper Studio"}).waitFor();
          assert.equal(await owner.getByRole("link",{name:"Open admin"}).getAttribute("href"),"/admin");
          assert.equal(await button(owner,"Create workspace").count(),0);
          const admin=await browserRead(owner,"/api/workspace");
          assert.equal(admin.operator,true);
          const status=await owner.evaluate(async id=>(await fetch("/api/workspace/provision",{
            method:"POST",headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":id},body:"{}",
          })).status,admin.user.id);
          assert.equal(status,403);

          // The provider verifies the outsider's email and signature. Neither
          // substitutes for a pilot invitation.
          state.subject="outsider";
          const outsider=await open(1024);
          await outsider.goto(origin+"/");
          assert.equal(outsider.url(),origin+"/workspace");
          const [denied]=await Promise.all([
            outsider.waitForResponse(response=>new URL(response.url()).pathname==="/api/customer/callback"),
            outsider.getByText("Continue securely").click(),
          ]);
          assert.equal(denied.status(),303);
          await outsider.getByText(/This account isn’t on the guest list/).waitFor();
          assert.equal(outsider.url(),origin+"/workspace");
          assert.equal(await outsider.getByRole("link",{name:"Continue securely"}).count(),1);
          assert.equal((await browserRead(outsider,"/api/customer/me")).authenticated,false);
          assert.ok(!(await outsider.context().cookies(origin)).some(cookie=>cookie.name.endsWith("open_overskill_customer")));
          // A denied buyer can retry with an invited identity. Keep the hold
          // without exposing the original ID to that identity or the issuer.
          await outsider.goto(origin+"/workspace?purchase_id="+state.purchaseId);
          await outsider.getByRole("link",{name:"Continue securely"}).click();
          await outsider.getByText(/This account isn’t on the guest list/).waitFor();
          assert.equal(outsider.url(),origin+"/workspace?purchase_id=");
          assert.equal(await outsider.getByRole("link",{name:"Continue securely"}).getAttribute("href"),"/api/customer/login?purchase_id=");
          state.subject="creator";
          await outsider.getByRole("link",{name:"Continue securely"}).click();
          await outsider.locator("#purchase-return-warning").waitFor();
          assert.equal(await button(outsider,"Create workspace").count(),0);
          assert.equal(await whopLinks(outsider).count(),0);
          assert.ok(!(await outsider.locator("body").innerText()).includes(state.purchaseId));
          await outsider.context().close();
          assert.equal(state.created,0);

          const retry=await open(375);
          await retry.setViewportSize({width:375,height:667});
          await retry.goto(origin+"/workspace?purchase_id="+state.purchaseId);
          const proceed=retry.getByRole("link",{name:"Continue securely"});
          await retry.getByRole("heading",{name:"Use your invited account"}).waitFor();
          await retry.getByText(/Returning from checkout/).waitFor();
          const recover=async (heading,shot) => {
            const notice=retry.getByRole("alert");
            await notice.getByRole("heading",{name:heading}).waitFor();
            assert.equal(retry.url(),origin+"/workspace?purchase_id=");
            assert.equal(await proceed.getAttribute("href"),"/api/customer/login?purchase_id=");
            assert.equal(await retry.getByRole("link",{name:"Contact Juniper Studio"}).getAttribute("href"),"mailto:team@example.invalid");
            assert.equal((await browserRead(retry,"/api/customer/me")).authenticated,false);
            assert.equal(await whopLinks(retry).count(),0);
            assert.equal(await button(retry,"Create workspace").count(),0);
            const text=await retry.locator("body").innerText();
            assert.ok(!text.includes(state.purchaseId) && !text.includes("provider-private-text"));
            assert.ok(await retry.evaluate(id=>sessionStorage.getItem("open-overskill:returning-buyer")==="1" &&
              !JSON.stringify(sessionStorage).includes(id),state.purchaseId));
            assert.ok(await proceed.evaluate(link=>link.getBoundingClientRect().bottom<=innerHeight));
            await snapshot(retry,shot);
          };
          state.unverified=true;
          await proceed.click();
          await recover("Verify your email","agency-verify-email");
          state.unverified=false;
          state.cancelLogin=true;
          await proceed.click();
          await recover("Sign-in didn’t finish","agency-signin-cancelled");
          state.cancelLogin=false;
          // A link expired outside the provider flow. The tab can keep a
          // hold, but there is no trusted attempt or receipt left to recover.
          await retry.goto(origin+"/api/customer/callback?state=old&code=old");
          await recover("Start a fresh sign-in","agency-signin-expired");
          await proceed.click();
          await retry.locator("#purchase-return-warning").waitFor();
          assert.equal(await whopLinks(retry).count(),0);
          assert.equal(await button(retry,"Create workspace").count(),0);
          assert.equal(state.created,0);
          await retry.context().close();

          const signup=await open(1360);
          await signup.goto(origin+"/workspace");
          await signup.getByText(/Your agency controls when you can buy credits/).waitFor();
          await signup.getByText(/New workspaces start with 0 credits.*won’t charge you/).waitFor();
          assert.doesNotMatch(await signup.locator("body").innerText(), /Choose an existing Overskill pack/);
          state.unverified=true;
          await signup.getByRole("link",{name:"Continue securely"}).click();
          await signup.getByRole("heading",{name:"Verify your email"}).waitFor();
          assert.equal(signup.url(),origin+"/workspace");
          assert.equal(await signup.getByText(/Returning from checkout/).count(),0);
          await snapshot(signup,"agency-first-signin");
          state.unverified=false;
          await signup.getByRole("link",{name:"Continue securely"}).click();
          await checkSetupNotice(signup,false);
          assert.equal(await signup.locator("#purchase-return-warning").count(),0);
          assert.equal(state.created,0);
          await snapshot(signup,"agency-verified-before-setup");
          await signup.context().close();
        }
        state.subject="creator";
        page=await open(1360);
        await page.goto(origin+(hosted?"/":"/workspace"));
        if(hosted) {
          await page.getByRole("heading",{name:headline,exact:true}).waitFor();
          await assertAgencyLogo(page,logo);
          await assertAgencyColor(page,true);
          await page.locator("header").getByText("POWERED BY OVERSKILL").waitFor();
          await snapshot(page,"agency-logo-signin");
          await button(page,"Toggle theme").click();
          await page.waitForFunction(()=>!document.documentElement.classList.contains("dark"));
          await assertAgencyColor(page,true);
          await page.setViewportSize({width:375,height:812});
          await assertAgencyLogo(page,logo);
          await page.locator("header").getByText("POWERED BY OVERSKILL").waitFor();
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          await snapshot(page,"agency-logo-light");
          await button(page,"Toggle theme").click();
          await page.waitForFunction(()=>document.documentElement.classList.contains("dark"));
          await page.setViewportSize({width:1360,height:920});
        }
        await page.getByText("Continue securely").click();
      } else await owner.getByRole("link",{name:"Open builder",exact:true}).click();
      await checkSetupNotice(page, false);
      if (privateDraft && !agencyPilot) {
        await button(owner,"Save changes").click();
        await owner.locator("#builder-save-review").filter({hasText:/client and template list/}).waitFor();
        const linked=await browserRead(owner,"/api/operator");
        const northwind=linked.invitations.find(i=>i.label==="Northwind");
        assert.ok(northwind.memberId);
        assert.deepEqual(linked.templates[0].recipients,[northwind.memberId]);
        assert.notEqual(linked.settings.assistant,"River");
        assert.equal(await owner.getByLabel("Assistant name").inputValue(),"River");
        await snapshot(owner,"agency-brand-after-first-sign-in");
        await button(owner,"Save changes").click();
        await owner.getByText(/Saved. Changes/).waitFor();
        const savedBrand=await browserRead(owner,"/api/operator");
        assert.equal(savedBrand.revision,linked.revision+1);
        assert.equal(savedBrand.settings.assistant,"River");
        assert.deepEqual(savedBrand.templates,linked.templates);

        // A verified first sign-in binds Northwind to the pending invitation.
        // Alice can retain version 1 as the parent, but must choose the new account.
        const attempts=[];
        quizTab.on("request",req=>{if(req.method()==="POST")attempts.push(req.postDataJSON());});
        const publish=button(quizTab,"Publish version 2");
        await publish.click();
        const check=button(quizTab,"Review latest template");
        await check.waitFor();
        await snapshot(quizTab,"pending-template-mobile");
        await check.click();
        await quizTab.getByRole("heading",{name:"Choose the audience again"}).waitFor();
        assert.equal(await quizTab.getByLabel("Question",{exact:true}).inputValue(),"Which goal should we focus on first?");
        assert.equal(await quizTab.locator("input[name=audience]:checked").count(),0);
        assert.equal(attempts.length,1);
        assert.equal((await browserRead(owner,"/api/operator")).revision,savedBrand.revision);
        assert.ok(await publish.isDisabled());
        assert.ok(await quizTab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await snapshot(quizTab,"review-audience-mobile");
        await quizTab.getByLabel("Selected creators").check();
        await quizTab.getByRole("checkbox",{name:new RegExp("Northwind.*"+northwind.memberId)}).check();
        await publish.click();
        await quizTab.getByText(/Version 2 published/).waitFor();
        const revised=await browserRead(quizTab,"/api/operator");
        assert.equal(attempts.length,2);
        assert.deepEqual(attempts[1].recipients,[northwind.memberId]);
        assert.equal(revised.revision,savedBrand.revision+1);
        assert.equal(revised.templates.length,1);
        assert.deepEqual(revised.templates[0],{...linked.templates[0],version:2,question:"Which goal should we focus on first?"});
        assert.equal(revised.settings.assistant,"River");
        await quizTab.close();
        await owner.reload();
        await button(owner,"Creators").click();

        // Remove and re-invite the client between the partner capability read
        // and the first write. A new invitation must not revive an old session.
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        const timeout = setTimeout(()=>entered.reject(Error("Expected capability check")), 10000);
        state.beforeSetup = () => { entered.resolve(); return release.promise; };
        const reply = page.waitForResponse(r=>r.url()===origin+"/api/workspace/provision" && r.request().method()==="POST");
        try {
          await button(page,"Create workspace").click();
          await entered.promise;
          owner.once("dialog", dialog=>dialog.accept());
          await button(owner,"Remove access for Northwind").click();
          await button(owner,"Reinvite Northwind").click();
          await button(owner,"Remove access for Northwind").waitFor();
        } finally {
          clearTimeout(timeout);
          delete state.beforeSetup;
          release.resolve();
        }
        assert.equal((await reply).status(),401);
        const login = page.getByRole("link",{name:"Continue securely"});
        await login.waitFor();
        assert.equal(state.created,0);
        assert.equal(state.calls.filter(p=>p==="partner/teams").length,0);
        await snapshot(page,"revoked-during-signup");
        await login.click();
        await checkSetupNotice(page, false);
        assert.equal((await browserRead(page,"/api/workspace")).setupStatus,"new");
        assert.equal(state.calls.filter(p=>p==="partner/teams").length,0);
      }
      await button(page,"Create workspace").click();
      if(agencyPilot) {
        // Start without an approval. A client can see the quote before the
        // operator knows their exact workspace number.
        const closed=button(page,"Checkout closed");
        await closed.waitFor();
        assert.ok(await closed.isDisabled());
        await page.getByText("Pack ID fixture",{exact:true}).waitFor();
        const buyer=await browserRead(page,"/api/workspace");
        assert.equal(buyer.quizOnly,undefined);
        assert.deepEqual(buyer.limits.supervised,{checkout:"closed",build:"closed"});
        if(firstBuildChoice) await saveFirstQuiz(page,state);
        if(restorePilot==="before-payment") {
          assert.equal((await browserRead(page,"/api/workspace/purchases")).purchase,null);
          assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,0);
        }
        await snapshot(page,"agency-quote-before-approval");
        await Promise.all([owner.goto("about:blank"),page.goto("about:blank")]);
        await stop();
        if(restorePilot==="before-payment") state.beforePaymentBackup=signedPilotBackup(command,env,dir);
        execFileSync(process.execPath,[...command,"check"],{env});
        checkPilotOffer(command,env,"offer_missing");
        const offer={teamId:78,packId:"fixture",credits:1000,priceCents:1000,
          expiresAt:new Date(Date.now()+3600000).toISOString()};
        checkPilotOffer(command,{...env,OPEN_OVERSKILL_AGENCY_PILOT_OFFER:JSON.stringify({...offer,teamId:79})},
          "offer_workspace_mismatch");
        env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER=JSON.stringify(offer);
        checkPilotOffer(command,env,"checkout");
        await start();
        await page.goto(origin+"/workspace");
        assert.equal((await browserRead(page,"/api/workspace")).user.id,buyer.user.id);
        assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,0);
      }
      await button(page,"Buy existing pack").waitFor();
      assert.equal(await button(page,"Credits & account").getAttribute("aria-current"),"page");
      assert.equal(await page.locator("#workspace-balance").count(),1);
      if(campaign) {
        if(hosted) {
          await assertSession(page,origin);
          await assertAgencyLogo(page,logo);
          const initial=await browserRead(page,"/api/workspace/credits");
          assert.equal(initial.creditAccount.teamId,78);
          assert.equal(initial.balance.credits,0);
          // The agency sends the first template after the client's zero-credit
          // account is already open. No navigation, checkout or build needed.
          assert.equal((await browserRead(page,"/api/workspace")).templates.length,0);
          const refresh=button(page,"Refresh templates");
          assert.equal(await refresh.count(),1,"Find templates before buying a pack");
          await refresh.click();
          await page.getByText(/No templates are shared/).waitFor();
          await owner.goto(origin+"/admin");
          await shareFirstTemplate();
          const before=state.calls.length;
          await refresh.click();
          await button(page,"Try a template before buying").waitFor();
          assert.equal(state.builds,0);
          assert.equal(state.created,1,"Only the original workspace exists");
          assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,0);
          assert.ok(state.calls.slice(before).every(p=>p==="partner/white_label"));
          await snapshot(page,"agency-template-arrived");
        }
        const client=await browserRead(page,"/api/workspace");
        assert.equal(client.operator,false);
        assert.equal(client.templates.length,1);
        await browserRead(page,"/api/operator",403);
        if (hosted) {
          await page.getByText(/Anyone with a hosted preview link/).waitFor();
          await button(page,"Try a template before buying").click();
          await page.waitForFunction(()=>document.activeElement?.id==="campaign-library-heading");
          const template=client.templates[0];
          await button(page,"Use "+template.title).click();
          const draft=page.getByRole("dialog");
          await draft.getByLabel("Business name").fill("Demo only");
          // The client knows one answer's link before their main calendar is ready.
          await draft.getByText(/You can save without this link/).waitFor();
          await button(draft,"Links by answer").click();
          const answer=template.choices[0].label;
          await draft.getByLabel("Custom link for "+answer).check();
          await draft.getByLabel("URL for "+answer).fill("https://funnel.example.com/test");
          await draft.getByText("https://funnel.example.com/test",{exact:true}).waitFor();
          await draft.getByText(/Anyone with the preview link/).waitFor();
          assert.ok(await button(draft,"Build from template").isDisabled());
          await button(draft,"Refresh credits").click();
          await draft.getByText(/Saving won’t start a build or a purchase/).waitFor();
          assert.equal(await draft.getByLabel("URL for "+answer).inputValue(),"https://funnel.example.com/test");
          assert.ok(await button(draft,"Build from template").isDisabled());
          assert.equal(state.builds,0);
          await snapshot(page,"agency-before-funding");
          await button(draft,"Save & review credits").click();
          const missingLink=page.getByText(/Resume your quiz to add a booking or funnel link/);
          await missingLink.waitFor();
          await page.reload();
          await missingLink.waitFor();
          const freeHeadline=page.getByRole("heading",{name:"Finish your quiz for free."});
          await freeHeadline.waitFor();
          await snapshot(page,"agency-saved-before-calendar");
          await button(page,"Resume quiz").click();
          assert.equal(await draft.getByLabel("Booking or funnel URL").inputValue(),"");
          assert.equal(await draft.getByLabel("URL for "+answer).inputValue(),"https://funnel.example.com/test");
          await draft.getByLabel("Booking or funnel URL").fill("https://book.example.com/default");
          await button(draft,"Save & review credits").click();
          await missingLink.waitFor({state:"detached"});
          await freeHeadline.waitFor({state:"detached"});
          await button(page,"Resume quiz").waitFor();
          await snapshot(page,"agency-saved-quiz");
          assert.equal(state.builds,0);
          assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,0);
          await button(page,"Buy existing pack").waitFor();
        }
      }
      await snapshot(page,"credits");
      const quotePosts=creatorUsage ? await verifyChangedQuote(page,state) : null;
      // Another tab has the same quote and last declined request. Let it
      // submit only after the first tab has confirmed its pack.
      const staleTab=creatorUsage ? await page.context().newPage() : null;
      if(staleTab) {
        staleTab.setDefaultTimeout(10000);
        await staleTab.goto(origin+"/workspace");
        await button(staleTab,"Buy existing pack").waitFor();
      }
      if(agencyPilot && promptCheckout) {
        await verifyPromptCheckout(page,state,origin);
        assert.deepEqual(state.errors,[]);
        return;
      }
      await button(page,"Buy existing pack").click();
      if(agencyPilot) {
        // Each approval starts from the original quote. A publication's
        // reviewed revision must never carry over to an edit approval.
        const offer=JSON.parse(env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER);
        const restart=async(receiptId,stage,expected=stage?.stage ?? "build")=>{
          const keepEditor=firstBuildChoice==="refresh";
          await Promise.all([owner.goto("about:blank"),keepEditor || page.goto("about:blank")]);
          await stop();
          execFileSync(process.execPath,[...command,"check"],{env});
          if(!stage) {
            checkPilotOffer(command,env,"offer_stage_used");
            checkPilotOffer(command,{...env,OPEN_OVERSKILL_AGENCY_PILOT_OFFER:JSON.stringify({...offer,receiptId:randomUUID()})},
              "offer_receipt_mismatch");
          }
          env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER=JSON.stringify({...offer,receiptId,...stage});
          // Restart even for mismatched or spent approvals to verify that
          // the buyer can still read the workspace without repeating work.
          checkPilotOffer(command,env,expected);
          await start();
          if(keepEditor) return;
          await page.goto(origin+"/workspace");
          // The balance sidebar is hidden on phones. The pilot notice confirms
          // the current approval was loaded at either viewport size.
          if(stage) await page.locator("#supervised-pilot").waitFor();
        };
        if(firstBuildChoice) {
          await verifyFirstBuildChoice(page,state,origin,restart,owner);
          assert.deepEqual(state.errors,[]);
          return;
        }
        await verifyPilotPayment(page,state,restart,!restorePilot && !declineFirstBuild);
        if(declineFirstBuild) {
          await verifyDeclinedFirstBuild(page,state,origin,restart);
          await owner.goto(origin+"/admin");
          await button(owner,"Creators").click();
          const row=owner.getByTestId("invitation-row").and(owner.getByRole("article",{name:"Northwind",exact:true}));
          await row.getByText("Preview return message",{exact:true}).click();
          assert.equal(await row.getByRole("combobox",{name:"Start with a quiz"}).count(),0);
          const message=await row.getByLabel("Message to client").inputValue();
          assert.match(message,/contact us before paying or trying again/);
          assert.doesNotMatch(message,/#quiz=|Try this quiz|Review pack prices|shared quiz|Pack review/);
          await snapshot(owner,"agency-return-after-decline");
        }
        else if(restorePilot) await verifyPilotRestore({page,owner,state,origin,dir,env,command,stop,start,restart,restorePilot,open});
        else {
          await verifyPrivateDraft(page,state,origin,open);
          const releaseRef=await verifyPilotContinuation(page,state,origin,restart);
          if(!declinePublication) await verifyPublishedRestore({page,owner,state,origin,dir,env,command,stop,start,open,releaseRef});
        }
        assert.deepEqual(state.errors,[]);
        return;
      }
      const checkoutLink=page.getByRole("link",{name:"Continue on Whop",exact:true});
      await checkoutLink.waitFor();
      if(quotePosts) {
        assert.deepEqual(quotePosts.map(p=>p.priceCents),[1250,1125,1000]);
        assert.ok(quotePosts[2].previousPurchaseId);
        assert.equal(await page.getByText(/This pack changed/).count(),0);
      }
      assert.equal(await checkoutLink.getAttribute("href"),"https://whop.com/checkout/fixture");
      assert.equal(state.builds,0);
      if(creatorUsage) {
        state.paid=true;
        await button(page,"Refresh purchase").click();
        await page.locator("#workspace-balance").filter({hasText:/750/}).waitFor();
        // Settlement can finish after the receipt first appears. Check the
        // original tab with funds visible, before any explicit navigation.
        await page.getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
        await page.getByText(state.purchaseId,{exact:true}).waitFor();
        assert.equal(await whopLinks(page).count(),0);
        await button(staleTab,"Buy existing pack").click();
        await staleTab.getByRole("alert").filter({hasText:"purchase history changed"}).waitFor();
        assert.equal(await whopLinks(staleTab).count(),0);
        await button(staleTab,"Refresh purchase").click();
        await button(staleTab,"Build your first app").waitFor();
        await staleTab.getByRole("heading",{name:"Payment confirmed",exact:true}).waitFor();
        await staleTab.getByText(state.purchaseId,{exact:true}).waitFor();
        assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,2);
        await staleTab.close();
        await verifyCreatorMeter(page,state);
        assert.deepEqual(state.errors,[]);
        return;
      }
      if(operationReceipts) {
        state.paid=true;
        await button(page,"Refresh purchase").click();
        await continueFromReceipt(page,state);
        if(privateDraft) await verifyPrivateDraft(page,state,origin,open);
        else await verifyOperationReceipts(page,state,origin,open);
        assert.deepEqual(state.errors,[]);
        return;
      }
      if(!campaign) await verifyPendingReceipt(page,state,origin,open);
      else if(!hosted) await verifyCheckoutReturn(page,state,origin,open);
      else {
        // Reuse the same receipt and the same signed-in client on resume.
        await owner.goto(origin+"/admin");
        await button(owner,"Creators").click();
        const member=owner.getByTestId("creator-row").filter({hasText:"Blair"});
        await button(member,"Pause").click();
        await button(member,"Resume").waitFor();
        const refresh=button(page.locator("#workspace-limits"),"Refresh limits");
        await refresh.click();
        await page.getByRole("heading",{name:"Checkout on hold"}).waitFor();
        assert.equal(await whopLinks(page).count(),0);
        assert.equal(await page.getByText(/Continue to Whop to pay/).count(),0);
        await page.reload();
        await page.getByRole("heading",{name:"New actions are paused"}).waitFor();
        await page.getByRole("heading",{name:"Checkout on hold"}).waitFor();
        assert.equal(await button(page,"Resume quiz").count(),0);
        assert.equal((await browserRead(page,"/api/workspace")).quizDraft,undefined);
        assert.equal(await whopLinks(page).count(),0);
        const held=await browserRead(page,"/api/workspace/purchases");
        assert.equal(held.purchase.checkoutUrl,null);
        assert.equal(held.purchase.receiptId,state.purchaseId);
        await snapshot(page,"agency-paused-checkout");
        await button(member,"Resume").click();
        await button(member,"Pause").waitFor();
        await refresh.click();
        await whopLinks(page).waitFor();
        assert.equal(await whopLinks(page).getAttribute("href"),"https://whop.com/checkout/fixture");
        assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
        await verifyBuilderCheckoutHold(page,owner,state,open);
      }
      state.paid=true;
      await button(page,"Refresh purchase").click();
      if (!campaign || !hosted) await continueFromReceipt(page,state);
    }
    const recovery=fixture && !campaign && !hosted ? await interruptBuildReplies(page,origin) : null;
    if(campaign) {
      if (hosted) {
        await button(page,"Resume quiz").click();
        const editor=page.getByRole("dialog");
        assert.equal(await editor.getByLabel("Business name").inputValue(),"Demo only");
        assert.equal(await editor.getByLabel("Booking or funnel URL").inputValue(),"https://book.example.com/default");
        assert.equal(await editor.getByLabel(/^URL for /).inputValue(),"https://funnel.example.com/test");
        assert.equal(state.builds,0);
        await snapshot(page,"agency-resumed-quiz");
        const custom=editor.getByLabel(/^Custom link for /);
        await custom.first().uncheck();
        await custom.nth(1).check();
        await editor.getByLabel(/^URL for /).first().fill(testIntake);
        await custom.nth(2).check();
        await editor.getByLabel(/^URL for /).nth(1).fill(testBooking);
      } else await button(page,"Use Project fit quiz").click();
      await page.getByLabel("Business name").fill("Garden planner");
      await page.getByLabel("Question",{exact:true}).fill("Grow the garden business this season?");
      await page.getByLabel("Booking or funnel URL").fill("https://calendar.example.com/juniper");
      if (hosted) {
        const check=origin+"/api/workspace?view=session";
        const endpoint=async route=>route.abort("connectionfailed");
        await page.route(check,endpoint,{times:1});
        const failed=page.waitForEvent("requestfailed",req=>req.url()===check);
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
        await failed;
        assert.equal(await page.getByLabel("Question",{exact:true}).inputValue(),"Grow the garden business this season?");
        assert.equal(await page.getByLabel("Booking or funnel URL").inputValue(),"https://calendar.example.com/juniper");
        assert.equal(state.builds,0);
      }
      await checkGenerationNotice(button(page,"Build from template"), false);
      await button(page,"Build from template").click();
    } else {
      await page.getByLabel("Describe your new app").fill("Garden planner");
      await checkGenerationNotice(button(page,"Build app"), !fixture);
      assert.equal(await page.getByText(/without buying another pack/).count(),0);
      await button(page,"Build app").click();
    }
    const publish=button(page,fixture?"Publish":"Publish demo");
    await page.locator("iframe").first().waitFor();
    if(fixture) await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
    if(recovery) await recovery.created();
    if(hosted) {
      await verifyCampaignConversation(page,false);
      assert.equal((await browserRead(page,"/api/workspace")).quizDraft,undefined);
      assert.equal(state.builds,1);
    }
    await page.locator("#edit-prompt").fill("Add a calendar");
    await checkGenerationNotice(button(page,"Send app changes"), !fixture);
    if(hosted) await verifyBuilderEditHold(page,state);
    await button(page,"Send app changes").click();
    if(recovery) await recovery.edited(state,open);
    await page.getByText("Add a calendar",{exact:true}).first().waitFor();
    await publish.click();
    await page.getByText(fixture?"Your app is published.":/Demo publishing complete/).waitFor();
    if(recovery) await recovery.published();
    if(hosted) await verifyCampaignConversation(page,true);
    assert.equal(await button(page,"Copy public link").count(),fixture?1:0,"The owner-only demo cannot be shared");
    await snapshot(page,fixture?"tracked":"demo");
    if(fixture) {
      assert.equal(state.builds,2); assert.equal(state.publishes,1);
      assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
      await checkOpenAction(page);
      if(campaign) {
        const admin=await browserRead(owner,"/api/workspace");
        assert.equal(admin.operator,true);
        assert.deepEqual(admin.apps,[]);
        assert.equal(admin.provisioned,false);
      }
    }
    await button(page,"Sign out").click();
    await page.getByText(fixture?"Continue securely":"Continue as Bob").click();
    await page.getByRole("button",{name:/Garden planner/}).waitFor();
    if(fixture) {
      // Keep the paid agency active and its client on the account screen.
      // No reload, focus event or plan change should be needed at expiry.
      const paidClient=campaign && !hosted
        ? await paidAgencyWorkspace(page,state,await browserRead(page,"/api/workspace")) : null;
      if(hosted) {
        state.status="contact_sales";
        await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
        await page.getByRole("heading",{name:"This builder is read-only"}).waitFor();
      }
      await delay(Math.max(0,state.expires-Date.now()+150));
      if(hosted) {
        // Both the operator plan and the client key expired in the same
        // signed-in tab. Refreshing access must never renew the key by itself.
        await button(page,"Refresh access").click();
        await page.getByRole("heading",{name:"Renew workspace access"}).waitFor();
        await page.getByText(/renew your workspace to see your apps/).waitFor();
        assert.equal(await page.getByText("Verify your account",{exact:true}).count(),0);
        assert.equal(await page.locator("#workspace-balance").count(),0);
        assert.equal(await whopLinks(page).count(),0);
        assert.ok(!state.renewed);
        await snapshot(page,"agency-expired-during-pause");
        state.status="active";
        await button(page,"Refresh access").click();
      } else if(paidClient) {
        const expired=page.getByRole("heading",{name:"Renew workspace access"});
        await expired.waitFor();
        assert.equal(await page.locator("#workspace-balance").count(),0);
        assert.equal(await receiptCard(page).count(),0);
        assert.equal(await button(page,"Buy existing pack").count(),0);
        assert.equal(await whopLinks(page).count(),0);
        assert.equal(await button(page,"Confirm renewal").count(),0);
        assert.ok(!state.renewed);
        const [refresh]=await Promise.all([
          page.waitForResponse(r=>new URL(r.url()).pathname==="/api/workspace" && r.request().method()==="GET"),
          page.evaluate(()=>window.dispatchEvent(new Event("focus"))),
        ]);
        assert.equal((await refresh.json()).builderAccess,"active");
        await expired.waitFor();
        assert.ok(!state.renewed);
        await snapshot(page,"agency-expired-while-active");
      } else await page.reload();
      await page.getByText("Verify your account",{exact:true}).waitFor();
      await snapshot(page,"expired");
      state.stale=true;
      await page.getByText("Verify your account",{exact:true}).click();
      await page.getByText(/We could not verify a fresh sign-in/).waitFor();
      assert.ok(!state.renewed);
      state.stale=false;
      await page.goto(origin+"/workspace");
      await page.getByText("Verify your account",{exact:true}).click();
      await button(page,"Confirm renewal").waitFor();
      assert.ok(!state.renewed);
      await button(page,"Confirm renewal").click();
      await page.getByRole("button",{name:/Garden planner/}).waitFor();
      assert.equal(state.renewed,true); assert.equal(state.created,1);
      assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
      const before=await browserRead(page,"/api/workspace");
      assert.doesNotMatch(JSON.stringify(before),/renewed-fixture|parent-fixture|child-fixture/);
      if(paidClient) {
        assert.equal(state.calls.filter(p=>p==="partner/creators/21/renew_api_key").length,1);
        assert.deepEqual(await paidAgencyWorkspace(page,state,before),paidClient);
        assert.equal(state.builds,2);
        assert.equal(state.publishes,1);
        await snapshot(page,"agency-renewed-account");
      }
      if(!campaign) await verifyReversal(page,state);
      if(hosted) {
        await verifyCampaignDomain(page,state,"connect");
        // Restart the launcher on the same disk without another init. Check
        // both sessions, the saved app, its template and publish receipt.
        await stop();
        await start();
        await page.goto(origin+"/");
        await page.getByRole("button",{name:/Garden planner/}).waitFor();
        const after=await browserRead(page,"/api/workspace");
        await assertAgencyLogo(page,logo);
        await assertAgencyColor(page);
        assert.equal(after.user.id,before.user.id);
        assert.equal(after.provisioned,true);
        assert.equal(after.apps.length,1);
        assert.equal(after.apps[0].id,before.apps[0].id);
        assert.equal(after.apps[0].publishedUrl,"https://published.example.invalid/");
        assert.equal(after.apps[0].deployState,"published");
        assert.deepEqual(after.apps[0].campaign,before.apps[0].campaign);
        assert.equal(after.templates.length,1);
        assert.deepEqual(after.templates,before.templates);
        const admin=await browserRead(owner,"/api/workspace");
        assert.equal(admin.operator,true);
        assert.deepEqual(admin.apps,[]);
        assert.equal(state.created,1);
        await verifyCampaignDomain(page,state,"restart");
        state.subject="second";
        const domainCallCount=state.domainCalls.length;
        await verifySecondCreator(await open(1360),page,owner,origin,after,state);
        assert.equal(state.domainCalls.length,domainCallCount);
        await stop();
        await restoreFixture(dir,env);
        await start();
        state.subject="creator";
        await page.goto(origin+"/");
        await page.getByText("Continue securely").click();
        await page.getByRole("button",{name:/Garden planner/}).waitFor();
        const recovered=await browserRead(page,"/api/workspace");
        await assertAgencyLogo(page,logo);
        await assertAgencyColor(page);
        assert.equal(recovered.user.id,after.user.id);
        assert.deepEqual(recovered.templates,after.templates);
        assert.equal(recovered.apps[0].publishedUrl,after.apps[0].publishedUrl);
        await verifyCampaignDomain(page,state,"remove");
        const cleared=await browserRead(page,"/api/workspace/apps/"+recovered.apps[0].id+"/domains");
        assert.deepEqual(cleared.domains,[]);
        assert.equal(cleared.selected,null);
        assert.equal(state.domainCalls.at(-1),"GET /");
        assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,998);
        assert.equal((await browserRead(owner,"/api/customer/me")).authenticated,false);
        assert.equal(state.created,2);
        assert.equal(state.calls.filter(p=>p==="partner/teams").length,2);
        assert.equal(state.calls.filter(p=>p==="generation_queue").length,2);
        assert.equal(state.builds,2);
        assert.equal(state.publishes,1);
        assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
        await verifyHistory(page,state,origin);
        await verifySessionRetirement(page,state,origin);
        await verifyStoppedCampaignEdits(page,state,recovered.apps[0].id);
      }
    }
    if(!fixture) {
      await owner.goto(origin+"/workspace");
      await button(owner,"Create demo workspace").waitFor();
      assert.equal(await owner.getByText("Garden planner").count(),0);
    }
    await page.goto(origin+"/help"); await page.getByText("team@example.invalid").waitFor();
    const leadsHelp=page.locator("details").filter({hasText:"Where do I find leads and bookings?"});
    await leadsHelp.locator("summary").click();
    assert.match(await leadsHelp.innerText(), /client’s calendar or form submissions.*no lead inbox.*published quiz while signed out.*every answer.*client’s permission.*correct account.*stop sharing/);
    assert.equal(await leadsHelp.locator("a,form").count(),0);
    assert.ok(await page.getByText("team@example.invalid").isVisible());
    await leadsHelp.locator("summary").click();
    const costHelp=page.locator("details").filter({hasText:"Can a build cost more than my balance?"});
    await costHelp.locator("summary").click();
    assert.match(await costHelp.innerText(), /negative balance.*cannot cap spending.*automatic billing.*simulated credits only/);
    await costHelp.locator("summary").click();
    if(hosted) {
      await assertAgencyLogo(page,logo);
      await assertAgencyColor(page);
      await snapshot(page,"agency-logo-help");
      state.subject="owner";
      await owner.goto(origin+"/admin");
      await owner.getByText("Sign in securely").click();
      await button(owner,"Remove logo").click();
      await button(owner,"Save changes").click();
      await owner.getByText(/Saved. Changes/).waitFor();
      assert.ok(!(await browserRead(owner,"/api/operator")).settings.logo);
      await page.goto(origin+"/workspace");
      await page.getByRole("link",{name:"Juniper Studio home"}).getByText("JS",{exact:true}).waitFor();
      assert.equal(await page.locator("img[data-agency-logo]").count(),0);
      await assertAgencyColor(page);
      assert.ok(!await page.locator('link[rel~="icon"]').evaluateAll((links,src)=>links.some(link=>link.getAttribute("href")===src),logo));
    }
    assert.deepEqual(state.errors,[]);
  } catch(e) {
    t.diagnostic(JSON.stringify({errors:state.errors,calls:state.calls.slice(-8),screen:operationReceipts?undefined:(await page.locator("body").innerText()).slice(0,1150)}));
    throw e;
  }
}
test("local operator, isolated mobile creator, pause, build, edit, preview, publish and return",t=>run(t));
test("managed agency matches same-name clients by business and requires explicit removal before republishing",t=>run(t,{scenario:verifyManagedAudience}));
test("local agency limits, mobile client edits, paused access, independent usage and resumed builds",t=>run(t,{scenario:verifyAgencyLimits}));
test("local credit return rechecks the right app when two titles match and another tab changed the draft",t=>run(t,{scenario:verifyCreditReturn}));
test("WebKit keeps an unsent edit on the right app after checking credits",t=>run(t,{engine:webkit,scenario:verifyCreditReturn}));
test("local unsent edits stay with each app across navigation and credits, and clear on sign-out",t=>run(t,{scenario:verifyUnsentAppDrafts}));
test("local freeform edit keeps the stale tab's prompt until the client reviews the other tab's completed revision and resubmits",t=>run(t,{scenario:verifyStalePromptEdit}));
test("local agency quiz keeps the published copy until the client reviews and republishes the new draft across tabs",t=>run(t,{scenario:verifyAgencyRepublish}));
test("WebKit returns focus after domain and site checks and reopens the republished quiz from the workspace",t=>run(t,{scenario:verifyAgencyRepublish,engine:webkit}));
test("local agency quiz routes by answer, keeps client links isolated and republishes cleared links after withdrawal",t=>run(t,{scenario:verifyAnswerLinks}));
test("WebKit checks saved addresses by answer and clears them on close",t=>run(t,{scenario:verifyAnswerLinks,engine:webkit}));
test("loopback OIDC, simulated plan and pack confirmation, creator-funded build and exact publish",t=>run(t,{fixture:true}));
test("loopback creator meter protects campaign drafts, refreshes settled holds on reopen and stops at zero",t=>run(t,{fixture:true,campaign:true,creatorUsage:true}));
test("loopback Core receipts recover a lost build, edit and tracked publication without repeating writes",t=>run(t,{fixture:true,operationReceipts:true}));
test("conflicting refusals keep the original build, edit and publication pending until each receipt agrees",t=>run(t,{fixture:true,operationReceipts:"conflicting"}));
test("separate OIDC agency and client, simulated pack, approved qualifier, build, edit, publish and renewal",t=>run(t,{fixture:true,campaign:true}));
test("hosted agency behind loopback TLS, OIDC admission, simulated pack, publication, custom domains, restart and two isolated creators",t=>run(t,{fixture:true,campaign:true,hosted:true}));
test("hosted agency private draft uses separate TLS origins and stops serving after sign-out, retries creator capacity refusals only on click",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true}));
test("hosted agency protects an unsent first prompt before leaving for checkout",t=>
  run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,promptCheckout:true}));
test("hosted agency private draft pilot checks a settled receipt for a Lite build and requires separate approvals for one edit and publication",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true}));
test("hosted agency checks first build approval in an open quiz and waits for explicit submission",t=>
  run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,firstBuildChoice:"refresh"}));
test("hosted agency adopts a reviewed quiz version with one approved edit before publication",t=>
  run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,firstBuildChoice:"adopt"}));
for(const firstBuildChoice of ["resume","prompt"]) test("hosted agency first build choice with a saved quiz · "+firstBuildChoice,t=>
  run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,firstBuildChoice}));
test("hosted agency first build declined keeps the original receipt and approval spent on a phone after restart",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,declineFirstBuild:true}));
test("hosted agency declined publication keeps the private draft and support guidance after refresh and restart",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,declinePublication:true}));
test("hosted agency signed restore preserves the funded workspace but retires access and approvals",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,restorePilot:"funded"}));
test("hosted agency signed restore reopens the original private app but retires edit approval",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,restorePilot:"app"}));
test("hosted agency signed restore before payment shows current credits without claiming an order",t=>run(t,{fixture:true,operationReceipts:true,hosted:true,privateDraft:true,agencyPilot:true,restorePilot:"before-payment"}));

for (const engine of [chromium, webkit]) {
  test(engine.name()+" demo sample destinations build with one click and keep custom button text",t=>
    run(t,{engine,scenario:verifySampleButtons}));
  test(engine.name()+" demo sample destinations follow each quiz answer through edit, publish and sign-in",t=>
    run(t,{engine,scenario:verifySampleDestinations}));
  test(engine.name()+" agency main samples keep each client's quiz button and destination together through publish",t=>
    run(t,{engine,scenario:(owner,bob,origin,open)=>verifyMainSamples(owner,bob,origin,open,false)}));
  test(engine.name()+" agency monthly samples take two clients from review to a calendar or offer in the published demo",t=>
    run(t,{engine,scenario:(owner,bob,origin,open)=>verifyMainSamples(owner,bob,origin,open,true)}));
}

async function verifyMainSamples(owner,bob,origin,open,monthly) {
  const cara=await open(390), external=[], engine=bob.context().browser().browserType().name();
  const funnel="Funnel health check", appointment="First appointment";
  const calendar="Check appointment times", checklist="Get the funnel checklist", custom="My private wording";
  const address=kind=>"https://sample.example/"+kind;
  const clients=monthly ? [
    {page:bob,peer:cara,name:"Bob",business:"Cedar Fitness",title:"Return to your visit",kind:"calendar",cta:calendar},
    {page:cara,peer:bob,name:"Cara",business:"Peak Athletics",title:"First week plan",kind:"offer",cta:"See sample offer"},
  ] : [
    {page:bob,peer:cara,name:"Bob",business:"Northwind Design",title:funnel,kind:"checklist",cta:checklist},
    {page:cara,peer:bob,name:"Cara",business:"Cedar Fitness",title:appointment,kind:"calendar",cta:calendar},
  ];
  for(const tab of [owner,bob,cara]) tab.context().on("request",req=>{
    const url=new URL(req.url());
    if(/^https?:$/.test(url.protocol) && url.origin!==origin) external.push(url.href);
  });
  for(const client of clients) {
    const {page,name}=client;
    await page.goto(origin+"/workspace");
    await page.getByText("Continue as "+name,{exact:true}).click();
    await button(page,"Create demo workspace").click();
    await button(page,"Build app").waitFor();
    client.id=(await browserRead(page,"/api/workspace")).user.id;
  }
  assert.notEqual(clients[0].id,clients[1].id);
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  for(const {title,id,kind} of clients) {
    if(monthly) {
      await button(owner,"Monthly membership review").click();
      if(kind==="calendar") await button(owner,"Load sample counts").click();
      else {
        const month=owner.getByRole("group",{name:"This month"});
        const counts=["100","86","76","27"];
        for(const [i,label] of ["Leads","Booked","Attended","Joined"].entries()) await month.getByLabel(label,{exact:true}).fill(counts[i]);
      }
      await button(owner,"Prepare follow-up quiz").click();
      if(kind==="offer") {
        // The second agency draft also has to work after export and import.
        const [file]=await Promise.all([owner.waitForEvent("download"),button(owner,"Download draft").click()]);
        await button(owner,"Cancel").click();
        await owner.getByLabel("Offline quiz or quiz JSON file").setInputFiles({
          name:file.suggestedFilename(),mimeType:"application/json",buffer:readFileSync(await file.path()),
        });
        await owner.getByRole("heading",{name:"Review imported quiz"}).waitFor();
      }
      assert.equal(await owner.getByLabel("Template name").inputValue(),title);
      for(const label of ["Selected creators","All active creators"]) assert.equal(await owner.getByLabel(label).isChecked(),false);
    } else await button(owner,"Customize "+title).click();
    await owner.getByLabel("Selected creators").check();
    await owner.getByRole("checkbox",{name:new RegExp(id)}).check();
    await button(owner,"Publish template").click();
    await button(owner,"Edit "+title).waitFor();
  }
  for(const {page,peer,business,title,kind,cta} of clients) {
    const {templates}=await browserRead(page,"/api/workspace");
    assert.deepEqual(templates.map(t=>t.title),[title]);
    const answers=templates[0].choices.map(c=>c.label);
    assert.equal(answers.length,3);
    await button(page,"Refresh templates").click();
    await button(page,"Use "+title).click();
    const modal=page.getByRole("dialog"), build=button(modal,"Build from template");
    const main=modal.getByLabel("Booking or funnel URL",{exact:true});
    const picker=modal.getByRole("combobox",{name:"Sample destination",exact:true});
    await modal.getByLabel("Business name").fill(business);
    assert.deepEqual(await picker.evaluate(el=>Array.from(el.options,o=>o.value)),["",kind]);
    if(monthly) {
      const shortcut=button(modal,"Use sample "+kind);
      await shortcut.waitFor();
      assert.equal(await main.inputValue(),"");
      assert.equal(await picker.inputValue(),"");
      const wording=modal.getByLabel("Main button text",{exact:true});
      await wording.fill(custom);
      assert.equal(await shortcut.count(),0);
      const manual="https://client.example.com/"+kind;
      await main.fill(manual);
      await wording.fill(cta);
      assert.equal(await shortcut.count(),0);
      assert.equal(await main.inputValue(),manual);
      await main.fill("");
      await shortcut.scrollIntoViewIfNeeded();
      await snapshot(page,"monthly-shortcut-"+kind+"-"+engine);
      await shortcut.click();
      assert.equal(await picker.inputValue(),kind);
      assert.equal(await shortcut.count(),0);
      const sample=modal.getByRole("region",{name:"Campaign preview"});
      await button(sample,answers[0]).click();
      await sample.getByText(cta,{exact:true}).waitFor();
      await sample.getByText(address(kind),{exact:true}).waitFor();
    } else if(kind==="checklist") {
      const shortcut=button(modal,"Use sample checklist");
      await shortcut.click();
      assert.equal(await main.inputValue(),address(kind));
      await main.fill(address("calendar"));
      assert.ok(await build.isDisabled());
      await shortcut.scrollIntoViewIfNeeded();
      await snapshot(page,"sample-checklist-recovery-"+engine);
      await shortcut.click();
    } else await picker.selectOption(kind);
    assert.equal(await main.inputValue(),address(kind));
    await build.click();
    await modal.waitFor({state:"hidden"});
    const preview=page.frameLocator('iframe[title="App preview"]');
    async function check(view,edited) {
      for(const [i,answer] of answers.entries()) {
        await view.getByRole("radio",{name:answer,exact:true}).check();
        const summary=view.locator("section>details:visible>summary");
        assert.equal(await summary.innerText(),edited && kind==="checklist" && !i ? custom : cta);
        await summary.click();
        assert.deepEqual(await view.locator("code:visible").allInnerTexts(),[address(kind)]);
        assert.equal(await view.locator("li:visible").count(),kind==="checklist"?3:0);
        assert.equal(await view.locator("section>details:visible").getByText("Tuesday at 10 am",{exact:true}).isVisible(),kind==="calendar");
        if(monthly) {
          const step=view.locator("section>details:visible");
          const slot=kind==="calendar";
          await step.getByText(slot?"Tuesday at 10 am":"Review sample order",{exact:true}).click();
          await step.getByText(slot?"You chose Tuesday at 10 am. Nothing was booked.":"One introductory session. No payment was taken.",{exact:true}).waitFor();
        }
      }
      assert.equal(await view.locator("a[href],form,script,iframe,[src]").count(),0);
    }
    await check(preview,false);
    await button(page,"Edit campaign").click();
    const revised=business+" · What do you need next?";
    await modal.getByLabel("Question",{exact:true}).fill(revised);
    if(kind==="checklist") {
      const apply=button(modal,"Apply changes");
      const toggle=button(modal,"Links by answer");
      if(await toggle.getAttribute("aria-expanded")==="false") await toggle.click();
      await modal.getByLabel("Custom link for "+answers[0],{exact:true}).check();
      const wording=modal.getByLabel("Button text for "+answers[0],{exact:true});
      const route=modal.getByLabel("Sample destination for "+answers[0],{exact:true});
      await route.selectOption(kind);
      await wording.fill(calendar);
      assert.ok(await apply.isDisabled());
      await button(modal,"Use sample wording for "+answers[0]).click();
      assert.equal(await wording.inputValue(),cta);
      assert.ok(await apply.isEnabled());
      await wording.fill(custom);
      await route.selectOption("intake");
      await route.selectOption(kind);
      assert.equal(await wording.inputValue(),custom);
    }
    await button(modal,"Apply changes").click();
    await preview.getByText(revised,{exact:true}).waitFor();
    await page.goto(origin+"/workspace");
    await page.getByRole("heading",{name:business+" · "+title,exact:true}).click();
    await preview.getByText(revised,{exact:true}).waitFor();
    await check(preview,true);
    await button(page,"Publish demo").click();
    const [visitor]=await Promise.all([page.waitForEvent("popup"),page.getByRole("link",{name:"Open demo",exact:true}).click()]);
    await visitor.getByText(revised,{exact:true}).waitFor();
    await check(visitor,true);
    await snapshot(visitor,(monthly?"sample-monthly-":"sample-main-")+kind+"-"+engine);
    assert.equal((await peer.request.get(visitor.url())).status(),404);
    await visitor.close();
  }
  assert.deepEqual(external,[]);
}

async function verifySampleButtons(owner,page,origin) {
  const engine=page.context().browser().browserType().name();
  const answers=["I’m just exploring","I have a specific project","I’m already a client"];
  const kinds=["intake","calendar","offer"];
  const labels=["Start sample intake","Check appointment times","See sample offer"];
  const address=kind=>"https://sample.example/"+kind;
  const external=[];
  for(const tab of [owner,page]) tab.context().on("request",req=>{
    const url=new URL(req.url());
    if(/^https?:$/.test(url.protocol) && url.origin!==origin) external.push(url.href);
  });
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize First appointment").click();
  await button(owner,"Publish template").click();
  await button(owner,"Edit First appointment").waitFor();
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob").click();
  await button(page,"Create demo workspace").click();
  const start=button(page,"Use First appointment"), modal=page.getByRole("dialog");
  const main=modal.getByLabel("Booking or funnel URL",{exact:true});
  const fill=button(modal,"Use sample buttons"), toggle=button(modal,"Links by answer");
  const custom=i=>modal.getByRole("checkbox",{name:"Custom link for "+answers[i],exact:true});
  const picker=i=>modal.getByRole("combobox",{name:"Sample destination for "+answers[i],exact:true});
  const wording=i=>modal.getByLabel("Button text for "+answers[i],{exact:true});
  const link=i=>modal.getByLabel("URL for "+answers[i],{exact:true});
  const noPrefill=async()=>assert.equal(await modal.getByRole("button",{name:"Use sample buttons",exact:true,disabled:false}).count(),0);

  // Preserve a partial setup even if only one answer has been checked.
  await start.click();
  await fill.waitFor();
  await main.fill("https://example.com/intro");
  await noPrefill();
  await button(modal,"Cancel").click();
  await start.click();
  await toggle.click();
  await custom(0).check();
  await noPrefill();
  await modal.getByText(/Every quiz needs a main link/).waitFor();
  await picker(0).selectOption("intake");
  assert.equal(await wording(0).inputValue(),labels[0]);
  await button(modal,"Cancel").click();

  // Suggestions follow the picker until the creator edits either field.
  await start.click();
  await fill.click();
  assert.ok(await toggle.evaluate(el=>el===document.activeElement));
  await picker(2).selectOption("checklist");
  assert.equal(await wording(2).inputValue(),"Get the funnel checklist");
  await link(2).focus();
  await link(2).fill("https://example.com/review");
  assert.equal(await link(2).inputValue(),"https://example.com/review");
  assert.equal(await picker(2).inputValue(),"");
  await picker(2).selectOption("offer");
  assert.equal(await wording(2).inputValue(),"Get the funnel checklist");
  await wording(0).fill("Tell us about your visit");
  await picker(0).selectOption("calendar");
  assert.equal(await wording(0).inputValue(),"Tell us about your visit");
  await button(modal,"Cancel").click();

  // Build directly from a fresh template, with no manual link or CTA entry.
  await start.click();
  await modal.getByLabel("Business name").fill("Northwind Design");
  await fill.scrollIntoViewIfNeeded();
  await snapshot(page,"sample-buttons-start-"+engine);
  await fill.click();
  await noPrefill();
  assert.equal(await main.inputValue(),address("calendar"));
  assert.equal(await toggle.getAttribute("aria-expanded"),"true");
  for(const [i,kind] of kinds.entries()) {
    assert.ok(await custom(i).isChecked());
    assert.equal(await picker(i).inputValue(),kind);
    assert.equal(await link(i).inputValue(),address(kind));
    assert.equal(await wording(i).inputValue(),labels[i]);
  }
  await wording(0).scrollIntoViewIfNeeded();
  await snapshot(page,"sample-buttons-"+engine);
  await button(modal,"Build from template").click();
  await modal.waitFor({state:"hidden"});
  const preview=page.frameLocator('iframe[title="App preview"]');
  const markers={intake:"Sample intake",calendar:"Tuesday at 10 am",offer:"Sample offer",checklist:"Sample checklist"};
  async function verifyButtons(view) {
    for(const [i,kind] of kinds.entries()) {
      await view.getByRole("radio",{name:answers[i],exact:true}).check();
      const summary=view.locator("section>details:visible>summary");
      assert.equal(await summary.innerText(),labels[i]);
      await summary.click();
      await view.getByText(markers[kind],{exact:true}).waitFor();
      assert.deepEqual(await view.locator("code:visible").allInnerTexts(),[address(kind)]);
    }
    assert.equal(await view.locator("a[href], form, script, iframe, [src]").count(),0);
  }
  await verifyButtons(preview);
  await button(page,"Publish demo").click();
  const [visitor]=await Promise.all([page.waitForEvent("popup"),page.getByRole("link",{name:"Open demo",exact:true}).click()]);
  await verifyButtons(visitor);
  await snapshot(visitor,"sample-buttons-offer-"+engine);
  await visitor.close();

  // Even a default-looking label on a saved app belongs to its creator.
  await button(page,"Edit campaign").click();
  await toggle.waitFor();
  await noPrefill();
  if(await toggle.getAttribute("aria-expanded")==="false") await toggle.click();
  await picker(2).selectOption("checklist");
  assert.equal(await wording(2).inputValue(),labels[2]);
  await button(modal,"Use sample wording for "+answers[2]).click();
  assert.equal(await wording(2).inputValue(),"Get the funnel checklist");
  labels[2]="Read our three steps";
  kinds[2]="checklist";
  await wording(2).fill(labels[2]);
  await picker(2).selectOption("offer");
  assert.equal(await wording(2).inputValue(),labels[2]);
  await picker(2).selectOption(kinds[2]);
  assert.equal(await wording(2).inputValue(),labels[2]);
  await snapshot(page,"sample-buttons-edited-"+engine);
  await button(modal,"Apply changes").click();
  await modal.waitFor({state:"hidden"});
  await verifyButtons(preview);
  assert.deepEqual(external,[]);
}

async function verifyLinkChecks(panel,version,matched,review,practice) {
  const checked=matched+review+practice;
  await panel.getByText(version+" · "+checked+" of 3 addresses checked",{exact:true}).waitFor();
  assert.deepEqual(await panel.locator("header span").allTextContents(),[
    matched+" matched", review+(review===1?" needs review":" need review"), practice+" practice"
  ]);
  assert.equal(await panel.getByText("Unchecked",{exact:true}).count(),3-checked);
}

async function verifySampleDestinations(owner,page,origin,open) {
  const template="Funnel review", business="Northwind Design";
  const answers=["I need help deciding","I want a consultation","I have a funnel"];
  const labels={calendar:"Check appointment times", intake:"Tell us about your project",
    offer:"Review the intro session", checklist:"Get the funnel checklist"};
  const address=kind=>"https://sample.example/"+kind;
  const peer=await open(390), external=[];
  for (const tab of [owner,page,peer]) tab.context().on("request",request=>{
    const url=new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin!==origin) external.push(url.href);
  });
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize First appointment").click();
  await owner.getByLabel("Template name").fill(template);
  await owner.getByLabel("Headline",{exact:true}).fill("Find your next step");
  await owner.getByLabel("Question",{exact:true}).fill("How can we help with your funnel?");
  const results=["Tell us what you want to achieve.","Choose a time to talk about your goals.","Start with a review of your existing funnel."];
  for(const [i,answer] of answers.entries()){
    await owner.getByLabel("Answer "+(i+1),{exact:true}).fill(answer);
    await owner.getByRole("textbox",{name:"Result "+(i+1),exact:true}).fill(results[i]);
  }
  await owner.getByLabel("Button text",{exact:true}).fill(labels.calendar);
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+template).waitFor();
  await page.goto(origin+"/workspace");
  await page.getByText("Continue as Bob").click();
  await button(page,"Create demo workspace").click();
  await button(page,"Use "+template).click();
  const modal=page.getByRole("dialog");
  const picker=(suffix="")=>modal.getByRole("combobox",{name:"Sample destination"+suffix,exact:true});
  async function override(index,kind) {
    const answer=answers[index];
    await modal.getByRole("checkbox",{name:"Custom link for "+answer,exact:true}).check();
    await picker(" for "+answer).selectOption(kind);
    assert.equal(await modal.getByLabel("URL for "+answer,{exact:true}).inputValue(),address(kind));
    await modal.getByLabel("Button text for "+answer,{exact:true}).fill(labels[kind]);
  }
  await modal.getByLabel("Business name").fill(business);
  const main=modal.getByLabel("Booking or funnel URL",{exact:true});
  const message=modal.getByRole("status").filter({hasText:"For practice only."});
  await main.fill("https://book.example.com/demo");
  await message.waitFor();
  await main.fill("https://northwind.agency/consult");
  await message.waitFor({state:"hidden"});
  await main.fill("");
  await picker().selectOption("calendar");
  assert.equal(await modal.getByLabel("Booking or funnel URL",{exact:true}).inputValue(),address("calendar"));
  await button(modal,"Links by answer").click();
  await override(0,"intake");
  await override(2,"offer");
  await main.fill("https://northwind.agency/consult");
  assert.match(await message.innerText(),/I need help deciding.*I have a funnel/);
  assert.doesNotMatch(await message.innerText(),/main link|I want a consultation/);
  await main.fill("");
  await picker().selectOption("calendar");
  const browserName=page.context().browser().browserType().name();
  await button(modal,"Links by answer").click();
  await modal.getByLabel("Business name").focus();
  await snapshot(page,"sample-editor-"+browserName);
  await button(modal,"Build from template").click();
  await modal.waitFor({state:"hidden"});

  // Change answers without closing the previous result. Only the selected
  // route may be visible, and each sample must finish inside this document.
  async function tryAnswers(view,last) {
    const markers={calendar:"Tuesday at 10 am", intake:"Sample intake", offer:"Sample offer", checklist:"Sample checklist"};
    for (const [index,kind] of ["intake","calendar",last].entries()) {
      await view.getByRole("radio",{name:answers[index],exact:true}).check();
      await view.getByText(results[index],{exact:true}).waitFor();
      await view.getByText(labels[kind],{exact:true}).click();
      assert.deepEqual(await view.locator("code:visible").allInnerTexts(),[address(kind)]);
      const text=await view.locator("body").innerText();
      for (const [key,marker] of Object.entries(markers)) assert.equal(text.includes(marker),key===kind,kind+" · "+marker);
      if (kind==="checklist") {
        assert.equal(await view.locator("li:visible").count(),3);
      } else {
        const [action,result]={
          calendar:[markers.calendar,"Nothing was booked"],
          intake:["Review sample contact","No contact was created"],
          offer:["Review sample order","No payment was taken"],
        }[kind];
        await view.getByText(action,{exact:true}).click();
        assert.ok((await view.locator("body").innerText()).includes(result));
      }
      assert.equal(await view.locator("a[href], form, script, iframe, [src]").count(),0);
      if(view!==preview) {
        assert.ok(await view.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await snapshot(view,"sample-"+kind+"-"+browserName);
      }
    }
  }
  const preview=page.frameLocator('iframe[title="App preview"]');
  const publish=button(page,"Publish demo"), link=page.getByRole("link",{name:"Open demo",exact:true});
  async function visit(last) {
    const [visitor]=await Promise.all([page.waitForEvent("popup",{timeout:12000}),link.click()]);
    visitor.setDefaultTimeout(12000);
    await visitor.setViewportSize({width:375,height:812});
    await tryAnswers(visitor,last);
    const url=visitor.url();
    await visitor.close();
    return url;
  }
  await tryAnswers(preview,"offer");
  await publish.click();
  const published=await visit("offer");
  const review=button(page,"Review quiz links"), form=page.getByRole("form",{name:"Check a button address"});
  const progress=page.getByRole("region",{name:"Link comparison progress"});
  const demoTab=button(page,"Published demo");
  async function startReview() {
    await review.click();
    await button(page,"Check a button address").click();
    await verifyLinkChecks(progress,"Preview",0,0,0);
    assert.equal(await button(page,"Published app").count(),0);
  }
  async function compare(value,notice) {
    const input=form.getByRole("textbox");
    await input.fill(value);
    await button(form,"Compare address").click();
    await form.getByRole("status").getByText(notice).waitFor();
    assert.equal(await input.inputValue(),"");
  }
  await startReview();
  await compare(address("intake"),/example address/);
  await verifyLinkChecks(progress,"Preview",0,0,1);
  assert.equal(await reviewNote(page).count(),0);
  await form.getByRole("textbox").fill(address("calendar"));
  await demoTab.click();
  assert.equal(await form.getByLabel("Address from published demo").inputValue(),"");
  await verifyLinkChecks(progress,"Published demo",0,0,0);
  assert.equal(await reviewNote(page).count(),0);
  // Copy the displayed address from each actual owner-only demo result.
  const current=await page.context().newPage();
  await current.goto(published);
  for(const [i,answer] of answers.entries()) {
    await current.getByRole("radio",{name:answer,exact:true}).check();
    await current.locator("section>details:visible>summary").click();
    assert.equal(await form.getByLabel("Quiz answer").inputValue(),String(i));
    await compare(await current.locator("code:visible").innerText(),/example address/);
    if(i<2) {
      await button(form,"Next unchecked answer").click();
      const next=form.getByRole("textbox");
      assert.ok(await next.evaluate(el=>document.activeElement===el));
      assert.match(await next.getAttribute("aria-describedby"),/quiz-button-name/);
      assert.ok((await form.locator("#quiz-button-name").innerText()).includes(answers[i+1]));
    }
  }
  await current.close();
  await verifyLinkChecks(progress,"Published demo",0,0,3);
  assert.equal(await progress.getByText("Practice only",{exact:true}).count(),3);
  await progress.getByText(/No lead or booking/).waitFor();
  await progress.evaluate(e=>e.scrollIntoView({block:"center"}));
  await snapshot(page,"published-demo-checks-"+browserName);
  await form.getByLabel("Address from published demo").fill("https://sample.example/offer?private=note-canary");
  await verifyAgencyCopy(page,"Published demo",[["Practice only"],["Practice only"],["Practice only"]],"agency-note-demo-"+browserName);
  await reviewNote(page).click();
  await agencyNote(page).waitFor();
  await button(page,"Preview").click();
  await verifyLinkChecks(progress,"Preview",0,0,1);
  assert.equal(await agencyNote(page).count(),0);
  assert.equal(await reviewNote(page).count(),0);
  await demoTab.click();
  await reviewNote(page).waitFor();
  assert.equal(await agencyNote(page).count(),0);
  await review.click();

  // Keep a second, signed-in copy of this app open while the creator edits
  // and republishes. The visitor URL stays the same across both releases.
  const otherTab=await page.context().newPage();
  otherTab.setDefaultTimeout(12000);
  await otherTab.goto(origin+"/workspace");
  await otherTab.getByRole("heading",{name:business+" · "+template,exact:true}).click();
  const refresh=button(otherTab,"Refresh quiz links");
  const otherProgress=otherTab.getByRole("region",{name:"Link comparison progress"});
  const otherCheck=otherTab.getByRole("form",{name:"Check a button address"});
  async function showOtherChecks() {
    await button(otherTab,"Review quiz links").click();
    await button(otherTab,"Check a button address").click();
    await verifyLinkChecks(otherProgress,"Preview",0,0,0);
  }
  await showOtherChecks();
  await button(otherTab,"Published demo").click();
  await otherCheck.getByRole("textbox").fill(address("intake"));
  await button(otherCheck,"Compare address").click();
  await verifyLinkChecks(otherProgress,"Published demo",0,0,1);
  await openAgencyNote(otherTab,"Published demo",[["Practice only"],["Unchecked"],["Unchecked"]]);
  await page.bringToFront();
  await button(page,"Edit campaign").click();
  const toggle=button(modal,"Links by answer");
  if (await toggle.getAttribute("aria-expanded")==="false") await toggle.click();
  await override(2,"checklist");
  await button(modal,"Apply changes").click();
  await modal.waitFor({state:"hidden"});
  await tryAnswers(preview,"checklist");
  await otherTab.bringToFront();
  await refresh.waitFor();
  assert.equal(await otherProgress.count(),0);
  assert.equal(await agencyNote(otherTab).count(),0);
  assert.equal(await reviewNote(otherTab).count(),0);
  await snapshot(otherTab,"changed-quiz-"+browserName);
  await refresh.click();
  await showOtherChecks();
  assert.equal(await button(otherTab,"Published demo").count(),0);
  await otherProgress.getByText(/older version/).waitFor();
  await page.bringToFront();
  await startReview();
  assert.equal(await demoTab.count(),0);
  await progress.getByText(/older version/).waitFor();
  await form.getByLabel("Quiz answer").selectOption("2");
  await compare(address("offer"),/Different address/);
  await progress.getByText("Check address",{exact:true}).waitFor();
  await verifyLinkChecks(progress,"Preview",0,1,0);
  await compare(address("checklist"),/example address/);
  await verifyLinkChecks(progress,"Preview",0,0,1);
  await review.click();
  const previous=await page.request.get(published);
  assert.equal(previous.status(),200);
  const html=await previous.text();
  assert.ok(html.includes(address("offer")) && !html.includes(address("checklist")));
  await publish.click();
  await link.waitFor();
  await otherTab.bringToFront();
  await refresh.waitFor();
  await refresh.click();
  await showOtherChecks();
  await button(otherTab,"Published demo").click();
  await verifyLinkChecks(otherProgress,"Published demo",0,0,0);
  assert.equal(await reviewNote(otherTab).count(),0);
  await otherCheck.getByLabel("Quiz answer").selectOption("2");
  await otherCheck.getByRole("textbox").fill(address("checklist"));
  await button(otherCheck,"Compare address").click();
  await verifyLinkChecks(otherProgress,"Published demo",0,0,1);
  await openAgencyNote(otherTab,"Published demo",[["Unchecked"],["Unchecked"],["Practice only"]]);
  await otherTab.close();
  await button(page,"Sign out").click();
  await page.getByText("Continue as Bob").click();
  await page.getByRole("heading",{name:business+" · "+template,exact:true}).click();
  assert.equal(await visit("checklist"),published);
  await startReview();
  await demoTab.click();
  await verifyLinkChecks(progress,"Published demo",0,0,0);
  assert.equal(await reviewNote(page).count(),0);
  assert.doesNotMatch(await progress.innerText(),/older version/i);
  await review.click();

  await peer.goto(origin+"/workspace");
  await peer.getByText("Continue as Cara").click();
  await button(peer,"Create demo workspace").click();
  await button(peer,"Use "+template).waitFor();
  const home=await browserRead(peer,"/api/workspace");
  assert.equal(home.apps.length,0);
  assert.doesNotMatch(JSON.stringify(home.templates),/Northwind Design|sample\.example|routes/);
  assert.equal((await peer.request.get(published)).status(),404);

  // A second creator uses the same template. All three answers deliberately
  // share one main link. Compare the address without navigating to that site.
  await button(peer,"Use "+template).click();
  const client=peer.getByRole("dialog"), mainLink="https://calendar.juniper.agency/start";
  await client.getByLabel("Business name").fill("Juniper Digital");
  await client.getByLabel("Booking or funnel URL",{exact:true}).fill(mainLink);
  await button(client,"Build from template").click();
  await client.waitFor({state:"hidden"});
  const secondPreview=peer.frameLocator('iframe[title="App preview"]');
  const openReview=button(peer,"Review quiz links");
  await peer.emulateMedia({reducedMotion:"reduce"});
  await openReview.click();
  await button(peer,"Check a button address").click();
  const checks=peer.getByRole("region",{name:"Link comparison progress"});
  const compareForm=peer.getByRole("form",{name:"Check a button address"});
  const input=compareForm.getByLabel("Address from preview");
  await verifyLinkChecks(checks,"Preview",0,0,0);
  assert.equal(await button(peer,"Published demo").count(),0);
  for(const [i,answer] of answers.entries()) {
    await secondPreview.getByRole("radio",{name:answer,exact:true}).check();
    await secondPreview.getByText(results[i],{exact:true}).waitFor();
    // One shared destination uses one disclosure, which stays open on an answer change.
    const destination=secondPreview.locator("section>details:visible");
    if (await destination.getAttribute("open")===null) await destination.locator("summary").click();
    const value=await secondPreview.locator("code:visible").innerText();
    assert.equal(value,mainLink);
    await compareForm.getByLabel("Quiz answer").selectOption(String(i));
    await input.fill(value);
    await input.press("Enter");
    await verifyLinkChecks(checks,"Preview",i+1,0,0);
    assert.equal(await compareForm.getByRole("status").evaluate(el=>getComputedStyle(el).animationName),"none");
  }
  await checks.getByText(/No lead or booking/).waitFor();
  await input.fill(mainLink+"?campaign=trial");
  await input.press("Enter");
  await checks.getByText("Check format",{exact:true}).waitFor();
  await verifyLinkChecks(checks,"Preview",2,1,0);
  await input.fill(mainLink+"/other");
  await input.press("Enter");
  await checks.getByText("Check address",{exact:true}).waitFor();
  await openReview.click();
  await openReview.click();
  await button(peer,"Check a button address").click();
  await verifyLinkChecks(checks,"Preview",2,1,0);
  assert.doesNotMatch(await peer.locator("#saved-quiz-links").innerText(),/Northwind Design|sample\.example|campaign=trial|\/other/);
  await checks.evaluate(e=>e.scrollIntoView({block:"center"}));
  await snapshot(peer,"preview-checks-"+browserName);
  await button(compareForm,"Recheck flagged answer").click();
  assert.equal(await compareForm.getByLabel("Quiz answer").inputValue(),"2");
  assert.ok(await input.evaluate(el=>el===document.activeElement));
  await input.fill(mainLink);
  await input.press("Enter");
  await verifyLinkChecks(checks,"Preview",3,0,0);
  assert.equal(await button(compareForm,"Recheck flagged answer").count(),0);
  await openReview.click();
  await button(peer,"Publish demo").click();
  await peer.getByRole("link",{name:"Open demo",exact:true}).waitFor();
  await openReview.click();
  await button(peer,"Check a button address").click();
  await verifyLinkChecks(checks,"Preview",0,0,0);
  await button(peer,"Published demo").click();
  await verifyLinkChecks(checks,"Published demo",0,0,0);
  assert.equal(await reviewNote(peer).count(),0);
  await compareForm.getByLabel("Address from published demo").fill(mainLink);
  await button(compareForm,"Compare address").click();
  await verifyLinkChecks(checks,"Published demo",1,0,0);
  assert.equal(await compareForm.getByLabel("What did you confirm?").count(),0);
  assert.doesNotMatch(await checks.innerText(),/Your check/);
  const second=await openAgencyNote(peer,"Published demo",[["Address matches"],["Unchecked"],["Unchecked"]]);
  assert.doesNotMatch(second.text,/Practice only/);
  assert.deepEqual(external,[]);
}

test("hosted agency monthly quiz gives two clients separate free saves through sign-out and return",t=>
  run(t,{fixture:true,hosted:true,operationReceipts:true,privateDraft:true,agencyPilot:true,scenario:verifyMonthlyQuiz}));
async function verifyMonthlyQuiz(owner,buyer,origin,open,state) {
  state.status="active";
  await owner.goto(origin+"/admin");
  await owner.getByRole("link",{name:"Sign in securely"}).click();
  await button(owner,"Creators").click();
  await button(owner,"Invite Northwind").click();
  await button(owner,"Invite Cedar").click();
  await button(owner,"Templates").click();
  const report=()=>browserRead(owner,"/api/operator");
  const before=await report();
  assert.deepEqual(before.templates,[]);
  assert.ok(!("trackers" in before));
  const writes=[], counts=["18741","15123","6892","3874"];
  const labels=["Leads","Booked","Attended","Joined"];
  const requests=[];
  owner.on("request",r=>{
    requests.push(r.url()+" "+(r.postData()??""));
    if(r.method()==="POST" && new URL(r.url()).pathname==="/api/operator") writes.push(r.postDataJSON());
  });
  await button(owner,"Monthly membership review").click();
  const month=owner.getByRole("group",{name:"This month"});
  for(const [i,label] of labels.entries()) await month.getByLabel(label,{exact:true}).fill(counts[i]);
  await owner.getByText("8,231 booked but didn’t attend.",{exact:true}).waitFor();
  assert.equal(await button(owner,"Prepare tracker").count(),0);
  assert.equal(await button(owner,"Trackers").count(),0);
  const title="Return to your visit", question="What would make it easier to come in?";
  const preview=owner.locator('aside[aria-label="Visitor preview"]');
  await preview.getByText(question,{exact:true}).waitFor();
  await button(preview,"I missed my visit").click();
  await preview.getByText("Check appointment times",{exact:true}).waitFor();
  await snapshot(owner,"monthly-review-owner");
  await button(owner,"Prepare follow-up quiz").click();
  assert.equal(await owner.getByLabel("Template name").inputValue(),title);
  assert.equal(await owner.getByLabel("Question",{exact:true}).inputValue(),question);
  for(const name of ["Selected creators","All active creators"]) assert.equal(await owner.getByLabel(name).isChecked(),false);
  assert.ok(await button(owner,"Publish template").isDisabled());
  assert.deepEqual((await report()).templates,[]);
  assert.deepEqual(writes,[]);
  await snapshot(owner,"monthly-review-unassigned");
  await owner.getByLabel("Selected creators").check();
  for(const name of ["Northwind","Cedar"]) {
    await owner.getByRole("checkbox",{name:new RegExp(name+".*Awaiting first sign-in")}).check();
  }
  await button(owner,"Publish template").click();
  await owner.getByText(/Version 1 published/).waitFor();
  assert.equal(writes.length,1);
  const {templates}=await report();
  assert.equal(templates.length,1);
  const [{recipients,...master}]=templates;
  assert.equal(master.version,1);
  assert.equal(master.title,title);
  assert.equal(master.question,question);
  assert.equal(new Set(recipients).size,2);
  const {id,version,...content}=master;
  assert.deepEqual(writes[0].content,content);
  await button(owner,"Monthly membership review").click();
  for(const label of labels) assert.equal(await month.getByLabel(label,{exact:true}).inputValue(),"");
  for(const count of counts) {
    const exactNumber=new RegExp("(^|[^a-zA-Z0-9-])"+count+"([^a-zA-Z0-9-]|$)");
    assert.ok(!requests.some(text=>exactNumber.test(text)),"Review counts must stay in the operator’s tab");
    assert.ok(!JSON.stringify(content).includes(count));
  }

  const clients=[
    {page:buyer,subject:"creator",business:"Northwind Athletics",question:"What works best for your next training session?",
      cta:"Choose a weekday session",url:"https://book.example.com/weekday",color:"Iris",save:"Save & review credits"},
    {page:await open(390),subject:"second",business:"Cedar Fitness",question:"When can you return for a trial class?",
      cta:"Choose a weekend class",url:"https://book.example.com/weekend",color:"Peach",save:"Save for later"},
  ];
  const home=page=>browserRead(page,"/api/workspace");
  const checkBalance=async page=>assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,0);
  const link=origin+"/workspace#quiz="+id+"."+version;
  const fields=c=>[["Business name",c.business],["Question",c.question],["Main button text",c.cta],["Booking or funnel URL",c.url]];
  const noCopy=(data,other)=>{
    for(const [,value] of fields(other)) assert.ok(!JSON.stringify(data).includes(value),"Unexpected private quiz detail");
  };
  for(const c of clients) {
    const {page,subject}=c;
    c.posts=[];
    page.on("request",r=>{
      const path=new URL(r.url()).pathname;
      if(r.method()==="POST" && path.startsWith("/api/workspace/"))
        c.posts.push(path.endsWith("/quiz-draft") ? r.postDataJSON().action : path);
    });
    state.subject=subject;
    await page.goto(link);
    await page.getByRole("link",{name:"Continue securely"}).click();
    await checkSetupNotice(page,false);
    await button(page,"Create workspace").click();
    const start=button(page.getByRole("region",{name:"Quiz from your agency"}),"Try this quiz");
    await start.waitFor();
    const data=await home(page);
    c.id=data.user.id;
    assert.equal(!!data.quizOnly,subject==="second");
    assert.ok(!data.quizDraft && !("trackers" in data));
    assert.equal(await page.getByRole("heading",{name:"Agency trackers"}).count(),0);
    assert.deepEqual(data.templates,[master]);
    await checkBalance(page);
    await start.click();
    const dialog=page.getByRole("dialog");
    assert.equal(await dialog.getByLabel("Question",{exact:true}).inputValue(),question);
    for(const [label,value] of fields(c)) await dialog.getByLabel(label,{exact:true}).fill(value);
    await dialog.getByRole("radio",{name:c.color,exact:true}).check();
    await button(dialog,c.save).click();
    await button(page,"Resume quiz").waitFor();
    if(page===buyer) await button(page,"Checkout closed").waitFor();
    c.saved=(await home(page)).quizDraft;
    assert.equal(c.saved.title,title);
    assert.ok(c.saved.revision);
    await checkBalance(page);
  }
  assert.notEqual(clients[0].id,clients[1].id);
  assert.notEqual(clients[0].saved.revision,clients[1].saved.revision);
  assert.equal(state.created,2);
  const agency=await report();
  assert.deepEqual(agency.templates[0].recipients.slice().sort(),clients.map(c=>c.id).sort());
  for(const c of clients) noCopy(agency,c);

  for(const c of clients) {
    const {page,subject}=c, other=clients.find(x=>x!==c);
    await button(page,"Sign out").click();
    state.subject=subject;
    await page.getByRole("link",{name:"Continue securely"}).click();
    await button(page,"Resume quiz").waitFor();
    const returned=await home(page);
    assert.equal(returned.user.id,c.id);
    assert.deepEqual(returned.quizDraft,c.saved);
    assert.deepEqual(returned.templates,[master]);
    assert.deepEqual(returned.apps,[]);
    noCopy(returned,other);
    const response=page.waitForResponse(r=>r.url()===origin+"/api/workspace/quiz-draft" && r.request().method()==="POST");
    await button(page,"Resume quiz").click();
    const {draft}=await (await response).json();
    assert.equal(draft.revision,c.saved.revision);
    assert.deepEqual(draft.template,master);
    noCopy(draft,other);
    const dialog=page.getByRole("dialog");
    for(const [label,value] of fields(c)) assert.equal(await dialog.getByLabel(label,{exact:true}).inputValue(),value);
    assert.ok(await dialog.getByRole("radio",{name:c.color,exact:true}).isChecked());
    const sample=dialog.getByRole("region",{name:"Campaign preview"});
    await button(sample,"I missed my visit").click();
    await sample.getByText(c.cta,{exact:true}).waitFor();
    await sample.getByText(c.url,{exact:true}).waitFor();
    noCopy(await dialog.innerText(),other);
    await sample.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await snapshot(page,"monthly-review-resume-"+subject);
    await checkBalance(page);
    assert.deepEqual(c.posts,["/api/workspace/provision","save","resume"]);
  }
  assert.equal(state.calls.includes("creator_credit_pack_checkouts"),false);
  assert.equal(state.builds+state.publishes,0);
  assert.equal(state.paid,false);
}

test("hosted agency revises one monthly quiz while the other client keeps their original save",t=>
  run(t,{fixture:true,hosted:true,operationReceipts:true,privateDraft:true,agencyPilot:true,scenario:verifyMonthlyRevision}));
async function verifyMonthlyRevision(owner,buyer,origin,open,state) {
  state.status="active";
  const clients=[
    {page:buyer,subject:"creator",label:"Northwind",business:"Northwind Athletics",color:"Iris",
      question:"How would you like to start training?",main:"Choose a weekday session",slug:"weekday",save:"Save & review credits"},
    {page:await open(390),subject:"second",label:"Cedar",business:"Cedar Fitness",color:"Peach",
      question:"When can you come back for a class?",main:"Choose a weekend class",slug:"weekend",save:"Save for later"},
  ];
  const [north,cedar]=clients;
  const report=()=>browserRead(owner,"/api/operator");
  const home=c=>browserRead(c.page,"/api/workspace");
  const field=(dialog,name)=>dialog.getByLabel(name,{exact:true});
  const first=["18431","15921","6703","3145"], next=["17249","15427","13981","2763"];
  const month=owner.getByRole("group",{name:"This month"});
  const requests=[],writes=[];
  owner.on("request",r=>{
    requests.push(r.url()+" "+(r.postData()??""));
    if(r.method()==="POST" && new URL(r.url()).pathname==="/api/operator") writes.push(r.postDataJSON());
  });
  async function enterCounts(values) {
    await button(owner,"Monthly membership review").click();
    for(const [i,label] of ["Leads","Booked","Attended","Joined"].entries()) {
      assert.equal(await field(month,label).inputValue(),"");
      await field(month,label).fill(values[i]);
    }
  }
  // Separate one-client editions of the same starting quiz can diverge later.
  await owner.goto(origin+"/admin");
  await owner.getByRole("link",{name:"Sign in securely"}).click();
  await button(owner,"Creators").click();
  for(const c of clients) await button(owner,"Invite "+c.label).click();
  await button(owner,"Templates").click();
  // Count template writes separately from the two invitation actions.
  writes.length=0;
  for(const c of clients) {
    await enterCounts(first);
    await button(owner,"Prepare follow-up quiz").click();
    c.title=c.label+" monthly follow-up";
    await field(owner,"Template name").fill(c.title);
    await field(owner,"Selected creators").check();
    await owner.getByRole("checkbox",{name:new RegExp(c.label+".*Awaiting first sign-in")}).check();
    await button(owner,"Publish template").click();
    await button(owner,"Edit "+c.title).waitFor();
    const {recipients,...quiz}=(await report()).templates.find(t=>t.title===c.title);
    assert.equal(recipients.length,1);
    assert.equal(quiz.version,1);
    assert.equal(quiz.question,"What would make it easier to come in?");
    c.quiz=quiz;
  }
  assert.notEqual(north.quiz.id,cedar.quiz.id);
  assert.deepEqual({...north.quiz,id:cedar.quiz.id,title:cedar.title},cedar.quiz);

  for(const c of clients) {
    const {page,quiz}=c;
    c.posts=[];
    page.on("request",r=>{
      const path=new URL(r.url()).pathname;
      if(r.method()==="POST" && path.startsWith("/api/workspace/"))
        c.posts.push(path.endsWith("/quiz-draft") ? r.postDataJSON().action : path);
    });
    state.subject=c.subject;
    await page.goto(origin+"/workspace#quiz="+quiz.id+".1");
    await page.getByRole("link",{name:"Continue securely"}).click();
    await checkSetupNotice(page,false);
    await button(page,"Create workspace").click();
    await button(page.getByRole("region",{name:"Quiz from your agency"}),"Try this quiz").click();
    const dialog=page.getByRole("dialog");
    c.url="https://book.example.com/"+c.slug;
    c.route={cta:"Meet a coach",destination:c.url+"/coach"};
    for(const [name,value] of [["Business name",c.business],["Question",c.question],["Main button text",c.main],["Booking or funnel URL",c.url]])
      await field(dialog,name).fill(value);
    await dialog.getByRole("radio",{name:c.color,exact:true}).check();
    await button(dialog,"Links by answer").click();
    await field(dialog,"Custom link for I have a question").check();
    await field(dialog,"Button text for I have a question").fill(c.route.cta);
    await field(dialog,"URL for I have a question").fill(c.route.destination);
    await button(dialog,c.save).click();
    await button(page,"Resume quiz").waitFor();
    const data=await home(c);
    c.id=data.user.id;
    c.saved=data.quizDraft;
    assert.ok(c.saved.revision);
    assert.deepEqual(data.templates,[quiz]);
    assert.equal(!!data.quizOnly,c===cedar);
  }
  assert.notEqual(north.saved.revision,cedar.saved.revision);
  assert.notEqual(north.id,cedar.id);

  // First sign-in bound each invitation to its own client. Read the current roster.
  await owner.reload();
  await button(owner,"Templates").click();
  await enterCounts(next);
  const question="How would you like to train?";
  await owner.locator('aside[aria-label="Visitor preview"]').getByText(question,{exact:true}).waitFor();
  const picker=owner.getByRole("combobox",{name:"Quiz to revise"});
  await picker.selectOption(cedar.quiz.id);
  await field(month,"Joined").fill("2764");
  assert.equal(await picker.inputValue(),"");
  assert.ok(await button(owner,"Prepare revision").isDisabled());
  await field(month,"Joined").fill(next[3]);
  await picker.selectOption(north.quiz.id);
  await picker.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await snapshot(owner,"monthly-revision-choose");
  await owner.setViewportSize({width:390,height:844});
  await owner.emulateMedia({reducedMotion:"reduce"});
  const fits=async()=>assert.ok(await owner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await picker.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await fits();
  await snapshot(owner,"monthly-revision-mobile");
  await button(owner,"Prepare revision").click();
  await owner.getByRole("heading",{name:"Edit template · v1"}).waitFor();
  assert.equal(await field(owner,"Template name").inputValue(),north.title);
  assert.equal(await field(owner,"Question").inputValue(),question);
  const keep=owner.getByRole("checkbox",{name:"Keep this client",exact:true});
  const publish=button(owner,"Publish version 2");
  await keep.waitFor();
  assert.equal(await keep.isChecked(),false);
  assert.ok(await publish.isDisabled());
  assert.match(await keep.evaluate(el=>el.getAttribute("aria-describedby").split(/\s+/).map(id=>document.getElementById(id).textContent).join(" ")),/Northwind/);
  for(const label of ["All active creators","Selected creators"]) assert.equal(await field(owner,label).count(),0);
  await keep.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await fits();
  await snapshot(owner,"monthly-revision-confirm");
  await keep.check();
  const review=owner.locator("#template-review");
  await review.getByText("Kept · 1").waitFor();
  await review.getByText("Removed · 0").waitFor();
  await review.getByText("Added · 0").waitFor();
  assert.ok((await review.innerText()).includes(question));
  assert.equal(writes.length,2);
  await fits();
  await publish.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await snapshot(owner,"monthly-revision-audience");
  await publish.click();
  await owner.getByText(/Version 2 published/).waitFor();
  assert.equal(writes.length,3);
  const {templates}=await report();
  assert.equal(templates.length,2);
  assert.deepEqual(templates.find(t=>t.id===cedar.quiz.id),{...cedar.quiz,recipients:[cedar.id]});
  const {recipients,...revised}=templates.find(t=>t.id===north.quiz.id);
  assert.deepEqual(recipients,[north.id]);
  assert.equal(revised.version,2);
  assert.equal(revised.title,north.title);
  assert.equal(revised.question,question);
  assert.equal(revised.choices[1].label,"I want a coach");
  await button(owner,"Monthly membership review").click();
  for(const label of ["Leads","Booked","Attended","Joined"]) assert.equal(await field(month,label).inputValue(),"");
  for(const count of [...first,...next]) {
    const number=new RegExp("(^|[^a-zA-Z0-9-])"+count+"([^a-zA-Z0-9-]|$)");
    assert.ok(!requests.some(text=>number.test(text)),"Monthly counts must stay in the operator’s tab");
  }

  // Trying the new version cannot overwrite the last save or remap a custom
  // coach link by position. The client has to choose its new answer.
  await buyer.goto(origin+"/workspace");
  const accept=button(buyer,"Review updated quiz");
  await accept.waitFor();
  const offered=await home(north);
  assert.equal(offered.quizDraft.revision,north.saved.revision);
  assert.deepEqual(offered.quizDraft.update,{title:north.title,version:2});
  assert.deepEqual(offered.templates,[revised]);
  const dialog=buyer.getByRole("dialog");
  await accept.click();
  assert.equal(await field(dialog,"Question").inputValue(),question);
  await field(dialog,"Question").fill("Unsaved idea?");
  await button(dialog,"Cancel").click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual((await home(north)).quizDraft,offered.quizDraft);
  await accept.click();
  assert.equal(await field(dialog,"Question").inputValue(),question);
  await button(dialog,"Use my saved question").click();
  await dialog.getByRole("button",{name:/Use my saved button/}).click();
  await button(dialog,"Links by answer").click();
  for(const {label} of revised.choices) assert.equal(await field(dialog,"Custom link for "+label).isChecked(),false);
  await field(dialog,"Custom link for I want a coach").check();
  await field(dialog,"Saved button for I want a coach").selectOption("0");
  assert.equal(await field(dialog,"URL for I want a coach").inputValue(),north.route.destination);
  await snapshot(buyer,"monthly-revision-assign");
  await button(dialog,"Replace saved quiz").click();
  await dialog.waitFor({state:"hidden"});
  await button(buyer,"Resume quiz").waitFor();

  for(const c of clients) {
    const {page}=c, updated=c===north, quiz=updated ? revised : c.quiz;
    await page.goto(origin+"/workspace");
    const response=page.waitForResponse(r=>r.url()===origin+"/api/workspace/quiz-draft" && r.request().method()==="POST");
    await button(page,"Resume quiz").click();
    const {draft}=await (await response).json();
    const data=await home(c);
    assert.deepEqual(data.apps,[]);
    assert.deepEqual(data.templates,[quiz]);
    assert.equal(data.quizDraft.revision,draft.revision);
    if(updated) assert.notEqual(draft.revision,c.saved.revision);
    else assert.deepEqual(data.quizDraft,c.saved);
    assert.deepEqual(draft.template,quiz);
    assert.deepEqual(draft.campaign.routes,updated ? [null,c.route,null] : [null,null,c.route]);
    const modal=page.getByRole("dialog");
    for(const [label,value] of [["Business name",c.business],["Question",c.question],["Main button text",c.main],["Booking or funnel URL",c.url]])
      assert.equal(await field(modal,label).inputValue(),value);
    assert.ok(await modal.getByRole("radio",{name:c.color,exact:true}).isChecked());
    const preview=modal.getByRole("region",{name:"Campaign preview"});
    await button(preview,updated ? "I want a coach" : "I have a question").click();
    await preview.getByText(c.route.destination,{exact:true}).waitFor();
    await preview.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await snapshot(page,"monthly-revision-resumed-"+c.subject);
    assert.equal((await browserRead(page,"/api/workspace/credits")).balance.credits,0);
    assert.deepEqual(c.posts,["/api/workspace/provision","save",...(updated ? ["review_update","review_update","replace"] : []),"resume"]);
  }
  // The same recommendation next month needs no new version.
  for(const [i,label] of ["Leads","Booked","Attended","Joined"].entries()) await field(month,label).fill(next[i]);
  await picker.selectOption(north.quiz.id);
  await button(owner,"Prepare revision").click();
  await keep.check();
  await owner.getByText(/already matches this template/).waitFor();
  const third=button(owner,"Publish version 3");
  assert.ok(await third.isDisabled());
  await third.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await snapshot(owner,"monthly-revision-unchanged");
  await field(owner,"Question").fill("What time is best for training?");
  assert.ok(await third.isEnabled());
  await button(owner,"Cancel").click();
  assert.equal(writes.length,3);
  assert.equal((await report()).templates.find(t=>t.id===north.quiz.id).version,2);

  // A second admin tab shares the other template while a single-client
  // revision is in progress. Even the same version now has a different audience.
  await enterCounts(next);
  await picker.selectOption(cedar.quiz.id);
  await button(owner,"Prepare revision").click();
  await keep.check();
  const tab=await owner.context().newPage();
  try {
    await tab.goto(origin+"/admin");
    await button(tab,"Templates").click();
    await button(tab,"Edit "+cedar.title).click();
    await tab.getByRole("checkbox",{name:/Northwind/}).check();
    await button(tab,"Share version 1").click();
    await tab.getByText(/Version 1 shared/).waitFor();
  } finally { await tab.close(); }
  await publish.click();
  await button(owner,"Review latest template").click();
  await owner.getByRole("heading",{name:"The audience changed"}).waitFor();
  assert.equal(await keep.count(),0);
  assert.ok(await publish.isDisabled());
  assert.equal((await report()).templates.find(t=>t.id===cedar.quiz.id).version,1);
  assert.deepEqual((await home(cedar)).quizDraft,cedar.saved);
  await snapshot(owner,"monthly-revision-changed");
  await button(owner,"Cancel").click();
  await enterCounts(next);
  assert.deepEqual(await picker.locator("option").evaluateAll(options=>options.map(option=>option.value)),["",north.quiz.id]);
  assert.equal(state.calls.includes("creator_credit_pack_checkouts"),false);
  assert.equal(state.builds+state.publishes,0);
  assert.equal(state.paid,false);
}

for(const engine of [chromium,webkit]) test("local agency adopts a newer quiz while keeping both published URLs · "+engine.name(),t=>
  run(t,{engine,scenario:verifyPublishedQuizAdoption}));

async function openAgencyGuide(owner,origin,title,capture) {
  const web=owner.context().browser().browserType()===webkit;
  const size=owner.viewportSize();
  if(web) {
    await owner.setViewportSize({width:375,height:844});
    await owner.emulateMedia({reducedMotion:"reduce"});
  }
  await owner.goto(origin+"/white-label");
  await owner.getByRole("link",{name:"Setup guide",exact:true}).click();
  await owner.waitForURL(url=>url.hash==="#setup");
  const steps=owner.locator("#setup");
  assert.equal(await steps.locator("article").count(),4);
  assert.equal(await steps.getByRole("link",{name:"the workspace",exact:true}).getAttribute("href"),"/workspace");
  assert.equal(await steps.getByRole("link",{name:"Open agency admin"}).getAttribute("href"),"/admin");
  assert.match(await steps.innerText(),/All active creators.*future clients/);
  const single=steps.locator("details");
  await single.locator("summary").focus();
  await owner.keyboard.press("Enter");
  await single.getByRole("link",{name:"Open the sample quiz"}).waitFor();
  if(web) assert.equal(await single.locator("div").evaluate(el=>getComputedStyle(el).animationName),"none");
  assert.ok(await owner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await owner.keyboard.press("Enter");
  await steps.evaluate(el=>el.scrollIntoView({behavior:"instant"}));
  await capture(owner,"seller-guide");
  if(web) {
    await owner.setViewportSize(size);
    await owner.emulateMedia({reducedMotion:"no-preference"});
  }
  await owner.getByRole("link",{name:"Explore the console",exact:true}).click();
  await owner.waitForURL(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Builder").click();
  await owner.getByLabel("Builder name",{exact:true}).fill("Forma Studio");
  await owner.getByLabel("Initials",{exact:true}).fill("FS");
  await button(owner,"Save changes").click();
  await owner.getByText(/Saved. Changes/).waitFor();
  await button(owner,"Templates").click();
  await button(owner,"Customize "+title).click();
  if(title==="Gym trial") {
    await capture(owner,"gym-template");
    assert.match(await owner.getByRole("textbox",{name:"Result 1",exact:true}).inputValue(),/10 am/);
    assert.equal(await owner.getByLabel("All active creators").isChecked(),true);
  }
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+title).waitFor();
}

test("agency owner changes the trial class for one of two gyms through the setup guide",t=>
  run(t,{scenario:verifyGymUpdate}));

async function verifyGymUpdate(owner,bob,origin,open) {
  const title="Gym trial";
  const cedar={tab:bob,user:"Bob",business:"Cedar Fitness",time:"12:30 pm"};
  const peak={tab:await open(1360),user:"Cara",business:"Peak Athletics",time:"10 am"};
  await openAgencyGuide(owner,origin,title,snapshot);
  for(const c of [cedar,peak]) {
    const {tab,user,business}=c;
    await tab.goto(origin+"/workspace");
    await tab.getByText("Continue as "+user).click();
    await button(tab,"Create demo workspace").click();
    await button(tab,"Use "+title).click();
    const field=name=>tab.getByRole("dialog").getByLabel(name,{exact:true});
    c.link="https://book.example.com/"+user.toLowerCase();
    await field("Business name").fill(business);
    await field("Question").fill("What would you like to try at "+business+"?");
    await field("Booking or funnel URL").fill(c.link);
    await button(tab,"Build from template").click();
    await tab.frameLocator('iframe[title="App preview"]').getByText("Try a class",{exact:true}).waitFor();
    await button(tab,"Publish demo").click();
    c.url=origin+await tab.getByRole("link",{name:"Open demo",exact:true}).getAttribute("href");
    c.original=await (await tab.request.get(c.url)).text();
    assert.ok(c.original.includes("10 am") && c.original.includes(c.link));
  }
  assert.notEqual(cedar.url,peak.url);
  await button(owner,"Edit "+title).click();
  const result=owner.getByRole("textbox",{name:"Result 1",exact:true});
  await result.fill((await result.inputValue()).replace("10 am","12:30 pm"));
  await button(owner,"Publish version 2").click();
  await owner.getByText(/Version 2 published/).waitFor();
  await owner.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
    value:{writeText:async text=>{window.quizUrl=text;}}}));
  await button(owner,"Copy quiz link for "+title).click();
  await owner.getByText(/Quiz link copied/).first().waitFor();
  const manager=await bob.context().newPage();
  await manager.goto(await owner.evaluate(()=>window.quizUrl));
  await manager.getByRole("button",{name:/^Open existing quiz.*Cedar Fitness/}).click();
  await button(manager,"Review template update").click();
  const review=manager.getByRole("dialog");
  await button(review,"Use my saved question").click();
  await review.getByRole("checkbox",{name:"I checked the answers and links"}).check();
  await button(review,"Apply changes").click();
  await review.waitFor({state:"hidden"});
  const preview=manager.frameLocator('iframe[title="App preview"]');
  await preview.getByRole("radio",{name:"Try a class"}).check();
  await preview.getByText(/12:30 pm/).waitFor();
  assert.equal(await (await manager.request.get(cedar.url)).text(),cedar.original);
  await button(manager,"Publish demo").click();
  await manager.getByRole("link",{name:"Open demo",exact:true}).waitFor();
  assert.equal(await (await peak.tab.request.get(peak.url)).text(),peak.original);
  for(const c of [cedar,peak]) {
    const client=c===cedar ? manager : c.tab;
    const [visitor]=await Promise.all([client.waitForEvent("popup"),client.getByRole("link",{name:"Open demo",exact:true}).click()]);
    assert.equal(visitor.url(),c.url);
    await visitor.getByText("What would you like to try at "+c.business+"?",{exact:true}).waitFor();
    await visitor.getByRole("radio",{name:"Try a class",exact:true}).check();
    await visitor.getByText("Join the Saturday beginner class at "+c.time,{exact:false}).waitFor();
    await visitor.locator("summary:visible").click();
    assert.equal(await visitor.locator("code:visible").innerText(),c.link);
    await snapshot(visitor,"gym-"+c.user);
    await visitor.close();
  }
  await manager.close();
}

function agencyUpdates(tab) {
  return tab.getByRole("region",{name:"Agency updates",exact:true});
}

test("local agency updates distinguish two quizzes for one business and drop a withdrawn offer",t=>
  run(t,{scenario:verifyMultipleOffers}));

async function verifyMultipleOffers(owner,tab,origin) {
  const titles=["First appointment","Gym trial"], name="Cedar Fitness", question="When would you like to start?";
  await openAgencyGuide(owner,origin,titles[0],snapshot);
  await button(owner,"Customize "+titles[1]).click();
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+titles[1]).waitFor();
  await tab.goto(origin+"/workspace");
  await tab.getByText("Continue as Bob").click();
  await button(tab,"Create demo workspace").click();
  for(const title of titles) {
    await button(tab,"Use "+title).click();
    const field=name=>tab.getByRole("dialog").getByLabel(name,{exact:true});
    await field("Business name").fill(name);
    await field("Question").fill(question);
    await field("Booking or funnel URL").fill("https://book.example.com/cedar");
    await button(tab,"Build from template").click();
    await tab.frameLocator('iframe[title="App preview"]').getByText(question,{exact:true}).waitFor();
    await button(tab,"Your apps").click();
    await button(owner,"Edit "+title).click();
    await owner.getByLabel("Question",{exact:true}).fill("What brings you here today?");
    await button(owner,"Publish version 2").click();
    await button(owner,"Edit "+title).waitFor();
  }
  const before=await browserRead(tab,"/api/workspace");
  await tab.emulateMedia({reducedMotion:"reduce"});
  await tab.reload();
  const updates=agencyUpdates(tab);
  await updates.waitFor();
  assert.equal(await updates.evaluate(el=>getComputedStyle(el).animationName),"none");
  assert.match(await updates.innerText(),/Visitors won’t see changes until you publish/);
  assert.equal(await updates.getByRole("button").count(),2);
  for(const title of titles) assert.equal(await updates.getByText(title,{exact:true}).count(),1);
  await snapshot(tab,"agency-two-updates");
  await updates.getByRole("button").filter({hasText:titles[0]}).click();
  await button(tab,"Review template update").waitFor();
  await tab.getByText("Template v1 · "+titles[0],{exact:true}).waitFor();
  await button(tab,"Your apps").click();
  owner.once("dialog",d=>d.accept());
  await button(owner,"Withdraw "+titles[0]).click();
  await owner.getByText(/Template withdrawn/).waitFor();
  await button(tab,"Refresh templates").click();
  await tab.getByText("1 template available",{exact:true}).waitFor();
  assert.equal(await updates.getByText(titles[0],{exact:true}).count(),0);
  assert.equal(await updates.getByRole("button").count(),1);
  assert.ok((await updates.innerText()).includes(titles[1]));
  const after=await browserRead(tab,"/api/workspace");
  assert.deepEqual(after.apps.map(a=>[a.id,a.jobId]),before.apps.map(a=>[a.id,a.jobId]));
  assert.equal(after.limits.builds,before.limits.builds);
}

async function verifyPublishedQuizAdoption(owner,page,origin,open) {
  const web=page.context().browser().browserType()===webkit;
  const capture=(tab,name)=>snapshot(tab,"quiz-adopt-"+(web?"webkit-":"")+name);
  const title="First appointment", update="Which service would you like to try?";
  const clients=[
    {tab:page,user:"Bob",name:"Cedar Fitness",question:"How can we help you start?",cta:"Choose a class"},
    {tab:await open(1360),user:"Cara",name:"Peak Athletics",question:"When would you like to visit?",cta:"Plan your visit"},
  ];
  const [cedar,peak]=clients, special={cta:"Meet a trainer",destination:"https://book.example.com/intro"};
  const link=tab=>tab.getByRole("link",{name:"Open demo",exact:true});
  const frame=tab=>tab.frameLocator('iframe[title="App preview"]');
  const app=async c=>(await browserRead(c.tab,"/api/workspace")).apps[0];
  const published=async c=>{
    const response=await c.tab.request.get(c.url);
    assert.equal(response.status(),200);
    return response.text();
  };
  await openAgencyGuide(owner,origin,title,capture);
  for(const c of clients) {
    const {tab,user,name,question,cta}=c;
    await tab.goto(origin+"/workspace");
    await tab.getByText("Continue as "+user).click();
    await button(tab,"Create demo workspace").click();
    await button(tab,"Use "+title).click();
    const field=name=>tab.getByRole("dialog").getByLabel(name,{exact:true});
    c.destination="https://book.example.com/"+user.toLowerCase();
    await field("Business name").fill(name);
    await field("Question").fill(question);
    await field("Main button text").fill(cta);
    await field("Booking or funnel URL").fill(c.destination);
    if(c===cedar) {
      await button(tab,"Links by answer").click();
      const first="I’m just exploring";
      await field("Custom link for "+first).check();
      await field("Button text for "+first).fill(special.cta);
      await field("URL for "+first).fill(special.destination);
    }
    await button(tab,"Build from template").click();
    await frame(tab).getByText(question,{exact:true}).waitFor();
    await button(tab,"Publish demo").click();
    c.url=origin+await link(tab).getAttribute("href");
    c.original=await published(c);
    c.before=await app(c);
    assert.ok(c.original.includes(question) && c.original.includes(c.destination));
    assert.equal(c.before.campaign.version,1);
  }
  assert.notEqual(cedar.url,peak.url);
  assert.equal(cedar.before.campaign.id,peak.before.campaign.id);
  const [first,second,third]=cedar.before.campaign.choices, reordered=[second,first,third];
  const beforeLink=(await browserRead(page,"/api/workspace")).limits.builds;
  const copyUpdate=button(owner,"Copy update message for "+title);
  assert.equal(await copyUpdate.count(),0);
  await publishAgentRevision(owner,title,update,reordered,capture);
  // A returning manager should find the revision without receiving a link.
  // Opening the offer only reads the existing app, even on a phone.
  for(const c of clients) {
    const {tab}=c, peer=c===cedar ? peak : cedar;
    await tab.goto("about:blank");
    await tab.goto(origin+"/workspace");
    const panel=agencyUpdates(tab), offer=panel.getByRole("button");
    await offer.waitFor({timeout:6000});
    assert.equal(await offer.count(),1);
    const label=await offer.innerText();
    assert.match(label,/v1 → v2/);
    assert.ok(label.includes(c.name) && label.includes(c.question) && label.includes(title));
    assert.ok(!label.includes(peer.name) && !label.includes(peer.question));
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1));
    await offer.focus();
    await capture(tab,c.user+"-return");
    await tab.keyboard.press("Enter");
    await button(tab,"Review template update").waitFor();
    assert.equal(await tab.getByRole("dialog").count(),0);
    assert.equal((await app(c)).jobId,c.before.jobId);
    assert.equal(await published(c),c.original);
    assert.equal(origin+await link(tab).getAttribute("href"),c.url);
  }
  await owner.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
    value:{writeText:async text=>{window.quizUrl=text;}}}));
  await button(owner,"Copy quiz link for "+title).click();
  await owner.getByText(/Quiz link copied/).first().waitFor();
  const shared=await owner.evaluate(()=>window.quizUrl);
  assert.equal(shared,origin+"/workspace#quiz="+cedar.before.campaign.id+".2");
  await copyUpdate.click();
  await owner.getByText(/Update message copied/).waitFor();
  const message=await owner.evaluate(()=>window.quizUrl);
  const urls=message.match(/https?:\/\/\S+/g);
  assert.deepEqual(urls,[shared]);
  for(const action of ["Open existing quiz","Review template update","Review updated quiz","Resume quiz","Try this quiz"]) {
    assert.ok(message.includes(action),"Missing handoff instruction: "+action);
  }
  assert.match(message,/Local demo only.*same computer/);
  assert.match(message,/payments and publishing are simulated/);
  assert.doesNotMatch(message,/paid edit|invited account/);
  const copy=message.replace(shared,"");
  for(const detail of [title,update,special.destination,...clients.flatMap(c=>[c.name,c.user,c.question,c.destination,c.before.id])]) {
    assert.ok(!copy.includes(detail),"Only the shared link and general directions belong in the update message");
  }
  await owner.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
    value:{writeText:async()=>{throw Error("Clipboard blocked");}}}));
  await copyUpdate.click();
  const manual=owner.getByRole("textbox",{name:"Update message for "+title,exact:true});
  await manual.and(owner.locator("textarea:focus")).waitFor();
  assert.equal(await manual.inputValue(),message);
  assert.ok(await manual.evaluate(el=>el.readOnly && document.activeElement===el &&
    el.selectionStart===0 && el.selectionEnd===el.value.length));
  await capture(owner,"update-message");
  await owner.evaluate(()=>{delete navigator.clipboard;delete window.quizUrl;});
  const region=tab=>tab.getByRole("region",{name:"Quiz from your agency"});
  const existing=tab=>region(tab).getByRole("button",{name:/^Open existing quiz/});
  for(const c of clients) {
    const {tab}=c;
    // A fragment pasted over the editor must leave that editor open.
    // A client opening the link from a message lands on the chooser.
    if(c===peak && !web) {
      await tab.goto(urls[0]);
      await button(tab,"Review template update").waitFor();
      await button(tab,"Your apps").click();
    } else {
      await tab.goto("about:blank");
      await tab.goto(urls[0]);
    }
    await existing(tab).waitFor();
    assert.equal(await agencyUpdates(tab).count(),0);
    assert.equal(await existing(tab).count(),1);
    assert.ok((await existing(tab).innerText()).includes(c.name));
    assert.ok(!(await region(tab).innerText()).includes(c===cedar?peak.name:cedar.name));
    assert.equal(await button(tab,"Start a new copy").count(),1);
    await existing(tab).scrollIntoViewIfNeeded();
    if(c===cedar) await capture(tab,"existing");
    assert.equal(await published(c),c.original);
  }
  await button(peak.tab,"Start a new copy").click();
  await button(peak.tab.getByRole("dialog"),"Cancel").click();
  assert.equal((await browserRead(peak.tab,"/api/workspace")).apps.length,1);
  await existing(page).click();
  await button(page,"Review template update").waitFor();
  const reopened=await browserRead(page,"/api/workspace");
  assert.equal(reopened.apps.length,1);
  assert.equal(reopened.apps[0].id,cedar.before.id);
  assert.equal(reopened.apps[0].jobId,cedar.before.jobId);
  assert.equal(reopened.limits.builds,beforeLink);
  // Keep an ordinary edit in Chromium and a competing adoption in WebKit.
  // Neither may merge destinations into a different set of answers.
  const other=await page.context().newPage();
  other.setDefaultTimeout(12000);
  await other.goto(origin+"/workspace");
  await other.getByRole("heading",{name:cedar.name+" · "+title}).click();
  await button(other,web?"Review template update":"Edit campaign").click();
  const older=other.getByRole("dialog");
  await older.getByLabel("Question",{exact:true}).fill("Keep this question from my other tab?");
  if(web) await older.getByRole("checkbox",{name:"I checked the answers and links"}).check();
  const review=button(page,"Review template update"), dialog=page.getByRole("dialog");
  const field=name=>dialog.getByLabel(name,{exact:true});
  await review.waitFor();
  await review.scrollIntoViewIfNeeded();
  await capture(page,"offer");
  await review.click();
  await dialog.getByRole("heading",{name:"Review template update",exact:true}).waitFor();
  assert.equal(await field("Question").inputValue(),update);
  await capture(page,"mobile");
  await button(dialog,"Cancel").click();
  assert.equal((await app(cedar)).jobId,cedar.before.jobId);
  assert.equal(await published(cedar),cedar.original);
  await review.click();
  await button(dialog,"Use my saved question").click();
  await dialog.getByRole("button",{name:/Use my saved button/}).click();
  assert.equal(await field("Question").inputValue(),cedar.question);
  assert.equal(await field("Main button text").inputValue(),cedar.cta);
  assert.equal(await field("Booking or funnel URL").inputValue(),cedar.destination);
  await button(dialog,"Links by answer").click();
  for(const item of reordered) assert.ok(!await field("Custom link for "+item.label).isChecked());
  await field("Custom link for "+first.label).check();
  await field("Saved button for "+first.label).selectOption("0");
  assert.equal(await field("URL for "+first.label).inputValue(),special.destination);
  await capture(page,"routes");
  const apply=button(dialog,"Apply changes");
  assert.ok(await apply.isDisabled());
  const consent=dialog.getByRole("checkbox",{name:"I checked the answers and links"});
  await consent.check();
  await field("Question").fill("A different question?");
  assert.ok(!await consent.isChecked() && await apply.isDisabled());
  await field("Question").fill(cedar.question);
  await consent.check();
  await apply.scrollIntoViewIfNeeded();
  await capture(page,"confirm");
  await apply.click();
  await dialog.waitFor({state:"hidden"});
  await frame(page).locator("label").first().getByText(second.label,{exact:true}).waitFor();
  const edited=await app(cedar);
  assert.equal(edited.id,cedar.before.id);
  assert.notEqual(edited.jobId,cedar.before.jobId);
  assert.equal(edited.campaign.version,2);
  assert.deepEqual(edited.campaign.routes,[null,special,null]);
  assert.equal(await published(cedar),cedar.original);
  await capture(page,"preview");
  const before=(await browserRead(page,"/api/workspace")).limits.builds;
  await button(older,"Apply changes").click();
  if(!web) await button(older,"Refresh app").click();
  const unsent=older.getByLabel("Your unsent quiz");
  await unsent.waitFor();
  assert.ok((await unsent.inputValue()).includes("Keep this question from my other tab?"));
  if(!web) assert.ok((await unsent.inputValue()).includes(first.label+" → "+special.cta+" · "+special.destination));
  await unsent.scrollIntoViewIfNeeded();
  await capture(other,"conflict");
  await button(older,"Close and refresh").click();
  await older.waitFor({state:"hidden"});
  await button(other,"Edit campaign").click();
  assert.equal(await older.getByLabel("Question",{exact:true}).inputValue(),cedar.question);
  await other.close();
  assert.equal((await browserRead(page,"/api/workspace")).limits.builds,before);
  assert.equal(await published(cedar),cedar.original);
  await button(page,"Publish demo").click();
  assert.equal(origin+await link(page).getAttribute("href"),cedar.url);
  const [visitor]=await Promise.all([page.waitForEvent("popup"),link(page).click()]);
  await visitor.getByText(cedar.question,{exact:true}).waitFor();
  assert.equal(visitor.url(),cedar.url);
  assert.deepEqual(await visitor.locator("label span").allTextContents(),reordered.map(item=>item.label));
  const observed=[];
  for(const item of reordered) {
    const route=item===first ? special : cedar;
    await visitor.getByRole("radio",{name:item.label,exact:true}).check();
    await visitor.getByText(item.result,{exact:true}).waitFor();
    const summary=visitor.locator("summary:visible");
    assert.equal(await summary.innerText(),route.cta);
    await summary.click();
    const address=await visitor.locator("code:visible").innerText();
    assert.equal(address,route.destination);
    observed.push(address);
    if(item===first) await capture(visitor,"visitor");
  }
  // Report the three visited demo routes in the new order. An owner
  // updating the library cannot see either the checklist or this app.
  await button(page,"Review quiz links").click();
  await button(page,"Check a button address").click();
  await button(page,"Published demo").click();
  const check=page.getByRole("form",{name:"Check a button address"});
  for(const [i,address] of observed.entries()) {
    await check.getByLabel("Quiz answer").selectOption(String(i));
    await check.getByLabel("Address from published demo").fill(address);
    await button(check,"Compare address").click();
    await check.getByText(/example address/).waitFor();
  }
  await verifyAgencyCopy(page,"Published demo",observed.map(()=>["Practice only"]),
    "agency-update-note-"+(web?"webkit":"chromium"),2);
  assert.equal((await browserRead(page,"/api/workspace")).limits.builds,before);
  assert.notEqual(await published(cedar),cedar.original);
  assert.equal(await published(peak),peak.original);
  assert.deepEqual((await app(peak)).campaign,peak.before.campaign);
  for(const other of [owner,peak.tab]) assert.equal((await other.request.get(cedar.url)).status(),404);
  // Reopening the same message after publication should reopen the existing
  // app, without offering the update again or starting another build.
  const cedarPublished=await published(cedar);
  const peerBuilds=(await browserRead(peak.tab,"/api/workspace")).limits.builds;
  await page.goto("about:blank");
  await page.goto(urls[0]);
  const same=existing(page), another=button(region(page),"Start a new copy");
  await same.waitFor();
  assert.equal(await same.count(),1);
  const label=(await same.innerText()).replace(/\s+/g," ");
  assert.match(label,/Open existing quiz.*Cedar Fitness.*v2/);
  assert.ok(label.includes(cedar.question));
  assert.equal(await button(region(page),"Try this quiz").count(),0);
  assert.doesNotMatch(await region(page).innerText(),/Review template update|Peak Athletics/);
  assert.ok(await another.isVisible());
  assert.ok(await region(page).getByRole("button").first().and(same).isVisible());
  assert.ok(await another.evaluate(el=>getComputedStyle(el).borderTopColor!=="rgba(0, 0, 0, 0)"));
  await same.focus();
  await same.scrollIntoViewIfNeeded();
  await capture(page,"same-version");
  await page.keyboard.press("Enter");
  await frame(page).getByText(cedar.question,{exact:true}).waitFor();
  assert.equal(origin+await link(page).getAttribute("href"),cedar.url);
  assert.equal(await button(page,"Review template update").count(),0);
  await peak.tab.goto(shared.slice(0,-1)+"1");
  await region(peak.tab).getByText("This quiz link is unavailable.").waitFor();
  assert.equal(await existing(peak.tab).count(),0);
  for(const c of clients) {
    await c.tab.goto("about:blank");
    await c.tab.goto(origin+"/workspace");
    await c.tab.getByRole("heading",{name:c.before.name,exact:true}).waitFor();
    if(c===peak) await agencyUpdates(c.tab).waitFor();
    assert.equal(await agencyUpdates(c.tab).count(),c===cedar ? 0 : 1);
    const current=await browserRead(c.tab,"/api/workspace");
    const expected=c===cedar ? edited : peak.before;
    assert.equal(current.apps.length,1);
    assert.equal(current.apps[0].id,c.before.id);
    assert.equal(current.apps[0].jobId,expected.jobId);
    assert.deepEqual(current.apps[0].campaign,expected.campaign);
    assert.equal(current.limits.builds,c===cedar ? before : peerBuilds);
    assert.equal(await published(c),c===cedar ? cedarPublished : peak.original);
  }
}

async function publishAgentRevision(owner,title,question,choices,capture) {
  const report=async()=> (await browserRead(owner,"/api/operator")).templates;
  const library=await report(), source=library.find(t=>t.title===title);
  const content={title:"Agency draft",question,headline:source.headline,choices:choices ?? source.choices,cta:source.cta};
  const buffer=execFileSync(process.execPath,[join(import.meta.dirname,"../scripts/agent-quiz.mjs")],{input:JSON.stringify(content)});
  const [picker]=await Promise.all([
    owner.waitForEvent("filechooser"),button(owner,"Update from file for "+title).click(),
  ]);
  await picker.setFiles({name:"next.quiz.json",mimeType:"application/json",buffer});
  await owner.getByRole("heading",{name:"Review file update · v1"}).waitFor();
  assert.equal(await owner.getByLabel("Template name").inputValue(),title);
  assert.equal(await owner.getByLabel("Template name").isEditable(),false);
  const keep=owner.getByRole("checkbox",{name:"Keep current audience"});
  const publish=button(owner,"Publish version 2");
  assert.ok(await publish.isDisabled());
  await owner.locator("#template-review").getByText(question,{exact:true}).waitFor();
  await keep.check();
  await owner.getByLabel("Question",{exact:true}).fill(question+" ");
  assert.equal(await keep.isChecked(),false);
  await owner.getByLabel("Question",{exact:true}).fill(question);
  await keep.check();
  await publish.scrollIntoViewIfNeeded();
  if(capture) await capture(owner,"file");
  assert.deepEqual(await report(),library);
  await publish.click();
  await owner.getByText(/Version 2 published/).waitFor();
  const after=await report();
  assert.deepEqual(after,library.map(t=>t.id===source.id?{...t,question,choices:content.choices,version:2}:t));
}

test("local agency checks file updates in a full library and stops when another tab expands the audience",t=>
  run(t,{scenario:verifyFileUpdateAudience}));

async function verifyFileUpdateAudience(owner,bob,origin,open) {
  const title="First appointment", next="Which class should we prepare for your visit?";
  const report=()=>browserRead(owner,"/api/operator");
  const box=(tab,id)=>tab.getByRole("checkbox",{name:new RegExp(id)});
  const keep=owner.getByRole("checkbox",{name:"Keep current audience",exact:true});
  const publish=button(owner,"Publish version 2");
  async function enter(page,name) {
    await page.goto(origin+"/workspace");
    await page.getByText("Continue as "+name,{exact:true}).click();
    await button(page,"Create demo workspace").click();
    await button(page,"Build app").waitFor();
    return (await browserRead(page,"/api/workspace")).user.id;
  }
  const first=await enter(bob,"Bob"), second=await enter(await open(1360),"Cara");
  assert.notEqual(first,second);
  await owner.goto(origin+"/admin");
  await button(owner,"Explore as Alice").click();
  await button(owner,"Templates").click();
  await button(owner,"Customize "+title).click();
  await owner.getByLabel("Selected creators").check();
  await box(owner,first).check();
  await button(owner,"Publish template").click();
  await button(owner,"Edit "+title).waitFor();
  const initial=await report();
  const {id,version,recipients,...content}=initial.templates[0];
  assert.deepEqual(recipients,[first]);
  assert.equal(version,1);

  // Fill the library through ordinary Admin writes. A revision must use
  // the selected template's existing slot, even when no slots remain.
  const me=(await browserRead(owner,"/api/customer/me")).user;
  await owner.evaluate(async({user,revision,content})=>{
    for(let i=1;i<25;i++) {
      const response=await fetch("/api/operator",{method:"POST",
        headers:{"Content-Type":"application/json","X-Open-Overskill-Customer":user},
        body:JSON.stringify({action:"template",revision,recipients:null,content:{...content,title:"Agency sample "+i}})});
      if(!response.ok) throw new Error("Unable to prepare template "+i);
      revision=(await response.json()).revision;
    }
  },{user:me.id,revision:initial.revision,content});
  await owner.reload();
  await button(owner,"Templates").click();
  assert.ok(await button(owner,"Import quiz").isDisabled());
  assert.ok(await button(owner,"Make a copy of "+title).isDisabled());
  const full=await report();
  assert.equal(full.templates.length,25);
  const writes=[];
  owner.on("request",req=>{
    if(req.method()==="POST" && new URL(req.url()).pathname==="/api/operator") writes.push(req.postDataJSON());
  });
  async function review(question) {
    const [picker]=await Promise.all([
      owner.waitForEvent("filechooser"),button(owner,"Update from file for "+title).click(),
    ]);
    const file={format:"open-overskill-quiz",version:1,content:{...content,question}};
    await picker.setFiles({name:"agent-revision.quiz.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(file))});
    await owner.getByRole("heading",{name:"Review file update · v1",exact:true}).waitFor();
    assert.equal(await owner.locator('input[name="audience"]').count(),0);
    if(question===content.question) {
      assert.equal(await keep.count(),0);
      await owner.getByText(/wording already matches/).waitFor();
      return;
    }
    await keep.waitFor();
    assert.equal(await keep.isChecked(),false);
    assert.ok(await publish.isDisabled());
    await keep.check();
  }
  const [invalid]=await Promise.all([
    owner.waitForEvent("filechooser"),button(owner,"Update from file for "+title).click(),
  ]);
  await invalid.setFiles({name:"invalid.json",mimeType:"application/json",buffer:Buffer.from("{}")});
  await owner.getByRole("article").filter({hasText:title}).getByRole("alert").waitFor();
  assert.equal(writes.length,0);
  await review(content.question);
  assert.ok(await publish.isDisabled());
  await button(owner,"Cancel").click();
  await review(next);
  const impact=owner.locator("#template-review");
  await impact.getByText("Kept · 1").waitFor();
  await impact.getByText(next,{exact:true}).waitFor();
  assert.ok(await publish.isEnabled());
  assert.equal(writes.length,0);
  assert.deepEqual((await report()).templates,full.templates);

  // The other tab changes the audience without changing the quiz version.
  const tab=await owner.context().newPage();
  try {
    await tab.goto(origin+"/admin");
    await button(tab,"Templates").click();
    await button(tab,"Edit "+title).click();
    await box(tab,second).check();
    await button(tab,"Share version 1").click();
    await tab.getByText(/Version 1 shared/).waitFor();
  } finally { await tab.close(); }
  const shared=await report();
  const target=shared.templates.find(t=>t.id===id);
  assert.deepEqual([...target.recipients].sort(),[first,second].sort());
  assert.deepEqual(target,{...initial.templates[0],recipients:target.recipients});
  await publish.click();
  await button(owner,"Review latest template").click();
  await owner.getByRole("heading",{name:"The audience changed"}).waitFor();
  assert.ok(await publish.isDisabled());
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].recipients,[first]);
  assert.equal(writes[0].id,id);
  assert.deepEqual((await report()).templates,shared.templates);
  await snapshot(owner,"quiz-file-audience-changed");

  // The owner can deliberately reopen the same file for the new audience.
  await button(owner,"Cancel").click();
  await review(next);
  await impact.getByText("Kept · 2").waitFor();
  await publish.click();
  await owner.getByText(/Version 2 published/).waitFor();
  assert.equal(writes.length,2);
  const final=await report();
  assert.equal(final.templates.length,25);
  assert.deepEqual(final.templates.find(t=>t.id===id),{...target,question:next,version:2});
  assert.deepEqual(final.templates.filter(t=>t.id!==id),full.templates.filter(t=>t.id!==id));
}
