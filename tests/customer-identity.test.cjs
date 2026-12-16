const assert = require('node:assert/strict');
const { test, after, beforeEach } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'open-overskill-customers-'));
const sourceRoot = path.join(__dirname, '..');
const files = ['lib/customer-store.ts','lib/operation-receipt.ts','lib/customer-auth.ts','lib/customer-configuration.ts','lib/credit-account.ts','lib/pilot-security.ts', ...['me','demo','login','callback','logout'].map(name=>`app/api/customer/${name}/route.ts`),
  ...['operator','agency-logo','campaigns','creator-provisioning','builder-config','white-label','quiz-template'].map(name=>`lib/${name}.ts`),
  'app/api/operator/route.ts',
  'app/api/workspace/route.ts', 'app/api/workspace/provision/route.ts', 'app/api/workspace/generate/route.ts', 'app/api/workspace/apps/[id]/deploy/route.ts'];
for (const file of files) {
  let source = fs.readFileSync(path.join(sourceRoot, file), 'utf8')
    .replace('@/lib/operator', file === 'app/api/workspace/route.ts' ? '@/lib/workspace-operator' : '@/lib/operator')
    .replace(/(["'])@\/([^"']+)\1/g, (_, quote, name) => JSON.stringify(path.join(output, name)))
    .replace('from "openid-client"', `from ${JSON.stringify(require.resolve('openid-client'))}`);
  const compiled = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  const destination = path.join(output,file.replace(/\.ts$/,'.js'));
  fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,compiled.outputText);
}
const { CustomerStore, hashCustomerToken, getCustomerStore } = require(path.join(output,'lib/customer-store.js'));
const auth = require(path.join(output,'lib/customer-auth.js'));
const routes = Object.fromEntries(['me','demo','login','callback','logout'].map(name=>[name,require(path.join(output,`app/api/customer/${name}/route.js`))]));
// The operator route uses real authentication, administrator checks and storage.
// Only the remote plan and provisioning entitlement response is supplied here.
fs.writeFileSync(path.join(output,'lib/overskill.js'), 'module.exports = {};');
const provider = require(path.join(output,'lib/overskill.js'));
const operatorRoute = require(path.join(output,'app/api/operator/route.js'));
// Isolate route authentication from workspace/provider writes. Any dispatch is
// recorded so a stale-tab rejection must happen before a side effect is called.
fs.writeFileSync(path.join(output,'lib/workspace-operator.js'), `
exports.creatorBuilderAccess = async user => {
  require('./customer-workspace.js').calls.push({kind:'access',userId:user.id});
  return 'unknown';
};
`);
fs.writeFileSync(path.join(output,'lib/customer-workspace.js'), `
exports.calls = [];
exports.provisionWorkspace = async (_req,user) => { exports.calls.push({kind:'provision',userId:user.id}); return {provisioned:true}; };
exports.generateWorkspaceApp = async (_req,user) => { exports.calls.push({kind:'generate',userId:user.id}); return {id:'fixture-app'}; };
exports.deployWorkspaceApp = async (_req,user) => { exports.calls.push({kind:'deploy',userId:user.id}); return {id:'fixture-app'}; };
`);
const guardedWorkspace = require(path.join(output,'lib/customer-workspace.js'));
const workspaceView = require(path.join(output,'app/api/workspace/route.js'));
const workspaceRoutes = [
  ['/api/workspace/provision', require(path.join(output,'app/api/workspace/provision/route.js'))],
  ['/api/workspace/generate', require(path.join(output,'app/api/workspace/generate/route.js'))],
  ['/api/workspace/apps/fixture-app/deploy', require(path.join(output,'app/api/workspace/apps/[id]/deploy/route.js'))],
];
const originalEnv = {...process.env}; const originalFetch = global.fetch;
let origin = 'http://127.0.0.1:3577';
const request = (pathname, options = {}) => new Request(`${origin}${pathname}`,options);
function mutation(pathname, body, cookie) { return request(pathname,{method:'POST',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)}); }
const sessionCookie = response => response.headers.getSetCookie().find(value=>value.startsWith(auth.CUSTOMER_SESSION_COOKIE+'=')).split(';')[0];
const demo = async persona => {const response=await routes.demo.POST(mutation('/api/customer/demo',{persona}));assert.equal(response.status,200);return {cookie:sessionCookie(response),user:(await response.json()).user};};
beforeEach(()=>{
  for (const name of Object.keys(process.env)) if (name.startsWith('OPEN_OVERSKILL_') || name.startsWith('OVERSKILL_')) delete process.env[name];
  process.env.OVERSKILL_MOCK='1';origin='http://127.0.0.1:3577';
  process.env.OPEN_OVERSKILL_DATA_DIR=fs.mkdtempSync(path.join(output,'store-'));
  delete provider.whiteLabelAccess;
  guardedWorkspace.calls.length = 0;
  global.fetch=async()=>{throw new Error('Unexpected external request in customer tests');};
});
after(()=>{
  for (const store of global.__openOverskillCustomers?.values() || []) store.close();
  delete global.__openOverskillCustomers;
  global.fetch=originalFetch;
  for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name];
  Object.assign(process.env,originalEnv);fs.rmSync(output,{recursive:true,force:true});
});
function identity(subject,email='same@example.invalid'){return {issuer:'https://issuer.example.invalid',subject,email,emailVerified:true,name:subject};}
function app(user,id='app-local'){return {id,userId:user.id,appId:'backend-'+id,name:'Test app',prompt:'A test',jobId:null,status:null,messages:[],publishedUrl:null,deployState:'idle',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),simulated:true};}

test('trusted issuer+subject are stable while identical emails do not merge accounts',()=>{
  const store=getCustomerStore(); const alice=store.upsertIdentity(identity('alice'));const bob=store.upsertIdentity(identity('bob'));
  assert.notEqual(alice.id,bob.id);assert.notEqual(alice.externalCreatorId,bob.externalCreatorId);
  const again=store.upsertIdentity({...identity('alice'),email:'changed@example.invalid'});
  assert.equal(again.id,alice.id);assert.equal(again.externalCreatorId,alice.externalCreatorId);
  const other=store.upsertIdentity({...identity('alice'),issuer:'https://another.example.invalid'});
  assert.notEqual(other.id,alice.id);
});

test('creator credentials are encrypted, bound to customer, and survive reopening the database',()=>{
  const directory=process.env.OPEN_OVERSKILL_DATA_DIR;const store=new CustomerStore(directory,'demo');const alice=store.upsertIdentity(identity('alice'));const bob=store.upsertIdentity(identity('bob'));
  assert.equal(store.claimProvisioning(alice.id),true);assert.equal(store.claimProvisioning(alice.id),false);
  const key='secret-creator-key-should-never-be-readable';const binding={id:1,keyId:2,externalId:alice.externalCreatorId,teamId:3};
  store.saveCreator(alice.id,{key,binding,provisioned:{team:{id:3}}});store.saveApp(alice.id,app(alice));
  const token=store.createSession(alice.id,Date.now()+60000);store.close();
  for (const file of fs.readdirSync(directory)) assert.equal(fs.readFileSync(path.join(directory,file)).includes(Buffer.from(key)),false);
  const reopened=new CustomerStore(directory,'demo');
  assert.equal(reopened.getCreator(alice.id).key,key);assert.equal(reopened.getCustomer(alice.id).externalCreatorId,alice.externalCreatorId);assert.equal(reopened.getSession(token).userId,alice.id);
  assert.equal(reopened.getApp(alice.id,'app-local').appId,'backend-app-local');assert.equal(reopened.getApp(bob.id,'app-local'),undefined);assert.deepEqual(reopened.listApps(bob.id),[]);
  assert.throws(()=>reopened.saveCreator(bob.id,{key,binding,provisioned:{}}),/does not match/);
  assert.throws(()=>reopened.saveCreator(alice.id,{key,binding:{...binding,teamId:9},provisioned:{}}),/immutable/);
  assert.throws(()=>reopened.saveApp(bob.id,app(alice)),/ownership/);
  const safe=reopened.updateApp(alice.id,'app-local',{name:'Renamed',userId:bob.id,id:'stolen',appId:'foreign'});
  assert.equal(safe.userId,alice.id);assert.equal(safe.id,'app-local');assert.equal(safe.appId,'backend-app-local');assert.equal(safe.name,'Renamed');reopened.close();
});

test('one-use login state requires the same browser, expires, and is atomically consumed',()=>{
  const store=getCustomerStore();const state='state-value';const browser='browser-value';
  const attempt={state,browserHash:hashCustomerToken(browser),verifier:'private-pkce-verifier',nonce:'nonce',issuer:'https://issuer.example.invalid',expiresAt:Date.now()+60000};
  store.saveOidcAttempt(attempt);assert.equal(store.consumeOidcAttempt(state,'foreign-browser'),undefined);
  assert.deepEqual(store.consumeOidcAttempt(state,browser),attempt);assert.equal(store.consumeOidcAttempt(state,browser),undefined);
  store.saveOidcAttempt({...attempt,state:'expired',expiresAt:Date.now()-1});assert.equal(store.consumeOidcAttempt('expired',browser),undefined);
});

test('ambiguous provisioning and operation locks survive restart and never silently replay',()=>{
  const directory=process.env.OPEN_OVERSKILL_DATA_DIR;let store=new CustomerStore(directory,'demo');const user=store.upsertIdentity(identity('alice'));
  assert.equal(store.claimProvisioning(user.id),true);store.markCreatorState(user.id,'recovery_required');const lock=store.claimOperation(user.id,'generation');assert.ok(lock);store.close();
  store=new CustomerStore(directory,'demo');assert.equal(store.claimProvisioning(user.id),false);assert.equal(store.getCreator(user.id).state,'recovery_required');assert.equal(store.claimOperation(user.id,'generation'),null);
  store.releaseOperation(user.id,'generation','wrong-token');assert.equal(store.claimOperation(user.id,'generation'),null);
  store.releaseOperation(user.id,'generation',lock);assert.ok(store.claimOperation(user.id,'generation'));store.close();
});

