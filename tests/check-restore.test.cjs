const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { spawnSync } = require("node:child_process");
const { randomBytes, randomUUID, createCipheriv, createHash } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync, backup } = require("node:sqlite");
const ts = require("typescript");

const root = join(__dirname, "..");
const tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "restore-private-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
for (const name of ["customer-store", "operation-receipt", "customer-configuration", "pilot-security"]) {
  const source = fs.readFileSync(join(root, "lib", name + ".ts"), "utf8");
  fs.writeFileSync(join(tmp, name + ".js"), ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText);
}
const { CustomerStore } = require(join(tmp, "customer-store.js"));
const { operationReceiptScope, hostedConfiguration, hostedVolumeSignature } = require(join(tmp, "customer-configuration.js"));
const secret = randomBytes(32).toString("base64");
const sensitive = ["restore-private-", "test-user@example.invalid", "redaction-canary", secret];
fs.writeFileSync(join(tmp, ".env.local"), "OPEN_OVERSKILL_ENCRYPTION_KEY=" + secret + "\n");

async function fixture(mode = "demo", ready = true, populate) {
  const source = fs.mkdtempSync(join(tmp, "source-"));
  const dir = fs.mkdtempSync(join(tmp, "copy-"));
  const file = join(dir, "customers-" + mode + ".sqlite");
  const key = join(dir, "demo-encryption-key");
  const previous = process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
  let store;
  try {
    if (mode === "live") process.env.OPEN_OVERSKILL_ENCRYPTION_KEY = secret;
    else delete process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
    store = new CustomerStore(source, mode);
  } finally {
    if (previous === undefined) delete process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
    else process.env.OPEN_OVERSKILL_ENCRYPTION_KEY = previous;
  }
  try {
    const user = store.upsertIdentity({ issuer: "https://example.invalid", subject: "redaction-canary",
      name: "redaction-canary", email: "test-user@example.invalid", emailVerified: true });
    sensitive.push(user.id);
    if (ready) store.saveCreator(user.id, { key: "redaction-canary", provisioned: { team: { id: 11 } } });
    const until = Date.now() + 600000;
    const session = store.createSession(user.id, until);
    sensitive.push(session);
    store.allowRenewal(session, 3, until);
    if (populate) populate(store,user);
    else {
      store.claimOperation(user.id, "app-write");
      store.saveApp(user.id, { id: "a", userId: user.id, submissionState: "unknown", updatedAt: "now" });
    }
    store.beginPurchase({ id: "p", userId: user.id, checkoutState: "submitting", createdAt: "now" });
    const db = new DatabaseSync(join(source, "customers-" + mode + ".sqlite"), { readOnly: true });
    try { await backup(db, file); } finally { db.close(); }
    fs.chmodSync(file, 0o600);
    if (mode === "demo") fs.copyFileSync(join(source, "demo-encryption-key"), key);
  } finally { store.close(); }
  return { dir, file, key };
}

function run(args, ok = false, env = {}) {
  const r = spawnSync(process.execPath, [join(root, "scripts/check-restore.mjs"), ...args], {
    cwd: tmp, encoding: "utf8", env: { PATH: process.env.PATH, ...env },
  });
  for (const value of sensitive) assert.ok(!(r.stdout + r.stderr).includes(value), "private value leaked");
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, ok ? 0 : 1, json.reason);
  assert.equal(json.verified, ok);
  if (!ok) assert.deepEqual(Object.keys(json), ["verified", "reason"]);
  return json;
}
function fingerprint(dir) {
  return fs.readdirSync(dir).map(name => {
    const path = join(dir, name);
    return [name, fs.lstatSync(path).ctimeMs, createHash("sha256").update(fs.readFileSync(path)).digest("hex")];
  });
}

test("standalone online backup authenticates the stored key and returns only aggregate counts without sidecars or writes", async () => {
  const { dir } = await fixture();
  const before = fingerprint(dir);
  const json = run(["--demo", dir], true);
  assert.deepEqual(json, { verified: true, mode: "demo", counts: {
    verifiedCreators: 1, pendingRenewals: 0, verifiedOperationReceipts: 0, activeSessions: 1, pendingLogins: 0, renewalGrants: 1,
    pausedCreators: 0, agencyTemplates: 0, writeLocks: 1, unsettledCreators: 0, unsettledApps: 1, activePurchases: 1,
  } });
  assert.deepEqual(fingerprint(dir), before);
});

