const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const { createHash, createHmac, randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");

const origin = "https://builder.example.invalid";
const campaign = JSON.stringify({
  title: "Private campaign fixture", headline: "Plan your campaign", question: "When do you launch?",
  choices: [{ label: "Today", result: "Start now" }, { label: "Later", result: "Book a call" }],
  cta: "Learn more",
});

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hosted-private-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = join(home, "review");
  for (const name of ["scripts/hosted.mjs", "scripts/draft-listener.mjs", "scripts/hosted-snapshot.mjs", "scripts/check-restore.mjs",
    "scripts/load-pilot-rules.mjs", "lib/pilot-security.ts",
    "lib/operation-receipt.ts", "lib/customer-store.ts", "lib/customer-configuration.ts"]) {
    fs.cpSync(join(__dirname, "..", name), join(root, name));
  }
  fs.symlinkSync(join(__dirname, "..", "node_modules"), join(root, "node_modules"), "dir");
  const dir = join(home, "agency");
  fs.mkdirSync(dir, { mode: 0o700 });
  const file = join(dir, "customers-live.sqlite");
  // No inherited provider settings, local .env files, credentials or application data.
  const config = {
    PATH: process.env.PATH, HOME: home, NODE_ENV: "production", PORT: "3033",
    OVERSKILL_MOCK: "0", OPEN_OVERSKILL_HOSTED: "1", OPEN_OVERSKILL_ORIGIN: origin,
    OVERSKILL_LIVE_ENABLED: "1", OVERSKILL_API_BASE: "https://www.overskill.com",
    OVERSKILL_PARTNER_API_KEY: "private-fixture-key", OVERSKILL_PARTNER_EMBED_ORIGINS: origin,
    OVERSKILL_PARTNER_SLUG: "fixture-studio",
    OPEN_OVERSKILL_OPERATOR_TOKEN: randomBytes(32).toString("hex"),
    OPEN_OVERSKILL_DATA_DIR: dir, OPEN_OVERSKILL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    OPEN_OVERSKILL_OIDC_ISSUER: "https://identity.example.invalid",
    OPEN_OVERSKILL_OIDC_CLIENT_ID: "fixture-client-id", OPEN_OVERSKILL_OIDC_CLIENT_SECRET: "fixture-secret",
    OPEN_OVERSKILL_PARENT_TEAM_ID: "712345678", OPEN_OVERSKILL_ADMIN_SUBJECT: "fixture-admin",
    OPEN_OVERSKILL_CREATOR_SUBJECTS: JSON.stringify(["fixture-first", "fixture-second"]),
  };
  const sensitive = [home, "fixture-", "example.invalid", "Private campaign fixture",
    config.OPEN_OVERSKILL_OPERATOR_TOKEN, config.OPEN_OVERSKILL_ENCRYPTION_KEY, config.OPEN_OVERSKILL_PARENT_TEAM_ID];
  function assertRedacted(output, extra = []) {
    for (const value of [...sensitive, ...extra]) assert.ok(!value || !output.includes(value), "Private configuration or stored data leaked");
  }
  function run(action, expected, overrides = {}, ...args) {
    const env = { ...config, ...overrides };
    const result = spawnSync(process.execPath, ["scripts/hosted.mjs", action, ...args], {
      cwd: root, env, encoding: "utf8", timeout: 15_000,
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assertRedacted(output, [env.OPEN_OVERSKILL_OPERATOR_TOKEN, env.OPEN_OVERSKILL_ENCRYPTION_KEY, env.OPEN_OVERSKILL_PARENT_TEAM_ID]);
    const report = JSON.parse(result.stdout);
    assert.equal(result.status, expected ? 0 : 1, action + " " + Object.keys(overrides).join(", ") + " " + (report.reason || ""));
    assert.equal(report.ok, expected);
    if (expected) assert.equal(report.command, action);
    else {
      const guided = args.at(-1) === "--agency-pilot" && ["verify","init"].includes(action) &&
        ["operator_plan_inactive","operator_activation_pending"].includes(report.reason);
      assert.deepEqual(Object.keys(report).sort(), guided ? ["nextAction", "ok", "reason"] : ["ok", "reason"]);
      assert.match(report.reason, /^[a-z0-9_]+$/);
    }
    return report;
  }
  function query(fn) {
    assert.ok(fs.existsSync(file));
    const db = new DatabaseSync(file);
    try { return fn(db); } finally { db.close(); }
  }
  return { home, root, config, dir, file, sensitive, assertRedacted, run, query };
}

function verificationFixture(t) {
  const { home, run, dir, file, config } = fixture(t);
  const transport = join(home, "transport.mjs");
  const log = join(home, "reads");
  fs.writeFileSync(transport, `
    import { appendFileSync } from "node:fs";
    import { Socket } from "node:net";
    Socket.prototype.connect = () => { throw Error("network disabled"); };
    globalThis.fetch = async (url, init = {}) => {
      const headers = new Headers(init.headers);
      const valid = init.method === "GET" && init.redirect === "error" && init.cache === "no-store" &&
        init.credentials === "omit" && !init.body && init.signal instanceof AbortSignal &&
        headers.get("accept") === "application/json";
      const { access, identity, fault, metadata, discovery } = JSON.parse(process.env.REPLIES);
      const issuer = process.env.OPEN_OVERSKILL_OIDC_ISSUER;
      if (String(url) === issuer + (issuer.endsWith("/") ? "" : "/") + ".well-known/openid-configuration") {
        // D follows the two Core reads. Only Accept may travel to the provider.
        appendFileSync(process.env.LOG_PATH, valid && [...headers].length === 1 ? "D" : "X");
        if (discovery === "network") throw Error("fixture-private");
        if (discovery === "redirect") return Response.redirect("https://other.example.invalid");
        const data = JSON.stringify(metadata);
        const body = typeof discovery === "number" ? data + " ".repeat(discovery - Buffer.byteLength(data)) : data;
        return new Response(discovery === "malformed" ? "{fixture-private" : body, {
          status: discovery === "status" ? 201 : discovery === "deny" ? 403 : 200,
          headers: {"content-type":discovery === "html" ? "text/html" : "application/json; charset=utf-8"},
        });
      }
      const core = valid && [...headers].length === 2 &&
        headers.get("X-API-Key") === process.env.OVERSKILL_PARTNER_API_KEY;
      const which = String(url) === "https://www.overskill.com/api/v1/partner/white_label" ? "A" :
        String(url) === "https://www.overskill.com/api/v1/partner/creators/capabilities" ? "C" : "X";
      appendFileSync(process.env.LOG_PATH, core ? which : "X");
      if (fault === "timeout") throw Error(process.env.OVERSKILL_PARTNER_API_KEY);
      if (fault === "redirect") return Response.redirect("https://example.invalid");
      if (fault === "html") return new Response("fixture-private");
      if (fault === "deny") return Response.json({error:"fixture-private"}, {status:403});
      return Response.json(which === "A" ? access : {creator_identity:identity});
    };
  `);
  function request(action, expected, reads, { access, identity, fault, env, args, metadata, discovery } = {}) {
    fs.writeFileSync(log, "");
    const report = run(action, expected === true, {
      NODE_OPTIONS: "--import=" + pathToFileURL(transport).href, LOG_PATH: log,
      REPLIES: JSON.stringify({
        access: {version:1, team_id:712345678, plan:"ultra", status:"active", entitled:true,
          provisioning_enabled:true, private:"fixture-private", ...access},
        identity: {version:1, key_recovery:"compare_and_swap", onboarding_profile:"api_creator_paid_v1",
          key_renewal:"expired_only", ...identity},
        fault, discovery,
        metadata: {issuer:env?.OPEN_OVERSKILL_OIDC_ISSUER ?? config.OPEN_OVERSKILL_OIDC_ISSUER,
          authorization_endpoint:"https://login.example.invalid/authorize", token_endpoint:"https://login.example.invalid/token",
          jwks_uri:"https://keys.example.invalid/jwks", label:"fixture-café", ...metadata},
      }), ...env,
    }, ...(args || []));
    assert.equal(fs.readFileSync(log, "utf8"), reads);
    if (typeof expected === "string") assert.equal(report.reason, expected);
    return report;
  }
  return { request, dir, file };
}

test("operator verification checks the intended workspace before writing a new volume and never prints remote data", t => {
  const { request, dir, file } = verificationFixture(t);
  function invoke(action, expected, reads, options) {
    const report = request(action, expected, reads, options);
    if (expected === true && action !== "check") assert.deepEqual(report, {ok:true, command:action, operatorVerified:true});
    if (action !== "check" && !(action === "init" && expected === true)) assert.deepEqual(fs.readdirSync(dir), []);
  }
  invoke("verify", "hosted_api_origin_invalid", "", {env:{OVERSKILL_API_BASE:"https://other.invalid"}});
  for (const fault of ["timeout", "redirect", "html"]) invoke("verify", "operator_access_unknown", "A", {fault});
  invoke("verify", "operator_access_denied", "A", {fault:"deny"});
  for (const access of [{version:2}, {team_id:"712345678"}, {entitled:"true"}, {provisioning_enabled:false},
    {plan:"unknown"}, {padding:"x".repeat(16_385)}]) invoke("verify", "operator_access_unknown", "A", {access});
  invoke("verify", "operator_plan_inactive", "A", {access:{status:"contact_sales", plan:null, entitled:false, provisioning_enabled:false}});
  invoke("verify", "operator_activation_pending", "A", {access:{status:"approval_required", provisioning_enabled:false}});
  invoke("verify", "creator_identity_unavailable", "AC", {identity:{key_recovery:null}});
  invoke("verify", "creator_onboarding_unavailable", "AC", {identity:{onboarding_profile:"default"}});
  invoke("verify", true, "AC", {access:{plan:"enterprise"}});
  const args = ["--verify"];
  invoke("init", "operator_workspace_mismatch", "A", {args, access:{team_id:712345679}});
  invoke("init", "creator_renewal_unavailable", "AC", {args, identity:{key_renewal:null}});
  invoke("init", true, "AC", {args});
  assert.ok(fs.existsSync(file));
  invoke("check", true, "");
});

test("hosted init rejects the showcase, simulation, extra preview origins and incomplete configuration before writing", t => {
  const { dir, run } = fixture(t);
  const showcase = "https://openoverskill.com";
  for (const overrides of [
    { OPEN_OVERSKILL_ORIGIN: showcase, OVERSKILL_PARTNER_EMBED_ORIGINS: showcase },
    { OVERSKILL_MOCK: "1" },
    { OVERSKILL_PARTNER_EMBED_ORIGINS: origin + ",https://other.example.invalid" },
    { OVERSKILL_PARTNER_API_KEY: undefined },
    { OVERSKILL_PARTNER_SLUG: undefined },
    { OVERSKILL_PARTNER_SLUG: "Fixture-Studio" },
    { OVERSKILL_PARTNER_SLUG: "open-overskill" },
    { OPEN_OVERSKILL_OIDC_CLIENT_ID: undefined },
  ]) {
    run("init", false, overrides);
    assert.deepEqual(fs.readdirSync(dir), []);
  }
});

test("only explicit initialization creates a hosted database, and changing invitations preserves the agency and campaign", t => {
  const { home, dir, file, sensitive, run, query } = fixture(t);
  const absent = join(home, "missing-mount");
  run("check", false, { OPEN_OVERSKILL_DATA_DIR: absent });
  assert.equal(fs.existsSync(absent), false);
  run("check", false);
  assert.deepEqual(fs.readdirSync(dir), []);
  run("init", true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const marker = query(db => {
    db.prepare("INSERT INTO operator_templates(id,version,content,recipients) VALUES('campaign',2,?,NULL)").run(campaign);
    return db.prepare("SELECT signature FROM hosted_volume WHERE singleton=1").get().signature;
  });
  assert.match(marker, /^[0-9a-f]{64}$/);
  sensitive.push(marker);
  run("init", false);
  const other = "https://other.example.invalid";
  for (const slug of [undefined, "Fixture-Studio", "open-overskill"]) {
    const { reason } = run("start", false, { OVERSKILL_PARTNER_SLUG:slug });
    assert.equal(reason, "hosted_attribution_invalid");
  }
  for (const overrides of [
    { OPEN_OVERSKILL_ENCRYPTION_KEY: randomBytes(32).toString("base64") },
    { OVERSKILL_PARTNER_SLUG: "fixture-other" },
    { OPEN_OVERSKILL_PARENT_TEAM_ID: "712345679" },
    { OPEN_OVERSKILL_OIDC_ISSUER: "https://identity.example.invalid/another" },
    { OPEN_OVERSKILL_OIDC_CLIENT_ID: "fixture-new-client" },
    { OPEN_OVERSKILL_ORIGIN: other, OVERSKILL_PARTNER_EMBED_ORIGINS: other },
  ]) run("check", false, overrides);
  run("check", true, { OPEN_OVERSKILL_CREATOR_SUBJECTS: JSON.stringify(["fixture-third"]) });
  run("check", false, { OPEN_OVERSKILL_CREATOR_SUBJECTS: JSON.stringify([{subject:"fixture-first",label:"Northwind"}]) });
  run("check", true);
  query(db => {
    assert.equal(db.prepare("SELECT signature FROM hosted_volume WHERE singleton=1").get().signature, marker);
    assert.equal(db.prepare("SELECT content FROM operator_templates WHERE id='campaign' AND version=2").get().content, campaign);
  });
});

test("an absent, relinked or incomplete database cannot pass hosted checks or be silently repaired", t => {
  const { home, file, run, query } = fixture(t);
  run("init", true);
  const saved = join(home, "saved.sqlite");
  fs.renameSync(file, saved);
  run("check", false);
  assert.equal(fs.existsSync(file), false);
  fs.symlinkSync(saved, file);
  run("check", false);
  fs.unlinkSync(file);
  fs.linkSync(saved, file);
  run("check", false);
  fs.unlinkSync(saved);
  const target = join(home, "untouched");
  fs.writeFileSync(target, "private", { mode: 0o600 });
  fs.symlinkSync(target, file + "-wal");
  run("check", false);
  assert.equal(fs.readFileSync(target, "utf8"), "private");
  fs.unlinkSync(file + "-wal");
  query(db => db.exec("DROP TABLE operator_templates"));
  run("check", false);
  query(db => assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='operator_templates'").get(), undefined));
});

// Seed through the actual store, with the same isolated environment as the CLI.
// No listener, provider request or inherited key is needed.
function recoveryFixture(t, managed = false, supervised = false, installation = {}) {
  const f = fixture(t);
  if (managed) f.config.OPEN_OVERSKILL_CREATOR_SUBJECTS = JSON.stringify([
    {subject:"fixture-first",label:"Northwind"}, {subject:"fixture-second",label:"Cedar"}
  ]);
  if (supervised) Object.assign(f.config, {OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first", OPEN_OVERSKILL_LITE_PILOT:"1"});
  Object.assign(f.config, installation);
  f.run("init", true);
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { randomUUID } from "node:crypto";
    import { loadCustomerRules, loadHostedStore, loadPilotRules } from "./scripts/load-pilot-rules.mjs";
    const pilot = loadPilotRules(process.env);
    const Store = loadHostedStore(pilot, loadCustomerRules(process.env, pilot));
    const store = new Store(process.env.OPEN_OVERSKILL_DATA_DIR, "live");
    try {
      const identity = subject => store.upsertIdentity({ issuer:process.env.OPEN_OVERSKILL_OIDC_ISSUER,
        subject, name:subject, emailVerified:true, email:subject+"@example.invalid" });
      const admin = identity("fixture-admin");
      let revision = 0;
      const client = store.invitationReport()?.[0];
      if (client) store.updateOperator(admin.id, revision++, { action:"invitation",ref:client.ref,active:true });
      const creator = identity("fixture-first");
      const userId = creator.id;
      const binding = { id:5, keyId:3, externalId:creator.externalCreatorId, teamId:21 };
      store.saveCreator(userId, { key:"fixture-creator-secret", binding, provisioned:{ team:{ id:21 } } });
      const until = Date.now()+600000;
      store.createSession(admin.id, until);
      store.allowRenewal(store.createSession(userId, until), 3, until);
      store.saveOidcAttempt({ state:"fixture-login", browserHash:"fixture-browser", verifier:"fixture-verifier",
        nonce:"fixture-nonce", issuer:creator.issuer, expiresAt:until });
      // A supervised backup deliberately predates the first order and build.
      if (!process.env.OPEN_OVERSKILL_SUPERVISED_BUYER && !process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER) {
        const now = new Date().toISOString();
        const prior = { id:randomUUID(), userId, appId:"fixture-app", jobId:"fixture-job", name:"fixture-app-name",
          prompt:"fixture-prompt", status:{ status:"completed", app_id:"fixture-app", job_id:"fixture-job" }, messages:[], simulated:false,
          publishedUrl:null, deployState:"idle", submissionState:"confirmed", createdAt:now, updatedAt:now };
        store.saveApp(userId, prior);
        store.reserveBuild(userId, { ...prior, jobId:null, status:null, requestId:randomUUID(), submissionState:"unknown" },
          prior, () => ({ kind:"edit", bindingId:5, teamId:21, payloadSha256:"f".repeat(64) }));
        store.beginPurchase({ id:randomUUID(), userId, packId:"fixture-pack", idempotencyKey:randomUUID(),
          checkoutState:"submitting", createdAt:now, updatedAt:now });
      }
      store.updateOperator(admin.id, revision++, { name:"fixture-agency", instructions:"fixture-instructions",
        appLimit:4, dailyLimit:2, mark:"F", color:"iris", assistant:"Guide", support:"help@example.invalid", welcome:"Welcome" });
      store.updateOperator(admin.id, revision++, { action:"publish", content:JSON.parse(process.env.CAMPAIGN), recipients:[userId] });
      store.updateOperator(admin.id, revision, { target:userId, paused:true });
    } finally { store.close(); }
  `], { cwd:f.root, env:{ ...f.config, CAMPAIGN:campaign }, encoding:"utf8", timeout:15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  f.query(db => {
    for (const sql of ["SELECT id,external_creator_id FROM customers", "SELECT signature FROM hosted_volume",
      "SELECT token_hash FROM customer_sessions", "SELECT encrypted FROM customer_creators", "SELECT token FROM customer_operations",
      "SELECT app_id,request_id FROM customer_build_requests"]) {
      for (const row of db.prepare(sql).all()) f.sensitive.push(...Object.values(row));
    }
  });
  const snapshot = join(f.home, "backup");
  const destination = join(f.home, "restored");
  const backup = (ok, overrides = {}, path = snapshot) => f.run("backup", ok, overrides, path);
  const restore = (ok, overrides = {}, path = snapshot) =>
    f.run("restore", ok, { OPEN_OVERSKILL_DATA_DIR:destination, ...overrides }, path);
  return { ...f, snapshot, destination, backup, restore };
}

const pilotQuote = {teamId:21, packId:"pack_5k", credits:5000, priceCents:4950, expiresAt:"2030-01-02T03:04:05.000Z"};
const pilotRoster = [{subject:"fixture-first",label:"Northwind"}, {subject:"fixture-second",label:"Cedar"}];
const approval = (offer = pilotQuote) => ({OPEN_OVERSKILL_SUPERVISED_OFFER:JSON.stringify(offer)});
const privateDeployment = {
  OPEN_OVERSKILL_OPERATION_RECEIPTS:"1", OPEN_OVERSKILL_DRAFT_ZONE:"preview.example.invalid",
  OPEN_OVERSKILL_LITE_PILOT:"1", OPEN_OVERSKILL_APP_DOMAINS:"0",
};
const agencyPilot = { ...privateDeployment, OPEN_OVERSKILL_AGENCY_PILOT_BUYER:"fixture-first" };
const agencyApproval = (offer = pilotQuote) => ({OPEN_OVERSKILL_AGENCY_PILOT_OFFER:JSON.stringify(offer)});
const reviewedStage = stage => ({...pilotQuote,receiptId:randomUUID(),stage,appId:"reviewed-app",
  expectedJobId:stage==="edit" ? "first-job" : "second-job",previewReviewed:true,
  ...(stage==="publish" ? {expectedPreviewVerificationId:81,expectedSourceDigest:"ab".repeat(32)} : {})});

test("explicit agency pilot setup rejects an ordinary or legacy installation and any offer before reads or writes", t => {
  const { request, dir, file } = verificationFixture(t);
  const named = {OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster)};
  const ordinary = {...named,...privateDeployment};
  const legacy = {...named,OPEN_OVERSKILL_LITE_PILOT:"1",OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first"};
  const env = {...named,...agencyPilot};
  for (const action of ["verify","init","check"]) {
    const args = action === "init" ? ["--verify","--agency-pilot"] : ["--agency-pilot"];
    for (const other of [{},ordinary,legacy]) {
      request(action,"agency_pilot_required","",{env:other,args});
    }
    request(action,"agency_pilot_offer_must_be_unset","",{env:{...env,...agencyApproval()},args});
    assert.deepEqual(fs.readdirSync(dir),[]);
  }
  for (const args of [["--agency-pilot"],["--agency-pilot","--verify"],["--verify","--agency-pilot","--offer"]]) {
    assert.match(request("init",false,"",{env,args}).reason,/^usage_/);
  }
  assert.deepEqual(fs.readdirSync(dir),[]);
  // An ordinary installation with private drafts remains valid in its own right.
  assert.deepEqual(request("verify",true,"AC",{env:ordinary}),{ok:true,command:"verify",operatorVerified:true});
  assert.deepEqual(request("init",true,"AC",{env:ordinary,args:["--verify"]}),{ok:true,command:"init",operatorVerified:true});
  const before = fs.readFileSync(file);
  request("check","original_volume_required","",{env,args:["--agency-pilot"]});
  assert.deepEqual(fs.readFileSync(file),before);
  assert.deepEqual(request("check",true,"",{env:ordinary}),{ok:true,command:"check"});
});

test("explicit agency pilot setup explains a stopped plan check without printing a link or creating storage", t => {
  const {request, dir} = verificationFixture(t);
  const env = {...agencyPilot,OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster)};
  const billing = "https://www.overskill.com/account/billing";
  const offer = billing + "/white_label/712345678";
  const inactive = {status:"contact_sales",plan:null,entitled:false,provisioning_enabled:false};
  const pending = {status:"approval_required",provisioning_enabled:false,upgrade_url:offer};
  for (const action of ["verify","init"]) {
    const ordinary = action === "init" ? ["--verify"] : [];
    const args = [...ordinary,"--agency-pilot"];
    for (const [upgrade_url, nextAction] of [
      [billing,"review_billing"],
      [offer,"confirm_ultra_with_sales"],
      [undefined,"confirm_workspace_with_sales"],
      [billing + "/white_label/712345679","confirm_workspace_with_sales"],
      [offer + "?fixture-private","confirm_workspace_with_sales"],
    ]) {
      const access = {...inactive,upgrade_url};
      const reason = "operator_plan_inactive";
      assert.deepEqual(request(action,reason,"A",{env,args,access}),{ok:false,reason,nextAction});
    }
    const reason = "operator_activation_pending";
    assert.deepEqual(request(action,reason,"A",{env,args,access:pending}),{ok:false,reason,nextAction:"wait_for_activation"});
    request(action,"operator_workspace_mismatch","A",{env,args,access:{...inactive,team_id:712345679,upgrade_url:billing}});
    request(action,"operator_access_unknown","A",{env,args,access:{...pending,entitled:false}});
    // A supervised configuration alone cannot change the ordinary CLI contract.
    request(action,"operator_plan_inactive","A",{env,args:ordinary,access:{...inactive,upgrade_url:offer}});
    request(action,"operator_activation_pending","A",{env,args:ordinary,access:pending});
    assert.deepEqual(fs.readdirSync(dir),[]);
  }
});

test("explicit agency pilot setup requires complete provider metadata after both Core checks", t => {
  const {request,dir} = verificationFixture(t);
  const env = {...agencyPilot,OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster)};
  const args = ["--agency-pilot"];
  request("verify","agency_signin_mismatch","AC",{args,env:{
    ...env,OPEN_OVERSKILL_OIDC_ISSUER:"https://identity.example.invalid/.well-known/openid-configuration",
  }});
  for (const discovery of ["network","redirect","status","deny","html","malformed",65_537]) {
    request("verify","agency_signin_unavailable","ACD",{env,args,discovery});
  }
  for (const metadata of [
    {issuer:undefined}, {authorization_endpoint:undefined}, {token_endpoint:undefined}, {jwks_uri:undefined},
    {authorization_endpoint:"http://login.example.invalid"}, {token_endpoint:"https://user@login.example.invalid"},
    {jwks_uri:"https://keys.example.invalid/jwks#fixture-private"},
  ]) request("verify","agency_signin_incomplete","ACD",{env,args,metadata});
  // Even this configuration uses the ordinary two-read contract without the explicit flag.
  request("verify",true,"AC",{env,discovery:"network"});
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test("explicit agency pilot setup verifies the operator and provider twice and checks the original closed volume locally", t => {
  const { request, dir, file } = verificationFixture(t);
  const issuer = "https://identity.example.invalid/agency/";
  const env = {...agencyPilot,OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster),OPEN_OVERSKILL_OIDC_ISSUER:issuer};
  const args = ["--agency-pilot"];
  const init = {env,args:["--verify",...args]};
  const flags = {agencyPilot:true,offerConfigured:false};
  request("check","original_volume_required","",{env,args});
  assert.deepEqual(request("verify",true,"ACD",{env,args,discovery:65_536}),{ok:true,command:"verify",operatorVerified:true,...flags});
  // A previously checked provider can change before init. The issuer's final slash is significant.
  request("init","agency_signin_mismatch","ACD",{...init,metadata:{issuer:issuer.slice(0,-1)}});
  assert.deepEqual(fs.readdirSync(dir),[]);
  request("init","operator_workspace_mismatch","A",{...init,access:{team_id:712345679}});
  request("init","creator_onboarding_unavailable","AC",{...init,identity:{onboarding_profile:"default"}});
  assert.deepEqual(fs.readdirSync(dir),[]);
  assert.deepEqual(request("init",true,"ACD",init),{ok:true,command:"init",operatorVerified:true,...flags});
  const before = fs.readFileSync(file);
  request("init","empty_private_volume_required","ACD",init);
  request("check","agency_pilot_offer_must_be_unset","",{env:{...env,...agencyApproval(reviewedStage("edit"))},args});
  request("check","agency_pilot_required","",{env:{...env,OPEN_OVERSKILL_AGENCY_PILOT_BUYER:undefined},args});
  assert.deepEqual(fs.readFileSync(file),before);
  assert.deepEqual(request("check",true,"",{env,args}),{ok:true,command:"check",...flags});
  assert.deepEqual(request("check",true,"",{env}),{ok:true,command:"check"});
  // No build is present in this fixture. Restart reaches the local build check offline.
  request("start","production_build_required","",{env,discovery:"network"});
});

test("offline offer check reads the designated buyer without writing, contacting a provider or revealing the offer", t => {
  const {dir, home, file, run, query, sensitive} = recoveryFixture(t,true,false,agencyPilot);
  const transport = join(home,"offline.mjs"), log = join(home,"calls");
  fs.writeFileSync(transport,`
    import fs from "node:fs";
    globalThis.fetch = () => { fs.appendFileSync(process.env.LOG_PATH, "call"); throw new Error(); };
  `);
  const next = reviewedStage("edit");
  const paid = {...pilotQuote,receiptId:next.receiptId};
  sensitive.push(pilotQuote.packId,paid.receiptId,next.appId,next.expectedJobId,pilotQuote.expiresAt);
  const inspect = (offer, stage, reason) => {
    const before = fingerprint(dir);
    const report = run("check",!!stage,{
      NODE_OPTIONS:"--import=" + pathToFileURL(transport).href,LOG_PATH:log,
      ...(offer && agencyApproval(offer)),
    },"--offer");
    assert.deepEqual(report,stage ? {ok:true,command:"check",offer:{stage,localMatch:true,remoteChecked:false}} : {ok:false,reason});
    assert.equal(fs.existsSync(log),false);
    assert.deepEqual(fingerprint(dir),before);
  };
  const closed = (offer, reason) => inspect(offer,null,reason);
  closed(undefined,"offer_missing");
  closed({...pilotQuote,expiresAt:"2000-01-01T00:00:00.000Z"},"offer_expired");
  // The recovery fixture starts with a paused buyer.
  closed(pilotQuote,"offer_buyer_unavailable");
  query(db => db.exec("DELETE FROM paused_creators"));
  closed({...pilotQuote,teamId:22},"offer_workspace_mismatch");
  // The ordinary volume check still succeeds before the first purchase.
  assert.deepEqual(run("check",true,agencyApproval(paid)),{ok:true,command:"check"});
  closed(paid,"offer_receipt_mismatch");
  inspect(pilotQuote,"checkout");
  inspect(pilotQuote,"checkout");
  const userId = query(db => db.prepare("SELECT id FROM customers WHERE subject='fixture-first'").get().id);
  const now = new Date().toISOString();
  const order = {userId,id:randomUUID(),idempotencyKey:randomUUID(),coreId:paid.receiptId,packId:paid.packId,
    credits:paid.credits,priceCents:paid.priceCents,currency:"USD",checkoutUrl:null,createdAt:now,updatedAt:now,
    checkoutState:"resolved",purchaseStatus:"completed",readAvailable:true,creditsGranted:true};
  sensitive.push(order.id,order.idempotencyKey);
  const save = change => query(db => db.prepare("INSERT OR REPLACE INTO customer_purchases VALUES(?,?,?,?,?)")
    .run(userId,order.id,0,JSON.stringify({...order,...change}),now));
  for (const change of [{readAvailable:false},{creditsGranted:false},{purchaseStatus:"refunded"},
      {purchaseStatus:"pending",checkoutState:"open"}]) {
    save(change);
    closed(paid,"offer_receipt_unconfirmed");
  }
  save({});
  closed(pilotQuote,"offer_stage_used");
  closed({...paid,receiptId:randomUUID()},"offer_receipt_mismatch");
  closed({...paid,priceCents:paid.priceCents+1},"offer_receipt_mismatch");
  closed(next,"offer_revision_mismatch");
  inspect(paid,"build");
  // A live WAL with a more recent decision must never yield the older answer.
  const writer = new DatabaseSync(file);
  try {
    writer.prepare("INSERT INTO customer_operations VALUES(?,?,?,?)").run(userId,"supervised-build-v1",randomUUID(),now);
    closed(paid,"offer_check_unavailable");
  } finally { writer.close(); }
  closed(paid,"offer_stage_used");
  query(db => db.exec("UPDATE client_invitations SET grant_id=NULL"));
  closed(paid,"offer_buyer_unavailable");
});

test("agency continuation needs a complete reviewed revision and cannot widen the older supervised profile", async t => {
  const {config, run, dir} = fixture(t);
  const {loadCustomerRules} = await import("../scripts/load-pilot-rules.mjs");
  const rules = loadCustomerRules(config);
  const base = {...config, OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster)};
  const read = overrides => rules.hostedConfiguration({...base,...agencyPilot,...overrides}).supervised;
  const invalid = {code:"invalid_supervised_pilot"};
  for (const stage of ["edit","publish"]) {
    const current = reviewedStage(stage);
    assert.deepEqual(JSON.parse(JSON.stringify(read(agencyApproval(current)).offer)),current);
    const older = {...base, OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first", OPEN_OVERSKILL_LITE_PILOT:"1"};
    assert.throws(()=>rules.hostedConfiguration({...older,...approval(current)}),invalid);
    for (const field of ["stage","appId","expectedJobId","previewReviewed","receiptId"]) {
      assert.throws(()=>read(agencyApproval({...current,[field]:undefined})),invalid);
    }
    for (const change of [
      {stage:"build"},{stage:"deploy"},{stage:"EDIT"},{stage:""},{stage:null},
      {previewReviewed:false},{previewReviewed:1},{previewReviewed:"true"},
      {appId:"/example"},{expectedJobId:"two jobs"},{appId:123},{expectedJobId:123},
      {appId:""},{expectedJobId:""},{expectedJobId:"x".repeat(161)},
      {receiptId:""},{receiptId:null},{model:"other"},{domain:"app.example.invalid"}
    ]) assert.throws(()=>read(agencyApproval({...current,...change})),invalid);
    const raw = JSON.stringify(current);
    for (const value of [" "+raw, '{"stage":"edit",'+raw.slice(1), '{"previewReviewed":false,'+raw.slice(1)]) {
      assert.throws(()=>read({OPEN_OVERSKILL_AGENCY_PILOT_OFFER:value}),invalid);
    }
  }
  const pinned=reviewedStage("publish");
  const proof={expectedPreviewVerificationId:pinned.expectedPreviewVerificationId,expectedSourceDigest:pinned.expectedSourceDigest};
  for(const earlier of [pilotQuote, {...pilotQuote,receiptId:randomUUID()},reviewedStage("edit")]) {
    for(const fields of [proof,{expectedPreviewVerificationId:81},{expectedSourceDigest:proof.expectedSourceDigest}])
      assert.throws(()=>read(agencyApproval({...earlier,...fields})),invalid);
  }
  for (const expectedPreviewVerificationId of [undefined,null,0,-1,1.2,Number.MAX_SAFE_INTEGER+1,"81",true]) {
    assert.throws(()=>read(agencyApproval({...pinned,expectedPreviewVerificationId})),invalid);
  }
  for (const expectedSourceDigest of [undefined,null,12,"","0".repeat(63),"aa".repeat(33),"AB".repeat(32),"x".repeat(64)]) {
    assert.throws(()=>read(agencyApproval({...pinned,expectedSourceDigest})),invalid);
  }
  const partial = {...reviewedStage("publish"),previewReviewed:false};
  assert.equal(run("init",false,{...base,...agencyPilot,...agencyApproval(partial)}).reason,invalid.code);
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test("agency pilot requires two named clients, private drafts, receipts and Lite with no legacy controls", async t => {
  const { config, run, dir } = fixture(t);
  const { loadCustomerRules } = await import("../scripts/load-pilot-rules.mjs");
  const rules = loadCustomerRules(config);
  const env = {...config,...agencyPilot,OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster)};
  const read = overrides => JSON.parse(JSON.stringify(rules.hostedConfiguration({...env,...overrides})));
  const fixed = {agency:true,buyer:"fixture-first",subjects:["fixture-first","fixture-second"]};
  assert.deepEqual(read({}).supervised,fixed);
  assert.deepEqual(read(agencyApproval()).supervised,{...fixed,offer:pilotQuote});
  const expired = {...pilotQuote,expiresAt:"2020-01-02T03:04:05.000Z",receiptId:randomUUID()};
  assert.deepEqual(read(agencyApproval(expired)).supervised,{...fixed,offer:expired});
  assert.equal(read({OPEN_OVERSKILL_AGENCY_PILOT_BUYER:undefined}).supervised,undefined);
  assert.equal(read({}).draftZone,privateDeployment.OPEN_OVERSKILL_DRAFT_ZONE);
  for (const overrides of [
    { OPEN_OVERSKILL_AGENCY_PILOT_BUYER:undefined, ...agencyApproval() },
    ...["","fixture-admin","Northwind","unknown"].map(value=>({OPEN_OVERSKILL_AGENCY_PILOT_BUYER:value})),
    { OPEN_OVERSKILL_CREATOR_SUBJECTS:config.OPEN_OVERSKILL_CREATOR_SUBJECTS },
    { OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster.slice(0,1)) },
    { OPEN_OVERSKILL_OPERATION_RECEIPTS:undefined }, { OPEN_OVERSKILL_OPERATION_RECEIPTS:"0" },
    { OPEN_OVERSKILL_OPERATION_RECEIPTS:"true" }, { OPEN_OVERSKILL_DRAFT_ZONE:undefined },
    { OPEN_OVERSKILL_DRAFT_ZONE:"" }, { OPEN_OVERSKILL_APP_DOMAINS:"1" },
    { OPEN_OVERSKILL_LITE_PILOT:undefined }, { OPEN_OVERSKILL_LITE_PILOT:"0" },
    { OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first" }, { OPEN_OVERSKILL_SUPERVISED_OFFER:"" },
    { OPEN_OVERSKILL_SUPERVISED_UNKNOWN:"1" }, {...approval(),...agencyApproval()},
    ...["","null","{}", " "+JSON.stringify(pilotQuote), '{"credits":99,' + JSON.stringify(pilotQuote).slice(1)]
      .map(value=>({OPEN_OVERSKILL_AGENCY_PILOT_OFFER:value})),
    ...[{teamId:Number(config.OPEN_OVERSKILL_PARENT_TEAM_ID)},{currency:"USD"},{packId:""},{credits:0},
      {priceCents:1.2},{expiresAt:"2030-01-01T00:00:00Z"},{receiptId:"not-a-receipt"}]
      .map(delta=>agencyApproval({...pilotQuote,...delta})),
  ]) assert.throws(()=>read(overrides),{code:"invalid_supervised_pilot"});
  assert.throws(()=>read({OPEN_OVERSKILL_DRAFT_ZONE:"builder.example.invalid"}),{code:"hosted_draft_zone_invalid"});
  assert.equal(run("init",false,{...env,...approval()}).reason,"invalid_supervised_pilot");
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test("supervised approval requires a named buyer, explicit Lite, an exact quote and a canonical expiry", async t => {
  const { config, run, dir } = fixture(t);
  const { loadCustomerRules } = await import("../scripts/load-pilot-rules.mjs");
  const rules = loadCustomerRules(config);
  const supervised = {...config, OPEN_OVERSKILL_LITE_PILOT:"1", OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first",
    OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster)};
  const read = overrides => JSON.parse(JSON.stringify(rules.hostedConfiguration({...supervised,...overrides}).supervised));
  const fixed = {buyer:"fixture-first",subjects:["fixture-first","fixture-second"]};
  assert.equal(rules.hostedConfiguration(config).supervised,undefined);
  assert.deepEqual(read({}),fixed);
  assert.deepEqual(read(approval()),{...fixed,offer:pilotQuote});
  const expired = {...pilotQuote, expiresAt:"2020-01-02T03:04:05.000Z", receiptId:randomUUID()};
  assert.deepEqual(read({...approval(expired), OPEN_OVERSKILL_APP_DOMAINS:"0", OPEN_OVERSKILL_OPERATION_RECEIPTS:"0"}),
    {...fixed,offer:expired});
  for (const overrides of [
    { OPEN_OVERSKILL_SUPERVISED_BUYER:undefined, ...approval() }, { OPEN_OVERSKILL_SUPERVISED_BUYER:"" },
    { OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-admin" }, { OPEN_OVERSKILL_SUPERVISED_BUYER:"Northwind" },
    { OPEN_OVERSKILL_CREATOR_SUBJECTS:config.OPEN_OVERSKILL_CREATOR_SUBJECTS },
    { OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(pilotRoster.slice(0,1)) },
    { OPEN_OVERSKILL_LITE_PILOT:undefined }, { OPEN_OVERSKILL_LITE_PILOT:"0" },
    { OPEN_OVERSKILL_APP_DOMAINS:"1" }, { OPEN_OVERSKILL_OPERATION_RECEIPTS:"1" },
    ...["", "null", "[]", "{}", "{", " "+JSON.stringify(pilotQuote),
      '{"credits":99,' + JSON.stringify(pilotQuote).slice(1)].map(raw => ({OPEN_OVERSKILL_SUPERVISED_OFFER:raw})),
    ...[{teamId:0},{teamId:config.OPEN_OVERSKILL_PARENT_TEAM_ID},{teamId:Number(config.OPEN_OVERSKILL_PARENT_TEAM_ID)},
      {packId:""},{packId:"pack 5k"},{packId:null},{credits:1.5},{credits:0},{priceCents:-1},{priceCents:"4950"},
      {priceCents:Number.MAX_SAFE_INTEGER+1},{currency:"EUR"},{expiresAt:undefined},{expiresAt:"2030-02-30T00:00:00.000Z"},
      {expiresAt:"2030-01-02T03:04:05Z"},{receiptId:null},{receiptId:"bad"},
      {receiptId:"ABCDEF00-0000-4000-8000-000000000000"}].map(delta => approval({...pilotQuote,...delta})),
  ]) assert.throws(() => read(overrides), {code:"invalid_supervised_pilot"});
  assert.equal(run("init",false,{...supervised,...approval({ ...pilotQuote, receiptId:"" })}).reason, "invalid_supervised_pilot");
  assert.deepEqual(fs.readdirSync(dir),[]);
});

function checkRestrictedVolume(t, agency) {
  const { run, backup, restore, home, snapshot, destination, query, sensitive, config, root, dir } =
    recoveryFixture(t,true,!agency,agency ? agencyPilot : {});
  const buyer = agency ? "OPEN_OVERSKILL_AGENCY_PILOT_BUYER" : "OPEN_OVERSKILL_SUPERVISED_BUYER";
  const approve = agency ? agencyApproval : approval;
  const receipt = {...pilotQuote,receiptId:randomUUID()};
  sensitive.push(receipt.receiptId,pilotQuote.packId);
  run("check",true,approve());
  run("check",true,approve(receipt));
  if (agency) {
    for (const stage of ["edit","publish"]) {
      const reviewed = reviewedStage(stage);
      sensitive.push(reviewed.receiptId,reviewed.appId,reviewed.expectedJobId);
      run("check",true,approve(reviewed));
    }
  }
  run("check",true,{OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify([...pilotRoster].reverse())});
  const before = backup(true);
  assert.equal(before.counts.writeLocks,0);
  const original = fingerprint(snapshot);
  for (const overrides of [
    { [buyer]:undefined },
    { [buyer]:"fixture-second" },
    ...(agency ? [
      { OPEN_OVERSKILL_DRAFT_ZONE:"other.example.invalid" },
      { [buyer]:undefined, OPEN_OVERSKILL_DRAFT_ZONE:undefined, OPEN_OVERSKILL_OPERATION_RECEIPTS:"0",
        OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first" },
    ] : [{[buyer]:undefined,...agencyPilot}]),
    { OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify([pilotRoster[0],{subject:"fixture-third",label:"Cedar"}]) },
  ]) {
    run("check",false,overrides);
    restore(false,overrides);
    assert.equal(fs.existsSync(destination),false);
  }
  run("upgrade-attribution",false,{OPEN_OVERSKILL_DATA_DIR:destination},snapshot);
  const restored = restore(true,approve(agency ? reviewedStage("publish") : receipt));
  assert.equal(restored.counts.writeLocks,1);
  assert.equal(restored.counts.activeSessions,0);
  assert.deepEqual(fingerprint(snapshot),original);
  const locked = dir => {
    const db = new DatabaseSync(join(dir,"customers-live.sqlite"),{readOnly:true});
    try {
      const row = db.prepare("SELECT c.subject, o.token FROM customer_operations o JOIN customers c ON c.id=o.user_id WHERE kind='supervised-restored-v1'").get();
      assert.equal(row.subject,"fixture-admin");
      assert.equal(db.prepare("SELECT count(*) n FROM client_invitations WHERE grant_id IS NOT NULL").get().n,0);
      return row.token;
    } finally {db.close();}
  };
  const token = locked(destination);
  const next = join(home,"next-archive"), copy = join(home,"next-volume");
  const volume = {OPEN_OVERSKILL_DATA_DIR:destination};
  run("check",true,volume);
  assert.equal(run("check",false,{...volume,...approve()},"--offer").reason,"offer_restored");
  run("check",false,{...volume,[buyer]:undefined});
  backup(true,volume,next);
  assert.equal(restore(true,{OPEN_OVERSKILL_DATA_DIR:copy},next).counts.writeLocks,1);
  assert.equal(locked(copy),token);
  assert.equal(query(db=>db.prepare("SELECT count(*) n FROM customer_operations").get().n),0);
  // Same buyer and approval on each volume. Re-invite and unpause should
  // restore ordinary access, never the ability to spend from an old copy.
  for (const [directory,expected] of [[dir,"one"],[destination,"closed"],[copy,"closed"]]) {
    const offer = {...pilotQuote, expiresAt:new Date(Date.now()+600000).toISOString()};
    const result = spawnSync(process.execPath, ["--input-type=module","--eval",`
      import { loadCustomerRules, loadHostedStore, loadPilotRules } from "./scripts/load-pilot-rules.mjs";
      const pilot = loadPilotRules(process.env);
      const Store = loadHostedStore(pilot, loadCustomerRules(process.env,pilot));
      const store = new Store(process.env.OPEN_OVERSKILL_DATA_DIR,"live");
      try {
        const admin = store.upsertIdentity({issuer:process.env.OPEN_OVERSKILL_OIDC_ISSUER, subject:"fixture-admin",
          name:"fixture-admin", emailVerified:true, email:"fixture-admin@example.invalid"});
        const client = store.invitationReport()[0];
        const update = change => store.updateOperator(admin.id, store.operatorSettings().revision, change);
        if (!client.active) update({action:"invitation", ref:client.ref, active:true});
        update({target:client.memberId, paused:false});
        const limits = store.workspaceLimits(client.memberId);
        if (limits.paused || !store.canReviewCatalog(client.memberId)) throw new Error("Access should be restored");
        console.log(JSON.stringify({checkout:limits.supervised.checkout,restored:limits.supervised.restored,locked:store.restoredPilot}));
      } finally { store.close(); }
    `], { cwd:root, env:{...config,...approve(offer), OPEN_OVERSKILL_DATA_DIR:directory}, encoding:"utf8", timeout:15000 });
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
    const lockedCopy = directory !== dir;
    assert.deepEqual(JSON.parse(result.stdout),{checkout:expected,locked:lockedCopy,...(lockedCopy && {restored:true})});
  }
}

test("supervised volumes pin both identities and buyer across approval steps and lock every restored copy",
  t => checkRestrictedVolume(t,false));
test("agency pilot volumes pin their mode, clients, buyer and draft zone across restart and lock every restored copy",
  t => checkRestrictedVolume(t,true));

test("a full agency volume and its archive cannot be converted into a bounded agency pilot", t => {
  const { run, backup, restore, destination } = recoveryFixture(t,true,false,privateDeployment);
  run("check",true);
  assert.equal(run("check",false,{},"--offer").reason,"offer_not_supervised");
  run("check",false,agencyPilot);
  backup(true);
  restore(false,agencyPilot);
  assert.equal(fs.existsSync(destination),false);
});

test("an ordinary managed installation cannot be adopted by a supervised pilot", t => {
  const { run, backup, restore, destination } = recoveryFixture(t,true);
  const changed = {OPEN_OVERSKILL_SUPERVISED_BUYER:"fixture-first",OPEN_OVERSKILL_LITE_PILOT:"1"};
  run("check",false,changed);
  backup(true);
  restore(false,changed);
  assert.equal(fs.existsSync(destination),false);
});

test("supervised restore refuses a copy without a verified administrator to hold the closure", t => {
  const { query, backup, restore, destination, snapshot } = recoveryFixture(t,true,true);
  query(db=>db.exec("UPDATE customers SET email_verified=0 WHERE subject='fixture-admin'"));
  backup(true);
  const before = fingerprint(snapshot);
  restore(false);
  assert.equal(fs.existsSync(destination),false);
  assert.deepEqual(fingerprint(snapshot),before);
});

test("hosted purchase tracing reads one bound signed snapshot without touching the live volume or exposing secrets", t => {
  const f = recoveryFixture(t, true, false, agencyPilot);
  // The original buyer already had a workspace, but this backup predates checkout.
  const earlier = join(f.home,"before-checkout");
  const prior = f.backup(true, {}, earlier);
  assert.equal(prior.counts.verifiedCreators,1);
  assert.deepEqual(readRecoveryData(earlier).saved.customer_purchases,[]);
  const original = fingerprint(earlier);
  const userId = f.query(db => db.prepare("SELECT id FROM customers WHERE subject='fixture-first'").get().id);
  const now = new Date(Date.parse(prior.createdAt)+1).toISOString();
  const quote = { credits:5000, priceCents:4000, currency:"USD" };
  const p = { ...quote, userId, id:randomUUID(), packId:"fixture-pack", idempotencyKey:randomUUID().toUpperCase(),
    checkoutState:"submitting", createdAt:now, updatedAt:now };
  const save = () => f.query(db => db.prepare("INSERT OR REPLACE INTO customer_purchases VALUES(?,?,1,?,?)")
    .run(p.userId,p.id,JSON.stringify(p),p.createdAt));
  const keyHash = createHash("sha256").update(p.idempotencyKey.toLowerCase()).digest("hex");
  const refs = [p.userId, p.id].join("\n") + "\n";
  function trace(ok, path = f.snapshot, input = refs, overrides = {}) {
    const result = spawnSync(process.execPath, ["scripts/hosted.mjs","trace-purchase",path], {
      cwd:f.root, env:{ ...f.config, ...overrides }, encoding:"utf8", timeout:15_000, input,
    });
    assert.ifError(result.error);
    f.assertRedacted(result.stdout + result.stderr, [p.id, p.idempotencyKey, p.idempotencyKey.toLowerCase(), p.checkoutUrl,
      ...input.trim().split("\n"), ...(!ok ? [p.coreId,keyHash] : [])]);
    const report = JSON.parse(result.stdout);
    assert.equal(result.status, ok ? 0 : 1, report.reason);
    if (!ok) assert.deepEqual(report, {ok:false, reason:"purchase_trace_unavailable"});
    return report;
  }
  save();
  const first = f.backup(true);
  assert.ok(prior.createdAt < p.createdAt && p.createdAt <= first.createdAt);
  const expected = {ok:true, command:"trace-purchase", requestedAt:p.createdAt, ...quote};
  const file = join(f.snapshot,"customers-live.sqlite");
  const before = fingerprint(f.snapshot);
  const live = fingerprint(f.dir);
  trace(false, earlier);
  assert.deepEqual(trace(true), {...expected, snapshotAt:first.createdAt, correlationSha256:keyHash});
  trace(false, f.dir);
  trace(false, f.snapshot, refs.replace(p.userId, randomUUID()));
  trace(false, f.snapshot, refs.replace(p.id, randomUUID()));
  trace(false, f.snapshot, refs + "extra\n");
  trace(false, f.snapshot, refs, { OPEN_OVERSKILL_OIDC_CLIENT_ID:"another-client" });
  trace(false, f.snapshot, refs, { OVERSKILL_PARTNER_SLUG:"fixture-other" });
  assert.deepEqual(fingerprint(f.dir),live);
  assert.deepEqual(fingerprint(earlier),original);
  assert.deepEqual(fingerprint(f.snapshot),before);

  Object.assign(p, { coreId:randomUUID(), checkoutState:"open", purchaseStatus:"pending",
    checkoutUrl:"https://whop.com/fixture-checkout" });
  save();
  const newer = join(f.home,"later");
  const second = f.backup(true, {}, newer);
  const latest = fingerprint(newer);
  fs.renameSync(f.dir, join(f.home,"detached"));
  trace(false, earlier);
  trace(false, newer, refs.replace(p.userId,randomUUID()));
  assert.deepEqual(trace(true, newer), {...expected, snapshotAt:second.createdAt, receiptId:p.coreId});
  assert.deepEqual(trace(true), {...expected, snapshotAt:first.createdAt, correlationSha256:keyHash});
  assert.equal(fs.existsSync(f.dir), false);
  assert.deepEqual(fingerprint(earlier),original);
  assert.deepEqual(fingerprint(f.snapshot),before);
  assert.deepEqual(fingerprint(newer),latest);
  fs.appendFileSync(file,"changed");
  trace(false);
});

test("local mode refuses the hosted database and a bare archive copy even with the same key", t => {
  const { home, dir, root, config, backup, snapshot } = recoveryFixture(t, true);
  backup(true);
  const local = join(home,"local");
  fs.mkdirSync(local,{mode:0o700});
  const target = join(local,"customers-live.sqlite");
  for (const from of [dir,snapshot]) {
    fs.copyFileSync(join(from,"customers-live.sqlite"),target);
    fs.chmodSync(target,0o640);
    const before = fs.readFileSync(target);
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
      import { loadCustomerRules, loadHostedStore, loadPilotRules } from "./scripts/load-pilot-rules.mjs";
      import assert from "node:assert/strict";
      const pilot = loadPilotRules(process.env);
      const Store = loadHostedStore(pilot, loadCustomerRules(process.env,pilot));
      assert.throws(()=>new Store(process.env.OPEN_OVERSKILL_DATA_DIR,"live"), {code:"hosted_storage_unavailable"});
    `], { cwd:root, env:{...config,OPEN_OVERSKILL_DATA_DIR:local,OPEN_OVERSKILL_HOSTED:undefined},timeout:15_000 });
    assert.ifError(result.error);
    assert.equal(result.status,0,"A hosted volume must require hosted mode");
    assert.equal(fs.statSync(target).mode & 0o777,0o640);
    assert.deepEqual(fs.readFileSync(target),before);
  }
});

test("restoring a pre-removal backup retains the client, never the old sign-in permission", t => {
  const { backup, restore, run, query, destination } = recoveryFixture(t, true);
  const readAccess = db => db.prepare("SELECT ref,grant_id FROM client_invitations").get();
  const active = query(readAccess);
  assert.ok(active.grant_id);
  const original = query(db=>db.prepare("SELECT revision FROM operator_settings").get().revision);
  const saved = backup(true);
  assert.equal(saved.counts.activeSessions,2);
  query(db => db.exec("UPDATE client_invitations SET grant_id=NULL"));
  const closed = query(readAccess);
  assert.equal(closed.grant_id,null);
  const restored = restore(true);
  assert.equal(restored.counts.activeSessions,0);
  const volume = { OPEN_OVERSKILL_DATA_DIR:destination };
  run("check",true,volume);
  const db = new DatabaseSync(join(destination,"customers-live.sqlite"),{readOnly:true});
  try {
    assert.deepEqual(readAccess(db),closed);
    assert.equal(db.prepare("SELECT revision FROM operator_settings").get().revision,original+1);
    for (const table of ["customer_apps","paused_creators","customer_purchases","customer_build_requests"]) {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM "+table).get().n,1,table);
    }
  } finally {db.close();}
  run("check",false,{...volume,OPEN_OVERSKILL_CREATOR_SUBJECTS:'["fixture-first"]'});
  run("check",false,{...volume,OPEN_OVERSKILL_ADMIN_SUBJECT:"fixture-new-admin"});
  query(db=>db.exec("DROP TABLE client_invitations"));
  run("check",false);
});

function fingerprint(dir) {
  return fs.readdirSync(dir).sort().map(name => {
    const file = join(dir, name);
    const stat = fs.lstatSync(file);
    return [name, stat.ino, stat.ctimeMs, createHash("sha256").update(fs.readFileSync(file)).digest("hex")];
  });
}

function readRecoveryData(dir) {
  // Opening a backup normally could create its own WAL and shared memory files.
  const uri = pathToFileURL(join(dir, "customers-live.sqlite")).href + "?mode=ro&immutable=1";
  const db = new DatabaseSync(uri, { readOnly:true });
  try {
    const rows = table => db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all();
    const saved = ["customers", "customer_creators", "hosted_volume", "operator_installation", "operator_settings",
      "operator_templates", "operator_changes", "customer_apps", "customer_build_requests", "customer_operations",
      "build_limits", "paused_creators", "customer_purchases"];
    const access = ["customer_sessions", "oidc_attempts", "renewal_grants"];
    return { saved:Object.fromEntries(saved.map(table => [table, rows(table)])), access:access.map(rows) };
  } finally { db.close(); }
}

test("hosted recovery preserves the operator, app, receipt and holds and revokes access only on the new volume", t => {
  const { backup, restore, run, assertRedacted, sensitive, snapshot, destination, home, dir } = recoveryFixture(t);
  const original = readRecoveryData(dir);
  assert.deepEqual(original.access.map(rows => rows.length), [2, 1, 1]);
  for (const rows of Object.values(original.saved)) assert.ok(rows.length);
  const app = JSON.parse(original.saved.customer_apps[0].data);
  assert.equal(app.receipt.kind, "edit");
  assert.equal(app.priorConfirmed.jobId, "fixture-job");
  const archived = backup(true);
  assert.equal(archived.counts.activeSessions, 2);
  assert.equal(archived.counts.verifiedOperationReceipts, 1);
  assert.deepEqual(fs.readdirSync(snapshot).sort(), ["backup.json", "customers-live.sqlite"]);
  assert.equal(fs.statSync(snapshot).mode & 0o777, 0o700);
  for (const name of fs.readdirSync(snapshot)) assert.equal(fs.statSync(join(snapshot, name)).mode & 0o777, 0o600);
  const manifest = fs.readFileSync(join(snapshot, "backup.json"), "utf8");
  assertRedacted(manifest);
  const { sha256, mac } = JSON.parse(manifest);
  assert.equal(archived.sha256, sha256);
  assert.ok(!JSON.stringify(archived).includes(mac));
  sensitive.push(mac);
  const before = fingerprint(snapshot);
  const archivedData = readRecoveryData(snapshot);
  const marker = archivedData.saved.hosted_volume;
  assert.equal(marker.length, 1);
  assert.equal(marker[0].singleton, 1);
  assert.ok(typeof marker[0].signature === "string" && marker[0].signature.length > 0);
  assert.notEqual(marker[0].signature, original.saved.hosted_volume[0].signature);
  sensitive.push(marker[0].signature);
  assert.deepEqual(archivedData, { saved:{ ...original.saved, hosted_volume:marker }, access:original.access });
  run("check", false, { OPEN_OVERSKILL_DATA_DIR:snapshot });
  run("start", false, { OPEN_OVERSKILL_DATA_DIR:snapshot });
  // A copied archive must stay unusable even if the manifest was left behind.
  const bare = join(home, "bare");
  fs.mkdirSync(bare, { mode:0o700 });
  const bareFile = join(bare, "customers-live.sqlite");
  fs.copyFileSync(join(snapshot, "customers-live.sqlite"), bareFile);
  fs.chmodSync(bareFile, 0o600);
  run("check", false, { OPEN_OVERSKILL_DATA_DIR:bare });
  backup(false);
  const restoredReport = restore(true);
  assert.equal(restoredReport.sha256, sha256);
  assert.deepEqual(restoredReport.removed, { customer_sessions:2, oidc_attempts:1, renewal_grants:1 });
  assert.deepEqual(restoredReport.counts, { ...archived.counts, activeSessions:0, pendingLogins:0, renewalGrants:0 });
  assert.equal(fs.statSync(destination).mode & 0o777, 0o700);
  assert.equal(fs.statSync(join(destination, "customers-live.sqlite")).mode & 0o777, 0o600);
  const interrupted = join(destination, ".preparing");
  fs.writeFileSync(interrupted, "", { mode:0o600 });
  run("check", false, { OPEN_OVERSKILL_DATA_DIR:destination });
  fs.unlinkSync(interrupted);
  run("check", true, { OPEN_OVERSKILL_DATA_DIR:destination });
  assert.deepEqual(readRecoveryData(destination), { saved:original.saved, access:[[], [], []] });
  const restored = fingerprint(destination);
  restore(false);
  assert.deepEqual(fingerprint(destination), restored);
  assert.deepEqual(fingerprint(snapshot), before);
  assert.deepEqual(readRecoveryData(dir), original);
});

test("hosted backup needs an idle source, valid installation and authenticated ready creator", t => {
  const { dir, query, snapshot, backup } = recoveryFixture(t);
  const leaseFile = join(dir, "hosted-run.sqlite");
  fs.writeFileSync(leaseFile, "", { mode:0o600 });
  const lease = new DatabaseSync(leaseFile);
  try {
    lease.exec("BEGIN IMMEDIATE");
    backup(false);
    assert.equal(fs.existsSync(snapshot), false);
  } finally { lease.close(); }
  // SQL structure alone is insufficient. Test an unreadable credential,
  // then a valid encrypted record whose creator is not ready.
  const original = query(db => db.prepare("SELECT encrypted FROM customer_creators").get().encrypted);
  query(db => db.exec("UPDATE customer_creators SET encrypted='fixture-broken-record'"));
  backup(false);
  assert.equal(fs.existsSync(snapshot), false);
  query(db => db.prepare("UPDATE customer_creators SET encrypted=?,state='recovery_required'").run(original));
  backup(false);
  assert.equal(fs.existsSync(snapshot), false);
  query(db => db.exec("UPDATE customer_creators SET state='ready'; DELETE FROM hosted_volume"));
  backup(false);
  assert.equal(fs.existsSync(snapshot), false);
});

test("hosted backup and restore refuse a different origin, parent or key without replacing either volume", t => {
  const { backup, restore, snapshot, destination, dir } = recoveryFixture(t);
  const other = "https://second.example.invalid";
  const wrongInstallations = [
    { OPEN_OVERSKILL_ORIGIN:other, OVERSKILL_PARTNER_EMBED_ORIGINS:other },
    { OVERSKILL_PARTNER_SLUG:"fixture-other" },
    { OPEN_OVERSKILL_PARENT_TEAM_ID:"712345679" },
    { OPEN_OVERSKILL_ENCRYPTION_KEY:randomBytes(32).toString("base64") },
  ];
  const original = readRecoveryData(dir);
  for (const overrides of wrongInstallations) {
    backup(false, overrides);
    assert.equal(fs.existsSync(snapshot), false);
  }
  backup(true);
  const before = fingerprint(snapshot);
  for (const overrides of [...wrongInstallations, { OPEN_OVERSKILL_ADMIN_SUBJECT:"fixture-different-admin" }]) {
    restore(false, overrides);
    assert.equal(fs.existsSync(destination), false);
  }
  restore(false, { OPEN_OVERSKILL_DATA_DIR:dir });
  assert.deepEqual(readRecoveryData(dir), original);
  assert.deepEqual(fingerprint(snapshot), before);
});

test("only the explicit attribution upgrade accepts a signed unpinned backup and binds the new volume once", t => {
  const { config, run, query, backup, restore, dir, snapshot, destination, sensitive } = recoveryFixture(t, true);
  const volume = { OPEN_OVERSKILL_DATA_DIR:destination };
  const upgrade = (ok, overrides = {}) => run("upgrade-attribution", ok, {...volume, ...overrides}, snapshot);
  const original = readRecoveryData(dir);
  const { createdAt } = backup(true);
  const other = { OVERSKILL_PARTNER_SLUG:"fixture-other" };
  upgrade(false);
  upgrade(false, other);
  assert.equal(fs.existsSync(destination), false);

  // Reproduce the previous release's formats independently on synthetic data.
  const key = Buffer.from(config.OPEN_OVERSKILL_ENCRYPTION_KEY, "base64");
  const sign = values => createHmac("sha256", key).update(JSON.stringify(values)).digest("hex");
  const installation = [origin, config.OPEN_OVERSKILL_PARENT_TEAM_ID, config.OPEN_OVERSKILL_OIDC_ISSUER,
    config.OPEN_OVERSKILL_OIDC_CLIENT_ID];
  const admin = config.OPEN_OVERSKILL_ADMIN_SUBJECT;
  function setLegacyMarker(db, type) {
    const marker = sign(["open-overskill/"+type+"/v1", ...installation, "managed-invitations/v1", admin]);
    sensitive.push(marker);
    db.prepare("UPDATE hosted_volume SET signature=? WHERE singleton=1").run(marker);
  }
  query(db => setLegacyMarker(db, "hosted"));
  run("check", false);
  const database = join(snapshot, "customers-live.sqlite");
  const db = new DatabaseSync(database);
  try { setLegacyMarker(db, "archive"); } finally { db.close(); }
  upgrade(false); // Stale MAC.
  const sha256 = createHash("sha256").update(fs.readFileSync(database)).digest("hex");
  const mac = sign(["open-overskill/backup/v1", ...installation, admin, createdAt, sha256]);
  sensitive.push(mac);
  fs.writeFileSync(join(snapshot,"backup.json"), JSON.stringify({version:1, createdAt, sha256, mac}) + "\n");
  const source = fingerprint(snapshot);
  const prior = fingerprint(dir);
  restore(false);
  upgrade(false, { OPEN_OVERSKILL_DATA_DIR:dir });
  upgrade(false, { OPEN_OVERSKILL_ADMIN_SUBJECT:"fixture-new-admin" });
  assert.equal(fs.existsSync(destination), false);
  const result = upgrade(true);
  assert.equal(result.sha256, sha256);
  assert.equal(result.counts.activeSessions, 0);
  run("check", true, volume);
  run("check", false, {...volume, ...other});
  const current = readRecoveryData(destination);
  assert.deepEqual(current.saved.hosted_volume, original.saved.hosted_volume);
  assert.deepEqual(current.access.map(rows => rows.length), [0,0,0]);
  for (const name of ["customer_creators", "customer_apps", "customer_purchases", "paused_creators"]) {
    assert.deepEqual(current.saved[name], original.saved[name]);
  }
  const prepared = fingerprint(destination);
  upgrade(false);
  assert.deepEqual(fingerprint(destination), prepared);
  assert.deepEqual(fingerprint(dir), prior);
  assert.deepEqual(fingerprint(snapshot), source);
});

test("hosted recovery rejects unsafe paths, linked files and a backup with sidecars", t => {
  const { run, backup, restore, root, home, snapshot, destination } = recoveryFixture(t);
  fs.chmodSync(root, 0o700);
  const link = join(home, "via-symlink");
  fs.symlinkSync(home, link, "dir");
  const shared = join(home, "shared");
  fs.mkdirSync(shared);
  fs.chmodSync(shared, 0o755);
  const unsafe = ["relative", join(link, "unsafe"), join(shared, "unsafe"), join(root, "unsafe")];
  for (const path of unsafe) {
    backup(false, {}, path);
    assert.equal(fs.existsSync(path), false);
  }
  backup(true);
  for (const path of unsafe) {
    restore(false, { OPEN_OVERSKILL_DATA_DIR:path });
    assert.equal(fs.existsSync(path), false);
  }
  run("restore", false, { OPEN_OVERSKILL_DATA_DIR:destination }, join(link, "backup"));
  assert.equal(fs.existsSync(destination), false);
  const manifest = join(snapshot, "backup.json");
  const original = join(home, "original.json");
  fs.renameSync(manifest, original);
  fs.symlinkSync(original, manifest);
  restore(false);
  assert.equal(fs.existsSync(destination), false);
  fs.unlinkSync(manifest);
  fs.renameSync(original, manifest);
  const database = join(snapshot, "customers-live.sqlite");
  const alias = join(home, "alias.sqlite");
  fs.linkSync(database, alias);
  restore(false);
  assert.equal(fs.existsSync(destination), false);
  fs.unlinkSync(alias);
  fs.writeFileSync(database + "-wal", "fixture-sidecar", { mode:0o600 });
  restore(false);
  assert.equal(fs.existsSync(destination), false);
  assert.equal(fs.readFileSync(database + "-wal", "utf8"), "fixture-sidecar");
});

test("hosted restore authenticates the archive even if a modified database has a matching checksum", t => {
  const { backup, restore, snapshot, destination, sensitive } = recoveryFixture(t);
  backup(true);
  const manifest = join(snapshot, "backup.json");
  const database = join(snapshot, "customers-live.sqlite");
  const digest = () => createHash("sha256").update(fs.readFileSync(database)).digest("hex");
  const original = JSON.parse(fs.readFileSync(manifest, "utf8"));
  assert.equal(original.sha256, digest());
  assert.match(original.mac, /^[0-9a-f]{64}$/);
  sensitive.push(original.mac);
  function reject(change) {
    fs.writeFileSync(manifest, JSON.stringify({ ...original, ...change }) + "\n");
    const before = fingerprint(snapshot);
    restore(false);
    assert.equal(fs.existsSync(destination), false);
    assert.deepEqual(fingerprint(snapshot), before);
  }
  reject({ createdAt:new Date(Date.parse(original.createdAt) - 1000).toISOString() });
  reject({ mac:"0".repeat(64) });
  const db = new DatabaseSync(database);
  try { db.exec("UPDATE operator_settings SET revision=revision+1"); } finally { db.close(); }
  assert.notEqual(original.sha256, digest());
  assert.deepEqual(fs.readdirSync(snapshot).sort(), ["backup.json", "customers-live.sqlite"]);
  reject({});
  reject({ sha256:digest() });
});