test('customer sessions are hashed, absolute-expiring, isolated, and genuinely revoked at logout',async()=>{
  const alice=await demo('alice');const bob=await demo('bob');
  assert.equal(auth.requireCustomer(request('/api/customer/me',{headers:{cookie:alice.cookie}})).id,alice.user.id);
  assert.notEqual(alice.user.id,bob.user.id);assert.equal(alice.user.simulated,true);
  const token=alice.cookie.split('=')[1];const store=getCustomerStore();assert.equal(store.getSession(token,Date.now()+9*60*60*1000),undefined);
  const response=await routes.logout.POST(mutation('/api/customer/logout',{},alice.cookie));assert.equal(response.status,200);assert.match(response.headers.getSetCookie()[0],/Max-Age=0/);
  assert.equal(store.getSession(token),undefined);assert.throws(()=>auth.requireCustomer(request('/api/customer/me',{headers:{cookie:alice.cookie}})),{code:'customer_session_required'});
  assert.equal(auth.requireCustomer(request('/api/customer/me',{headers:{cookie:bob.cookie}})).id,bob.user.id);
});

test('same-origin mutations reject missing/cross origins, sibling sites, and forged hosts',async()=>{
  for(const headers of [{},{origin:'https://foreign.invalid'},{origin,'sec-fetch-site':'same-site'},{origin,host:'foreign.invalid'},{origin,'sec-fetch-site':'cross-site'}]){
    const response=await routes.demo.POST(request('/api/customer/demo',{method:'POST',headers:{'content-type':'application/json',...headers},body:'{"persona":"alice"}'}));assert.equal(response.status,403);
  }
  assert.equal((await routes.demo.POST(mutation('/api/customer/demo',{persona:'not-a-persona'}))).status,400);
  process.env.OPEN_OVERSKILL_HOSTED='1';
  assert.equal((await routes.demo.POST(mutation('/api/customer/demo',{persona:'alice'}))).status,404);
  delete process.env.OPEN_OVERSKILL_HOSTED;
  process.env.OVERSKILL_MOCK='0';assert.equal((await routes.demo.POST(mutation('/api/customer/demo',{persona:'alice'}))).status,404);
});

test('workspace routes reject a stale Alice tab with Bob cookies before any mutation dispatch',async()=>{
  const alice=await demo('alice');const bob=await demo('bob');
  for (const [pathname,route] of workspaceRoutes) {
    for (const expected of [undefined,alice.user.id]) {
      const req=mutation(pathname,{prompt:'A stale customer draft'},bob.cookie);
      if(expected)req.headers.set('X-Open-Overskill-Customer',expected);
      const response=await route.POST(req,{params:Promise.resolve({id:'fixture-app'})});
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,'customer_session_changed');
      assert.deepEqual(guardedWorkspace.calls,[]);
    }
  }
  const valid=mutation('/api/workspace/generate',{prompt:'Bob explicitly builds'},bob.cookie);
  valid.headers.set('X-Open-Overskill-Customer',bob.user.id);
  assert.equal((await workspaceRoutes[1][1].POST(valid)).status,202);
  assert.deepEqual(guardedWorkspace.calls,[{kind:'generate',userId:bob.user.id}]);
  // Reads remain available to API clients without a header, but a supplied
  // stale identity can never mix Bob's credits/apps into Alice's visible UI.
  const staleRead=request('/api/workspace/credits',{headers:{cookie:bob.cookie,'X-Open-Overskill-Customer':alice.user.id}});
  assert.throws(()=>auth.requireCustomer(staleRead),{code:'customer_session_changed'});
  assert.equal(auth.requireCustomer(request('/api/workspace/credits',{headers:{cookie:bob.cookie}})).id,bob.user.id);
});

test('access refresh checks the current client only and rejects stale tabs before contacting the operator service', async () => {
  const bob = await demo('bob'), cara = await demo('cara');
  const view = headers => workspaceView.GET(request('/api/workspace?view=access&userId='+cara.user.id, { headers }));
  assert.equal((await view({})).status, 401);
  assert.equal((await view({cookie:bob.cookie, 'x-open-overskill-customer':cara.user.id})).status, 409);
  assert.deepEqual(guardedWorkspace.calls, []);
  const response = await view({cookie:bob.cookie});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {builderAccess:'unknown', limits:getCustomerStore().workspaceLimits(bob.user.id)});
  assert.deepEqual(guardedWorkspace.calls, [{kind:'access', userId:bob.user.id}]);
});

test('activity uses the current session only and exposes no drafts, credentials or other client counts', async () => {
  const bob = await demo('bob'), cara = await demo('cara');
  const store = getCustomerStore();
  const view = headers => workspaceView.GET(request('/api/workspace?view=activity&userId='+cara.user.id+'&team_id=55', { headers }));
  store.saveCreator(cara.user.id, { key:'secret-creator-key', provisioned:{team:{id:55}} });
  store.reserveBuild(cara.user.id, { ...app(cara.user), appId:'', prompt:'private draft', submissionState:'pending' });
  for (const [headers, status] of [
    [{}, 401],
    [{cookie:bob.cookie, origin:'https://other.example.invalid'}, 403],
    [{cookie:bob.cookie, 'x-open-overskill-customer':cara.user.id}, 409],
  ]) {
    const denied = await view(headers);
    assert.equal(denied.status, status);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assert.equal('activity' in await denied.json(), false);
  }
  const response = await view({cookie:bob.cookie, 'x-open-overskill-customer':bob.user.id});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const {activity} = await response.json();
  assert.equal(activity.days.length, 30);
  assert.equal(activity.total, 0);
  assert.equal(activity.activeDays, 0);
  assert.ok(activity.days.every(day => day.requests === 0));
  const own = await view({cookie:cara.cookie});
  const body = await own.json();
  assert.equal(body.activity.total, 1);
  assert.equal(body.activity.activeDays, 1);
  assert.doesNotMatch(JSON.stringify(body), /private draft|secret-creator-key|team|subject|prompt|userId|email|backend-/);
  await routes.logout.POST(mutation('/api/customer/logout',{},cara.cookie));
  assert.equal((await view({cookie:cara.cookie})).status, 401);
  assert.deepEqual(guardedWorkspace.calls, []);
});

test('activity spans 30 UTC dates, keeps pending edits, drops released requests and survives reopening SQLite', async t => {
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2024-01-30T23:59:59.500Z')});
  const store = getCustomerStore();
  const {user} = await demo('bob');
  const dayMs = 86_400_000;
  const reserve = name => store.reserveBuild(user.id, {...app(user, name), appId:'', submissionState:'pending'});
  const accept = name => {
    const {lock} = reserve(name);
    store.saveApp(user.id, {...app(user, name), submissionState:'confirmed'});
    store.releaseOperation(user.id, 'app-write', lock);
  };
  accept('boundary');
  t.mock.timers.tick(2*dayMs);
  accept('saved');
  accept('other');
  t.mock.timers.tick(dayMs);
  const rejected = reserve('rejected');
  t.mock.timers.tick(500);
  store.releaseBuild(user.id, rejected.day, rejected.pending);
  t.mock.timers.tick(26*dayMs - 500);
  const saved = store.getApp(user.id,'saved');
  store.reserveBuild(user.id, {...saved, prompt:'An unconfirmed edit', submissionState:'pending'}, saved);
  const {cookie} = await demo('bob');
  const read = async () => (await workspaceView.GET(request('/api/workspace?view=activity', {headers:{cookie}}))).json();
  const expected = offset => Array.from({length:30}, (_, index) => {
    const date = new Date(Date.UTC(2024, 0, 30 + offset + index)).toISOString().slice(0,10);
    const requests = {'2024-01-30':1, '2024-02-01':2, '2024-02-28':1}[date] ?? 0;
    return {date, requests};
  });
  assert.deepEqual(await read(), {activity:{days:expected(0), total:4, activeDays:3}});
  t.mock.timers.tick(500);
  const leapDay = {days:expected(1), total:3, activeDays:2};
  assert.deepEqual(await read(), {activity:leapDay});
  const reopened = new CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR, 'demo');
  try { assert.deepEqual(reopened.workspaceActivity(user.id), leapDay); }
  finally { reopened.close(); }
});

test('hosted origin requires HTTPS and explicit opt-in; live store requires a strong key',()=>{
  process.env.OVERSKILL_MOCK='0';process.env.OPEN_OVERSKILL_ORIGIN='https://builder.example.invalid';
  assert.throws(()=>auth.customerOrigin(),{code:'hosted_auth_not_enabled'});process.env.OPEN_OVERSKILL_HOSTED='1';assert.equal(auth.customerOrigin().origin,'https://builder.example.invalid');
  process.env.OPEN_OVERSKILL_ORIGIN='http://builder.example.invalid';assert.throws(()=>auth.customerOrigin(),{code:'hosted_auth_not_enabled'});
  delete process.env.OPEN_OVERSKILL_HOSTED;
  delete process.env.OPEN_OVERSKILL_ORIGIN;
  assert.throws(()=>getCustomerStore(),/requires OPEN_OVERSKILL_ENCRYPTION_KEY/);process.env.OPEN_OVERSKILL_ENCRYPTION_KEY='short';assert.throws(()=>getCustomerStore(),/32 random bytes/);
  process.env.OPEN_OVERSKILL_ENCRYPTION_KEY=crypto.randomBytes(32).toString('base64');assert.ok(getCustomerStore());
});