function quiz(store, creator) {
  const content = {title:"Quiz",headline:"Choose",question:"Which one?",cta:"Book",
    choices:[{label:"A",result:"First"},{label:"B",result:"Second"}]};
  store.updateOperator(creator.id,0,{action:"template",content,recipients:[creator.id]});
  const {id,version} = store.templates()[0];
  return {id,version,business:"Private Quiz Canary",color:"grass",question:"Ready?",
    destination:"https://booking.example.invalid/quiz-private-canary",
    routes:[null,{cta:"Call",destination:"https://booking.example.invalid/alternate"}]};
}

test("a saved quiz survives checkout, withdrawal and offline restore but cannot be transplanted across clients or revisions", async () => {
  let saved, owner, other;
  const {dir,file} = await fixture("demo",true,(store,user) => {
    owner = user.id;
    other = store.upsertIdentity({...user,subject:"second"}).id;
    const campaign = quiz(store,user);
    assert.equal(store.quizDraft(owner),null);
    assert.throws(()=>store.changeQuizDraft(other,null,campaign),{code:"stale_template"});
    saved = store.changeQuizDraft(owner,null,campaign);
    sensitive.push(saved.revision,campaign.business,campaign.destination);
    store.updateOperator(owner,1,{action:"withdraw",reference:campaign});
    assert.throws(()=>store.changeQuizDraft(owner,saved.revision,campaign),{code:"stale_template"});
  });
  const original = fs.readFileSync(file);
  for (const field of [saved.campaign.business,saved.campaign.destination]) assert.ok(!original.includes(field));
  const before = fingerprint(dir);
  assert.equal(run(["--demo",dir],true).counts.activePurchases,1);
  assert.deepEqual(fingerprint(dir),before);
  for (const change of [
    db => db.prepare("UPDATE customer_quiz_drafts SET user_id=?").run(other),
    db => db.prepare("UPDATE customer_quiz_drafts SET revision=?").run(randomUUID()),
    db => db.exec("UPDATE customer_quiz_drafts SET encrypted=substr(encrypted,1,20)||substr(encrypted,29)"),
    db => db.exec("DROP TABLE customer_quiz_drafts; CREATE TABLE customer_quiz_drafts(user_id TEXT)")
  ]) {
    const db = new DatabaseSync(file);
    try { change(db); } finally { db.close(); }
    assert.equal(run(["--demo",dir]).reason,"quiz_draft_invalid");
    fs.writeFileSync(file,original);
  }
  const restored = new CustomerStore(dir,"demo");
  try {
    assert.equal(restored.quizDraft(other),null);
    assert.deepEqual(restored.quizDraft(owner),saved);
    assert.equal(restored.changeQuizDraft(owner,saved.revision,null),null);
    assert.equal(restored.quizDraft(owner),null);
  } finally { restored.close(); }
});

test("offline restore preserves an explicitly deferred default link and still requires custom answer links", async () => {
  let saved, owner;
  const {dir}=await fixture("demo",true,(store,user)=>{
    owner=user.id;
    saved=store.changeQuizDraft(owner,null,{...quiz(store,user),destination:""});
    sensitive.push(saved.revision,saved.campaign.business,saved.campaign.routes[1].destination);
  });
  const before=fingerprint(dir);
  assert.equal(run(["--demo",dir],true).counts.unsettledApps,0);
  assert.deepEqual(fingerprint(dir),before);
  const restored=new CustomerStore(dir,"demo");
  try { assert.deepEqual(restored.quizDraft(owner),saved); } finally { restored.close(); }
  for (const patch of [{destination:undefined},{destination:" "},{destination:"",routes:[null,{cta:"Call",destination:""}]}]) {
    const copy=await fixture("demo",true,(store,user)=>{
      store.changeQuizDraft(user.id,null,{...quiz(store,user),...patch});
    });
    assert.equal(run(["--demo",copy.dir]).reason,"quiz_draft_invalid");
  }
});

