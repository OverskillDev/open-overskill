// Local production-build test. No discovery, external service or live credential.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { request } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

test("dedicated builder edge excludes the showcase, sandbox, proxy aliases and replaced storage", async t => {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "hosted-edge-")));
  const directory = join(home, "private");
  mkdirSync(directory, { mode:0o700 });
  const host = "build.agency.test";
  const origin = "https://" + host;
  const env = {
    PATH:process.env.PATH, HOME:home, NODE_ENV:"production", PORT:String(port),
    OVERSKILL_API_BASE:"https://www.overskill.com", OVERSKILL_PARTNER_API_KEY:"edge-example-only",
    OVERSKILL_MOCK:"0", OVERSKILL_LIVE_ENABLED:"1", OVERSKILL_PARTNER_EMBED_ORIGINS:origin, OVERSKILL_PARTNER_SLUG:"test-studio",
    OPEN_OVERSKILL_HOSTED:"1", OPEN_OVERSKILL_ORIGIN:origin, OPEN_OVERSKILL_DATA_DIR:directory,
    OPEN_OVERSKILL_ENCRYPTION_KEY:randomBytes(32).toString("base64"),
    OPEN_OVERSKILL_OPERATOR_TOKEN:randomBytes(32).toString("hex"),
    OPEN_OVERSKILL_OIDC_ISSUER:"https://identity.agency.test", OPEN_OVERSKILL_OIDC_CLIENT_ID:"fixture",
    OPEN_OVERSKILL_CREATOR_SUBJECTS:'["first","second"]', OPEN_OVERSKILL_ADMIN_SUBJECT:"owner",
    OPEN_OVERSKILL_PARENT_TEAM_ID:"45",
  };
  const cli = "scripts/hosted.mjs";
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    rmSync(home, {force:true, recursive:true});
  });
  function get(path, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request({host:"127.0.0.1", port, path, agent:false,
        headers:{host, "x-forwarded-proto":"https", ...headers}}, res => {
        let body = "";
        res.on("data", chunk => { body += chunk; });
        res.on("end", () => resolve({status:res.statusCode, headers:res.headers, body}));
      });
      req.on("error", reject);
      req.end();
    });
  }
  execFileSync(process.execPath,[cli,"init"],{env});
  async function start() {
    server = spawn(process.execPath,[cli,"start"],{env, stdio:["ignore","ignore","inherit"]});
    for (let i=0; i<100; i++) {
      assert.equal(server.exitCode,null);
      if (await get("/healthz").then(r => r.status === 200).catch(() => false)) return;
      await delay(150);
    }
    throw new Error("Local hosted process did not start");
  }
  await start();
  const db = new DatabaseSync(join(directory,"customers-live.sqlite"));
  try {
    for (const [id,state] of [["first","provisioning"],["second","recovery_required"]]) {
      db.prepare("INSERT INTO customers VALUES(?,?,?,?,?,1,?,'live',?)")
        .run(id,env.OPEN_OVERSKILL_OIDC_ISSUER,id,"synthetic-"+id,id+"@example.invalid",id,new Date().toISOString());
      db.prepare("INSERT INTO customer_creators VALUES(?,?,NULL,?)").run(id,state,new Date().toISOString());
    }
    for (const kind of ["credential-recovery","app-write","checkout"])
      db.prepare("INSERT INTO customer_operations VALUES('second',?,?,?)").run(kind,"test-"+kind,new Date().toISOString());
    const status=()=>db.prepare("SELECT state FROM customer_creators WHERE user_id='first'").get().state;
    const locks=()=>db.prepare("SELECT kind FROM customer_operations ORDER BY kind").all().map(r=>r.kind);
    // Even a second host with another listener must leave active work alone.
    execFileSync(process.execPath,[cli,"check"],{env});
    const second=spawnSync(process.execPath,[cli,"start"],{env:{...env,PORT:String(port===3579?3580:3579)},timeout:10000,encoding:"utf8"});
    assert.ifError(second.error);
    assert.equal(second.status,1);
    assert.deepEqual(JSON.parse(second.stdout),{ok:false,reason:"hosted_session_unavailable"});
    assert.equal(status(),"provisioning");
    assert.deepEqual(locks(),["app-write","checkout","credential-recovery"]);
    const exited=once(server,"exit");
    server.kill("SIGKILL");
    assert.deepEqual(await exited,[null,"SIGKILL"]);
    execFileSync(process.execPath,[cli,"check"],{env});
    assert.equal(status(),"provisioning");
    await start();
    assert.equal(status(),"recovery_required");
    assert.deepEqual(locks(),["app-write","checkout","credential-review"]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM customer_creators WHERE encrypted IS NOT NULL").get().n,0);
  } finally { db.close(); }
  const health = await get("/healthz");
  assert.equal(health.status, 200);
  assert.equal(health.body, "");
  assert.equal(health.headers["cache-control"],"no-store");
  const homePage = await get("/?example=agency");
  assert.equal(homePage.status,307);
  assert.equal(homePage.headers.location,"/workspace");
  const guide = await get("/guide?example=agency");
  assert.equal(guide.status,307);
  assert.equal(guide.headers.location,"/white-label#setup");
  assert.equal(guide.headers["referrer-policy"],"no-referrer");
  assert.equal(guide.headers["cache-control"],"no-store");
  for (const path of ["/briefing","/api/briefing","/api/config","/api/customer/demo","/api/generate","/api/auth",
    "/api/workspace/quiz-draft/someone","/api/workspace/quiz-drafts","/CUSTOMER_AUTH.md","/WHITE_LABEL.md",
    "/api/session","/builder","/examples/minimal","/share.png","/_next/static/../../guide","/api/workspace/../config"]) {
    assert.equal((await get(path)).status,404,path);
  }
  for (const headers of [{host:"openoverskill.com","x-forwarded-host":host}, {host:"127.0.0.1:"+port},
    {"x-forwarded-proto":"http"}, {"x-forwarded-proto":"https,http"}]) {
    assert.equal((await get("/api/customer/me",headers)).status,403);
  }
  const me = await get("/api/customer/me",{"x-forwarded-host":"spoof.invalid"});
  assert.equal(me.status,200);
  assert.deepEqual(JSON.parse(me.body),{authenticated:false, mode:"live", demoAvailable:false, loginAvailable:true});
  assert.equal((await get("/api/customer/me",{origin:"https://other.agency.test"})).status,403);
  assert.equal((await get("/api/operator")).status,401);
  // The exact route is present but only the authenticated POST can open a save.
  assert.equal((await get("/api/workspace/quiz-draft")).status,405);
  // A build made without hosted configuration must render the live operator
  // instructions at runtime, with no links to local-only demo routes.
  const destination = new URL(guide.headers.location,origin);
  const offer = await get(destination.pathname);
  assert.equal(offer.status,200);
  assert.match(offer.body,/Check your access/);
  assert.doesNotMatch(offer.body,/Open Admin as Alice/);
  assert.match(offer.body,/href="#setup">Quickstart/);
  assert.ok(offer.body.includes('id="'+destination.hash.slice(1)+'"'));
  assert.match(offer.body,/Connect an existing product/);
  assert.match(offer.body,/WHITE_LABEL\.md/);
  assert.match(offer.body,/CUSTOMER_AUTH\.md/);
  assert.doesNotMatch(offer.body,/open-overskill\/blob\/main\//);
  const localLinks = new Set([...offer.body.matchAll(/<a\b[^>]*\bhref="(\/[^"]*)"/g)].map(match=>match[1]));
  assert.deepEqual(localLinks,new Set(["/workspace","/white-label","/admin","/help"]));
  for (const path of localLinks) assert.equal((await get(path)).status,200,path);
  const page = await get("/workspace");
  assert.equal(page.status,200);
  assert.equal(page.headers["x-frame-options"],"DENY");
  for (const secret of [env.OPEN_OVERSKILL_ENCRYPTION_KEY, env.OVERSKILL_PARTNER_API_KEY,
    env.OPEN_OVERSKILL_OPERATOR_TOKEN, env.OPEN_OVERSKILL_CREATOR_SUBJECTS]) assert.ok(!page.body.includes(secret));
  renameSync(directory,join(home,"original"));
  mkdirSync(directory,{mode:0o700});
  for (const path of ["/healthz","/workspace","/api/customer/me"]) assert.equal((await get(path)).status,503,path);
  assert.equal(existsSync(join(directory,"customers-live.sqlite")),false);
});