function hostedEnvironment() {
  origin='https://builder.example.invalid';
  Object.assign(process.env,{
    OVERSKILL_MOCK:'0', OPEN_OVERSKILL_HOSTED:'1', OPEN_OVERSKILL_ORIGIN:origin, OVERSKILL_PARTNER_SLUG:'test-studio',
    OVERSKILL_LIVE_ENABLED:'1', OVERSKILL_API_BASE:'https://www.overskill.com',
    OVERSKILL_PARTNER_API_KEY:'fixture-only-key', OVERSKILL_PARTNER_EMBED_ORIGINS:origin,
    OPEN_OVERSKILL_OPERATOR_TOKEN:crypto.randomBytes(32).toString('hex'),
    OPEN_OVERSKILL_DATA_DIR:fs.realpathSync(process.env.OPEN_OVERSKILL_DATA_DIR),
    OPEN_OVERSKILL_ENCRYPTION_KEY:crypto.randomBytes(32).toString('base64'),
    OPEN_OVERSKILL_OIDC_ISSUER:'https://identity.example.invalid', OPEN_OVERSKILL_OIDC_CLIENT_ID:'fixture-client',
    OPEN_OVERSKILL_OIDC_CLIENT_SECRET:'fixture-client-secret', OPEN_OVERSKILL_PARENT_TEAM_ID:'45',
    OPEN_OVERSKILL_ADMIN_SUBJECT:'fixture-admin',
    OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(['second|client','stable-fixture-user']),
  });
}

test('hosted login refuses malformed invitations before discovery or opening the database',async()=>{
  hostedEnvironment();
  let calls=0;
  global.fetch=async()=>{calls++;throw new Error('Unexpected provider call');};
  for(const list of [undefined, 'not JSON', '"only"', '{}', '[]', '[5]', '[""]', '[" x"]', '["x "]',
    JSON.stringify(['x\ny']), JSON.stringify(['x'.repeat(513)]), '["a","b","c"]', '["a","a"]', '["fixture-admin"]',
    ...[
      [null], [{subject:'a'}], [{subject:'',label:'Northwind'}], [{subject:'a',label:' '}],
      [{subject:'fixture-admin',label:'Owner'}], [{subject:'a',label:'Northwind'},'b'],
      [{subject:'a',label:'a'}], [{subject:'a',label:'Northwind',active:true}],
      [{subject:'a',label:'Northwind\nDesign'}], [{subject:'a',label:'x'.repeat(65)}],
      [{subject:'a',label:'Northwind'},{subject:'a',label:'Cedar'}],
      [{subject:'a',label:'Northwind'},{subject:'b',label:'Northwind'}],
      [{subject:'a',label:'Northwind Design'},{subject:'b',label:'NORTHWIND  design'}],
      ['a','b','c'].map(subject=>({subject,label:'Client '+subject})),
    ].map(roster=>JSON.stringify(roster))]){
    if(list===undefined)delete process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS;
    else process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS=list;
    const response=await routes.login.GET(request('/api/customer/login'));
    assert.equal(response.status,503);
    assert.doesNotMatch(await response.text(),/fixture-admin|fixture-client-secret/);
  }
  assert.equal(calls,0);
  assert.deepEqual(fs.readdirSync(process.env.OPEN_OVERSKILL_DATA_DIR),[]);
});

// These tests exercise real openid-client discovery, PKCE, token exchange,
// ID-token signature/issuer/audience/nonce validation against an in-memory HTTPS
// protocol fixture. Fetch is intercepted; no network, real identity or provider
// account is used or created.
async function oidcFixture({claimsPatch={},tamper=false,admin=false,existingStore=false,beforeToken,purchase,cookie}={}) {
  if (!existingStore) {
    hostedEnvironment();
    new CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR,'live',true).close();
  }
  const issuer=process.env.OPEN_OVERSKILL_OIDC_ISSUER;const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});const jwk={...publicKey.export({format:'jwk'}),kid:'test-key',use:'sig',alg:'RS256'};
  let authorize;let exchanges=0;
  global.fetch=async(url,options={})=>{
    const address=String(url);
    if(address===issuer+'/.well-known/openid-configuration')return Response.json({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['RS256'],code_challenge_methods_supported:['S256']});
    if(address===issuer+'/jwks')return Response.json({keys:[jwk]});
    if(address===issuer+'/token'){
      if (beforeToken) await beforeToken();
      exchanges++;const form=new URLSearchParams(options.body);assert.equal(form.get('code'),'fixture-code');assert.equal(form.get('redirect_uri'),origin+'/api/customer/callback');assert.equal(form.get('grant_type'),'authorization_code');
      assert.equal(crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url'),authorize.searchParams.get('code_challenge'));
      const now=Math.floor(Date.now()/1000);const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
      const payload={iss:issuer,sub:'stable-fixture-user',aud:'fixture-client',iat:now,exp:now+300,nonce:authorize.searchParams.get('nonce'),email:'builder@example.invalid',email_verified:true,name:'Fixture Builder',...claimsPatch};
      const base=encode({alg:'RS256',kid:'test-key'})+'.'+encode(payload);let signature=crypto.sign('RSA-SHA256',Buffer.from(base),privateKey).toString('base64url');if(tamper)signature=Buffer.alloc(256,1).toString('base64url');
      return Response.json({access_token:'fixture-only-token',token_type:'Bearer',expires_in:300,id_token:base+'.'+signature});
    }
    throw new Error('Unexpected fixture URL '+address);
  };
  const query=admin?'?return=admin':purchase?'?purchase_id='+purchase:'';
  const started=await routes.login.GET(request('/api/customer/login'+query,cookie?{headers:{cookie}}:{}));assert.equal(started.status,302);authorize=new URL(started.headers.get('location'));
  assert.ok(!authorize.searchParams.has('purchase_id') && (!purchase || !authorize.href.includes(purchase)));
  assert.equal(authorize.searchParams.get('code_challenge_method'),'S256');assert.equal(authorize.searchParams.get('scope'),'openid profile email');assert.ok(authorize.searchParams.get('nonce'));assert.ok(authorize.searchParams.get('state'));
  const loginCookie=started.headers.getSetCookie()[0].split(';')[0];assert.match(started.headers.getSetCookie()[0],/HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  const callback=`/api/customer/callback?state=${authorize.searchParams.get('state')}&code=fixture-code`;
  return {started,callback,loginCookie,getExchanges:()=>exchanges};
}

test('real OIDC protocol fixture validates PKCE and claims, creates a secure session, and rejects replay',async()=>{
  const fixture=await oidcFixture();
  const foreign=await routes.callback.GET(request(fixture.callback,{headers:{cookie:auth.CUSTOMER_OIDC_COOKIE+'='+crypto.randomBytes(32).toString('base64url')}}));assert.equal(foreign.status,400);assert.equal(fixture.getExchanges(),0);
  const response=await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie,'sec-fetch-site':'cross-site'}}));assert.equal(response.status,303);assert.equal(response.headers.get('location'),origin+'/workspace');assert.equal(fixture.getExchanges(),1);
  const cookie=sessionCookie(response);assert.match(response.headers.getSetCookie().find(x=>x.startsWith(auth.CUSTOMER_SESSION_COOKIE+'=')),/Secure/);
  const me=await routes.me.GET(request('/api/customer/me',{headers:{cookie}}));const body=await me.json();assert.equal(body.user.name,'Fixture Builder');assert.equal(body.user.simulated,false);assert.equal(body.authenticated,true);
  assert.equal((await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}))).status,400);assert.equal(fixture.getExchanges(),1);
});

function expectLoginRecovery(response,path,consumed=true) {
  assert.equal(response.status,303);
  assert.equal(response.headers.get('location'),origin+'/workspace?access='+path);
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.getSetCookie().length,consumed?1:0);
  if(consumed)assert.ok(response.headers.getSetCookie()[0].startsWith(auth.CUSTOMER_OIDC_COOKIE+'=;'));
  assert.equal(getCustomerStore().operatorReport(0).total,0);
}

test('verification failure with a payment returns only a hold, consumes the attempt and never signs in',async()=>{
  const fixture=await oidcFixture({claimsPatch:{email_verified:false},purchase:crypto.randomUUID()});
  const headers={cookie:fixture.loginCookie,'sec-fetch-mode':'navigate','sec-fetch-site':'cross-site'};
  const response=await routes.callback.GET(request(fixture.callback+'&return=admin',{headers}));
  expectLoginRecovery(response,'verify&purchase_id=');
  expectLoginRecovery(await routes.callback.GET(request(fixture.callback,{headers})),'expired',false);
  assert.equal(fixture.getExchanges(),1);
});

test('an old or unrelated browser callback leaves the new login available and rejects untrusted hosts',async()=>{
  const fixture=await oidcFixture();
  const headers={cookie:fixture.loginCookie,'sec-fetch-mode':'navigate'};
  const invalid='/api/customer/callback?state=old&return=admin&purchase_id='+crypto.randomUUID();
  for(const path of [invalid,fixture.callback+'&state=other','/api/customer/callback']) {
    expectLoginRecovery(await routes.callback.GET(request(path,{headers})),'expired',false);
  }
  const wrongHost=await routes.callback.GET(request(fixture.callback,{headers:{...headers,host:'different.example.invalid'}}));
  assert.equal(wrongHost.status,403);
  assert.equal(wrongHost.headers.get('location'),null);
  assert.equal(fixture.getExchanges(),0);
  const success=await routes.callback.GET(request(fixture.callback,{headers}));
  assert.equal(success.headers.get('location'),origin+'/workspace');
  assert.ok(sessionCookie(success));
});