test("rejected builds preserve the quiz, delayed confirmations consume only their own revision after restart", async () => {
  let owner, draft, app;
  const {dir} = await fixture("demo",true,(store,user) => {
    owner = user.id;
    const campaign = quiz(store,user);
    const first = store.changeQuizDraft(owner,null,campaign);
    draft = store.changeQuizDraft(owner,first.revision,{...campaign,question:"Updated?"});
    const changed = {status:409,code:"draft_changed"};
    assert.throws(()=>store.changeQuizDraft(owner,null,campaign),changed);
    assert.throws(()=>store.changeQuizDraft(owner,first.revision,null),changed);
    assert.throws(()=>store.changeQuizDraft(owner,draft.revision,{...campaign,id:randomUUID()}),changed);
    app = {id:randomUUID(),userId:owner,appId:"",jobId:null,requestId:randomUUID(),submissionState:"pending",
      campaign:{...store.templates()[0],...campaign},draftRevision:draft.revision,updatedAt:new Date().toISOString()};
    assert.throws(()=>store.reserveBuild(owner,{...app,draftRevision:first.revision}),changed);
    assert.throws(()=>store.reserveBuild(owner,{...app,campaign:{...app.campaign,version:2}}),changed);
    assert.equal(store.workspaceLimits(owner).apps,0);
    assert.equal(store.workspaceLimits(owner).builds,0);
    const {day,pending} = store.reserveBuild(owner,app);
    store.releaseBuild(owner,day,pending);
    assert.deepEqual(store.quizDraft(owner),draft);
    assert.equal(store.workspaceLimits(owner).builds,0);
    store.reserveBuild(owner,app);
    store.updateApp(owner,app.id,{submissionState:"unknown"});
  });
  assert.equal(run(["--demo",dir],true).counts.unsettledApps,1);
  const restored = new CustomerStore(dir,"demo");
  try {
    assert.deepEqual(restored.quizDraft(owner),draft);
    const newer = restored.changeQuizDraft(owner,draft.revision,{...draft.campaign,question:"Another?"});
    const confirm = pending => restored.finishAppWrite(owner,pending,{...pending,submissionState:"confirmed",appId:randomUUID(),jobId:randomUUID()});
    confirm(restored.getApp(owner,app.id));
    assert.deepEqual(restored.quizDraft(owner),newer);
    const {pending} = restored.reserveBuild(owner,{...app,id:randomUUID(),requestId:randomUUID(),draftRevision:newer.revision});
    const confirmed = confirm(pending);
    assert.equal(restored.quizDraft(owner),null);
    assert.equal(Object.hasOwn(restored.getApp(owner,confirmed.id),"draftRevision"),false);
    assert.equal(restored.workspaceLimits(owner).builds,2);
  } finally { restored.close(); }
});

// Exercise the real write transactions and a standalone SQLite backup. Each
// client has one interrupted operation and no live provider or identity calls.
async function operationFixture(lostRenewal = false) {
  const holds = {};
  const correlations = {};
  const copy = await fixture("live",true,(store,first) => {
    for (const [index,kind] of ["build","edit","deploy"].entries()) {
      const user = index === 0 ? first : store.upsertIdentity({issuer:first.issuer,subject:"redaction-canary-"+kind,
        name:"Test",emailVerified:true,email:kind+"@example.invalid"});
      const binding = {id:101+index,teamId:21+index,keyId:301+index,externalId:user.externalCreatorId};
      store.saveCreator(user.id,{key:"redaction-canary",binding,provisioned:{team:{id:binding.teamId}}});
      const intent = {kind,bindingId:binding.id,teamId:binding.teamId,payloadSha256:randomBytes(32).toString("hex")};
      const time = new Date().toISOString();
      const app = {id:randomUUID(),userId:user.id,requestId:randomUUID(),appId:"",jobId:null,
        name:"Test",prompt:"redaction-canary",status:null,messages:[],publishedUrl:null,deployState:"idle",
        createdAt:time,updatedAt:time,simulated:false,submissionState:"pending"};
      if (kind === "build") {
        store.reserveBuild(user.id,app,undefined,()=>intent);
      } else {
        const {pending} = store.reserveBuild(user.id,app);
        const appId = "app-"+kind, jobId = "job-"+kind;
        const prior = store.finishAppWrite(user.id,pending,{...app,appId,jobId,submissionState:"confirmed",
          status:{app_id:appId,job_id:jobId,status:"completed"}});
        if (kind === "deploy") store.reserveDeployment(user.id,prior,intent);
        else {
          store.reserveBuild(user.id,{...app,appId,requestId:randomUUID()},prior,()=>intent);
          store.updateApp(user.id,app.id,{submissionState:"unknown"});
        }
      }
      const saved = store.getApp(user.id,app.id);
      assert.match(saved.operationToken,/^receipt-v1:/);
      const key = store.receiptKey(saved);
      correlations[kind] = createHash("sha256").update(key).digest("hex");
      sensitive.push(user.id,app.id,saved.requestId,key,saved.operationToken,saved.receipt.payloadSha256,saved.receipt.encryptedKey);
      holds[kind] = saved;
      if (lostRenewal && kind === "edit") {
        const now = Date.now();
        const provisioned = {team:{id:binding.teamId}};
        store.saveCreator(user.id,{key:"redaction-canary",provisioned,renewalStarted:now,
          binding:{...binding,expiresAt:new Date(now-1000).toISOString()}});
        store.recordMissingKey(user.id,{...binding,keyId:9001,expiresAt:new Date(now+86400000).toISOString()},provisioned);
        assert.equal(store.getCreator(user.id).state,"recovery_required");
      }
    }
  });
  const original = fs.readFileSync(copy.file);
  function change(mutate) {
    fs.writeFileSync(copy.file, original);
    const db = new DatabaseSync(copy.file);
    try { mutate(db); } finally { db.close(); }
  }
  function save(db, app) {
    assert.equal(db.prepare("UPDATE customer_apps SET data=? WHERE user_id=? AND id=?")
      .run(JSON.stringify(app),app.userId,app.id).changes,1);
  }
  function verify(expected = true) {
    const before = fingerprint(copy.dir);
    const out = run(["--live",copy.dir],expected,{OPEN_OVERSKILL_ENCRYPTION_KEY:secret});
    assert.deepEqual(fingerprint(copy.dir),before);
    return out;
  }
  return { ...holds, change, save, verify, copy, correlations };
}

