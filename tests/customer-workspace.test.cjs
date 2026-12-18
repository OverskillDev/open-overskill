const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { test, beforeEach, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'open-overskill-workspace-'));
fs.symlinkSync(path.join(root, 'node_modules'), path.join(out, 'node_modules'), 'dir');
for (const name of ['agency-preview', 'agency-logo', 'app-domain-records', 'app-domains', 'draft-origin', 'operation-receipt', 'operator', 'white-label', 'campaigns', 'quiz-template', 'quiz-starters', 'campaign-preview', 'customer-store', 'customer-auth', 'customer-configuration', 'customer-workspace', 'customer-purchases', 'pilot-security', 'creator-provisioning', 'credit-account', 'builder-config', 'showcase', 'example-preview', 'tracker-demo', 'overskill', 'mock-engine']) {
  const source = fs.readFileSync(path.join(root, 'lib', `${name}.ts`), 'utf8');
  // Keep the real provisioning adapter separate while other tests stub the service boundary.
  const dest = name === 'overskill' ? 'provision-adapter.js' : `${name}.js`;
  fs.writeFileSync(path.join(out, dest), ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText);
}
fs.writeFileSync(path.join(out, 'overskill.js'), 'module.exports = {};');
const provider = require(path.join(out, 'overskill.js'));
const auth = require(path.join(out, 'customer-auth.js'));
const persistence = require(path.join(out, 'customer-store.js'));
const workspace = require(path.join(out, 'customer-workspace.js'));
function workspaceRoute(name) {
  const source = fs.readFileSync(path.join(root, 'app/api/workspace', name, 'route.ts'), 'utf8').replaceAll('@/lib/', './');
  const destination = path.join(out, `route-${name.replaceAll('/','-')}.js`);
  fs.writeFileSync(destination, ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText);
  return require(destination);
}
const homeRoute = workspaceRoute('');
const provisionRoute = workspaceRoute('provision');
const generateRoute = workspaceRoute('generate');
const quizDraftRoute = workspaceRoute('quiz-draft');
const buildReceiptRoute = workspaceRoute('build-receipt');
const reconcileRoute = workspaceRoute('apps/[id]/reconcile');
const purchaseRoute = workspaceRoute('purchases');
const packsRoute = workspaceRoute('packs');
const creditsRoute = workspaceRoute('credits');
const appRoute = workspaceRoute('apps/[id]');
const { examples } = require(path.join(out, 'showcase.js'));
const { PilotError } = require(path.join(out, 'pilot-security.js'));
const purchases = require(path.join(out, 'customer-purchases.js'));
const origin = 'http://127.0.0.1:3577';
const oldEnv = { ...process.env };
const oldFetch = global.fetch;
const tempDirs = [];
function request(cookie, body) {
  return new Request(`${origin}/api/workspace`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: cookie || '', origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function demo(persona) {
  const response = await auth.createDemoCustomer(request('', { persona }));
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const req = request(cookie); const user = auth.requireCustomer(req);
  await workspace.provisionWorkspace(req, user);
  return { req, user, cookie };
}
function complete(user, id) {
  const db = persistence.getCustomerStore(); const app = db.getApp(user.id, id);
  db.saveApp(user.id, { ...app, status: { ...app.status, started_at: new Date(Date.now() - 7000).toISOString() } });
  return workspace.readWorkspaceApp(user, id);
}
function live() {
  process.env.OVERSKILL_MOCK = '0';
  process.env.OVERSKILL_PARTNER_SLUG = 'test-studio';
  process.env.OVERSKILL_LIVE_ENABLED = '1';
  process.env.OVERSKILL_PARTNER_API_KEY = 'fixture-partner-key';
  process.env.OPEN_OVERSKILL_OPERATOR_TOKEN = 'fixture-operator-token-at-least-32-characters';
  process.env.OPEN_OVERSKILL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const db = persistence.getCustomerStore();
  const user = db.upsertIdentity({ issuer: 'https://fixture.invalid', subject: 'one', email: 'one@example.invalid', emailVerified: true, name: 'One' });
  db.saveCreator(user.id, { key: 'secret-creator-key', binding: { id: 1, keyId: 3, externalId: user.externalCreatorId, teamId: 21 }, provisioned: { team: { id: 21 } } });
  const token = db.createSession(user.id, Date.now() + 60_000);
  provider.getCreatorUsage = async () => ({ ok: false, status: 404, json: {} });
  provider.getUsage = async () => ({ ok: true, status: 200, json: { team_id: 21, credits: { balance: 1000 } } });
  return { db, user, req: request(`open_overskill_customer=${token}`) };
}
test('a session check reads only the current local session and rejects an old or replaced identity', async t => {
  const {db,user,req}=live();
  const original=req.headers.get('cookie');
  const other=db.upsertIdentity({issuer:user.issuer,subject:'other',name:'Other',emailVerified:true});
  const otherCookie='open_overskill_customer='+db.createSession(other.id,Date.now()+60_000);
  const read=(cookie,expected=user.id)=>homeRoute.GET(new Request(origin+'/api/workspace?view=session&userId='+other.id,{
    headers:{origin,cookie,'x-open-overskill-customer':expected}
  }));
  const blocked=['getCreator','workspaceLimits','listApps','quizDraft']
    .map(name=>t.mock.method(db,name,()=>{throw new Error('session checks must not read workspace data');}));
  const network=t.mock.method(global,'fetch',()=>{throw new Error('unexpected external call');});
  const result=await read(original);
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.deepEqual(await result.json(),{active:true});
  const switched=await read(otherCookie);
  assert.equal(switched.status,409);
  assert.equal((await switched.json()).code,'customer_session_changed');
  db.deleteSession(original.split('=')[1]);
  assert.equal((await read(original)).status,401);
  assert.equal((await read('')).status,401);
  assert.equal((await read(otherCookie,other.id)).status,200);
  for(const spy of [...blocked,network]) assert.equal(spy.mock.callCount(),0);
});
function readyApp(db, user, overrides = {}) {
  const stamp = new Date().toISOString();
  const app = { id: 'local-app', userId: user.id, appId: 'core-app', jobId: 'job-old', name: 'App', prompt: 'First prompt', status: { app_id: 'core-app', job_id: 'job-old', status: 'completed', progress: 100, message: 'Ready', app: null, started_at: stamp, completed_at: stamp }, messages: [], publishedUrl: null, deployState: 'idle', createdAt: stamp, updatedAt: stamp, simulated: false, submissionState: 'confirmed', ...overrides };
  db.saveApp(user.id, app); return app;
}
beforeEach(() => {
  process.env.OVERSKILL_MOCK = '1';
  process.env.OPEN_OVERSKILL_ORIGIN = origin;
  delete process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS;
  delete process.env.OPEN_OVERSKILL_LITE_PILOT;
  delete process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER;
  delete process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER;
  delete process.env.OPEN_OVERSKILL_DRAFT_ZONE;
  delete process.env.OPEN_OVERSKILL_SUPERVISED_BUYER;
  delete process.env.OPEN_OVERSKILL_SUPERVISED_OFFER;
  delete process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-overskill-customers-')); tempDirs.push(dir);
  process.env.OPEN_OVERSKILL_DATA_DIR = dir;
  global.fetch = async () => { throw new Error('Provider network is forbidden in this suite'); };
  for (const name of Object.keys(provider)) delete provider[name];
});
after(() => {
  global.fetch = oldFetch;
  for (const store of global.__openOverskillCustomers?.values() || []) store.close();
  delete global.__openOverskillCustomers;
  for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
  Object.assign(process.env, oldEnv);
  for (const dir of [...tempDirs, out]) fs.rmSync(dir, { recursive: true, force: true });
});

test('two customer journeys persist independently and deny cross-customer read/edit/deploy/preview', async () => {
  const alice = await demo('alice');
  const app = await workspace.generateWorkspaceApp(alice.req, alice.user, { prompt: 'An agency client portal' });
  assert.equal(app.simulated, true); assert.equal(app.status.status, 'queued');
  assert.equal('operationToken' in app, false);
  await complete(alice.user, app.id);
  const published = await workspace.deployWorkspaceApp(alice.req, alice.user, app.id, app.jobId);
  assert.equal(published.deployState, 'demo');
  const bob = await demo('bob');
  assert.equal(workspace.workspaceHome(bob.user).apps.length, 0);
  for (const action of [() => workspace.readWorkspaceApp(bob.user, app.id), () => workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: 'Steal', appId: app.id, expectedJobId:app.jobId }), () => workspace.deployWorkspaceApp(bob.req, bob.user, app.id, app.jobId)]) {
    await assert.rejects(action, e => e.status === 404);
  }
  assert.throws(() => workspace.demoPreview(bob.user, app.id), e => e.status === 404);
  auth.logoutCustomer(request(alice.cookie, {}));
  assert.throws(() => auth.requireCustomer(alice.req), e => e.status === 401);
  const returned = await demo('alice');
  assert.equal(returned.user.id, alice.user.id);
  assert.equal(workspace.workspaceHome(returned.user).apps[0].id, app.id);
  const edit = await workspace.generateWorkspaceApp(returned.req, returned.user, { appId: app.id, expectedJobId:app.jobId, prompt: 'Add project milestones' });
  assert.equal(edit.id, app.id); assert.equal(edit.deployState, 'idle');
  await complete(returned.user, app.id);
  const reopened = new persistence.CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR, 'demo');
  assert.equal(reopened.listApps(returned.user.id)[0].prompt, 'Add project milestones');
  assert.equal(reopened.workspaceLimits(returned.user.id).builds, 2);
  assert.equal(reopened.workspaceLimits(bob.user.id).builds, 0);
  assert.equal(reopened.listApps(bob.user.id).length, 0); reopened.close();
});

test('example apps preserve their template and suggested edit inside the creator workspace', async () => {
  const bob = await demo('bob');
  const alice = await demo('alice');
  const sections = { academy: 'Sourdough 101', agency: 'Client approvals', coaching: 'Choose a time' };
  for (const example of examples) {
    const app = await workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: example.prompt });
    assert.equal(app.name, example.title);
    assert.throws(() => workspace.demoPreview(bob.user, app.id), e => e.code === 'preview_unavailable');
    const initial = await complete(bob.user, app.id);
    assert.ok(initial.messages[1].content.includes(example.edit));
    const preview = workspace.demoPreview(bob.user, app.id);
    assert.ok(preview.includes(sections[example.id]));
    assert.ok(!preview.includes(example.editTitle));
    assert.doesNotMatch(preview, /<script|<form|https?:|\son\w+=/i);
    assert.throws(() => workspace.demoPreview(alice.user, app.id), e => e.code === 'app_not_found');
    await workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: example.edit, appId: app.id, expectedJobId:app.jobId });
    const changed = await complete(bob.user, app.id);
    assert.ok(changed.messages[1].content.includes(example.editTitle));
    await workspace.deployWorkspaceApp(bob.req, bob.user, app.id, changed.jobId);
    const edited = workspace.demoPreview(bob.user, app.id);
    assert.ok(edited.includes(example.editTitle));
    assert.ok(edited.includes(sections[example.id]));
    assert.match(edited, /type="checkbox"/);
    const reopened = new persistence.CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR, 'demo');
    try {
      assert.deepEqual(reopened.getApp(bob.user.id, app.id).demoExample, { id: example.id, edited: true });
      assert.equal(reopened.getApp(alice.user.id, app.id), undefined);
    } finally { reopened.close(); }
    // A subsequent unrelated prompt cannot replace the selected sample or erase its edit.
    const another = examples.find(item => item.id !== example.id);
    await workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: another.prompt, appId: app.id, expectedJobId:changed.jobId });
    const unsupported = await complete(bob.user, app.id);
    assert.match(unsupported.messages[1].content, /cannot generate further changes/);
    assert.equal(workspace.demoPreview(bob.user, app.id), edited);
  }
});

test('a sample prompt only selects a template at creation in demo mode', async () => {
  const { req, user } = await demo('bob');
  const example = examples[0];
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'Custom', demoExample: { id: example.id } }), e => e.code === 'invalid_input');
  const app = await workspace.generateWorkspaceApp(req, user, { prompt: example.prompt + ' More text' });
  await complete(user, app.id);
  await workspace.generateWorkspaceApp(req, user, { appId: app.id, expectedJobId:app.jobId, prompt: example.prompt });
  await complete(user, app.id);
  assert.match(workspace.demoPreview(user, app.id), /fixed example template/);
  const liveWorkspace = live();
  const liveApp = readyApp(liveWorkspace.db, liveWorkspace.user, { prompt: example.prompt, demoExample: { id: example.id } });
  assert.throws(() => workspace.demoPreview(liveWorkspace.user, liveApp.id), e => e.code === 'preview_unavailable');
});

test('an old app and its transcript cannot disclose the draft host in a private workspace', t => {
  const { db, user } = live();
  // Keep the same legacy record while testing only its wire representation.
  // Installation and volume binding checks run in the hosted tests.
  t.mock.method(persistence, 'getCustomerStore', () => db);
  const link = 'https://preview-core-app.overskill.app/index.html?legacy=yes';
  const app = readyApp(db, user, {messages:[{role:'assistant',content:'Done at ' + link}],publishedUrl:link});
  app.status.app = {id:app.appId,name:app.name,preview_url:link};
  app.status.message = 'See staging-preview-core-app.overskill.app or ' + link;
  const ordinary = workspace.publicWorkspaceApp(app);
  assert.equal(ordinary.status.app.preview_url, link);
  assert.equal(ordinary.privatePreview, undefined);
  const previous = process.env.OPEN_OVERSKILL_DRAFT_ZONE;
  try {
    process.env.OPEN_OVERSKILL_DRAFT_ZONE = 'preview.agency.test';
    const safe = workspace.publicWorkspaceApp(app);
    assert.equal(safe.privatePreview,true);
    assert.equal(safe.status.app.preview_url,null);
    assert.equal(safe.publishedUrl,null);
    assert.doesNotMatch(JSON.stringify(safe),/overskill\.app|legacy=yes/);
    assert.equal(app.status.app.preview_url,link);
    app.publishedUrl='https://campaign.example.org/';
    assert.equal(workspace.publicWorkspaceApp(app).publishedUrl,app.publishedUrl);
  } finally {
    if (previous === undefined) delete process.env.OPEN_OVERSKILL_DRAFT_ZONE;
    else process.env.OPEN_OVERSKILL_DRAFT_ZONE = previous;
  }
});

test('a forged payer is rejected and the local demo has no checkout or real balance changes', async () => {
  const { req, user } = await demo('alice');
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'App', payerTeamId: 999 }), e => e.status === 400);
  const credits = await workspace.workspaceCredits(user); assert.equal(credits.telemetry, 'simulated');
  const packs = await workspace.workspacePacks(user); assert.equal(packs.checkoutAvailable, false); assert.deepEqual(packs.packs, []);
});

test('empty or unknown credit accounts cannot dispatch a build or alter an existing app', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  let calls = 0;
  provider.generate = async () => { calls++; throw new Error('Unfunded generation must not be sent'); };
  for (const balance of [0, -10, null]) {
    provider.getUsage = async () => ({ ok: true, status: 200, json: { team_id: 21, credits: { balance } } });
    for (const input of [{ prompt: 'A new app' }, { prompt: 'Edit the saved app', appId: original.id, expectedJobId:original.jobId }]) {
      await assert.rejects(() => workspace.generateWorkspaceApp(req, user, input), e => {
        assert.equal(e.code, balance === null ? 'credits_unavailable' : 'credits_required');
        if (balance < 0) {
          assert.equal(e.status, 402);
          assert.match(e.message, /below zero.*support.*No build was requested/);
          assert.doesNotMatch(e.message, /Add credits/);
        }
        return true;
      });
    }
    assert.deepEqual(db.getApp(user.id, original.id), original);
    assert.equal(db.listApps(user.id).length, 1);
  }
  assert.equal(calls, 0);
  provider.getUsage = async () => ({ ok: true, status: 200, json: { team_id: 21, credits: { balance: 1000 } } });
  provider.generate = async () => { calls++; return { ok: true, status: 202, json: { app_id: 'funded-app', job_id: 'funded-job' } }; };
  const app = await workspace.generateWorkspaceApp(req, user, { prompt: 'Now funded' });
  assert.equal(db.getApp(user.id, app.id).appId, 'funded-app');
  assert.equal(calls, 1, 'a fresh known funded balance can proceed without a stranded write lock');
});

function creditMeter(spendable, holds, available = spendable - holds) {
  const metric = (value, source) => ({ value, source, status:value === null ? 'unknown' : 'known', unit:'credits' });
  const through = '2026-12-01T00:00:00Z';
  return {
    schema_version:1, team_id:21, status:available === null ? 'partial' : 'ready', period:'30d',
    window:{from:'2026-11-01T00:00:00Z',through}, observed_at:through, snapshot_consistency:'request_local_non_atomic',
    metrics:{
      gross_recorded_generation_debits:metric(900, 'credit_transaction_and_token_ledger_entry'),
      spendable:metric(spendable, 'team_credit_balance_excluding_expired_sources'),
      reservations:metric(holds, 'credit_transaction_pending_reservations'),
      available_for_admission:metric(available, 'team_spendable_minus_pending_reservations'),
    },
    whop:null, auto_billing:{status:'not_reported', topup_enabled:null, tier_upgrade_enabled:null, overage_enabled:null},
    trial:{status:'requires_app_context'}, refunds:{status:'not_reported'}, net_charge:{status:'not_reported'}, spending_cap:null,
  };
}

function postBuild({ req, user }, input) {
  return generateRoute.POST(new Request(origin + '/api/workspace/generate', {
    method:'POST', headers:{ origin, cookie:req.headers.get('cookie'), 'x-open-overskill-customer':user.id, 'content-type':'application/json' },
    body:JSON.stringify(input),
  }));
}

test('freeform edits bind the reviewed job before a credit read, daily slot or submission', async () => {
  const creator = live();
  const { db, user } = creator;
  const saved = readyApp(db, user);
  const input = { appId:saved.id, requestId:crypto.randomUUID(), prompt:'Use the approved header' };
  const limits = db.workspaceLimits(user.id);
  let reads = 0, writes = 0;
  provider.getCreatorUsage = async () => {
    reads++;
    return {ok:true,status:200,json:creditMeter(100, 0)};
  };
  provider.generate = async () => {
    writes++;
    return {ok:true,status:202,json:{app_id:saved.appId,job_id:'job-new'}};
  };
  for (const expectedJobId of [undefined, 'job-stale', null, {}, 7, '']) {
    const response = await postBuild(creator, {...input, expectedJobId});
    assert.equal(response.status, 409);
    const error = await response.json();
    assert.equal(error.code, 'workspace_changed');
    assert.doesNotMatch(JSON.stringify(error), /job-old|core-app/);
  }
  for (const mismatch of [{job_id:'job-stale'}, {app_id:'other-app'}]) {
    db.saveApp(user.id, {...saved, status:{...saved.status,...mismatch}});
    const response = await postBuild(creator, {...input, expectedJobId:saved.jobId});
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'workspace_changed');
  }
  db.saveApp(user.id, saved);
  const wrongCreate = await postBuild(creator, {prompt:input.prompt, expectedJobId:saved.jobId});
  assert.equal(wrongCreate.status, 400);
  assert.equal((await wrongCreate.json()).code, 'invalid_input');
  assert.equal(reads, 0);
  assert.equal(writes, 0);
  assert.deepEqual(db.getApp(user.id,saved.id), saved);
  assert.deepEqual(db.workspaceLimits(user.id), limits);
  assert.equal(db.appForBuildRequest(user.id,input.requestId), undefined);
  assert.equal(db.declinedBuild(user.id,input.requestId), undefined);
  const accepted = await postBuild(creator, {...input, expectedJobId:saved.jobId});
  assert.equal(accepted.status, 202);
  assert.equal((await accepted.json()).app.jobId, 'job-new');
  assert.equal(reads, 1);
  assert.equal(writes, 1);
  assert.equal(db.workspaceLimits(user.id).builds, limits.builds + 1);
});

test('meter failures before dispatch return a definite refusal without creating a receipt or editing the saved app', async () => {
  const creator = live();
  const { db, user } = creator;
  const app = readyApp(db, user);
  let writes = 0;
  const interrupted = async () => { throw new TypeError('fixture-private-stream-error'); };
  provider.generate = async () => { writes++; return interrupted(); };
  provider.getUsage = async () => ({ ok:true, status:200, json:{team_id:7654321, credits:{balance:500}} });
  for (const read of [
    async () => ({ ok:true, status:200, json:{ ...creditMeter(50, 10), team_id:7654321 } }),
    async () => ({ ok:true, status:200, json:creditMeter(50, 10, 50) }),
    async () => ({ ok:true, status:200, json:creditMeter(50, 10, null) }),
    async () => ({ ok:false, status:404, json:{} }),
    interrupted,
  ]) {
    provider.getCreatorUsage = read;
    for (const appId of [undefined, app.id]) {
      const requestId = crypto.randomUUID();
      const response = await postBuild(creator, { requestId, appId, ...(appId && {expectedJobId:app.jobId}), prompt:'Change the title' });
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.equal(body.code, 'credits_unavailable');
      assert.doesNotMatch(JSON.stringify(body), /7654321|fixture-private|secret-creator-key/);
      assert.equal(db.appForBuildRequest(user.id, requestId), undefined);
      assert.equal(db.declinedBuild(user.id, requestId), undefined);
    }
  }
  assert.equal(writes, 0);
  assert.deepEqual(db.listApps(user.id), [app]);
  assert.equal(db.workspaceLimits(user.id).builds, 0);
  // The same transport error *after* a write leaves the original hold intact.
  provider.getCreatorUsage = async () => ({ ok:true, status:200, json:creditMeter(50, 10) });
  const requestId = crypto.randomUUID();
  const response = await postBuild(creator, { requestId, prompt:'A funded request' });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).code, 'customer_request_failed');
  assert.equal(writes, 1);
  assert.equal(db.appForBuildRequest(user.id, requestId).submissionState, 'unknown');
  assert.equal(db.workspaceLimits(user.id).builds, 1);
});

test('a last available credit permits one build and depleted or held credits block subsequent edits without losing it', async () => {
  const creator = live();
  const { db, user } = creator;
  const job = { app_id:'saved-app', job_id:'saved-job' };
  let meter = creditMeter(1, 0), writes = 0;
  provider.getCreatorUsage = async () => ({ ok:true, status:200, json:meter });
  provider.generate = async () => { writes++; meter = creditMeter(0, 0); return { ok:true, status:202, json:job }; };
  provider.getStatus = async () => ({ ok:true, json:{ ...job, status:'completed', progress:100 } });
  provider.getMessages = async () => ({ ok:true, json:{ ...job, messages:[] } });
  const created = await postBuild(creator, { requestId:crypto.randomUUID(), prompt:'Build a quiz' });
  assert.equal(created.status, 202);
  const { app } = await created.json();
  await workspace.readWorkspaceApp(user, app.id);
  const saved = db.getApp(user.id, app.id);
  assert.equal(saved.status.status, 'completed');
  for (const [current, status, code] of [[meter, 402, 'credits_required'], [creditMeter(10, 10), 409, 'credits_reserved']]) {
    meter = current;
    const requestId = crypto.randomUUID();
    const response = await postBuild(creator, { requestId, appId:app.id, expectedJobId:app.jobId, prompt:'Add a question' });
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
    assert.equal(db.appForBuildRequest(user.id, requestId), undefined);
    assert.deepEqual(db.getApp(user.id, app.id), saved);
  }
  assert.equal(db.workspaceLimits(user.id).builds, 1);
  assert.equal(writes, 1);
});

test('losing the creator session during a failed meter read still requires sign-in', async () => {
  const creator = live();
  provider.getCreatorUsage = async () => {
    creator.db.deleteSession(creator.req.headers.get('cookie').split('=')[1]);
    throw new TypeError('Interrupted');
  };
  const response = await postBuild(creator, { requestId:crypto.randomUUID(), prompt:'Do not send' });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'customer_session_required');
  assert.equal(creator.db.listApps(creator.user.id).length, 0);
});

test('an unavailable onboarding profile releases local setup admission without inventing a creator', async () => {
  const { db } = live();
  const user = db.upsertIdentity({ issuer: 'https://fixture.invalid', subject: 'new', email: 'new@example.invalid', emailVerified: true, name: 'New' });
  const req = request(`open_overskill_customer=${db.createSession(user.id, Date.now() + 60_000)}`);
  let reads = 0;
  provider.provisionCreator = async () => { reads++; throw new PilotError(503, 'creator_onboarding_unavailable', 'Not enabled'); };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(() => workspace.provisionWorkspace(req, user), e => e.code === 'creator_onboarding_unavailable');
    assert.equal(db.getCreator(user.id).state, 'unprovisioned');
    assert.equal(workspace.workspaceHome(user).setupStatus, 'new');
    assert.equal(db.getCreator(user.id).key, undefined);
  }
  assert.equal(reads, 2, 'explicit retry can recheck capability after the operator fixes configuration');
});

test('slow old-job reads cannot overwrite a newer edit or deployment state', async () => {
  const { db, user } = live(); const original = readyApp(db, user);
  let resolve;
  provider.getStatus = () => new Promise(r => { resolve = r; });
  provider.getMessages = async () => ({ ok: true, status: 200, json: { app_id: original.appId, job_id: original.jobId, messages: [] } });
  const reading = workspace.readWorkspaceApp(user, original.id);
  db.saveApp(user.id, { ...original, prompt: 'New edit', jobId: 'job-new', status: { ...original.status, job_id: 'job-new', status: 'queued' } });
  resolve({ ok: true, status: 200, json: original.status });
  const result = await reading;
  assert.equal(result.jobId, 'job-new'); assert.equal(result.prompt, 'New edit');
  assert.equal(db.getApp(user.id, original.id).jobId, 'job-new');
});

function publicLinkFixture() {
  const {db, user, req} = live();
  const url = 'https://published.example.invalid/';
  const app = readyApp(db, user, {deployState:'published', deploymentId:88, publishedUrl:url});
  const info = {app_id:app.appId, capabilities:{deployment_tracking:'request-v1'}, urls:{production:url},
    deployment:{id:88, attempt_id:89, production_url:url, environment:'production', status:'deployed', deployed_at:app.createdAt}};
  const read = (id=app.id, expected=user.id) => {
    const headers = new Headers(req.headers);
    headers.set('X-Open-Overskill-Customer', expected);
    return appRoute.GET(new Request(origin+'/api/workspace/apps/'+id+'?view=publication',{headers}), {params:Promise.resolve({id})});
  };
  let calls = 0;
  provider.getDeploymentStatus = async (session, appId, deployment) => {
    calls++;
    assert.equal(session.id,user.id);
    assert.equal(appId,app.appId);
    assert.equal(deployment,88);
    return {ok:true,json:info};
  };
  return {db, user, req, app, url, info, read, calls:()=>calls};
}

test('copy checks only the owned production receipt and never trusts a cached or replaced address', async () => {
  const {db,user,app,url,info,read,calls}=publicLinkFixture();
  assert.equal((await read('missing')).status,404);
  assert.equal((await read(app.id,'another-account')).status,409);
  assert.equal(calls(),0);
  const verified=await read();
  assert.equal(verified.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await verified.json(),{id:app.id,jobId:app.jobId,url});
  assert.equal(calls(),1);
  for (const change of [{id:92},{attempt_id:88},{status:'superseded'},{status:'pending'},{environment:'preview'}]) {
    const original=info.deployment;
    info.deployment={...original,...change};
    const result=await read();
    assert.equal(result.status,409);
    assert.doesNotMatch(await result.text(),/https:|First prompt|fixture|job-old/);
    info.deployment=original;
  }
  info.urls.production=info.deployment.production_url='https://new.example.invalid/';
  assert.equal((await read()).status,409);
  provider.getDeploymentStatus=async()=>{throw new Error('offline')};
  assert.equal((await read()).status,409);
  assert.deepEqual(db.getApp(user.id,app.id),app);
});

test('opening a published app rechecks the same release and redirects to the current public receipt only', async () => {
  const {db,user,app,req,url,info,calls}=publicLinkFixture();
  const {publicationRef:ref}=workspace.publicWorkspaceApp(app);
  assert.match(ref,/^[a-f0-9]{64}$/);
  assert.equal(workspace.publicWorkspaceApp({...app,simulated:true}).publicationRef,undefined);
  const open=(query,headers=req.headers)=>appRoute.GET(
    new Request(origin+'/api/workspace/apps/'+app.id+'?'+query,{headers}),{params:Promise.resolve({id:app.id})});
  const pin='view=open&release='+ref;
  async function refused(response,status) {
    assert.equal(response.status,status);
    assert.equal(response.headers.get('Location'),null);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.match(response.headers.get('Content-Type'),/^text\/html/);
    const page=await response.text();
    assert.match(page,/confirm this public link/);
    assert.doesNotMatch(page,/https?:|job-old|First prompt|<script/);
  }
  for(const bad of ['view=open','view=open&release=old',pin+'&release='+ref,pin+'&url=another']) {
    await refused(await open(bad),400);
  }
  await refused(await open(pin,{}),401);
  assert.equal(calls(),0);
  const result=await open(pin);
  assert.equal(result.status,303);
  assert.equal(result.headers.get('Location'),url);
  assert.equal(result.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(result.headers.get('Cache-Control'),'no-store');
  assert.equal(calls(),1);
  assert.deepEqual(db.getApp(user.id,app.id),app);
  for (const change of [{jobId:'new-job',status:{...app.status,job_id:'new-job'}},
    {deploymentId:97},{publishedUrl:'https://retired.example.invalid/'},{deployState:'queued'}]) {
    db.saveApp(user.id,{...app,...change});
    await refused(await open(pin),409);
    assert.equal((await open('view=publication&release='+ref)).status,409);
    assert.equal(calls(),1,'an old tab cannot open or copy a replacement on the same address');
  }
  db.saveApp(user.id,app);
  info.deployment.status='superseded';
  await refused(await open(pin),409);
  assert.equal(calls(),2);
  info.deployment.status='deployed';
  provider.getDeploymentStatus=async()=>{
    db.deleteSession(req.headers.get('cookie').split('=')[1]);
    return {ok:true,json:info};
  };
  await refused(await open(pin),401);
});

test('a copy check cannot confirm a different edit, an active hold, a changed deployment or a signed-out session', async () => {
  const {db,user,app,info,req,read,calls}=publicLinkFixture();
  for (const patch of [{simulated:true},{deployState:'queued'},{operationToken:'pending'},
    {submissionState:'unknown'},{deployIssue:'Not confirmed'},{status:{...app.status,job_id:'other'}}]) {
    db.saveApp(user.id,{...app,...patch});
    assert.equal((await read()).status,409);
  }
  assert.equal(calls(),0);
  for (const patch of [{jobId:'edit-2'},{deploymentId:95},{deployState:'idle',publishedUrl:null}]) {
    db.saveApp(user.id,app);
    provider.getDeploymentStatus=async()=>{
      db.saveApp(user.id,{...app,...patch});
      return {ok:true,json:info};
    };
    assert.equal((await read()).status,409);
    assert.deepEqual(db.getApp(user.id,app.id),{...app,...patch});
  }
  db.saveApp(user.id,app);
  provider.getDeploymentStatus=async()=>{
    db.deleteSession(req.headers.get('cookie').split('=')[1]);
    return {ok:true,json:info};
  };
  assert.equal((await read()).status,401);
});

test('publication requires the returned attempt, production environment and deployed terminal state', async () => {
  const { db, user } = live(); const original = readyApp(db, user, { deployState: 'queued', deploymentId: 88 });
  provider.getStatus = async () => ({ ok: true, status: 200, json: original.status });
  provider.getMessages = async () => ({ ok: true, status: 200, json: { app_id: original.appId, job_id: original.jobId, messages: [] } });
  const response = { app_id: original.appId, deployment: { id: 87, attempt_id: 89, production_url: 'https://published.example.invalid', environment: 'production', status: 'deployed', deployed_at: new Date().toISOString() }, urls: { production: 'https://published.example.invalid' } };
  provider.getDeploymentStatus = async (_session, appId, deploymentId) => {
    assert.equal(appId, original.appId); assert.equal(deploymentId, 88);
    return { ok: true, status: 200, json: response };
  };
  assert.equal((await workspace.readWorkspaceApp(user, original.id)).deployState, 'queued');
  response.deployment.id = 88; response.deployment.status = 'verifying';
  assert.equal((await workspace.readWorkspaceApp(user, original.id)).deployState, 'queued');
  response.deployment.status = 'deployed'; response.deployment.environment = 'preview';
  assert.equal((await workspace.readWorkspaceApp(user, original.id)).deployState, 'queued');
  response.deployment.environment = 'production';
  for (const status of ['failed','stalled','superseded','unconfirmed']) {
    response.deployment.status=status;
    const app=await workspace.readWorkspaceApp(user,original.id);
    assert.match(app.deployIssue,new RegExp(status)); assert.equal(app.publishedUrl,null);
  }
  response.deployment.status='deployed';
  const final=await workspace.readWorkspaceApp(user, original.id);
  assert.equal(final.deployState,'published'); assert.equal(final.deployIssue,undefined);
  response.deployment.status='superseded';
  const withdrawn=await workspace.readWorkspaceApp(user, original.id);
  assert.equal(withdrawn.publishedUrl,null); assert.match(withdrawn.deployIssue,/superseded/);
});

test('an unconfirmed publication keeps its saved reference through an outage and checks the same request without resending', async () => {
  const {db,user,req}=live();
  const app=readyApp(db,user,{previousDeploymentId:86});
  const stale='https://previous.example.invalid/';
  const current='https://current.example.invalid/';
  const base={app_id:app.appId,capabilities:{deployment_tracking:'request-v1'},urls:{production:stale}};
  const receipt={id:88,environment:'production',status:'unconfirmed',production_url:null,deployed_at:null};
  let submits=0;
  let result={ok:true,json:{...base,deployment:receipt}};
  provider.getStatus=async()=>({ok:true,json:app.status});
  provider.getMessages=async()=>({ok:true,json:{app_id:app.appId,job_id:app.jobId,messages:[]}});
  provider.deployTracked=async()=>{
    submits++;
    return {ok:true,status:202,json:{tracking:'request-v1',deployment_id:88}};
  };
  provider.getDeploymentStatus=async(_session,target,requestId)=>{
    assert.equal(target,app.appId);
    if(!submits) return {ok:true,json:base};
    assert.equal(requestId,88);
    return result;
  };
  const publish=()=>workspace.deployWorkspaceApp(req,user,app.id,app.jobId);
  assert.equal((await publish()).deployState,'queued');
  for (const status of [result,{ok:false,status:503,json:{}},
    {ok:true,json:{...base,deployment:{...receipt,id:87,status:'failed'}}}]) {
    result=status;
    const held=await workspace.readWorkspaceApp(user,app.id);
    assert.match(held.deployIssue,/Publication unconfirmed.*may already be live.*Don’t publish again.*support publication reference 88/);
    assert.equal(held.publicationFailed,undefined);
    assert.equal(held.attention,undefined);
    assert.equal(held.receiptCheck,undefined);
    assert.equal(held.publishedUrl,null);
    assert.ok(!JSON.stringify(held).includes(stale));
    assert.equal(workspace.publicWorkspaceApp(db.getApp(user.id,app.id)).deployIssue,held.deployIssue);
    assert.equal((await publish()).deployState,'queued');
    assert.equal(submits,1);
  }
  result={ok:true,json:{...base,urls:{production:current},deployment:{...receipt,status:'deployed',
    attempt_id:89,production_url:current,deployed_at:new Date().toISOString()}}};
  const verified=await workspace.readWorkspaceApp(user,app.id);
  assert.equal(verified.publishedUrl,current);
  assert.equal(verified.deployIssue,undefined);
  assert.equal(submits,1);
});

test('only a matched failed publication reports failure and another read checks the same request', async () => {
  const { db, user } = live();
  const app = readyApp(db,user,{deployState:'queued',deploymentId:88,previousDeploymentId:86});
  const oldUrl='https://old.example.invalid/';
  const receipt={id:88,status:'failed',environment:'production',production_url:null,deployed_at:null};
  const response={app_id:app.appId,capabilities:{deployment_tracking:'request-v1'},deployment:receipt,urls:{production:oldUrl}};
  provider.getStatus=async()=>({ok:true,json:app.status});
  provider.getMessages=async()=>({ok:true,json:{app_id:app.appId,job_id:app.jobId,messages:[]}});
  const read=async (override={})=>{
    provider.getDeploymentStatus=async(_session,target,requestId)=>{
      assert.equal(target,app.appId);
      assert.equal(requestId,88);
      return {ok:true,json:{...response,...override}};
    };
    return workspace.readWorkspaceApp(user,app.id);
  };
  for (const override of [{app_id:'different'}, {deployment:{...receipt,id:87}},
    {deployment:{...receipt,environment:'preview'}}, {capabilities:{}},
    ...['unconfirmed','stalled','superseded','pending'].map(status=>({deployment:{...receipt,status}}))]) {
    const failed=await read();
    assert.equal(failed.publicationFailed,true);
    assert.match(failed.deployIssue,/Publication failed.*reference 88/);
    assert.equal(failed.deployState,'queued');
    assert.equal(failed.publishedUrl,null);
    assert.ok(!JSON.stringify(failed).includes(oldUrl));
    assert.equal(workspace.publicWorkspaceApp(db.getApp(user.id,app.id)).publicationFailed,true);
    const changed=await read(override);
    assert.equal(changed.publicationFailed,undefined);
    assert.doesNotMatch(changed.deployIssue || '',/Publication failed/);
    assert.equal(changed.publishedUrl,null);
  }
  await read();
  const current='https://new.example.invalid/';
  const final=await read({deployment:{...receipt,status:'deployed',attempt_id:89,production_url:current,
    deployed_at:new Date().toISOString()},urls:{production:current}});
  assert.equal(final.publicationFailed,undefined);
  assert.equal(final.deployIssue,undefined);
  assert.equal(final.publishedUrl,current);
});

test('a lost publication response never borrows a prior production receipt', async () => {
  const { db, user, req } = live();
  const original = readyApp(db, user, { deploymentId: 34, publishedUrl: 'https://old.example.invalid', deployIssue: 'Old issue' });
  provider.getDeploymentStatus = async () => ({ ok: true, status: 200, json: { app_id: original.appId, capabilities: { deployment_tracking: 'request-v1' } } });
  provider.deployTracked = async () => { throw new Error('response lost'); };
  await assert.rejects(workspace.deployWorkspaceApp(req, user, original.id, original.jobId), /response lost/);
  const held=db.getApp(user.id, original.id);
  assert.equal(held.deployState,'queued'); assert.equal(held.deploymentId,undefined);
  assert.equal(held.publishedUrl,null); assert.equal(held.deployIssue,undefined);
  const retry=await workspace.deployWorkspaceApp(req,user,original.id, original.jobId);
  assert.match(retry.attention,/unconfirmed/);
});

test('publication refuses legacy backends before dispatch and requires a tracked receipt', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  let calls = 0;
  const readiness = { app_id: original.appId, deployment: null, urls: {} };
  provider.getDeploymentStatus = async () => ({ ok: true, status: 200, json: readiness });
  provider.deployTracked = async () => { calls++; return { ok: true, status: 202, json: { deployment_id: 88, tracking: 'request-v1' } }; };
  await assert.rejects(() => workspace.deployWorkspaceApp(req, user, original.id, original.jobId), e => e.code === 'publication_unavailable');
  assert.equal(calls, 0); assert.equal(db.getApp(user.id, original.id).deployState, 'idle');
  readiness.capabilities = { deployment_tracking: 'request-v1' };
  const accepted = await workspace.deployWorkspaceApp(req, user, original.id, original.jobId);
  assert.equal(calls, 1); assert.equal(accepted.deployState, 'queued'); assert.equal(accepted.publishedUrl, null);
  await workspace.deployWorkspaceApp(req, user, original.id, original.jobId);
  assert.equal(calls, 1, 'a confirmed request is not dispatched twice');
});

test('an untracked or lost deployment acknowledgement holds the request without retry', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  provider.getDeploymentStatus = async () => ({ ok: true, status: 200, json: { app_id: original.appId, capabilities: { deployment_tracking: 'request-v1' } } });
  let calls = 0;
  provider.deployTracked = async () => { calls++; return { ok: true, status: 202, json: { deployment_id: 88 } }; };
  await assert.rejects(() => workspace.deployWorkspaceApp(req, user, original.id, original.jobId), e => e.code === 'deployment_unconfirmed');
  assert.equal(db.getApp(user.id, original.id).deploymentId, undefined);
  const retry = await workspace.deployWorkspaceApp(req, user, original.id, original.jobId);
  assert.equal(retry.deployState, 'queued'); assert.match(retry.attention, /unconfirmed/); assert.equal(calls, 1);
});

test('ambiguous generation remains durable and cannot be blindly retried', async () => {
  const { db, user, req } = live();
  let calls = 0, finish;
  provider.generate = () => new Promise(resolve => { calls++; finish = resolve; });
  const first = workspace.generateWorkspaceApp(req, user, { prompt: 'First build' });
  await new Promise(resolve => setImmediate(resolve));
  const reserved = db.workspaceLimits(user.id);
  assert.equal(db.listApps(user.id)[0].submissionState, 'pending');
  assert.equal(reserved.apps, 1); assert.equal(reserved.builds, 1);
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'Concurrent' }), e => e.code === 'submission_unresolved');
  finish({ ok: false, status: 502, json: {} });
  await assert.rejects(first, e => e.code === 'submission_unconfirmed');
  const pending = db.listApps(user.id)[0]; assert.equal(pending.submissionState, 'unknown');
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'Repeat' }), e => e.code === 'submission_unresolved');
  assert.deepEqual(db.workspaceLimits(user.id), reserved);
  assert.equal(calls, 1);
});

test('supervised Lite selection belongs to the server and is included in the signed-in customer request digest', async () => {
  const {generationBody,payloadHash} = require(path.join(out, 'operation-receipt.js'));
  assert.equal(Object.hasOwn(generationBody({prompt:'ordinary'}), 'ai_model'), false);
  process.env.OPEN_OVERSKILL_LITE_PILOT = '1';
  const {pending, writes} = await lostOperation('build');
  const body = generationBody(writes[0].input);
  assert.equal(body.ai_model,'overskill-lite');
  assert.equal(body.thinking_effort,'low');
  assert.equal(payloadHash('build',undefined,body),pending.receipt.payloadSha256);
  assert.notEqual(payloadHash('build',undefined,{...body, thinking_effort:'high'}),pending.receipt.payloadSha256);
});

test('Lite edits verify the creator app with its own key before any reservation and leave the saved model alone',async()=>{
  const {generationBody} = require(path.join(out,'operation-receipt.js'));
  process.env.OPEN_OVERSKILL_LITE_PILOT='1';
  const {db,user,req} = live();
  const prior=readyApp(db,user);
  const limits=db.workspaceLimits(user.id);
  let posts=0,reads=0;
  provider.generate=async (session,input)=>{
    posts++;
    const body=generationBody(input);
    assert.equal(body.app_id,prior.appId);
    assert.equal(Object.hasOwn(body,'ai_model'),false);
    assert.equal(body.thinking_effort,'low');
    return {ok:true,status:202,json:{app_id:prior.appId,job_id:'next'}};
  };
  const change={appId:prior.id, expectedJobId:prior.jobId,prompt:'Revise the heading'};
  for(const fields of [{ai_model:'other'},{thinkingEffort:'high'},{requestedModel:'other'},{thinking_effort:'high'}]){
    await assert.rejects(workspace.generateWorkspaceApp(req,user,{...change,...fields}),{code:'invalid_input'});
  }
  for(const result of [null,{ok:false},{ok:true,json:{}},{ok:true,json:{id:'peer',ai_model:'overskill-lite'}},
    {ok:true,json:{id:prior.appId,ai_model:'different'}}]){
    provider.getApp=async()=>{if(!result) throw Error('no response');return result;};
    await assert.rejects(workspace.generateWorkspaceApp(req,user,change),{code:'model_unverified'});
    assert.deepEqual(db.workspaceLimits(user.id),limits);
    assert.equal(db.getApp(user.id,prior.id).jobId,prior.jobId);
  }
  provider.getApp=async (session,id)=>{
    reads++;
    assert.equal(session.creatorKey,'secret-creator-key');
    assert.equal(id,prior.appId);
    return {ok:true,json:{id,ai_model:'overskill-lite'}};
  };
  process.env.OPEN_OVERSKILL_LITE_PILOT='yes';
  await assert.rejects(workspace.generateWorkspaceApp(req,user,change),{code:'model_unverified'});
  assert.equal(posts,0);
  process.env.OPEN_OVERSKILL_LITE_PILOT='1';
  await workspace.generateWorkspaceApp(req,user,change);
  assert.equal(posts,1);
  assert.equal(reads,1);
});

// A lost response must be resolved using only the original creator, operation
// and server-generated key. A browser request reference is a separate ID.
const receiptHash = key => createHash('sha256').update(key).digest('hex');
function operationReceipt(kind, key, payloadHash, patch = {}) {
  const accepted = !patch.state || patch.state === 'accepted';
  return {ok:true,status:200,json:{
    schema:'creator_operation_v1', kind, state:'accepted', key_sha256:receiptHash(key), payload_sha256:payloadHash, binding_id:1, team_id:21,
    app_id:accepted ? 'core-app' : null, job_id:accepted && kind !== 'deploy' ? 'job-new' : null,
    message_id:accepted && kind !== 'deploy' ? 901 : null, deployment_id:accepted && kind === 'deploy' ? 88 : null, ...patch,
  }};
}
function receiptRequest(req, user) {
  return new Request(origin+'/api/workspace', {method:'POST',headers:{
    origin,cookie:req.headers.get('cookie'),'x-open-overskill-customer':user.id,'content-type':'application/json',
  },body:'{}'});
}
function restartStore(db) {
  for (const [key, store] of global.__openOverskillCustomers) {
    if (store === db) { store.close(); global.__openOverskillCustomers.delete(key); }
  }
  const reopened = persistence.getCustomerStore();
  assert.notEqual(reopened,db);
  return reopened;
}
async function lostOperation(kind, enabled = true, reply = {ok:false,status:504,json:{}}) {
  if (enabled) process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS = '1';
  const {db,user,req} = live();
  const prior = kind === 'build' ? undefined : readyApp(db,user,{id:crypto.randomUUID(),
    messages:[{id:1,content:'Prior notes'}], ...(kind === 'edit' ? {deployState:'published',deploymentId:37,publishedUrl:'https://earlier.example.invalid/'} : {})});
  const limits = db.workspaceLimits(user.id);
  const requestId = crypto.randomUUID(), writes = [], reads = [];
  provider.getDeploymentStatus = async () => ({ok:true,status:200,json:{app_id:'core-app',capabilities:{deployment_tracking:'request-v1'}}});
  provider.generate = provider.deployTracked = async (session,input,key) => {
    writes.push({session,input,key});
    return reply;
  };
  if (kind === 'deploy') {
    await assert.rejects(workspace.deployWorkspaceApp(req,user,prior.id, prior.jobId),{code:'deployment_unconfirmed'});
  } else {
    await assert.rejects(workspace.generateWorkspaceApp(req,user,{requestId,prompt:'Make a booking calendar',...(prior ? {appId:prior.id, expectedJobId:prior.jobId} : {})}),
      {code:'submission_unconfirmed'});
  }
  assert.equal(writes.length,1);
  const [{session,input,key}] = writes;
  assert.equal(session.creatorKey,'secret-creator-key');
  if (kind === 'deploy') assert.equal(input,prior.appId);
  else { assert.equal(input.appId,prior?.appId); assert.ok(!JSON.stringify(input).includes(requestId)); }
  const [pending] = db.listApps(user.id);
  if (enabled) {
    assert.match(key,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-)4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.notEqual(key,requestId); assert.notEqual(key,pending.id); assert.notEqual(key,pending.operationToken);
    assert.match(pending.receipt.payloadSha256,/^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(pending).includes(key),'Never keep the plaintext recovery key in the saved app');
    assert.ok(!JSON.stringify(input).includes(key));
  } else assert.equal(key,undefined);
  const preview = await workspace.readWorkspaceApp(user,pending.id);
  assert.equal(preview.receiptCheck,enabled ? kind : undefined);
  const visible = JSON.stringify([preview,workspace.workspaceHome(user)]);
  assert.doesNotMatch(visible,/key_sha256|operationToken|priorConfirmed|secret-creator-key|binding_id/);
  if (enabled) assert.ok(!visible.includes(key) && !visible.includes(receiptHash(key)) && !visible.includes(pending.receipt.payloadSha256));
  const check = () => workspace.reconcileWorkspaceApp(receiptRequest(req,user),user,pending.id);
  const respond = fn => {
    provider.getOperationReceipt = async (caller,op,ref) => {
      reads.push({creator:caller.creatorKey,kind:op,key:ref});
      return fn();
    };
  };
  const receipt = patch => operationReceipt(kind,key,pending.receipt.payloadSha256,patch);
  return {db,user,req,prior,pending,requestId,limits,writes,reads,key,respond,check,receipt};
}

for (const [kind,status,fields] of [
  ['build',422,{job_id:'unconfirmed-job'}],
  ['build',422,{success:true}],
  ['build',422,{key_sha256:receiptHash("different operation"),state:"rejected"}],
  ['build',400,{app_id:'new-app'}],
  ['edit',402,{message_id:501}],
  ['edit',429,{state:'accepted'}],
  ['edit',422,{schema:'creator_operation_v1',state:'rejected',app_id:'core-app'}],
  ['deploy',403,{deployment_id:42}],
  ['deploy',422,{status:'queued',status_url:'/status?deployment_id=42'}],
]) {
  test('conflicting '+kind+' refusal with '+Object.keys(fields)[0]+' keeps the original receipt across restart',async()=>{
    const reply = {ok:false,status,json:{error:'declined',...fields}};
    const {db,user,req,pending,limits,writes,reads,key,respond,check,receipt} = await lostOperation(kind,true,reply);
    const reopened = restartStore(db);
    assert.deepEqual(reopened.getApp(user.id,pending.id),pending);
    assert.equal(reopened.workspaceLimits(user.id).builds,limits.builds+(kind === 'deploy' ? 0 : 1));
    await assert.rejects(workspace.generateWorkspaceApp(req,user,{prompt:'Make a booking calendar'}),{code:'submission_unresolved'});
    if (kind === 'deploy') {
      const retry = await workspace.deployWorkspaceApp(req,user,pending.id,pending.jobId);
      assert.equal(retry.receiptCheck,'deploy');
      assert.equal(retry.publishedUrl,null);
    }
    respond(()=>receipt());
    assert.equal((await check()).state,'accepted');
    const saved = reopened.getApp(user.id,pending.id);
    assert.equal(saved.operationToken,undefined);
    if (kind === 'deploy') assert.equal(saved.deploymentId,88);
    else assert.equal(saved.jobId,'job-new');
    assert.deepEqual(reads,[{creator:'secret-creator-key',kind,key}]);
    assert.equal(writes.length,1);
  });
}

test('a matching rejected operation receipt in the edit reply restores the original project', async()=>{
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS = '1';
  const {db,user,req} = live();
  const prior = readyApp(db,user);
  const limits = db.workspaceLimits(user.id);
  provider.generate = async (_,input,key)=>{
    const pending = db.getApp(user.id,prior.id);
    const {json} = operationReceipt('edit',key,pending.receipt.payloadSha256,{state:'rejected',app_id:input.appId});
    return {ok:false,status:422,json};
  };
  await assert.rejects(workspace.generateWorkspaceApp(req,user,{
    prompt:'Change the booking button',appId:prior.id,expectedJobId:prior.jobId,
  }),{status:422,code:'build_rejected'});
  assert.deepEqual(db.getApp(user.id,prior.id),prior);
  assert.deepEqual(db.workspaceLimits(user.id),limits);
});

for (const kind of ['build','edit','deploy']) {
  test('operation receipt resumes a lost '+kind+' across restart without replay or another chargeable request', async () => {
    const {db,user,pending,requestId,limits,writes,reads,key,respond,check,receipt} = await lostOperation(kind);
    const reserved = db.workspaceLimits(user.id);
    assert.equal(reserved.builds,limits.builds+(kind === 'deploy' ? 0 : 1));
    respond(()=>receipt({state:'submitting'}));
    const held = await check();
    assert.equal(held.state,'held'); assert.equal(held.app.receiptCheck,kind);
    if (kind !== 'deploy') assert.equal(held.requestId,requestId);
    assert.deepEqual(db.getApp(user.id,pending.id),pending);
    const reopened = restartStore(db);
    respond(()=>receipt());
    const {state,app} = await check();
    assert.equal(state,'accepted'); assert.equal(app.id,pending.id); assert.equal(app.receiptCheck,undefined);
    assert.equal(app.submissionState,'confirmed');
    assert.equal(app.publishedUrl,null);
    assert.ok(!JSON.stringify(app).includes(key));
    const saved = reopened.getApp(user.id,pending.id);
    assert.equal(saved.appId,'core-app'); assert.equal(saved.operationToken,undefined);
    assert.equal(saved.priorConfirmed,undefined); assert.equal(saved.receipt,undefined);
    assert.deepEqual(reopened.workspaceLimits(user.id),reserved);
    if (kind === 'deploy') {
      assert.equal(app.deployState,'queued'); assert.equal(saved.deploymentId,88);
      assert.equal(app.jobId,'job-old');
      provider.getStatus = async () => ({ok:true,json:saved.status});
      provider.getMessages = async () => ({ok:true,json:{app_id:saved.appId,job_id:saved.jobId,messages:[]}});
      provider.getDeploymentStatus = async (_,id,attempt) => {
        assert.equal(id,saved.appId); assert.equal(attempt,88);
        return {ok:true,json:{app_id:id,deployment:{id:attempt,attempt_id:attempt+1,production_url:'https://calendar.example.invalid/',environment:'production',status:'deployed',deployed_at:new Date().toISOString()},
          urls:{production:'https://calendar.example.invalid/'}}};
      };
      assert.equal((await workspace.readWorkspaceApp(user,app.id)).publishedUrl,'https://calendar.example.invalid/');
    } else {
      assert.equal(app.jobId,'job-new'); assert.equal(app.status.app_id,saved.appId);
      assert.equal(app.status.job_id,'job-new'); assert.equal(app.status.status,'queued');
      assert.equal(reopened.appForBuildRequest(user.id,requestId).jobId,'job-new');
      assert.equal(app.prompt,'Make a booking calendar');
    }
    assert.deepEqual(reads,Array(2).fill({creator:'secret-creator-key',kind,key}));
    assert.equal(writes.length,1);
  });

  test('operation receipt releases only the rejected '+kind+' and restores the prior workspace', async () => {
    const {db,user,pending,requestId,limits,writes,prior,respond,check,receipt} = await lostOperation(kind);
    const reopened = restartStore(db);
    respond(()=>receipt({state:'rejected',app_id:kind === 'edit' ? prior.appId : null}));
    const {state,app} = await check();
    assert.equal(state,'rejected');
    assert.deepEqual(app,prior ? workspace.publicWorkspaceApp(prior) : null);
    assert.deepEqual(reopened.getApp(user.id,pending.id),prior);
    assert.deepEqual(reopened.workspaceLimits(user.id),limits);
    assert.equal(reopened.appForBuildRequest(user.id,requestId),undefined);
    const token = reopened.claimOperation(user.id,'app-write');
    assert.ok(token); reopened.releaseOperation(user.id,'app-write',token);
    assert.equal(writes.length,1);
  });
}

test('operation receipt ignores ambiguous, malformed, foreign, unbound and cross-operation results', async () => {
  const {db,user,pending,writes,key,respond,check,receipt} = await lostOperation('edit');
  const reserved = db.workspaceLimits(user.id);
  const accepted = receipt();
  for (const result of [
    null, {ok:false,status:404,json:{}}, {ok:false,status:503,json:accepted.json}, {ok:true,status:202,json:accepted.json}, {ok:true,status:200,json:null},
    ...[{kind:'build'}, {schema:'creator_operation_v2'}, {state:'unknown'}, {binding_id:2}, {team_id:22},
      {binding_id:'1'}, {team_id:'21'}, {key_sha256:receiptHash(crypto.randomUUID())}, {key_sha256:key},
      {payload_sha256:receiptHash('different payload')}, {payload_sha256:null}, {app_id:'other-app'},
      {job_id:''}, {job_id:12}, {job_id:'job-old'}, {message_id:null}, {message_id:-1}, {message_id:'901'}, {deployment_id:1},
      {state:'rejected',app_id:'other-app'}, {state:'rejected',job_id:'job-new'}, {state:'rejected',deployment_id:88},
      {state:'rejected',status:'queued'}, {state:'rejected',tracking:'request-v1'},
      {state:'rejected',status_url:'/status'}, {state:'rejected',success:true},
      {state:'rejected',message_id:901}, {state:'rejected',key_sha256:null}].map(change=>receipt(change)),
  ]) {
    respond(()=>{ if (!result) throw new Error('Read interrupted'); return result; });
    const response = await check();
    assert.equal(response.state,'held');
    assert.equal(response.app.receiptCheck,'edit');
    assert.deepEqual(db.getApp(user.id,pending.id),pending);
    assert.deepEqual(db.workspaceLimits(user.id),reserved);
    assert.ok(!JSON.stringify(response).includes(key));
  }
  assert.equal(writes.length,1);
});

test('operation receipt key belongs only to its saved workspace, request and payload', async () => {
  const {db,key,pending} = await lostOperation('build');
  assert.equal(db.receiptKey(pending),key);
  for (const change of [
    {userId:crypto.randomUUID()}, {id:crypto.randomUUID()}, {operationToken:crypto.randomUUID()},
    {receipt:{...pending.receipt,kind:'edit'}}, {receipt:{...pending.receipt,bindingId:2}},
    {receipt:{...pending.receipt,teamId:22}}, {receipt:{...pending.receipt,payloadSha256:receiptHash('different prompt')}},
  ]) assert.throws(()=>db.receiptKey({...pending,...change}));
});

test('operation receipt for a first build cannot claim another saved app or job from this creator', async () => {
  const {db,user,pending,respond,check,receipt} = await lostOperation('build');
  const existing = readyApp(db,user);
  for (const target of [{app_id:existing.appId},{app_id:'fresh-app',job_id:existing.jobId}]) {
    respond(()=>receipt(target));
    assert.equal((await check()).state,'held');
    assert.deepEqual(db.getApp(user.id,existing.id),existing);
    assert.deepEqual(db.getApp(user.id,pending.id),pending);
  }
});

test('operation receipt opt-in rejects an unbound legacy creator before reserving or sending work', async () => {
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS='1';
  const {db,user} = live();
  const other = db.upsertIdentity({issuer:user.issuer,subject:'legacy',emailVerified:true,name:'Legacy'});
  db.saveCreator(other.id,{key:'legacy-test-key',provisioned:{team:{id:21}}});
  const req = request('open_overskill_customer='+db.createSession(other.id,Date.now()+60000));
  const before = db.workspaceLimits(other.id);
  let writes = 0;
  provider.generate = async () => { writes++; throw new Error('No dispatch'); };
  await assert.rejects(workspace.generateWorkspaceApp(req,other,{prompt:'Test',requestId:crypto.randomUUID()}),
    {code:'receipt_access_changed'});
  assert.deepEqual(db.workspaceLimits(other.id),before);
  assert.equal(writes,0);
});

for (const kind of ['build','edit']) test('a lost refusal reply remains verifiable after restart for the original '+kind+' only', async () => {
  const {db,user,req,prior,pending,requestId,reads,writes,respond,receipt} = await lostOperation(kind);
  respond(()=>receipt({state:'rejected'}));
  const ctx = {params:Promise.resolve({id:pending.id})};
  const base=receiptRequest(req,user);
  for (const [query,body] of [['?key=untrusted',{}],['',{team_id:21}],['',{kind:'edit'}]]) {
    const reply = await reconcileRoute.POST(new Request(base.url+query,{method:'POST',body:JSON.stringify(body),headers:base.headers}),ctx);
    assert.equal(reply.status,400);
  }
  assert.equal(reads.length,0);
  const reply = await reconcileRoute.POST(base,ctx);
  assert.equal(reply.status,200);
  assert.equal(reply.headers.get('cache-control'),'no-store');
  // Drop the result without reading it, then reopen using the browser reference.
  const restored = restartStore(db);
  const read = cookie => buildReceiptRoute.GET(new Request(origin+'/api/workspace/build-receipt?requestId='+requestId,
    {headers:{origin,cookie}}));
  const later = await read(req.headers.get('cookie'));
  assert.deepEqual(await later.json(),{state:'rejected',requestId,appId:prior?.id??null});
  assert.throws(()=>restored.assertNewBuildRequest(user.id,requestId),{code:'build_already_requested'});
  const other = restored.upsertIdentity({issuer:user.issuer,subject:'other',emailVerified:true,name:'Other'});
  assert.equal((await read('open_overskill_customer='+restored.createSession(other.id,Date.now()+60000))).status,404);
  assert.equal(reads.length,1);
  assert.equal(writes.length,1);
});

test('operation receipt for tracked publication requires one positive deployment ID without another target', async () => {
  const {db,user,pending,writes,respond,check,receipt} = await lostOperation('deploy');
  for (const invalid of [
    {app_id:'different-app'}, {kind:'edit'}, {job_id:'job-new'}, {message_id:901},
    {deployment_id:null}, {deployment_id:0}, {deployment_id:'88'}, {deployment_id:1.5},
  ]) {
    respond(()=>receipt(invalid));
    assert.equal((await check()).state,'held');
    assert.deepEqual(db.getApp(user.id,pending.id),pending);
  }
  assert.equal(writes.length,1);
});

test('operation receipt accepts a numeric message fallback once and a late rejection cannot undo it', async () => {
  const {db,user,pending,writes,respond,check,receipt} = await lostOperation('build');
  let finish;
  respond(()=>new Promise(resolve=>{finish=resolve;}));
  const delayed = check();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof finish,'function');
  respond(()=>receipt({job_id:null,message_id:902}));
  const accepted = await check();
  assert.equal(accepted.state,'accepted');
  assert.equal(accepted.app.jobId,'902');
  const saved = db.getApp(user.id,pending.id);
  finish(receipt({state:'rejected'}));
  await assert.rejects(delayed,{status:409,code:'workspace_changed'});
  assert.deepEqual(db.getApp(user.id,pending.id),saved);
  assert.equal(db.workspaceLimits(user.id).builds,1);
  assert.equal(writes.length,1);
});

test('operation receipt refuses a different client, a stale tab and key rotation during the lookup', async () => {
  const {db,user,req,pending,reads,respond,check,receipt} = await lostOperation('build');
  const other = db.upsertIdentity({issuer:user.issuer,subject:'other',emailVerified:true,name:'Other'});
  const otherReq = request('open_overskill_customer='+db.createSession(other.id,Date.now()+60000));
  respond(()=>receipt());
  await assert.rejects(workspace.reconcileWorkspaceApp(receiptRequest(otherReq,other),other,pending.id),{code:'app_not_found'});
  await assert.rejects(workspace.reconcileWorkspaceApp(receiptRequest(req,other),user,pending.id),{code:'customer_session_changed'});
  assert.equal(reads.length,0);
  const current = db.getCreator(user.id);
  respond(()=>{
    db.saveCreator(user.id,{key:'rotated-test-key',binding:{...current.binding,keyId:4},provisioned:current.provisioned});
    return receipt();
  });
  await assert.rejects(check(),{code:'receipt_access_changed'});
  assert.deepEqual(db.getApp(user.id,pending.id),pending);
  assert.equal(db.listApps(other.id).length,0);
});

test('operation receipts cannot be retrofitted to a legacy unkeyed hold', async () => {
  const {pending,user,reads,writes,respond,check} = await lostOperation('build',false);
  respond(()=>{throw new Error('Never query by a browser reference');});
  await assert.rejects(check(),{code:'receipt_unavailable'});
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS = '1';
  assert.equal((await workspace.readWorkspaceApp(user,pending.id)).receiptCheck,undefined);
  await assert.rejects(check(),{code:'receipt_unavailable'});
  assert.equal(reads.length,0); assert.equal(writes.length,1);
});

test('operation receipt lookup cannot continue with an expired session or a disabled feature', async () => {
  const {db,req,user,pending,reads,respond,check,receipt} = await lostOperation('deploy');
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS='0';
  await assert.rejects(check(),{code:'receipt_unavailable'});
  assert.equal(reads.length,0);
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS='1';
  respond(()=>{
    db.deleteSession(req.headers.get('cookie').split('=')[1]);
    return receipt();
  });
  await assert.rejects(check(),{status:401});
  assert.equal(reads.length,1);
  assert.deepEqual(db.getApp(user.id,pending.id),pending);
});

test('only canonical v4 request references are accepted and older receipts cannot adopt later edits', async () => {
  const alice = await demo('alice'), bob = await demo('bob');
  const db = persistence.getCustomerStore();
  const requestId = 'a9a659a9-d5c4-46f6-9336-1b826979863f';
  for (const invalid of [undefined, null, 10, [requestId], requestId.toUpperCase(), requestId + '\n',
    requestId.replace('-46', '-56'), requestId.replace('-93', '-73'), ' ' + requestId]) {
    await assert.rejects(workspace.generateWorkspaceApp(alice.req, alice.user, { prompt:'One', requestId:invalid }),
      e => e.status === 400 && e.code === 'invalid_input');
  }
  assert.equal(db.workspaceLimits(alice.user.id).builds, 0);
  const start = who => workspace.generateWorkspaceApp(who.req, who.user, {prompt:'One',requestId});
  const first = await start(alice);
  assert.equal(db.appForBuildRequest(alice.user.id, requestId).jobId, first.jobId);
  assert.equal(db.appForBuildRequest(bob.user.id, requestId), undefined);
  const other = await start(bob);
  assert.notEqual(first.id, other.id);
  assert.equal(db.appForBuildRequest(bob.user.id, requestId).id, other.id);
  const duplicate = e => e.status === 409 && e.code === 'build_already_requested';
  await assert.rejects(start(alice), duplicate);
  await complete(alice.user, first.id);
  const editedId = crypto.randomUUID();
  const edited = await workspace.generateWorkspaceApp(alice.req, alice.user, { appId:first.id, expectedJobId:first.jobId, prompt:'Two', requestId:editedId });
  assert.doesNotMatch(JSON.stringify([first, edited, workspace.workspaceHome(alice.user)]), /requestId|priorConfirmed|operationToken/);
  await assert.rejects(start(alice), duplicate);
  const reopened = new persistence.CustomerStore(db.directory, 'demo');
  try {
    assert.equal(reopened.workspaceLimits(alice.user.id).builds, 2);
    assert.equal(reopened.appForBuildRequest(alice.user.id, requestId), undefined);
    assert.throws(() => reopened.assertNewBuildRequest(alice.user.id, requestId), duplicate);
    const current = reopened.appForBuildRequest(alice.user.id, editedId);
    assert.equal(current.jobId, edited.jobId);
    assert.equal(current.priorConfirmed, undefined);
  } finally { reopened.close(); }
});

test('build receipts are read-only, session-bound and scoped to the exact current request', async () => {
  const alice = await demo('alice'), bob = await demo('bob');
  const requestId = crypto.randomUUID(), query = 'requestId=' + requestId;
  const read = (who, params = query, expected = who.user.id) => buildReceiptRoute.GET(
    new Request(origin + '/api/workspace/build-receipt?' + params, {
      headers:{origin,cookie:who.cookie,'x-open-overskill-customer':expected},
    }));
  const post = (who, body = {}) => generateRoute.POST(new Request(origin + '/api/workspace/generate', {
    method:'POST', headers:{origin,cookie:who.cookie,'x-open-overskill-customer':who.user.id,'content-type':'application/json'},
    body: JSON.stringify({requestId, prompt:who === alice ? 'Private Alice' : 'Private Bob', ...body}),
  }));
  assert.equal((await read({...alice,cookie:''})).status,401);
  assert.equal((await read(bob,query,alice.user.id)).status,409);
  for (const params of ['', 'requestId=bad', query+'&'+query, query+'&appId=other']) {
    assert.equal((await read(alice,params)).status,400);
  }
  const dispatched = await post(alice);
  assert.equal(dispatched.status,202);
  const first = await dispatched.json();
  assert.equal(first.requestId,requestId);
  const missing = await read(bob);
  assert.equal(missing.status,404);
  assert.doesNotMatch(await missing.text(), /Private Alice/);
  const recovered = await read(alice);
  assert.equal(recovered.status,200);
  assert.equal(recovered.headers.get('cache-control'),'no-store');
  assert.deepEqual(await recovered.json(),first);
  assert.doesNotMatch(JSON.stringify(first.app), /requestId|operationToken|priorConfirmed|userId|appId|creatorKey/);
  const duplicate = await post(alice);
  assert.equal(duplicate.status,409);
  assert.equal((await duplicate.json()).code,'build_already_requested');
  const other = await (await post(bob)).json();
  assert.notEqual(first.app.id,other.app.id);
  assert.deepEqual(await (await read(bob)).json(),other);
  assert.deepEqual(await (await read(alice)).json(),first);
  await complete(alice.user,first.app.id);
  const edit = await (await post(alice,{requestId:crypto.randomUUID(),appId:first.app.id, expectedJobId:first.app.jobId,prompt:'New version'})).json();
  assert.equal(edit.app.id,first.app.id);
  assert.equal((await read(alice)).status,404);
  assert.deepEqual(await (await read(alice,'requestId='+edit.requestId)).json(),edit);
  assert.deepEqual(await (await read(bob)).json(),other);
});

test('two concurrent requests with one reference reserve exactly one slot and dispatch once', async () => {
  const { db, user, req } = live();
  let calls = 0;
  const requestId = crypto.randomUUID();
  provider.generate = async (_, input) => {
    assert.equal(input.requestId, undefined);
    calls++;
    return {ok:true,status:202,json:{app_id:'one-app',job_id:'one-job'}};
  };
  const submit = () => workspace.generateWorkspaceApp(req,user,{requestId,prompt:'One'});
  const results = await Promise.allSettled([submit(),submit()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'build_already_requested');
  assert.equal(db.appForBuildRequest(user.id,requestId).jobId,'one-job');
  assert.equal(db.workspaceLimits(user.id).builds,1);
  assert.equal(calls,1);
});

test('a pre-receipt database upgrades without losing existing apps or guessing their request IDs', async () => {
  const { db, user, req } = live();
  const original = readyApp(db,user);
  const sqlite = new (require('node:sqlite').DatabaseSync)(path.join(db.directory,'customers-live.sqlite'));
  try {
    sqlite.exec('DROP TABLE customer_build_requests; PRAGMA user_version=0');
    new persistence.CustomerStore(db.directory,'live').close();
    assert.equal(sqlite.prepare('PRAGMA user_version').get().user_version,1);
    assert.deepEqual(db.getApp(user.id,original.id),original);
    const requestId = crypto.randomUUID();
    assert.equal(db.appForBuildRequest(user.id,requestId),undefined);
    provider.generate = async () => ({ok:true,status:202,json:{app_id:original.appId,job_id:'edited'}});
    await workspace.generateWorkspaceApp(req,user,{requestId,appId:original.id, expectedJobId:original.jobId,prompt:'Upgrade'});
    assert.equal(db.appForBuildRequest(user.id,requestId).jobId,'edited');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally { sqlite.close(); }
});

test('an acknowledgement conflict after dispatch is ambiguous, never a definitive refusal', async t => {
  const { db, user, req } = live();
  const requestId = crypto.randomUUID();
  provider.generate = async () => ({ok:true,status:202,json:{app_id:'one-app',job_id:'one-job'}});
  t.mock.method(db,'releaseOperation',() => false,{times:1});
  await assert.rejects(workspace.generateWorkspaceApp(req,user,{requestId,prompt:'One'}),
    e => e.status === 502 && e.code === 'submission_unconfirmed');
  const held = db.appForBuildRequest(user.id,requestId);
  assert.equal(held.submissionState,'unknown');
  assert.equal(held.jobId,null);
  assert.equal(db.claimOperation(user.id,'app-write'),null);
});

test('unconfirmed edits preserve the last confirmed work privately across a restart without reusing the old receipt', async () => {
  const { db, user, req } = live();
  const original = readyApp(db,user,{deployState:'published',deploymentId:87,publishedUrl:'https://old.example.invalid/',
    messages:[{id:2,content:'old transcript'}]});
  const requestId = crypto.randomUUID();
  let calls = 0;
  provider.generate = async () => {
    calls++;
    const pending = db.appForBuildRequest(user.id,requestId);
    assert.equal(pending.submissionState,'pending');
    assert.deepEqual(pending.priorConfirmed,original);
    throw new Error('response lost');
  };
  const submit = () => workspace.generateWorkspaceApp(req,user,{appId:original.id, expectedJobId:original.jobId,prompt:'Edit',requestId});
  await assert.rejects(submit(),/response lost/);
  const reopened = new persistence.CustomerStore(db.directory,'live');
  try {
    const saved = reopened.appForBuildRequest(user.id, requestId);
    assert.equal(saved.submissionState,'unknown');
    assert.deepEqual(saved.priorConfirmed,original);
    assert.equal(reopened.claimOperation(user.id,'app-write'),null);
    const visible = await workspace.readWorkspaceApp(user,original.id);
    assert.equal(visible.jobId,null);
    assert.equal(visible.publishedUrl,null);
    assert.doesNotMatch(JSON.stringify([visible,workspace.workspaceHome(user)]),
      /priorConfirmed|operationToken|requestId|old transcript|old\.example|job-old/);
    const receipt = await buildReceiptRoute.GET(new Request(origin+'/api/workspace/build-receipt?requestId='+requestId,
      { headers:{origin,cookie:req.headers.get('cookie'),'x-open-overskill-customer':user.id} }));
    assert.equal(receipt.status,200);
    assert.deepEqual((await receipt.json()).app,JSON.parse(JSON.stringify(visible)));
    await assert.rejects(submit(), e => e.code === 'build_already_requested');
    assert.equal(calls,1);
  } finally { reopened.close(); }
});

test('a definitive build rejection preserves prior work and does not strand a new app', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  const before = db.workspaceLimits(user.id);
  provider.generate = async () => ({ ok: false, status: 402, json: { error: 'No credits' } });
  const requestId = crypto.randomUUID();
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { requestId, appId: original.id, expectedJobId:original.jobId, prompt: 'Rejected edit' }), e => e.status === 402 && e.code === 'build_rejected');
  assert.equal(db.appForBuildRequest(user.id,requestId),undefined);
  assert.deepEqual(db.getApp(user.id, original.id), original);
  assert.deepEqual(db.workspaceLimits(user.id), before);
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { requestId, prompt: 'Rejected new app' }), e => e.code === 'build_rejected');
  assert.equal(db.listApps(user.id).length, 1);
  assert.deepEqual(db.workspaceLimits(user.id), before);
  provider.generate = async () => ({ ok: true, status: 202, json: { app_id: original.appId, job_id: 'new-job' } });
  const retry = await workspace.generateWorkspaceApp(req, user, { requestId, appId: original.id, expectedJobId:original.jobId, prompt: 'Explicit later edit' });
  assert.equal(retry.jobId, 'new-job');
  assert.deepEqual(db.workspaceLimits(user.id), { ...before, builds: 1 });
});

test('progress and conversation must identify the exact current job, including message-ID fallback', async () => {
  const { db, user } = live(); const original = readyApp(db, user, { jobId: '12345' });
  const response = { ...original.status, job_id: 'older-job' };
  const transcript = { app_id: original.appId, job_id: '12345', messages: [] };
  provider.getStatus = async () => ({ ok: true, status: 200, json: response });
  provider.getMessages = async () => ({ ok: true, status: 200, json: transcript });
  await assert.rejects(() => workspace.readWorkspaceApp(user, original.id), e => e.code === 'workspace_response_mismatch');
  assert.deepEqual(db.getApp(user.id, original.id), original);
  response.job_id = '12345'; transcript.job_id = 'older-job';
  await assert.rejects(() => workspace.readWorkspaceApp(user, original.id), e => e.code === 'workspace_response_mismatch');
  transcript.job_id = '12345';
  assert.equal((await workspace.readWorkspaceApp(user, original.id)).status.job_id, '12345');
});

test('credit latency cannot admit an edit against a stale completed snapshot', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  let resolve;
  provider.getUsage = () => new Promise(r => { resolve = r; });
  let calls = 0; provider.generate = async () => { calls++; throw new Error('Should not submit'); };
  const submitting = workspace.generateWorkspaceApp(req, user, { prompt: 'Late edit', appId: original.id, expectedJobId:original.jobId });
  // readCreditAccountSnapshot first awaits creator usage, then calls legacy usage.
  await new Promise(r => setImmediate(r));
  db.saveApp(user.id, { ...original, jobId: 'other-job', status: { ...original.status, status: 'processing' } });
  resolve({ ok: true, status: 200, json: { team_id: 21, credits: { balance: 1000 } } });
  await assert.rejects(() => submitting, e => e.code === 'workspace_changed');
  assert.equal(calls, 0);
});

function packFixture() {
  provider.getCreatorPackCapability = async () => ({ ok: true, status: 200, json: {
    available: true, version: 'creator-credit-packs-v1', packs: [{ id: 'starter', name: 'Starter', total_credits: 1000, discounted_price_cents: 1000 }],
  } });
  return { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', pack_id: 'starter', checkout_state: 'open', purchase_status: 'pending',
    total_credits: 1000, price_cents: 1000, currency: 'usd', checkout_url: 'https://whop.com/checkout/ch_fixture', credits_granted: false };
}

function activeBuilder(t, user) {
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID = '89';
  process.env.OPEN_OVERSKILL_OIDC_ISSUER = user.issuer;
  const active = { version:1, team_id:89, status:'active', provisioning_enabled:true, entitled:true, plan:'ultra' };
  provider.whiteLabelAccess = async () => ({ok:true, json:active});
  return active;
}

// Remove the authenticated session while Core is responding, after admission.
// Only an ordinary sign-in error may reach the original browser.
async function expectRevocationDuring({ db, req }, method, dispatch) {
  const respond = provider[method];
  let calls = 0;
  provider[method] = async (...args) => {
    calls++;
    const result = await respond(...args);
    db.deleteSession(req.headers.get('cookie').split('=')[1]);
    return result;
  };
  const response = await dispatch();
  assert.equal(calls, 1);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { code: 'customer_session_required', error: 'Sign in to your workspace first.' });
}

test('Core quote change after dispatch records the rejected request and requires explicit approval of a new offer', async t => {
  const { db, user, req } = live(), receipt = packFixture();
  activeBuilder(t,user);
  const send = (priceCents,previousPurchaseId=null) => purchaseRoute.POST(new Request(origin+'/api/workspace/purchases',{
    method:'POST', headers:receiptRequest(req,user).headers, body:JSON.stringify({packId:'starter',credits:1000,priceCents,previousPurchaseId}),
  }));
  const keys = [];
  provider.createCreatorPackPurchase = async (_session,_pack,key,price) => {
    keys.push(key);
    if (keys.length === 1) {
      assert.equal(price,1000);
      provider.getCreatorPackCapability = async()=>({ok:true,json:{available:true,version:'creator-credit-packs-v1',
        packs:[{id:'starter',total_credits:1000,discounted_price_cents:1250}]}});
      return {ok:false,status:422,json:{error:'quote_changed',message:'private-upstream-detail'}};
    }
    return {ok:true,status:200,json:{purchase:{...receipt,price_cents:price}}};
  };
  const changed = await send(1000);
  assert.equal(changed.status,409);
  const result = await changed.json();
  assert.equal(result.code,'quote_changed');
  assert.doesNotMatch(JSON.stringify(result),/private-upstream-detail/);
  const prior = restartStore(db).latestPurchase(user.id);
  assert.equal(prior.checkoutState,'rejected');
  assert.equal(prior.checkoutUrl,null);
  assert.equal((await (await send(1250)).json()).code,'purchase_changed');
  assert.equal((await (await send(1000,prior.id)).json()).code,'quote_changed');
  assert.equal(keys.length,1);
  const {purchase} = await (await send(1250,prior.id)).json();
  assert.equal(purchase.checkoutState,'open');
  assert.equal(purchase.priceCents,1250);
  assert.equal(keys.length,2);
  assert.notEqual(keys[0],keys[1]);
});

for (const [status,reason,reply] of [
  [422,'price change and receipt',receipt=>({error:'quote_changed',purchase:receipt})],
  [503,'unavailable service',()=>({error:'quote_changed'})],
  [400,'invalid request and receipt',receipt=>({error:'invalid_request',purchase:receipt})],
  [403,'disabled checkout and payment link',()=>({error:'checkout_unavailable',checkout_url:'https://whop.com/checkout/fixture'})],
  [422,'provider refusal and receipt',receipt=>({error:'checkout_unavailable',purchase:receipt})],
  [422,'invalid response type',()=>false],
]) test('ambiguous Core checkout response stays on hold across restart · '+status+' '+reason, async t => {
  const {db,user,req} = live(), receipt = packFixture();
  activeBuilder(t,user);
  let writes=0;
  provider.createCreatorPackPurchase = async () => {
    writes++;
    return {ok:false,status,json:reply(receipt)};
  };
  provider.getCreatorPackPurchase = async()=>({ok:false,status:404,json:{}});
  const buy=()=>purchases.createWorkspacePurchase(req,user,{packId:'starter',credits:1000,priceCents:1000});
  const held=await buy();
  assert.equal(held.checkoutState,'unknown');
  assert.equal(held.checkoutUrl,null);
  restartStore(db);
  const again=await buy();
  assert.equal(again.id,held.id);
  assert.equal(again.readAvailable,false);
  assert.equal(writes,1);
});

test('another tab cannot replay a pack request after settlement, even across a restart', async t => {
  const { db, user, req } = live(), receipt = packFixture();
  activeBuilder(t,user);
  const quote = { packId:'starter', priceCents:1000, credits:1000, previousPurchaseId:null };
  const send = body => purchaseRoute.POST(new Request(origin+'/api/workspace/purchases',{
    method:'POST', headers:receiptRequest(req,user).headers, body:JSON.stringify(body),
  }));
  const keys = new Set();
  provider.createCreatorPackPurchase = async (_session,_pack,key) => {
    keys.add(key);
    const purchase = {...receipt,id:keys.size===1 ? receipt.id : 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee',
      purchase_status:'completed',credits_granted:true,checkout_url:null};
    return {ok:true,status:200,json:{purchase}};
  };
  const first = await send(quote);
  assert.equal(first.status,200);
  const {purchase} = await first.json();
  assert.equal(purchase.purchaseStatus,'completed');
  const reopened = restartStore(db);
  for (const body of [quote,{...quote,previousPurchaseId:purchase.receiptId},{...quote,previousPurchaseId:undefined}]) {
    const stale=await send(body);
    assert.equal(stale.status,409);
    assert.equal((await stale.json()).code,'purchase_changed');
  }
  for (const body of [{priceCents:undefined},{credits:undefined},{priceCents:undefined,credits:undefined}]) {
    const missing=await send({...quote,...body,previousPurchaseId:purchase.id});
    assert.equal(missing.status,400);
    assert.equal((await missing.json()).code,'quote_required');
  }
  assert.equal(reopened.latestPurchase(user.id).id,purchase.id);
  assert.equal(keys.size,1);
  const next=await send({...quote,previousPurchaseId:purchase.id});
  assert.equal(next.status,200);
  assert.notEqual((await next.json()).purchase.id,purchase.id);
  assert.equal(keys.size,2);
});

test('revocation during checkout hides the Whop URL but preserves the accepted receipt for a fresh session', async t => {
  const creator = live(), { db, user, req } = creator, receipt = packFixture();
  activeBuilder(t, user);
  let writes = 0;
  provider.createCreatorPackPurchase = async () => { writes++; return { ok: true, status: 200, json: { purchase: receipt } }; };
  const purchase = new Request(origin + '/api/workspace/purchases', {
    method: 'POST', headers: receiptRequest(req, user).headers, body: JSON.stringify({ packId: 'starter', priceCents:1000, credits:1000, previousPurchaseId:null }),
  });
  await expectRevocationDuring(creator, 'createCreatorPackPurchase', () => purchaseRoute.POST(purchase));
  const saved = db.latestPurchase(user.id);
  assert.equal(saved.coreId, receipt.id);
  assert.equal(saved.checkoutState, 'open');
  assert.equal(saved.creditsGranted, false);
  provider.getCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: receipt } });
  const fresh = request('open_overskill_customer=' + db.createSession(user.id, Date.now() + 60_000));
  const resumed = (await (await purchaseRoute.GET(fresh)).json()).purchase;
  assert.equal(resumed.receiptId, receipt.id);
  assert.equal(resumed.checkoutUrl, receipt.checkout_url);
  assert.equal(writes, 1);
});

test('revocation during the last entitlement check hides an existing open checkout on refresh', async t => {
  const creator = live(), { user, req } = creator, receipt = packFixture();
  activeBuilder(t, user);
  provider.createCreatorPackPurchase = provider.getCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: receipt } });
  const open = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  assert.equal(open.checkoutUrl, receipt.checkout_url);
  await expectRevocationDuring(creator, 'whiteLabelAccess', () => purchaseRoute.GET(req));
});

test('revocation during a catalog read withholds the pack offers', async t => {
  const creator = live();
  activeBuilder(t, creator.user);
  packFixture();
  await expectRevocationDuring(creator, 'getCreatorPackCapability', () => packsRoute.GET(creator.req));
});

test('revocation during a balance read withholds the credit meter', async () => {
  const creator = live();
  provider.getCreatorUsage = async () => ({ ok: true, status: 200, json: creditMeter(1700, 50) });
  await expectRevocationDuring(creator, 'getCreatorUsage', () => creditsRoute.GET(creator.req));
});

test('revocation during a conversation read withholds the private draft and its messages', async () => {
  const creator = live(), app = readyApp(creator.db, creator.user);
  provider.getStatus = async () => ({ ok: true, json: app.status });
  provider.getMessages = async () => ({ ok: true, json: { app_id: app.appId, job_id: app.jobId,
    messages: [{ id: 1, role: 'user', content: 'Private client brief' }] } });
  await expectRevocationDuring(creator, 'getMessages', () => appRoute.GET(creator.req, { params: Promise.resolve({ id: app.id }) }));
});

test('revocation during a build hides the response and retains its accepted job for recovery', async () => {
  const creator = live(), requestId = crypto.randomUUID();
  provider.generate = async () => ({ ok: true, status: 202, json: { app_id: 'saved-app', job_id: 'accepted-job' } });
  await expectRevocationDuring(creator, 'generate', () => postBuild(creator, { requestId, prompt: 'Private client brief' }));
  const saved = creator.db.listApps(creator.user.id);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].requestId, requestId);
  assert.equal(saved[0].jobId, 'accepted-job');
  assert.equal(saved[0].submissionState, 'confirmed');
});

test('revocation during a rejected build also withholds the provider outcome', async () => {
  const creator = live();
  provider.generate = async () => ({ ok: false, status: 402, json: {} });
  await expectRevocationDuring(creator, 'generate', () => postBuild(creator, { requestId: crypto.randomUUID(), prompt: 'Private client brief' }));
  assert.equal(creator.db.listApps(creator.user.id).length, 0);
});

test('checkout persists its intent before one creator-key dispatch and treats open as unpaid', async t => {
  const { db, user, req } = live(); const receipt = packFixture(); let calls = 0;
  activeBuilder(t, user);
  provider.createCreatorPackPurchase = async (session, packId, key) => {
    calls++; const saved = db.latestPurchase(user.id);
    assert.equal(saved.idempotencyKey, key); assert.equal(saved.checkoutState, 'submitting');
    assert.equal(session.creatorKey, 'secret-creator-key'); assert.equal(packId, 'starter');
    return { ok: true, status: 200, json: { purchase: receipt } };
  };
  provider.getCreatorPackPurchase = async (_session, id, byKey) => { assert.equal(id, receipt.id); assert.equal(byKey, false); return { ok: true, status: 200, json: { purchase: receipt } }; };
  const purchase = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  assert.equal(purchase.checkoutState, 'open'); assert.equal(purchase.creditsGranted, false);
  assert.equal('idempotencyKey' in purchase, false); assert.equal('userId' in purchase, false);
  await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  assert.equal(calls, 1);
  const owner = db.upsertIdentity({issuer:user.issuer, subject:'admin-test', email:'admin@example.invalid', emailVerified:true, name:'Administrator'});
  db.updateOperator(owner.id, 0, { target:user.id, paused:true });
  const paused = await purchases.readWorkspacePurchase(user);
  assert.equal(paused.purchaseStatus, 'pending'); assert.equal(paused.readAvailable, true);
  assert.equal(paused.receiptId, receipt.id); assert.equal(paused.checkoutUrl, null);
  assert.match(paused.message, /paused/); assert.doesNotMatch(paused.message, /Continue to Whop/);
  db.updateOperator(owner.id, 1, { target:user.id, paused:false });
  const resumed = await purchases.readWorkspacePurchase(user);
  assert.equal(resumed.receiptId, paused.receiptId); assert.equal(resumed.checkoutUrl, receipt.checkout_url);
  assert.equal(calls, 1);
  receipt.purchase_status = 'completed'; receipt.credits_granted = true; receipt.checkout_url = null;
  const confirmed = await purchases.readWorkspacePurchase(user);
  assert.equal(confirmed.checkoutState, 'resolved'); assert.equal(confirmed.checkoutUrl, null);
  assert.equal(confirmed.creditsGranted, true);
  receipt.purchase_status = 'refunded'; receipt.credits_granted = false;
  assert.equal((await purchases.readWorkspacePurchase(user)).purchaseStatus, 'refunded');
});

test('builder lapse and failed checks hold the original checkout and funded work without exposing operator details', async t => {
  const { db, user, req } = live(), active = activeBuilder(t, user), receipt = packFixture();
  const app = readyApp(db, user);
  let calls = 0, builds = 0;
  provider.createCreatorPackPurchase = async () => { calls++; return {ok:true,json:{purchase:receipt}}; };
  provider.getCreatorPackPurchase = async () => ({ok:true,json:{purchase:receipt}});
  provider.generate = async () => { builds++; throw new Error('Unexpected generation'); };
  const status = () => homeRoute.GET(new Request(origin + '/api/workspace?view=access', {headers:req.headers})).then(r=>r.json());
  const buy = () => purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  const original = await buy();
  assert.equal(original.checkoutUrl,receipt.checkout_url);
  assert.equal((await status()).builderAccess,'active');
  const before = db.workspaceLimits(user.id);
  for (const [expected, response, code] of [
    ['inactive', {...active,status:'contact_sales',plan:null,entitled:false,provisioning_enabled:false,upgrade_url:'https://www.overskill.com/account/billing'}, 'operator_inactive'],
    ['inactive', {...active,status:'approval_required',provisioning_enabled:false}, 'operator_inactive'],
    ['unknown', {...active,team_id:90}, 'operator_access_unknown'],
    ['unknown', null, 'operator_access_unknown'],
  ]) {
    provider.whiteLabelAccess = async () => { if (!response) throw new Error('Connection lost'); return {ok:true,json:response}; };
    assert.deepEqual(await status(), {builderAccess:expected,limits:before});
    const home = await (await homeRoute.GET(req)).json();
    assert.equal(home.builderAccess, expected);
    assert.deepEqual(home.apps.map(saved => saved.id),[app.id]);
    assert.deepEqual(home.templates,[]);
    const catalog = await (await packsRoute.GET(req)).json();
    assert.equal(catalog.checkoutAvailable,false); assert.deepEqual(catalog.packs,[]);
    const held = (await (await purchaseRoute.GET(req)).json()).purchase;
    assert.equal(held.checkoutUrl,null); assert.equal(held.receiptId,original.receiptId);
    assert.equal(held.checkoutPaused,true); assert.equal(held.purchaseStatus,'pending');
    assert.equal((await buy()).checkoutUrl,null);
    assert.doesNotMatch(JSON.stringify({home,catalog,held}), /contact_sales|approval_required|upgrade_url|account\/billing|ultra|Connection lost|whop\.com/);
    await assert.rejects(workspace.generateWorkspaceApp(req,user,{prompt:'Create a page'}), {code});
    assert.deepEqual(db.workspaceLimits(user.id),before);
    assert.equal(builds,0); assert.equal(calls,1);
  }
  provider.whiteLabelAccess = async () => ({ok:true,json:active});
  const restored = await buy();
  assert.equal(restored.receiptId,original.receiptId);
  assert.equal(restored.checkoutUrl,receipt.checkout_url);
  assert.equal((await (await packsRoute.GET(req)).json()).checkoutAvailable,true);
  assert.equal(calls,1);
  Object.assign(receipt,{purchase_status:'completed',credits_granted:true,checkout_url:null});
  provider.whiteLabelAccess = async () => ({ok:false,json:{}});
  const settled = await purchases.readWorkspacePurchase(user);
  assert.equal(settled.purchaseStatus,'completed');
  await assert.rejects(buy(),{code:'operator_access_unknown'});
  assert.equal(calls,1);
});

test('the buyer sees a stable public receipt and original quote, without internal recovery data', async () => {
  const { db, user, req } = live(); const receipt = packFixture();
  const response = async () => ({ ok:true, status:200, json:{ purchase:receipt } });
  provider.createCreatorPackPurchase = provider.getCreatorPackPurchase = response;
  const first = await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  const saved = db.latestPurchase(user.id);
  assert.equal(first.receiptId,receipt.id);
  assert.equal(first.createdAt,saved.createdAt);
  assert.notEqual(first.receiptId,first.id);
  assert.ok(!JSON.stringify(first).includes(saved.idempotencyKey));
  assert.equal(purchases.publicPurchase({...saved,coreId:'malformed'}).receiptId,null);
  assert.equal(purchases.publicPurchase({...saved,coreId:'malformed'}).checkoutUrl,null);
  for (const status of ['completed','partially_refunded','refunded']) {
    Object.assign(receipt,{purchase_status:status, credits_granted:status==='completed'});
    const seen = await purchases.readWorkspacePurchase(user);
    assert.equal(seen.purchaseStatus,status);
    assert.equal(seen.receiptId,first.receiptId);
    assert.equal(seen.createdAt,first.createdAt);
    assert.equal(seen.checkoutUrl,null);
    assert.equal(seen.priceCents,first.priceCents);
    assert.equal(seen.credits,first.credits);
    if (status === 'completed') assert.match(seen.message,/pending or partial refund can still show Payment confirmed/);
    else {
      assert.match(seen.message,/refund or a dispute/);
      assert.match(seen.message,/how much money, if any, was returned/);
    }
  }
});

for (const status of ['processing','failed','expired']) {
  test(`a receipt marked ${status} cannot reopen on a stale pending read but can still settle on the same order`, async t => {
    const {db,user,req} = live();
    activeBuilder(t,user);
    const pending = packFixture();
    let attempts = 0;
    provider.createCreatorPackPurchase = async () => {
      attempts++;
      return {ok:true,json:{purchase:pending}};
    };
    let current = {...pending,purchase_status:status,checkout_url:null};
    provider.getCreatorPackPurchase = async () => ({ok:true,json:{purchase:current}});
    const buy = () => purchases.createWorkspacePurchase(req,user,{packId:'starter'});
    const original = await buy();
    assert.equal(original.checkoutUrl,pending.checkout_url);
    const held = await purchases.readWorkspacePurchase(user);
    assert.equal(held.readAvailable,true);
    assert.equal(held.purchaseStatus,status);
    assert.equal(held.creditsGranted,false);
    assert.equal(held.checkoutUrl,null);
    assert.match(held.message,status === 'processing' ? /processing/i : /support/i);
    assert.doesNotMatch(held.message,/Continue to Whop/);

    restartStore(db);
    current = pending;
    const stale = await purchases.readWorkspacePurchase(user);
    assert.equal(stale.checkoutUrl,null);
    assert.equal(stale.readAvailable,false);
    assert.equal(stale.purchaseStatus,status);
    assert.equal(stale.creditsGranted,false);
    assert.equal((await buy()).checkoutUrl,null);

    current = {...pending,purchase_status:'completed',checkout_url:null,credits_granted:true};
    const paid = await purchases.readWorkspacePurchase(user);
    assert.equal(paid.id,original.id);
    assert.equal(paid.receiptId,original.receiptId);
    assert.equal(paid.readAvailable,true);
    assert.equal(paid.checkoutState,'resolved');
    assert.equal(paid.creditsGranted,true);
    assert.equal(paid.checkoutUrl,null);
    assert.equal(attempts,1);
  });
}

test('a contradictory order cannot reopen a settled checkout, reverse a refund or start a new payment', async () => {
  const { user, req } = live(); const receipt = packFixture(); let attempts=0;
  provider.createCreatorPackPurchase=async()=>{attempts++;return {ok:true,json:{purchase:{...receipt,purchase_status:'completed',credits_granted:true}}};};
  provider.getCreatorPackPurchase=async()=>({ok:true,json:{purchase:receipt}});
  const paid=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  const stale=await purchases.readWorkspacePurchase(user);
  assert.equal(stale.readAvailable,false);
  assert.equal(stale.purchaseStatus,'completed');
  assert.equal(stale.checkoutUrl,null);
  receipt.purchase_status='refunded';
  assert.equal((await purchases.readWorkspacePurchase(user)).readAvailable,true);
  for (const status of ['completed','partially_refunded','pending','processing','failed','expired', ['refunded']]) {
    Object.assign(receipt,{purchase_status:status, credits_granted:status==='completed'});
    const mismatch=await purchases.readWorkspacePurchase(user);
    assert.equal(mismatch.readAvailable,false);
    assert.equal(mismatch.purchaseStatus,'refunded');
    assert.equal(mismatch.checkoutUrl,null);
    assert.equal(mismatch.receiptId,paid.receiptId);
    assert.equal((await purchases.createWorkspacePurchase(req,user,{packId:'starter'})).id,paid.id);
  }
  assert.equal(attempts,1);
});

test('a transport error hides the saved link and keeps the support reference until a successful check', async () => {
  const { user, req } = live(); const receipt=packFixture(); let attempts=0;
  provider.createCreatorPackPurchase=async()=>{attempts++;return {ok:true,json:{purchase:receipt}};};
  provider.getCreatorPackPurchase=async()=>{throw new Error('simulated network failure');};
  const open=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  const held=await purchases.readWorkspacePurchase(user);
  assert.equal(held.readAvailable,false);
  assert.equal(held.receiptId,open.receiptId);
  assert.equal(held.checkoutUrl,null);
  assert.equal((await purchases.createWorkspacePurchase(req,user,{packId:'starter'})).checkoutUrl,null);
  provider.getCreatorPackPurchase=async()=>({ok:true,json:{purchase:receipt}});
  assert.equal((await purchases.readWorkspacePurchase(user)).checkoutUrl,open.checkoutUrl);
  assert.equal(attempts,1);
});

test('lost checkout responses recover only with read-by-key and a 404 never dispatches again', async () => {
  const { db, user, req } = live(); const receipt = packFixture(); let calls = 0; let known = false;
  provider.createCreatorPackPurchase = async () => { calls++; return { ok: false, status: 502, json: {} }; };
  provider.getCreatorPackPurchase = async (session, key, byKey) => {
    assert.equal(session.creatorKey, 'secret-creator-key'); assert.equal(key, db.latestPurchase(user.id).idempotencyKey); assert.equal(byKey, true);
    return known ? { ok: true, status: 200, json: { purchase: receipt } } : { ok: false, status: 404, json: {} };
  };
  assert.equal((await purchases.createWorkspacePurchase(req, user, { packId: 'starter' })).checkoutState, 'unknown');
  assert.equal((await purchases.createWorkspacePurchase(req, user, { packId: 'starter' })).checkoutState, 'unknown');
  assert.equal(calls, 1); known = true;
  assert.equal((await purchases.readWorkspacePurchase(user)).checkoutState, 'open'); assert.equal(calls, 1);
});

test('checkout rejects forged pricing/payers, unavailable capability and demo payments', async () => {
  const { user, req } = live(); packFixture(); let calls = 0;
  provider.createCreatorPackPurchase = async () => { calls++; throw new Error('Must not dispatch'); };
  await assert.rejects(() => purchases.createWorkspacePurchase(req, user, { packId: 'starter', teamId: 99 }), e => e.status === 400);
  await assert.rejects(() => purchases.createWorkspacePurchase(req, user, { packId: 'unknown' }), e => e.code === 'purchase_unavailable');
  provider.getCreatorPackCapability = async () => ({ ok: true, status: 200, json: { available: false, version: 'creator-credit-packs-v1', packs: [] } });
  await assert.rejects(() => purchases.createWorkspacePurchase(req, user, { packId: 'starter' }), e => e.code === 'purchase_unavailable');
  assert.equal(calls, 0);
  process.env.OVERSKILL_MOCK = '1'; const alice = await demo('alice');
  await assert.rejects(() => purchases.createWorkspacePurchase(alice.req, alice.user, { packId: 'starter' }), e => e.code === 'demo_purchase_unavailable');
  assert.equal(await purchases.readWorkspacePurchase(alice.user), null);
});

test('purchase ownership and receipt validation reject foreign identities and unsafe checkout links', async () => {
  const { db, user, req } = live(); const receipt = packFixture();
  provider.createCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: { ...receipt, checkout_url: 'https://whop.com.attacker.invalid/checkout' } } });
  const unsafe = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  assert.equal(unsafe.checkoutState, 'unknown'); assert.equal(unsafe.checkoutUrl, null);
  const other = db.upsertIdentity({ issuer: 'https://fixture.invalid', subject: 'two', emailVerified: true, name: 'Two' });
  assert.equal(db.latestPurchase(other.id), undefined); assert.equal(await purchases.readWorkspacePurchase(other), null);
  provider.getCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: { ...receipt, pack_id: 'another-pack' } } });
  assert.equal((await purchases.readWorkspacePurchase(user)).checkoutState, 'unknown');
});

for (const status of ['pending', 'completed']) {
  test(`a foreign ${status} checkout stays held until a matching receipt is recovered by the original key`, async () => {
    const { db, user, req } = live();
    const receipt = packFixture();
    const foreign = { ...receipt, team_id: 79, purchase_status: status, credits_granted: status === 'completed' };
    const writes = [], reads = [];
    provider.createCreatorPackPurchase = async (session, pack, key) => {
      writes.push([session.creatorBinding.teamId, pack, key]);
      return { ok: true, json: { purchase: foreign } };
    };
    const buy = () => purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
    const held = await buy();
    const intent = db.latestPurchase(user.id);
    assert.equal(held.checkoutState, 'unknown');
    assert.equal(held.creditsGranted, false);
    assert.equal(held.purchaseStatus, null);
    assert.equal(held.receiptId, null);
    assert.equal(held.checkoutUrl, null);
    assert.equal(intent.coreId, undefined);
    assert.equal(intent.checkoutUrl, null);

    const owned = { ...receipt, id: crypto.randomUUID(), team_id: 21, checkout_url: 'https://whop.com/checkout/owned' };
    provider.getCreatorPackPurchase = async (session, key, byKey) => {
      reads.push([session.creatorBinding.teamId, key, byKey]);
      return { ok: true, json: { purchase: reads.length === 1 ? foreign : owned } };
    };
    const retry = await buy();
    assert.equal(retry.readAvailable, false);
    assert.equal(retry.id, held.id);
    assert.equal(retry.receiptId, null);
    assert.equal(retry.checkoutUrl, null);
    const recovered = await purchases.readWorkspacePurchase(user);
    assert.equal(recovered.id, held.id);
    assert.equal(recovered.receiptId, owned.id);
    assert.equal(recovered.checkoutUrl, owned.checkout_url);
    assert.deepEqual(writes, [[21, 'starter', intent.idempotencyKey]]);
    assert.deepEqual(reads, [[21, intent.idempotencyKey, true], [21, intent.idempotencyKey, true]]);
  });
}

test('a changed workspace during the catalog check stops checkout before recording an unsent intent', async () => {
  const { db, user, req } = live();
  packFixture();
  const original = provider.getCreatorPackCapability;
  provider.getCreatorPackCapability = async session => {
    db.saveCreator(user.id, { ...db.getCreator(user.id), provisioned: { team: { id: 999 } } });
    return original(session);
  };
  let writes = 0;
  provider.createCreatorPackPurchase = async () => { writes++; return { ok: false, status: 502 }; };
  await assert.rejects(() => purchases.createWorkspacePurchase(req, user, { packId: 'starter' }), e => e.code === 'binding_changed');
  assert.equal(db.latestPurchase(user.id), undefined);
  assert.equal(writes, 0);
});

test('concurrent checkout submissions and a restarted store cannot duplicate provider dispatch', async () => {
  const { db, user, req } = live(); const receipt = packFixture(); let calls = 0; let release;
  provider.createCreatorPackPurchase = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  provider.getCreatorPackPurchase = async () => ({ ok: false, status: 404, json: {} });
  const first = purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  await new Promise(resolve => setImmediate(resolve));
  const reopened = new persistence.CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR, 'live');
  assert.equal(reopened.latestPurchase(user.id).checkoutState, 'submitting'); reopened.close();
  await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  release({ ok: true, status: 200, json: { purchase: receipt } }); await first;
  assert.equal(calls, 1);
  provider.getCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: receipt } });
  assert.equal((await purchases.readWorkspacePurchase(user)).checkoutState, 'open');
  assert.equal(db.latestPurchase(user.id).coreId, receipt.id);
});

test('a stale failed purchase read preserves settlement while a newer purchase is active', async () => {
  const { db, user, req } = live(); const receipt = packFixture();
  receipt.purchase_status = 'completed'; receipt.credits_granted = true; receipt.checkout_url = null;
  provider.createCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: receipt } });
  const first = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  let finishRead;
  provider.getCreatorPackPurchase = () => new Promise(resolve => { finishRead = resolve; });
  const staleRead = purchases.readWorkspacePurchase(user);
  receipt.id = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'; receipt.purchase_status = 'pending'; receipt.credits_granted = false; receipt.checkout_url = 'https://whop.com/checkout/ch_second';
  const second = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  finishRead({ ok: false, status: 503, json: {} });
  const old = await staleRead;
  assert.equal(old.id, first.id); assert.equal(old.checkoutState, 'resolved'); assert.equal(old.purchaseStatus, 'completed');
  assert.equal(old.creditsGranted, true); assert.equal(old.readAvailable, false); assert.equal(old.checkoutUrl, null);
  assert.equal(db.latestPurchase(user.id).id, second.id);
  assert.equal(db.latestPurchase(user.id).checkoutState, 'open');
});

async function receiptGet(req, query = 'view=history', expected = 200) {
  const response = await purchaseRoute.GET(new Request(origin + '/api/workspace/purchases?' + query, {headers:req.headers}));
  assert.equal(response.status, expected);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

// Two refreshes read the same journal row. By default advance the clock so
// even a refresh that only changes updatedAt wins the first conditional save.
async function overlappingReceipts(t, read, first, last, advance = 5) {
  const started = Promise.withResolvers(), delayed = Promise.withResolvers();
  const result = purchase => ({ok:true,json:{purchase}});
  provider.getCreatorPackPurchase = () => {
    provider.getCreatorPackPurchase = async () => result(first);
    started.resolve();
    return delayed.promise;
  };
  const waiting = read();
  await started.promise;
  t.mock.timers.tick(advance);
  const saved = await read();
  assert.equal(saved.purchaseStatus,first.purchase_status);
  t.mock.timers.tick(advance);
  delayed.resolve(result(last));
  return waiting;
}

for (const hold of ['unknown','submitting','unverified']) {
  for (const first of ['open',hold]) {
    test('overlapping pending receipts withhold checkout for '+hold+' when '+first+' finishes first',async t=>{
      const {db,buyer,buy,authorize,latest,receipt,calls}=supervisedAgency(t,true);
      authorize();
      const opened=(await (await buy()).json()).purchase;
      assert.equal(opened.checkoutUrl,receipt.checkout_url);
      const lookup=provider.getCreatorPackPurchase;
      const held=hold==='unverified' ? {...receipt,team_id:22} : {...receipt,checkout_state:hold,checkout_url:null};
      const final=await overlappingReceipts(t,latest,first==='open'?receipt:held,first==='open'?held:receipt);
      assert.equal(final.id,opened.id);
      assert.equal(final.receiptId,receipt.id);
      assert.equal(final.purchaseStatus,'pending');
      assert.equal(final.creditsGranted,false);
      assert.equal(final.checkoutUrl,null);
      assert.equal(final.readAvailable,hold!=='unverified');
      assert.equal('holdRevision' in final,false);
      if (hold!=='unverified') assert.equal(final.checkoutState,hold);
      const saved=restartStore(db).latestPurchase(buyer.user.id);
      assert.equal(saved.coreId,receipt.id);
      assert.equal(saved.checkoutUrl,null);

      // A repeated hold can be identical even down to the millisecond.
      // Only an independent read after both responses can restore the link.
      provider.getCreatorPackPurchase=async()=>({ok:true,json:{purchase:held}});
      assert.equal((await latest()).checkoutUrl,null);
      const repeated=await overlappingReceipts(t,latest,held,receipt,0);
      assert.equal(repeated.checkoutUrl,null);
      provider.getCreatorPackPurchase=lookup;
      const resumed=await latest();
      assert.equal(resumed.id,opened.id);
      assert.equal(resumed.receiptId,receipt.id);
      assert.equal(resumed.checkoutUrl,receipt.checkout_url);
      assert.deepEqual(calls.reads,[[buyer.user.id,receipt.id,false]]);
      assert.equal(calls.orders.length,1);
    });
  }
}

for (const status of ['completed','partially_refunded','refunded']) {
  for (const first of ['unknown',status]) {
    test('overlapping pending receipts preserve '+status+' when '+first+' finishes first',async t=>{
      const {buy,authorize,latest,receipt,calls}=supervisedAgency(t,true);
      authorize();
      const opened=(await (await buy()).json()).purchase;
      const held={...receipt,checkout_state:'unknown',checkout_url:null};
      const settled={...receipt,purchase_status:status,credits_granted:status==='completed',checkout_url:null};
      const final=await overlappingReceipts(t,latest,first===status?settled:held,first===status?held:settled);
      assert.equal(final.receiptId,opened.receiptId);
      assert.equal(final.purchaseStatus,status);
      assert.equal(final.checkoutUrl,null);
      assert.equal(final.creditsGranted,status==='completed');
      provider.getCreatorPackPurchase=async()=>({ok:true,json:{purchase:receipt}});
      const stale=await latest();
      assert.equal(stale.purchaseStatus,status);
      assert.equal(stale.checkoutUrl,null);
      assert.equal(calls.orders.length,1);
    });
  }
}

for (const [first,last,expected] of [
  ['pending','processing','processing'], ['pending','failed','failed'], ['pending','expired','expired'],
  ['pending','completed','completed'], ['processing','completed','completed'], ['completed','refunded','refunded'],
  ['failed','pending','failed'], ['completed','processing','completed'], ['refunded','completed','refunded'],
]) {
  test('overlapping receipt reads during a plan lapse preserve '+expected+' after '+first+' then '+last,async t=>{
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const {db,user,req}=live(), active=activeBuilder(t,user), pack=packFixture();
    let writes=0;
    provider.createCreatorPackPurchase=async()=>{ writes++; return {ok:true,json:{purchase:pack}}; };
    const order=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
    assert.equal(order.checkoutUrl,pack.checkout_url);
    provider.whiteLabelAccess=async()=>({ok:true,json:{...active,status:'contact_sales',plan:null,entitled:false,provisioning_enabled:false}});
    const response=status=>({...pack,purchase_status:status,credits_granted:status==='completed',
      checkout_url:status==='pending'?pack.checkout_url:null});
    const read=async()=>(await receiptGet(req,'')).purchase;
    const final=await overlappingReceipts(t,read,response(first),response(last));
    assert.equal(final.purchaseStatus,expected);
    assert.equal(final.receiptId,order.receiptId);
    assert.equal(final.checkoutUrl,null);
    assert.equal(final.creditsGranted,expected==='completed');
    const reopened=restartStore(db);
    assert.equal(reopened.latestPurchase(user.id).purchaseStatus,expected);
    provider.whiteLabelAccess=async()=>({ok:true,json:active});
    provider.getCreatorPackPurchase=async()=>({ok:true,json:{purchase:pack}});
    const stale=await read();
    assert.equal(stale.id,order.id);
    assert.equal(stale.purchaseStatus,expected);
    assert.equal(stale.checkoutUrl,null);
    assert.equal(writes,1);
  });
}

for (const [first,last,expected] of [
  ['completed','partially_refunded','partially_refunded'], ['completed','refunded','refunded'],
  ['partially_refunded','refunded','refunded'], ['refunded','partially_refunded','refunded'],
  ['partially_refunded','completed','partially_refunded'],
]) {
  test('overlapping receipt reads in history preserve '+expected+' after '+first+' then '+last,async t=>{
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const {db,user,req}=live(), pack=packFixture();
    const response=status=>({...pack,purchase_status:status,credits_granted:status==='completed',checkout_url:null});
    let writes=0;
    provider.createCreatorPackPurchase=async()=>({ok:true,json:{purchase:++writes===1?response('completed'):
      {...pack,id:'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'}}});
    const paid=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
    await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
    const open=db.latestPurchase(user.id);
    const read=async()=>(await receiptGet(req,'view=history&id='+paid.id)).receipt;
    const final=await overlappingReceipts(t,read,response(first),response(last));
    assert.equal(final.purchaseStatus,expected);
    assert.equal(final.receiptId,paid.receiptId);
    assert.equal('checkoutUrl' in final,false);
    const reopened=restartStore(db);
    assert.deepEqual((await receiptGet(req)).receipts,[final]);
    assert.deepEqual(reopened.latestPurchase(user.id),open);
    assert.equal(writes,2);
  });
}

test('overlapping receipt reads cannot attach another settlement to a recovered checkout',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const {db,user,req}=live(), pack=packFixture();
  activeBuilder(t,user);
  let writes=0;
  provider.createCreatorPackPurchase=async()=>{ writes++; return {ok:false,status:503,json:{}}; };
  const unknown=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  assert.equal(unknown.receiptId,null);
  const read=async()=>(await receiptGet(req,'')).purchase;
  const unrelated={...pack,id:'bbbbbbbb-cccc-dddd-eeee-ffffffffffff',purchase_status:'completed',
    credits_granted:true,checkout_url:null};
  const final=await overlappingReceipts(t,read,pack,unrelated);
  assert.equal(final.id,unknown.id);
  assert.equal(final.purchaseStatus,'pending');
  assert.equal(final.receiptId,pack.id);
  assert.equal(final.creditsGranted,false);
  assert.equal(final.checkoutUrl,null);
  assert.equal(final.readAvailable,false);
  assert.equal('verifyReference' in final,false);
  const saved=restartStore(db).latestPurchase(user.id);
  assert.equal(saved.coreId,pack.id);
  assert.equal(saved.readAvailable,false);
  assert.equal(saved.checkoutUrl,null);
  const calls=[];
  provider.getCreatorPackPurchase=async(_session,ref,byKey)=>{
    calls.push([ref,byKey]);
    return {ok:true,json:{purchase:calls.length===1 ? unrelated : {...unrelated,id:pack.id}}};
  };
  const disputed=await read();
  assert.equal(disputed.readAvailable,false);
  assert.equal(disputed.checkoutUrl,null);
  const matched=await read();
  assert.equal(matched.receiptId,pack.id);
  assert.equal(matched.purchaseStatus,'completed');
  assert.equal(matched.readAvailable,true);
  assert.equal(matched.checkoutUrl,null);
  assert.equal((await read()).creditsGranted,true);
  assert.deepEqual(calls,[[saved.idempotencyKey,true],[saved.idempotencyKey,true],[pack.id,false]]);
  assert.equal(writes,1);
});

test('history pages only previous settled receipts in insertion order across ties and restart', async () => {
  const { db, user, req } = live();
  const stamp = new Date().toISOString();
  const id = i => 'aaaaaaaa-bbbb-cccc-dddd-' + String(i).padStart(12, '0');
  const resolved = [];
  for (let i = 0; i < 10; i++) {
    const intent = { id:id(20-i), userId:user.id, packId:'starter', idempotencyKey:id(50+i), createdAt:stamp, updatedAt:stamp,
      currency:'USD', credits:1000, priceCents:1000, checkoutState:'submitting', purchaseStatus:null, checkoutUrl:null, creditsGranted:false };
    assert.ok(db.beginPurchase(intent));
    if (i === 6) {
      assert.ok(db.savePurchase(intent, {...intent, checkoutState:'rejected'}));
      continue;
    }
    assert.ok(db.savePurchase(intent, {...intent, coreId:id(100+i), checkoutState:'resolved', purchaseStatus:'completed', creditsGranted:true}));
    resolved.unshift(intent.id);
  }
  assert.equal(db.latestPurchase(user.id).id, resolved.shift());
  const first = await receiptGet(req);
  assert.deepEqual(first.receipts.map(r=>r.id), resolved.slice(0,5));
  assert.equal(first.next, resolved[4]);
  assert.deepEqual(Object.keys(first.receipts[0]).sort(),
    ['createdAt','credits','currency','id','priceCents','purchaseStatus','readAvailable','receiptId','updatedAt']);
  for (const [key, store] of global.__openOverskillCustomers) {
    if (store === db) { store.close(); global.__openOverskillCustomers.delete(key); }
  }
  const rest = await receiptGet(req, 'view=history&before=' + first.next);
  assert.deepEqual(rest.receipts.map(r=>r.id), resolved.slice(5));
  assert.equal(rest.next, null);
  assert.deepEqual(await receiptGet(req,'view=history&before='+resolved.at(-1)), {receipts:[],next:null});
  await receiptGet(req, 'view=history&id='+id(14), 404);
  await receiptGet(req, 'view=history&id='+id(11), 404);
  await receiptGet(req, 'view=history&before='+id(11), 404);
});

test('history selection stays local to the session and never follows return hints, Core IDs or keys', async () => {
  const {db,user,req} = live();
  const receipt = packFixture();
  let calls=0;
  provider.getCreatorPackPurchase=async()=>{ calls++; throw new Error('Unexpected provider lookup'); };
  provider.createCreatorPackPurchase=async()=>({ok:true,json:{purchase:{...receipt,purchase_status:'completed',credits_granted:true}}});
  const earlier=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  const internal=db.latestPurchase(user.id);
  provider.createCreatorPackPurchase=async()=>({ok:false,status:422,json:{}});
  const rejected=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  assert.equal((await receiptGet(req,'purchase_id='+earlier.receiptId)).purchase.id,rejected.id);
  assert.equal((await receiptGet(req,'id='+earlier.id)).purchase.id,rejected.id);
  for (const query of ['view=history&view=history','view=other','view=history&id=','view=history&before=bad',
    'view=history&purchase_id='+earlier.receiptId,'view=history&id='+earlier.id+'&id='+earlier.id,
    'view=history&id='+earlier.id+'&before='+earlier.id,'view=history&userId='+user.id]) {
    await receiptGet(req,query,400);
  }
  for (const id of [earlier.receiptId,internal.idempotencyKey,rejected.id]) await receiptGet(req,'view=history&id='+id,404);
  const query='view=history&id='+earlier.id;
  await receiptGet(request(''),query,401);
  const other = db.upsertIdentity({issuer:user.issuer,subject:'other',emailVerified:true,name:'Other'});
  const second=request('open_overskill_customer='+db.createSession(other.id,Date.now()+60000));
  assert.deepEqual(await receiptGet(second),{receipts:[],next:null});
  await receiptGet(second,query,404);
  await receiptGet(second,'view=history&before='+earlier.id,404);
  second.headers.set('x-open-overskill-customer',user.id);
  await receiptGet(second,query,409);
  const creator=db.getCreator(user.id);
  db.saveCreator(user.id,{...creator,provisioned:{team:{id:999}}});
  await receiptGet(req,query,409);
  assert.equal(calls,0);
});

test('refreshing a historical refund survives inconsistent and delayed reads without affecting the open checkout', async () => {
  const {db,user,req}=live();
  const paid={...packFixture(),purchase_status:'completed',credits_granted:true};
  const open={...packFixture(),id:'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'};
  let created=0;
  provider.createCreatorPackPurchase=async()=>({ok:true,json:{purchase:++created===1?paid:open}});
  const first=await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  await purchases.createWorkspacePurchase(req,user,{packId:'starter'});
  const latest=db.latestPurchase(user.id);
  const query='view=history&id='+first.id;
  const result=purchase=>({ok:true,json:{purchase}});
  const reversed={...paid,purchase_status:'refunded',credits_granted:false,metadata:{payer:'private'}};
  for(const unexpected of [null,open,{...reversed,team_id:999},{...reversed,price_cents:2},{...reversed,id:open.id}]) {
    provider.getCreatorPackPurchase=async()=>{ if (!unexpected) throw new Error('private failure'); return result(unexpected); };
    const {receipt}=await receiptGet(req,query);
    assert.equal(receipt.purchaseStatus,'completed');
    assert.equal(receipt.readAvailable,false);
    assert.equal(receipt.updatedAt,first.updatedAt);
    assert.doesNotMatch(JSON.stringify(receipt),/private|whop|checkout|payer/i);
  }
  provider.getCreatorPackPurchase=async()=>result({...reversed,purchase_status:'partially_refunded'});
  const partial=(await receiptGet(req,query)).receipt;
  assert.equal(partial.purchaseStatus,'partially_refunded');
  assert.equal(partial.readAvailable,true);
  provider.getCreatorPackPurchase=async()=>result(paid);
  assert.equal((await receiptGet(req,query)).receipt.purchaseStatus,'partially_refunded');
  let release;
  provider.getCreatorPackPurchase=()=>new Promise(resolve=>{ release=resolve; });
  const late=receiptGet(req,query);
  const calls=[];
  provider.getCreatorPackPurchase=async(session,id,byKey)=>{
    calls.push([session.creatorKey,id,byKey]);
    return result(reversed);
  };
  const {receipt}=await receiptGet(req,query);
  assert.equal(receipt.purchaseStatus,'refunded');
  assert.equal(receipt.readAvailable,true);
  assert.equal(receipt.receiptId,paid.id);
  assert.deepEqual(calls,[['secret-creator-key',paid.id,false]]);
  assert.doesNotMatch(JSON.stringify(receipt),/private|whop|checkout|payer|metadata/i);
  release(result(paid));
  assert.deepEqual((await late).receipt,receipt);
  assert.deepEqual((await receiptGet(req)).receipts,[receipt]);
  provider.getCreatorPackPurchase=async()=>result(paid);
  const stale=(await receiptGet(req,query)).receipt;
  assert.equal(stale.purchaseStatus,'refunded');
  assert.equal(stale.readAvailable,false);
  provider.getCreatorPackPurchase=()=>new Promise(resolve=>{ release=resolve; });
  const ended=receiptGet(req,query,401);
  db.deleteSession(req.headers.get('cookie').split('=')[1]);
  release(result(reversed));
  await ended;
  assert.equal(db.getPurchase(user.id,first.id).readAvailable,false);
  assert.deepEqual(db.latestPurchase(user.id),latest);
  assert.equal(created,2);
});

test('delayed catalog preflight cannot create another checkout after a competing request settles', async () => {
  const { user, req } = live(); const receipt = packFixture();
  const capability = provider.getCreatorPackCapability; let finishCatalog; let calls = 0;
  provider.getCreatorPackCapability = () => new Promise(resolve => { finishCatalog = resolve; });
  provider.createCreatorPackPurchase = async () => { calls++; return { ok: true, status: 200, json: { purchase: { ...receipt, purchase_status: 'completed', credits_granted: true, checkout_url: null } } }; };
  const slow = purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  provider.getCreatorPackCapability = capability;
  const fast = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  provider.getCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: { ...receipt, purchase_status: 'completed', credits_granted: true, checkout_url: null } } });
  finishCatalog(await capability());
  assert.equal((await slow).id, fast.id); assert.equal(calls, 1);
});

test('catalog latency cannot bypass a same-receipt availability hold', async () => {
  const { db, user, req } = live(); const receipt = packFixture(); let calls = 0;
  receipt.purchase_status = 'completed'; receipt.credits_granted = true; receipt.checkout_url = null;
  provider.createCreatorPackPurchase = async () => { calls++; return { ok: true, status: 200, json: { purchase: receipt } }; };
  const first = await purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  const capability = provider.getCreatorPackCapability; let finish;
  provider.getCreatorPackCapability = () => new Promise(resolve => { finish = resolve; });
  const next = purchases.createWorkspacePurchase(req, user, { packId: 'starter' });
  const old = db.latestPurchase(user.id); db.savePurchase(old, { ...old, readAvailable: false });
  provider.getCreatorPackPurchase = async () => ({ ok: true, status: 200, json: { purchase: receipt } });
  finish(await capability());
  assert.equal((await next).id, first.id); assert.equal(calls, 1);
});

const operator = require(path.join(out, 'operator.js'));
const sample = {name:"June Studio", assistant:"June", welcome:"What would you like to build?", mark:"JS", support:"help@example.com", color:"sky", instructions:"Prefer clean forms.", appLimit:1, dailyLimit:2};
function admin(req, user, body) {
  const {origin} = new URL(req.url);
  return operator.operatorRequest(new Request(origin+'/api/operator', {
    method:body?'POST':'GET', headers:{origin,cookie:req.headers.get('cookie'), 'x-open-overskill-customer':user.id, 'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,
  }));
}
test('workspace routes isolate counters, enforce unsaved defaults and reset daily builds at UTC midnight', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T23:59:59.500Z') });
  const owner = await demo('alice'), creator = await demo('bob');
  const db = persistence.getCustomerStore();
  const initial = { paused:false, apps:0, appLimit:100, builds:0, dailyLimit:50, resetsAt:'2027-01-01T00:00:00.000Z' };
  const dashboard = await admin(owner.req, owner.user);
  assert.equal(dashboard.revision, 0);
  assert.equal(dashboard.settings.appLimit, initial.appLimit);
  assert.equal(dashboard.settings.dailyLimit, initial.dailyLimit);
  const view = (cookie, expected) => homeRoute.GET(new Request(`${origin}/api/workspace?view=limits&userId=${owner.user.id}`, {
    headers: { cookie, origin, ...(expected ? { 'x-open-overskill-customer': expected } : {}) },
  }));
  assert.equal((await view('')).status, 401);
  assert.equal((await view(creator.cookie, owner.user.id)).status, 409);
  assert.deepEqual((await (await homeRoute.GET(creator.req)).json()).limits, initial);
  const submit = body => generateRoute.POST(new Request(origin + '/api/workspace/generate', {
    method:'POST', headers:{ origin, cookie:creator.cookie, 'x-open-overskill-customer':creator.user.id, 'content-type':'application/json' },
    body:JSON.stringify({ prompt:'Create a form', ...body }),
  }));
  assert.equal((await submit({ limits: {dailyLimit:500} })).status, 400);
  const started = await submit();
  assert.equal(started.status, 202);
  const { app, limits } = await started.json();
  assert.deepEqual(limits, { ...initial, apps:1, builds:1 });
  const response = await view(creator.cookie, creator.user.id);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { limits });
  assert.deepEqual(await (await view(owner.cookie)).json(), { limits:initial });
  for (let count = 1; count < initial.dailyLimit; count++) {
    const current = await complete(creator.user, app.id);
    await workspace.generateWorkspaceApp(creator.req, creator.user, { appId:app.id, expectedJobId:current.jobId, prompt:'Edit the form' });
  }
  const denied = await submit();
  assert.equal(denied.status, 429); assert.equal((await denied.json()).code, 'daily_limit');
  assert.deepEqual(db.workspaceLimits(creator.user.id), { ...limits, builds:50 });
  t.mock.timers.tick(500);
  const reset = { ...limits, builds:0, resetsAt:'2027-01-02T00:00:00.000Z' };
  assert.deepEqual(await (await view(creator.cookie)).json(), { limits:reset });
  assert.deepEqual((await (await submit()).json()).limits, { ...reset, apps:2, builds:1 });
});
test('a failed pending app write rolls back its reservation and lock before dispatch', async t => {
  const { db, user, req } = live();
  const requestId = crypto.randomUUID();
  let calls = 0;
  provider.generate = async () => { calls++; return { ok:true, status:202, json:{app_id:'new-app', job_id:'new-job'} }; };
  t.mock.method(db, 'saveApp', () => { throw new Error('Failed local write'); }, { times:1 });
  const generate = () => workspace.generateWorkspaceApp(req, user, { requestId, prompt:'New app' });
  await assert.rejects(generate, /Failed local write/);
  assert.equal(calls, 0);
  assert.equal(db.workspaceLimits(user.id).builds, 0);
  assert.equal(db.workspaceLimits(user.id).apps, 0);
  assert.equal((await generate()).jobId, 'new-job');
  assert.equal(calls, 1);
});
test('a failed publication marker leaves the app and lock untouched, and reads cannot race the accepted receipt', async t => {
  const { db, user, req } = live();
  const original = readyApp(db,user);
  let calls = 0;
  provider.getDeploymentStatus = async () => ({ok:true,status:200,json:{app_id:original.appId,capabilities:{deployment_tracking:'request-v1'}}});
  provider.deployTracked = async () => {
    calls++;
    const held = db.getApp(user.id,original.id);
    assert.ok(held.operationToken);
    assert.equal(held.deployState,'queued');
    const visible = await workspace.readWorkspaceApp(user,original.id);
    assert.match(visible.attention,/unconfirmed/);
    assert.equal('operationToken' in visible,false);
    assert.deepEqual(db.getApp(user.id,original.id),held);
    return calls === 1 ? {ok:false,status:403,json:{}} : {ok:true,status:202,json:{deployment_id:73,tracking:'request-v1'}};
  };
  const submit = () => workspace.deployWorkspaceApp(req,user,original.id, original.jobId);
  t.mock.method(db,'compareAndSwapApp',() => {throw new Error('marker write failed');},{times:1});
  await assert.rejects(submit(),/marker write failed/);
  assert.equal(calls,0);
  assert.deepEqual(db.getApp(user.id,original.id),original);
  await assert.rejects(submit(),e => e.code === 'publication_rejected' && e.status === 403);
  assert.deepEqual(db.getApp(user.id,original.id),original);
  await submit();
  assert.equal(calls,2);
  const saved = db.getApp(user.id,original.id);
  assert.equal(saved.deploymentId,73);
  assert.equal(saved.operationToken,undefined);
  assert.ok(db.claimOperation(user.id,'app-write'));
});

for (const kind of ['edit','publication']) test(`interrupting lock release cannot partially commit an accepted ${kind}`, async t => {
  const { db, user, req } = live();
  const original = readyApp(db,user);
  const requestId = crypto.randomUUID();
  let calls = 0;
  provider.generate = async () => { calls++; return {ok:true,status:202,json:{app_id:original.appId,job_id:'job-new'}}; };
  provider.getDeploymentStatus = async () => ({ok:true,status:200,json:{app_id:original.appId,capabilities:{deployment_tracking:'request-v1'}}});
  provider.deployTracked = async () => { calls++; return {ok:true,status:202,json:{deployment_id:77,tracking:'request-v1'}}; };
  const release = db.releaseOperation.bind(db);
  t.mock.method(db,'releaseOperation',(...args) => {
    assert.equal(release(...args),true);
    throw new Error('interrupted before commit');
  },{times:1});
  const submit = () => kind === 'edit'
    ? workspace.generateWorkspaceApp(req,user,{appId:original.id, expectedJobId:original.jobId,prompt:'Edit',requestId})
    : workspace.deployWorkspaceApp(req,user,original.id, original.jobId);
  await assert.rejects(submit(), /interrupted before commit/);
  const reopened = new persistence.CustomerStore(db.directory,'live');
  try {
    const held = reopened.getApp(user.id,original.id);
    assert.ok(held.operationToken);
    assert.equal(reopened.claimOperation(user.id,'app-write'),null);
    if (kind === 'edit') {
      assert.equal(held.submissionState,'unknown');
      assert.deepEqual(held.priorConfirmed,original);
      assert.deepEqual(reopened.appForBuildRequest(user.id,requestId),held);
      await assert.rejects(submit(), e => e.code === 'build_already_requested');
    } else {
      assert.equal(held.deployState,'queued');
      assert.equal(held.deploymentId,undefined);
      assert.match((await submit()).attention,/unconfirmed/);
    }
    assert.equal(calls,1);
  } finally { reopened.close(); }
});
test("admin is an exact identity, excludes credentials and rejects stale and unauthorized changes", async () => {
  const a=await demo("alice"), b=await demo("bob");
  const change={revision:0,action:"settings",settings:sample};
  await assert.rejects(admin(b.req,b.user,change),e=>e.code==="operator_required");
  await assert.rejects(admin(a.req,b.user,change),e=>e.code==="customer_session_changed");
  await assert.rejects(admin(a.req,a.user,{...change,settings:{...sample,appLimit:-1}}),e=>e.code==="invalid_limit");
  await assert.rejects(admin(a.req,a.user,{...change,settings:{...sample,color:"__proto__"}}),e=>e.code==="invalid_brand");
  await assert.rejects(admin(a.req,a.user,{...change,settings:{...sample,apiKey:"forbidden"}}),e=>e.code==="invalid_settings");
  const saved=await admin(a.req,a.user,change);
  assert.equal(saved.revision,1); assert.equal(saved.members.length,2);
  assert.doesNotMatch(JSON.stringify(saved),/demo-only-|externalCreatorId|example.invalid|issuer|subject|prompt|sessionToken/i);
  assert.equal(saved.settings.name,sample.name);
  await assert.rejects(admin(a.req,a.user,change),e=>e.code==="stale_settings");
  await assert.rejects(admin(a.req,a.user,{revision:1,action:"access",target:a.user.id,paused:true}),e=>e.code==="invalid_member");
  assert.equal(operator.currentSettings().name,sample.name);
});
test("admin finds an exact account across tied pages without changing settings, history or access", async t => {
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-12-15T12:00:00Z')});
  const route = workspaceRoute('../operator');
  const db = persistence.getCustomerStore();
  // Two newer profiles push the 24th identically named account onto the next page.
  const tied = Array.from({length:50}, (_, i) => db.upsertIdentity({
    issuer:'urn:open-overskill:local-demo', subject:'client-'+i, name:'Alex Lee', emailVerified:false,
  }).id).sort();
  t.mock.timers.tick(1000);
  const client = await demo('bob');
  t.mock.timers.tick(1000);
  const owner = await demo('alice');
  const target = tied[23];
  await admin(owner.req,owner.user,{action:'access',revision:0,target,paused:true});
  const headers = actor => ({origin,cookie:actor.cookie,'x-open-overskill-customer':actor.user.id,'content-type':'application/json'});
  const pages = () => Promise.all([0,1,2].map(async page => {
    const res = await route.GET(new Request(origin+'/api/operator?page='+page,{headers:headers(owner)}));
    assert.equal(res.status,200);
    return res.json();
  }));
  const before = await pages();
  assert.deepEqual(before.map(p => p.members.length),[25,25,2]);
  assert.deepEqual(before.flatMap(p => p.members.map(m => m.id)),[owner.user.id,client.user.id,...tied]);
  assert.equal(before[0].revision,1);
  assert.equal(before[0].history.length,1);
  assert.ok(before[1].members[0].paused);
  const find = (patch, actor = owner) => route.POST(new Request(origin+'/api/operator',{
    method:'POST', headers:headers(actor), body:JSON.stringify({action:'find_account',revision:1,target,...patch}),
  }));
  for (const [id,matchPage] of [[tied[22],0],[target,1],[tied[47],1],[tied[48],2]]) {
    const res = await find({target:id});
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.deepEqual(await res.json(),{...before[matchPage],matchPage});
  }
  const denied = async (patch,status,code,actor) => {
    const res = await find(patch,actor);
    assert.equal(res.status,status);
    assert.equal((await res.json()).code,code);
  };
  const unknown = 'abcdef12-3456-4789-8123-456789abcdef';
  for (const value of [undefined,null,1,[target],'','Alex Lee',target.slice(0,-1),' '+target,target+' ',
    unknown.toUpperCase(),unknown.replace('-4789','-5789'),unknown.replace('-8123','-7123')]) {
    await denied({target:value},400,'invalid_reference');
  }
  await denied({paused:false},400,'invalid_reference');
  for (const revision of [undefined,'1',1.5]) await denied({revision},400,'revision_required');
  for (const id of [unknown,owner.user.id]) await denied({target:id},404,'account_not_found');
  await denied({},403,'operator_required',client);
  assert.deepEqual(await pages(),before);
  assert.throws(() => db.assertActiveCreator(target),{code:'creator_paused'});
});
test("pause respects in-flight work, protects saved apps, and limits count edits without blocking reads",async()=>{
  const a=await demo("alice"), b=await demo("bob");
  await admin(a.req,a.user,{revision:0,action:"settings",settings:sample});
  const generate=(app)=>workspace.generateWorkspaceApp(b.req,b.user,{prompt:'app',...(app && {appId:app.id,expectedJobId:app.jobId})});
  const first=await generate();
  const toggle=(revision,paused)=>admin(a.req,a.user,{revision,action:"access",target:b.user.id,paused});
  await toggle(1,true);
  await complete(b.user,first.id);
  await assert.rejects(generate(first),e=>e.code==="creator_paused");
  await assert.rejects(workspace.deployWorkspaceApp(b.req,b.user,first.id, first.jobId),e=>e.code==="creator_paused");
  assert.equal(workspace.workspaceHome(b.user).apps.length,1);
  assert.equal(workspace.workspaceHome(a.user).apps.length,0);
  const paused=workspace.workspaceHome(b.user).limits;
  assert.deepEqual(paused,{paused:true,apps:1,appLimit:1,builds:1,dailyLimit:2,resetsAt:paused.resetsAt});
  assert.equal(workspace.workspaceHome(a.user).limits.paused,false);
  await toggle(2,false);
  await assert.rejects(generate(),e=>e.code==="workspace_app_limit");
  await generate(first); const edited=await complete(b.user,first.id);
  await assert.rejects(generate(edited),e=>e.code==="daily_limit");
  assert.equal((await workspace.deployWorkspaceApp(b.req,b.user,first.id, edited.jobId)).deployState,"demo");
  assert.deepEqual(workspace.workspaceHome(b.user).limits,{...paused,paused:false,builds:2});
  const report=await admin(a.req,a.user);
  assert.equal(report.members.find(m=>m.id===b.user.id).builds,2);
  assert.equal(report.history.length,3);
});
test("live admin requires issuer, subject, verification, pinned team and current approval",async t=>{
  const {user,req}=live(); const prev={...process.env}; t.after(()=>{process.env=prev;});
  process.env.OPEN_OVERSKILL_OIDC_ISSUER=user.issuer;
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT=user.subject;
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID='89';
  for(const patch of [{issuer:'https://other.invalid'},{subject:'other'},{emailVerified:false}]) assert.equal(operator.isOperator({...user,...patch}),false);
  const active={version:1,team_id:89,status:'active',provisioning_enabled:true,entitled:true,plan:"ultra"};
  const respond=patch=>{provider.whiteLabelAccess=async()=>({ok:true,json:{...active,...patch}});};
  for(const patch of [{version:2},{team_id:21},{plan:"starter"},{entitled:false},{provisioning_enabled:false}]) {
    respond(patch); await assert.rejects(admin(req,user),e=>e.code==="operator_access_unknown");
  }
  respond({plan:null,status:"contact_sales",entitled:false,upgrade_url:"https://attacker.invalid/"});
  const limited=await admin(req,user);
  assert.equal(limited.upgradeUrl,undefined); assert.equal(limited.members,undefined);
  respond({plan:'enterprise',status:"approval_required",provisioning_enabled:false});
  await assert.rejects(admin(req,user,{revision:0,action:"settings",settings:sample}),e=>e.code==="operator_inactive");
  await assert.rejects(operator.checkCreatorWrite(req,user),e=>e.code==="operator_inactive");
  respond({}); await admin(req,user,{revision:0,action:"settings",settings:sample});
  let sent;
  provider.generate=async(_,payload)=>{sent=payload;return {ok:false,status:402,json:{}}};
  await assert.rejects(workspace.generateWorkspaceApp(req,user,{prompt:'hello'}),e=>e.code==='build_rejected');
  assert.equal(sent.attribution.display_name,sample.name); assert.equal(sent.attribution.show_attribution,true);
  assert.ok(sent.partnerContext.includes(sample.instructions));
  assert.equal((await admin(req,user)).members[0].builds,0);
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID='90';
  assert.throws(()=>persistence.getCustomerStore(),e=>e.code==="operator_installation_changed");
});
test("checkout verifies the viewed quote, sends canonical amounts, and suppresses mismatched receipts",async()=>{
  const {user,req}=live(); const receipt=packFixture(); let calls=0;
  provider.createCreatorPackPurchase=async(_session,_id,_key,price,credits)=>{
    calls++; assert.equal(price,1000); assert.equal(credits,1000);
    return {ok:true,status:200,json:{purchase:{...receipt,price_cents:9999}}};
  };
  await assert.rejects(purchases.createWorkspacePurchase(req,user,{packId:'starter',priceCents:500,credits:1000}),e=>e.code==='quote_changed');
  assert.equal(calls,0);
  const result=await purchases.createWorkspacePurchase(req,user,{packId:'starter',priceCents:1000,credits:1000});
  assert.equal(result.checkoutUrl,null); assert.equal(result.checkoutState,'unknown'); assert.equal(calls,1);
});
// Use the hosted invitation checks with an isolated volume and no provider network.
function hostedAgency(t, settings = {}) {
  const previous=process.env;
  t.after(()=>{process.env=previous;});
  const issuer='https://fixture.invalid', site='https://agency.example.invalid';
  const directory=fs.realpathSync(process.env.OPEN_OVERSKILL_DATA_DIR);
  process.env={...previous, OVERSKILL_MOCK:'0', OVERSKILL_LIVE_ENABLED:'1', OVERSKILL_PARTNER_API_KEY:'fixture-only',
    OPEN_OVERSKILL_OPERATOR_TOKEN:'fixture-operator-token-at-least-32-characters', OVERSKILL_API_BASE:'https://www.overskill.com',
    OPEN_OVERSKILL_HOSTED:'1', OPEN_OVERSKILL_ORIGIN:site, OVERSKILL_PARTNER_EMBED_ORIGINS:site, OVERSKILL_PARTNER_SLUG:'june-studio',
    OPEN_OVERSKILL_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'), OPEN_OVERSKILL_DATA_DIR:directory,
    OPEN_OVERSKILL_OIDC_ISSUER:issuer, OPEN_OVERSKILL_OIDC_CLIENT_ID:'fixture', OPEN_OVERSKILL_PARENT_TEAM_ID:'89',
    OPEN_OVERSKILL_ADMIN_SUBJECT:'one', OPEN_OVERSKILL_CREATOR_SUBJECTS:'["two"]', ...settings};
  new persistence.CustomerStore(directory,'live',true).close();
  const db=persistence.getCustomerStore();
  provider.whiteLabelAccess=async()=>({ok:true,json:{version:1,team_id:89,status:'active',provisioning_enabled:true,entitled:true,plan:'enterprise'}});
  const user=db.upsertIdentity({issuer,subject:'one',email:'one@example.invalid',emailVerified:true,name:'Owner'});
  return {db, user, site};
}
function interruptedSetup(t) {
  const {db,user,site}=hostedAgency(t);
  const creator=db.upsertIdentity({issuer:user.issuer,subject:"two",email:"two@example.invalid",emailVerified:true,name:"Customer"});
  const session=id=>new Request(site+'/api/workspace',{headers:{origin:site,cookie:'open_overskill_customer='+db.createSession(id,Date.now()+60000)}});
  const req=session(user.id), customerReq=session(creator.id);
  const expires=new Date(Date.now()+86400000).toISOString();
  const receipt={team:{id:30},creator:{id:40,external_creator_id:creator.externalCreatorId},replayed:true,
    api_key:{id:50,scope:'read_write',key:null,recovery_required:true,expires_at:expires}};
  const change=(action,revision=db.operatorSettings().revision)=>({action,target:creator.id,revision});
  const action=async()=> (await admin(req,user)).members.find(m=>m.id===creator.id).recovery;
  return {db,user,req,creator,customerReq,receipt,expires,change,action};
}

function supervisedAgency(t, agency = false) {
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-12-31T23:59:59.500Z')});
  const clients = [{subject:'fixture-buyer',label:'Northwind'}, {subject:'fixture-peer',label:'Cedar'}];
  const prefix = agency ? 'OPEN_OVERSKILL_AGENCY_PILOT_' : 'OPEN_OVERSKILL_SUPERVISED_';
  const {db,user:owner,site} = hostedAgency(t, {
    OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(clients), [prefix+'BUYER']:clients[0].subject,
    ...(agency ? {OPEN_OVERSKILL_DRAFT_ZONE:'draft.example.invalid'} : {}),
    OPEN_OVERSKILL_LITE_PILOT:'1', OPEN_OVERSKILL_OPERATION_RECEIPTS:agency ? '1':'0', OPEN_OVERSKILL_APP_DOMAINS:'0',
  });
  for (const slot of db.invitationReport()) {
    db.updateOperator(owner.id,db.operatorSettings().revision,{action:'invitation',ref:slot.ref,active:true});
  }
  const [buyer,peer] = clients.map(({subject},i)=>{
    const user = db.upsertIdentity({issuer:owner.issuer,subject,email: i+'@example.invalid',emailVerified:true,name:'Alex Lee'},db.activeInvitationGrants());
    const teamId = 21+i;
    db.saveCreator(user.id,{key:'fixture-key-'+i,binding:{id:i+1,keyId:i+3,externalId:user.externalCreatorId,teamId},provisioned:{team:{id:teamId}}});
    const cookie = (agency ? '__Host-' : '')+'open_overskill_customer='+db.createSession(user.id,Date.now()+60_000);
    const req = new Request(site+'/api/workspace',{headers:{origin:site,cookie}});
    const post = (endpoint,body)=>new Request(site+'/api/workspace/'+endpoint,{method:'POST',headers:{
      origin:site,cookie,'content-type':'application/json','x-open-overskill-customer':user.id,
    },body:JSON.stringify(body)});
    return {user,req,post};
  });
  const quote = {packId:'pack_5k',priceCents:4950,credits:5000};
  const receipt = {...packFixture(),id:crypto.randomUUID(),team_id:21,pack_id:quote.packId,total_credits:quote.credits,price_cents:quote.priceCents};
  const offer = {teamId:21,...quote,expiresAt:new Date(Date.now()+30_000).toISOString()};
  const authorize = (changes={})=>{ process.env[prefix+'OFFER']=JSON.stringify({...offer,...changes}); };
  const calls = {orders:[],builds:[],reads:[],published:0};
  const paid = ()=>Object.assign(receipt,{purchase_status:'completed',credits_granted:true,checkout_url:null});
  const result = ()=>({ok:true,status:200,json:{purchase:{...receipt}}});
  provider.getCreatorPackCapability = async()=>({ok:true,status:200,json:{available:true,version:'creator-credit-packs-v1',
    ...(agency?{readiness:{version:'agency_build_v1',ready:true,partner_team_id:89,team_id:21,return_origin:site}}:{}),
    packs:[{id:quote.packId,total_credits:quote.credits,discounted_price_cents:quote.priceCents}]}});
  provider.createCreatorPackPurchase = async(session,pack,key,price,credits)=>{
    calls.orders.push([session.id,pack,price,credits]);
    return result();
  };
  provider.getCreatorPackPurchase = async(session,id,byKey)=>{
    calls.reads.push([session.id,id,!!byKey]);
    return result();
  };
  // Both clients have a positive balance. Supervision must be independent of funding.
  provider.getCreatorUsage = async()=>({ok:false,status:404,json:{}});
  provider.getUsage = async session=>({ok:true,status:200,json:{team_id:session.creatorBinding.teamId,credits:{balance:5000}}});
  provider.generate = async(session,body)=>{
    calls.builds.push([session.id,body.requestedModel,body.thinkingEffort]);
    return {ok:true,status:202,json:{app_id:'first-app',job_id:'first-job'}};
  };
  provider.deployTracked = provider.appDomains = async()=>{ calls.published++; throw new Error('Unexpected publication'); };
  const buy = (client=buyer,previousPurchaseId=null)=>purchaseRoute.POST(client.post('purchases',{...quote,previousPurchaseId}));
  const build = (client=buyer,changes={})=>generateRoute.POST(client.post('generate',{prompt:'Create a booking page',requestId:crypto.randomUUID(),...changes}));
  const latest = async()=> (await (await purchaseRoute.GET(buyer.req)).json()).purchase;
  const limits = async(client=buyer)=> (await (await homeRoute.GET(new Request(site+'/api/workspace?view=limits',{headers:client.req.headers}))).json()).limits;
  async function allowBuild() {
    authorize();
    const order = (await (await buy()).json()).purchase;
    assert.equal(order.receiptId,receipt.id);
    paid();
    assert.equal((await latest()).purchaseStatus,'completed');
    authorize({receiptId:receipt.id});
    return order;
  }
  return {db,owner,buyer,peer,authorize,receipt,buy,build,latest,limits,allowBuild,calls};
}
async function supervisedRefusal(promise,action) {
  const response = await promise;
  const body = await response.json();
  assert.equal(response.status,403,JSON.stringify(body));
  assert.equal(body.code,'supervised_'+action+'_closed');
}

test('supervised buyers see the actual quote before approval and peers cannot spend even when funded',async t=>{
  const {buyer,peer,db,authorize,buy,build,limits,calls} = supervisedAgency(t);
  const quote = await (await packsRoute.GET(buyer.req)).json();
  assert.equal(quote.checkoutAvailable,false);
  assert.deepEqual(quote.packs.map(p=>[p.id,p.priceCents,p.credits]),[['pack_5k',4950,5000]]);
  assert.deepEqual((await limits()).supervised,{checkout:'closed',build:'closed'});
  await supervisedRefusal(buy(),'purchase');
  await supervisedRefusal(build(),'build');
  for (const mismatch of [{teamId:22},{priceCents:4951},{credits:5001},{packId:'pack_10k'},{receiptId:crypto.randomUUID()}]) {
    authorize(mismatch);
    await supervisedRefusal(buy(),'purchase');
  }
  authorize();
  assert.equal((await limits()).supervised.checkout,'one');
  assert.equal((await (await packsRoute.GET(buyer.req)).json()).checkoutAvailable,true);
  assert.deepEqual((await (await packsRoute.GET(peer.req)).json()).packs,[]);
  assert.deepEqual((await limits(peer)).supervised,{checkout:'closed',build:'closed'});
  await supervisedRefusal(buy(peer),'purchase');
  await supervisedRefusal(build(peer),'build');
  await supervisedRefusal(build(),'build');
  for (const person of [buyer,peer]) {
    assert.equal(db.latestPurchase(person.user.id),undefined);
    assert.deepEqual(db.listApps(person.user.id),[]);
    const home = await (await homeRoute.GET(person.req)).json();
    assert.doesNotMatch(JSON.stringify(home),/fixture-buyer|fixture-peer|fixture-key|pack_5k/);
  }
  assert.deepEqual(calls.orders,[]);
  assert.deepEqual(calls.builds,[]);
});

test('first build readiness binds a supervised agency quote before the first order',async t=>{
  const {buyer,peer,authorize,buy,calls,db}=supervisedAgency(t,true);
  authorize();
  const capabilities=provider.getCreatorPackCapability;
  const catalog=async client=>(await (await packsRoute.GET(client.req)).json());
  for (const wrong of [undefined,null,{}, {ready:false},{ready:'true'},{version:'agency_build_v2'},
    {team_id:22},{partner_team_id:88},{team_id:'21'},{return_origin:'https://another.example.invalid'}]) {
    provider.getCreatorPackCapability=async(...args)=>{
      const item=await capabilities(...args);
      item.json.readiness=wrong==null||Object.keys(wrong).length===0?wrong:{...item.json.readiness,...wrong};
      return item;
    };
    const preview=await catalog(buyer);
    assert.equal(preview.checkoutAvailable,false);
    assert.deepEqual(preview.packs,[]);
    assert.match(preview.message,/first build/i);
    assert.equal((await buy()).status,403);
    assert.equal(calls.orders.length,0);
    assert.ok(!db.latestPurchase(buyer.user.id));
  }
  let reads=0;
  provider.getCreatorPackCapability=async(session,required)=>{
    assert.equal(required,'agency_build_v1');
    assert.equal(session.id,buyer.user.id);
    reads++;
    return capabilities(session,required);
  };
  assert.equal((await catalog(peer)).checkoutAvailable,false);
  assert.equal(reads,0);
  const offer=await catalog(buyer);
  assert.equal(offer.checkoutAvailable,true);
  assert.equal(offer.packs.length,1);
  assert.doesNotMatch(JSON.stringify(offer),/agency_build_v1|readiness|partner_team_id|return_origin/);
  assert.equal(reads,1);
});

const duplicateAgencyPacks = [
  ['different price', {discounted_price_cents:4951}],
  ['different credits', {total_credits:5001}],
  ['other currency', {currency:'EUR'}],
  ['missing credits', {total_credits:undefined}],
  ['missing price', {discounted_price_cents:undefined}],
  ['identical quote', {}],
];
for (const [kind,change] of duplicateAgencyPacks) {
  for (const position of ['first','last']) {
    test('agency duplicate pack ID before checkout · '+kind+' '+position,async t=>{
      const {buyer,authorize,buy,db,calls,receipt}=supervisedAgency(t,true);
      authorize();
      const capabilities=provider.getCreatorPackCapability;
      const catalog=async()=>(await (await packsRoute.GET(buyer.req)).json());
      let conflict=true;
      provider.getCreatorPackCapability=async(...args)=>{
        const response=await capabilities(...args);
        const [pack]=response.json.packs;
        // Match JSON transport, including omission of fields set to undefined.
        const duplicate=JSON.parse(JSON.stringify({...pack,...change}));
        const other={...pack,id:'unrelated'};
        response.json.packs=conflict
          ? (position==='first' ? [duplicate,other,pack] : [pack,other,duplicate])
          : [other,pack,other];
        return response;
      };
      const review=await catalog();
      const response=await buy();
      const body=await response.json();
      assert.deepEqual({
        available:review.checkoutAvailable, status:response.status, dispatches:calls.orders.length,
        journaled:!!db.latestPurchase(buyer.user.id), paymentLink:!!body.purchase?.checkoutUrl,
      },{available:false,status:403,dispatches:0,journaled:false,paymentLink:false});
      assert.equal(body.code,'supervised_purchase_closed');
      assert.deepEqual(review.packs.map(pack=>pack.id),['unrelated']);

      // An ambiguous unrelated ID cannot consume or block the one approved order.
      conflict=false;
      assert.equal((await catalog()).checkoutAvailable,true);
      const opened=(await (await buy()).json()).purchase;
      assert.equal(opened.checkoutUrl,receipt.checkout_url);
      await supervisedRefusal(buy(buyer,opened.id),'purchase');
      assert.equal(calls.orders.length,1);
    });
  }
}

test('agency duplicate pack ID after dispatch holds only the payment link until the original quote is unique',async t=>{
  const {buyer,authorize,buy,calls,receipt,latest,db}=supervisedAgency(t,true);
  authorize();
  const capabilities=provider.getCreatorPackCapability;
  let duplicate={currency:'EUR'};
  provider.getCreatorPackCapability=async(...args)=>{
    const response=await capabilities(...args);
    const packs=response.json.packs;
    if (calls.orders.length && duplicate) packs.push({...packs[0],...duplicate});
    return response;
  };
  const opened=(await (await buy()).json()).purchase;
  assert.equal(opened.checkoutUrl,null);
  assert.equal(opened.receiptId,receipt.id);
  for (const [,change] of duplicateAgencyPacks) {
    duplicate=change;
    const held=await latest();
    assert.equal(held.checkoutUrl,null);
    assert.equal(held.checkoutPaused,true);
    assert.equal(held.readAvailable,true);
    assert.equal(held.id,opened.id);
    assert.equal(held.receiptId,receipt.id);
    assert.equal(db.latestPurchase(buyer.user.id).checkoutUrl,receipt.checkout_url);
  }
  duplicate=null;
  const resumed=await latest();
  assert.equal(resumed.id,opened.id);
  assert.equal(resumed.receiptId,receipt.id);
  assert.equal(resumed.checkoutUrl,receipt.checkout_url);
  assert.equal(calls.orders.length,1);
});

test('first build readiness can change while checkout opens or resumes without hiding a receipt',async t=>{
  const {buyer,authorize,buy,calls,receipt,latest,db}=supervisedAgency(t,true);
  authorize();
  const capabilities=provider.getCreatorPackCapability;
  const create=provider.createCreatorPackPurchase;
  let mode='ok';
  provider.getCreatorPackCapability=async(...args)=>{
    if(mode==='offline')throw new Error('offline');
    const item=await capabilities(...args);
    if(mode==='older')delete item.json.readiness;
    if(mode==='unavailable')return {ok:true,json:{available:false,version:item.json.version,packs:[]}};
    if(mode==='drift')item.json.packs[0].total_credits++;
    if(mode==='repriced')item.json.packs[0].discounted_price_cents++;
    if(mode==='mismatch')item.json.readiness.team_id=22;
    return item;
  };
  provider.createCreatorPackPurchase=async(...args)=>{
    assert.equal(args[5],'agency_build_v1');
    const order=await create(...args);
    mode='older';
    return order;
  };
  const opened=(await (await buy()).json()).purchase;
  assert.equal(opened.checkoutUrl,null);
  assert.equal(opened.checkoutPaused,true);
  assert.equal(opened.receiptId,receipt.id);
  assert.equal(db.latestPurchase(buyer.user.id).checkoutUrl,receipt.checkout_url);
  mode='ok';
  assert.equal((await latest()).checkoutUrl,receipt.checkout_url);
  for(mode of ['older','offline','unavailable','mismatch','drift','repriced']){
    const held=await latest();
    assert.equal(held.id,opened.id);
    assert.equal(held.receiptId,receipt.id);
    assert.equal(held.readAvailable,true);
    assert.equal(held.checkoutUrl,null);
    assert.equal(held.checkoutPaused,true);
    assert.equal(held.builderAccess,'active');
    assert.equal(held.purchaseStatus,'pending');
  }
  let checks=0;
  provider.getCreatorPackCapability=async()=>{checks++;throw new Error('unexpected capability read');};
  for(const status of ['processing','completed','refunded']){
    Object.assign(receipt,{purchase_status:status,checkout_url:null,credits_granted:status==='completed'});
    const update=await latest();
    assert.equal(update.receiptId,receipt.id);
    assert.equal(update.purchaseStatus,status);
    assert.equal(update.checkoutUrl,null);
  }
  assert.equal(checks,0);
  assert.equal(calls.orders.length,1);
});

test('first build readiness has no effect outside the bounded agency',async t=>{
  const {authorize,buy,latest,receipt}=supervisedAgency(t);
  authorize();
  const capabilities=provider.getCreatorPackCapability;
  const create=provider.createCreatorPackPurchase;
  let reads=0;
  provider.getCreatorPackCapability=async(session,required)=>{
    assert.equal(required,undefined);
    reads++;
    return capabilities(session);
  };
  provider.createCreatorPackPurchase=async(...args)=>{
    assert.equal(args[5],undefined);
    return create(...args);
  };
  assert.equal((await (await buy()).json()).purchase.checkoutUrl,receipt.checkout_url);
  assert.equal((await latest()).checkoutUrl,receipt.checkout_url);
  assert.equal(reads,1);
});

test('agency checkout tracks a processing payment on the original receipt without resuming checkout or approving a build',async t=>{
  const {buyer,authorize,buy,latest,receipt,calls,build,limits} = supervisedAgency(t,true);
  authorize();
  const pending = (await (await buy()).json()).purchase;
  assert.equal(pending.purchaseStatus,'pending');
  assert.equal(pending.checkoutUrl,receipt.checkout_url);

  // Core keeps the checkout state open but only pending orders have a payment URL.
  Object.assign(receipt,{purchase_status:'processing',checkout_url:null});
  const processing = await latest();
  assert.equal(processing.readAvailable,true);
  assert.equal(processing.purchaseStatus,'processing');
  assert.equal(processing.id,pending.id);
  assert.equal(processing.receiptId,receipt.id);
  assert.equal(processing.checkoutUrl,null);
  assert.equal(processing.creditsGranted,false);
  await supervisedRefusal(buy(buyer,pending.id),'purchase');
  authorize({receiptId:receipt.id});
  assert.deepEqual((await limits()).supervised,{checkout:'used',build:'closed'});
  await supervisedRefusal(build(),'build');

  Object.assign(receipt,{purchase_status:'completed',credits_granted:true});
  const paid = await latest();
  assert.equal(paid.readAvailable,true);
  assert.equal(paid.purchaseStatus,'completed');
  assert.equal(paid.creditsGranted,true);
  assert.equal(paid.checkoutUrl,null);
  assert.equal(paid.id,pending.id);
  assert.equal(paid.receiptId,receipt.id);
  assert.deepEqual((await limits()).supervised,{checkout:'used',build:'one'});
  assert.deepEqual(calls.orders,[[buyer.user.id,'pack_5k',4950,5000]]);
  assert.deepEqual(calls.builds,[]);
});

test('supervised checkout expires without losing the pending receipt or granting another order on refund',async t=>{
  const {buyer,authorize,buy,latest,receipt,calls} = supervisedAgency(t);
  authorize({expiresAt:new Date(Date.now()+500).toISOString()});
  const responses = await Promise.all([buy(),buy()]);
  assert.ok(responses.some(r=>r.ok));
  const pending = await latest();
  assert.equal(pending.checkoutUrl,receipt.checkout_url);
  t.mock.timers.tick(500);
  const expired = await latest();
  assert.equal(expired.receiptId,receipt.id);
  assert.equal(expired.checkoutUrl,null);
  Object.assign(receipt,{purchase_status:'refunded',checkout_url:null});
  assert.equal((await latest()).purchaseStatus,'refunded');
  authorize();
  restartStore(persistence.getCustomerStore());
  await supervisedRefusal(buy(buyer,pending.id),'purchase');
  assert.equal((await latest()).purchaseStatus,'refunded');
  assert.deepEqual(calls.orders,[[buyer.user.id,'pack_5k',4950,5000]]);
});

test('supervised Core quote change consumes the checkout approval and leaves building closed',async t=>{
  const {buyer,authorize,buy,latest,limits} = supervisedAgency(t);
  authorize();
  let writes=0;
  provider.createCreatorPackPurchase = async()=>{writes++;return {ok:false,status:422,json:{error:'quote_changed'}};};
  const response=await buy();
  assert.equal(response.status,409);
  const result=await response.json();
  assert.equal(result.code,'quote_changed');
  assert.match(result.error,/Contact support/);
  restartStore(persistence.getCustomerStore());
  const prior=await latest();
  assert.equal(prior.checkoutState,'rejected');
  assert.equal(prior.checkoutUrl,null);
  assert.deepEqual((await limits()).supervised,{checkout:'used',build:'closed'});
  await supervisedRefusal(buy(buyer,prior.id),'purchase');
  assert.equal(writes,1);
});

test('supervised checkout refuses a changed Core price or expiry during eligibility checks before recording an intent',async t=>{
  const {buyer,db,authorize,buy,calls} = supervisedAgency(t);
  authorize({expiresAt:new Date(Date.now()+500).toISOString()});
  const catalog = provider.getCreatorPackCapability;
  provider.getCreatorPackCapability = async session=>{
    const response = await catalog(session);
    response.json.packs[0].discounted_price_cents++;
    return response;
  };
  await supervisedRefusal(buy(),'purchase');
  provider.getCreatorPackCapability = catalog;
  const eligibility = provider.whiteLabelAccess;
  provider.whiteLabelAccess = async()=>{t.mock.timers.tick(500);return eligibility();};
  await supervisedRefusal(buy(),'purchase');
  assert.equal(db.latestPurchase(buyer.user.id),undefined);
  assert.deepEqual(calls.orders,[]);
});

// Change only the creator credential while the operator plan and browser
// session stay active. The supervised fixture already controls Date.
function changeCredentialDuringAccess(t, db, user, change, onRead = 1) {
  const prior = db.getCreator(user.id);
  const expiresAt = new Date(Date.now() + 100).toISOString();
  if (change === 'expiry') db.saveCreator(user.id, {
    key:prior.key, binding:{...prior.binding,expiresAt},
    provisioned:{...prior.provisioned,api_key:{id:prior.binding.keyId,expires_at:expiresAt}},
  });
  const eligibility = provider.whiteLabelAccess;
  let reads = 0;
  provider.whiteLabelAccess = async () => {
    if (++reads === onRead) {
      if (change === 'expiry') t.mock.timers.tick(100);
      else db.saveCreator(user.id, {key:'replacement-fixture-key', binding:{...prior.binding,keyId:74}, provisioned:prior.provisioned});
    }
    return eligibility();
  };
}

for (const [change,code] of [['expiry','creator_key_expired'],['rotation','workspace_changed']]) {
  test('credential '+change+' during checkout admission leaves the approved order unused',async t=>{
    const {buyer,db,authorize,buy,calls} = supervisedAgency(t);
    authorize();
    changeCredentialDuringAccess(t,db,buyer.user,change);
    const response = await buy();
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,code);
    assert.equal(db.latestPurchase(buyer.user.id),undefined);
    assert.equal(calls.orders.length,0);
  });

  for (const phase of ['dispatch','refresh']) {
    test('credential '+change+' before showing checkout after '+phase+' preserves the original order without a link',async t=>{
      const {buyer,db,authorize,buy,receipt,calls} = supervisedAgency(t);
      authorize();
      if (phase === 'refresh') assert.equal((await buy()).status,200);
      changeCredentialDuringAccess(t,db,buyer.user,change,phase === 'dispatch' ? 2 : 1);
      const response = await (phase === 'dispatch' ? buy() : purchaseRoute.GET(buyer.req));
      const body = await response.json();
      assert.equal(response.status,409);
      assert.equal(body.code,code);
      assert.doesNotMatch(JSON.stringify(body),/whop\.com|fixture-key/i);
      const original = db.latestPurchase(buyer.user.id);
      assert.equal(original.coreId,receipt.id);
      assert.equal(original.checkoutState,'open');
      assert.equal(calls.orders.length,1);
    });
  }

  test('credential '+change+' during build admission leaves the supervised allowance untouched',async t=>{
    const {buyer,db,allowBuild,build,calls,limits} = supervisedAgency(t);
    await allowBuild();
    changeCredentialDuringAccess(t,db,buyer.user,change);
    const response = await build();
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,code);
    const after = await limits();
    assert.equal(after.builds,0);
    assert.notEqual(after.supervised.build,'used');
    assert.equal(db.listApps(buyer.user.id).length,0);
    assert.equal(calls.builds.length,0);
  });

  test('credential '+change+' during publication admission leaves the reviewed revision unchanged',async t=>{
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const {db,user,req} = live();
    activeBuilder(t,user);
    const app = readyApp(db,user);
    changeCredentialDuringAccess(t,db,user,change);
    provider.getDeploymentStatus = async()=>({ok:true,json:{app_id:app.appId,capabilities:{deployment_tracking:'request-v1'}}});
    let writes = 0;
    provider.deployTracked = async()=>{ writes++; throw new Error('Unexpected publication'); };
    await assert.rejects(workspace.deployWorkspaceApp(req,user,app.id,app.jobId),{status:409,code});
    assert.deepEqual(db.getApp(user.id,app.id),app);
    assert.equal(writes,0);
  });
}

for (const agency of [false,true]) {
  test((agency ? 'agency' : 'supervised')+' restored installation identifies itself to both clients and cannot resume the open order',async t=>{
    const {owner,buyer,peer,authorize,buy,latest,limits,build,calls}=supervisedAgency(t,agency);
    authorize();
    const order=(await (await buy()).json()).purchase;
    assert.ok(order.checkoutUrl);
    assert.equal((await limits()).supervised.restored,undefined);
    const store=persistence.getCustomerStore();
    assert.ok(store.claimOperation(owner.id,'supervised-restored-v1'));
    restartStore(store);
    assert.deepEqual((await limits()).supervised,{checkout:'used',build:'closed',restored:true});
    assert.deepEqual((await limits(peer)).supervised,{checkout:'closed',build:'closed',restored:true});
    const current=await latest();
    assert.equal(current.id,order.id);
    assert.equal(current.receiptId,order.receiptId);
    assert.equal(current.purchaseStatus,'pending');
    assert.equal(current.checkoutUrl,null);
    assert.equal(current.checkoutPaused,true);
    await supervisedRefusal(buy(buyer,order.id),'purchase');
    await supervisedRefusal(build(),'build');
    assert.equal(calls.orders.length,1);
    assert.equal(calls.builds.length,0);
  });
}

test('supervised build needs independent approval and a fresh matching payment even when credits remain',async t=>{
  const {buyer,allowBuild,authorize,receipt,build,calls} = supervisedAgency(t);
  await allowBuild();
  for (const change of [{},{receiptId:crypto.randomUUID()},{receiptId:receipt.id,teamId:22},{receiptId:receipt.id,priceCents:5000}]) {
    authorize(change);
    await supervisedRefusal(build(),'build');
  }
  authorize({receiptId:receipt.id});
  Object.assign(receipt,{purchase_status:'refunded',credits_granted:false});
  const before = calls.reads.length;
  await supervisedRefusal(build(),'build');
  assert.deepEqual(calls.reads.slice(before),[[buyer.user.id,receipt.id,false]]);
  assert.equal(calls.builds.length,0);
});

for (const [buildRead,accountRead] of [
  ['refunded','completed'], ['unavailable','completed'], ['completed','refunded'], ['completed','completed'],
]) {
  test('supervised build reads '+buildRead+' after the account tab records '+accountRead,async t=>{
    const {allowBuild,build,calls,latest,receipt,db,buyer} = supervisedAgency(t);
    await allowBuild();
    const response = status=>status==='unavailable' ? {ok:false,status:503,json:{}} :
      {ok:true,status:200,json:{purchase:{...receipt,purchase_status:status,credits_granted:status==='completed'}}};
    // Both requests start from the same completed row. The account tab
    // changes its timestamp first, so the build loses the conditional save.
    const started = Promise.withResolvers(), delayed = Promise.withResolvers();
    provider.getCreatorPackPurchase = ()=>{
      provider.getCreatorPackPurchase = async()=>response(accountRead);
      started.resolve();
      return delayed.promise;
    };
    const submitting = build();
    await started.promise;
    t.mock.timers.tick(5);
    assert.equal((await latest()).purchaseStatus,accountRead);
    delayed.resolve(response(buildRead));
    if (buildRead==='completed' && accountRead==='completed') {
      assert.equal((await submitting).status,202);
      assert.equal(calls.builds.length,1);
    } else {
      await supervisedRefusal(submitting,'build');
      assert.equal(calls.builds.length,0);
      if ([buildRead,accountRead].includes('refunded')) {
        assert.equal(db.latestPurchase(buyer.user.id).purchaseStatus,'refunded');
      }
    }
  });
}

test('supervised build fails closed on an unavailable receipt and expiry while checking the funded balance',async t=>{
  const {allowBuild,authorize,receipt,build,calls,latest} = supervisedAgency(t);
  await allowBuild();
  const payment = provider.getCreatorPackPurchase;
  provider.getCreatorPackPurchase = async()=>({ok:false,status:503,json:{}});
  await supervisedRefusal(build(),'build');
  provider.getCreatorPackPurchase = payment;
  assert.equal((await latest()).creditsGranted,true);
  authorize({receiptId:receipt.id,expiresAt:new Date(Date.now()+500).toISOString()});
  const usage = provider.getUsage;
  provider.getUsage = async session=>{t.mock.timers.tick(500);return usage(session);};
  await supervisedRefusal(build(),'build');
  assert.deepEqual(calls.builds,[]);
});

test('supervised build rolls the single-use grant back with a failed local reservation before dispatch',async t=>{
  const {allowBuild,build,limits,calls} = supervisedAgency(t);
  await allowBuild();
  const db = persistence.getCustomerStore();
  t.mock.method(db,'saveApp',()=>{throw new Error('fixture storage failure');},{times:1});
  const requestId = crypto.randomUUID();
  assert.ok((await build(undefined,{requestId})).status>=500);
  assert.equal(calls.builds.length,0);
  assert.equal((await limits()).supervised.build,'one');
  assert.equal((await build(undefined,{requestId})).status,202);
  assert.equal(calls.builds.length,1);
});

for (const state of ['failed', 'cancelled']) {
  test('checking a supervised '+state+' build keeps the same app, job and consumed approval after restart', async t=>{
    const {db,buyer,build,allowBuild,limits,calls} = supervisedAgency(t);
    await allowBuild();
    assert.equal((await build()).status,202);
    const [app] = db.listApps(buyer.user.id);
    const ids = {app_id:app.appId,job_id:app.jobId};
    provider.getMessages = async()=>({ok:true,json:{...ids,messages:[]}});
    provider.getStatus = async()=>({ok:true,json:{...ids,status:state,app:null}});
    const orders = calls.orders.length;
    for (let read=0;read<2;read++) {
      if (read===1) restartStore(persistence.getCustomerStore());
      const current = await workspace.readWorkspaceApp(buyer.user,app.id);
      assert.equal(current.id,app.id);
      assert.equal(current.submissionState,'confirmed');
      assert.equal(current.status.status,state);
      assert.equal(current.status.app_id,app.appId);
      assert.equal(current.status.job_id,app.jobId);
      assert.equal(current.jobId,app.jobId);
      assert.equal(current.deployState,'idle');
      assert.equal(current.publishedUrl,null);
      assert.equal((await limits()).supervised.build,'used');
    }
    await supervisedRefusal(build(),'build');
    assert.equal(calls.orders.length,orders);
    assert.equal(calls.builds.length,1);
    assert.equal(calls.published,0);
  });
}

test('one supervised dispatch survives concurrent tabs, midnight and restart with edits and publishing blocked',async t=>{
  const {db,buyer,peer,build,receipt,allowBuild,limits,calls} = supervisedAgency(t);
  await allowBuild();
  assert.equal((await limits()).supervised.build,'one');
  await supervisedRefusal(build(peer),'build');
  const responses = await Promise.all([build(),build()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[202,403]);
  assert.deepEqual(calls.reads.at(-1),[buyer.user.id,receipt.id,false]);
  const [app] = db.listApps(buyer.user.id);
  db.saveApp(buyer.user.id,{...app,status:{...app.status,status:'completed',progress:100}});
  t.mock.timers.tick(500);
  restartStore(persistence.getCustomerStore());
  const nextDay = await limits();
  assert.equal(nextDay.builds,0);
  assert.equal(nextDay.supervised.build,'used');
  await supervisedRefusal(build(),'build');
  await supervisedRefusal(build(buyer,{appId:app.id}),'build');
  const deploy = workspaceRoute('apps/[id]/deploy');
  await supervisedRefusal(deploy.POST(buyer.post('apps/'+app.id+'/deploy',{expectedJobId:app.jobId}),{params:Promise.resolve({id:app.id})}),'publish');
  await assert.rejects(changeDomain(buyer.req,buyer.user,app.id,addDomain),{status:403,code:'supervised_publish_closed'});
  assert.equal(calls.published,0);
  assert.deepEqual(calls.builds,[[buyer.user.id,'overskill-lite','low']]);
});

for (const status of [422,503]) {
  test('supervised checkout stays consumed after a '+status+' response and a restart',async t=>{
    const {buyer,authorize,buy,limits} = supervisedAgency(t);
    authorize();
    let writes=0;
    provider.createCreatorPackPurchase = async()=>{ writes++;return {ok:false,status,json:{}}; };
    const {purchase} = await (await buy()).json();
    assert.equal(purchase.checkoutState,status===422?'rejected':'unknown');
    restartStore(persistence.getCustomerStore());
    assert.equal((await limits()).supervised.checkout,'used');
    await supervisedRefusal(buy(buyer,purchase.id),'purchase');
    assert.equal(writes,1);
  });

  test('supervised build attempt stays consumed after a '+status+' response and a new request ID',async t=>{
    const {db,buyer,allowBuild,build,limits} = supervisedAgency(t);
    await allowBuild();
    let writes=0;
    provider.generate = async()=>{ writes++;return {ok:false,status,json:{}}; };
    const failed = await build();
    assert.equal((await failed.json()).code,status===422?'build_rejected':'submission_unconfirmed');
    if (status===422) assert.equal(db.listApps(buyer.user.id).length,0);
    restartStore(persistence.getCustomerStore());
    assert.equal((await limits()).supervised.build,'used');
    await supervisedRefusal(build(),'build');
    assert.equal(writes,1);
  });
}

test('a cached hosted store cannot be reopened with an absent, generic or changed agency label', async t=>{
  const {db,user,creator,req,customerReq}=interruptedSetup(t);
  const baseline=await admin(req,user);
  for (const value of ['', 'private-agency@example.invalid', ' june-studio', 'open-overskill', 'X', 'a', '-agency', 'agency-', 'x'.repeat(65)]) {
    process.env.OVERSKILL_PARTNER_SLUG=value;
    assert.throws(()=>persistence.getCustomerStore(),{code:'hosted_attribution_invalid'});
  }
  process.env.OVERSKILL_PARTNER_SLUG='other-studio';
  assert.throws(()=>persistence.getCustomerStore(),{code:'hosted_storage_unavailable'});
  process.env.OVERSKILL_PARTNER_SLUG='june-studio';
  assert.equal(persistence.getCustomerStore(),db);
  assert.deepEqual(await admin(req,user),baseline);
  await operator.checkCreatorWrite(customerReq,creator);
});

// Pause the real capability read at the network boundary. Only the final
// server-side admission check can see a session change during this window.
function setupTransport(t) {
  const {db,user:owner,site}=hostedAgency(t, {
    OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify([{subject:'two',label:'Northwind'}]),
  });
  const change=update=>db.updateOperator(owner.id,db.operatorSettings().revision,update);
  const invite=active=>change({action:'invitation',ref:db.invitationReport()[0].ref,active});
  invite(true);
  const user=db.upsertIdentity({issuer:owner.issuer,subject:'two',email:'two@example.invalid',
    emailVerified:true,name:'Customer'},db.activeInvitationGrants());
  const session=()=>db.createSession(user.id,Date.now()+60_000);
  const token=session();
  const start=(id=token)=>provisionRoute.POST(new Request(site+'/api/workspace/provision',{method:'POST',headers:{
    origin:site,cookie:'open_overskill_customer='+id,'content-type':'application/json','x-open-overskill-customer':user.id,
  },body:'{}'}));
  provider.provisionCreator=require(path.join(out,'provision-adapter.js')).provisionCreator;
  const calls=[];
  const upstream={
    read:()=>Response.json({creator_identity:{version:1,key_recovery:'compare_and_swap',onboarding_profile:'api_creator_paid_v1'}}),
    create:()=>Response.json({team:{id:31},creator:{id:32,external_creator_id:user.externalCreatorId},
      api_key:{id:33,key:'server-only',scope:'read_write'}},{status:201}),
  };
  global.fetch=async(url,options)=>{
    calls.push([url,options.method,options.body && JSON.parse(options.body)]);
    return options.method==='GET' ? upstream.read() : upstream.create();
  };
  return {db,user,owner,site,start,session,token,calls,invite,upstream,pause:paused=>change({target:user.id,paused})};
}

for (const change of ['pause','remove and reinvite','sign out']) {
  test('workspace setup rechecks access after the capability read on '+change,async t=>{
    const {db,user,start,session,token,calls,invite,upstream,pause}=setupTransport(t);
    const original=upstream.read;
    const gate=Promise.withResolvers();
    upstream.read=()=>gate.promise;
    const pending=start();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,1);
    assert.equal(db.getCreator(user.id).state,'provisioning');
    if(change==='pause') pause(true);
    else if(change==='sign out') db.deleteSession(token);
    else {invite(false);invite(true);}
    gate.resolve(original());
    assert.equal((await pending).status,change==='pause'?403:401);
    assert.deepEqual(calls,[['https://www.overskill.com/api/v1/partner/creators/capabilities','GET',undefined]]);
    assert.equal(db.getCreator(user.id).state,'unprovisioned');
    if(change==='pause') pause(false);
    upstream.read=original;
    const retry=await start(session());
    assert.deepEqual(await retry.json(),{provisioned:true,simulated:false});
    assert.deepEqual(calls.slice(1),[calls[0],['https://www.overskill.com/api/v1/partner/teams','POST',{
      name:"Customer's workspace",user_email:user.email,external_creator_id:user.externalCreatorId,
      expected_onboarding_profile:'api_creator_paid_v1',provision_user:true,generate_api_key:true,api_key_scope:'read_write',
    }]]);
    assert.equal(db.getCreator(user.id).binding.teamId,31);
  });
}

test('workspace setup requires the original installation handle even when a reopened session matches',async t=>{
  const {db,user,start,calls,upstream}=setupTransport(t);
  const original=upstream.read;
  let other;
  upstream.read=()=>{
    // Open the same signed volume again while the first handle still owns the claim.
    const stores=global.__openOverskillCustomers;
    const [key]=[...stores].find(([,value])=>value===db);
    stores.delete(key);
    t.after(()=>db.close());
    other=persistence.getCustomerStore();
    return original();
  };
  const response=await start();
  assert.ok(other && other!==db);
  assert.equal(response.status,409);
  assert.equal(calls.length,1);
  assert.equal(calls[0][1],"GET");
  assert.equal(other.getCreator(user.id).state,'unprovisioned');
  upstream.read=original;
  assert.equal((await start()).status,200);
  assert.deepEqual(calls.map(([,method])=>method),["GET","GET","POST"]);
});

test('a failed capability body releases setup, but the same failure after dispatch holds the workspace',async t=>{
  const {db,user,start,calls,upstream}=setupTransport(t);
  const original=upstream.read;
  const truncated=()=>new Response(new ReadableStream({start(c){c.error(new Error('private upstream detail'));}}),
    {headers:{'Content-Type':'application/json'}});
  for (const read of [truncated,()=>new Response('{'),()=>Response.json(null),()=>Response.json({creator_identity:[]}),
    ()=>Response.json({error:'creator_account_link_required'},{status:409}),
    ()=>new Response(original().body,{status:206,headers:{'Content-Type':'application/json'}})]) {
    upstream.read=read;
    const result=await start();
    assert.equal(result.status,503);
    assert.equal((await result.json()).code,'creator_identity_unavailable');
    assert.equal(db.getCreator(user.id).state,'unprovisioned');
    assert.ok(calls.every(([,method])=>method==='GET'));
  }
  upstream.read=original;
  upstream.create=truncated;
  const lost=await start();
  assert.ok(lost.status>=500);
  assert.doesNotMatch(await lost.text(),/private upstream detail/);
  assert.equal(db.getCreator(user.id).state,'recovery_required');
  assert.equal((await start()).status,409);
  assert.equal(calls.filter(([,method])=>method==='POST').length,1);
});

for (const [status,code,message] of [
  [403,'creator_limit_reached',/administrator.*space is available/],
  [429,'creator_rate_limited',/Wait one minute/],
]) {
  test('setup permits only a deliberate retry after '+code+' and retains both creator identities',async()=>{
    const {db,user:peer}=live();
    const before=db.getCreator(peer.id);
    const creator=db.upsertIdentity({issuer:peer.issuer,subject:'wait',email:'wait@example.invalid',emailVerified:true,name:'Waiting'});
    const req=request('open_overskill_customer='+db.createSession(creator.id,Date.now()+60000));
    const start=()=>provisionRoute.POST(receiptRequest(req,creator));
    const sent=[];
    let finish;
    provider.provisionCreator=async ({beforeCreate,...input})=>{
      beforeCreate();
      sent.push(input);
      if (sent.length===1) return {ok:false,status,json:{error:code,message:'Private partner details'}};
      return new Promise(resolve=>{finish=()=>resolve({ok:true,status:201,json:{
        team:{id:31},creator:{id:32,external_creator_id:input.externalCreatorId},
        api_key:{id:33,key:'server-only',scope:'read_write'}
      }});});
    };
    const refused=await start();
    assert.equal(refused.status,status);
    const notice=await refused.json();
    assert.equal(notice.code,code);
    assert.match(notice.error,message);
    assert.doesNotMatch(notice.error,/Private partner/);
    const reopened=restartStore(db);
    assert.equal((await (await homeRoute.GET(req)).json()).setupStatus,'new');
    assert.equal(reopened.getCreator(creator.id).state,'unprovisioned');
    assert.equal(sent.length,1);
    const pending=start();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal((await (await start()).json()).code,'provisioning_pending');
    finish();
    assert.deepEqual(await (await pending).json(),{provisioned:true,simulated:false});
    assert.equal((await start()).status,200);
    assert.equal(sent.length,2);
    assert.deepEqual(sent[0],sent[1]);
    assert.equal(sent[1].externalCreatorId,creator.externalCreatorId);
    assert.equal(reopened.getCreator(creator.id).binding.teamId,31);
    assert.deepEqual(reopened.getCreator(peer.id),before);
  });
}

for (const details of [{}, {message:'Private upstream account details'}]) {
  test('existing account refusal stays private and cannot enter workspace recovery '+
    (details.message ? 'with a message' : 'without a message'),async t=>{
    const {db,user,owner,site,start,token,calls,upstream}=setupTransport(t);
    upstream.create=()=>Response.json({error:'creator_account_link_required',...details},{status:409});
    const refused=await start();
    assert.equal(refused.status,409);
    const notice=await refused.json();
    assert.equal(notice.code,'workspace_setup_failed');
    assert.doesNotMatch(JSON.stringify(notice),/creator_account_link_required|Private upstream|existing account|already has/i);
    assert.equal(db.getCreator(user.id).state,'failed');
    db.deleteSession(token);
    const reopened=restartStore(db);
    const session=id=>reopened.createSession(id,Date.now()+60_000);
    const read=token=>new Request(site+'/api/workspace',{headers:{origin:site,cookie:'open_overskill_customer='+token}});
    const fresh=session(user.id);
    const home=await (await homeRoute.GET(read(fresh))).json();
    assert.equal(home.setupStatus,'failed');
    assert.equal(home.provisioned,false);
    assert.deepEqual(home.apps,[]);
    const ownerReq=read(session(owner.id));
    const report=await admin(ownerReq,owner);
    const member=report.members.find(m=>m.id===user.id);
    assert.equal(member.state,'failed');
    assert.equal(member.recovery,undefined);
    assert.doesNotMatch(JSON.stringify([home,report]),/creator_account_link_required|Private upstream/);
    assert.doesNotMatch(JSON.stringify(report),/two@example\.invalid/);
    for (const action of ['lookup','recover']) {
      await assert.rejects(admin(ownerReq,owner,{action,target:user.id,revision:report.revision}),{code:'recovery_unavailable'});
    }
    const blocked=await start(fresh);
    assert.equal(blocked.status,409);
    assert.equal((await blocked.json()).code,'provisioning_pending');
    assert.deepEqual(calls.map(call=>call[1]),['GET','POST']);
    assert.equal(reopened.getCreator(user.id).binding,undefined);
    assert.equal(reopened.getCreator(user.id).key,undefined);
  });
}

test('ambiguous account conflicts stay held for review and leave a peer workspace intact',async()=>{
  const {db,user}=live();
  const before=db.getCreator(user.id);
  const conflict={error:'creator_account_link_required'};
  let writes=0;
  for (const [status,json] of [
    [409,{...conflict,team:{id:21}}],[409,{...conflict,api_key:null}],[409,{...conflict,replayed:false}],
    [409,{...conflict,message:null}],[409,{...conflict,message:['unexpected']}],
    [409,{error:'creator_identity_mismatch'}],[409,{error:'creator_account_link_required_later'}],
    [408,conflict],[502,conflict],
  ]) {
    const creator=db.upsertIdentity({issuer:user.issuer,subject:'conflict-'+writes,email:'conflict-'+writes+'@example.invalid',emailVerified:true,name:'Customer'});
    const req=request('open_overskill_customer='+db.createSession(creator.id,Date.now()+60_000));
    provider.provisionCreator=async({beforeCreate})=>{beforeCreate();writes++;return {ok:false,status,json}};
    const prior=writes;
    await assert.rejects(workspace.provisionWorkspace(req,creator),{code:'workspace_setup_failed'});
    assert.equal(workspace.workspaceHome(creator).setupStatus,'review',JSON.stringify([status,json]));
    assert.equal(db.getCreator(creator.id).binding,undefined);
    await assert.rejects(workspace.provisionWorkspace(req,creator),{code:'provisioning_pending'});
    assert.equal(writes,prior+1);
  }
  assert.deepEqual(db.getCreator(user.id),before);
});

test('setup retains the hold for contradictory, mismatched and ambiguous capacity errors',async()=>{
  const {db,user}=live();
  const full={error:'creator_limit_reached',message:'Full'};
  let writes=0;
  for(const [status,json] of [
    [403,{...full,team:{id:31}}],[403,{...full,api_key:null}],[403,{...full,message:[]}],
    [403,{error:'creator_rate_limited'}],[429,full],[409,full],[502,full],
    [403,{error:'existing_account'}],[403,{error:'creator_limit_reached_later'}],
  ]){
    const creator=db.upsertIdentity({issuer:user.issuer,subject:'held-'+writes,email:'held-'+writes+'@example.invalid',emailVerified:true,name:'Customer'});
    const req=request('open_overskill_customer='+db.createSession(creator.id,Date.now()+60000));
    provider.provisionCreator=async({beforeCreate})=>{beforeCreate();writes++;return {ok:false,status,json}};
    const before=writes;
    await assert.rejects(workspace.provisionWorkspace(req,creator),{code:'workspace_setup_failed'});
    await assert.rejects(workspace.provisionWorkspace(req,creator),{code:'provisioning_pending'});
    assert.equal(writes,before+1);
  }
});

test('setup distinguishes ambiguous writes from refused requests and neither is resubmitted',async()=>{
  const {db,user}=live();
  let writes=0;
  for (const status of [408,409,500,503,400,403,404,422,429]) {
    const creator=db.upsertIdentity({issuer:user.issuer,subject:'user-'+status,email:status+'@example.invalid',emailVerified:true,name:'Customer'});
    const req=request('open_overskill_customer='+db.createSession(creator.id,Date.now()+60000));
    provider.provisionCreator=async({beforeCreate})=>{beforeCreate();writes++;return {ok:false,status,json:{}}};
    const before=writes;
    await assert.rejects(workspace.provisionWorkspace(req,creator),{code:'workspace_setup_failed'});
    const expected=status>=500||[408,409].includes(status)?'review':'failed';
    assert.equal(workspace.workspaceHome(creator).setupStatus,expected,String(status));
    assert.equal(workspace.workspaceHome(creator).provisioned,false);
    await assert.rejects(workspace.provisionWorkspace(req,creator),{code:'provisioning_pending'});
    assert.equal(writes,before+1);
  }
});

test('setup in progress cannot be taken over and a missing lookup never releases the claim',async t=>{
  const {db,user,req,creator,customerReq,change,action}=interruptedSetup(t);
  const status=()=>workspace.workspaceHome(creator).setupStatus;
  assert.equal(status(),'new');
  assert.equal(db.claimProvisioning(creator.id),true);
  assert.equal(status(),'pending');
  assert.equal(await action(),undefined);
  let reads=0;
  provider.lookupCreator=async()=>{reads++;return {ok:false,status:404,json:{}}};
  await assert.rejects(admin(req,user,change('lookup')),{code:'recovery_unavailable'});
  assert.equal(reads,0);
  db.markCreatorState(creator.id,'recovery_required');
  assert.equal(status(),'review');
  await assert.rejects(admin(req,user,change('lookup')),{code:'recovery_unconfirmed'});
  assert.equal(reads,1);
  assert.equal(status(),'review');
  assert.equal(await action(),'lookup');
  assert.equal(db.getCreator(creator.id).binding,undefined);
  await assert.rejects(admin(req,user,change('recover')),{code:'binding_required'});
  await assert.rejects(workspace.provisionWorkspace(customerReq,creator),{code:'provisioning_pending'});
});

test('a pause or administrator logout during lookup invalidates the pending metadata response',async t=>{
  const {db,user,req,creator,receipt,change,action}=interruptedSetup(t);
  db.markCreatorState(creator.id,'recovery_required');
  let reads=0;
  provider.lookupCreator=async()=>{
    if (++reads===1) db.updateOperator(user.id,0,{target:creator.id,paused:true});
    else db.deleteSession(req.headers.get('cookie').split('=')[1]);
    return {ok:true,json:receipt};
  };
  await assert.rejects(admin(req,user,change('lookup')),e=>[403,409].includes(e.status));
  assert.equal(await action(),undefined);
  assert.equal(db.getCreator(creator.id).binding,undefined);
  db.updateOperator(user.id,1,{target:creator.id,paused:false});
  await assert.rejects(admin(req,user,change('lookup')),{status:401});
  assert.equal(reads,2);
  assert.equal(db.getCreator(creator.id).binding,undefined);
});

test('removed hosted invitees cannot be looked up or recovered by a still-authorized administrator',async t=>{
  const {db,user,req,creator,receipt,change,action}=interruptedSetup(t);
  db.markCreatorState(creator.id,'recovery_required');
  assert.equal(await action(),'lookup');
  let reads=0;
  provider.lookupCreator=async()=>{reads++;process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS='["other"]';return {ok:true,json:receipt}};
  await assert.rejects(admin(req,user,change('lookup')),e=>[403,409].includes(e.status));
  assert.equal(db.getCreator(creator.id).binding,undefined);
  assert.equal(await action(),undefined);
  for (const verb of ['lookup','recover']) await assert.rejects(admin(req,user,change(verb)),e=>[403,409].includes(e.status));
  assert.equal(reads,1);
});

test("lost response requires exact verified lookup and explicit rotation with no duplicate workspace",async t=>{
  const {db,user,req,creator,customerReq,receipt,expires,change}=interruptedSetup(t);
  let creations=0, rotations=0;
  provider.provisionCreator=async({beforeCreate})=>{beforeCreate();creations++;return {ok:false,status:502,json:{}}};
  await assert.rejects(workspace.provisionWorkspace(customerReq,creator),e=>e.code==="workspace_setup_failed");
  await assert.rejects(workspace.provisionWorkspace(customerReq,creator),e=>e.code==="provisioning_pending");
  provider.lookupCreator=async(id,email)=>{
    assert.equal(id,creator.externalCreatorId); assert.equal(email,creator.email);
    return {ok:true,json:receipt};
  };
  await assert.rejects(admin(customerReq,creator,change("lookup")),e=>e.code==="operator_required");
  await assert.rejects(admin(req,user,change("recover")),e=>e.code==="binding_required");
  const found=await admin(req,user,change("lookup"));
  assert.equal(found.revision,1);
  assert.equal(found.members.find(m=>m.id===creator.id).recovery,"recover");
  assert.equal(db.getCreator(creator.id).key,undefined);
  provider.recoverCreatorKey=async(session)=>{
    rotations++; assert.equal(session.creatorBinding.keyId,50); assert.equal(session.creatorBinding.teamId,30);
    return {ok:true,json:{...receipt,replayed:false,api_key:{...receipt.api_key,key:"fixture-only-rotated",id:51,recovery_required:false}}};
  };
  const updated=await admin(req,user,change("recover",found.revision));
  assert.doesNotMatch(JSON.stringify(updated),/fixture-only-rotated|two@example.invalid/);
  assert.equal(db.getCreator(creator.id).key,"fixture-only-rotated");
  assert.equal(workspace.workspaceHome(creator).credential.expiresAt,expires);
  assert.equal(workspace.workspaceHome(creator).setupStatus,'ready');
  await assert.rejects(admin(req,user,change("recover")),e=>e.code==="recovery_unavailable");
  assert.equal(rotations,1);assert.equal(creations,1);
});

test('an unconfirmed key rotation requires a fresh lookup and a new operator confirmation',async t=>{
  const {db,user,req,creator,receipt,change,action}=interruptedSetup(t);
  db.markCreatorState(creator.id,'recovery_required');
  let keyId=50;
  provider.lookupCreator=async()=>({ok:true,json:{...receipt,api_key:{...receipt.api_key,id:keyId}}});
  const found=await admin(req,user,change('lookup'));
  const prior=change('recover',found.revision);
  const writes=[];
  provider.recoverCreatorKey=async session=>{
    writes.push(session.creatorBinding.keyId);
    keyId++;
    if (writes.length===1) return {ok:false,status:502,json:{}};
    return {ok:true,json:{...receipt,replayed:false,api_key:{...receipt.api_key,id:keyId,key:'fixture-recovered',recovery_required:false}}};
  };
  await assert.rejects(admin(req,user,prior),{code:'recovery_unconfirmed'});
  assert.equal(await action(),'lookup');
  await assert.rejects(admin(req,user,change('recover')),{status:409});
  assert.equal(db.getCreator(creator.id).key,undefined);
  const current=await admin(req,user,change('lookup'));
  assert.ok(current.revision>found.revision);
  await assert.rejects(admin(req,user,prior),{status:409});
  assert.deepEqual(writes,[50]);
  await admin(req,user,change('recover',current.revision));
  assert.deepEqual(writes,[50,51]);
  assert.equal(db.getCreator(creator.id).binding.keyId,52);
});

function expiredWorkspace() {
  const {db, user, req} = live();
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID = '89';
  process.env.OPEN_OVERSKILL_OIDC_ISSUER = user.issuer;
  provider.whiteLabelAccess = async()=>({ok:true,json:{version:1,team_id:89,status:'active',provisioning_enabled:true,entitled:true,plan:'ultra'}});
  provider.renewalSupported = async()=>true;
  const token=req.headers.get('cookie').split('=')[1];
  const prior=db.getCreator(user.id);
  const expiresAt=new Date(Date.now()-1000).toISOString();
  db.saveCreator(user.id,{key:prior.key,binding:{...prior.binding,expiresAt},provisioned:{team:{id:21},api_key:{id:3,expires_at:expiresAt}}});
  const issued={team:{id:21},creator:{id:1,external_creator_id:user.externalCreatorId},replayed:false,
    api_key:{id:4,scope:"read_write",key:"next-secret",recovery_required:false,expires_at:new Date(Date.now()+29*86400000).toISOString()}};
  return {db,user,req,token,issued};
}

test('a returning tab can detect expired client access separately from the active agency', async () => {
  const {db,user,req}=expiredWorkspace();
  const read=async suffix => (await homeRoute.GET(new Request(origin + '/api/workspace' + suffix, {headers:req.headers}))).json();
  assert.deepEqual(await read('?view=access'), {builderAccess:'active',limits:db.workspaceLimits(user.id),credentialExpired:true});
  const start=Date.now();
  const home=await read('');
  assert.equal(home.credential.expired,true);
  assert.ok(home.checkedAt >= start && home.checkedAt <= Date.now());
  assert.doesNotMatch(JSON.stringify(home),/secret-creator-key/);
});

test('renewal requires one fresh session-bound confirmation and preserves apps, balance and ownership',async()=>{
  const {db,user,req,token,issued}=expiredWorkspace();
  const app=readyApp(db,user);
  let calls=0;
  provider.renewExpiredKey=async(old,email)=>{calls++;assert.equal(old.keyId,3);assert.equal(email,user.email);return {ok:true,json:issued}};
  const renew=()=>workspace.renewWorkspace(req,user,{confirm:true});
  await assert.rejects(renew(),{code:'renewal_unavailable'});
  db.allowRenewal(token,3,Date.now()+60000);
  const other=request('open_overskill_customer='+db.createSession(user.id,Date.now()+60000));
  await assert.rejects(workspace.renewWorkspace(other,user,{confirm:true}),{code:'renewal_unavailable'});
  await assert.rejects(workspace.renewWorkspace(req,user,{confirm:true,keyId:1}),{code:'renewal_unavailable'});
  assert.equal(calls,0);
  assert.equal(workspace.workspaceHome(user,req).credential.verifiedForRenewal,true);
  const result=await renew();
  assert.deepEqual(result,{renewed:true,expiresAt:issued.api_key.expires_at});
  assert.equal(db.getCreator(user.id).binding.teamId,21);
  assert.equal(db.getCreator(user.id).binding.keyId,4);
  assert.equal(db.getApp(user.id,app.id).appId,app.appId);
  assert.equal((await workspace.workspaceCredits(user)).balance.credits,1000);
  assert.doesNotMatch(JSON.stringify(workspace.workspaceHome(user,req)),/next-secret|secret-creator-key/);
  assert.equal(db.renewalAllowed(token,user.id,3),false);
  await assert.rejects(renew(),{code:'renewal_unavailable'});
  assert.equal(calls,1);
});

test('stale verification, missing renewal capability and inactive operators refuse before issuance',async()=>{
  const {db,user,req,token}=expiredWorkspace();
  provider.renewExpiredKey=async()=>assert.fail('no POST expected');
  const renew=()=>workspace.renewWorkspace(req,user,{confirm:true});
  db.allowRenewal(token,3,Date.now()-1);
  await assert.rejects(renew(),{code:'renewal_unavailable'});
  db.allowRenewal(token,3,Date.now()+60000);
  provider.renewalSupported=async()=>false;
  await assert.rejects(renew(),{code:'renewal_not_enabled'});
  provider.renewalSupported=async()=>true;
  provider.whiteLabelAccess=async()=>({ok:true,json:{version:1,team_id:89,status:'approval_required',entitled:true,provisioning_enabled:false,plan:'ultra'}});
  await assert.rejects(renew(),{code:'operator_inactive'});
  db.deleteSession(token);
  assert.equal(db.renewalAllowed(token,user.id,3),false);
});

test('ambiguous, mismatched and overlong renewal receipts cannot change the binding or be replayed',async()=>{
  for(const change of [r=>{r.team.id=80},r=>{r.api_key.id=3},r=>{r.api_key.scope='full_access'},
    r=>{r.api_key.expires_at=null},r=>{r.api_key.expires_at=new Date(Date.now()+40*86400000).toISOString()},
    r=>{r.creator.external_creator_id='another'},r=>{throw new Error('lost response')}]) {
    const {db,user,req,token,issued}=expiredWorkspace();
    db.allowRenewal(token,3,Date.now()+60000);
    provider.renewExpiredKey=async()=>{change(issued);return {ok:true,json:issued}};
    await assert.rejects(workspace.renewWorkspace(req,user,{confirm:true}));
    await assert.rejects(workspace.renewWorkspace(req,user,{confirm:true}),{code:'renewal_unavailable'});
    assert.equal(db.getCreator(user.id).binding.keyId,3);
  }
});

test('operator can check an interrupted renewal only after consent and only for a current successor on the same workspace',async()=>{
  const {db,user,req,token,issued}=expiredWorkspace();
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT=user.subject;
  const change=action=>({action,target:user.id,revision:0});
  await assert.rejects(admin(req,user,change('lookup')),{code:'recovery_unavailable'});
  db.allowRenewal(token,3,Date.now()+60000);
  provider.renewExpiredKey=async()=>{throw new Error('interrupted')};
  await assert.rejects(workspace.renewWorkspace(req,user,{confirm:true}),/interrupted/);
  assert.equal((await admin(req,user)).members[0].recovery,'lookup');
  await assert.rejects(admin(req,user,change('recover')),{code:'recovery_unavailable'});
  const lookup={...issued,replayed:true,api_key:{...issued.api_key,key:null,recovery_required:true}};
  provider.lookupCreator=async()=>({ok:true,json:{...lookup,team:{id:76}}});
  await assert.rejects(admin(req,user,change('lookup')),{code:'invalid_creator_response'});
  provider.lookupCreator=async()=>({ok:true,json:{...lookup,api_key:{...lookup.api_key,id:3}}});
  await assert.rejects(admin(req,user,change('lookup')),{code:'binding_changed'});
  assert.equal(db.getCreator(user.id).binding.keyId,3);
  provider.lookupCreator=async()=>({ok:true,json:lookup});
  const found=await admin(req,user,change('lookup'));
  assert.equal(found.members[0].recovery,'recover');
  provider.recoverCreatorKey=async session=>{
    assert.equal(session.creatorBinding.keyId,4);
    return {ok:true,json:{...issued,api_key:{...issued.api_key,id:5,key:'recovered-secret'}}};
  };
  await admin(req,user,{...change('recover'),revision:found.revision});
  assert.equal(db.getCreator(user.id).binding.keyId,5);
  assert.equal(db.getCreator(user.id).binding.expiresAt,issued.api_key.expires_at);
  assert.equal(db.getCreator(user.id).renewalStarted,undefined);
});

test('a later confirmed attempt starts a new recovery window after an earlier outage',async()=>{
  const {db,user,req,token,issued}=expiredWorkspace();
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT=user.subject;
  const current=db.getCreator(user.id);
  const started=Date.now()-120000;
  const expired=new Date(started-1000).toISOString();
  db.saveCreator(user.id,{key:current.key,binding:{...current.binding,expiresAt:expired},
    provisioned:{...current.provisioned,api_key:{id:3,expires_at:expired}},renewalStarted:started});
  const consent=()=>{db.allowRenewal(token,3,Date.now()+60000);return workspace.renewWorkspace(req,user,{confirm:true})};
  provider.renewExpiredKey=async()=>({ok:false,status:403,json:{}});
  await assert.rejects(consent(),{code:'renewal_unconfirmed'});
  assert.equal(db.getCreator(user.id).renewalStarted,started);
  provider.renewExpiredKey=async()=>{throw new Error('interrupted')};
  await assert.rejects(consent(),/interrupted/);
  const expiry=new Date(Date.now()+30*86400000).toISOString();
  provider.lookupCreator=async()=>({ok:true,json:{...issued,replayed:true,api_key:{...issued.api_key,key:null,recovery_required:true,expires_at:expiry}}});
  const report=await admin(req,user,{action:'lookup',target:user.id,revision:0});
  assert.equal(report.members[0].recovery,'recover');
  assert.equal(db.getCreator(user.id).binding.expiresAt,expiry);
});

const quiz = {
  title: 'Service finder', headline: 'Choose a service', question: 'What do you need?', cta: 'Book a call',
  choices: [{label:'Design',result:'Try a design session.'},{label:'Launch',result:'Book a launch planning session.'}],
};
const publishQuiz = (revision, recipients = null, content = quiz) => ({action:'template', revision, recipients, content});
const params = ({id,version}, changes = {}) => ({id,version,business:'Fern & Co',color:'iris',destination:'https://book.example.com/fern',...changes});
const {copyQuizWording,parseQuizFile,serializeQuizFile,QuizValidationError,QUIZ_FILE_LIMIT} = require(path.join(out,'quiz-template.js'));
const quizFile = content => ({format:'open-overskill-quiz',version:1,content});
const quizBytes = value => new TextEncoder().encode(JSON.stringify(value));

function postQuizDraft({req,user},body,expected=user.id) {
  return quizDraftRoute.POST(new Request(origin+'/api/workspace/quiz-draft',{
    method:'POST',headers:{origin,cookie:req.headers.get('cookie'),'content-type':'application/json',
      ...(expected ? {'x-open-overskill-customer':expected} : {})},
    body:JSON.stringify(body),
  }));
}

function quizPersonalization(template) {
  return params(template,{question:'Which project should we start?',
    routes:[null,{cta:'Start a launch',destination:'https://funnel.example.com/launch'}]});
}

test('extending a quiz audience during checkout keeps the buyer’s saved links, order and first build independent',async t=>{
  const buyer=live(), {db,user,req}=buyer, receipt=packFixture();
  activeBuilder(t,user);
  const account=subject=>db.upsertIdentity({issuer:user.issuer,subject,emailVerified:true,name:subject});
  const owner=account('agency'), peer=account('peer');
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT=owner.subject;
  const login=person=>request('open_overskill_customer='+db.createSession(person.id,Date.now()+60000));
  const ownerReq=login(owner), peerReq=login(peer);
  db.saveCreator(peer.id,{key:'fixture-peer',binding:{id:2,keyId:4,externalId:peer.externalCreatorId,teamId:22},
    provisioned:{team:{id:22}}});
  const first=await admin(ownerReq,owner,publishQuiz(0,[user.id]));
  const [template]=await workspace.workspaceLibrary(req,user);
  assert.deepEqual(await workspace.workspaceLibrary(peerReq,peer),[]);
  const campaign=quizPersonalization(template);
  const {draft}=await (await postQuizDraft(buyer,{action:'save',revision:null,campaign})).json();
  const resume={action:'resume',revision:draft.revision};
  let orders=0, builds=0;
  provider.createCreatorPackPurchase=async session=>{
    orders++;
    assert.equal(session.id,user.id);
    return {ok:true,status:200,json:{purchase:receipt}};
  };
  provider.generate=async session=>{
    builds++;
    assert.equal(session.id,user.id);
    return {ok:true,status:202,json:{app_id:'quiz',job_id:'first'}};
  };
  const checkout=await purchaseRoute.POST(new Request(origin+'/api/workspace/purchases',{
    method:'POST',headers:receiptRequest(req,user).headers,
    body:JSON.stringify({packId:'starter',credits:1000,priceCents:1000,previousPurchaseId:null}),
  }));
  const {purchase}=await checkout.json();
  assert.equal(purchase.checkoutState,'open');
  const {id,version}=template;
  const extended=await admin(ownerReq,owner,{action:'extend_audience',revision:first.revision,id,version,recipients:[user.id,peer.id]});
  assert.equal(extended.revision,first.revision+1);
  assert.deepEqual(extended.templates,[{...template,recipients:[user.id,peer.id]}]);
  assert.doesNotMatch(JSON.stringify(extended),/Fern & Co|funnel\.example|book\.example/);
  assert.deepEqual(await workspace.workspaceLibrary(peerReq,peer),[template]);
  const other={req:peerReq,user:peer};
  assert.equal((await (await postQuizDraft(other,resume)).json()).code,'draft_changed');
  assert.equal(db.latestPurchase(peer.id),undefined);
  const theirs={...campaign,business:'Cedar',destination:'https://cedar.example.com/try',routes:[null,null]};
  const saved=await postQuizDraft(other,{action:'save',revision:null,campaign:theirs});
  assert.deepEqual((await saved.json()).draft.campaign,theirs);
  const returned={req:login(user),user};
  const reopened=restartStore(db);
  provider.getCreatorPackPurchase=async (session,order)=>{
    assert.equal(session.id,user.id);
    assert.equal(order,receipt.id);
    return {ok:true,status:200,json:{purchase:{...receipt,purchase_status:'completed',credits_granted:true,checkout_url:null}}};
  };
  const result=await purchaseRoute.GET(new Request(origin+'/api/workspace/purchases',{headers:receiptRequest(returned.req,user).headers}));
  const paid=(await result.json()).purchase;
  assert.equal(paid.id,purchase.id);
  assert.equal(paid.receiptId,receipt.id);
  assert.equal(paid.creditsGranted,true);
  assert.deepEqual(await (await postQuizDraft(returned,resume)).json(),{draft});
  assert.equal(builds,0);
  const started=await postBuild(returned,{requestId:crypto.randomUUID(),campaign,draftRevision:draft.revision});
  assert.equal(started.status,202);
  assert.deepEqual((await started.json()).app.campaign.routes,campaign.routes);
  assert.equal(orders,1);
  assert.equal(builds,1);
  assert.equal(reopened.quizDraft(user.id),null);
  assert.deepEqual(reopened.quizDraft(peer.id).campaign,theirs);
  assert.deepEqual(reopened.listApps(peer.id),[]);
});

test('extending a quiz audience requires a strict superset, current references and no new wording',async()=>{
  const owner=await demo('alice'), b=await demo('bob'), c=await demo('cara');
  const manage=body=>admin(owner.req,owner.user,body);
  const bob=b.user.id, cara=c.user.id;
  const initial=await manage(publishQuiz(0,[bob]));
  const {id,version}=initial.templates[0];
  const extend={action:'extend_audience',revision:initial.revision,id,version,recipients:[bob,cara]};
  await assert.rejects(admin(b.req,b.user,extend),{code:'operator_required'});
  await assert.rejects(manage({...extend,content:quiz}),{code:'invalid_campaign'});
  await assert.rejects(manage({...extend,version:version+1}),{code:'stale_template'});
  for(const recipients of [[bob],[cara],[cara,owner.user.id],[bob,bob],[bob,crypto.randomUUID()],[]]) {
    await assert.rejects(manage({...extend,recipients}),{code:'invalid_audience'});
  }
  assert.deepEqual((await manage()).templates,initial.templates);
  const added=await manage(extend);
  await assert.rejects(manage({...extend,recipients:null}),{code:'stale_settings'});
  for(const recipients of [[cara,bob],[bob],[bob,cara],[bob,cara,bob]]) {
    await assert.rejects(manage({...extend,revision:added.revision,recipients}),{code:'invalid_audience'});
  }
  const campaign=quizPersonalization(initial.templates[0]);
  const {draft}=await (await postQuizDraft(b,{action:'save',revision:null,campaign})).json();
  const resume=async()=>(await postQuizDraft(b,{action:'resume',revision:draft.revision})).json();
  const all=await manage({...extend,revision:added.revision,recipients:null});
  assert.deepEqual(all.templates,[{...initial.templates[0],recipients:null}]);
  assert.deepEqual(await resume(),{draft});
  for(const recipients of [null,[bob,cara]]) {
    await assert.rejects(manage({...extend,revision:all.revision,recipients}),{code:'invalid_audience'});
  }
  const next=await manage({...publishQuiz(all.revision,[bob]),id,version});
  assert.equal(next.templates[0].version,version+1);
  assert.equal((await resume()).code,'stale_template');
  await assert.rejects(manage({...extend,revision:next.revision}),{code:'stale_template'});
  const removed=await manage({action:'withdraw',revision:next.revision,id,version:version+1});
  await assert.rejects(manage({...extend,revision:removed.revision,version:version+1}),{code:'stale_template'});
  assert.equal((await resume()).code,'stale_template');
});

test('private quiz draft survives restart and fresh sign-in without sharing a client’s answers or reserving a build',async()=>{
  const owner=await demo('alice'), client=await demo('bob'), other=await demo('cara');
  await admin(owner.req,owner.user,publishQuiz(0,[client.user.id,other.user.id]));
  const [template]=await workspace.workspaceLibrary(client.req,client.user);
  const campaign=quizPersonalization(template);
  const db=persistence.getCustomerStore(), limits=db.workspaceLimits(client.user.id);
  const create={action:'save',revision:null,campaign};
  const saved=await postQuizDraft(client,create);
  assert.equal(saved.status,200);
  assert.equal(saved.headers.get('cache-control'),'no-store');
  const {draft}=await saved.json();
  assert.ok(workspace.validBuildRequestId(draft.revision));
  assert.deepEqual(draft,{revision:draft.revision,template,campaign});
  assert.doesNotMatch(JSON.stringify(draft),/recipients|demo-only/);
  const reopened=restartStore(db);
  const returned=await demo('bob');
  const resume={action:'resume',revision:draft.revision};
  assert.deepEqual(await (await postQuizDraft(returned,resume)).json(),{draft});
  for(const who of [other,owner]) {
    for(const action of ['resume','discard']) {
      const denied=await postQuizDraft(who,{...resume,action});
      assert.equal(denied.status,409);
      assert.equal((await denied.json()).code,'draft_changed');
    }
  }
  for(const expected of [null,other.user.id]) {
    const denied=await postQuizDraft(returned,resume,expected);
    assert.equal((await denied.json()).code,'customer_session_changed');
  }
  const report=await admin(owner.req,owner.user);
  const home=await (await homeRoute.GET(returned.req)).json();
  assert.deepEqual(home.quizDraft,{revision:draft.revision,templateId:template.id,title:template.title});
  assert.equal((await (await homeRoute.GET(other.req)).json()).quizDraft,undefined);
  assert.doesNotMatch(JSON.stringify([home,report]),/Fern & Co|Which project|funnel\.example|book\.example/);
  assert.deepEqual(reopened.workspaceLimits(returned.user.id),limits);
  assert.deepEqual(reopened.listApps(returned.user.id),[]);
  assert.deepEqual(reopened.quizDraft(returned.user.id),{revision:draft.revision,campaign});
});

test('quiz draft defers only a blank main link and still checks the visible template, answer links and build fields',async()=>{
  const owner=await demo('alice'), client=await demo('bob'), other=await demo('cara');
  const [template]=(await admin(owner.req,owner.user,publishQuiz(0,[client.user.id]))).templates;
  const campaign=quizPersonalization(template);
  const body={action:'save',revision:null,campaign};
  const db=persistence.getCustomerStore();
  assert.equal((await (await postQuizDraft(other,body)).json()).code,'stale_template');
  for(const invalid of [
    {...body,action:'generate'}, {...body,revision:undefined}, {...body,revision:1}, {...body,prompt:'private'},
    {...body,appId:'private'}, {...body,userId:other.user.id}, {...body,campaign:undefined},
    {action:'resume',revision:null}, {action:'discard',revision:null},
    ...['discard','resume'].map(action=>({...body,action,revision:crypto.randomUUID()})),
    ...[{question:undefined},{question:' '},{color:'unknown'},{headline:'private'}, {routes:[null,null,null]},
      {destination:undefined},{destination:null},{destination:' '},{destination:0},
      {destination:'',business:''},{destination:'',question:undefined},
      {destination:'',routes:[null,{cta:'Open',destination:''}]},
      {destination:'',routes:[null,{cta:'Open',destination:'https://example.org/?token=private'}]},
      {destination:'https://example.org/#private'}, {business:'Bearer private'},
      {question:db.getCreator(client.user.id).key}].map(patch=>({...body,campaign:{...campaign,...patch}})),
  ]) {
    const refused=await postQuizDraft(client,invalid);
    assert.equal(refused.status,400);
    assert.doesNotMatch(await refused.text(),/private|demo-only|funnel\.example/);
  }
  assert.equal(db.quizDraft(client.user.id),null);
});

test('a quiz waiting for the main link reopens only for its creator and hides that status after withdrawal',async()=>{
  const owner=await demo('alice'), bob=await demo('bob'), cara=await demo('cara');
  await admin(owner.req,owner.user,publishQuiz(0,[bob.user.id,cara.user.id]));
  const [template]=await workspace.workspaceLibrary(bob.req,bob.user);
  const campaign={...quizPersonalization(template),destination:''};
  const {draft}=await (await postQuizDraft(bob,{action:'save',revision:null,campaign})).json();
  assert.deepEqual(draft.campaign,campaign);
  restartStore(persistence.getCustomerStore());
  const returned=await demo('bob');
  const home=async who=>(await homeRoute.GET(who.req)).json();
  const revision=draft.revision, resume={action:'resume',revision};
  const summary={revision,templateId:template.id,title:template.title,needsDestination:true};
  assert.deepEqual((await home(returned)).quizDraft,summary);
  const library=await homeRoute.GET(new Request(origin+'/api/workspace?view=templates',{
    headers:{cookie:returned.cookie,'x-open-overskill-customer':returned.user.id},
  }));
  assert.deepEqual((await library.json()).quizDraft,summary);
  assert.equal((await home(cara)).quizDraft,undefined);
  assert.equal((await (await postQuizDraft(cara,resume)).json()).code,'draft_changed');
  assert.deepEqual(await (await postQuizDraft(returned,resume)).json(),{draft});
  await admin(owner.req,owner.user,{action:'withdraw',revision:1,id:template.id,version:template.version});
  assert.deepEqual((await home(returned)).quizDraft,{revision});
  assert.equal((await (await postQuizDraft(returned,resume)).json()).code,'stale_template');
});

test('refreshing the quiz library reads only shared templates and the current client’s saved reference',async()=>{
  const owner=await demo('alice'), bob=await demo('bob'), cara=await demo('cara');
  const manage=body=>admin(owner.req,owner.user,body);
  const read=(client,id=client.user.id)=>homeRoute.GET(new Request(origin+'/api/workspace?view=templates',{
    headers:{cookie:client.cookie,'x-open-overskill-customer':id},
  }));
  const db=persistence.getCustomerStore(), before=db.workspaceLimits(bob.user.id);
  assert.deepEqual((await (await read(bob)).json()).templates,[]);
  const [template]=(await manage(publishQuiz(0,[bob.user.id]))).templates;
  const campaign=quizPersonalization(template);
  const {draft}=await (await postQuizDraft(bob,{action:'save',revision:null,campaign})).json();
  const response=await read(bob);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const {recipients,...content}=template;
  assert.deepEqual(await response.json(),{templates:[content],limits:before,builderAccess:'active',
    quizDraft:{revision:draft.revision,templateId:template.id,title:template.title}});
  assert.equal((await read(cara,bob.user.id)).status,409);
  assert.deepEqual(await (await read(cara)).json(),{templates:[],limits:db.workspaceLimits(cara.user.id),builderAccess:'active'});
  await manage({action:'access',revision:1,target:bob.user.id,paused:true});
  const paused=await (await read(bob)).json();
  assert.deepEqual(paused.templates,[]);
  assert.ok(paused.limits.paused && !paused.quizDraft);
  await manage({action:'access',revision:2,target:bob.user.id,paused:false});
  await manage({action:'withdraw',revision:3,id:template.id,version:1});
  const withdrawn=await (await read(bob)).json();
  assert.deepEqual(withdrawn.templates,[]);
  assert.deepEqual(withdrawn.quizDraft,{revision:draft.revision});
  assert.deepEqual(db.quizDraft(bob.user.id),{revision:draft.revision,campaign});
  assert.deepEqual(db.workspaceLimits(bob.user.id),before);
});

test('quiz draft detects concurrent saves, pause and withdrawal, while allowing explicit discard after withdrawal',async()=>{
  const owner=await demo('alice'), client=await demo('bob');
  const manage=body=>admin(owner.req,owner.user,body);
  const [template]=(await manage(publishQuiz(0,[client.user.id]))).templates;
  const campaign=quizPersonalization(template);
  const post=async body=>(await postQuizDraft(client,body)).json();
  const create={action:'save',revision:null,campaign};
  const {draft:{revision}}=await post(create);
  assert.equal((await post(create)).code,'draft_changed');
  const attempts=await Promise.all(['First','Second'].map(business=>post({...create,revision,campaign:{...campaign,business}})));
  const winner=attempts.find(x=>x.draft)?.draft;
  assert.ok(winner && winner.revision!==revision);
  assert.equal(attempts.filter(x=>x.code==='draft_changed').length,1);
  for(const action of ['resume','discard']) assert.equal((await post({action,revision})).code,'draft_changed');
  const resume={action:'resume',revision:winner.revision};
  await manage({action:'access',revision:1,target:client.user.id,paused:true});
  assert.equal((await post(resume)).code,'creator_paused');
  assert.equal((await (await homeRoute.GET(client.req)).json()).quizDraft,undefined);
  await manage({action:'access',revision:2,target:client.user.id,paused:false});
  assert.deepEqual(await post(resume),{draft:winner});
  await manage({...publishQuiz(3),id:template.id,version:template.version});
  assert.equal((await post(resume)).code,'stale_template');
  await manage({action:'withdraw',revision:4,id:template.id,version:2});
  assert.equal((await post(resume)).code,'stale_template');
  assert.deepEqual((await (await homeRoute.GET(client.req)).json()).quizDraft,{revision:winner.revision});
  assert.equal((await post({...create,revision:winner.revision})).code,'stale_template');
  assert.deepEqual(await post({...resume,action:'discard'}),{draft:null});
  assert.equal((await post(resume)).code,'draft_changed');
});

function liveQuiz(t) {
  const client=live();
  activeBuilder(t,client.user);
  client.db.updateOperator(client.user.id,0,publishQuiz(0,[client.user.id]));
  return {...client,campaign:quizPersonalization(client.db.templates()[0])};
}

test('quiz draft review keeps the client’s main link and leaves reordered answers unassigned until an explicit save',async t=>{
  const client=liveQuiz(t), {db,user,campaign,req}=client;
  const post=async body=>(await postQuizDraft(client,body)).json();
  const {draft:{revision}}=await post({action:'save',revision:null,campaign});
  const limits=db.workspaceLimits(user.id);
  const usage=t.mock.method(provider,'getUsage'), credits=t.mock.method(provider,'getCreatorUsage');
  const save=t.mock.method(db,'changeQuizDraft');
  const submissions=[];
  provider.generate=async(session,body)=>{
    submissions.push(JSON.parse(body.prompt.split('\n').at(-1)));
    return {ok:true,status:202,json:{app_id:'updated-quiz',job_id:'first'}};
  };
  const update={...quiz,title:'Service match',question:'Which service interests you?',choices:quiz.choices.toReversed()};
  db.updateOperator(user.id,1,{...publishQuiz(1,[user.id],update),reference:{id:campaign.id,version:1}});
  for (const suffix of ['', '?view=templates']) {
    const response=await homeRoute.GET(new Request(req.url+suffix,{headers:req.headers}));
    const summary=await response.json();
    assert.deepEqual(summary.quizDraft,{revision,templateId:campaign.id,update:{title:update.title,version:2}});
    assert.doesNotMatch(JSON.stringify(summary),/Fern & Co|Which project|funnel\.example|book\.example|previousLinks/);
  }
  const review={action:'review_update',revision,version:2};
  const template={...update,id:campaign.id,version:2};
  const proposed=params(template,{question:update.question});
  const response=await postQuizDraft(client,review);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{draft:{revision,template,campaign:proposed,update:true,previousQuestion:campaign.question,previousLinks:[campaign.routes[1]]}});
  assert.equal(save.mock.callCount(),0);
  assert.equal(usage.mock.callCount()+credits.mock.callCount(),0);
  assert.equal((await post({action:'resume',revision})).code,'stale_template');
  assert.equal((await post({action:'save',revision,campaign})).code,'stale_template');
  assert.equal((await post({action:'save',revision,campaign:proposed})).code,'draft_changed');
  const build=async(campaign,draftRevision)=>(await postBuild(client,{requestId:crypto.randomUUID(),campaign,draftRevision})).json();
  assert.equal((await build(campaign,revision)).code,'stale_template');
  assert.equal((await build(proposed,revision)).code,'draft_changed');
  assert.deepEqual(db.quizDraft(user.id),{revision,campaign});
  assert.deepEqual(submissions,[]);

  const reads=usage.mock.callCount()+credits.mock.callCount();
  const edited={...proposed,question:'Which service should we book?',routes:[{cta:'Plan a launch',destination:'https://new.example.com/launch'},null]};
  const replace={action:'replace',revision,campaign:edited};
  const attempts=await Promise.all([post(replace),post(replace)]);
  const saved=attempts.find(result=>result.draft)?.draft;
  assert.equal(attempts.filter(result=>result.code==='draft_changed').length,1);
  assert.ok(saved && saved.revision!==revision);
  assert.deepEqual(saved,{revision:saved.revision,template,campaign:edited});
  assert.equal((await post(review)).code,'draft_changed');
  assert.equal((await post({...replace,revision:saved.revision})).code,'stale_template');
  assert.equal(usage.mock.callCount()+credits.mock.callCount(),reads);
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  assert.equal(db.latestPurchase(user.id),undefined);
  assert.deepEqual(db.listApps(user.id),[]);
  const reopened=restartStore(db);
  assert.deepEqual(await post({action:'resume',revision:saved.revision}),{draft:saved});
  const {app}=await build(edited,saved.revision);
  assert.deepEqual(app.campaign.routes,edited.routes);
  assert.equal(submissions.length,1);
  assert.deepEqual(submissions[0].choices,update.choices);
  assert.deepEqual(submissions[0].routes,edited.routes);
  assert.doesNotMatch(JSON.stringify(submissions),/funnel\.example|Which project/);
  assert.equal(reopened.quizDraft(user.id),null);
  assert.equal(reopened.workspaceLimits(user.id).builds,1);
});

test('a retained client alone can reuse their private question after another recipient is removed',async()=>{
  const owner=await demo('alice'), bob=await demo('bob'), cara=await demo('cara');
  const manage=body=>admin(owner.req,owner.user,body);
  const post=async(who,body)=>(await postQuizDraft(who,body)).json();
  const db=persistence.getCustomerStore(), limits=db.workspaceLimits(bob.user.id);
  const [template]=(await manage(publishQuiz(0,[bob.user.id,cara.user.id]))).templates;
  const save=(who,question)=>post(who,{action:'save',revision:null,campaign:params(template,{question,destination:''})});
  const {draft:original}=await save(bob,'Which Cedar class works best?');
  const {draft:peer}=await save(cara,'What does Northwind need?');
  const {id}=template, review={action:'review_update',revision:original.revision,version:2};
  const report=await manage({...publishQuiz(1,[bob.user.id]),id,version:1});
  const {draft}=await post(bob,review);
  assert.equal(draft.previousQuestion,original.campaign.question);
  assert.equal(draft.campaign.question,quiz.question);
  assert.ok(!Object.hasOwn(draft,'previousLinks'));
  assert.deepEqual(db.quizDraft(bob.user.id),{revision:original.revision,campaign:original.campaign});
  const removed=await post(cara,{...review,revision:peer.revision});
  assert.equal(removed.code,'stale_template');
  const foreign=await post(cara,review);
  assert.equal(foreign.code,'draft_changed');
  const summaries=await Promise.all([bob,cara].map(async who=>(await homeRoute.GET(who.req)).json()));
  assert.doesNotMatch(JSON.stringify([report,removed,foreign,...summaries]),/previousQuestion|Cedar class|Northwind need/);
  assert.doesNotMatch(JSON.stringify(draft),/Northwind need/);
  const campaign={...draft.campaign,question:draft.previousQuestion};
  const {draft:saved}=await post(bob,{action:'replace',revision:original.revision,campaign});
  assert.deepEqual(saved.campaign,{...original.campaign,version:2});
  assert.ok(!Object.hasOwn(saved,'previousQuestion'));
  const reopened=restartStore(db), returned=await demo('bob');
  assert.deepEqual(await post(returned,{action:'resume',revision:saved.revision}),{draft:saved});
  assert.deepEqual(reopened.workspaceLimits(bob.user.id),limits);
  assert.deepEqual(reopened.quizDraft(cara.user.id),{revision:peer.revision,campaign:peer.campaign});
  // If the next agency question already matches the client's save, omit the extra field.
  await manage({...publishQuiz(2,[bob.user.id],{...quiz,question:campaign.question}),id,version:2});
  const {draft:next}=await post(returned,{...review,revision:saved.revision,version:3});
  assert.equal(next.campaign.question,campaign.question);
  assert.ok(!Object.hasOwn(next,'previousQuestion'));
});

test('quiz draft replacement requires the latest shared version of the same quiz and preserves a blank main link',async()=>{
  const owner=await demo('alice'), client=await demo('bob'), peer=await demo('cara');
  const manage=body=>admin(owner.req,owner.user,body);
  const post=async(body,who=client)=>(await postQuizDraft(who,body)).json();
  const [template]=(await manage(publishQuiz(0))).templates;
  const {id}=template, campaign=params(template,{question:'Start here?',destination:''});
  const {draft:{revision}}=await post({action:'save',revision:null,campaign});
  const review={action:'review_update',revision,version:2};
  await manage({...publishQuiz(1),id,version:1});
  const {draft}=await post(review);
  assert.equal(draft.campaign.destination,'');
  assert.ok(!Object.hasOwn(draft,'previousLinks'));
  const replace={action:'replace',revision,campaign:draft.campaign};
  for(const body of [review,replace]) assert.equal((await post(body,peer)).code,'draft_changed');
  for(const body of [{...review,version:0},{...review,version:'2'},{...review,campaign},{...replace,revision:null},
    {...replace,campaign:{...draft.campaign,routes:[null]}},{...replace,campaign:{...draft.campaign,destination:'invalid'}}]) {
    assert.equal((await postQuizDraft(client,body)).status,400);
  }
  await manage({...publishQuiz(2),id,version:2});
  for(const body of [review,replace]) assert.equal((await post(body)).code,'stale_template');
  const {draft:latest}=await post({...review,version:3});
  const other=(await manage(publishQuiz(3,null,{...quiz,title:'Other quiz'}))).templates.find(t=>t.id!==id);
  assert.equal((await post({...replace,campaign:params(other,{question:other.question})})).code,'draft_changed');
  const {draft:saved}=await post({...replace,campaign:latest.campaign});
  assert.deepEqual((await (await homeRoute.GET(client.req)).json()).quizDraft,{revision:saved.revision,templateId:campaign.id,title:quiz.title,needsDestination:true});
  assert.equal((await postBuild(client,{campaign:saved.campaign,draftRevision:saved.revision,requestId:crypto.randomUUID()})).status,400);
  assert.deepEqual(await post({action:'resume',revision:saved.revision}),{draft:saved});
});

test('quiz draft update rechecks the plan, pause, reassignment and withdrawal before returning or replacing any private fields',async t=>{
  const client=liveQuiz(t), {db,user,campaign}=client;
  const peer=db.upsertIdentity({issuer:user.issuer,subject:'other',emailVerified:true,name:'Other'});
  const {draft:{revision}}=await (await postQuizDraft(client,{action:'save',revision:null,campaign})).json();
  const publish=(version,recipients)=>db.updateOperator(peer.id,db.operatorSettings().revision,
    {...publishQuiz(0,recipients),reference:{id:campaign.id,version}});
  publish(1,[user.id]);
  async function denied(version,code,summary) {
    assert.deepEqual((await (await homeRoute.GET(client.req)).json()).quizDraft,summary);
    for(const body of [{action:'review_update',revision,version},{action:'replace',revision,campaign:{...campaign,version}}]) {
      const response=await (await postQuizDraft(client,body)).json();
      assert.equal(response.code,code);
      assert.doesNotMatch(JSON.stringify(response),/Fern & Co|Which project|funnel\.example|book\.example/);
    }
    assert.deepEqual(db.quizDraft(user.id),{revision,campaign});
  }
  const access=provider.whiteLabelAccess;
  provider.whiteLabelAccess=async()=>({ok:true,json:{...(await access()).json,status:'approval_required',provisioning_enabled:false}});
  await denied(2,'operator_inactive');
  provider.whiteLabelAccess=access;
  db.updateOperator(peer.id,2,{target:user.id,paused:true});
  await denied(2,'creator_paused');
  db.updateOperator(peer.id,3,{target:user.id,paused:false});
  // The owner reassigns this quiz after the request checks, just before the write lock.
  const original=db.changeQuizDraft;
  const pending=t.mock.method(db,'changeQuizDraft',function(...args){
    publish(2,[peer.id]);
    return original.apply(this,args);
  });
  const replace={action:'replace',revision,campaign:{...campaign,version:2}};
  assert.equal((await (await postQuizDraft(client,replace)).json()).code,'stale_template');
  assert.equal(pending.mock.callCount(),1);
  pending.mock.restore();
  await denied(3,'stale_template',{revision});
  db.updateOperator(peer.id,5,{action:'withdraw',reference:{id:campaign.id,version:3}});
  await denied(3,'stale_template',{revision});
});

test('quiz draft updates stay closed on a restored agency copy, including a review opened before restore',async t=>{
  const {db,owner,buyer,calls}=supervisedAgency(t,true);
  const post=async body=>(await quizDraftRoute.POST(buyer.post('quiz-draft',body))).json();
  const publish=change=>db.updateOperator(owner.id,db.operatorSettings().revision,{...publishQuiz(0,[buyer.user.id]),...change});
  publish({});
  const campaign=quizPersonalization(db.templates()[0]);
  const {draft:{revision}}=await post({action:'save',revision:null,campaign});
  publish({reference:{id:campaign.id,version:1}});
  const review={action:'review_update',revision,version:2};
  const {draft}=await post(review);
  assert.ok(draft.update);
  assert.ok(db.claimOperation(owner.id,'supervised-restored-v1'));
  const restored=restartStore(db);
  assert.deepEqual((await (await homeRoute.GET(buyer.req)).json()).quizDraft,{revision});
  for (const body of [review,{action:'replace',revision,campaign:draft.campaign}]) assert.equal((await post(body)).code,'pilot_restored');
  assert.deepEqual(restored.quizDraft(buyer.user.id),{revision,campaign});
  assert.deepEqual(calls,{orders:[],builds:[],reads:[],published:0});
});

async function firstBuildWithSave(t,agency=true) {
  const pilot=supervisedAgency(t,agency);
  const {db,owner,buyer,allowBuild}=pilot;
  db.updateOperator(owner.id,db.operatorSettings().revision,publishQuiz(0,[buyer.user.id]));
  const campaign=quizPersonalization(db.templates()[0]);
  const saved=await quizDraftRoute.POST(buyer.post('quiz-draft',{action:'save',revision:null,campaign}));
  assert.equal(saved.status,200);
  const {draft:{revision}}=await saved.json();
  await allowBuild();
  return {...pilot,campaign,revision};
}

async function refuseChoice(response,status=409) {
  const result=await response.json();
  assert.equal(response.status,status);
  assert.equal(result.code,status===409?'draft_changed':'invalid_input');
}

for (const kind of ['prompt','fresh template','resumed quiz']) {
  test('first build choice retires only a resumed save for '+kind,async t=>{
    const {db,buyer,campaign,revision,build,limits,calls}=await firstBuildWithSave(t);
    const requestId=crypto.randomUUID(), resume=kind==='resumed quiz';
    const input=kind==='prompt'?{}:{prompt:undefined,campaign:resume?campaign:params(campaign,{business:'New studio'})};
    const submit=patch=>build(buyer,{requestId,...input,...patch});
    const reserve=t.mock.method(db,'reserveBuild'), generate=t.mock.method(provider,'generate');
    await refuseChoice(await submit({}));
    await refuseChoice(await submit({setAsideDraftRevision:crypto.randomUUID()}));
    if (resume) {
      for (const value of [null,17,'not-a-revision']) await refuseChoice(await submit({setAsideDraftRevision:value}),400);
      await refuseChoice(await submit({draftRevision:revision,setAsideDraftRevision:revision}),400);
      await refuseChoice(await submit({appId:'other',expectedJobId:'job',setAsideDraftRevision:revision}),400);
      await refuseChoice(await submit({expectedJobId:'job',setAsideDraftRevision:revision}),400);
    }
    assert.equal(reserve.mock.callCount(),0);
    assert.deepEqual(db.quizDraft(buyer.user.id),{revision,campaign});
    assert.equal((await limits()).supervised.build,'one');
    assert.equal(calls.builds.length,0);
    const accepted=await submit(resume?{draftRevision:revision}:{setAsideDraftRevision:revision});
    assert.equal(accepted.status,202);
    const {app}=await accepted.json();
    assert.equal(app.campaign?.business,input.campaign?.business);
    assert.deepEqual(app.campaign?.routes,input.campaign?.routes);
    assert.equal(calls.builds.length,1);
    const sent=generate.mock.calls[0].arguments[1];
    assert.ok(!JSON.stringify([app,sent,db.getApp(buyer.user.id,app.id)]).includes(revision));
    assert.equal(sent.prompt.includes(campaign.routes[1].destination),resume);
    assert.equal((await limits()).supervised.build,'used');
    assert.deepEqual(restartStore(db).quizDraft(buyer.user.id),resume?null:{revision,campaign});
  });
}

for (const change of ['created','updated','discarded']) {
  test('first build choice survives a quiz '+change+' during the balance read',async t=>{
    const {db,buyer,revision,campaign,build,limits,calls}=await firstBuildWithSave(t,change!=='discarded');
    const id=buyer.user.id, requestId=crypto.randomUUID(), usage=provider.getUsage;
    // Another tab saves or discards after the first check but before reservation.
    const original=change==='created'?null:revision;
    if (!original) db.changeQuizDraft(id,revision,null);
    let current;
    t.mock.method(provider,'getUsage',async session=>{
      current=db.changeQuizDraft(id,original,change==='discarded'?null:{...campaign,business:'New studio'});
      return usage(session);
    },{times:1});
    const submit=seen=>build(buyer,{requestId,setAsideDraftRevision:seen??undefined});
    const before=await limits();
    await refuseChoice(await submit(original));
    assert.deepEqual(db.quizDraft(id),current);
    assert.deepEqual(await limits(),before);
    assert.equal(calls.builds.length,0);
    assert.deepEqual(db.listApps(id),[]);
    if (change==='discarded') await refuseChoice(await submit(revision));
    assert.equal((await submit(current?.revision)).status,202);
    assert.equal(calls.builds.length,1);
    assert.deepEqual(db.quizDraft(id),current);
  });
}

test('first build choice leaves ordinary builds independent of a saved quiz',async t=>{
  const client=liveQuiz(t), {db,user,campaign}=client;
  const {draft:{revision}}=await (await postQuizDraft(client,{action:'save',revision:null,campaign})).json();
  const input={prompt:'New project',requestId:crypto.randomUUID()};
  provider.generate=t.mock.fn(async()=>({ok:true,status:202,json:{app_id:'ordinary',job_id:'first'}}));
  await refuseChoice(await postBuild(client,{...input,setAsideDraftRevision:revision}),400);
  assert.equal((await postBuild(client,input)).status,202);
  assert.equal(provider.generate.mock.callCount(),1);
  assert.deepEqual(db.quizDraft(user.id),{revision,campaign});
});

test('a missing main link never spends credits, even with custom routes, and can be completed on return',async t=>{
  const client=liveQuiz(t), {db,user,campaign}=client;
  const limits=db.workspaceLimits(user.id);
  const incomplete={...campaign,destination:'',routes:[{cta:'Book',destination:'https://book.example.org/time'},campaign.routes[1]]};
  let writes=0;
  const usage=t.mock.method(provider,'getUsage');
  provider.generate=async()=>{writes++;return {ok:true,status:202,json:{app_id:'quiz',job_id:'first'}};};
  const {draft}=await (await postQuizDraft(client,{action:'save',revision:null,campaign:incomplete})).json();
  const {revision}=draft;
  const submit=body=>postBuild(client,{requestId:crypto.randomUUID(),campaign:incomplete,...body});
  for(const body of [{},{draftRevision:revision}]) assert.equal((await submit(body)).status,400);
  assert.deepEqual(await (await postQuizDraft(client,{action:'resume',revision})).json(),{draft});
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  assert.equal(usage.mock.callCount(),0);
  assert.equal(writes,0);
  const complete={...incomplete,destination:campaign.destination};
  const {draft:updated}=await (await postQuizDraft(client,{action:'save',revision,campaign:complete})).json();
  assert.notEqual(updated.revision,revision);
  const home=await (await homeRoute.GET(client.req)).json();
  assert.deepEqual(home.quizDraft,{revision:updated.revision,templateId:draft.template.id,title:draft.template.title});
  const result=await submit({campaign:complete,draftRevision:updated.revision});
  assert.equal(result.status,202);
  const {app}=await result.json();
  assert.equal(app.campaign.destination,campaign.destination);
  assert.deepEqual(app.campaign.routes,incomplete.routes);
  assert.equal(db.quizDraft(user.id),null);
  assert.equal((await submit({appId:app.id,expectedJobId:app.jobId})).status,400);
  assert.equal(writes,1);
  assert.equal(db.workspaceLimits(user.id).builds,1);
});

test('zero-credit quiz draft never requests usage or generation until submission, and only a confirmed first build consumes it',async t=>{
  const client=liveQuiz(t), {db,user,campaign}=client;
  const limits=db.workspaceLimits(user.id);
  let reads=0, writes=0, balance=0;
  provider.getUsage=async()=>{reads++;return {ok:true,status:200,json:{team_id:21,credits:{balance}}};};
  const {draft}=await (await postQuizDraft(client,{action:'save',revision:null,campaign})).json();
  const draftRevision=draft.revision;
  const submit=patch=>postBuild(client,{requestId:crypto.randomUUID(),campaign,draftRevision,...patch});
  const resume=()=>postQuizDraft(client,{action:'resume',revision:draftRevision});
  assert.deepEqual(await (await resume()).json(),{draft});
  for(const patch of [{draftRevision:null},{draftRevision:'bad'},{appId:'existing'},{expectedJobId:'old'},{campaign:undefined,prompt:'plain'}]) {
    assert.equal((await submit(patch)).status,400);
  }
  assert.equal(reads,0);
  assert.equal((await (await submit()).json()).code,'credits_required');
  assert.equal(reads,1);
  balance=500;
  provider.generate=async()=>{writes++;return {ok:false,status:402,json:{}};};
  assert.equal((await (await submit()).json()).code,'build_rejected');
  assert.deepEqual(await (await resume()).json(),{draft});
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  assert.equal((await (await submit({draftRevision:crypto.randomUUID()})).json()).code,'draft_changed');
  assert.equal(writes,1);
  provider.generate=async(session,body)=>{
    writes++;
    assert.equal(session.id,user.id);
    assert.ok(!JSON.stringify(body).includes(draftRevision));
    return {ok:true,status:202,json:{app_id:'quiz',job_id:'first'}};
  };
  const started=await submit();
  assert.equal(started.status,202);
  const {app}=await started.json();
  assert.equal(app.campaign.question,campaign.question);
  assert.deepEqual(app.campaign.routes,campaign.routes);
  assert.equal(app.draftRevision,undefined);
  assert.equal(db.quizDraft(user.id),null);
  assert.equal((await (await submit()).json()).code,'draft_changed');
  assert.equal(writes,2);
  assert.equal(db.workspaceLimits(user.id).builds,1);
});

test('quiz draft cannot be resumed after the session ends during access verification',async t=>{
  const client=liveQuiz(t);
  const {draft}=await (await postQuizDraft(client,{action:'save',revision:null,campaign:client.campaign})).json();
  await expectRevocationDuring(client,'whiteLabelAccess',()=>postQuizDraft(client,{action:'resume',revision:draft.revision}));
});

for (const newer of [false,true]) test('quiz draft after a lost build response retires only the accepted revision, newer save: '+newer,async t=>{
  const client=liveQuiz(t), {user,req,db,campaign}=client;
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS='1';
  const save=async(revision,content)=>(await (await postQuizDraft(client,{action:'save',revision,campaign:content})).json()).draft;
  const {revision}=await save(null,campaign);
  const requestId=crypto.randomUUID();
  let writes=0, key;
  provider.generate=async(_session,_body,ref)=>{writes++; key=ref; return {ok:false,status:504,json:{}};};
  const response=await postBuild(client,{requestId,campaign,draftRevision:revision});
  assert.equal((await response.json()).code,'submission_unconfirmed');
  const reopened=restartStore(db);
  const pending=reopened.appForBuildRequest(user.id,requestId);
  assert.equal(pending.draftRevision,revision);
  assert.equal(reopened.quizDraft(user.id).revision,revision);
  assert.ok(!JSON.stringify(workspace.publicWorkspaceApp(pending)).includes(revision));
  const updated=newer ? await save(revision,{...campaign,business:'Other tab'}) : null;
  provider.getOperationReceipt=async()=>operationReceipt('build',key,pending.receipt.payloadSha256);
  const result=await workspace.reconcileWorkspaceApp(receiptRequest(req,user),user,pending.id);
  assert.equal(result.state,'accepted');
  assert.equal(result.app.campaign.business,campaign.business);
  assert.equal(reopened.getApp(user.id,pending.id).draftRevision,undefined);
  assert.deepEqual(reopened.quizDraft(user.id),newer ? {revision:updated.revision,campaign:updated.campaign} : null);
  assert.equal(writes,1);
});

test('quiz names remain distinct on create and rename, and a conflict leaves the prior version intact', async () => {
  const a = await demo('alice');
  const publish = body => admin(a.req,a.user,body);
  const first = (await publish(publishQuiz(0))).templates[0];
  const duplicate = {code:'duplicate_template_name',status:400};
  const same = {...quiz,title:'  SERVICE   Finder '};
  await assert.rejects(publish(publishQuiz(1,null,same)),duplicate);
  const second = (await publish(publishQuiz(1,null,{...quiz,title:'New offer'}))).templates[0];
  await assert.rejects(publish({...publishQuiz(2,null,same),id:second.id,version:1}),duplicate);
  const next = await publish({...publishQuiz(2,null,same),id:first.id,version:1});
  assert.equal(next.templates.find(t=>t.id===first.id).version,2);
  assert.deepEqual(next.templates.find(t=>t.id===second.id),second);
});

test('portable quiz copies only public plain text with a fixed format version and no references', () => {
  const source = {
    ...quiz, title:'  Café design ✨  ', question:'Pick "one": how can we help?',
    id:'private-source', version:42, recipients:['private-recipient'], color:'iris',
    destination:'https://private.example.com/', business:'private-business', key:'private-key',
    toJSON:()=>({private:'private-field'}),
    choices:quiz.choices.map(choice=>({...choice,author:'private-author',toJSON:()=>({private:'private-choice'})})),
  };
  const copy = {...quiz,title:'Café design ✨',question:source.question};
  const file = serializeQuizFile(source);
  const draft = copyQuizWording(source);
  assert.deepEqual(draft,copy);
  draft.choices[0].label='New wording';
  assert.equal(source.choices[0].label,quiz.choices[0].label);
  assert.deepEqual(JSON.parse(file),quizFile(copy));
  assert.doesNotMatch(file,/private|destination|recipients|business|color|https:/);
  const content = parseQuizFile(Buffer.from(file));
  assert.deepEqual(content,copy);
  content.choices[0].result='Changed independently';
  assert.equal(source.choices[0].result,quiz.choices[0].result);
  assert.equal(serializeQuizFile(source),file);
});

test("offline v1 stays byte-compatible with both published quiz downloads", () => {
  // A new layout needs a new version and a reader for the original files.
  // Both hashes are from actual downloads, independent of the reader.
  const {renderOfflineQuizV1, readOfflineQuizV1, appointmentQuiz, funnelQuiz} = require(path.join(out, 'quiz-starters.js'));
  for (const [client,template,sha256] of [
    ["Northwind Design",appointmentQuiz,"e67743886be83cbb80a3874ce184e04a0507688269ddc00588c7a8238e1fff78"],
    ["Cedar Fitness",funnelQuiz,"8c56a1675f90f95c961e87c1b17f41b47a285e6718885528ca56425b1f0cccad"],
  ]) {
    const bytes = Buffer.from(renderOfflineQuizV1(template, "Funnel Studio", client));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),sha256);
    assert.deepEqual(readOfflineQuizV1(bytes),template);
  }
});

test("quiz import restores both playable examples and carries only the wording", () => {
  const {renderOfflineQuizV1, readOfflineQuizV1, appointmentQuiz, funnelQuiz} = require(path.join(out, 'quiz-starters.js'));
  for (const [client,template] of [["Northwind Design",appointmentQuiz],["Cedar Fitness",funnelQuiz]]) {
    const source = {...template,headline:'How is café "A & B" doing? 🌱',cta:"Let’s try 'this' &amp; that"};
    const html = renderOfflineQuizV1(source,'J & J <Sample> · Studio',client);
    const bytes = Buffer.from(html);
    assert.ok(bytes.byteLength < QUIZ_FILE_LIMIT);
    assert.deepEqual(readOfflineQuizV1(bytes),source);
    assert.throws(()=>parseQuizFile(bytes),QuizValidationError, "The JSON format reader must stay strict");
  }
});

test("quiz import rejects modified, missing and unrelated documents before opening a draft", () => {
  const {renderOfflineQuizV1, readOfflineQuizV1, appointmentQuiz} = require(path.join(out, 'quiz-starters.js'));
  const html = renderOfflineQuizV1(appointmentQuiz,"Test agency","Northwind Design");
  for (const bytes of [
    Buffer.alloc(0), Buffer.alloc(QUIZ_FILE_LIMIT+1), Buffer.of(255), Buffer.from("<html>other document</html>"),
    Buffer.from(html + 'private-extra-text'), Buffer.from(html.slice(0,-20)),
    Buffer.from(html.replace("Check appointment times","private-other-label")),
    Buffer.from(html.replace(appointmentQuiz.headline,"hello@example.com")),
    Buffer.from(html.replace("Offline sample","private-remark")),
    Buffer.from(html.replace("Powered by Overskill","private-remark")),
  ]) {
    assert.throws(()=>readOfflineQuizV1(bytes),e=>e instanceof QuizValidationError &&
      e.message.includes("Download offline quiz") && !e.message.includes("private"));
  }
});

test('portable quiz requires one exact UTF-8 versioned document, rejects duplicate keys and never echoes a bad file', () => {
  const file = quizFile({...quiz,headline:'Café résumé'});
  const bytes = quizBytes(file);
  assert.equal(QUIZ_FILE_LIMIT,16_384);
  const full = Buffer.concat([bytes,Buffer.alloc(QUIZ_FILE_LIMIT - bytes.length,32)]);
  assert.deepEqual(parseQuizFile(full),file.content);
  const rejected = (value, pattern) => assert.throws(()=>parseQuizFile(value), error=>{
    assert.ok(error instanceof QuizValidationError);
    assert.doesNotMatch(error.message,/private|Café|résumé/);
    assert.match(error.message,pattern);
    return true;
  });
  rejected(new Uint8Array(), /16 KB/);
  rejected(Buffer.concat([full,Buffer.of(32)]), /16 KB/);
  rejected(Buffer.from('{"private":"private-key"} trailing-private'), /UTF-8/);
  const malformed = Buffer.from(bytes);
  malformed[malformed.indexOf('é')]=0xff;
  rejected(malformed, /UTF-8/);
  for (const value of [null, [], 'private', {}, file.content, {...file,format:'private'}, {...file,version:2},
    {...file,version:'1'}, {...file,version:null}, {...file,content:null}, {...file,recipients:['private']},
    {...file,['__proto__']:{private:true}}, {...file,constructor:{private:true}}]) {
    rejected(quizBytes(value), /fields|version/);
  }
  const json = JSON.stringify(file);
  for (const [key,alias] of [['version','version'],['title','t\\u0069tle'],['result','result']]) {
    rejected(Buffer.from(json.replace('"'+key+'":','"'+alias+'":"private","'+key+'":')), /duplicate/);
  }
});

test('portable quiz and publication enforce the same fields, text limits, plain text and distinct answers', () => {
  const {templateChange} = require(path.join(out,'campaigns.js'));
  const max = {title:'t'.repeat(56), headline:'h'.repeat(92), question:'q'.repeat(130), cta:'b'.repeat(42),
    choices:Array.from({length:5},(_,index)=>({label:String(index).repeat(50),result:'日'.repeat(200)}))};
  const file = serializeQuizFile({...max,id:'local',version:7});
  assert.ok(Buffer.byteLength(file)<QUIZ_FILE_LIMIT);
  assert.deepEqual(parseQuizFile(Buffer.from(file)),max);
  assert.deepEqual(templateChange(publishQuiz(0,null,max)).content,max);
  const otherChoice = choice => ({...quiz,choices:[quiz.choices[0],choice]});
  const invalid = [
    ...['id','version','recipients','business','destination','script','instructions','auth','token','source']
      .map(key=>({...quiz,[key]:'private'})),
    ...['title','headline','question','cta'].flatMap(key=>[
      {...quiz,[key]:undefined}, {...quiz,[key]:max[key]+'x'}, {...quiz,[key]:'  '}, {...quiz,[key]:123}
    ]),
    {...quiz,choices:[quiz.choices[0]]}, {...quiz,choices:[...max.choices,quiz.choices[0]]},
    otherChoice(null), otherChoice({label:'Only a label'}), otherChoice({label:' DESIGN ',result:'Repeated'}),
    otherChoice({label:'x'.repeat(51),result:'ok'}), otherChoice({label:'ok',result:'x'.repeat(201)}),
    otherChoice({...quiz.choices[1],destination:'private'}), otherChoice({...quiz.choices[1],result:'<b>private</b>'}),
  ];
  for (const text of ['\nprivate','private\t','pri\u0000vate','private\u202e','\ud800','private\u200b','private@example.org',
    'https://example.org/private','private.example.org','//example.org/private','javascript:alert(1)','data:text/html,private',
    '<script>private</script>','{{private}}','Bearer private','sk-proj-'+'x'.repeat(20),'api_key=private']) {
    invalid.push({...quiz,question:text});
    assert.throws(()=>serializeQuizFile({...quiz,question:text,id:'local',version:1}),QuizValidationError);
  }
  for (const content of invalid) {
    assert.throws(()=>parseQuizFile(quizBytes(quizFile(content))), error=>{
      assert.ok(error instanceof QuizValidationError);
      assert.doesNotMatch(error.message,/private|example\.org/);
      return true;
    });
    assert.throws(()=>templateChange(publishQuiz(0,null,content)), {status:400});
  }
});

test('portable quiz requires separate operator publication and a new audience, unaffected by source withdrawal', async () => {
  const owner = await demo('alice'), first = await demo('bob'), second = await demo('cara');
  const save = body => admin(owner.req,owner.user,body);
  const library = person => workspace.workspaceLibrary(person.req,person.user);
  const original = (await save(publishQuiz(0,[first.user.id]))).templates[0];
  const content = parseQuizFile(Buffer.from(serializeQuizFile(original)));
  assert.deepEqual(await library(second),[]);
  await assert.rejects(admin(second.req,second.user,publishQuiz(1,[second.user.id],content)),{code:'operator_required'});
  await assert.rejects(save(publishQuiz(0,[second.user.id],content)),{code:'stale_settings'});
  await assert.rejects(save(publishQuiz(1,[second.user.id],content)),{code:'duplicate_template_name'});
  const report = await save(publishQuiz(1,[second.user.id],{...content,title:"Copy of "+content.title}));
  assert.equal(report.templates.length,2);
  const imported = (await library(second))[0];
  assert.notEqual(imported.id,original.id);
  assert.equal(imported.title,"Copy of "+original.title);
  assert.equal(imported.version,1);
  assert.deepEqual((await library(first)).map(t=>t.id),[original.id]);
  await save({action:'withdraw',revision:2,id:original.id,version:original.version});
  assert.deepEqual(await library(first),[]);
  assert.deepEqual(await library(second),[imported]);
});

test('campaign history shows the request and destination from each turn without rewriting ordinary chat', () => {
  const {db,user}=live();
  const {buildBrief}=require(path.join(out,'campaigns.js'));
  const original={...quiz,...params({id:'450102c6-8329-42d3-9cc7-e33ee02aecad',version:2})};
  const changed={...original,business:'Fern Studio',question:'Which event?',color:'peach',destination:'https://funnel.example.com/events'};
  const first=buildBrief(original,false);
  const edit=buildBrief(changed,true);
  const raw=[first,edit,'Change the calendar',first+' and add a link',edit.replace('Book a call','Change the copy'),
    first.split('\n')[0]+'\n{bad',edit.replace(changed.destination,'https://example.com/?token=private'),
    first.replace('["#bea9ff","#6140b3"]','["#000000","#000000"]'),first];
  const messages=raw.map((content,id)=>({content,role:id===raw.length-1?'assistant':'user',id,status:'completed',flow:[]}));
  const app=readyApp(db,user,{campaign:changed,messages});
  const shown=workspace.publicWorkspaceApp(app).messages.map(m=>m.content);
  assert.equal(shown[0],'Create “Service finder” for Fern & Co.\nUse the iris accent. Ask “What do you need?”\nBook a call → https://book.example.com/fern');
  assert.equal(shown[1],'Update “Service finder” for Fern Studio.\nUse the peach accent. Ask “Which event?”\nBook a call → https://funnel.example.com/events');
  assert.deepEqual(shown.slice(2),raw.slice(2));
  assert.deepEqual(app.messages.map(m=>m.content),raw);
  assert.deepEqual(db.getApp(user.id,app.id).messages.map(m=>m.content),raw);
  assert.deepEqual(workspace.publicWorkspaceApp({...app,campaign:undefined}).messages.map(m=>m.content),raw);
  assert.deepEqual(workspace.workspaceHome(user).apps[0].messages.map(m=>m.content),shown);
});

test('operator controls who can see and use a campaign and retains independent, durable client copies', async () => {
  const a = await demo('alice'), b = await demo('bob'), c = await demo('cara');
  const owner = body => admin(a.req,a.user,body);
  const library = person => workspace.workspaceLibrary(person.req,person.user);
  const start = (person, campaign, appId, expectedJobId) => workspace.generateWorkspaceApp(person.req,person.user,{campaign,appId,...(expectedJobId && {expectedJobId})});
  await assert.rejects(admin(b.req,b.user,publishQuiz(0)),{code:'operator_required'});
  await assert.rejects(admin(a.req,c.user,publishQuiz(0)),{code:'customer_session_changed'});
  const first = (await owner(publishQuiz(0,[b.user.id]))).templates[0];
  assert.equal(first.version,1);
  assert.deepEqual(await library(c),[]);
  const shared = await library(b);
  assert.equal(shared[0].id,first.id);
  assert.ok(!('recipients' in shared[0]));
  await assert.rejects(start(c,params(first)),{code:'stale_template'});
  await assert.rejects(owner(publishQuiz(0)),{code:'stale_settings'});
  await assert.rejects(owner({...publishQuiz(1),id:first.id,version:99}),{code:'stale_template'});
  await owner({action:'access',revision:1,target:b.user.id,paused:true});
  assert.deepEqual(await library(b),[]);
  await assert.rejects(start(b,params(first)),{code:'creator_paused'});
  await owner({action:'access',revision:2,target:b.user.id,paused:false});
  const second = (await owner({...publishQuiz(3),id:first.id,version:1})).templates[0];
  assert.equal(second.version,2);
  await assert.rejects(start(b,params(first)),{code:'stale_template'});
  const fern = await start(b,params(second, {question:'What should we design?'}));
  const sky = await start(c,params(second, {business:'Sky',destination:'https://sky.example.com'}));
  await complete(b.user,fern.id); await complete(c.user,sky.id);
  const report = await owner({action:'withdraw',revision:4,id:first.id,version:2});
  assert.deepEqual(report.templates,[]);
  assert.doesNotMatch(JSON.stringify(report),/Fern|sky.example|book.example/);
  await assert.rejects(start(c,params(second)),{code:'stale_template'});
  await assert.rejects(start(c,params(second),fern.id),{code:'app_not_found'});
  await assert.rejects(start(b,params(first),fern.id,fern.jobId),{code:'stale_template'});
  await assert.rejects(start(b,params(second),fern.id),{code:'stale_campaign'});
  const changed = await start(b,params(second,{color:'peach',destination:'https://new.example.com'}),fern.id,fern.jobId);
  assert.equal(changed.campaign.question,'What should we design?');
  assert.equal(changed.campaign.color,'peach');
  await complete(b.user,fern.id);
  await assert.rejects(start(b,params(second),fern.id,fern.jobId),{code:'stale_campaign'});
  assert.equal((await owner()).members.find(m=>m.id===b.user.id).builds,2);
  assert.equal(persistence.getCustomerStore().getApp(b.user.id,fern.id).campaign.destination,'https://new.example.com');
  const edit = await workspace.generateWorkspaceApp(b.req,b.user,{appId:fern.id, expectedJobId:changed.jobId,prompt:'Edit only the layout'});
  assert.deepEqual(edit.campaign,changed.campaign);
  await complete(b.user,fern.id);
  const html = workspace.demoPreview(b.user,fern.id);
  assert.match(html,/Fern &amp; Co/);
  assert.doesNotMatch(html,/<a\s|<script|<form\b|sky.example/i);
  const reopened = new persistence.CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR, 'demo');
  assert.deepEqual(reopened.templates(),[]);
  assert.equal(reopened.getApp(c.user.id,sky.id).campaign.question,quiz.question);
  assert.equal(reopened.getApp(b.user.id,fern.id).campaign.color,'peach');
  assert.equal(reopened.getApp(c.user.id,fern.id),undefined);
  reopened.close();
});

test('template and personalization inputs refuse credentials, hidden fields and ambiguous destinations',async()=>{
  const a=await demo('alice'), b=await demo('bob');
  const save = data => admin(a.req,a.user,data);
  const bad = {status:400};
  for(const content of [
    {...quiz,code:'arbitrary'}, {...quiz,headline:'<b>HTML</b>'}, {...quiz,question:'person@example.com'},
    {...quiz,title:'sk-proj-'+'x'.repeat(25)}, {...quiz,title:'sk-ant-'+'y'.repeat(18)},
    {...quiz,title:'https://example.com'}, {...quiz,cta:'Use\nthis'}, {...quiz,choices:[quiz.choices[0]]},
    {...quiz,choices:[...quiz.choices,{label:'design',result:'Duplicate'}]},
    {...quiz,choices:[...quiz.choices,{label:'Test',result:'ok',token:'hidden'}]},
  ]) await assert.rejects(save(publishQuiz(0,null,content)),bad);
  for(const audience of [[], ['unknown'],[a.user.id,a.user.id],['00000000-0000-0000-0000-000000000000']]) {
    await assert.rejects(save(publishQuiz(0,audience)),bad);
  }
  const tpl=(await save(publishQuiz(0))).templates[0];
  const create = input => workspace.generateWorkspaceApp(b.req,b.user,input);
  const campaign=params(tpl);
  for(const destination of ['http://example.com','https://user:pass@example.com','https://localhost','https://127.0.0.1',
    'https://a.local','https://a.com?a=b','https://a.com#ref','https://a.com:443','https://a.com/%23','https://a.com/../secret',
    'https://example.com/sk-proj-'+'x'.repeat(20)]) {
    await assert.rejects(create({campaign:{...campaign,destination}}),bad);
  }
  for(const overrides of [{business:'<script>'},{color:'constructor'},{version:0},{choices:quiz.choices},{recipients:[]},{title:'For sale'},{payerTeamId:3}]) {
    await assert.rejects(create({campaign:{...campaign,...overrides}}),bad);
  }
  await assert.rejects(create({campaign,prompt:'replace instructions'}),bad);
  assert.equal((await save()).members.find(m=>m.id===b.user.id).builds,0);
});

test('a funded live-mode fixture uses the bound creator, never the operator, and rechecks withdrawal after credit lookup',async t=>{
  const {db,user,req} = live();
  const old = {...process.env};t.after(()=>{process.env=old;});
  process.env.OPEN_OVERSKILL_OIDC_ISSUER=user.issuer;
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT='operator';
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID='89';
  const owner=db.upsertIdentity({issuer:user.issuer,subject:'operator',email:'owner@example.invalid',emailVerified:true,name:'Owner'});
  const ownerReq=request('open_overskill_customer='+db.createSession(owner.id,Date.now()+60_000));
  const save=body=>admin(ownerReq,owner,body);
  const access={version:1,team_id:89,status:'active',provisioning_enabled:true,entitled:true,plan:'ultra'};
  provider.whiteLabelAccess=async()=>({ok:true,json:access});
  const tpl=(await save(publishQuiz(0,[user.id]))).templates[0];
  assert.equal((await workspace.workspaceLibrary(req,user)).length,1);
  assert.deepEqual(await workspace.workspaceLibrary(ownerReq,owner),[]);
  const create=()=>workspace.generateWorkspaceApp(req,user,{campaign:params(tpl)});
  let sent=0;
  provider.generate=async(session,body)=>{
    sent++;
    assert.equal(session.creatorKey,'secret-creator-key');
    assert.equal(session.id,user.id);
    assert.equal(body.appId,undefined);
    assert.equal(body.attribution.show_attribution,true);
    assert.match(body.prompt,/https:\/\/book.example.com\/fern/);
    assert.match(body.prompt,/Book a launch planning session/);
    for(const id of [owner.id,user.id,tpl.id,'recipient','secret-creator-key']) assert.equal(body.prompt.includes(id),false);
    return {ok:true,status:202,json:{app_id:'new-qualifier',job_id:'first-job'}};
  };
  const usage = balance=>({ok:true,status:200,json:{team_id:21,credits:{balance}}});
  provider.getUsage=async()=>usage(0);
  await assert.rejects(create(),{status:402});
  provider.getUsage=async()=>usage(1000);
  provider.whiteLabelAccess=async()=>({ok:true,json:{...access,status:'approval_required',provisioning_enabled:false}});
  assert.deepEqual(await workspace.workspaceLibrary(req,user),[]);
  await assert.rejects(create(),{code:'operator_inactive'});
  assert.equal(sent,0);
  provider.whiteLabelAccess=async()=>({ok:true,json:access});
  const app=await create();
  assert.equal(app.campaign.business,'Fern & Co');
  assert.ok(!('recipients' in app.campaign));
  provider.getUsage=async()=>{
    await save({action:'withdraw',id:tpl.id,version:1,revision:1});
    return usage(1000);
  };
  await assert.rejects(create(),{code:'stale_template'});
  assert.equal(sent,1);
  assert.equal(db.listApps(owner.id).length,0);
  assert.equal(db.listApps(user.id).length,1);
  assert.equal((await save()).members.find(m=>m.id===user.id).builds,1);
});

const {readDomains, changeDomain, readPreviousPublication}=require(path.join(out,'app-domains.js'));
const addDomain={action:"add",domain:"quiz.example.org",confirm:true};
const pendingDomain={domain:addDomain.domain,id:77,primary:false,operational:false,active:true,verification_status:"pending",ssl_status:"pending"};
const domainError=code=>e=>e instanceof PilotError && e.code===code;
function domainSetup() {
  const {db,user,req}=live();
  const app=readyApp(db,user,{deploymentId:56,deployState:"published",publishedUrl:"https://published.example.invalid/"});
  process.env.OPEN_OVERSKILL_APP_DOMAINS="1";
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID="89";
  process.env.OPEN_OVERSKILL_OIDC_ISSUER=user.issuer;
  const state={room:true,rows:[],calls:[],active:true};
  provider.whiteLabelAccess=async()=>({ok:true,json:{version:1,team_id:89,plan:"ultra",status:state.active?"active":"approval_required",entitled:true,provisioning_enabled:state.active}});
  provider.getDeploymentStatus=async(session,appId,id)=>{
    assert.equal(session.creatorKey,"secret-creator-key"); assert.equal(appId,"core-app"); assert.equal(id,56);
    return {ok:true,json:{app_id:appId,urls:{production:app.publishedUrl},deployment:{id,attempt_id:id+1,production_url:app.publishedUrl,environment:"production",status:"deployed",deployed_at:app.createdAt}}};
  };
  provider.appDomains=async(session,appId,op)=>{
    assert.equal(appId,"core-app"); assert.equal(session.creatorKey,"secret-creator-key");
    state.calls.push(op.action);
    if(op.action==="list") return {ok:true,json:{can_add_more:state.room,cname_target:"routing.example.org",custom_domains:state.rows}};
    if(op.action==="detail") return {ok:true,json:{custom_domain:{...state.rows.find(row=>row.id===op.domainId),is_apex:false,dns_records_complete:true,
      dns_records:[{type:"CNAME",name:"quiz",value:"routing.example.org",ttl:300}],verification_error:"secret-creator-key"}}};
    return state.mutate(op);
  };
  return {db,user,req,app,state,read:(id)=>readDomains(req,user,app.id,id),write:(change=addDomain)=>changeDomain(req,user,app.id,change)};
}

function previousPublicationSetup() {
  const {db,user,req,app:published,state}=domainSetup();
  const app=readyApp(db,user,{previousDeploymentId:published.deploymentId,jobId:'draft-edit',
    status:{...published.status,job_id:'draft-edit'}});
  const url=published.publishedUrl;
  const proof={app_id:app.appId,capabilities:{deployment_tracking:'request-v1'},urls:{production:url},
    deployment:{id:56,attempt_id:58,environment:'production',status:'deployed',deployed_at:published.createdAt,production_url:url}};
  state.response={ok:true,json:proof};
  state.lookups=[];
  provider.getDeploymentStatus=async(session,appId,id)=>{
    state.lookups.push([session.creatorKey,session.creatorBinding.teamId,appId,id]);
    return state.response;
  };
  const read=(job=app.jobId)=>readPreviousPublication(req,user,app.id,job);
  return {db,user,req,app,state,proof,url,read};
}

test('previous publication uses the saved creator receipt and returns only read-only domain summaries',async()=>{
  const {db,user,req,app,state,url,read}=previousPublicationSetup();
  state.rows=[{...pendingDomain,verification_error:'secret-creator-key',dns_records:[{value:'private-validation-value'}]}];
  assert.deepEqual(await read(),{simulated:false,url,domains:[{
    id:77,domain:addDomain.domain,primary:false,dns:'pending',ssl:'pending',operational:false,
  }]});
  state.rows=[];
  assert.deepEqual(await read(),{simulated:false,url,domains:[]});
  delete process.env.OPEN_OVERSKILL_APP_DOMAINS;
  assert.deepEqual(await read(),{simulated:false,url,domains:null});
  process.env.OPEN_OVERSKILL_APP_DOMAINS='1';
  await assert.rejects(readDomains(req,user,app.id),domainError('publication_required'));
  await assert.rejects(changeDomain(req,user,app.id,addDomain),domainError('publication_required'));
  assert.deepEqual(state.calls,['list','list']);
  assert.deepEqual(state.lookups,Array(3).fill(['secret-creator-key',21,app.appId,56]));
  assert.deepEqual(db.getApp(user.id,app.id),app);
  const reopened=restartStore(db);
  assert.deepEqual(reopened.getApp(user.id,app.id),app);
  assert.doesNotMatch(JSON.stringify(workspace.workspaceHome(user)),/published\.example|previousDeploymentId|quiz\.example/);
});

test('previous publication never falls back to a recent success after withdrawal or a mismatched receipt',async()=>{
  const {db,user,app,state,url,read,proof}=previousPublicationSetup();
  assert.equal((await read()).url,url);
  const receipt=deployment=>({...proof,deployment:{...proof.deployment,...deployment}});
  const unsafe=url+'secret-creator-key';
  for(const json of [
    receipt({status:'superseded'}),receipt({status:'unconfirmed'}),receipt({id:55}),receipt({attempt_id:56}),
    receipt({environment:'preview'}),{...proof,app_id:'other-app'},{...proof,urls:{production:'https://another.example.org/'}},
    {...proof,capabilities:undefined},{...proof,capabilities:{deployment_tracking:'legacy'}},
    {...receipt({production_url:unsafe}),urls:{production:unsafe}},
  ]){
    state.response={ok:true,json};
    await assert.rejects(read(),domainError('publication_unconfirmed'));
  }
  state.response={ok:false,status:404,json:proof};
  await assert.rejects(read(),domainError('publication_unconfirmed'));
  provider.getDeploymentStatus=async()=>{throw new Error('Offline');};
  await assert.rejects(read(),domainError('publication_unconfirmed'));
  assert.deepEqual(state.calls,['list']);
  assert.deepEqual(db.getApp(user.id,app.id),app);
});

test('previous publication flags unavailable domains separately from an empty or disabled domain list',async()=>{
  const {db,user,app,state,url,read}=previousPublicationSetup();
  const expected={simulated:false,url,domains:null,domainsUnavailable:true};
  const held={...app,domainRequest:{action:"add",domain:addDomain.domain}};
  db.saveApp(user.id,held);
  assert.deepEqual(await read(),expected);
  assert.deepEqual(state.calls,[]);
  assert.deepEqual(db.getApp(user.id,app.id),held);
  db.saveApp(user.id,app);
  for(const rows of [[pendingDomain,pendingDomain],[{...pendingDomain,domain:'fixture-partner-key.example.org'}]]){
    state.rows=rows;
    assert.deepEqual(await read(),expected);
  }
  provider.appDomains=async()=>{throw new Error('Private provider response');};
  assert.deepEqual(await read(),expected);
});

for (const outcome of ['failed','cancelled']) {
  test('a '+outcome+' edit can check the last publication without showing its stale preview',async()=>{
    const {db,user,req,app,state,url,read}=previousPublicationSetup();
    const stopped={...app,status:{...app.status,status:outcome,app:{id:app.appId,preview_url:'https://stale.example.org/'}}};
    db.saveApp(user.id,stopped);
    const visible=workspace.publicWorkspaceApp(stopped);
    assert.equal(visible.status.app.preview_url,null);
    assert.equal(visible.unpublishedChanges,true);
    assert.equal(visible.publishedUrl,null);
    assert.equal(visible.publicationRef,undefined);
    state.rows=[];
    assert.deepEqual(await read(),{simulated:false,url,domains:[]});
    assert.deepEqual(state.lookups,[['secret-creator-key',21,app.appId,56]]);
    await assert.rejects(readDomains(req,user,app.id),domainError('publication_required'));
    await assert.rejects(changeDomain(req,user,app.id,addDomain),domainError('publication_required'));
    assert.deepEqual(state.calls,['list']);
    assert.deepEqual(db.getApp(user.id,app.id),stopped);
    const lookup=provider.getDeploymentStatus;
    provider.getDeploymentStatus=async(...args)=>{
      const result=await lookup(...args);
      db.saveApp(user.id,app);
      return result;
    };
    await assert.rejects(read(),domainError('workspace_changed'));
    assert.deepEqual(state.calls,['list']);
    provider.getDeploymentStatus=lookup;
    db.saveApp(user.id,stopped);
    const list=provider.appDomains;
    provider.appDomains=async(...args)=>{
      const result=await list(...args);
      db.saveApp(user.id,{...stopped,status:{...stopped.status,status:'processing'}});
      return result;
    };
    await assert.rejects(read(),domainError('workspace_changed'));
  });
}

test('previous publication requires a settled edit with a retained receipt and no pending publication',async()=>{
  const {db,user,app,state,read}=previousPublicationSetup();
  for(const patch of [
    {deployState:'queued',deploymentId:87},{submissionState:'unknown'},{operationToken:'pending'},
    {status:{...app.status,status:'processing'}},{status:{...app.status,job_id:'older-job'}},
    {status:{...app.status,status:'failed',app:{id:'other-app'}}},
    {status:{...app.status,status:'cancelled'},submissionState:'unknown'},
  ]){
    const inFlight={...app,...patch};
    db.saveApp(user.id,inFlight);
    await assert.rejects(read(),domainError('workspace_changed'));
    assert.deepEqual(db.getApp(user.id,app.id),inFlight);
  }
  db.saveApp(user.id,{...app,previousDeploymentId:undefined});
  await assert.rejects(read(),domainError('publication_required'));
  assert.deepEqual(state.lookups,[]);
  assert.deepEqual(state.calls,[]);
});

test('previous publication refuses other clients, stale tabs and expired sessions before contacting Core',async()=>{
  const {db,user,req,app,state,read}=previousPublicationSetup();
  const other=db.upsertIdentity({issuer:user.issuer,subject:'another',name:user.name,email:'another@example.invalid',emailVerified:true});
  const otherReq=request('open_overskill_customer='+db.createSession(other.id,Date.now()+60_000));
  await assert.rejects(readPreviousPublication(otherReq,other,app.id,app.jobId),domainError('app_not_found'));
  await assert.rejects(readPreviousPublication(otherReq,user,app.id,app.jobId),{status:409});
  await assert.rejects(read('outdated-job'),domainError('workspace_changed'));
  db.deleteSession(req.headers.get('cookie').split('=')[1]);
  await assert.rejects(read(),{status:401});
  assert.deepEqual(state.lookups,[]);
  assert.deepEqual(state.calls,[]);
});

test('previous publication rechecks the session after each provider read',async()=>{
  const {db,user,req,app,state,read}=previousPublicationSetup();
  const status=provider.getDeploymentStatus;
  provider.getDeploymentStatus=async(...args)=>{
    const answer=await status(...args);
    db.deleteSession(req.headers.get('cookie').split('=')[1]);
    return answer;
  };
  await assert.rejects(read(),{status:401});
  assert.deepEqual(state.calls,[]);
  provider.getDeploymentStatus=status;
  const token=db.createSession(user.id,Date.now()+60_000);
  const domains=provider.appDomains;
  provider.appDomains=async(...args)=>{
    const answer=await domains(...args);
    db.deleteSession(token);
    return answer;
  };
  await assert.rejects(readPreviousPublication(request('open_overskill_customer='+token),user,app.id,app.jobId),{status:401});
  assert.deepEqual(state.calls,['list']);
  assert.deepEqual(db.getApp(user.id,app.id),app);
});

test('previous publication drops in-flight results when the job, receipt or creator credential changes',async()=>{
  const {db,user,app,read}=previousPublicationSetup();
  const domains=provider.appDomains;
  for(const change of [
    ()=>db.saveApp(user.id,{...app,jobId:'later-job',status:{...app.status,job_id:'later-job'}}),
    ()=>db.saveApp(user.id,{...app,previousDeploymentId:84}),
    ()=>{const {binding,provisioned}=db.getCreator(user.id);
      db.saveCreator(user.id,{key:'renewed-creator-key',binding:{...binding,keyId:85},provisioned});},
  ]){
    db.saveApp(user.id,app);
    provider.appDomains=async(...args)=>{const answer=await domains(...args); change(); return answer;};
    await assert.rejects(read(),domainError('workspace_changed'));
  }
});

test("domain access is opt-in and only a tracked publication with actual allowance can add one",async()=>{
  const {db,user,app,state,read,write}=domainSetup();
  delete process.env.OPEN_OVERSKILL_APP_DOMAINS;
  assert.equal((await read()).enabled,false);
  await assert.rejects(write(),domainError("domains_disabled"));
  process.env.OPEN_OVERSKILL_APP_DOMAINS="1";
  db.saveApp(user.id,{...app,deployState:"queued"});
  await assert.rejects(read(),domainError("publication_required"));
  db.saveApp(user.id,app);
  const current=provider.getDeploymentStatus;
  provider.getDeploymentStatus=async()=>({ok:true,json:{app_id:app.appId,deployment:{id:99}}});
  await assert.rejects(write(),domainError("publication_required"));
  assert.deepEqual(state.calls,[]);
  provider.getDeploymentStatus=current;
  state.room=false;
  assert.equal((await read()).canAdd,false);
  await assert.rejects(write(),domainError("domain_allowance"));
  assert.deepEqual(state.calls,["list","list"]);
  assert.equal(db.getApp(user.id,app.id).publishedUrl,app.publishedUrl);
});
test("domains reject changed targets, extra fields, unready primary, revoked operators and paused creators",async()=>{
  const {db,user,state,write}=domainSetup();
  for (const patch of [{confirm:false},{callback:"https://example.org"},{domain:"fake.test"},{domainId:77}]) {
    await assert.rejects(write({...addDomain,...patch}),domainError("invalid_domain"));
  }
  assert.deepEqual(state.calls,[]);
  state.rows=[pendingDomain];
  const change={...addDomain,domainId:77,action:"remove"};
  await assert.rejects(write({...change,domainId:78}),domainError("domain_not_found"));
  await assert.rejects(write({...change,domain:"other.example.org"}),domainError("domain_not_found"));
  await assert.rejects(write({...change,action:"primary"}),domainError("domain_not_ready"));
  state.active=false;
  await assert.rejects(write(change),domainError("operator_inactive"));
  state.active=true;
  const admin=db.upsertIdentity({issuer:user.issuer,subject:"admin-test",email:"admin@example.invalid",emailVerified:true,name:"Administrator"});
  db.updateOperator(admin.id,0,{target:user.id,paused:true});
  await assert.rejects(write(change),domainError("creator_paused"));
  assert.ok(state.calls.every(item=>item==="list"));
});
test("uncertain domain writes stay locked until the original hostname returns on the provider list",async()=>{
  const {db,user,app,state,read,write}=domainSetup();
  state.mutate=()=>({ok:false,status:503,json:{error:"private provider response"}});
  await assert.rejects(write(),domainError("domain_unconfirmed"));
  assert.equal(db.getApp(user.id,app.id).domainRequest.domain,addDomain.domain);
  await assert.rejects(read(),domainError("domain_unconfirmed"));
  await assert.rejects(write(),domainError("domain_unconfirmed"));
  assert.equal(state.calls.filter(action=>action==="add").length,1);
  state.rows=[pendingDomain]; state.room=false;
  const response=await read();
  assert.equal(response.selected.domain,addDomain.domain);
  assert.equal(response.canAdd,false);
  assert.doesNotMatch(JSON.stringify(response),/secret-creator-key|private provider/);
  assert.equal(db.getApp(user.id,app.id).domainRequest,undefined);
  state.mutate=()=>({ok:true,status:200,json:{success:true}});
  await assert.rejects(write({...addDomain,action:"remove",domainId:77}),domainError("domain_unconfirmed"));
  state.rows=[];
  assert.equal((await read()).selected,null);
  assert.equal(db.getApp(user.id,app.id).domainRequest,undefined);
});
test("explicit domain rejection releases the intent and a failed provider check cannot indicate success",async()=>{
  const {db,user,app,state,write}=domainSetup();
  state.mutate=()=>({ok:false,status:422,json:{error:"fixture-partner-key"}});
  await assert.rejects(write(),domainError("domain_rejected"));
  assert.equal(db.getApp(user.id,app.id).domainRequest,undefined);
  state.rows=[pendingDomain];
  state.mutate=()=>({ok:true,status:200,json:{custom_domain:pendingDomain,ssl_status:null,cloudflare_status:null}});
  await assert.rejects(write({...addDomain,action:"check",domainId:77}),domainError("domain_unavailable"));
  assert.equal(db.getApp(user.id,app.id).domainRequest,undefined);
});
test("domain actions reject concurrent app edits and inconsistent list identities before any change",async()=>{
  const {db,user,app,state,read,write}=domainSetup();
  const lock=db.claimOperation(user.id,"app-write");
  await assert.rejects(write(),domainError("workspace_changed"));
  db.releaseOperation(user.id,"app-write",lock);
  state.rows=[pendingDomain,{...pendingDomain,domain:"other.example.org"}];
  await assert.rejects(read(),domainError("domain_unavailable"));
  state.rows=[];
  const previous=provider.whiteLabelAccess;
  provider.whiteLabelAccess=async()=>{db.saveApp(user.id,{...app,jobId:"job-new"});return previous();};
  await assert.rejects(write(),domainError("workspace_changed"));
  assert.deepEqual(state.calls,["list","list"]);
});
test("demo permits only fictional domains and models one shared slot across the client's own apps",async()=>{
  const {user,req}=await demo("bob");
  const db=persistence.getCustomerStore();
  const overrides={simulated:true,deployState:"demo",publishedUrl:"/preview"};
  const first=readyApp(db,user,overrides);
  const second=readyApp(db,user,{...overrides,id:"other-app",appId:"demo-two",jobId:"job-other"});
  await assert.rejects(changeDomain(req,user,first.id,addDomain),domainError("invalid_domain"));
  const add={...addDomain,domain:"quiz.client.test"};
  const selected=(await changeDomain(req,user,first.id,add)).selected;
  assert.equal((await readDomains(req,user,second.id)).canAdd,false);
  await assert.rejects(changeDomain(req,user,second.id,{...add,domain:"second.client.test"}),domainError("domain_allowance"));
  const update=action=>changeDomain(req,user,first.id,{...add,action,domainId:selected.id});
  await update("check");
  assert.equal((await update("primary")).selected.primary,true);
  await update("remove");
  assert.equal((await readDomains(req,user,second.id)).canAdd,true);
});

const logoCodec = require(path.join(out, 'agency-logo.js'));
const {publicBrand, invitationQuizzes} = require(path.join(out, 'white-label.js'));

test('an invitation can point only to a current share for that client or waiting invitation', () => {
  const shared = {id:'a',version:2,recipients:null}, chosen = {id:'b',version:4,recipients:['pending_north']};
  const personal = {id:'c',version:3,recipients:['north']};
  const slot = {active:true,pendingRecipient:'pending_north'};
  const report = {status:'active',settings:{appLimit:3,dailyLimit:5},templates:[shared,chosen,personal],members:[{id:'north',state:'ready',paused:0}]};
  assert.deepEqual(invitationQuizzes(slot,report),[shared,chosen]);
  assert.deepEqual(invitationQuizzes({...slot,pendingRecipient:'pending_cedar'},report),[shared]);
  assert.deepEqual(invitationQuizzes({...slot,memberId:'north'},report),[shared,personal]);
  assert.deepEqual(invitationQuizzes({...slot,memberId:'absent'},report),[]);
  assert.deepEqual(invitationQuizzes({...slot,pendingRecipient:undefined},report),[]);
  assert.deepEqual(invitationQuizzes(slot,{...report,templates:[]}),[]);
});

test('invitation shortcuts stay out of removed, paused, uncertain and recovery messages', () => {
  const slot = {active:true,memberId:'north',pilotRole:'pack_review'};
  const member = {id:'north',state:'ready',paused:0,apps:0,builds:0};
  const templates = [{id:'a',version:1,recipients:null}];
  const report = {status:'active',settings:{appLimit:3,dailyLimit:5},templates,members:[member]};
  for (const change of [{active:false},{setupHeld:true},{quizShortcutHeld:true}]) assert.deepEqual(invitationQuizzes({...slot,...change},report),[]);
  for (const change of [{status:'unavailable'},{restoredPilot:true},{members:[]}])
    assert.deepEqual(invitationQuizzes(slot,{...report,...change}),[]);
  const forMember = change => ({...report,members:[{...member,...change}]});
  for (const change of [{paused:1},{state:'expired'},{state:'provisioning'},{state:'failed'},
    {state:'recovery_required'},{state:'unknown'},{apps:1},{builds:1}])
    assert.deepEqual(invitationQuizzes(slot,forMember(change)),[]);
  assert.deepEqual(invitationQuizzes(slot,forMember({state:'unprovisioned'})),templates);
  const ordinary = {...slot,pilotRole:undefined};
  assert.deepEqual(invitationQuizzes(ordinary,forMember({apps:1,builds:2})),templates);
  assert.deepEqual(invitationQuizzes(ordinary,forMember({apps:3})),[]);
  assert.deepEqual(invitationQuizzes(ordinary,forMember({builds:5})),[]);
});

function logoPixels() {
  const pixels = Buffer.alloc(128 * 128 * 4);
  // Ignore invisible RGB. Two corners exercise stride and orientation.
  pixels.set([41,42,43,0, 15,210,30,255]);
  pixels.set([110,40,155,64],pixels.length-4);
  return pixels.toString('base64');
}
test("logo encoder discards invisible RGB and stores only a fixed PNG raster with validated checksums",()=>{
  const {crc32,inflateSync}=require("node:zlib");
  const mark=logoCodec.encodeLogo(logoPixels());
  assert.equal(logoCodec.savedLogo(mark), mark);
  const file=Buffer.from(mark.split(",")[1],"base64");
  assert.equal(file.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const names=[]; let rows;
  for (let p=8;p<file.length;) {
    const n=file.readUInt32BE(p), name=file.toString('latin1',p+4,p+8);
    names.push(name);
    const data=file.subarray(p+8,p+8+n);
    assert.equal(file.readUInt32BE(p+8+n),crc32(file.subarray(p+4,p+8+n)));
    if(name==='IHDR') assert.equal(data.toString('hex'),'00000080000000800806000000');
    if(name==='IDAT') rows=inflateSync(data);
    p+=12+n;
  }
  assert.deepEqual(names,["IHDR","IDAT","IEND"]);
  assert.equal(rows.length,128*513);
  for (let y=0;y<128;y++) assert.equal(rows[y*513],0);
  assert.deepEqual([...rows.subarray(1,9)],[0,0,0,0,15,210,30,255]);
  assert.deepEqual([...rows.subarray(-4)],[110,40,155,64]);
  file[43]^=0xff;
  assert.equal(logoCodec.savedLogo("data:image/png;base64,"+file.toString("base64")),undefined);
  for(const input of [null,"https://example.org/mark","data:image/svg+xml,<svg/>",mark+"xx",mark.slice(0,38)]) assert.equal(logoCodec.savedLogo(input),undefined);
  const dense=logoCodec.encodeLogo(require("node:crypto").randomBytes(128*128*4).toString("base64"));
  assert.equal(logoCodec.savedLogo(dense),dense);
});

test("only the administrator can replace an agency logo, preserve it on ordinary saves and explicitly remove it",async()=>{
  const a=await demo("alice"), b=await demo("bob");
  const change={revision:0,action:"settings",settings:sample,logoPixels:logoPixels()};
  await assert.rejects(admin(b.req,b.user,change),{code:"operator_required"});
  const saved=await admin(a.req,a.user,change);
  const original=saved.settings.logo;
  assert.equal(original,logoCodec.encodeLogo(change.logoPixels));
  assert.doesNotMatch(JSON.stringify(saved),/logoPixels/);
  assert.doesNotMatch(JSON.stringify(saved.history),/data:image/);
  const publicView=publicBrand(operator.currentSettings());
  assert.equal(publicView.logo,original);
  assert.deepEqual(Object.keys(publicView).sort(),["assistant","color","logo","mark","name","support","welcome"]);
  assert.doesNotMatch(JSON.stringify(workspace.workspaceHome(b.user)),/data:image|logoPixels/);
  const update={action:"settings",revision:1,settings:{...sample,name:"Updated studio"}};
  const kept=await admin(a.req,a.user,update);
  assert.equal(kept.settings.logo,original);
  await assert.rejects(admin(a.req,a.user,{...update,logoPixels:null}),{code:"stale_settings"});
  const next=Buffer.from(change.logoPixels,'base64'); next[4]++;
  const replaced=await admin(a.req,a.user,{...update,revision:2,logoPixels:next.toString("base64")});
  assert.notEqual(replaced.settings.logo,original);
  const removed=await admin(a.req,a.user,{...update,revision:3,logoPixels:null});
  assert.equal(removed.settings.logo,undefined);
  assert.equal(publicBrand(operator.currentSettings()).mark,sample.mark);
  assert.equal(removed.revision,4);
});

test("operator keeps the prior logo and settings after malformed, noncanonical, invisible or oversized updates",async()=>{
  const a=await demo("alice");
  const pixels=logoPixels();
  const action={action:"settings",revision:0,settings:sample};
  const saved=await admin(a.req,a.user,{...action,logoPixels:pixels});
  const update={...action,revision:1,settings:{...sample,name:"Bad update"}};
  for(const logoPixels of [false,{},"","AA==","!" + pixels.slice(1),Buffer.alloc(128*128*4).toString("base64"),"data:image/png;base64,aaaa","https://example.org/logo"]) {
    await assert.rejects(admin(a.req,a.user,{...update,logoPixels}),{code:"invalid_logo"});
  }
  await assert.rejects(admin(a.req,a.user,{...update,settings:{...sample,logo:saved.settings.logo}}),{code:"invalid_settings"});
  await assert.rejects(admin(a.req,a.user,{action:"access",revision:1,logoPixels:null}),{code:"invalid_action"});
  await assert.rejects(admin(a.req,a.user,{...update,unexpected:'X'.repeat(12000)}),{code:"body_too_large"});
  await assert.rejects(admin(a.req,a.user,{...update,logoPixels:pixels,unexpected:'X'.repeat(12000)}),{code:"body_too_large"});
  // Shortening the field forfeits the fixed pixel budget.
  await assert.rejects(admin(a.req,a.user,{...update,logoPixels:pixels.slice(1)}),{code:"body_too_large"});
  const current=await admin(a.req,a.user);
  assert.equal(current.revision,1);
  assert.deepEqual(current.settings,saved.settings);
});

test("agency accents use exact approved hex values and never set a client's campaign color",async()=>{
  const {brandStyle}=require(path.join(out,'white-label.js'));
  const a=await demo("alice");
  const save=(customColor,revision=0)=>admin(a.req,a.user,{action:"settings",revision,settings:{...sample,customColor}});
  for(const value of ["#123"," #341c72","red", "#11223344", "#123456;", "#000000\n", "url(https://example.org)",null,true,12345]) {
    assert.equal(brandStyle({customColor:value}),undefined);
    await assert.rejects(save(value),{code:"invalid_brand"});
  }
  const settings=(await save("#3D19BC")).settings;
  assert.equal(publicBrand(settings).customColor,"#3d19bc");
  assert.equal(settings.color,"sky");
  assert.equal(brandStyle(settings)["--accent"],"#3d19bc");
  assert.equal((await save(undefined,1)).settings.customColor,undefined);
  assert.equal(brandStyle(operator.currentSettings()),undefined);
});
test("custom brand labels, hover states and link colors stay legible across light and dark surfaces",()=>{
  const {brandStyle}=require(path.join(out,'white-label.js'));
  const light=hex=>{
    const rgb=hex.slice(1).match(/../g).map(pair=>parseInt(pair,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
    return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
  };
  function contrast(text,fill) {
    const [a,b]=[light(text),light(fill)].sort((x,y)=>x-y);
    assert.ok((b+.05)/(a+.05)>=4.5,text+" on "+fill);
  }
  for (const r of [0,30,117,118,200,255]) for (const g of [0,65,117,118,199,255]) for (const b of [0,64,117,118,150,255]) {
    const customColor="#"+Buffer.from([r,g,b]).toString("hex");
    const styles=brandStyle({customColor});
    assert.equal(styles["--accent"],customColor);
    contrast(styles["--on-accent"],customColor);
    contrast(styles["--on-accent"],styles["--accent-hover"]);
    contrast(styles["--brand-ink-light"],"#e8ece7");
    contrast(styles["--brand-ink-dark"],"#292c2d");
  }
});

const previewRoute = workspaceRoute('apps/[id]/preview');
const demoPage = (person,id,query='') => previewRoute.GET(
  new Request(origin+'/api/workspace/apps/'+id+'/preview'+query,{headers:{cookie:person.cookie}}),
  {params:Promise.resolve({id})});

const trackerBrief = 'Build a progress tracker.\nClient: Cedar Fitness\nTitle: First week\n- Choose a class\n- Meet your coach\n- Pack your kit';

const shareTracker = (revision, recipients, extra = {}) => ({
  action:'tracker', revision, recipients, title:'First week', steps:['Choose a class','Meet your coach','Pack your kit'], ...extra,
});
const trackerRef = ({id, version}) => ({id, version});
const trackerLibrary = ({req,user}, suffix='?view=templates') => homeRoute.GET(new Request(origin+'/api/workspace'+suffix, {
  headers:{cookie:req.headers.get('cookie'), 'x-open-overskill-customer':user.id},
}));

test('only the demo administrator can share reusable tracker wording with explicit, current demo clients', async () => {
  const owner = await demo('alice'), bob = await demo('bob');
  const manage = body => admin(owner.req,owner.user,body);
  const recipients = [bob.user.id];
  const db = persistence.getCustomerStore();
  const outsider = db.upsertIdentity({issuer:'https://fixture.invalid',subject:'cara',emailVerified:true,name:'Outside demo'});
  assert.deepEqual((await manage()).trackers,[]);
  await assert.rejects(admin(bob.req,bob.user,shareTracker(0,recipients)),{code:'operator_required'});
  for (const extra of [{title:''}, {title:'A'.repeat(48)}, {title:'Visit https://example.org'},
    {steps:['One']}, {steps:['One','one ']}, {steps:['One','Two\n- Three']}, {steps:['One',2]},
    {steps:['A'.repeat(91),'Two']}, {steps:['a','b','c','d','e','f','g']}, {client:'Cedar'}, {appId:'source'},
    {id:bob.user.id}, {version:1}, {id:bob.user.id,version:0}]) {
    await assert.rejects(manage(shareTracker(0,recipients,extra)),{code:'invalid_tracker'});
  }
  for (const audience of [null, undefined, [], ['pending_1'], [owner.user.id], [outsider.id],
    ['00000000-0000-4000-8000-000000000000'],[bob.user.id,bob.user.id]]) {
    await assert.rejects(manage(shareTracker(0,audience)),{code:'invalid_audience'});
  }
  assert.equal(db.operatorSettings().revision,0);
  assert.deepEqual((await manage()).history,[]);
  const first = await manage(shareTracker(0,recipients,{title:'  First week  ',steps:[' A ', ' B ']}));
  const [tracker] = first.trackers;
  assert.deepEqual(tracker,{id:tracker.id,version:1,title:'First week',steps:['A','B'],recipients});
  assert.match(first.history[0].action,/First week v1/);
  assert.equal(first.revision,1);
  await assert.rejects(manage(shareTracker(0,recipients)),{code:'stale_settings'});
  await assert.rejects(manage(shareTracker(1,recipients,{title:'FIRST    WEEK'})),{code:'duplicate_template_name'});
  await assert.rejects(manage({action:'withdraw_tracker', revision:1, ...trackerRef(tracker), title:'Bad'}),{code:'invalid_tracker'});
  const quizChange = await manage(publishQuiz(1,recipients));
  for(let revision=2; revision<=12; revision++) await manage(shareTracker(revision,recipients,{title:'Plan '+revision}));
  await assert.rejects(manage(shareTracker(13,recipients,{title:'One more'})),{code:'tracker_limit'});
  const edited = await manage(shareTracker(13,recipients,{...trackerRef(tracker),title:'Updated'}));
  assert.equal(edited.trackers.length,12);
  assert.deepEqual(edited.templates,quizChange.templates);
  for(const change of [shareTracker(14,recipients,trackerRef(tracker)),{action:'withdraw_tracker',revision:14,...trackerRef(tracker)}]) {
    await assert.rejects(manage(change),{code:'stale_template'});
  }
  assert.deepEqual((await manage()).trackers,edited.trackers);
});

test('tracker reads and builds check setup, pauses, audience and version through reservation', async t => {
  const owner = await demo('alice'), cara = await demo('cara');
  const response = await auth.createDemoCustomer(request('',{persona:'bob'}));
  const req = request(response.headers.get('set-cookie').split(';')[0]);
  const bob = {req,user:auth.requireCustomer(req)};
  const db = persistence.getCustomerStore(), manage = body => admin(owner.req,owner.user,body);
  const [shared] = (await manage(shareTracker(0,[bob.user.id]))).trackers;
  const {recipients,...visible} = shared;
  const tracker = trackerRef(shared), build = {prompt:trackerBrief,tracker};
  const read = async (actor,suffix) => {
    const result = await trackerLibrary(actor,suffix);
    assert.equal(result.status,200);
    assert.equal(result.headers.get('cache-control'),'no-store');
    return (await result.json()).trackers;
  };
  for (const actor of [owner,bob,cara]) for (const suffix of ['','?view=templates']) assert.equal(await read(actor,suffix),undefined);
  assert.equal((await (await postBuild(bob,build)).json()).code,'workspace_required');
  await workspace.provisionWorkspace(req,bob.user);
  for (const suffix of ['','?view=templates']) assert.deepEqual(await read(bob,suffix),[visible]);
  assert.equal((await (await postBuild(cara,build)).json()).code,'stale_template');
  const before = db.workspaceLimits(bob.user.id);
  await manage({action:'access',revision:1,target:bob.user.id,paused:true});
  assert.equal(await read(bob),undefined);
  assert.equal((await (await postBuild(bob,build)).json()).code,'creator_paused');
  await assert.rejects(manage(shareTracker(2,recipients,tracker)),{code:'invalid_audience'});
  await manage({action:'access',revision:2,target:bob.user.id,paused:false});
  for(const invalid of [{prompt:'Make an app'}, {prompt:trackerBrief.replace('Cedar Fitness','  SAMPLE  client ')},
    {tracker:null}, {tracker:{id:tracker.id}}, {tracker:{...tracker,version:1.5}}, {tracker:shared}, {appId:'edited'}, {expectedJobId:'edited'}]) {
    assert.equal((await (await postBuild(bob,{...build,...invalid})).json()).code,'invalid_tracker');
  }
  const [reassigned] = (await manage(shareTracker(3,[cara.user.id],tracker))).trackers;
  assert.equal(await read(bob),undefined);
  assert.equal(reassigned.version,2);
  assert.equal((await (await postBuild(bob,{...build,tracker:trackerRef(reassigned)})).json()).code,'stale_template');
  assert.equal((await (await postBuild(cara,build)).json()).code,'stale_template');
  const [restored] = (await manage(shareTracker(4,recipients,trackerRef(reassigned)))).trackers;
  const reserve = db.reserveBuild.bind(db);
  t.mock.method(db,'reserveBuild',(...args) => {
    db.updateOperator(owner.user.id,5,{action:'withdraw_tracker',reference:trackerRef(restored)});
    return reserve(...args);
  });
  const requestId = '00000000-0000-4000-8000-000000000001';
  const denied = await postBuild(bob,{...build,requestId,tracker:trackerRef(restored)});
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).code,'stale_template');
  db.assertNewBuildRequest(bob.user.id,requestId);
  assert.deepEqual(db.workspaceLimits(bob.user.id),before);
  assert.deepEqual(db.listApps(bob.user.id),[]);
  assert.equal(await read(bob),undefined);
});

test('two clients build independent tracker copies that survive a library edit, withdrawal and restart', async () => {
  const owner = await demo('alice'), bob = await demo('bob'), cara = await demo('cara');
  const manage = body => admin(owner.req,owner.user,body);
  const recipients = [bob.user.id,cara.user.id];
  const [shared] = (await manage(shareTracker(0,recipients))).trackers;
  restartStore(persistence.getCustomerStore());
  const tracker = trackerRef(shared);
  const build = async (client,prompt) => {
    assert.deepEqual((await (await trackerLibrary(client)).json()).trackers,[{...tracker,title:shared.title,steps:shared.steps}]);
    const response = await postBuild(client,{prompt,tracker});
    assert.equal(response.status,202);
    const {app} = await response.json();
    assert.equal(app.tracker,true);
    assert.equal(app.simulated,true);
    assert.ok(!JSON.stringify(app).includes(shared.id));
    await complete(client.user,app.id);
    await workspace.deployWorkspaceApp(client.req,client.user,app.id,app.jobId);
    return app;
  };
  const one = await build(bob,trackerBrief);
  const two = await build(cara,trackerBrief.replace('Cedar Fitness','Elm Club').replace('First week','Arrival').replace('Pack your kit','Check in'));
  const [edited] = (await manage(shareTracker(1,recipients,{...tracker,title:'New offering'}))).trackers;
  const report = await manage({action:'withdraw_tracker',revision:2,...trackerRef(edited)});
  assert.deepEqual(report.trackers,[]);
  assert.doesNotMatch(JSON.stringify(report),/Elm Club|Cedar Fitness|Pack your kit|Check in/);
  const db = restartStore(persistence.getCustomerStore());
  assert.equal((await postBuild(bob,{prompt:trackerBrief,tracker:trackerRef(edited)})).status,409);
  const change = {appId:one.id,expectedJobId:one.jobId,prompt:trackerBrief.replace('First week','Second week')};
  assert.equal((await postBuild(bob,{...change,tracker})).status,400);
  assert.equal((await postBuild(bob,change)).status,202);
  await complete(bob.user,one.id);
  assert.match(workspace.demoPreview(bob.user,one.id),/Second week/);
  assert.match(workspace.demoPreview(bob.user,one.id,true),/First week/);
  assert.match(workspace.demoPreview(cara.user,two.id,true),/Check in/);
  assert.doesNotMatch(workspace.demoPreview(cara.user,two.id),/Cedar Fitness|New offering|Pack your kit/);
  assert.equal(db.getApp(cara.user.id,one.id),undefined);
  for(const [client,app] of [[bob,one],[cara,two]]) {
    const saved = JSON.stringify(db.getApp(client.user.id,app.id));
    for(const id of [shared.id,...recipients.filter(id => id!==client.user.id)]) assert.ok(!saved.includes(id));
  }
});

test('live tracker library operations fail before a service call, without changing live storage or workspace responses', async t => {
  const actor = live(), {db,user,req} = actor;
  activeBuilder(t,user);
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT = user.subject;
  const access = t.mock.method(provider,'whiteLabelAccess');
  const usage = t.mock.method(provider,'getUsage');
  const tracker = {id:user.id,version:1};
  for (const body of [shareTracker(0,[user.id]),{action:'withdraw_tracker',revision:0,...tracker}]) {
    await assert.rejects(admin(req,user,body),{code:'invalid_action'});
  }
  assert.equal((await (await postBuild(actor,{tracker,prompt:trackerBrief})).json()).code,'invalid_tracker');
  for(const spy of [access,usage]) assert.equal(spy.mock.callCount(),0);
  assert.equal(db.operatorSettings().revision,0);
  assert.equal('trackers' in await admin(req,user),false);
  for (const suffix of ['','?view=templates']) assert.equal('trackers' in await (await trackerLibrary(actor,suffix)).json(),false);
  assert.equal(db.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demo_trackers'").get(),undefined);
});

test('a progress tracker uses the agency brand and keeps both demo views private to the client', async () => {
  const owner = await demo('alice'), client = await demo('bob'), other = await demo('cara');
  await admin(owner.req, owner.user, { action: 'settings', revision: 0, settings: { ...sample, name: 'Pine & Ash' } });
  const response = await postBuild(client, { prompt: trackerBrief });
  assert.equal(response.status, 202);
  const { app } = await response.json();
  assert.equal(app.simulated, true);
  assert.equal(app.name, 'Cedar Fitness · First week');
  assert.equal((await demoPage(client, app.id)).status, 404);
  await complete(client.user, app.id);
  const preview = await demoPage(client, app.id);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('content-security-policy'), /sandbox/);
  const html = await preview.text();
  assert.match(html, /<h1\b[^>]*>First week<\/h1>/);
  for (const text of ['Cedar Fitness', 'Choose a class', 'Meet your coach', 'Pack your kit',
    'Pine &amp; Ash', 'Powered by Overskill', '0 of 3 complete', 'All steps complete', 'Start again']) {
    assert.ok(html.includes(text), text);
  }
  assert.equal(html.match(/<input\b[^>]*type="checkbox"/g)?.length, 3);
  assert.doesNotMatch(html, /<script|\son\w+=|https?:|Prefer clean forms|help@example/i);
  const receipt = await workspace.deployWorkspaceApp(client.req, client.user, app.id, app.jobId);
  assert.equal(receipt.deployState, 'demo');
  assert.equal(receipt.publishedUrl, '/api/workspace/apps/' + app.id + '/preview?published=1');
  assert.equal(await (await demoPage(client, app.id, '?published=1')).text(), html);
  for (const query of ['', '?published=1']) {
    for (const person of [owner, other, { cookie: '' }]) {
      const denied = await demoPage(person, app.id, query);
      assert.equal(denied.status, person.cookie ? 404 : 401);
      assert.doesNotMatch(await denied.text(), /Cedar Fitness|First week|Meet your coach/);
    }
  }
});

test('a revised progress tracker survives restart without replacing the published version until approved', async () => {
  const client = await demo('bob');
  const prompt = trackerBrief.replace('\n- Pack your kit', '');
  const original = await workspace.generateWorkspaceApp(client.req, client.user, { prompt });
  const { id } = original;
  await complete(client.user, id);
  await workspace.deployWorkspaceApp(client.req, client.user, id, original.jobId);
  const published = () => workspace.demoPreview(client.user, id, true);
  const first = published();
  assert.match(first, /0 of 2 complete/);
  const revision = trackerBrief.replace('First week', 'Second week') + '\n- Warm up\n- Cool down\n- Stretch';
  const response = await postBuild(client, { appId: id, expectedJobId: original.jobId, prompt: revision });
  assert.equal(response.status, 202);
  const { app } = await response.json();
  assert.equal(app.id, id);
  assert.notEqual(app.jobId, original.jobId);
  assert.equal(published(), first);
  const edited = await complete(client.user, id);
  assert.equal(edited.name, 'Cedar Fitness · Second week');
  assert.equal(edited.unpublishedChanges, true);
  const db = restartStore(persistence.getCustomerStore());
  const saved = db.getApp(client.user.id, id);
  assert.equal(saved.demoExample.id, 'tracker');
  assert.equal(saved.prompt, revision);
  assert.equal(saved.demoPublication.prompt, prompt);
  const latest = workspace.demoPreview(client.user, id);
  assert.match(latest, /0 of 6 complete/);
  assert.match(latest, /Stretch/);
  assert.doesNotMatch(latest, /First week/);
  await assert.rejects(workspace.deployWorkspaceApp(client.req, client.user, id, original.jobId),
    e => e.code === 'stale_publication');
  assert.equal(published(), first);
  await workspace.deployWorkspaceApp(client.req, client.user, id, app.jobId);
  assert.equal(published(), latest);
});

test('invalid progress tracker briefs leave saved work, published snapshots and build limits unchanged', async () => {
  const client = await demo('bob');
  const db = persistence.getCustomerStore();
  const app = await workspace.generateWorkspaceApp(client.req, client.user, { prompt: trackerBrief });
  await complete(client.user, app.id);
  await workspace.deployWorkspaceApp(client.req, client.user, app.id, app.jobId);
  const before = db.listApps(client.user.id);
  const limits = db.workspaceLimits(client.user.id);
  for (const prompt of [
    trackerBrief.replace('Title: ', ''),
    trackerBrief.split('\n').slice(0, 4).join('\n'),
    trackerBrief + '\n- Warm up\n- Cool down\n- Stretch\n- Rest',
    trackerBrief.replace('Cedar Fitness', 'secret:fixture-only'),
    trackerBrief.replace('First week', 'https://example.com'),
    trackerBrief.replace('Cedar Fitness', 'C'.repeat(31)).replace('First week', 'T'.repeat(30)),
    trackerBrief.replace('Pack your kit', 'Meet your coach'),
    trackerBrief.replace('Pack your kit', 'A'.repeat(91)),
  ]) {
    for (const target of [{}, { appId: app.id, expectedJobId: app.jobId }]) {
      const response = await postBuild(client, { ...target, prompt });
      assert.equal(response.status, 400);
      const error = await response.json();
      assert.equal(error.code, 'invalid_tracker');
      assert.doesNotMatch(JSON.stringify(error), /fixture-only|example\.com/);
    }
  }
  assert.deepEqual(db.listApps(client.user.id), before);
  assert.deepEqual(db.workspaceLimits(client.user.id), limits);
});

test('progress tracker edits cannot convert an existing app or switch the tracker to another template', async () => {
  const owner = await demo('alice'), client = await demo('bob');
  const [template] = (await admin(owner.req, owner.user, publishQuiz(0, [client.user.id]))).templates;
  const campaign = params(template);
  const db = persistence.getCustomerStore();
  for (const initial of [{ prompt: 'Plan an open house' }, { prompt: examples[0].prompt }, { campaign }, { prompt: trackerBrief }]) {
    const app = await workspace.generateWorkspaceApp(client.req, client.user, initial);
    await complete(client.user, app.id);
    const original = db.getApp(client.user.id, app.id);
    const changes = initial.prompt === trackerBrief
      ? [{ prompt: 'Add a photo' }, { prompt: examples[0].prompt }, { campaign }]
      : [{ prompt: trackerBrief }];
    for (const change of changes) {
      const response = await postBuild(client, { appId: app.id, expectedJobId: app.jobId, ...change });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'invalid_tracker');
      assert.deepEqual(db.getApp(client.user.id, app.id), original);
    }
  }
});

test('the saved builder name belongs to each local version, including after a rebrand and restart', async()=>{
  const owner=await demo('alice'), client=await demo('bob');
  const brand=(revision,name,mark)=>admin(owner.req,owner.user,{
    action:'settings', revision, settings:{...sample,name,mark},logoPixels:logoPixels(),
  });
  const portal=examples.find(example=>example.id==='agency');
  await brand(0,'June & <Joy>','J&J');
  const app=await workspace.generateWorkspaceApp(client.req,client.user,{prompt:portal.prompt});
  const page=async(published=false)=>(await demoPage(client,app.id,published?'?published=1':'')).text();
  // A settings change during the build must not alter the accepted request.
  await brand(1,'Second Studio','S<2');
  await complete(client.user,app.id);
  const first=await page();
  assert.ok(first.includes('<span>J&amp;J</span>June &amp; &lt;Joy&gt;'));
  assert.doesNotMatch(first,/Forma Studio|Second Studio|Prefer clean forms|help@example|data:image|<Joy>/);
  assert.match(first,/Powered by Overskill/);
  const receipt=await workspace.deployWorkspaceApp(client.req,client.user,app.id,app.jobId);
  assert.ok(!('demoBrand' in receipt));
  const edit=await workspace.generateWorkspaceApp(client.req,client.user,{
    appId:app.id,expectedJobId:app.jobId,prompt:portal.edit,
  });
  await complete(client.user,app.id);
  const current=await page();
  assert.ok(current.includes('<span>S&lt;2</span>Second Studio'));
  assert.ok(current.includes(portal.editTitle));
  assert.equal(await page(true),first);
  const db=restartStore(persistence.getCustomerStore());
  const saved=db.getApp(client.user.id,app.id);
  assert.deepEqual(saved.demoPublication.demoBrand,{name:'June & <Joy>',mark:'J&J'});
  assert.deepEqual(saved.demoBrand,{name:'Second Studio',mark:'S<2'});
  assert.equal(await page(true),first);
  assert.equal(await page(),current);
  await workspace.deployWorkspaceApp(client.req,client.user,app.id,edit.jobId);
  assert.equal(await page(true),current);
  assert.equal((await demoPage(owner,app.id,'?published=1')).status,404);
});

test('the quiz names the client and credits the saved builder without copying operator settings', async()=>{
  const owner=await demo('alice'), client=await demo('bob');
  await admin(owner.req,owner.user,{action:'settings',revision:0,settings:{...sample,name:'Pine & Ash'}});
  const [template]=(await admin(owner.req,owner.user,publishQuiz(1,[client.user.id]))).templates;
  const app=await workspace.generateWorkspaceApp(client.req,client.user,{campaign:params(template)});
  await complete(client.user,app.id);
  const initial=workspace.demoPreview(client.user,app.id);
  assert.match(initial,/Fern &amp; Co/);
  assert.match(initial,/Built with Pine &amp; Ash · Powered by Overskill/);
  assert.doesNotMatch(initial,/Prefer clean forms|help@example/);
  await workspace.deployWorkspaceApp(client.req,client.user,app.id,app.jobId);
  await admin(owner.req,owner.user,{action:'settings',revision:2,settings:sample});
  assert.equal(workspace.demoPreview(client.user,app.id,true),initial);
  const revised=await workspace.generateWorkspaceApp(client.req,client.user,{
    appId:app.id,expectedJobId:app.jobId,campaign:params(template,{destination:'https://book.example.com/revised'}),
  });
  await complete(client.user,app.id);
  assert.match(workspace.demoPreview(client.user,app.id),/Built with June Studio · Powered by Overskill/);
  assert.equal(workspace.demoPreview(client.user,app.id,true),initial);
  await workspace.deployWorkspaceApp(client.req,client.user,app.id,revised.jobId);
  assert.equal(workspace.demoPreview(client.user,app.id,true),workspace.demoPreview(client.user,app.id));
});

test('one published quiz survives multiple draft edits and a restart until explicit replacement', async()=>{
  const owner=await demo('alice'), client=await demo('bob');
  const template=(await admin(owner.req,owner.user,publishQuiz(0,[client.user.id]))).templates[0];
  const original=await workspace.generateWorkspaceApp(client.req,client.user,{campaign:params(template)});
  const {id}=original;
  const published=()=>demoPage(client,id,'?published=1');
  await complete(client.user,id);
  const first=await (await demoPage(client,id)).text();
  assert.match(first,/book\.example\.com\/fern/);
  assert.equal((await published()).status,404);
  const receipt=await workspace.deployWorkspaceApp(client.req,client.user,id,original.jobId);
  assert.equal(receipt.publishedUrl,'/api/workspace/apps/'+id+'/preview?published=1');
  assert.ok(!receipt.unpublishedChanges);
  assert.ok(!('demoPublication' in receipt));
  assert.equal(await (await published()).text(),first);
  const {domains}=await changeDomain(client.req,client.user,id,{...addDomain,domain:'quiz.fern.test'});
  const previous=job=>readPreviousPublication(client.req,client.user,id,job);
  let current=original;
  for (const slug of ['summer','winter']) {
    current=await workspace.generateWorkspaceApp(client.req,client.user,{
      appId:id,expectedJobId:current.jobId,campaign:params(template,{destination:'https://offer.example.com/'+slug}),
    });
    assert.equal((await demoPage(client,id)).status,404);
    assert.equal(await (await published()).text(),first);
    const draft=await complete(client.user,id);
    assert.equal(draft.deployState,'idle');
    assert.equal(draft.unpublishedChanges,true);
    assert.equal(draft.publishedUrl,null);
    assert.deepEqual(await previous(draft.jobId),{simulated:true,url:receipt.publishedUrl,domains});
    assert.doesNotMatch(JSON.stringify(workspace.workspaceHome(client.user)),/demoPublication|book\.example\.com/);
    const rendered=await demoPage(client,id,'?revision='+encodeURIComponent(draft.updatedAt));
    assert.ok((await rendered.text()).includes('offer.example.com/'+slug));
    assert.equal(await (await published()).text(),first);
  }
  const db=restartStore(persistence.getCustomerStore());
  assert.equal(await (await published()).text(),first);
  assert.deepEqual(await previous(current.jobId),{simulated:true,url:receipt.publishedUrl,domains});
  const snapshot=db.getApp(client.user.id,id).demoPublication;
  assert.equal(snapshot.jobId,original.jobId);
  for (const key of ['messages','priorConfirmed','receipt','demoPublication','operationToken']) assert.ok(!(key in snapshot));
  const last=await (await demoPage(client,id)).text();
  assert.match(last,/offer\.example\.com\/winter/);
  assert.doesNotMatch(last,/summer|book\.example\.com/);
  const replacement=await workspace.deployWorkspaceApp(client.req,client.user,id,current.jobId);
  assert.equal(replacement.publishedUrl,receipt.publishedUrl);
  assert.ok(!replacement.unpublishedChanges);
  await assert.rejects(previous(current.jobId),domainError('workspace_changed'));
  assert.equal(await (await published()).text(),last);
  assert.equal(db.getApp(client.user.id,id).demoPublication.jobId,current.jobId);
  assert.doesNotMatch(JSON.stringify(db.getApp(client.user.id,id).demoPublication),/summer|book\.example\.com/);
});

test('a pre-snapshot published demo stays available and is captured before its first edit',async()=>{
  const client=await demo('bob');
  const app=await workspace.generateWorkspaceApp(client.req,client.user,{prompt:'My first schedule'});
  await complete(client.user,app.id);
  const db=persistence.getCustomerStore();
  const old=db.getApp(client.user.id,app.id);
  db.saveApp(client.user.id,{...old,deployState:'demo',publishedUrl:'/api/workspace/apps/'+app.id+'/preview?published=1'});
  const first=await (await demoPage(client,app.id,'?published=1')).text();
  assert.match(first,/My first schedule/);
  const owner=await demo('alice');
  await admin(owner.req,owner.user,{action:'settings',revision:0,settings:sample});
  assert.equal(await (await demoPage(client,app.id,'?published=1')).text(),first);
  await workspace.generateWorkspaceApp(client.req,client.user,{appId:app.id, expectedJobId:app.jobId,prompt:'Private new schedule'});
  await complete(client.user,app.id);
  assert.equal(await (await demoPage(client,app.id,'?published=1')).text(),first);
  assert.match(await (await demoPage(client,app.id)).text(),/Private new schedule/);
  assert.match(await (await demoPage(client,app.id)).text(),/Built with June Studio · Powered by Overskill/);
  assert.equal(workspace.workspaceHome(client.user).apps[0].unpublishedChanges,true);
  assert.equal(db.getApp(client.user.id,app.id).demoPublication.jobId,app.jobId);
});

test('published demo selectors cannot fall through to a draft or bypass client ownership',async()=>{
  const client=await demo('bob'), other=await demo('cara');
  const app=await workspace.generateWorkspaceApp(client.req,client.user,{prompt:examples[0].prompt});
  await complete(client.user,app.id);
  await workspace.deployWorkspaceApp(client.req,client.user,app.id,app.jobId);
  for (const query of ['?published=0','?published','?published=true','?published=1&published=1',
      '?revision=1&published=1','?published=1&draft=0','?other=1','?revision=']) {
    assert.equal((await demoPage(client,app.id,query)).status,400,query);
  }
  assert.equal((await demoPage(other,app.id,'?published=1')).status,404);
  assert.equal((await demoPage({cookie:''},app.id,'?published=1')).status,401);
  const first=await demoPage(client,app.id,'?published=1');
  assert.equal(first.status,200);
  assert.equal(first.headers.get('cache-control'),'no-store');
  assert.match(first.headers.get('content-security-policy'),/sandbox/);
  const page=await first.text();
  await workspace.generateWorkspaceApp(client.req,client.user,{appId:app.id, expectedJobId:app.jobId,prompt:examples[0].edit});
  await complete(client.user,app.id);
  assert.notEqual(await (await demoPage(client,app.id)).text(),page);
  assert.equal(await (await demoPage(client,app.id,'?published=1')).text(),page);
});

function activePublisher() {
  const actor = live();
  process.env.OPEN_OVERSKILL_OIDC_ISSUER=actor.user.issuer;
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID='89';
  provider.whiteLabelAccess=async()=>({ok:true,json:{version:1,team_id:89,plan:'ultra',status:'active',entitled:true,provisioning_enabled:true}});
  return actor;
}

test('publish binds the exact displayed job before readiness and rechecks the row after concurrent edits', async()=>{
  const publish = workspaceRoute('apps/[id]/deploy');
  const {db,user,req}=activePublisher();
  const app=readyApp(db,user);
  let lookups=0,posts=0;
  provider.deployTracked=async()=>{ posts++; return {ok:true,status:202,json:{tracking:'request-v1',deployment_id:88}}; };
  provider.getDeploymentStatus=async()=>{
    lookups++;
    if(lookups===1) db.saveApp(user.id,{...app,jobId:'job-revised',status:{...app.status,job_id:'job-revised'}});
    return {ok:true,json:{app_id:app.appId,capabilities:{deployment_tracking:'request-v1'}}};
  };
  const submit=async (input,status,code)=>{
    const request=new Request(origin+'/api/workspace/apps/'+app.id+'/deploy',{
      method:'POST',headers:receiptRequest(req,user).headers,body:JSON.stringify(input),
    });
    const result=await publish.POST(request,{params:Promise.resolve({id:app.id})});
    const data=await result.json();
    assert.equal(result.status,status,JSON.stringify(data));
    assert.equal(data.code,code);
    return data;
  };
  for(const input of [{},{expectedJobId:''},{expectedJobId:5},{expectedJobId:' '.repeat(2)},
     {expectedJobId:app.jobId,appId:app.id},{expectedJobId:'x'.repeat(161)}]){
    await submit(input,400,'invalid_publication');
  }
  await submit({expectedJobId:'other'},409,'stale_publication');
  assert.equal(lookups,0);
  await submit({expectedJobId:app.jobId},409,'workspace_changed');
  await submit({expectedJobId:app.jobId},409,'stale_publication');
  assert.equal(lookups,1); assert.equal(posts,0);
  assert.equal(db.getApp(user.id,app.id).deployState,'idle');
  for(let i=0;i<2;i++){
    const {app:result}=await submit({expectedJobId:'job-revised'},202);
    assert.equal(result.jobId,'job-revised'); assert.equal(result.deployState,'queued');
  }
  assert.equal(lookups,2); assert.equal(posts,1);
});

test('a prior publication cannot prove an edited build is live across restart or repeated receipt checks',async()=>{
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS='1';
  const {db,user,req}=activePublisher();
  const original=readyApp(db,user,{deployState:'published',deploymentId:86,publishedUrl:'https://previous.example.invalid/'});
  provider.generate=async()=>({ok:true,status:202,json:{app_id:original.appId,job_id:'changed'}});
  const edit=await workspace.generateWorkspaceApp(req,user,{appId:original.id, expectedJobId:original.jobId,prompt:'Change the booking link'});
  provider.getStatus=async()=>({ok:true,json:{...original.status,job_id:edit.jobId,app:{id:original.appId,
    name:'Saved',status:'published',production_url:original.publishedUrl,published_at:original.createdAt}}});
  provider.getMessages=async()=>({ok:true,json:{app_id:original.appId,job_id:edit.jobId,messages:[]}});
  const draft=await workspace.readWorkspaceApp(user,edit.id);
  assert.equal(draft.unpublishedChanges,true);
  assert.equal(draft.publishedUrl,null);
  assert.doesNotMatch(JSON.stringify(draft),/previous\.example|previousDeploymentId/);
  const reopened=restartStore(db);
  let savedKey, posts=0, id=86;
  provider.getDeploymentStatus=async()=>({ok:true,json:{app_id:original.appId,capabilities:{deployment_tracking:'request-v1'}}});
  provider.deployTracked=async(_,app,key)=>{
    savedKey=key;posts++;return {ok:true,status:202,json:{tracking:'request-v1',deployment_id:86}};
  };
  await assert.rejects(workspace.deployWorkspaceApp(req,user,edit.id,edit.jobId),{code:'deployment_unconfirmed'});
  const pending=reopened.getApp(user.id,edit.id);
  assert.equal(pending.previousDeploymentId,86);
  assert.equal(pending.deploymentId,undefined);
  provider.getOperationReceipt=async()=>operationReceipt('deploy',savedKey,pending.receipt.payloadSha256,{deployment_id:id});
  const recover=()=>workspace.reconcileWorkspaceApp(receiptRequest(req,user),user,edit.id);
  for(id of [85,86]) assert.equal((await recover()).state,'held');
  id=88;
  const accepted=await recover();
  assert.equal(accepted.state,'accepted'); assert.equal(accepted.app.publishedUrl,null);
  assert.equal(reopened.getApp(user.id,edit.id).deploymentId,88);
  assert.equal(posts,1);
});

test('production links need the matching worker attempt and matching HTTPS addresses',async()=>{
  const {db,user}=activePublisher();
  const app=readyApp(db,user,{deploymentId:89,deployState:'queued',previousDeploymentId:78});
  const url='https://result.example.invalid/';
  const proof={id:89,environment:'production',status:'deployed',attempt_id:90,production_url:url,deployed_at:app.createdAt};
  const read=(patch={},link=url,changes={})=>workspace.verifiedPublication({...app,...changes},{
    app_id:app.appId,deployment:{...proof,...patch},urls:{production:link}});
  assert.equal(read(),url);
  for(const attempt_id of [undefined,null,'90',89,88,0,-2,Number.MAX_SAFE_INTEGER+1]) assert.equal(read({attempt_id}),null);
  for(const production_url of [undefined,null,'','https://different.example.invalid/'])assert.equal(read({production_url}),null);
  for(const link of ['http://example.invalid/','/preview','https://name:pass@example.invalid/']) assert.equal(read({production_url:link},link),null);
  assert.equal(read({},url,{previousDeploymentId:89}),null);
  assert.equal(read({deployed_at:'unknown'}),null);
  assert.equal(read({environment:'preview'}),null);
  assert.equal(read({status:'verifying'}),null);
});

test('an edit that reuses the prior job cannot bypass the publication revision check',async()=>{
  const {db,user,req}=activePublisher();
  const app=readyApp(db,user);
  provider.generate=async()=>({ok:true,status:202,json:{app_id:app.appId,job_id:app.jobId}});
  await assert.rejects(workspace.generateWorkspaceApp(req,user,{appId:app.id, expectedJobId:app.jobId,prompt:'Update'}),{code:'submission_unconfirmed'});
  const saved=db.getApp(user.id,app.id);
  assert.equal(saved.submissionState,'unknown'); assert.equal(saved.jobId,null);
  await assert.rejects(workspace.deployWorkspaceApp(req,user,app.id,app.jobId),{code:'stale_publication'});
});

test('answer links stay on the client copy through withdrawal, restart and a deliberate reset', async () => {
  const a=await demo('alice'), b=await demo('bob'), c=await demo('cara');
  const owner=body=>admin(a.req,a.user,body);
  const tpl=(await owner(publishQuiz(0))).templates[0];
  const routes=[{cta:'Choose a package',destination:'https://offer.example.com/design'},null];
  const build=(campaign,app)=>workspace.generateWorkspaceApp(b.req,b.user,{
    campaign,...(app && {appId:app.id,expectedJobId:app.jobId})});
  const app=await build(params(tpl,{routes}));
  await complete(b.user,app.id);
  assert.deepEqual(app.campaign.routes,routes);
  for(const report of [await owner(),await workspace.workspaceLibrary(c.req,c.user),workspace.workspaceHome(c.user)]) {
    assert.doesNotMatch(JSON.stringify(report),/offer.example|Choose a package|book.example|Fern & Co/);
  }
  const file=serializeQuizFile(app.campaign);
  assert.deepEqual(parseQuizFile(new TextEncoder().encode(file)),quiz);
  const html=workspace.demoPreview(b.user,app.id);
  assert.match(html,/Choose a package/);
  assert.match(html,/route-0/);
  assert.match(html,/book.example.com\/fern/);
  assert.doesNotMatch(html,/<a\s|<script|<form\b|href=|src=/i);
  await owner({action:'withdraw',revision:1,id:tpl.id,version:tpl.version});
  const restored=new persistence.CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR,'demo');
  try {
    assert.deepEqual(restored.getApp(b.user.id,app.id).campaign.routes,routes);
    assert.equal(restored.getApp(c.user.id,app.id),undefined);
  } finally {restored.close()}
  await assert.rejects(build(params(tpl),app),{code:'stale_campaign'});
  const cleared=await build(params(tpl,{routes:[null,null]}),app);
  assert.equal('routes' in cleared.campaign,false);
  await complete(b.user,app.id);
  assert.doesNotMatch(workspace.demoPreview(b.user,app.id),/offer.example|Choose a package/);
  assert.equal((await owner()).members.find(m=>m.id===b.user.id).builds,2);
});

test('custom buttons reject malformed, unsafe or misaligned answer lists before a build is saved', async () => {
  const a=await demo('alice'), b=await demo('bob');
  const save=body=>admin(a.req,a.user,body);
  const ok={cta:'Schedule now',destination:'https://book.example.com/hello'};
  await assert.rejects(save(publishQuiz(0,null,{...quiz,routes:[null,ok]})),{status:400});
  const tpl=(await save(publishQuiz(0))).templates[0];
  const attempt=routes=>workspace.generateWorkspaceApp(b.req,b.user,{campaign:params(tpl,{routes})});
  for (const routes of [null,[],[ok],[ok,null,ok],Array(6).fill(null),{0:ok},[true,null],[{},null],
    [null,{...ok,username:'shared'}],[ok,{cta:'missing'}],[ok,{destination:ok.destination}],
    ...['','a'.repeat(43),'Link\nHere','<a>Visit','user@example.com','https://example.com','secret:abc'].map(cta=>[null,{...ok,cta}]),
    ...['https://abc.test/#fragment','https://abc.test/path?key=abc','https://abc.test:8443','https://user:pass@abc.test',
      'https://abc.test/sk-proj-'+'x'.repeat(20),'http://abc.test','javascript:void(0)','https://localhost'].map(destination=>[{...ok,destination},null])]) {
    await assert.rejects(attempt(routes),{status:400});
  }
  assert.equal((await save()).members.find(m=>m.id===b.user.id).builds,0);
  assert.equal(workspace.workspaceHome(b.user).apps.length,0);
});

test('conversation uses the exact links on each build, including an old single-link brief and restored defaults', () => {
  const {buildBrief,campaignRequestText}=require(path.join(out,'campaigns.js'));
  const base={...quiz,...params({id:'450102c6-8329-42d3-9cc7-e33ee02aecad',version:2})};
  const choice={cta:'Show designs',destination:'https://offers.example.com/intro'};
  const routed={...base,routes:[choice,null]};
  const first=buildBrief(base,false), second=buildBrief(routed,true);
  const reset=buildBrief({...base,routes:[null,null]},true);
  assert.ok(!first.includes('routes'));
  assert.deepEqual(JSON.parse(second.split('\n').at(-1)).routes,routed.routes);
  assert.match(second,/For null use the top-level cta/);
  assert.match(reset,/Replace all earlier button routing/);
  const expected='Design · Show designs → https://offers.example.com/intro\nLaunch · Book a call → https://book.example.com/fern';
  for(const saved of [base,routed]){
    assert.ok(campaignRequestText(second,saved).endsWith(expected));
    for(const single of [first,reset]) {
      const displayed=campaignRequestText(single,saved);
      assert.match(displayed,/Book a call → https:\/\/book.example.com\/fern$/);
      assert.doesNotMatch(displayed,/offers.example|routes|configuration/);
    }
    const altered=second.replace('Show designs','<a>Link');
    assert.equal(campaignRequestText(altered,saved),altered);
  }
});

test('quiz history keeps each turn’s answers, buttons and links after a template update', () => {
  const {buildBrief,campaignRequestText}=require(path.join(out,'campaigns.js'));
  const special={cta:'Show designs',destination:'https://offers.example.com/intro'};
  const first={...quiz,...params({id:'450102c6-8329-42d3-9cc7-e33ee02aecad',version:1}),routes:[special,null]};
  const revised={...first,version:2,headline:'Choose a next step',cta:'Check times',
    choices:[...first.choices].reverse(),routes:[null,special],destination:'https://book.example.com/new'};
  const {quizBrief}=require(path.join(out,'campaigns.js'));
  const before=buildBrief(first,false),after=buildBrief(revised,true);
  const history=[quizBrief(before,first.title),quizBrief(after,revised.title)];
  const text=campaignRequestText(before,revised,history);
  assert.equal(text,[
    'Create “Service finder” for Fern & Co.',
    'Use the iris accent. Ask “What do you need?”',
    'Design · Show designs → https://offers.example.com/intro',
    'Launch · Book a call → https://book.example.com/fern',
  ].join('\n'));
  const more={...revised,title:'Another quiz',choices:[...revised.choices,{label:'Talk',result:'Arrange a call.'}]};
  assert.equal(campaignRequestText(after,more,history),[
    'Update “Service finder” for Fern & Co.',
    'Use the iris accent. Ask “What do you need?”',
    'Launch · Check times → https://book.example.com/new',
    'Design · Show designs → https://offers.example.com/intro',
  ].join('\n'));
  assert.equal(campaignRequestText(before,revised),before);
  for(const raw of [before.slice(before.lastIndexOf('\n')+1),before+' ',after.replace('Check times','Talk to us'),
      after.replace('book.example.com','other.example.com'),'Can you change this? '+after,before.slice(0,-1)]) {
    assert.equal(campaignRequestText(raw,revised,history),raw);
  }
  for(const invalid of [before.slice(0,-1),before.replace('Design','<Design>'),before.replace('Launch','Design'),
      before.replace('Show designs','<Link>'),before.replace('https://book','http://book')]) {
    assert.equal(campaignRequestText(invalid,revised,[quizBrief(invalid,first.title)]),invalid);
  }
});

test('quiz chat accepts client questions and preserves ordinary text and legacy turns across a revision',()=>{
  const {db,user}=live();
  const {buildBrief,quizBrief,quizHistory}=require(path.join(out,'campaigns.js'));
  const campaign={...quiz,...params({id:'450102c6-8329-42d3-9cc7-e33ee02aecad',version:1}),
    question:'When is your {event} at studio.example?'};
  const sent=buildBrief(campaign,false);
  const entry=quizBrief(sent,campaign.title);
  const messages=[{id:10,role:'user',content:sent},{id:11,role:'assistant',content:sent}];
  const prior=readyApp(db,user,{campaign,messages});
  const revised={...campaign,version:2,title:'New title',choices:[...campaign.choices].reverse()};
  const next=quizBrief(buildBrief(revised,true),revised.title);
  const first=quizHistory(undefined,entry);
  const old=quizHistory(prior,next);
  const fresh=quizHistory({...prior,quizBriefs:first},next);
  assert.deepEqual(old,fresh);
  assert.deepEqual(first,[entry]);
  assert.equal(first[0].messageId,undefined);
  const display=(copy,refs,extra=[])=>workspace.publicWorkspaceApp({
    ...prior, campaign:copy,quizBriefs:refs,messages:[...messages,...extra],
  }).messages.map(m=>m.content);
  const rendered=display(campaign,first);
  assert.ok(rendered[0].includes('Ask “When is your {event} at studio.example?”'));
  assert.equal(rendered[1],sent);
  const pasted=[{id:12,role:'user',content:sent},{id:13,role:'user',content:sent.replace('fern','ivy')}];
  assert.deepEqual(display(revised,fresh,pasted),[...rendered,...pasted.map(m=>m.content)]);
  assert.deepEqual(display(revised,[next]),[sent,sent]);
  assert.deepEqual(quizHistory({...prior,campaign:revised},next),[next]);
  assert.deepEqual(quizHistory({...prior,quizBriefs:fresh}),fresh);
  let retained=[];
  for(let i=0;i<101;i++) retained=quizHistory({messages:[],campaign,quizBriefs:retained},quizBrief(sent+String(i),campaign.title));
  assert.equal(retained.length,100);
  assert.equal(retained[0].hash,quizBrief(sent+'1',campaign.title).hash);
  assert.ok(!JSON.stringify(retained).includes('https://'));
});

test('rejected quiz edits restore the exact prior conversation and discard the new request reference',async()=>{
  process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS='1';
  const {db,user,req}=activePublisher();
  const {buildBrief,quizBrief}=require(path.join(out,'campaigns.js'));
  const original=params({id:'450102c6-8329-42d3-9cc7-e33ee02aecad',version:1});
  const campaign={...quiz,...original};
  const sent=buildBrief(campaign,false);
  const prior=readyApp(db,user,{campaign,quizBriefs:[quizBrief(sent,campaign.title)],
    messages:[{role:'user',id:73,content:sent}]});
  const before=workspace.publicWorkspaceApp(prior);
  provider.generate=async(_,input,key)=>{
    const pending=db.getApp(user.id,prior.id);
    assert.equal(pending.quizBriefs.length,2);
    assert.equal(pending.quizBriefs[0].messageId,73);
    assert.deepEqual(pending.quizBriefs[1],quizBrief(input.prompt,campaign.title));
    const {json}=operationReceipt('edit',key,pending.receipt.payloadSha256,{state:'rejected',app_id:input.appId});
    return {ok:false,status:422,json};
  };
  await assert.rejects(workspace.generateWorkspaceApp(req,user,{
    appId:prior.id,expectedJobId:prior.jobId,campaign:{...original,question:'Which day?'},
  }),{status:422,code:'build_rejected'});
  const restored=db.getApp(user.id,prior.id);
  assert.deepEqual(restored,prior);
  assert.deepEqual(workspace.publicWorkspaceApp(restored),before);
  assert.equal('quizBriefs' in before,false);
});

test('agency pilot exposes the current approval after a receipt refresh and refuses an untracked build', async t=>{
  const {buyer,allowBuild,build,receipt,calls,limits} = supervisedAgency(t,true);
  await allowBuild();
  const db = persistence.getCustomerStore();
  const check = async()=> (await purchaseRoute.GET(buyer.req)).json();
  const payment = provider.getCreatorPackPurchase;
  provider.getCreatorPackPurchase = async()=>({ok:false,status:503,json:{}});
  assert.equal((await check()).supervised.build,'closed');
  provider.getCreatorPackPurchase = payment;
  assert.equal((await check()).supervised.build,'one');
  const local = {id:crypto.randomUUID(),userId:buyer.user.id,appId:'',requestId:crypto.randomUUID()};
  assert.throws(()=>db.reserveBuild(buyer.user.id,local),{code:'supervised_build_closed'});
  for(const bad of [{teamId:22},{kind:'edit'},{bindingId:3}]) {
    assert.throws(()=>db.reserveBuild(buyer.user.id,local,undefined,
      ()=>({teamId:21,bindingId:1,kind:'build',payloadSha256:'a'.repeat(64),...bad})),{code:'supervised_build_closed'});
  }
  assert.equal((await limits()).supervised.build,'one');
  for(const field of ['required_preview','required_model_policy','requiredModelPolicy','requiredPreview']){
    assert.equal((await build(buyer,{[field]:'fake'})).status,400);
  }
  Object.assign(receipt,{purchase_status:'refunded',credits_granted:false});
  await supervisedRefusal(build(),'build');
  assert.equal((await check()).supervised.build,'closed');
  assert.equal(calls.builds.length,0);
});

for (const status of [402,422]) {
  test('agency first-build decline persists only for the buyer after a '+status+' refusal',async t=>{
    const {buyer,peer,db,allowBuild,build,limits,latest,calls,receipt} = supervisedAgency(t,true);
    await allowBuild();
    const requestId = crypto.randomUUID();
    let writes=0;
    provider.generate=async()=>{writes++;return {ok:false,status,json:{}}};
    const failed = await build(buyer,{requestId});
    const error=await failed.json();
    assert.equal(failed.status,status);
    assert.equal(error.code,'build_rejected');
    assert.doesNotMatch(JSON.stringify(error),/before submitting again/);
    assert.equal(db.declinedBuild(buyer.user.id,requestId),null);
    assert.equal((await limits()).supervised.buildDeclined,true);
    restartStore(db);
    const home=await (await homeRoute.GET(buyer.req)).json();
    assert.equal(home.apps.length,0);
    assert.deepEqual(home.limits.supervised,{checkout:'used',build:'used',buildDeclined:true});
    assert.ok(!JSON.stringify(home.limits).includes(requestId));
    const slots=persistence.getCustomerStore().invitationReport();
    assert.equal(slots.find(s=>s.memberId===buyer.user.id).quizShortcutHeld,true);
    assert.equal('quizShortcutHeld' in slots.find(s=>s.memberId===peer.user.id),false);
    assert.ok(!JSON.stringify(slots).includes(requestId) && !JSON.stringify(slots).includes(receipt.id));
    assert.equal('buildDeclined' in (await limits(peer)).supervised,false);
    assert.equal((await latest()).receiptId,receipt.id);
    await supervisedRefusal(build(),'build');
    assert.equal(writes,1);
    assert.equal(calls.orders.length,1);
  });
}

for(const terminal of ['accepted','rejected']) {
  test('agency pilot keeps the single Lite attempt spent across a lost reply and '+terminal+' receipt',async t=>{
    const {generationBody,payloadHash}=require(path.join(out,'operation-receipt.js'));
    const {buyer,peer,build,allowBuild,limits,calls} = supervisedAgency(t,true);
    await allowBuild();
    let key,body,writes=0;
    provider.generate=async(session,input,ref)=>{
      writes++;
      key=ref;
      body=generationBody(input);
      return {ok:false,status:503,json:{}};
    };
    const results=await Promise.all([build(),build()]);
    assert.deepEqual(results.map(r=>r.status).sort(),[403,502]);
    assert.equal(writes,1);
    assert.equal(body.ai_model,'overskill-lite');
    assert.equal(body.thinking_effort,'low');
    assert.equal(body.required_preview,'inline_v1');
    assert.equal(body.required_model_policy,'lite_low_v1');
    const digest=payloadHash('build',undefined,body);
    for(const k of ['required_preview','required_model_policy']) {
      assert.notEqual(payloadHash('build',undefined,{...body,[k]:undefined}),digest);
    }
    const [pending]=persistence.getCustomerStore().listApps(buyer.user.id);
    assert.equal(pending.receipt.payloadSha256,digest);
    assert.ok(key && !JSON.stringify(pending).includes(key));
    t.mock.timers.tick(500);
    restartStore(persistence.getCustomerStore());
    const read=async(client=buyer)=>reconcileRoute.POST(client.post('apps/'+pending.id+'/reconcile',{}),
      {params:Promise.resolve({id:pending.id})});
    let reads=0;
    provider.getOperationReceipt=async(session,kind,saved)=>{
      reads++;
      assert.equal(session.id,buyer.user.id);
      assert.equal(kind,'build');
      assert.equal(saved,key);
      return operationReceipt(kind,saved,digest,reads===1 ? {team_id:22} : {state:terminal});
    };
    assert.equal((await read(peer)).status,404);
    assert.equal((await (await read()).json()).state,'held');
    assert.equal('buildDeclined' in (await limits()).supervised,false);
    assert.equal((await (await read()).json()).state,terminal);
    assert.equal(reads,2);
    restartStore(persistence.getCustomerStore());
    const check=await limits();
    assert.equal(check.builds,0);
    assert.equal(check.apps,terminal==='accepted'?1:0);
    assert.deepEqual(check.supervised,{checkout:'used',build:'used',...(terminal==='rejected' && {buildDeclined:true})});
    assert.equal('buildDeclined' in (await limits(peer)).supervised,false);
    await supervisedRefusal(build(),'build');
    await supervisedRefusal(build(peer),'build');
    assert.equal(calls.orders.length,1);
    assert.equal(writes,1);
  });
}

// Only the remote transport is a fixture. The buyer, grant, receipt, build
// and later revisions all go through the same store and routes as the UI.
const stageDeploy = workspaceRoute('apps/[id]/deploy');
const stageJob = stage => stage === 'edit' ? 'first-job' : 'second-job';
const reviewedPreview = Object.freeze({previewVerificationId:731,sourceDigest:receiptHash('reviewed app files')});
const publishApproval = {expectedPreviewVerificationId:reviewedPreview.previewVerificationId,
  expectedSourceDigest:reviewedPreview.sourceDigest};
const reviewedDeployBody = {expected_job_id:'second-job',expected_preview_verification_id:'731',
  expected_source_digest:reviewedPreview.sourceDigest,track_deployment:true};
const deploymentDigest = body => require(path.join(out,'operation-receipt.js')).payloadHash('deploy','first-app',body);
async function reviewedAgency(t,lifetime=10_000,firstBuild=pilot=>pilot.build()) {
  const pilot = supervisedAgency(t,true);
  const {buyer,allowBuild,authorize,receipt,build,limits} = pilot;
  const order = await allowBuild();
  const writes=[], previews=[];
  const url='https://campaign.example.invalid/';
  const appId='first-app';
  const result = (json,status=200)=>({ok:true,status,json});
  provider.generate=async(session,input,key)=>{
    writes.push({user:session.id,kind:input.appId?'edit':'build',input,key});
    return result({app_id:appId,job_id:input.appId?'second-job':'first-job'},202);
  };
  provider.getApp=async()=>result({id:appId,ai_model:'overskill-lite'});
  provider.getStatus=async(_,job_id)=>result({app_id:appId,job_id,status:'completed',progress:100});
  provider.getMessages=async(_,job_id)=>result({app_id:appId,job_id,messages:[]});
  provider.getDeploymentStatus=async(_,id,attempt)=>result({app_id:id,capabilities:{deployment_tracking:'request-v1'},
    ...(attempt ? {deployment:{id:attempt,attempt_id:attempt+1,environment:'production',status:'deployed',
      production_url:url,deployed_at:new Date().toISOString()},urls:{production:url}} : {})});
  provider.deployTracked=async(session,input,key,body)=>{
    writes.push({user:session.id,kind:'deploy',input,key,body});
    return result({tracking:'request-v1',deployment_id:88},202);
  };
  const submitBy=Date.now()+lifetime;
  const timing={window:{submitBy,expiresAt:submitBy+900_000},approvalDeadline:Date.now()+30_000};
  t.mock.method(require(path.join(out,'draft-origin.js')),'draftFile',async(target,path,method,valid,expected,report)=>{
    if (expected) report?.(timing.window);
    previews.push([target.appId,target.jobId,target.key,path,method,expected]);
    if(!valid()) throw new PilotError(409,'draft_unavailable','Preview unavailable');
    return {status:200};
  });
  const first=await firstBuild(pilot);
  assert.equal(first.status,202);
  const {id}=(await first.json()).app;
  const read=()=>workspace.readWorkspaceApp(buyer.user,id);
  const approve=(stage,changes={})=>authorize({receiptId:receipt.id,stage,appId,expectedJobId:stageJob(stage),
    previewReviewed:true,...(stage==='publish'?publishApproval:{}),...changes});
  const edit=(client=buyer,changes={})=>build(client,{appId:id,expectedJobId:'first-job',prompt:'Add a booking form',...changes});
  const endpoint=(route,action,client,body)=>route.POST(client.post('apps/'+id+'/'+action,body),{params:Promise.resolve({id})});
  // The real private listener handshake and the first GET are covered in
  // the hosted browser tests. Here the application still checks session scope.
  const reference=randomBytes(32).toString('base64url');
  const bridge=Symbol.for('open-overskill.draft-listener.v1');
  const prior=process[bridge];
  process[bridge]={reviewed:(session,project,job,ref)=>session===auth.draftSessionHash(buyer.req) &&
    project===id && job==='second-job' && reference===ref ? timing : undefined};
  t.after(()=>{if(prior) process[bridge]=prior; else delete process[bridge];});
  const publish=(client=buyer,changes={})=>endpoint(stageDeploy,'deploy',client,{expectedJobId:'second-job',reviewRef:reference,...changes});
  const reconcile=(client=buyer)=>endpoint(reconcileRoute,'reconcile',client,{});
  const continuation=async(client=buyer)=>(await limits(client)).supervised.continuation;
  const restart=()=>restartStore(persistence.getCustomerStore());
  const prepare=async stage=>{
    assert.equal((await read()).status.status,'completed');
    if(stage==='publish'){
      approve('edit');
      assert.equal((await edit()).status,202);
      assert.equal((await read()).jobId,'second-job');
    }
    approve(stage);
    restart();
    assert.deepEqual(await continuation(),{stage,appId:id,expectedJobId:stageJob(stage),state:'one'});
  };
  return {...pilot,order,writes,previews,url,id,read,approve,edit,publish,reconcile,continuation,restart,prepare,timing};
}

test('supervised agency keeps each one-time approval after refusing practice links',async t=>{
  let original;
  const trial=await reviewedAgency(t,10_000,async({db,owner,buyer,build,limits,calls})=>{
    db.updateOperator(owner.id,db.operatorSettings().revision,publishQuiz(0,[buyer.user.id]));
    original=quizPersonalization(db.templates()[0]);
    const requestId=crypto.randomUUID();
    const submit=campaign=>build(buyer,{prompt:undefined,requestId,campaign});
    const before=await limits(), reads=calls.reads.length;
    assert.equal(before.supervised.build,'one');
    await refusedDemoDestination(await submit({...original,destination:'https://sample.example/calendar'}));
    assert.equal(calls.reads.length,reads);
    assert.deepEqual(await limits(),before);
    assert.deepEqual(db.listApps(buyer.user.id),[]);
    return submit(original);
  });
  const {buyer,peer,read,approve,edit,publish,continuation,limits,calls,writes,previews,restart,id,url}=trial;
  assert.equal((await read()).status.status,'completed');
  approve('edit');
  const edited={...original,routes:[null,{cta:'Review the offer',destination:'https://funnel.example.com/spring'}]};
  const sampleRoute={cta:'Review the offer',destination:'https://go.sample.example/offer'};
  const requestId=crypto.randomUUID();
  const revise=campaign=>edit(buyer,{prompt:undefined,requestId,campaign});
  const refuse=async(stage,submit)=>{
    const before=await continuation(), reads=calls.reads.length, checks=previews.length;
    assert.deepEqual(before,{stage,appId:id,expectedJobId:stageJob(stage),state:'one'});
    await refusedDemoDestination(await submit());
    assert.equal(calls.reads.length,reads);
    assert.equal(previews.length,checks);
    assert.deepEqual(await continuation(),before);
  };
  await refuse('edit',()=>revise({...edited,routes:[null,sampleRoute]}));
  assert.equal((await revise(edited)).status,202);
  assert.equal((await read()).jobId,'second-job');
  approve('publish');
  const db=restart();
  const saved=db.getApp(buyer.user.id,id);
  assert.deepEqual(saved.campaign.routes,edited.routes);
  // Simulate reading a legacy copy on the publication route. Keep the
  // actual reviewed edit and its approval unchanged on disk.
  const getApp=db.getApp.bind(db);
  const legacy=t.mock.method(db,'getApp',(userId,appId)=>userId===buyer.user.id && appId===id
    ? {...saved,campaign:{...saved.campaign,routes:[null,sampleRoute]}} : getApp(userId,appId));
  try { await refuse('publish',()=>publish()); }
  finally { legacy.mock.restore(); }
  assert.equal((await publish()).status,202);
  restart();
  const published=await read();
  assert.equal(published.deployState,'published');
  assert.equal(published.publishedUrl,url);
  assert.deepEqual(published.campaign.routes,edited.routes);
  await supervisedRefusal(publish(),'publish');
  assert.equal(calls.orders.length,1);
  assert.deepEqual(writes.map(w=>w.kind),['build','edit','deploy']);
  assert.ok(writes.every(w=>w.user===buyer.user.id));
  for(const [i,expected] of [original,edited].entries()){
    const brief=JSON.parse(writes[i].input.prompt.split('\n').at(-1));
    assert.equal(brief.destination,expected.destination);
    assert.deepEqual(brief.routes,expected.routes);
  }
  assert.deepEqual(writes[2].body,reviewedDeployBody);
  assert.equal((await limits()).builds,2);
  assert.equal((await limits(peer)).builds,0);
});

test('agency continuation never upgrades a checkout, a receipt alone or a legacy attempt into an edit',async t=>{
  const {buyer,receipt,allowBuild,authorize,build,calls,limits}=supervisedAgency(t,true);
  await allowBuild();
  const target={receiptId:receipt.id,stage:'edit',appId:'first-app',expectedJobId:'first-job',previewReviewed:true};
  authorize(target);
  assert.deepEqual((await limits()).supervised,{checkout:'used',build:'closed'});
  await supervisedRefusal(build(),'build');
  // A legacy UUID marker spent the attempt but cannot prove the app it made.
  const db=persistence.getCustomerStore();
  const prior=readyApp(db,buyer.user,{id:crypto.randomUUID(),appId:target.appId,jobId:target.expectedJobId,
    status:{app_id:target.appId,job_id:target.expectedJobId,status:'completed',progress:100}});
  assert.ok(db.claimOperation(buyer.user.id,'supervised-build-v1'));
  restartStore(db);
  assert.deepEqual((await limits()).supervised,{checkout:'used',build:'used'});
  await supervisedRefusal(build(buyer,{appId:prior.id,expectedJobId:prior.jobId}),'build');
  assert.equal(calls.builds.length,0);
});

test('agency continuation authorizes one reviewed Lite edit, then one exact publication with separate approval',async t=>{
  const {buyer,peer,order,receipt,calls,build,buy,approve,read,id,edit,publish,limits,restart,continuation,writes,previews,url}
    = await reviewedAgency(t);
  approve('edit');
  assert.equal(await continuation(),undefined,'queued build');
  assert.equal((await read()).status.status,'completed');
  approve('publish',{expectedJobId:'first-job'});
  assert.equal(await continuation(),undefined,'cannot skip the edit');
  await supervisedRefusal(publish(buyer,{expectedJobId:'first-job'}),'publish');
  for (const stage of ['edit','publish']) {
    const action=stage==='edit'?edit:publish;
    approve(stage);
    restart();
    const expected={stage,appId:id,expectedJobId:stageJob(stage),state:'one'};
    assert.deepEqual((await limits()).supervised,{checkout:'used',build:'used',continuation:expected});
    assert.deepEqual((await limits(peer)).supervised,{checkout:'closed',build:'closed'});
    await supervisedRefusal(build(),'build');
    await supervisedRefusal(buy(buyer,order.id),'purchase');
    await assert.rejects(changeDomain(buyer.req,buyer.user,id,addDomain),{code:'supervised_publish_closed'});
    assert.ok([403,404].includes((await action(peer)).status));
    assert.equal((await action(buyer,{expectedJobId:'stale-job'})).status,409);
    assert.deepEqual(await continuation(),expected);
    assert.equal(writes.length,stage==='edit'?1:2);
    const before=calls.reads.length;
    const requestIds=[crypto.randomUUID(),crypto.randomUUID()];
    const responses=await Promise.all(requestIds.map(requestId=>action(buyer,stage==='edit'?{requestId}:{})));
    assert.deepEqual(responses.map(r=>r.status).sort(),[202,403]);
    assert.ok(calls.reads.length>before);
    assert.deepEqual(calls.reads.at(-1),[buyer.user.id,receipt.id,false]);
    assert.deepEqual(previews.at(-1),['first-app',stageJob(stage),'fixture-key-0','/','HEAD',
      stage==='publish'?reviewedPreview:undefined]);
    t.mock.timers.tick(500);
    restart();
    const next=await read();
    assert.equal(next.id,id);
    assert.equal(next.jobId,'second-job');
    if(stage==='edit'){
      assert.equal(next.deployState,'idle');
      assert.equal(next.publishedUrl,null);
      await supervisedRefusal(publish(),'publish');
      const replay=await edit(buyer,{requestId:requestIds[responses.findIndex(r=>r.status===202)]});
      assert.equal(replay.status,409);
      assert.equal((await replay.json()).code,'build_already_requested');
      approve('edit',{expectedJobId:'second-job'});
      await supervisedRefusal(edit(buyer,{expectedJobId:'second-job'}),'build');
    } else {
      assert.equal(next.deployState,'published');
      assert.equal(next.publishedUrl,url);
      assert.equal(await continuation(),undefined);
      await supervisedRefusal(publish(),'publish');
    }
  }
  assert.equal(calls.orders.length,1);
  assert.deepEqual(writes.map(w=>w.kind),['build','edit','deploy']);
  assert.ok(writes.every(w=>w.user===buyer.user.id && w.key));
  assert.equal(new Set(writes.map(w=>w.key)).size,3);
  assert.equal(writes[1].input.appId,'first-app');
  assert.equal(writes[2].input,'first-app');
  assert.deepEqual(writes[2].body,reviewedDeployBody);
  assert.ok(Object.isFrozen(writes[2].body));
  for(const {input} of writes.slice(0,2)){
    assert.equal(input.requestedModel,'overskill-lite');
    assert.equal(input.thinkingEffort,'low');
    assert.equal(input.requiredPreview,'inline_v1');
    assert.equal(input.requiredModelPolicy,'lite_low_v1');
    assert.equal(input.attribution.partner,'june-studio');
  }
});

for (const event of ['unknown','changed','missing on recheck','expired at click','expired during recheck']) {
  test('agency review deadline '+event+' keeps the saved app, receipt and one publish attempt',async t=>{
    const {prepare,publish,writes,timing,id,buyer,continuation,previews,restart,limits}=await reviewedAgency(t,250);
    await prepare('publish');
    const before=persistence.getCustomerStore().getApp(buyer.user.id,id);
    const calls=previews.length, count=(await limits()).builds;
    if(event==='unknown') timing.window=null;
    if(event==='expired at click') t.mock.timers.tick(251);
    if(['missing on recheck','changed','expired during recheck'].includes(event)) {
      const draft=require(path.join(out,'draft-origin.js'));
      draft.draftFile.mock.mockImplementationOnce(async(_target,_path,method,valid,expected,report)=>{
        assert.equal(method,'HEAD');
        assert.deepEqual(expected,reviewedPreview);
        assert.ok(valid());
        if(event==='expired during recheck')t.mock.timers.tick(251);
        if(event==='changed') report({...timing.window, submitBy:timing.window.submitBy+1000, expiresAt:timing.window.expiresAt+1000});
        else if(event==='expired during recheck') report(timing.window);
        return {status:200};
      });
    }
    const result=await publish();
    assert.equal(result.status,409);
    assert.equal((await result.json()).code,'stale_publication');
    if(event==='unknown'||event==='expired at click')assert.equal(previews.length,calls);
    assert.deepEqual(writes.map(w=>w.kind),['build','edit']);
    assert.equal((await limits()).builds,count);
    assert.deepEqual(restart().getApp(buyer.user.id,id),before);
    assert.equal((await continuation()).state,'one');
  });
}

test('agency review deadline allows the exact final instant once and preserves the original receipt after expiry',async t=>{
  const {prepare,publish,writes,read,continuation}=await reviewedAgency(t,250);
  await prepare('publish');
  t.mock.timers.tick(250);
  assert.equal((await publish()).status,202);
  t.mock.timers.tick(100);
  assert.equal(await continuation(),undefined);
  await supervisedRefusal(publish(),'publish');
  assert.equal((await read()).deployState,'published');
  assert.deepEqual(writes.map(w=>w.kind),['build','edit','deploy']);
  assert.deepEqual(writes.at(-1).body,reviewedDeployBody);
});

test('agency publication requires a complete host approval and rejects browser-supplied proof',async t=>{
  const {prepare,approve,publish,writes,previews,buyer,continuation}=await reviewedAgency(t);
  await prepare('publish');
  for(const changes of [
    {expectedPreviewVerificationId:undefined,expectedSourceDigest:undefined},
    ...[undefined,0,-1,2.5,Number.MAX_SAFE_INTEGER+1,'731'].map(expectedPreviewVerificationId=>({expectedPreviewVerificationId})),
    ...[undefined,'a'.repeat(63),'A'.repeat(64),'z'.repeat(64)].map(expectedSourceDigest=>({expectedSourceDigest})),
  ]){
    approve('publish',changes);
    assert.throws(()=>persistence.getCustomerStore(),{code:'invalid_supervised_pilot'});
  }
  approve('edit',publishApproval);
  assert.throws(()=>persistence.getCustomerStore(),{code:'invalid_supervised_pilot'});
  approve('publish');
  const before=previews.length;
  for (const reviewRef of [undefined,'a'.repeat(43)]) {
    const response=await publish(buyer,{reviewRef});
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'stale_publication');
  }
  for(const field of ['expectedPreviewVerificationId','expectedSourceDigest',
    'expected_preview_verification_id','expected_source_digest']){
    const response=await publish(buyer,{[field]:publishApproval[field]??reviewedDeployBody[field]});
    assert.equal(response.status,400);
    assert.equal((await response.json()).code,'invalid_publication');
  }
  assert.equal(previews.length,before);
  assert.equal((await continuation()).state,'one');
  assert.equal(writes.length,2);
});

test('agency publication refuses a replaced preview or changed files on the same edit job before reservation',async t=>{
  const {prepare,approve,publish,writes,buyer,id,continuation}=await reviewedAgency(t);
  await prepare('publish');
  const before=persistence.getCustomerStore().getApp(buyer.user.id,id);
  const draft=require(path.join(out,'draft-origin.js'));
  // The host still authorizes an earlier review. Core now serves reviewedPreview.
  for(const changed of [{previewVerificationId:730},{sourceDigest:receiptHash('earlier app files')}]){
    const approved={...reviewedPreview,...changed};
    approve('publish',{expectedPreviewVerificationId:approved.previewVerificationId,expectedSourceDigest:approved.sourceDigest});
    let checked;
    draft.draftFile.mock.mockImplementationOnce(async(target,path,method,valid,expected)=>{
      checked={job:target.jobId,path,method,valid:valid(),expected};
      if(expected && (expected.previewVerificationId!==reviewedPreview.previewVerificationId ||
          expected.sourceDigest!==reviewedPreview.sourceDigest)) {
        throw new PilotError(409,'draft_unavailable','The reviewed draft changed.');
      }
      return {status:200};
    });
    const response=await publish();
    assert.deepEqual(checked,{job:'second-job',path:'/',method:'HEAD',valid:true,expected:approved});
    assert.ok([409,503].includes(response.status));
    assert.equal((await continuation()).state,'one');
    assert.deepEqual(persistence.getCustomerStore().getApp(buyer.user.id,id),before);
    assert.equal(writes.length,2);
  }
});

test('a lost publication stays held until the receipt proves the exact reviewed preview and source',async t=>{
  const {prepare,publish,buyer,id,restart,writes,reconcile,continuation,approve}=await reviewedAgency(t);
  await prepare('publish');
  const post=provider.deployTracked;
  provider.deployTracked=async(...args)=>{
    await post(...args);
    return {ok:false,status:503,json:{}};
  };
  assert.equal((await publish()).status,502);
  const {key,body}=writes.at(-1);
  assert.deepEqual(body,reviewedDeployBody);
  const pending=restart().getApp(buyer.user.id,id);
  assert.equal(pending.receipt.payloadSha256,deploymentDigest(reviewedDeployBody));
  const changedDigest=receiptHash('new source');
  // Even a later valid host approval cannot rewrite the original receipt.
  approve('publish',{expectedSourceDigest:changedDigest});
  for(const mismatched of [{track_deployment:true},{...reviewedDeployBody,expected_preview_verification_id:'732'},
    {...reviewedDeployBody,expected_source_digest:changedDigest}]){
    for(const state of ['accepted','rejected']){
      provider.getOperationReceipt=async()=>operationReceipt('deploy',key,deploymentDigest(mismatched),{state,app_id:'first-app'});
      assert.equal((await (await reconcile()).json()).state,'held');
      assert.deepEqual(restart().getApp(buyer.user.id,id),pending);
      assert.equal(await continuation(),undefined);
    }
  }
  provider.getOperationReceipt=async()=>operationReceipt('deploy',key,deploymentDigest(reviewedDeployBody),{
    state:'rejected',app_id:'first-app'});
  assert.equal((await (await reconcile()).json()).state,'rejected');
  approve('publish');
  restart();
  assert.equal((await continuation()).state,'used');
  await supervisedRefusal(publish(),'publish');
  assert.deepEqual(writes.map(w=>w.kind),['build','edit','deploy']);
});

test('the agency store checks the approved publication payload both at reservation and at dispatch',async t=>{
  const {prepare,approve,buyer,id,continuation,writes}=await reviewedAgency(t);
  await prepare('publish');
  const userId=buyer.user.id,db=persistence.getCustomerStore();
  const app=db.getApp(userId,id);
  const intent=body=>({kind:'deploy',bindingId:1,teamId:21,payloadSha256:deploymentDigest(body)});
  for(const body of [{track_deployment:true},{...reviewedDeployBody,expected_job_id:'first-job'},
    {...reviewedDeployBody,expected_preview_verification_id:731},
    {...reviewedDeployBody,expected_preview_verification_id:'732'},
    {...reviewedDeployBody,expected_source_digest:receiptHash('another revision')}]){
    assert.throws(()=>db.reserveDeployment(userId,app,intent(body)),{code:'supervised_publish_closed'});
    assert.deepEqual(db.getApp(userId,id),app);
    assert.equal((await continuation()).state,'one');
  }
  const replacements=[{expectedPreviewVerificationId:732},{expectedSourceDigest:receiptHash('different files')}];
  for(const approval of replacements){
    approve('publish',approval);
    const current=persistence.getCustomerStore();
    assert.throws(()=>current.reserveDeployment(userId,app,intent(reviewedDeployBody)),{code:'supervised_publish_closed'});
    assert.deepEqual(current.getApp(userId,id),app);
    assert.equal((await continuation()).state,'one');
  }
  approve('publish');
  const pending=db.reserveDeployment(userId,app,intent(reviewedDeployBody));
  const key=db.receiptKey(pending);
  const allowed=body=>persistence.getCustomerStore().agencyDispatchAllowed(userId,'publish',app.appId,key,deploymentDigest(body));
  assert.equal(allowed(reviewedDeployBody),true);
  assert.equal(allowed({track_deployment:true}),false);
  for(const approval of replacements){
    approve('publish',approval);
    assert.equal(allowed(reviewedDeployBody),false);
    assert.equal(allowed({...reviewedDeployBody,expected_preview_verification_id:String(approval.expectedPreviewVerificationId??731),
      expected_source_digest:approval.expectedSourceDigest??reviewedPreview.sourceDigest}),false);
  }
  assert.equal(writes.length,2);
});

for(const stage of ['edit','publish']){
  const denial=stage==='edit'?'build':'publish';
  test('agency continuation checks buyer, receipt, binding, app and expiry on '+stage,async t=>{
    const trial=await reviewedAgency(t);
    const {buyer,approve,authorize,receipt,prepare,continuation,writes,restart}=trial;
    await prepare(stage);
    const before=writes.length;
    for(const change of [{receiptId:crypto.randomUUID()},{teamId:22},{priceCents:5000},{packId:'different'},
      {credits:5001},{appId:'different-app'},{expectedJobId:'different-job'},{expiresAt:new Date().toISOString()}]){
      approve(stage,change);
      assert.equal(await continuation(),undefined);
      await supervisedRefusal(trial[stage](),denial);
    }
    authorize({receiptId:receipt.id});
    await supervisedRefusal(trial[stage](),denial);
    delete process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER;
    await supervisedRefusal(trial[stage](),denial);
    approve(stage);
    const db=restart();
    const original=db.getCreator.bind(db);
    const changed=t.mock.method(db,'getCreator',id=>{
      const creator=original(id);
      return id===buyer.user.id?{...creator,binding:{...creator.binding,id:7}}:creator;
    });
    assert.equal(await continuation(),undefined);
    await supervisedRefusal(trial[stage](),denial);
    changed.mock.restore();
    assert.equal((await continuation()).state,'one');
    assert.ok(db.claimOperation(buyer.user.id,'supervised-restored-v1'));
    restart();
    assert.equal(await continuation(),undefined);
    await supervisedRefusal(trial[stage](),denial);
    assert.equal(writes.length,before);
  });

  test('agency continuation rechecks active plan, Lite, job, preview and payment before '+stage,async t=>{
    const trial=await reviewedAgency(t);
    const {prepare,receipt,continuation,writes}=trial;
    await prepare(stage);
    const before=writes.length;
    const checkReady=provider.getDeploymentStatus;
    if(stage==='publish'){
      for(const conflict of [{generation:{status:'processing'}},{status:'generating'},{deployment:{environment:'production'}}]){
        provider.getDeploymentStatus=async(...args)=>{
          const ready=await checkReady(...args);
          return {...ready,json:{...ready.json,...conflict}};
        };
        const held=await trial.publish();
        assert.equal(held.status,503);
        assert.equal((await held.json()).code,'publication_unavailable');
        assert.equal((await continuation()).state,'one');
      }
      provider.getDeploymentStatus=checkReady;
    } else {
      const usage=provider.getCreatorUsage;
      provider.getCreatorUsage=async()=>({ok:true,status:200,json:creditMeter(50,50)});
      const held=await trial.edit();
      assert.equal(held.status,409);
      assert.equal((await held.json()).code,'credits_reserved');
      assert.equal((await continuation()).state,'one');
      provider.getCreatorUsage=usage;
    }
    for(const [name,response] of [
      ['whiteLabelAccess',{ok:true,json:{version:1,team_id:89,status:'inactive',provisioning_enabled:false,entitled:false}}],
      ['getApp',{ok:true,json:{id:'first-app',ai_model:'other'}}],
      ['getStatus',{ok:true,json:{app_id:'first-app',job_id:stageJob(stage),status:'processing',progress:25}}],
      ['getStatus',{ok:true,json:{app_id:'other-app',job_id:stageJob(stage),status:'completed',progress:100}}],
    ]){
      const original=provider[name];
      provider[name]=async()=>response;
      const rejected=await trial[stage]();
      assert.ok([403,409,502,503].includes(rejected.status),name+' should refuse before dispatch');
      provider[name]=original;
      assert.equal((await continuation()).state,'one');
    }
    const draft=require(path.join(out,'draft-origin.js'));
    draft.draftFile.mock.mockImplementationOnce(async()=>{throw new PilotError(409,'draft_unavailable','No private preview');});
    assert.ok([409,503].includes((await trial[stage]()).status));
    assert.equal((await continuation()).state,'one');
    const payment=provider.getCreatorPackPurchase;
    provider.getCreatorPackPurchase=async()=>({ok:false,status:503,json:{}});
    await supervisedRefusal(trial[stage](),denial);
    assert.equal(await continuation(),undefined);
    provider.getCreatorPackPurchase=payment;
    await trial.latest();
    assert.equal((await continuation()).state,'one');
    Object.assign(receipt,{purchase_status:'refunded',credits_granted:false});
    await supervisedRefusal(trial[stage](),denial);
    assert.equal(await continuation(),undefined);
    assert.equal(writes.length,before);
  });

  for(const event of ['expiry','partial reversal']){
    test('agency continuation rechecks '+event+' between reviewed preview and '+stage+' reservation',async t=>{
      const trial=await reviewedAgency(t);
      const {prepare,latest,receipt,writes,limits,continuation,buyer,id,restart}=trial;
      await prepare(stage);
      const db=persistence.getCustomerStore();
      const prior=db.getApp(buyer.user.id,id);
      const before=writes.length;
      const hits=(await limits()).builds;
      const draft=require(path.join(out,'draft-origin.js'));
      let checked=0;
      draft.draftFile.mock.mockImplementationOnce(async(_target,_path,_method,_valid,expected,report)=>{
        if(expected) report?.(trial.timing.window);
        checked++;
        if(event==='expiry') t.mock.timers.tick(30_000);
        else {
          Object.assign(receipt,{purchase_status:'partially_refunded',credits_granted:false});
          assert.equal((await latest()).purchaseStatus,'partially_refunded');
        }
        return {status:200};
      });
      await supervisedRefusal(trial[stage](),denial);
      assert.equal(checked,1);
      assert.equal(await continuation(),undefined);
      const reopened=restart();
      assert.deepEqual(reopened.getApp(buyer.user.id,id),prior);
      assert.equal(writes.length,before);
      assert.equal((await limits()).builds,event==='expiry'?0:hits);
      if(event==='expiry'){
        // Midnight and a new explicit approval may reopen only the unused slot.
        trial.approve(stage,{expiresAt:new Date(Date.now()+10_000).toISOString()});
        assert.equal((await continuation()).state,'one');
      }
    });
  }

  for(const outcome of ['declined','lost']) test('agency continuation spends one '+stage+' attempt after '+outcome+' response',async t=>{
    const trial=await reviewedAgency(t);
    const {buyer,peer,id,prepare,writes,restart,reconcile,read,approve}=trial;
    await prepare(stage);
    const kind=stage==='edit'?'edit':'deploy';
    const name=stage==='edit'?'generate':'deployTracked';
    const prior=writes.length;
    const original=provider[name];
    provider[name]=async(...args)=>{
      await original(...args);
      return {ok:false,status:outcome==='declined'?422:503,json:{}};
    };
    const response=await trial[stage]();
    assert.equal(response.status,outcome==='declined'?422:502);
    const db=restart();
    assert.ok([403,409].includes((await trial[stage]()).status));
    if(outcome==='lost'){
      assert.equal(await trial.continuation(),undefined);
      const pending=db.getApp(buyer.user.id,id);
      const {key}=writes.at(-1);
      assert.equal(pending.receipt.kind,kind);
      assert.ok(!JSON.stringify(pending).includes(key));
      let reads=0;
      provider.getOperationReceipt=async(session,op,saved)=>{
        reads++;
        assert.equal(session.id,buyer.user.id);
        assert.equal(op,kind);
        assert.equal(saved,key);
        return operationReceipt(kind,key,pending.receipt.payloadSha256,{app_id:'first-app',
          ...(kind==='edit'?{job_id:'second-job'}:{}),team_id:reads===1?22:21});
      };
      assert.equal((await reconcile(peer)).status,404);
      assert.equal((await (await reconcile()).json()).state,'held');
      restart();
      assert.equal((await (await reconcile()).json()).state,'accepted');
      assert.equal(reads,2);
      const app=await read();
      if(stage==='edit'){
        assert.equal(app.jobId,'second-job');
        approve('publish');
        assert.equal((await trial.continuation()).state,'one');
      } else assert.equal(app.deployState,'published');
    } else {
      assert.equal((await read()).jobId,stageJob(stage));
      assert.equal((await trial.continuation()).state,'used');
      if(stage==='edit'){
        approve('publish',{expectedJobId:'first-job'});
        await supervisedRefusal(trial.publish(buyer,{expectedJobId:'first-job'}),'publish');
      }
    }
    approve(stage);
    restart();
    assert.ok([403,409].includes((await trial[stage]()).status));
    assert.equal(writes.length,prior+1);
  });
}

async function refusedDemoDestination(response) {
  const data=await response.json();
  assert.equal(response.status,400,JSON.stringify(data));
  assert.equal(data.code,'invalid_destination');
}

test('sample.example can stay in a free draft but cannot enter a live build or spend its request ID',async t=>{
  const client=liveQuiz(t), {db,user,campaign}=client;
  const sample={...campaign,destination:'https://SaMpLe.Example/start'};
  const routed={...campaign,routes:[null,{cta:'Book now',destination:'https://go.BOOK.sample.EXAMPLE/offer'}]};
  const limits=db.workspaceLimits(user.id);
  const calls=[t.mock.method(provider,'getCreatorUsage'),t.mock.method(provider,'getUsage'),t.mock.method(db,'reserveBuild')];
  provider.generate=t.mock.fn(async()=>({ok:true,status:202,json:{app_id:'quiz',job_id:'first'}}));
  const {draft}=await (await postQuizDraft(client,{action:'save',revision:null,campaign:sample})).json();
  assert.deepEqual(draft.campaign,sample);
  const requestId=crypto.randomUUID(), submit=campaign=>postBuild(client,{requestId,campaign,draftRevision:draft.revision});
  await refusedDemoDestination(await submit(sample));
  await refusedDemoDestination(await submit(routed));
  assert.deepEqual(await (await postQuizDraft(client,{action:'resume',revision:draft.revision})).json(),{draft});
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  assert.deepEqual(db.listApps(user.id),[]);
  for(const spy of [...calls,provider.generate]) assert.equal(spy.mock.callCount(),0);
  const corrected={...campaign,destination:'https://notsample.example/sample.example',
    routes:[null,{cta:'Book now',destination:'https://sample.example.com/offer'}]};
  assert.equal((await submit(corrected)).status,202);
  assert.equal(provider.generate.mock.callCount(),1);
  assert.equal(db.quizDraft(user.id),null);
});

test('live edits and publication reject saved demo destinations until the creator replaces them',async t=>{
  const client=liveQuiz(t), {db,user,req,campaign}=client;
  const app=readyApp(db,user,{campaign:{...quiz,...campaign}});
  const edit=patch=>postBuild(client,{appId:app.id,expectedJobId:app.jobId,...patch});
  const publish=()=>stageDeploy.POST(new Request(origin+'/api/workspace/apps/'+app.id+'/deploy',{
    method:'POST',headers:receiptRequest(req,user).headers,body:JSON.stringify({expectedJobId:app.jobId}),
  }),{params:Promise.resolve({id:app.id})});
  const limits=db.workspaceLimits(user.id);
  const calls=[t.mock.method(provider,'getCreatorUsage'),t.mock.method(provider,'getUsage'),
    t.mock.method(db,'reserveBuild'),t.mock.method(db,'reserveDeployment')];
  provider.getDeploymentStatus=t.mock.fn();
  provider.deployTracked=t.mock.fn();
  provider.generate=t.mock.fn(async()=>({ok:true,status:202,json:{app_id:app.appId,job_id:'corrected'}}));
  for(const invalid of [{...campaign,destination:'https://sample.example'},
    {...campaign,routes:[{cta:'Choose',destination:'https://quiz.sample.example/next'},null]}]){
    db.saveApp(user.id,app);
    await refusedDemoDestination(await edit({campaign:invalid}));
    const legacy={...app,campaign:{...quiz,...invalid}};
    db.saveApp(user.id,legacy);
    await refusedDemoDestination(await edit({prompt:'Make the title larger'}));
    await refusedDemoDestination(await publish());
    assert.deepEqual(db.getApp(user.id,app.id),legacy);
  }
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  for(const spy of [...calls,provider.getDeploymentStatus,provider.deployTracked,provider.generate]) assert.equal(spy.mock.callCount(),0);
  assert.equal((await edit({campaign})).status,202);
  assert.equal(provider.generate.mock.callCount(),1);
});

test('demo sample labels follow only compatible practice destinations across all four main buttons',()=>{
  const {practiceDestinations,practiceButton,sampleButtonConflict}=require(path.join(out,'white-label.js'));
  for(const expected of practiceDestinations) {
    assert.equal(practiceButton(expected.cta),expected);
    for(const actual of practiceDestinations) {
      assert.equal(sampleButtonConflict(expected.cta,actual.url),expected!==actual);
      assert.equal(sampleButtonConflict('Open our guide',actual.url),false);
    }
    assert.equal(sampleButtonConflict(expected.cta,'https://acme.example/calendar'),false);
    assert.equal(sampleButtonConflict(expected.cta,'https://sample.example/other'),false);
  }
});

test('demo sample mismatches fail before a build or publish and a corrected edit keeps the client copy',async()=>{
  const owner=await demo('alice'), client=await demo('bob');
  const calendar='https://sample.example/calendar', checklist='https://sample.example/checklist';
  const cta='Get the funnel checklist';
  const [template]=(await admin(owner.req,owner.user,publishQuiz(0,[client.user.id],{...quiz,cta}))).templates;
  const db=persistence.getCustomerStore(),limits=db.workspaceLimits(client.user.id);
  const build=(data,editing={})=>workspace.generateWorkspaceApp(client.req,client.user,{campaign:params(template,data),...editing});
  const mismatch=e=>e.code==='invalid_destination' && e.message.includes('sample');
  await assert.rejects(build({destination:calendar}),mismatch);
  await assert.rejects(build({destination:checklist,routes:[{cta,destination:calendar},null]}),mismatch);
  assert.deepEqual(db.workspaceLimits(client.user.id),limits);
  const custom={cta:'Pick a time with our team',destination:calendar};
  const good={destination:checklist,routes:[custom,null]};
  const app=await build(good);
  await complete(client.user,app.id);
  const old=db.getApp(client.user.id,app.id);
  const legacy={...old,campaign:{...old.campaign,destination:calendar}};
  db.saveApp(client.user.id,legacy);
  await assert.rejects(workspace.deployWorkspaceApp(client.req,client.user,app.id,app.jobId),mismatch);
  assert.deepEqual(db.getApp(client.user.id,app.id).campaign,legacy.campaign);
  const edit={appId:app.id,expectedJobId:app.jobId};
  await assert.rejects(build({destination:calendar,routes:[custom,null]},edit),mismatch);
  const current=await build(good,edit);
  await complete(client.user,app.id);
  const published=await workspace.deployWorkspaceApp(client.req,client.user,app.id,current.jobId);
  assert.equal(published.deployState,'demo');
  const snapshot=db.getApp(client.user.id,app.id).demoPublication.campaign;
  assert.equal(snapshot.cta,cta);
  assert.equal(snapshot.destination,checklist);
  assert.deepEqual(snapshot.routes,[custom,null]);
});

test('the local demo can build and simulate publishing with sample.example links',async()=>{
  const owner=await demo('alice'), client=await demo('bob');
  const [template]=(await admin(owner.req,owner.user,publishQuiz(0,[client.user.id]))).templates;
  const campaign=params(template,{destination:'https://sample.example/book',
    routes:[null,{cta:'Review',destination:'https://quiz.sample.example/offer'}]});
  const app=await workspace.generateWorkspaceApp(client.req,client.user,{campaign});
  await complete(client.user,app.id);
  const published=await workspace.deployWorkspaceApp(client.req,client.user,app.id,app.jobId);
  assert.equal(published.deployState,'demo');
  assert.equal(published.simulated,true);
});

test('the practice picker distinguishes exact samples, example links and customer addresses without fetching them',()=>{
  const {practiceDestination,practiceDestinations,isPracticeAddress,isExampleAddress}=require(path.join(out,'white-label.js'));
  assert.deepEqual(practiceDestinations.map(item=>item.id),['calendar','intake','offer','checklist']);
  for (const item of practiceDestinations) {
    assert.equal(practiceDestination(item.url),item);
    assert.equal(isPracticeAddress(item.url),true);
    assert.equal(isExampleAddress(item.url),true);
  }
  for (const s of ['https://SAMPLE.example/other','https://quiz.sample.example/offer']) {
    assert.equal(isPracticeAddress(s),true);
    assert.equal(practiceDestination(s),undefined);
  }
  for (const s of ['https://example.com','https://book.example.org/offer','https://funnel.example.net/next','https://offer.test','https://offers.invalid']) {
    assert.equal(isExampleAddress(s),true);
    assert.equal(isPracticeAddress(s),false);
    assert.equal(practiceDestination(s),undefined);
  }
  for (const s of ['','not a link','https://myexample.com/calendar','https://sample.example.agency/offer','https://a.agency/sample.example/offer']) {
    assert.equal(isExampleAddress(s),false);
    assert.equal(isPracticeAddress(s),false);
    assert.equal(practiceDestination(s),undefined);
  }
});

test('quiz link comparison returns only an outcome for one answer, even with shared and practice routes',()=>{
  const {compareQuizAddress}=require(path.join(out,'quiz-template.js'));
  const main="https://book.juniper.agency/start";
  const offer="https://go.juniper.agency/Offer";
  const copy={choices:[{},{},{},{}],destination:main,routes:[{destination:offer},null,null,{destination:"https://sample.example/intake"}]};
  assert.deepEqual(compareQuizAddress(copy,0,offer),{result:"match"});
  assert.deepEqual(compareQuizAddress(copy,0,offer.toLowerCase()),{result:"different"});
  assert.deepEqual(compareQuizAddress(copy,0,main),{result:"swapped"});
  assert.deepEqual(compareQuizAddress(copy,1,offer),{result:"swapped",other:0});
  for(const i of [1,2]) assert.deepEqual(compareQuizAddress(copy,i,main.replace("book","BOOK")),{result:"match"});
  assert.deepEqual(compareQuizAddress(copy,2,main+"/"),{result:"different"});
  assert.deepEqual(compareQuizAddress(copy,3,copy.routes[3].destination),{result:"practice"});
  for(const address of [main+"?source=partner",main+"#times",main+"/../start","http://example.org",""]) {
    assert.deepEqual(compareQuizAddress(copy,1,address),{result:"invalid"});
  }
  for(const i of [-1,0.4,4]) assert.deepEqual(compareQuizAddress(copy,i,offer),{result:"invalid"});
  assert.deepEqual(compareQuizAddress({...copy,routes:undefined},0,main),{result:"match"});
});

test('adoptTemplate updates only the reviewed quiz in place and keeps its published URL on the old version until republished', async () => {
  const owner = await demo('alice'), client = await demo('bob'), peer = await demo('cara');
  const {req,user} = client, db = persistence.getCustomerStore();
  const manage = body => admin(owner.req,owner.user,body);
  const publish = (revision,content,ref) => manage({...publishQuiz(revision,[user.id],content),
    ...(ref && {id:ref.id, version:ref.version})});
  const [first] = (await publish(0,quiz)).templates;
  const link = {cta:'Choose a designer',destination:'https://book.example.com/design'};
  const original = await workspace.generateWorkspaceApp(req,user,{campaign:params(first,{routes:[link,null]})});
  const {id,jobId} = original;
  await complete(user,id);
  const receipt = await workspace.deployWorkspaceApp(req,user,id,jobId);
  const published = () => workspace.demoPreview(user,id,true);
  const before = published(), stored = db.getApp(user.id,id), limits = db.workspaceLimits(user.id);
  const changed = {...quiz,headline:'Plan your next project',choices:[...quiz.choices].reverse()};
  const [next] = (await publish(1,changed,first)).templates;
  const other = {...changed,title:'Separate service finder'};
  const [unrelated] = (await publish(2,other)).templates;
  const [newerOther] = (await publish(3,{...other,headline:'Pick a project'},unrelated)).templates;
  const campaign = params(next,{question:quiz.question,routes:[null,link]});
  const base = {appId:id,expectedJobId:jobId,campaign};
  const adopt = {...base,adoptTemplate:true};
  const send = body => workspace.generateWorkspaceApp(req,user,body);
  const invalid = error => error.status === 400 || error.status === 409;
  await assert.rejects(send(base),{code:'stale_template'});
  await assert.rejects(send({...adopt,campaign:params(next)}),invalid);
  await assert.rejects(send({...adopt,campaign:{...campaign,id:newerOther.id}}),invalid);
  await assert.rejects(send({...adopt,campaign:{...campaign,version:first.version}}),invalid);
  await assert.rejects(send({...adopt,expectedJobId:'old-job'}),{code:'stale_campaign'});
  await assert.rejects(workspace.generateWorkspaceApp(peer.req,peer.user,adopt),{code:'app_not_found'});
  assert.deepEqual(db.getApp(user.id,id),stored);
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  const accepted = await send(adopt);
  assert.equal(accepted.id,id);
  assert.notEqual(accepted.jobId,jobId);
  assert.equal(published(),before);
  const draft = await complete(user,id);
  assert.equal(db.getApp(user.id,id).appId,stored.appId);
  assert.equal(db.workspaceLimits(user.id).builds,limits.builds+1);
  assert.equal(draft.unpublishedChanges,true);
  assert.deepEqual(draft.campaign,{...changed,...campaign});
  assert.equal(published(),before);
  const preview = workspace.demoPreview(user,id);
  assert.match(preview,/Plan your next project/);
  const released = await workspace.deployWorkspaceApp(req,user,id,accepted.jobId);
  assert.equal(released.publishedUrl,receipt.publishedUrl);
  assert.equal(published(),preview);
});

test('adoptTemplate refuses identical output, lost sharing and withdrawal at reservation without spending a build', async t => {
  const owner = await demo('alice'), {req,user} = await demo('bob'), peer = await demo('cara');
  const db = persistence.getCustomerStore(), manage = body => admin(owner.req,owner.user,body);
  const [first] = (await manage(publishQuiz(0,[user.id]))).templates;
  const send = body => workspace.generateWorkspaceApp(req,user,body);
  const original = await send({campaign:params(first)});
  const edit = {appId:original.id,expectedJobId:original.jobId};
  await complete(user,original.id);
  const stored = db.getApp(user.id,original.id), limits = db.workspaceLimits(user.id);
  const requestId = '00000000-0000-4000-8000-000000000001';
  const adopt = template => send({...edit,requestId,adoptTemplate:true,
    campaign:params(template,{question:quiz.question,routes:[null,null]})});
  const revise = async (version,recipient,content) => (await manage({
    ...publishQuiz(version,[recipient.id],content),id:first.id,version,
  })).templates[0];
  const identical = await revise(1,user,quiz);
  await assert.rejects(adopt(identical),error => error.status === 400 || error.status === 409);
  const revised = {...quiz,headline:'Choose a class'};
  const hidden = await revise(2,peer.user,revised);
  await assert.rejects(adopt(hidden),{code:'stale_template'});
  const visible = await revise(3,user,revised);
  const reserve = db.reserveBuild.bind(db);
  const hook = t.mock.method(db,'reserveBuild',(...args) => {
    db.updateOperator(owner.user.id,4,{action:'withdraw',reference:{id:first.id,version:visible.version}});
    return reserve(...args);
  });
  try {
    await assert.rejects(adopt(visible),{code:'stale_template'});
    assert.equal(hook.mock.callCount(),1);
  } finally { hook.mock.restore(); }
  await assert.rejects(adopt(visible),{code:'stale_template'});
  assert.deepEqual(db.getApp(user.id,original.id),stored);
  assert.deepEqual(db.workspaceLimits(user.id),limits);
  db.assertNewBuildRequest(user.id,requestId);
  const own = await send({...edit,requestId,campaign:params(first,{color:'peach'})});
  assert.deepEqual(own.campaign,{...original.campaign,color:'peach'});
});

test('adoptTemplate uses the authorized edit and still requires a separate supervised publication',async t=>{
  let source;
  const {buyer,owner,read,approve,edit,publish,continuation,writes,calls,restart,url}=await reviewedAgency(t,10_000,
    async({db,owner,buyer,build})=>{
      db.updateOperator(owner.id,db.operatorSettings().revision,publishQuiz(0,[buyer.user.id]));
      source=db.templates()[0];
      return build(buyer,{prompt:undefined,campaign:quizPersonalization(source)});
    });
  const db=persistence.getCustomerStore();
  assert.equal((await read()).status.status,'completed');
  const revise=(version,content)=>db.updateOperator(owner.id,db.operatorSettings().revision,{
    action:'template',reference:{id:source.id,version},content,recipients:[buyer.user.id],
  });
  const changed={...quiz,choices:[...quiz.choices].reverse()};
  revise(1,changed);
  const links=[quizPersonalization(source).routes[1],null];
  const requestId=crypto.randomUUID();
  const send=(version,expectedJobId='first-job')=>edit(buyer,{prompt:undefined,adoptTemplate:true,requestId,
    expectedJobId,campaign:params({id:source.id,version},{question:'Where should we start?',routes:links})});
  await supervisedRefusal(send(2),'build');
  approve('edit');
  const approval=await continuation();
  revise(2,{...changed,headline:'Plan a project'});
  const stale=await send(2);
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,'stale_template');
  assert.deepEqual(await continuation(),approval);
  assert.equal(writes.length,1);
  assert.equal((await send(3)).status,202);
  const draft=await read();
  assert.equal(draft.campaign.version,3);
  assert.equal(draft.jobId,'second-job');
  assert.equal(draft.publishedUrl,null);
  const spec=JSON.parse(writes[1].input.prompt.split('\n').at(-1));
  assert.deepEqual(spec.routes,links);
  assert.deepEqual(spec.choices,changed.choices);
  assert.equal(spec.headline,'Plan a project');
  const raw=[writes[0].input.prompt,writes[1].input.prompt,writes[0].input.prompt.replace('Book a call','Just text')];
  provider.getMessages=async(_,job_id)=>({ok:true,status:200,json:{app_id:'first-app',job_id,
    messages:raw.map((content,id)=>({id,role:'user',content}))}});
  const verifyChat=app=>{
    assert.equal('quizBriefs' in app,false);
    assert.ok(app.messages[0].content.endsWith('Design · Book a call → https://book.example.com/fern\nLaunch · Start a launch → https://funnel.example.com/launch'));
    assert.ok(app.messages[1].content.endsWith('Launch · Start a launch → https://funnel.example.com/launch\nDesign · Book a call → https://book.example.com/fern'));
    assert.equal(app.messages[2].content,raw[2]);
  };
  verifyChat(await read());
  await supervisedRefusal(publish(),'publish');
  approve('publish');
  restart();
  assert.equal((await publish()).status,202);
  verifyChat(await read());
  assert.equal((await read()).publishedUrl,url);
  await supervisedRefusal(edit(buyer,{prompt:undefined,expectedJobId:'second-job',
    adoptTemplate:true,campaign:params({id:source.id,version:4},{routes:links})}),'build');
  assert.equal(calls.orders.length,1);
  assert.deepEqual(writes.map(w=>w.kind),['build','edit','deploy']);
});