test('a cancelled admin login can retry without reflecting the provider response or enabling a session',async()=>{
  const fixture=await oidcFixture({admin:true});
  const callback=fixture.callback.replace('code=fixture-code','error=access_denied&error_description=private');
  const headers={cookie:fixture.loginCookie,'sec-fetch-mode':'navigate'};
  expectLoginRecovery(await routes.callback.GET(request(callback,{headers})),'retry&return=admin');
  assert.equal(fixture.getExchanges(),0);
});

test('browser retries after provider discovery or signature failure still require verified login',async()=>{
  const fixture=await oidcFixture({tamper:true});
  const headers={cookie:fixture.loginCookie,'sec-fetch-mode':'navigate'};
  expectLoginRecovery(await routes.callback.GET(request(fixture.callback,{headers})),'retry');
  global.fetch=async()=>{throw new Error('private upstream error');};
  const path='/api/customer/login?purchase_id='+crypto.randomUUID();
  expectLoginRecovery(await routes.login.GET(request(path,{headers})),'retry&purchase_id=',false);
  assert.equal((await routes.login.GET(request(path,{headers:{...headers,'sec-fetch-site':'cross-site'}}))).status,403);
  assert.equal((await routes.login.GET(request(path))).status,500);
});

test('a signed verified identity with the wrong case cannot claim an invitation or create a record',async()=>{
  const fixture=await oidcFixture({claimsPatch:{sub:'Stable-fixture-user'}});
  const response=await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}));
  assert.equal(response.status,403);
  const body=await response.json();
  assert.equal(body.code,'hosted_access_denied');
  assert.doesNotMatch(JSON.stringify(body),/fixture-admin|fixture-user|example.invalid/);
  assert.equal(response.headers.getSetCookie().length,0);
  assert.equal(getCustomerStore().operatorReport(0).total,0);
  assert.equal((await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}))).status,400);
  assert.equal(fixture.getExchanges(),1);
});

test('the separate administrator can sign in, read their identity and open admin',async()=>{
  const fixture=await oidcFixture({claimsPatch:{sub:'fixture-admin'},admin:true});
  const response=await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}));
  assert.equal(response.status,303);
  assert.equal(response.headers.get('location'),origin+'/admin');
  const headers={cookie:sessionCookie(response)};
  const me=await (await routes.me.GET(request('/api/customer/me',{headers}))).json();
  assert.equal(me.authenticated,true);
  const user=auth.requireCustomer(request('/api/operator',{headers}));
  assert.equal(user.subject,'fixture-admin');
  assert.equal(me.user.id,user.id);
});

const managedRoster = [
  {subject:'provider|northwind-42',label:'Northwind Design'},
  {subject:'provider|cedar-98',label:'Cedar Fitness'},
];

const draftRules = require(path.join(output,'lib/customer-configuration.js'));
function draftEnvironment() {
  hostedEnvironment();
  Object.assign(process.env,{
    OPEN_OVERSKILL_CREATOR_SUBJECTS:JSON.stringify(managedRoster),
    OPEN_OVERSKILL_OPERATION_RECEIPTS:'1', OPEN_OVERSKILL_DRAFT_ZONE:'preview.example.invalid',
  });
}
function draftFixture() {
  draftEnvironment();
  new CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR,'live',true).close();
  const db = getCustomerStore();
  const trusted = subject => ({...identity(subject),issuer:process.env.OPEN_OVERSKILL_OIDC_ISSUER});
  const owner = db.upsertIdentity(trusted('fixture-admin'));
  const ref = db.invitationReport()[0].ref;
  const invite = active => db.updateOperator(owner.id,db.operatorSettings().revision,{action:'invitation',ref,active});
  invite(true);
  const client = db.upsertIdentity(trusted(managedRoster[0].subject));
  return {db,owner,client,invite,trusted};
}

test('private draft zone requires live managed invitations, operation receipts and a dedicated DNS sibling',()=>{
  draftEnvironment();
  const config = overrides => draftRules.hostedConfiguration({...process.env,...overrides});
  const zone = value => config({OPEN_OVERSKILL_DRAFT_ZONE:value});
  assert.equal(zone(undefined).draftZone,undefined);
  assert.equal(config().draftZone,'preview.example.invalid');
  const custom = 'https://builder.agency.test:8443';
  assert.equal(config({OPEN_OVERSKILL_ORIGIN:custom, OVERSKILL_PARTNER_EMBED_ORIGINS:custom,
    OPEN_OVERSKILL_DRAFT_ZONE:'client-preview.agency.test'}).draftZone,'client-preview.agency.test');
  for (const invalid of ['', 'Preview.example.invalid', 'preview.example.invalid.', ' preview.example.invalid',
    'builder.example.invalid', 'identity.example.invalid', 'preview.builder.example.invalid', 'preview.other.invalid',
    'example.invalid','sub.preview.example.invalid','https://preview.example.invalid','preview.example.invalid:8443',
    'preview.example.invalid/path', '*.example.invalid', 'a_b.example.invalid','-preview.example.invalid',
    'preview-.example.invalid','xn--a.example.invalid','a'.repeat(64)+'.example.invalid']) {
    assert.throws(()=>zone(invalid),{code:'hosted_draft_zone_invalid'});
  }
  const longParent = ('a'.repeat(62)+'.').repeat(3)+'b'.repeat(33);
  const longOrigin = 'https://builder.'+longParent;
  for (const invalid of [
    {OPEN_OVERSKILL_HOSTED:'0'}, {OVERSKILL_MOCK:'1'}, {OPEN_OVERSKILL_OPERATION_RECEIPTS:undefined},
    {OPEN_OVERSKILL_OPERATION_RECEIPTS:'true'}, {OPEN_OVERSKILL_CREATOR_SUBJECTS:'["fixture-user"]'},
    {OPEN_OVERSKILL_SUPERVISED_BUYER:managedRoster[0].subject,OPEN_OVERSKILL_LITE_PILOT:'1'},
    {OPEN_OVERSKILL_OIDC_ISSUER:'https://issuer.preview.example.invalid'},
    {OPEN_OVERSKILL_ORIGIN:longOrigin,OVERSKILL_PARTNER_EMBED_ORIGINS:longOrigin,OPEN_OVERSKILL_DRAFT_ZONE:'preview.'+longParent},
  ]) assert.throws(()=>config(invalid),{status:503});
  delete process.env.OPEN_OVERSKILL_HOSTED;
  assert.throws(()=>getCustomerStore(),{code:'hosted_live_required'});
});

test('agency pilot admits both invited clients to their private drafts but limits approval to the exact buyer and time',()=>{
  const [buyer,peer] = managedRoster;
  process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER = buyer.subject;
  process.env.OPEN_OVERSKILL_LITE_PILOT = '1';
  const {db,client,owner,trusted} = draftFixture();
  assert.equal(db.boundedAgency,true);
  assert.deepEqual(db.invitationReport().map(i=>i.pilotRole),['pack_review','quiz_only']);
  assert.deepEqual(db.pilotGuidance(owner.subject),{});
  const ref = db.invitationReport()[1].ref;
  db.updateOperator(owner.id,db.operatorSettings().revision,{action:'invitation',ref,active:true});
  const other = db.upsertIdentity(trusted(peer.subject));
  const session = user => hashCustomerToken(db.createSession(user.id,Date.now()+60000));
  const original = session(client), second = session(other);
  const binding = {id:17,keyId:18,teamId:19,externalId:client.externalCreatorId};
  db.saveCreator(client.id,{key:'fixture-creator',binding,provisioned:{team:{id:binding.teamId}}});
  const limits = user => getCustomerStore().workspaceLimits(user.id).supervised;
  const closed = {checkout:'closed',build:'closed'};
  assert.deepEqual(limits(client),closed);
  const offer = {teamId:binding.teamId,packId:'starter',credits:500,priceCents:600,
    expiresAt:new Date(Date.now()+60000).toISOString()};
  const quote = changes => { process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER=JSON.stringify({...offer,...changes}); };
  quote({});
  assert.deepEqual(limits(client),{checkout:'one',build:'closed'});
  assert.deepEqual(limits(other),closed);
  assert.equal(getCustomerStore().canReviewCatalog(other.id),false);
  assert.equal(auth.draftSessionUser(original).id,client.id);
  assert.equal(auth.draftSessionUser(second).id,other.id);
  assert.throws(()=>getCustomerStore().assertPublishOpen(),{code:'supervised_publish_closed'});
  quote({teamId:20});
  assert.deepEqual(limits(client),closed);
  quote({expiresAt:new Date(Date.now()-1000).toISOString()});
  assert.deepEqual(limits(client),closed);
  quote({receiptId:crypto.randomUUID()});
  assert.deepEqual(limits(client),closed);
  delete process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER;
  assert.equal(auth.draftSessionUser(original).id,client.id);
  delete process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER;
  assert.throws(()=>getCustomerStore());
  assert.throws(()=>auth.draftSessionUser(original));
});

test('agency pilot controls do not enable a local installation',()=>{
  for (const key of ['OPEN_OVERSKILL_AGENCY_PILOT_BUYER','OPEN_OVERSKILL_AGENCY_PILOT_OFFER']) {
    process.env[key]='';
    assert.throws(()=>auth.customerOrigin(),{code:'hosted_live_required'});
    assert.throws(()=>getCustomerStore(),{code:'hosted_live_required'});
    assert.deepEqual(fs.readdirSync(process.env.OPEN_OVERSKILL_DATA_DIR),[]);
    delete process.env[key];
  }
});