test("hosted support traces only an exact held operation from a signed archive after restart", async () => {
  const {build, edit, deploy, copy, correlations, change} = await operationFixture(true);
  const origin = "https://studio.example.invalid";
  const env = {
    PATH:process.env.PATH, HOME:tmp, NODE_ENV:"production", OVERSKILL_MOCK:"0", OPEN_OVERSKILL_HOSTED:"1",
    OPEN_OVERSKILL_ORIGIN:origin, OVERSKILL_PARTNER_EMBED_ORIGINS:origin, OVERSKILL_PARTNER_SLUG:"trace-studio",
    OVERSKILL_LIVE_ENABLED:"1", OVERSKILL_API_BASE:"https://www.overskill.com",
    OVERSKILL_PARTNER_API_KEY:"redaction-canary", OPEN_OVERSKILL_OPERATOR_TOKEN:randomBytes(32).toString("hex"),
    OPEN_OVERSKILL_DATA_DIR:copy.dir, OPEN_OVERSKILL_ENCRYPTION_KEY:secret, OPEN_OVERSKILL_OPERATION_RECEIPTS:"1",
    OPEN_OVERSKILL_OIDC_ISSUER:"https://example.invalid", OPEN_OVERSKILL_OIDC_CLIENT_ID:"fixture-client",
    OPEN_OVERSKILL_OIDC_CLIENT_SECRET:"redaction-canary", OPEN_OVERSKILL_PARENT_TEAM_ID:"712345678",
    OPEN_OVERSKILL_ADMIN_SUBJECT:"admin", OPEN_OVERSKILL_CREATOR_SUBJECTS:'["redaction-canary","redaction-canary-edit"]',
  };
  // Bind this isolated fixture as a hosted volume. The real backup command
  // must reopen it and verify all pending keys and their creator bindings.
  const config = hostedConfiguration(env);
  change(db => {
    db.exec("CREATE TABLE hosted_volume(singleton INTEGER PRIMARY KEY, signature TEXT NOT NULL)");
    db.prepare("INSERT INTO hosted_volume VALUES(1,?)").run(hostedVolumeSignature(Buffer.from(secret,"base64"),config));
    db.prepare("INSERT INTO operator_installation VALUES(1,?,?)").run(config.team,config.issuerValue);
  });
  const kit = join(tmp,"kit");
  for (const name of ["scripts/hosted.mjs","scripts/hosted-snapshot.mjs","scripts/check-restore.mjs",
    "scripts/load-pilot-rules.mjs","scripts/draft-listener.mjs","lib/pilot-security.ts",
    "lib/operation-receipt.ts", "lib/customer-store.ts","lib/customer-configuration.ts"]) {
    fs.cpSync(join(root,name),join(kit,name));
  }
  fs.symlinkSync(join(root,"node_modules"),join(kit,"node_modules"),"dir");
  const archive = join(tmp,"signed-operations");
  function command(action, input, success=true, overrides={}) {
    const p = spawnSync(process.execPath,["scripts/hosted.mjs",action,archive],{
      cwd:kit, env:{...env,...overrides}, input, encoding:"utf8", timeout:15000,
    });
    assert.ifError(p.error);
    for (const s of sensitive) assert.ok(!(p.stdout+p.stderr).includes(s),"private value leaked");
    const result = JSON.parse(p.stdout);
    assert.equal(p.status,success ? 0 : 1,result.reason);
    if (!success) assert.deepEqual(result,{ok:false,reason:"operation_trace_unavailable"});
    return result;
  }
  const backup = command("backup");
  assert.equal(backup.counts.verifiedOperationReceipts,3);
  assert.equal(new Date(backup.createdAt).toISOString(),backup.createdAt);
  fs.renameSync(copy.dir,copy.dir+"-offline");
  const before = fingerprint(archive);
  for (const app of [build,edit,deploy]) {
    const kind = app.receipt.kind;
    assert.deepEqual(command("trace-operation",[app.userId,app.id,kind,""].join("\r\n")),
      {ok:true,command:"trace-operation",kind,correlationSha256:correlations[kind],snapshotAt:backup.createdAt});
  }
  for (const bad of [[edit.userId,build.id,"build"],[build.userId,build.id,"edit"],
    [edit.userId,edit.priorConfirmed.requestId,"edit"],[deploy.userId,deploy.requestId,"deploy"],
    [build.userId,build.id],[build.userId,build.id,"build","extra"],[build.userId,build.id,"publish"]]) {
    command("trace-operation",bad.join("\n"),false);
  }
  const refs = [build.userId,build.id,"build"].join("\n");
  command("trace-operation",refs,false,{OVERSKILL_PARTNER_SLUG:"another-studio"});
  assert.deepEqual(fingerprint(archive),before);
  assert.equal(fs.existsSync(copy.dir),false);
  // Editing just the backup time must invalidate the seal, even when
  // the database and encrypted operation key are completely unchanged.
  const manifest = join(archive,"backup.json");
  const original = fs.readFileSync(manifest,"utf8");
  const oldTime = new Date(Date.parse(backup.createdAt)-86_400_000).toISOString();
  assert.ok(original.includes(backup.createdAt));
  fs.writeFileSync(manifest,original.replace(backup.createdAt,oldTime));
  command("trace-operation",refs,false);
  fs.writeFileSync(manifest,original);
  assert.equal(command("trace-operation",refs).snapshotAt,backup.createdAt);
  const damaged = join(archive,"customers-live.sqlite");
  fs.appendFileSync(damaged,"changed");
  const altered = fingerprint(archive);
  command("trace-operation",refs,false);
  assert.deepEqual(fingerprint(archive),altered);
});

