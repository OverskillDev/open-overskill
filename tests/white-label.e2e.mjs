// Run against a production build. Only ephemeral loopback services and synthetic identities.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer as https } from "node:https";
import { createServer as tcp } from "node:net";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function listen(server) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return server.address().port;
}
const encode = data=>Buffer.from(JSON.stringify(data)).toString("base64url");
const button = (page,name)=>page.getByRole("button",{name,exact:true});
const snapshot = async (page,name)=>{
  if(process.env.WHITE_LABEL_SHOTS) await page.screenshot({path:join(process.env.WHITE_LABEL_SHOTS,name+".png")});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),name+" overflows");
};

async function run(t,fixture) {
  const dir=mkdtempSync(join(tmpdir(),"white-label-browser-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const temp=tcp(); const port=await listen(temp); temp.close();
  const origin="http://127.0.0.1:"+port;
  const env={PATH:process.env.PATH,HOME:dir,NEXT_TELEMETRY_DISABLED:"1",OPEN_OVERSKILL_ORIGIN:origin,
    OPEN_OVERSKILL_DATA_DIR:join(dir,"db"), OVERSKILL_LIVE_ENABLED:"0", OVERSKILL_MOCK:"1"};
  const state={calls:[],paid:false,created:0,builds:0,publishes:0, errors:[], status:"contact_sales"};
  if(fixture) {
    const cert=join(dir,"cert.pem"), key=join(dir,"key.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1","-keyout",key,"-out",cert],{stdio:"pipe"});
    const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
    const jwk={...publicKey.export({format:"jwk"}),kid:"fixture",use:"sig",alg:"RS256"};
    const purchaseId=randomUUID();
    const appId="app-demo";
    let auth;
    const service=https({key:readFileSync(key),cert:readFileSync(cert)}, async(req,res)=>{
      const send=(obj,code=200)=>{ res.writeHead(code,{"Content-Type":"application/json"}); res.end(JSON.stringify(obj)); };
      try {
        const url=new URL(req.url,issuer), path=url.pathname;
        let raw=""; for await(const chunk of req) raw+=chunk;
        if (path==="/.well-known/openid-configuration") return send({issuer,authorization_endpoint:issuer+"/authorize",token_endpoint:issuer+"/token",jwks_uri:issuer+"/jwks",response_types_supported:["code"],subject_types_supported:["public"],id_token_signing_alg_values_supported:["RS256"],code_challenge_methods_supported:["S256"]});
        if (path==="/authorize") {
          auth=url.searchParams;
          assert.equal(auth.get("redirect_uri"),origin+"/api/customer/callback");
          res.writeHead(302,{Location:auth.get("redirect_uri")+"?code=test&state="+auth.get("state")});return res.end();
        }
        if (path==="/jwks") return send({keys:[jwk]});
        if (path==="/token") {
          const params=new URLSearchParams(raw),now=Math.floor(Date.now()/1000);
          assert.equal(createHash("sha256").update(params.get("code_verifier")).digest("base64url"),auth.get("code_challenge"));
          if(auth.has("max_age")) { assert.equal(auth.get("max_age"),"0"); assert.equal(auth.get("prompt"),"login"); }
          const payload=encode({iss:issuer,sub:"owner",aud:"client",iat:now,exp:now+300,auth_time:state.stale?now-700:now,nonce:auth.get("nonce"),email:"owner@example.invalid",email_verified:true,name:"Riley"});
          const base=encode({alg:"RS256",kid:"fixture"})+"."+payload;
          return send({access_token:"test",token_type:"Bearer",expires_in:300,id_token:base+"."+sign("RSA-SHA256",Buffer.from(base),privateKey).toString("base64url")});
        }
        const endpoint=path.replace(/^\/api\/v1\//,"");
        state.calls.push(endpoint);
        assert.equal(req.headers["x-api-key"],endpoint.startsWith("partner/")?"parent-fixture":state.renewed?"renewed-fixture":"child-fixture");
        const body=raw?JSON.parse(raw):{};
        if(endpoint==="partner/white_label") return send({version:1,team_id:45,plan:state.status==="contact_sales"?null:"ultra",status:state.status,entitled:state.status!=="contact_sales",provisioning_enabled:state.status==="active",upgrade_url:"https://www.overskill.com/account/billing"});
        if(endpoint==="partner/creators/capabilities") return send({creator_identity:{version:1,key_recovery:"compare_and_swap",key_renewal:"expired_only",onboarding_profile:"api_creator_paid_v1"}});
        if(endpoint==="partner/teams") {
          assert.equal(body.expected_onboarding_profile,"api_creator_paid_v1");
          assert.equal(body.user_email,"owner@example.invalid"); assert.equal(body.api_key_scope,"read_write");
          assert.equal(++state.created,1);
          state.expires=Date.now()+20000;
          state.external=body.external_creator_id;
          return send({team:{id:78},creator:{id:21,external_creator_id:state.external},api_key:{id:90,key:"child-fixture",scope:"read_write",expires_at:new Date(state.expires).toISOString()}},201);
        }
        if(endpoint==="partner/creators/21/renew_api_key") {
          assert.equal(req.method,"POST");
          assert.ok(!state.renewed && Date.now()>=state.expires);
          assert.deepEqual(body,{expected_key_id:90,external_creator_id:state.external,user_email:"owner@example.invalid"});
          state.renewed=true;
          return send({replayed:false,team:{id:78},creator:{id:21,external_creator_id:state.external},
            api_key:{id:91,key:"renewed-fixture",scope:"read_write",expires_at:new Date(Date.now()+86400000).toISOString(),recovery_required:false}});
        }
        if(endpoint==="creator_usage") return send({},404);
        if(endpoint==="usage") return send({team_id:78,credits:{balance:state.paid?1000-state.builds:0}});
        if(endpoint==="creator_credit_pack_checkouts/capabilities") return send({available:true,version:"creator-credit-packs-v1",packs:[{id:"fixture",name:"Sample pack",total_credits:1000,price_cents:1000}]});
        if(endpoint.startsWith("creator_credit_pack_checkouts")) {
          if(req.method==="POST") {
            assert.ok(req.headers["idempotency-key"]);
            assert.deepEqual(body,{pack_id:"fixture",expected_price_cents:1000,expected_total_credits:1000});
          } else assert.ok(endpoint.endsWith("/"+purchaseId));
          return send({purchase:{id:purchaseId,pack_id:"fixture",total_credits:1000,price_cents:1000,currency:"usd",checkout_state:"open",purchase_status:state.paid?"completed":"pending",credits_granted:state.paid,checkout_url:state.paid?null:"https://whop.com/checkout/fixture"}});
        }
        if(endpoint==="generation_queue") {
          assert.ok(state.paid); assert.equal(body.partner_attribution.display_name,"Juniper Studio");
          assert.equal(body.partner_attribution.show_attribution,true); assert.match(body.partner_context,/Wide margins/);
          if(state.builds) assert.equal(body.app_id,appId);
          return send({app_id:appId,job_id:"job"+(++state.builds)},202);
        }
        if(endpoint.startsWith("generation_queue/")) {
          const job_id=endpoint.split("/")[1];
          return send({job_id,app_id:appId,messages:[],status:"completed",progress:100,app:{id:appId,status:"generated",name:"Garden planner",preview_url:"https://preview.example.invalid/"}});
        }
        if(endpoint==="managed_apps/"+appId+"/deploy") {
          assert.equal(body.track_deployment,true); state.publishes++;
          return send({deployment_id:56,tracking:"request-v1"},202);
        }
        if(endpoint==="managed_apps/"+appId+"/status"){
          const wanted=url.searchParams.get("deployment_id");
          if(wanted) assert.equal(wanted,"56");
          return send({app_id:appId,capabilities:{deployment_tracking:"request-v1"},deployment:wanted?{id:56,environment:"production",status:"deployed",deployed_at:new Date().toISOString()}:null,urls:{production:"https://published.example.invalid/"}});
        }
        throw new Error("Unexpected fixture request "+path);
      } catch(e) { state.errors.push(e.message); send({},500); }
    });
    const issuer="https://127.0.0.1:"+await listen(service);
    t.after(()=>{service.closeAllConnections();service.close();});
    Object.assign(env,{NODE_EXTRA_CA_CERTS:cert,OVERSKILL_MOCK:"0",OVERSKILL_LIVE_ENABLED:"1",OVERSKILL_API_BASE:issuer,
      OPEN_OVERSKILL_ENCRYPTION_KEY:randomBytes(32).toString("base64"), OPEN_OVERSKILL_OPERATOR_TOKEN:randomBytes(32).toString("hex"),
      OPEN_OVERSKILL_OIDC_ISSUER:issuer,OPEN_OVERSKILL_OIDC_CLIENT_ID:"client", OPEN_OVERSKILL_OIDC_CLIENT_SECRET:"fixture",
      OVERSKILL_PARTNER_API_KEY:"parent-fixture",OPEN_OVERSKILL_PARENT_TEAM_ID:"45",OPEN_OVERSKILL_ADMIN_SUBJECT:"owner"});
  }
  assert.ok(existsSync(".next/BUILD_ID"),"Run npm run build first");
  const server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{env,stdio:["ignore","ignore","inherit"]});
  t.after(()=>{server.kill();});
  for(let i=0;i<150;i++) {
    if(server.exitCode!==null) throw new Error("Local test server stopped");
    if(await fetch(origin+"/api/customer/me").then(r=>r.ok).catch(()=>false)) break;
    await delay(150);
  }
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  async function open(width) {
    const ctx=await browser.newContext({ignoreHTTPSErrors:true,reducedMotion:"reduce",viewport:{width,height:920}});
    await ctx.route("**/*",route=>{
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
  let page=owner;
  try {
    await owner.goto(origin+"/white-label");
    await snapshot(owner,"offer");
    await owner.getByRole("link",{name:"Explore the console"}).click();
    if(fixture) {
      await owner.getByText("Sign in securely").click();
      await owner.getByText("Choose an eligible operator plan").waitFor();
      assert.equal(await owner.getByText("Review Ultra").getAttribute("href"),"https://www.overskill.com/account/billing");
      state.status="approval_required"; await owner.reload();
      await owner.getByText(/Activation is pending/).waitFor();
      state.status="active"; await owner.reload();
    } else await button(owner,"Explore as Alice").click();
    await owner.getByText("Start with a template").click();
    await button(owner,"Creative studio").click();
    assert.equal(await owner.getByLabel("Assistant name").inputValue(),"Indigo");
    await owner.getByText("Start with a template").click();
    await owner.getByLabel("Builder name").fill("Juniper Studio");
    await owner.getByLabel("Initials").fill("JS");
    await owner.getByLabel("Assistant name").fill("Fern");
    await owner.getByLabel("Sign-in headline").fill("What will you grow today?");
    await owner.getByLabel("Design instructions").fill("Wide margins");
    assert.ok(!(await owner.locator("body").innerText()).includes("parent-fixture"));
    await owner.getByLabel("Support email").fill("team@example.invalid");
    await button(owner,"lagoon").click();
    await button(owner,"Save changes").click();
    await owner.getByText(/Saved. Changes/).waitFor();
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
      await page.getByText("What will you grow today?").waitFor();
      await snapshot(page,"mobile");
      await page.evaluate(()=>document.documentElement.classList.remove("dark"));
      await snapshot(page,"mobile-light");
      await page.getByText("Continue as Bob").click();
      await button(page,"Create demo workspace").waitFor();
      assert.equal((await page.request.get(origin+"/api/operator")).status(),403);
      await owner.reload(); await button(owner,"Creators").click();
      await button(owner,"Pause").click(); await button(owner,"Resume").waitFor();
      await button(page,"Create demo workspace").click();
      await page.getByText(/New actions are paused/).waitFor();
      await button(owner,"Resume").click(); await button(owner,"Pause").waitFor();
      await snapshot(owner,"creators");
      await button(page,"Create demo workspace").click();
      await page.setViewportSize({width:1360,height:920});
    } else {
      await owner.getByText("Open builder").click();
      await button(page,"Create workspace").click();
      await button(page,"Buy existing pack").waitFor();
      await snapshot(page,"credits");
      await button(page,"Buy existing pack").click();
      await page.getByText("Continue on Whop").waitFor();
      assert.equal(await page.getByText("Continue on Whop").getAttribute("href"),"https://whop.com/checkout/fixture");
      assert.equal(state.builds,0);
      state.paid=true;
      await button(page,"Refresh purchase").click();
    }
    await page.getByLabel("Describe your new app").fill("Garden planner");
    await button(page,"Build app").click();
    const publish=button(page,fixture?"Publish":"Publish demo");
    await page.locator("iframe").first().waitFor();
    if(fixture) await page.frameLocator("iframe").first().getByText("Fixture preview").waitFor();
    await page.locator("#edit-prompt").fill("Add a calendar");
    await button(page,"Send app changes").click();
    await page.getByText("Add a calendar",{exact:true}).first().waitFor();
    await publish.click();
    await page.getByText(fixture?"Your app is published.":/Demo publishing complete/).waitFor();
    await snapshot(page,fixture?"tracked":"demo");
    if(fixture) {
      assert.equal(state.builds,2); assert.equal(state.publishes,1);
      assert.equal(state.calls.filter(p=>p==="creator_credit_pack_checkouts").length,1);
      assert.equal(await page.getByText("Open app",{exact:true}).first().getAttribute("href"),"https://published.example.invalid/");
    }
    await button(page,"Sign out").click();
    await page.getByText(fixture?"Continue securely":"Continue as Bob").click();
    await page.getByRole("button",{name:/Garden planner/}).waitFor();
    if(fixture) {
      await delay(Math.max(0,state.expires-Date.now()+150));
      await page.reload();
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
      assert.doesNotMatch(await (await page.request.get(origin+"/api/workspace")).text(),/renewed-fixture|parent-fixture|child-fixture/);
    }
    if(!fixture) {
      await owner.goto(origin+"/workspace");
      await button(owner,"Create demo workspace").waitFor();
      assert.equal(await owner.getByText("Garden planner").count(),0);
    }
    await page.goto(origin+"/help"); await page.getByText("team@example.invalid").waitFor();
    assert.deepEqual(state.errors,[]);
  } catch(e) {
    t.diagnostic(JSON.stringify({errors:state.errors,calls:state.calls.slice(-8),screen:(await page.locator("body").innerText()).slice(0,1150)}));
    throw e;
  }
}
test("local operator, isolated mobile creator, pause, build, edit, preview, publish and return",t=>run(t,false));
test("loopback OIDC, simulated plan and pack confirmation, creator-funded build and exact publish",t=>run(t,true));