test('private draft cookies use secure host-only names for OIDC and customer sessions, refusing ambiguous credentials',async()=>{
  const {db,client} = draftFixture();
  const fixture = await oidcFixture({existingStore:true,claimsPatch:{sub:client.subject}});
  const {loginCookie,callback} = fixture;
  assert.match(loginCookie,/^__Host-open_overskill_login=/);
  const genericLogin = loginCookie.slice('__Host-'.length);
  for (const cookie of [genericLogin,loginCookie+'; '+loginCookie,loginCookie+'; '+genericLogin]) {
    assert.equal((await routes.callback.GET(request(callback,{headers:{cookie}}))).status,400);
  }
  assert.equal(fixture.getExchanges(),0);
  const response = await routes.callback.GET(request(callback,{headers:{cookie:loginCookie}}));
  assert.equal(response.status,303);
  const issued = response.headers.getSetCookie();
  assert.ok(issued.every(value=>/^__Host-/.test(value) && value.includes('Path=/; HttpOnly; SameSite=Lax;') &&
    value.includes('; Secure') && !/Domain=/i.test(value)));
  const cookie = issued.find(value=>value.startsWith('__Host-open_overskill_customer=')).split(';')[0];
  const req = value => request('/api/workspace',{headers:{cookie:value}});
  const generic = cookie.slice('__Host-'.length);
  const token = cookie.split('=')[1];
  const hash = auth.draftSessionHash(req(cookie));
  assert.equal(hash,hashCustomerToken(token));
  assert.equal(auth.draftSessionUser(hash).id,client.id);
  assert.equal(auth.draftSessionUser(token),undefined);
  assert.equal(db.getSessionByHash(token),undefined);
  for (const bad of [generic,cookie+'; '+cookie,generic+'; '+cookie,cookie+'; '+generic]) {
    assert.throws(()=>auth.draftSessionHash(req(bad)),{code:'customer_session_required'});
  }
  const stale = req(cookie);
  stale.headers.set('x-open-overskill-customer','old-account');
  assert.throws(()=>auth.draftSessionHash(stale),{code:'customer_session_changed'});
  const logout = routes.logout.POST(mutation('/api/customer/logout',{},cookie));
  assert.equal(logout.status,200);
  assert.deepEqual(logout.headers.getSetCookie().map(value=>value.split('=')[0]),
    ['__Host-open_overskill_customer','__Host-open_overskill_login']);
  assert.equal(auth.draftSessionUser(hash),undefined);
});

function expectExpiredAlias(response, name) {
  const matching = response.headers.getSetCookie().filter(value=>value.startsWith(name+'='));
  assert.deepEqual(matching,[name+'=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure']);
}

test('private draft logout revokes every exact host session even with conflicting aliases and duplicates',()=>{
  const {db,client} = draftFixture();
  const session = () => db.createSession(client.id,Date.now()+60000);
  const first = session(), second = session(), other = session();
  const active = token => auth.draftSessionUser(hashCustomerToken(token))?.id;
  const name = auth.CUSTOMER_SESSION_COOKIE;
  const alias = name+'='+other;
  const cookie = [alias,'__Host-'+name+'='+first,'__Host-'+name+'='+second,'__Host-'+name+'='+first,
    '__Host-'+name+' ='+other,auth.CUSTOMER_OIDC_COOKIE+'=stale'].join('; ');
  for (const token of [first,second,other]) assert.equal(active(token),client.id);
  assert.equal(auth.findCustomer(request('/api/workspace',{headers:{cookie}})),undefined);
  const foreign = mutation('/api/customer/logout',{},cookie);
  foreign.headers.set('origin','https://preview.example.invalid');
  assert.equal(routes.logout.POST(foreign).status,403);
  assert.equal(active(first),client.id);
  const logout = routes.logout.POST(mutation('/api/customer/logout',{},cookie));
  assert.equal(logout.status,200);
  assert.equal(active(first),undefined);
  assert.equal(active(second),undefined);
  assert.equal(active(other),client.id);
  expectExpiredAlias(logout,name);
  expectExpiredAlias(logout,auth.CUSTOMER_OIDC_COOKIE);
  const aliasOnly = routes.logout.POST(mutation('/api/customer/logout',{},alias));
  assert.equal(aliasOnly.status,200);
  expectExpiredAlias(aliasOnly,name);
  assert.equal(active(other),client.id);
});

test('private draft sign-in retries clear a stale login alias and replace only the host session',async()=>{
  const {db,client} = draftFixture();
  const options = {existingStore:true,claimsPatch:{sub:client.subject}};
  const initial = await oidcFixture(options);
  const alias = initial.loginCookie.slice('__Host-'.length);
  const ambiguous = initial.loginCookie+'; '+alias;
  const failed = await routes.callback.GET(request(initial.callback,{headers:{cookie:ambiguous,'sec-fetch-mode':'navigate'}}));
  assert.equal(failed.headers.get('location'),origin+'/workspace?access=expired');
  assert.equal(initial.getExchanges(),0);
  const retry = await oidcFixture({...options,cookie:ambiguous});
  expectExpiredAlias(retry.started,auth.CUSTOMER_OIDC_COOKIE);
  assert.match(retry.loginCookie,/^__Host-open_overskill_login=/);
  const current = db.createSession(client.id,Date.now()+60000);
  const other = db.createSession(client.id,Date.now()+60000);
  const name = auth.CUSTOMER_SESSION_COOKIE;
  const cookie = [retry.loginCookie,'__Host-'+name+'='+current,name+'='+other].join('; ');
  assert.equal(auth.draftSessionUser(hashCustomerToken(current)).id,client.id);
  const response = await routes.callback.GET(request(retry.callback,{headers:{cookie}}));
  assert.equal(response.status,303);
  assert.equal(retry.getExchanges(),1);
  assert.equal(auth.draftSessionUser(hashCustomerToken(current)),undefined);
  assert.equal(auth.draftSessionUser(hashCustomerToken(other)).id,client.id);
  expectExpiredAlias(response,name);
  const fresh = response.headers.getSetCookie().find(value=>value.startsWith('__Host-'+name+'=')).split(';')[0];
  assert.equal(auth.requireCustomer(request('/api/workspace',{headers:{cookie:fresh}})).id,client.id);
});

test('private draft access rechecks identity, session expiry and active invitation on every read',()=>{
  const {db,client,owner,invite,trusted} = draftFixture();
  const session = (user,until=Date.now()+60000) => hashCustomerToken(db.createSession(user.id,until));
  const hash = session(client);
  assert.equal(auth.draftSessionUser(hash).id,client.id);
  const ownerToken = db.createSession(owner.id,Date.now()+60000);
  assert.equal(auth.draftSessionUser(hashCustomerToken(ownerToken)),undefined);
  assert.throws(()=>auth.draftSessionHash(request('/api/workspace',{headers:{cookie:'__Host-open_overskill_customer='+ownerToken}})),{code:'draft_access_denied'});
  assert.equal(auth.draftSessionUser(session(client,Date.now()-1)),undefined);
  assert.equal(auth.draftSessionUser(session(db.upsertIdentity(trusted(managedRoster[1].subject)))),undefined);
  assert.equal(auth.draftSessionUser(session(db.upsertIdentity(identity(client.subject)))),undefined);
  db.updateOperator(owner.id,db.operatorSettings().revision,{target:client.id,paused:true});
  assert.equal(auth.draftSessionUser(hash).id,client.id);
  db.upsertIdentity({...trusted(client.subject),emailVerified:false});
  assert.equal(auth.draftSessionUser(hash),undefined);
  db.upsertIdentity(trusted(client.subject));
  invite(false);
  assert.equal(auth.draftSessionUser(hash),undefined);
  invite(true);
  assert.equal(auth.draftSessionUser(hash),undefined);
  const fresh = session(client);
  assert.equal(auth.draftSessionUser(fresh).id,client.id);
  process.env.OVERSKILL_MOCK='1';
  assert.equal(auth.draftSessionUser(fresh),undefined);
});

test('private draft zone pins the running installation and archive without restoring any session',async()=>{
  const {db,client} = draftFixture();
  const hash = hashCustomerToken(db.createSession(client.id,Date.now()+60000));
  const zone = process.env.OPEN_OVERSKILL_DRAFT_ZONE;
  const source = process.env.OPEN_OVERSKILL_DATA_DIR;
  const archive = path.join(path.dirname(source),'draft-backup');
  const restored = path.join(path.dirname(source),'draft-restore');
  const binding = {id:17,keyId:18,teamId:19,externalId:client.externalCreatorId};
  db.saveCreator(client.id,{key:'fixture-creator',binding,provisioned:{team:{id:binding.teamId}}});
  const {hostedSnapshot} = await import('../scripts/hosted-snapshot.mjs');
  const snapshot = (action,target) => hostedSnapshot(action,archive,target,sourceRoot,draftRules.hostedConfiguration(),CustomerStore,draftRules);
  const previous = process.umask(0o077);
  try {
    await snapshot('backup',source);
    for (const changed of ['another.example.invalid',undefined]) {
      if (changed) process.env.OPEN_OVERSKILL_DRAFT_ZONE=changed;
      else delete process.env.OPEN_OVERSKILL_DRAFT_ZONE;
      assert.throws(()=>getCustomerStore());
      await assert.rejects(snapshot('restore',restored));
      assert.ok(!fs.existsSync(restored));
    }
    process.env.OPEN_OVERSKILL_DRAFT_ZONE=zone;
    assert.equal(auth.draftSessionUser(hash).id,client.id);
    process.env.OPEN_OVERSKILL_DATA_DIR=restored;
    await snapshot('restore',restored);
    assert.equal(getCustomerStore().getCustomer(client.id).subject,client.subject);
    assert.equal(getCustomerStore().getSessionByHash(hash),undefined);
    assert.equal(auth.draftSessionUser(hash),undefined);
  } finally { process.umask(previous); }
});