function encryptedReceipt(app, value) {
  const {userId,id,operationToken,receipt} = app;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm",Buffer.from(secret,"base64"),iv);
  cipher.setAAD(Buffer.from(operationReceiptScope(userId,id,operationToken,receipt,receipt.day)));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
  return ["v1",iv.toString("base64"),cipher.getAuthTag().toString("base64"),encrypted.toString("base64")].join(".");
}

test("a pending edit survives a missing renewal key for the original binding without counting that creator as ready", async () => {
  const {verify} = await operationFixture(true);
  const {counts} = verify();
  assert.equal(counts.verifiedOperationReceipts,3);
  assert.equal(counts.verifiedCreators,2);
  assert.equal(counts.unsettledCreators,1);
});

test("verifies pending build, edit and deployment keys, including the first unprefixed receipt format", async () => {
  const {build,change,save,verify} = await operationFixture();
  const report = verify();
  assert.equal(report.counts.verifiedOperationReceipts,3);
  assert.equal(report.counts.unsettledApps,3);
  assert.equal(report.counts.writeLocks,3);
  change(db=>{
    const old = {...build,operationToken:randomUUID()};
    old.receipt = {...old.receipt,encryptedKey:encryptedReceipt(old,randomUUID())};
    db.prepare("UPDATE customer_operations SET token=? WHERE user_id=?").run(old.operationToken,old.userId);
    save(db,old);
  });
  assert.equal(verify().counts.verifiedOperationReceipts,3);
});

