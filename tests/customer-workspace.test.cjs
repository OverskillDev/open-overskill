const assert = require('node:assert/strict');
const { test, beforeEach, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'open-overskill-workspace-'));
fs.symlinkSync(path.join(root, 'node_modules'), path.join(out, 'node_modules'), 'dir');
for (const name of ['operator', 'white-label', 'customer-store', 'customer-auth', 'customer-configuration', 'customer-workspace', 'customer-purchases', 'pilot-security', 'creator-provisioning', 'credit-account', 'builder-config', 'showcase', 'example-preview']) {
  const source = fs.readFileSync(path.join(root, 'lib', `${name}.ts`), 'utf8');
  fs.writeFileSync(path.join(out, `${name}.js`), ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText);
}
fs.writeFileSync(path.join(out, 'overskill.js'), 'module.exports = {};');
const provider = require(path.join(out, 'overskill.js'));
const auth = require(path.join(out, 'customer-auth.js'));
const persistence = require(path.join(out, 'customer-store.js'));
const workspace = require(path.join(out, 'customer-workspace.js'));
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
function readyApp(db, user, overrides = {}) {
  const stamp = new Date().toISOString();
  const app = { id: 'local-app', userId: user.id, appId: 'core-app', jobId: 'job-old', name: 'App', prompt: 'First prompt', status: { app_id: 'core-app', job_id: 'job-old', status: 'completed', progress: 100, message: 'Ready', app: null, started_at: stamp, completed_at: stamp }, messages: [], publishedUrl: null, deployState: 'idle', createdAt: stamp, updatedAt: stamp, simulated: false, submissionState: 'confirmed', ...overrides };
  db.saveApp(user.id, app); return app;
}
beforeEach(() => {
  process.env.OVERSKILL_MOCK = '1';
  process.env.OPEN_OVERSKILL_ORIGIN = origin;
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
  const published = await workspace.deployWorkspaceApp(alice.req, alice.user, app.id);
  assert.equal(published.deployState, 'demo');
  const bob = await demo('bob');
  assert.equal(workspace.workspaceHome(bob.user).apps.length, 0);
  for (const action of [() => workspace.readWorkspaceApp(bob.user, app.id), () => workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: 'Steal', appId: app.id }), () => workspace.deployWorkspaceApp(bob.req, bob.user, app.id)]) {
    await assert.rejects(action, e => e.status === 404);
  }
  assert.throws(() => workspace.demoPreview(bob.user, app.id), e => e.status === 404);
  auth.logoutCustomer(request(alice.cookie, {}));
  assert.throws(() => auth.requireCustomer(alice.req), e => e.status === 401);
  const returned = await demo('alice');
  assert.equal(returned.user.id, alice.user.id);
  assert.equal(workspace.workspaceHome(returned.user).apps[0].id, app.id);
  const edit = await workspace.generateWorkspaceApp(returned.req, returned.user, { appId: app.id, prompt: 'Add project milestones' });
  assert.equal(edit.id, app.id); assert.equal(edit.deployState, 'idle');
  await complete(returned.user, app.id);
  const reopened = new persistence.CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR, 'demo');
  assert.equal(reopened.listApps(returned.user.id)[0].prompt, 'Add project milestones');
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
    await workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: example.edit, appId: app.id });
    const changed = await complete(bob.user, app.id);
    assert.ok(changed.messages[1].content.includes(example.editTitle));
    await workspace.deployWorkspaceApp(bob.req, bob.user, app.id);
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
    await workspace.generateWorkspaceApp(bob.req, bob.user, { prompt: another.prompt, appId: app.id });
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
  await workspace.generateWorkspaceApp(req, user, { appId: app.id, prompt: example.prompt });
  await complete(user, app.id);
  assert.match(workspace.demoPreview(user, app.id), /fixed example template/);
  const liveWorkspace = live();
  const liveApp = readyApp(liveWorkspace.db, liveWorkspace.user, { prompt: example.prompt, demoExample: { id: example.id } });
  assert.throws(() => workspace.demoPreview(liveWorkspace.user, liveApp.id), e => e.code === 'preview_unavailable');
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
    for (const input of [{ prompt: 'A new app' }, { prompt: 'Edit the saved app', appId: original.id }]) {
      await assert.rejects(() => workspace.generateWorkspaceApp(req, user, input), e => e.code === (balance === null ? 'credits_unavailable' : 'credits_required'));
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

test('an unavailable onboarding profile releases local setup admission without inventing a creator', async () => {
  const { db } = live();
  const user = db.upsertIdentity({ issuer: 'https://fixture.invalid', subject: 'new', email: 'new@example.invalid', emailVerified: true, name: 'New' });
  const req = request(`open_overskill_customer=${db.createSession(user.id, Date.now() + 60_000)}`);
  let reads = 0;
  provider.provisionCreator = async () => { reads++; throw new PilotError(503, 'creator_onboarding_unavailable', 'Not enabled'); };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(() => workspace.provisionWorkspace(req, user), e => e.code === 'creator_onboarding_unavailable');
    assert.equal(db.getCreator(user.id).state, 'unprovisioned');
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

test('publication requires the returned attempt, production environment and deployed terminal state', async () => {
  const { db, user } = live(); const original = readyApp(db, user, { deployState: 'queued', deploymentId: 88 });
  provider.getStatus = async () => ({ ok: true, status: 200, json: original.status });
  provider.getMessages = async () => ({ ok: true, status: 200, json: { app_id: original.appId, job_id: original.jobId, messages: [] } });
  const response = { app_id: original.appId, deployment: { id: 87, environment: 'production', status: 'deployed', deployed_at: new Date().toISOString() }, urls: { production: 'https://published.example.invalid' } };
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

test('a lost publication response never borrows a prior production receipt', async () => {
  const { db, user, req } = live();
  const original = readyApp(db, user, { deploymentId: 34, publishedUrl: 'https://old.example.invalid', deployIssue: 'Old issue' });
  provider.getDeploymentStatus = async () => ({ ok: true, status: 200, json: { app_id: original.appId, capabilities: { deployment_tracking: 'request-v1' } } });
  provider.deployTracked = async () => { throw new Error('response lost'); };
  await assert.rejects(workspace.deployWorkspaceApp(req, user, original.id), /response lost/);
  const held=db.getApp(user.id, original.id);
  assert.equal(held.deployState,'queued'); assert.equal(held.deploymentId,undefined);
  assert.equal(held.publishedUrl,null); assert.equal(held.deployIssue,undefined);
  const retry=await workspace.deployWorkspaceApp(req,user,original.id);
  assert.match(retry.attention,/unconfirmed/);
});

test('publication refuses legacy backends before dispatch and requires a tracked receipt', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  let calls = 0;
  const readiness = { app_id: original.appId, deployment: null, urls: {} };
  provider.getDeploymentStatus = async () => ({ ok: true, status: 200, json: readiness });
  provider.deployTracked = async () => { calls++; return { ok: true, status: 202, json: { deployment_id: 88, tracking: 'request-v1' } }; };
  await assert.rejects(() => workspace.deployWorkspaceApp(req, user, original.id), e => e.code === 'publication_unavailable');
  assert.equal(calls, 0); assert.equal(db.getApp(user.id, original.id).deployState, 'idle');
  readiness.capabilities = { deployment_tracking: 'request-v1' };
  const accepted = await workspace.deployWorkspaceApp(req, user, original.id);
  assert.equal(calls, 1); assert.equal(accepted.deployState, 'queued'); assert.equal(accepted.publishedUrl, null);
  await workspace.deployWorkspaceApp(req, user, original.id);
  assert.equal(calls, 1, 'a confirmed request is not dispatched twice');
});

test('an untracked or lost deployment acknowledgement holds the request without retry', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  provider.getDeploymentStatus = async () => ({ ok: true, status: 200, json: { app_id: original.appId, capabilities: { deployment_tracking: 'request-v1' } } });
  let calls = 0;
  provider.deployTracked = async () => { calls++; return { ok: true, status: 202, json: { deployment_id: 88 } }; };
  await assert.rejects(() => workspace.deployWorkspaceApp(req, user, original.id), e => e.code === 'deployment_unconfirmed');
  assert.equal(db.getApp(user.id, original.id).deploymentId, undefined);
  const retry = await workspace.deployWorkspaceApp(req, user, original.id);
  assert.equal(retry.deployState, 'queued'); assert.match(retry.attention, /unconfirmed/); assert.equal(calls, 1);
});

test('ambiguous generation remains durable and cannot be blindly retried', async () => {
  const { db, user, req } = live();
  let calls = 0;
  provider.generate = async () => { calls++; return { ok: false, status: 502, json: {} }; };
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'First build' }), e => e.code === 'submission_unconfirmed');
  const pending = db.listApps(user.id)[0]; assert.equal(pending.submissionState, 'unknown');
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'Repeat' }), e => e.code === 'submission_unresolved');
  assert.equal(calls, 1);
});