// All accounts deliberately share a verified email. Nothing except the exact
// trusted subject can select an invitation, even after a previous successful login.
async function startSignIn(sub, beforeToken) {
  const fixture = await oidcFixture({existingStore:true, claimsPatch:{sub}, admin:sub==='fixture-admin', beforeToken});
  return () => routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}));
}
async function signIn(sub) {
  const response = await (await startSignIn(sub))();
  assert.equal(response.status,303);
  const cookie = sessionCookie(response);
  const {id} = auth.requireCustomer(request('/api/customer/me',{headers:{cookie}}));
  return {id,cookie};
}
async function assertNoLogin(finish) {
  const response = await finish();
  assert.ok([400,403,409].includes(response.status), 'A closed or stale login must be refused');
  assert.ok(!response.headers.getSetCookie().some(value=>value.startsWith(auth.CUSTOMER_SESSION_COOKIE+'=')));
  assert.doesNotMatch(await response.text(),/provider\||fixture-admin|builder@example.invalid|fixture-client-secret/);
}
async function invitationPilot() {
  hostedEnvironment();
  process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS = JSON.stringify(managedRoster);
  new CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR,'live',true).close();
  provider.whiteLabelAccess = async()=>({ok:true,json:{
    version:1,team_id:45,plan:'ultra',status:'active',entitled:true,provisioning_enabled:true,
  }});
  const owner = await signIn('fixture-admin');
  const read = async (actor=owner, status=200) => {
    const response = await operatorRoute.GET(request('/api/operator',{headers:{cookie:actor.cookie}}));
    assert.equal(response.status,status);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const report = await response.json();
    assert.doesNotMatch(JSON.stringify(report),/provider\||fixture-admin|builder@example.invalid|fixture-client-secret/);
    return report;
  };
  const change = async (body,actor=owner,headers={}) => {
    const req = mutation('/api/operator',body,actor.cookie);
    req.headers.set('x-open-overskill-customer',actor.id);
    for(const [key,value] of Object.entries(headers)) req.headers.set(key,value);
    return operatorRoute.POST(req);
  };
  const invite = async (label,active) => {
    const {revision,invitations} = await read();
    const {ref} = invitations.find(item=>item.label===label);
    const response = await change({action:'invitation',ref,active,revision});
    assert.equal(response.status,200);
    const updated = await response.json();
    assert.equal(updated.revision,revision+1);
    assert.equal(updated.invitations.find(item=>item.label===label).active,active);
    assert.doesNotMatch(JSON.stringify(updated),/provider\||fixture-admin|builder@example.invalid/);
  };
  return {owner,read,change,invite};
}

test('managed invitations start closed and admit only the approved subject after an administrator grant',async()=>{
  const {owner,read,change,invite} = await invitationPilot();
  const [a,b] = managedRoster;
  const {revision,invitations} = await read();
  assert.deepEqual(invitations.map(i=>i.label).sort(), [a.label,b.label].sort());
  assert.ok(invitations.every(i=>i.active===false && !i.memberId && typeof i.ref==='string' && i.ref));
  assert.notEqual(invitations[0].ref,invitations[1].ref);
  await assertNoLogin(await startSignIn(a.subject));
  assert.equal((await read()).total,1);

  const grant = {action:'invitation',revision,ref:invitations.find(i=>i.label===a.label).ref,active:true};
  for(const [headers,status] of [
    [{origin:'https://another.example.invalid'},403], [{host:'foreign.example.invalid'},403],
    [{'x-open-overskill-customer':'wrong account'},409],
  ]) assert.equal((await change(grant,owner,headers)).status,status);
  for(const bad of [{ref:b.subject},{ref:'unapproved'}]) assert.equal((await change({...grant,...bad})).status,409);
  for(const bad of [{active:'true'},{subject:'outsider'},{target:owner.id}]) assert.equal((await change({...grant,...bad})).status,400);
  assert.equal((await read()).revision,revision);
  const beforeGrant = await startSignIn(a.subject);
  await invite(a.label,true);
  await assertNoLogin(beforeGrant);
  assert.equal((await change({...grant,active:false})).status,409);
  for (const sub of [b.subject,a.subject.toUpperCase(),'outsider']) await assertNoLogin(await startSignIn(sub));
  assert.equal((await read()).total,1);

  const client = await signIn(a.subject);
  const report = await read();
  assert.equal(report.total,2);
  assert.equal(report.invitations.find(i=>i.label===a.label).memberId,client.id);
  assert.equal(getCustomerStore().getCreator(client.id).state,'unprovisioned');
  assert.equal((await read(client,403)).invitations,undefined);
  const extend = {...grant,revision:report.revision,ref:report.invitations.find(i=>i.label===b.label).ref};
  assert.equal((await change(extend,client)).status,403);
  provider.whiteLabelAccess = async()=>({ok:true,json:{
    version:1,team_id:45,plan:'ultra',status:'approval_required',entitled:true,provisioning_enabled:false,
  }});
  assert.equal((await change(extend)).status,403);
  await assertNoLogin(await startSignIn(b.subject));
  assert.deepEqual(guardedWorkspace.calls,[]);
});

async function templatePilot() {
  const pilot = await invitationPilot();
  const content = {title:'First appointment',headline:'Find your next step',question:'What would help?',
    choices:[{label:'A visit',result:'Choose a time.'},{label:'Information',result:'Read the guide.'}],cta:'Continue'};
  const publish = (revision,recipients,reference={})=>pilot.change({action:'template',revision,content,recipients,...reference});
  const refused = async(response,status,code)=>{
    assert.equal(response.status,status);
    assert.equal((await response.json()).code,code);
  };
  const slot = (report,client)=>report.invitations.find(i=>i.label===client.label);
  return {...pilot, publish, refused, slot};
}