test("rejects truncated, noncanonical, malformed, transplanted or missing receipt keys", async () => {
  const {build,edit,change,save,verify} = await operationFixture();
  const original = build.receipt.encryptedKey;
  const parts = original.split(".");
  parts[2] = parts[2].slice(0,16);
  for (const encryptedKey of [undefined, parts.join("."), original+".extra", original+" ", edit.receipt.encryptedKey,
    encryptedReceipt(build,"00000000-0000-1000-8000-000000000000")]) {
    change(db=>save(db,{...build,receipt:{...build.receipt,encryptedKey}}));
    assert.equal(verify(false).reason,"operation_receipt_invalid");
  }
  change(db=>save(db,{...build,receipt:{...build.receipt,payloadSha256:randomBytes(32).toString("hex")}}));
  assert.equal(verify(false).reason,"operation_receipt_invalid");
});

test("rejects orphaned and conflicting protected holds, wrong creator bindings and broken rollback history", async () => {
  const {build,edit,deploy,change,save,verify} = await operationFixture();
  for (const mutate of [
    db=>save(db,{...build,receipt:undefined}),
    db=>save(db,{...build,operationToken:undefined}),
    db=>save(db,{...build,receipt:undefined,operationToken:undefined}),
    db=>db.prepare("DELETE FROM customer_operations WHERE user_id=?").run(build.userId),
    db=>db.prepare("UPDATE customer_operations SET token=? WHERE user_id=?").run(randomUUID(),edit.userId),
    db=>{
      db.prepare("DELETE FROM customer_build_requests WHERE user_id=?").run(build.userId);
      db.prepare("DELETE FROM customer_apps WHERE user_id=?").run(build.userId);
    },
    db=>db.prepare("INSERT INTO customer_apps VALUES(?,?,?,?)").run(build.userId,"another",
      JSON.stringify({id:"another",userId:build.userId,submissionState:"unknown"}),"now"),
    db=>db.prepare("DELETE FROM build_limits WHERE user_id=?").run(build.userId),
    db=>db.prepare("UPDATE customers SET external_creator_id='other' WHERE id=?").run(deploy.userId),
    db=>{
      const moved = {...edit,receipt:{...edit.receipt,teamId:build.receipt.teamId,bindingId:build.receipt.bindingId}};
      moved.receipt.encryptedKey = encryptedReceipt(moved,randomUUID());
      save(db,moved);
    },
    db=>save(db,{...edit,priorConfirmed:{...edit.priorConfirmed,userId:build.userId}}),
    db=>save(db,{...edit,priorConfirmed:{...edit.priorConfirmed,appId:"someone-else"}}),
    db=>save(db,{...edit,priorConfirmed:{...edit.priorConfirmed,status:{...edit.priorConfirmed.status,status:"queued"}}}),
    db=>save(db,{...deploy,priorConfirmed:{...deploy.priorConfirmed,jobId:"different"}}),
    db=>save(db,{...deploy,submissionState:"unknown"}),
    db=>save(db,{...deploy,deploymentId:888}),
    db=>save(db,{...build,requestId:undefined}),
    db=>{
      db.exec("CREATE TABLE declined_builds(user_id TEXT,request_hash TEXT,local_app TEXT)");
      db.prepare("INSERT INTO declined_builds VALUES(?,?,NULL)").run(build.userId,createHash("sha256").update(build.requestId).digest("hex"));
    },
  ]) {
    change(mutate);
    assert.equal(verify(false).reason,"operation_receipt_invalid");
  }
  change(db=>db.prepare("DELETE FROM customer_build_requests WHERE request_id=?").run(edit.priorConfirmed.requestId));
  assert.equal(verify(false).reason,"invalid_or_incomplete_backup");
});