test('a definitive build rejection preserves prior work and does not strand a new app', async () => {
  const { db, user, req } = live(); const original = readyApp(db, user);
  provider.generate = async () => ({ ok: false, status: 402, json: { error: 'No credits' } });
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { appId: original.id, prompt: 'Rejected edit' }), e => e.status === 402 && e.code === 'build_rejected');
  assert.deepEqual(db.getApp(user.id, original.id), original);
  await assert.rejects(() => workspace.generateWorkspaceApp(req, user, { prompt: 'Rejected new app' }), e => e.code === 'build_rejected');
  assert.equal(db.listApps(user.id).length, 1);
  provider.generate = async () => ({ ok: true, status: 202, json: { app_id: original.appId, job_id: 'new-job' } });
  const retry = await workspace.generateWorkspaceApp(req, user, { appId: original.id, prompt: 'Explicit later edit' });
  assert.equal(retry.jobId, 'new-job');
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
  const submitting = workspace.generateWorkspaceApp(req, user, { prompt: 'Late edit', appId: original.id });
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

test('checkout persists its intent before one creator-key dispatch and treats open as unpaid', async () => {
  const { db, user, req } = live(); const receipt = packFixture(); let calls = 0;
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
  receipt.purchase_status = 'completed'; receipt.credits_granted = true; receipt.checkout_url = null;
  const confirmed = await purchases.readWorkspacePurchase(user);
  assert.equal(confirmed.checkoutState, 'resolved'); assert.equal(confirmed.checkoutUrl, null);
  assert.equal(confirmed.creditsGranted, true);
  receipt.purchase_status = 'refunded'; receipt.credits_granted = false;
  assert.equal((await purchases.readWorkspacePurchase(user)).purchaseStatus, 'refunded');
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
  return operator.operatorRequest(new Request(origin+'/api/operator', {
    method:body?'POST':'GET', headers:{origin,cookie:req.headers.get('cookie'), 'x-open-overskill-customer':user.id, 'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,
  }));
}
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
test("pause respects in-flight work, protects saved apps, and limits count edits without blocking reads",async()=>{
  const a=await demo("alice"), b=await demo("bob");
  await admin(a.req,a.user,{revision:0,action:"settings",settings:sample});
  const generate=(appId)=>workspace.generateWorkspaceApp(b.req,b.user,{prompt:'app',appId});
  const first=await generate();
  const toggle=(revision,paused)=>admin(a.req,a.user,{revision,action:"access",target:b.user.id,paused});
  await toggle(1,true);
  await complete(b.user,first.id);
  await assert.rejects(generate(first.id),e=>e.code==="creator_paused");
  await assert.rejects(workspace.deployWorkspaceApp(b.req,b.user,first.id),e=>e.code==="creator_paused");
  assert.equal(workspace.workspaceHome(b.user).apps.length,1);
  assert.equal(workspace.workspaceHome(a.user).apps.length,0);
  await toggle(2,false);
  await assert.rejects(generate(),e=>e.code==="workspace_app_limit");
  await generate(first.id); await complete(b.user,first.id);
  await assert.rejects(generate(first.id),e=>e.code==="daily_limit");
  assert.equal((await workspace.deployWorkspaceApp(b.req,b.user,first.id)).deployState,"demo");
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
test("lost response requires exact verified lookup and explicit rotation with no duplicate workspace",async t=>{
  const {db,user,req}=live(); const prev={...process.env}; t.after(()=>{process.env=prev;});
  process.env.OPEN_OVERSKILL_OIDC_ISSUER=user.issuer;
  process.env.OPEN_OVERSKILL_ADMIN_SUBJECT=user.subject;
  process.env.OPEN_OVERSKILL_PARENT_TEAM_ID='89';
  provider.whiteLabelAccess=async()=>({ok:true,json:{version:1,team_id:89,status:'active',provisioning_enabled:true,entitled:true,plan:'enterprise'}});
  const creator=db.upsertIdentity({issuer:user.issuer,subject:"two",email:"two@example.invalid",emailVerified:true,name:"Customer"});
  const customerReq=request("open_overskill_customer="+db.createSession(creator.id,Date.now()+60000));
  let creations=0, rotations=0;
  provider.provisionCreator=async()=>{creations++;return {ok:false,status:502,json:{}}};
  await assert.rejects(workspace.provisionWorkspace(customerReq,creator),e=>e.code==="workspace_setup_failed");
  await assert.rejects(workspace.provisionWorkspace(customerReq,creator),e=>e.code==="provisioning_pending");
  const expires=new Date(Date.now()+86400000).toISOString();
  const receipt={team:{id:30},creator:{id:40,external_creator_id:creator.externalCreatorId},replayed:true,
    api_key:{id:50,scope:"read_write",key:null,recovery_required:true,expires_at:expires}};
  const change=action=>({action,target:creator.id,revision:0});
  provider.lookupCreator=async(id,email)=>{
    assert.equal(id,creator.externalCreatorId); assert.equal(email,creator.email);
    return {ok:true,json:receipt};
  };
  await assert.rejects(admin(customerReq,creator,change("lookup")),e=>e.code==="operator_required");
  await assert.rejects(admin(req,user,change("recover")),e=>e.code==="binding_required");
  const found=await admin(req,user,change("lookup"));
  assert.equal(found.members.find(m=>m.id===creator.id).recovery,"recover");
  assert.equal(db.getCreator(creator.id).key,undefined);
  provider.recoverCreatorKey=async(session)=>{
    rotations++; assert.equal(session.creatorBinding.keyId,50); assert.equal(session.creatorBinding.teamId,30);
    return {ok:true,json:{...receipt,replayed:false,api_key:{...receipt.api_key,key:"fixture-only-rotated",id:51,recovery_required:false}}};
  };
  const updated=await admin(req,user,change("recover"));
  assert.doesNotMatch(JSON.stringify(updated),/fixture-only-rotated|two@example.invalid/);
  assert.equal(db.getCreator(creator.id).key,"fixture-only-rotated");
  assert.equal(workspace.workspaceHome(creator).credential.expiresAt,expires);
  await assert.rejects(admin(req,user,change("recover")),e=>e.code==="recovery_unavailable");
  assert.equal(rotations,1);assert.equal(creations,1);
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
  await admin(req,user,change('recover'));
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