test('reserving a quiz creates no client and only the invited verified identity can claim it',async()=>{
  const {owner,read,change,invite,publish,refused,slot}=await templatePilot();
  const [a,b]=managedRoster;
  const {visibleTemplate}=require(path.join(output,'lib/campaigns.js'));
  assert.ok((await read()).invitations.every(i=>!i.pendingRecipient));
  await invite(a.label,true);
  await invite(b.label,true);
  const initial=await read();
  const {ref,pendingRecipient:pending}=slot(initial,a);
  const grants=getCustomerStore().activeInvitationGrants();
  assert.equal(grants.length,2);
  assert.match(pending,/^pending_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(pending,slot(initial,b).pendingRecipient);
  assert.notEqual(pending,'pending_'+ref);
  for(const bad of [ref,'pending_'+ref,'pending_'+crypto.randomBytes(32).toString('base64url'),...grants]) {
    await refused(await publish(initial.revision,[bad]),400,'invalid_audience');
  }
  await refused(await publish(initial.revision,[pending,pending]),400,'invalid_audience');
  await refused(await change({action:'access',target:pending,paused:true,revision:initial.revision}),400,'invalid_member');
  const reservation=await publish(initial.revision,[pending]);
  assert.equal(reservation.status,200);
  const reserved=await reservation.json();
  for(const grant of grants) assert.ok(!JSON.stringify(reserved).includes(grant));
  assert.equal(reserved.total,1);
  assert.equal(slot(reserved,a).memberId,undefined);
  const template=reserved.templates[0];
  assert.deepEqual(template.recipients,[pending]);
  assert.equal(visibleTemplate(template,owner.id),undefined);

  const denied=await oidcFixture({existingStore:true,claimsPatch:{sub:a.subject,email_verified:false}});
  await assertNoLogin(()=>routes.callback.GET(request(denied.callback,{headers:{cookie:denied.loginCookie}})));
  await assertNoLogin(await startSignIn(a.subject.toUpperCase()));
  const peer=await signIn(b.subject);
  const waiting=await read();
  assert.equal(waiting.total,2);
  assert.equal(slot(waiting,a).pendingRecipient,pending);
  assert.deepEqual(waiting.templates,[template]);
  assert.equal(visibleTemplate(waiting.templates[0],peer.id),undefined);
  assert.ok(!JSON.stringify(await read(peer,403)).includes(pending));

  const client=await signIn(a.subject);
  const linked=await read();
  assert.equal(linked.total,3);
  assert.equal(slot(linked,a).memberId,client.id);
  assert.equal(slot(linked,a).pendingRecipient,undefined);
  assert.equal(linked.members.find(m=>m.id===peer.id).name,linked.members.find(m=>m.id===client.id).name);
  assert.deepEqual(linked.templates,[{...template,recipients:[client.id]}]);
  assert.equal(visibleTemplate(linked.templates[0],peer.id),undefined);
  const {recipients,...publicQuiz}=template;
  assert.deepEqual(visibleTemplate(linked.templates[0],client.id),publicQuiz);
  assert.equal(getCustomerStore().getCreator(client.id).state,'unprovisioned');
  assert.deepEqual(guardedWorkspace.calls,[]);
  const {id,version}=template;
  assert.equal(linked.revision,waiting.revision+1);
  await refused(await publish(waiting.revision,[peer.id],{id,version}),409,'stale_settings');
  await refused(await publish(linked.revision,[pending],{id,version}),400,'invalid_audience');

  const pause=await change({action:'access',target:client.id,paused:true,revision:linked.revision});
  assert.equal(pause.status,200);
  await invite(a.label,false);
  await invite(a.label,true);
  assert.equal((await signIn(a.subject)).id,client.id);
  const again=await read();
  assert.equal(again.members.find(m=>m.id===client.id).paused,1);
  assert.deepEqual(again.templates,linked.templates);
});

for(const revoke of [false,true]) test('extending a quiz audience binds the added invitation to its first sign-in, revoked: '+revoke,async()=>{
  const {read,change,invite,publish,refused,slot}=await templatePilot();
  const {visibleTemplate}=require(path.join(output,'lib/campaigns.js'));
  const [a,b]=managedRoster;
  await invite(a.label,true);
  const client=await signIn(a.subject);
  const posted=await publish((await read()).revision,[client.id]);
  assert.equal(posted.status,200);
  const [original]=(await posted.json()).templates;
  const {id,version}=original;
  const quiz=visibleTemplate(original,client.id);
  await invite(b.label,true);
  const before=await read();
  const pending=slot(before,b).pendingRecipient;
  const extend={action:'extend_audience',revision:before.revision,id,version,recipients:[client.id,pending]};
  await refused(await change(extend,client),403,'operator_required');
  await refused(await change({...extend,recipients:[client.id,slot(before,b).ref]}),400,'invalid_audience');
  const response=await change(extend);
  assert.equal(response.status,200);
  const waiting=await response.json();
  assert.equal(waiting.revision,before.revision+1);
  assert.equal(waiting.total,before.total);
  assert.equal(slot(waiting,b).memberId,undefined);
  assert.deepEqual(waiting.templates,[{...original,recipients:[client.id,pending]}]);
  assert.deepEqual(visibleTemplate(waiting.templates[0],client.id),quiz);
  if(revoke) {
    const login=await startSignIn(b.subject);
    await invite(b.label,false);
    await invite(b.label,true);
    await assertNoLogin(login);
    const renewed=await read();
    const replacement=slot(renewed,b).pendingRecipient;
    assert.notEqual(replacement,pending);
    await refused(await change({...extend,revision:renewed.revision,recipients:[client.id,replacement]}),400,'invalid_audience');
  }
  const peer=await signIn(b.subject);
  const after=await read();
  assert.notEqual(peer.id,client.id);
  assert.equal(slot(after,b).memberId,peer.id);
  assert.deepEqual(after.templates,[{...original,recipients:[client.id,revoke?pending:peer.id]}]);
  assert.deepEqual(visibleTemplate(after.templates[0],client.id),quiz);
  assert.deepEqual(visibleTemplate(after.templates[0],peer.id),revoke?undefined:quiz);
  await refused(await change({...extend,revision:waiting.revision,recipients:null}),409,'stale_settings');
  assert.equal(getCustomerStore().getCreator(peer.id).state,'unprovisioned');
  assert.deepEqual(guardedWorkspace.calls,[]);
});

test('revoking a pending quiz before sign-in requires a fresh selection even for the same client',async()=>{
  const {read,invite,publish,refused,slot}=await templatePilot();
  const [a]=managedRoster;
  await invite(a.label,true);
  const invited=await read();
  const pending=slot(invited,a).pendingRecipient;
  const reservation=await publish(invited.revision,[pending]);
  assert.equal(reservation.status,200);
  const {id,version}=(await reservation.json()).templates[0];
  const oldLogin=await startSignIn(a.subject);
  await invite(a.label,false);
  assert.equal(slot(await read(),a).pendingRecipient,undefined);
  await invite(a.label,true);
  await assertNoLogin(oldLogin);
  const renewed=await read();
  const replacement=slot(renewed,a).pendingRecipient;
  assert.match(replacement,/^pending_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(replacement,pending);
  assert.deepEqual(renewed.templates[0].recipients,[pending]);
  await refused(await publish(renewed.revision,[pending],{id,version}),400,'invalid_audience');
  const client=await signIn(a.subject);
  const after=await read();
  assert.deepEqual(after.templates[0].recipients,[pending]);
  assert.equal((await publish(after.revision,[client.id],{id,version})).status,200);
  assert.deepEqual((await read()).templates[0].recipients,[client.id]);
});

test('restoring a signed backup preserves a bound recipient but cannot revive a pending assignment',async()=>{
  const {read,invite,publish,change,slot}=await templatePilot();
  const [a,b]=managedRoster;
  await invite(a.label,true);
  await invite(b.label,true);
  const waiting=await read();
  const pending=slot(waiting,a).pendingRecipient;
  const saved=await publish(waiting.revision,[pending,slot(waiting,b).pendingRecipient]);
  assert.equal(saved.status,200);
  const peer=await signIn(b.subject);
  const before=await read();
  assert.deepEqual(before.templates[0].recipients,[pending,peer.id]);

  // The actual offline archive verifier requires a ready creator. Use the
  // already signed-in peer, leaving the first client without an account.
  const db=getCustomerStore();
  const binding={id:17,keyId:18,teamId:19,externalId:db.getCustomer(peer.id).externalCreatorId};
  db.saveCreator(peer.id,{key:'fixture-creator',binding,provisioned:{team:{id:binding.teamId}}});
  const {hostedSnapshot}=await import('../scripts/hosted-snapshot.mjs');
  const rules=require(path.join(output,'lib/customer-configuration.js'));
  const source=process.env.OPEN_OVERSKILL_DATA_DIR;
  const archive=path.join(path.dirname(source),'quiz-backup');
  const restored=path.join(path.dirname(source),'quiz-restore');
  const previous=process.umask(0o077);
  try {
    await hostedSnapshot('backup',archive,source,sourceRoot,rules.hostedConfiguration(),CustomerStore,rules);
    process.env.OPEN_OVERSKILL_DATA_DIR=restored;
    await hostedSnapshot('restore',archive,restored,sourceRoot,rules.hostedConfiguration(),CustomerStore,rules);
  } finally { process.umask(previous); }

  const owner=await signIn('fixture-admin');
  let report=await read(owner);
  assert.deepEqual(report.templates,before.templates);
  assert.ok(report.invitations.every(i=>!i.active && !i.pendingRecipient));
  await assertNoLogin(await startSignIn(a.subject));
  for(const client of [a,b]) {
    const ref=slot(report,client).ref;
    const grant=await change({action:'invitation',ref,active:true,revision:report.revision},owner);
    assert.equal(grant.status,200);
    report=await grant.json();
  }
  assert.notEqual(slot(report,a).pendingRecipient,pending);
  assert.equal((await signIn(b.subject)).id,peer.id);
  const first=await signIn(a.subject);
  const after=await read(owner);
  assert.equal(slot(after,a).memberId,first.id);
  assert.deepEqual(after.templates,before.templates);
  assert.equal(getCustomerStore().getCreator(peer.id).state,'ready');
});

test('named template sharing and pause controls follow the invited account, even with matching profiles', async()=>{
  const {owner,read,change,invite,publish,refused} = await templatePilot();
  const [a,b] = managedRoster;
  await invite(a.label,true);
  await invite(b.label,true);
  const first = await signIn(a.subject);
  const waiting = await read();
  assert.equal(waiting.invitations.find(i=>i.label===b.label).memberId,undefined);
  await refused(await publish(waiting.revision,[owner.id]),400,'invalid_audience');
  const second = await signIn(b.subject);
  const live = await read();
  assert.equal(live.revision,waiting.revision);
  assert.notEqual(first.id,second.id);
  const clientNames=live.members.filter(m=>m.id!==owner.id).map(m=>m.name);
  assert.equal(clientNames.length,2);
  assert.equal(clientNames[0],clientNames[1]);
  for (const [slot,client] of [[a,first],[b,second]]) {
    assert.equal(live.invitations.find(i=>i.label===slot.label).memberId,client.id);
  }
  const published = await publish(live.revision,[first.id]);
  assert.equal(published.status,200);
  const previous = await published.json();
  const {id,version} = previous.templates[0];
  const ref={id,version};
  assert.deepEqual(previous.templates[0].recipients,[first.id]);
  await invite(a.label,false);
  const removed=await read();
  await refused(await publish(previous.revision,[first.id],ref),409,'stale_settings');
  await refused(await publish(removed.revision,[second.id,first.id],ref),400,'invalid_audience');
  await refused(await change({action:'access',target:first.id,paused:true,revision:removed.revision}),400,'invalid_member');
  assert.deepEqual(await read(),removed);
  assert.deepEqual(removed.templates,previous.templates);
  const next=await publish(removed.revision,[second.id],ref);
  assert.equal(next.status,200);
  await invite(a.label,true);
  const returned=await signIn(a.subject);
  assert.equal(returned.id,first.id);
  const restored=await read();
  assert.deepEqual(restored.templates[0].recipients,[second.id]);
  assert.equal(restored.templates[0].version,version+1);
  const paused=await change({action:'access',target:first.id,paused:true,revision:restored.revision});
  assert.equal(paused.status,200);
  const shared=await publish((await paused.json()).revision,[first.id,second.id],{id,version:version+1});
  assert.equal(shared.status,200);
  assert.equal((await shared.json()).members.find(m=>m.id===first.id).paused,1);
});

test('a verified owner can still revoke clients when the plan lapses or the billing service is offline',async()=>{
  const {read,change,invite} = await invitationPilot();
  const [a,b] = managedRoster;
  await invite(a.label,true);
  await invite(b.label,true);
  const client = await signIn(a.subject), peer = await signIn(b.subject);
  const view = actor=>workspaceView.GET(request('/api/workspace?view=limits',{headers:{cookie:actor.cookie}}));
  const remove = (report,label)=>({action:'invitation',active:false,revision:report.revision,
    ref:report.invitations.find(item=>item.label===label).ref});
  provider.whiteLabelAccess = async()=>({ok:true,json:{
    version:1,team_id:45,plan:'ultra',status:'approval_required',entitled:true,provisioning_enabled:false,
  }});
  const limited = await read();
  assert.equal(limited.status,'approval_required');
  assert.deepEqual(Object.keys(limited).sort(),['invitations','plan','revision','status','teamId']);
  assert.equal(limited.teamId,45);
  assert.deepEqual(Object.keys(limited.invitations[0]).sort(),['active','label','ref']);
  const first = remove(limited,a.label);
  assert.equal((await change(first,client)).status,403);
  assert.equal((await change(first)).status,200);
  assert.equal((await change(remove(limited,b.label))).status,409);
  assert.equal((await view(client)).status,401);
  assert.equal((await view(peer)).status,200);
  assert.equal((await change({...first,active:true,revision:(await read()).revision})).status,403);
  provider.whiteLabelAccess = async()=>{throw new Error('Offline');};
  const offline = await read();
  assert.equal(offline.status,'unavailable');
  assert.deepEqual(Object.keys(offline).sort(),['invitations','plan','revision','status']);
  assert.deepEqual(offline.invitations.map(item=>item.label),[b.label]);
  assert.equal((await change({...first,active:true,revision:offline.revision})).ok,false);
  const revoked = await change(remove(offline,b.label));
  assert.equal(revoked.status,200);
  assert.deepEqual((await revoked.json()).invitations,[]);
  assert.equal((await view(peer)).status,401);
  await assertNoLogin(await startSignIn(a.subject));
  await assertNoLogin(await startSignIn(b.subject));
});

test('removing and reinviting one creator invalidates every old login without losing their account or blocking a peer',async()=>{
  const {read,invite} = await invitationPilot();
  const [a,b] = managedRoster;
  await invite(a.label,true);
  await invite(b.label,true);
  const first = await signIn(a.subject), second = await signIn(a.subject), peer = await signIn(b.subject);
  assert.equal(first.id,second.id);
  assert.notEqual(first.id,peer.id);
  const db = getCustomerStore();
  db.saveApp(first.id,app(db.getCustomer(first.id)));
  const view = actor=>request('/api/workspace?view=limits',{headers:{cookie:actor.cookie}});
  const pending = await startSignIn(a.subject);
  await invite(a.label,false);
  assert.equal((await workspaceView.GET(view(first))).status,401);
  assert.equal((await workspaceView.GET(view(peer))).status,200);
  const [pathname,route] = workspaceRoutes[0];
  const attempt = mutation(pathname,{},first.cookie);
  attempt.headers.set('x-open-overskill-customer',first.id);
  assert.equal((await route.POST(attempt)).status,401);
  assert.deepEqual(guardedWorkspace.calls,[]);
  await invite(a.label,true);
  // This second browser made no request between removal and reinstatement.
  assert.equal((await workspaceView.GET(view(second))).status,401);
  await assertNoLogin(pending);
  const restored = await signIn(a.subject);
  assert.equal(restored.id,first.id);
  assert.equal(db.getApp(restored.id,'app-local').name,'Test app');
  assert.equal(db.getApp(peer.id,'app-local'),undefined);
  assert.equal((await read()).total,3);
  assert.equal(auth.requireCustomer(view(peer)).id,peer.id);
});

test('an invitation change during the identity provider exchange invalidates a consumed login attempt',async()=>{
  const {read,invite} = await invitationPilot();
  const [client] = managedRoster;
  await invite(client.label,true);
  let changed = false;
  const pending = await startSignIn(client.subject, async()=>{
    await invite(client.label,false);
    await invite(client.label,true);
    changed = true;
  });
  await assertNoLogin(pending);
  assert.equal(changed,true);
  assert.equal((await read()).total,1);
  assert.ok((await signIn(client.subject)).id);
});

test('managed storage refuses a direct-admission downgrade and a renamed roster entry cannot inherit an invitation',async()=>{
  const {invite} = await invitationPilot();
  const [a,b] = managedRoster;
  await invite(a.label,true);
  await invite(b.label,true);
  const client = await signIn(a.subject), peer = await signIn(b.subject);
  const reopen = ()=>new CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR,'live');
  process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS = JSON.stringify([a.subject,b.subject]);
  assert.throws(reopen,{code:'hosted_storage_unavailable'});
  const restart = roster=>{
    process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS = JSON.stringify(roster);
    const service = reopen();
    try {
      service.beginHostedSession();
      assert.equal(service.getSession(client.cookie.split('=')[1]),undefined);
      assert.equal(service.getSession(peer.cookie.split('=')[1]).userId,peer.id);
    } finally { service.close(); }
  };
  restart([{...a,label:'Agency client replacement'},b]);
  restart(managedRoster);
  await assertNoLogin(await startSignIn(a.subject));
  assert.equal((await signIn(b.subject)).id,peer.id);
});

test('hosting rechecks invitations, email verification and issuer on existing sessions before creator writes',async()=>{
  hostedEnvironment();
  new CustomerStore(process.env.OPEN_OVERSKILL_DATA_DIR,'live',true).close();
  const store=getCustomerStore();
  const original={...identity('second|client'),issuer:process.env.OPEN_OVERSKILL_OIDC_ISSUER};
  const user=store.upsertIdentity(original);
  const login=record=>auth.CUSTOMER_SESSION_COOKIE+'='+store.createSession(record.id,Date.now()+60_000);
  const cookie=login(user);
  const me=async value=>(await routes.me.GET(request('/api/customer/me',{headers:{cookie:value}}))).json();
  assert.equal((await me(cookie)).user.id,user.id);
  const foreign=store.upsertIdentity({...original,issuer:'https://other.example.invalid'});
  const unverified=store.upsertIdentity({...original,subject:'stable-fixture-user',emailVerified:false});
  for(const record of [foreign,unverified])assert.equal((await me(login(record))).authenticated,false);
  process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS='["stable-fixture-user"]';
  const activity = await workspaceView.GET(request('/api/workspace?view=activity',{headers:{cookie:login(user)}}));
  assert.equal(activity.status,401);
  const [pathname,route]=workspaceRoutes[0];
  const req=mutation(pathname,{},cookie);
  req.headers.set('X-Open-Overskill-Customer',user.id);
  assert.equal((await route.POST(req)).status,401);
  assert.deepEqual(guardedWorkspace.calls,[]);
  assert.equal(store.getSession(cookie.split('=')[1]),undefined);
  assert.equal(store.getCustomer(user.id).externalCreatorId,user.externalCreatorId);
  process.env.OPEN_OVERSKILL_CREATOR_SUBJECTS='["second|client"]';
  assert.equal((await me(cookie)).authenticated,false);
});

test('OIDC rejects unverified email, wrong nonce, issuer, audience, expiry, and invalid signatures without sessions',async()=>{
  const variants=[{claimsPatch:{email_verified:false}},{claimsPatch:{nonce:'wrong-nonce'}},{claimsPatch:{iss:'https://foreign.invalid'}},{claimsPatch:{aud:'foreign-client'}},{claimsPatch:{exp:1}},{tamper:true}];
  for(const variant of variants){
    process.env.OPEN_OVERSKILL_DATA_DIR=fs.mkdtempSync(path.join(output,'oidc-invalid-'));
    const fixture=await oidcFixture(variant);const response=await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}));
    assert.ok(response.status>=400);assert.equal(response.headers.getSetCookie().some(x=>x.startsWith(auth.CUSTOMER_SESSION_COOKIE+'=')),false);
    const body=await response.json();assert.doesNotMatch(JSON.stringify(body),/fixture-client-secret|fixture-only-token|stable-fixture-user/);
    assert.equal((await routes.callback.GET(request(fixture.callback,{headers:{cookie:fixture.loginCookie}}))).status,400);
  }
});