test("checks the build journal without modifying legacy backups or accepting missing references", async () => {
  const { dir, file } = await fixture();
  const original = fs.readFileSync(file);
  function change(sql) {
    fs.writeFileSync(file, original);
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  }
  const legacy = "DROP TABLE customer_build_requests; PRAGMA user_version=0;";
  change(legacy);
  const prior = fingerprint(dir);
  run(["--demo", dir], true);
  assert.deepEqual(fingerprint(dir), prior);
  const ref = "UPDATE customer_apps SET data=json_set(data,'$.requestId','redaction-canary');";
  const index = "INSERT INTO customer_build_requests SELECT user_id,'redaction-canary',id FROM customer_apps;";
  change(ref + index);
  run(["--demo", dir], true);
  for (const sql of [ref, legacy + ref, "DROP TABLE customer_build_requests", "PRAGMA user_version=2",
    ref + index + "UPDATE customer_apps SET data=json_set(data,'$.priorConfirmed.requestId','missing')"]) {
    change(sql);
    assert.equal(run(["--demo", dir]).reason, "invalid_or_incomplete_backup");
  }
});

test("refuses backups that lost the agency template library", async () => {
  const { dir, file } = await fixture();
  const db = new DatabaseSync(file);
  db.exec("DROP TABLE operator_templates");
  db.close();
  assert.equal(run(["--demo", dir]).reason, "invalid_or_incomplete_backup");
});

test("live requires the explicit mode and matching environment key, ignoring dotenv and demo key", async () => {
  const { dir, key, file } = await fixture("live");
  fs.writeFileSync(key, Buffer.from(secret, "base64"), { mode: 0o600 });
  for (const args of [[], [dir], ["--production", dir], ["--live", dir, secret], ["--live", "."], ["--demo", dir]]) run(args);
  const args = ["--live", dir];
  const before = fingerprint(dir);
  assert.equal(run(args).reason, "missing_or_invalid_key");
  assert.equal(run(args, false, { OPEN_OVERSKILL_ENCRYPTION_KEY: randomBytes(32).toString("base64") }).reason, "creator_authentication_failed");
  assert.equal(run(args, true, { OPEN_OVERSKILL_ENCRYPTION_KEY: secret }).mode, "live");
  assert.deepEqual(fingerprint(dir), before);
  fs.renameSync(file, join(dir, "customers-demo.sqlite"));
  assert.equal(run(["--demo", dir]).reason, "customer_mode_mismatch");
});

test("missing demo key is never generated and no ready creator cannot prove decryption", async () => {
  const { dir, key } = await fixture("demo", false);
  assert.equal(run(["--demo", dir]).reason, "no_ready_creator_to_verify");
  fs.unlinkSync(key);
  assert.equal(run(["--demo", dir]).reason, "missing_or_invalid_key");
  assert(!fs.existsSync(key));
});

test("refuses public paths, symlinks and even empty or dangling sidecars", async () => {
  const { dir, file, key } = await fixture();
  for (const path of [file, key, dir]) {
    const perm = fs.statSync(path).mode & 0o777;
    fs.chmodSync(path, perm | 0o004);
    run(["--demo", dir]);
    fs.chmodSync(path, perm);
    fs.renameSync(path, path + ".original");
    fs.symlinkSync(path + ".original", path);
    run(["--demo", dir]);
    fs.unlinkSync(path);
    fs.renameSync(path + ".original", path);
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (suffix === "-shm") fs.symlinkSync(file + ".absent", file + suffix);
    else fs.writeFileSync(file + suffix, "");
    assert.equal(run(["--demo", dir]).reason, "standalone_backup_required");
    fs.unlinkSync(file + suffix);
  }
});

test("rejects truncated or incomplete databases and damaged encrypted records without printing raw errors", async () => {
  const { dir, file } = await fixture();
  const before = fs.readFileSync(file);
  for (const sql of ["DROP TABLE build_limits", "UPDATE customer_creators SET encrypted='redaction-canary'"]) {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
    run(["--demo", dir]);
    fs.writeFileSync(file, before);
  }
  const db = new DatabaseSync(file);
  try {
    const parts = db.prepare("SELECT encrypted FROM customer_creators").get().encrypted.split(".");
    parts[2] = parts[2].slice(0, 16);
    db.prepare("UPDATE customer_creators SET encrypted=?").run(parts.join("."));
  } finally { db.close(); }
  assert.equal(run(["--demo", dir]).reason, "creator_authentication_failed");
  fs.writeFileSync(file, before);
  fs.truncateSync(file, before.length - 100);
  run(["--demo", dir]);
});