test('pending submissions bind once; stale polling cannot overwrite newer writes or another customer app',()=>{
  const store=getCustomerStore();const alice=store.upsertIdentity(identity('alice'));const bob=store.upsertIdentity(identity('bob'));
  const pending={...app(alice),appId:'',submissionState:'pending'};store.saveApp(alice.id,pending);
  const submitted={...pending,appId:'real-backend-app',jobId:'new-job',submissionState:'confirmed'};store.saveApp(alice.id,submitted);
  assert.equal(store.compareAndSwapApp(alice.id,pending,{...pending,name:'stale'}),false);
  assert.equal(store.getApp(alice.id,pending.id).jobId,'new-job');
  assert.equal(store.compareAndSwapApp(alice.id,submitted,{...submitted,name:'Current name'}),true);
  assert.throws(()=>store.saveApp(alice.id,{...submitted,appId:'other-backend'}),/immutable/);
  assert.throws(()=>store.saveApp(bob.id,{...app(bob),appId:'real-backend-app'}),/UNIQUE constraint/);
});

test('database files never contain raw session credentials and reject the wrong encryption key',()=>{
  const directory=process.env.OPEN_OVERSKILL_DATA_DIR;const key=crypto.randomBytes(32).toString('base64');process.env.OPEN_OVERSKILL_ENCRYPTION_KEY=key;
  const store=new CustomerStore(directory,'live');const user=store.upsertIdentity(identity('alice'));const session=store.createSession(user.id,Date.now()+60000);
  store.saveCreator(user.id,{key:'must-remain-encrypted',provisioned:{team:{id:17}}});store.close();
  const raw=fs.readFileSync(path.join(directory,'customers-live.sqlite'));assert.equal(raw.includes(Buffer.from(session)),false);assert.equal(raw.includes(Buffer.from('must-remain-encrypted')),false);assert.equal(raw.includes(Buffer.from(hashCustomerToken(session))),true);
  process.env.OPEN_OVERSKILL_ENCRYPTION_KEY=crypto.randomBytes(32).toString('base64');const wrong=new CustomerStore(directory,'live');assert.throws(()=>wrong.getCreator(user.id));wrong.close();
});

test('only a pristine provisioning claim is releasable after a known preflight failure',()=>{
  const store=getCustomerStore();const user=store.upsertIdentity(identity('alice'));
  assert.equal(store.claimProvisioning(user.id),true);store.releaseProvisioning(user.id);assert.equal(store.claimProvisioning(user.id),true);
  store.markCreatorState(user.id,'recovery_required');store.releaseProvisioning(user.id);assert.equal(store.getCreator(user.id).state,'recovery_required');assert.equal(store.claimProvisioning(user.id),false);
  store.saveCreator(user.id,{key:'encrypted-existing-key',provisioned:{team:{id:3}}});store.markCreatorState(user.id,'provisioning');store.releaseProvisioning(user.id);assert.equal(store.getCreator(user.id).key,'encrypted-existing-key');assert.equal(store.claimProvisioning(user.id),false);
});
