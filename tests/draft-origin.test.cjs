const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { Script } = require('node:vm');
const ts = require('typescript');
const { loadPilotRules } = require('../scripts/load-pilot-rules.mjs');

// No process environment or network in this context. Each read gets two
// synthetic upstream responses and its own clock.
const security = loadPilotRules({});
const filename = join(__dirname, '../lib/draft-origin.ts');
const gateway = new Script(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { filename });
const target = { appId:'Ab3-X', jobId:'job-7', builder:'https://builder.agency.test:8443', key:'fixture-creator-key' };
const origin = 'https://preview-ab3-x.overskill.app';
const now = Date.UTC(2030, 0, 1);
const signed = seconds => ({
  grant:'v1.' + (now/1000 + seconds) + '.' + 'a'.repeat(64),
  expires_at:new Date(now + seconds*1000).toISOString(),
});
const payload = { schema:'creator_preview_v1', app_id:target.appId, job_id:target.jobId, origin, ...signed(30) };
const privateHeaders = {
  'Cache-Control':'Private, no-store', 'CDN-Cache-Control':'no-store', 'Cloudflare-CDN-Cache-Control':'no-store',
};
function grant(patch = {}) {
  return Response.json({...payload,...patch}, { headers:{...privateHeaders,Vary:'Origin, X-API-Key, Authorization'} });
}
function file(body = '<h1>Private</h1>', mime = 'text/html; charset=UTF-8') {
  return new Response(body, { headers:{
    ...privateHeaders, 'Content-Type':mime,
    'Content-Security-Policy':"default-src 'self'; frame-ancestors 'self' " + target.builder,
  }});
}
function fixture({authorization = grant(), artifact = file()} = {}) {
  const calls = [];
  let time = now;
  const api = {};
  gateway.runInNewContext({
    exports:api, Buffer, AbortSignal,
    Date:class extends Date { static now() { return time; } },
    require(name) { assert.equal(name, './pilot-security'); return security; },
    async fetch(url, options) {
      calls.push({url,options});
      assert.ok(calls.length <= 2, 'Unexpected additional upstream request');
      return calls.length === 1 ? authorization : artifact;
    },
  });
  return {
    calls, advance:ms=>{ time += ms; },
    read:({owner=target,path='/',method='GET',current=()=>true,expected,report}={})=>api.draftFile(owner,path,method,current,expected,report),
  };
}
async function refused(responses, count, input) {
  const {read,calls} = fixture(responses);
  await assert.rejects(read(input), {status:409,code:'draft_unavailable'});
  assert.equal(calls.length, count);
}

test('the exact app and job go to Core, and only the short grant goes to the pinned preview host',async()=>{
  const artifact = file();
  for (const header of ['X-Overskill-Draft','X-API-Key','X-Overskill-Preview-Attempt','Access-Control-Allow-Origin','ETag']) {
    artifact.headers.set(header,'upstream-only');
  }
  const {read,calls} = fixture({artifact});
  const result = await read();
  assert.equal(result.status,200);
  assert.equal(result.body.toString(),'<h1>Private</h1>');
  assert.deepEqual(calls.map(c=>[c.url,c.options.method]),[
    ['https://www.overskill.com/api/v1/creator_previews','POST'],[origin+'/','GET'],
  ]);
  const [core,preview] = calls.map(c=>c.options);
  assert.deepEqual(JSON.parse(core.body),{app_id:target.appId,job_id:target.jobId});
  assert.deepEqual(Object.fromEntries(new Headers(core.headers)),{
    accept:'application/json','content-type':'application/json','x-api-key':target.key,
  });
  assert.equal(preview.body,undefined);
  assert.deepEqual(Object.fromEntries(new Headers(preview.headers)),{'x-overskill-draft':payload.grant});
  for (const options of [core,preview]) {
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.doesNotMatch(JSON.stringify(result.headers),/upstream-only|fixture-creator-key|overskill\.app/i);
  assert.equal(result.headers['Content-Type'],'text/html; charset=utf-8');
  const csp = result.headers['Content-Security-Policy'].split(';').map(part=>part.trim());
  assert.deepEqual(csp.filter(part=>part.startsWith('frame-ancestors')),['frame-ancestors '+target.builder]);
  for (const rule of ["default-src 'none'","base-uri 'none'","form-action 'none'","connect-src 'none'",
    "worker-src 'none'",'sandbox allow-scripts allow-same-origin']) assert.ok(csp.includes(rule));
  assert.equal(result.headers['Origin-Agent-Cluster'],'?1');
  assert.match(result.headers['Permissions-Policy'],/camera=\(\)/);
});

test('approved reads require the sealed attempt and source on every grant without exposing either to the app',async()=>{
  const expected={previewVerificationId:981137,sourceDigest:'09bf'.repeat(16)};
  const proof={preview_verification_id:expected.previewVerificationId,source_digest:expected.sourceDigest};
  for (const request of [{method:'HEAD'},{method:'GET'},{method:'GET',path:'/assets/quiz.js'}]) {
    const {read,calls}=fixture({authorization:grant(proof)});
    const result=await read({...request,expected});
    assert.equal(result.status,200);
    assert.equal(calls.length,2);
    assert.deepEqual(JSON.parse(calls[0].options.body),{app_id:target.appId,job_id:target.jobId});
    for (const field of [String(proof.preview_verification_id),proof.source_digest]) {
      assert.ok(!JSON.stringify([calls[1],result]).includes(field));
    }
    for (const patch of [{},{preview_verification_id:981137},{source_digest:expected.sourceDigest},
      {...proof,preview_verification_id:981138},{...proof,preview_verification_id:'981137'},
      {...proof,source_digest:'a'.repeat(64)},{...proof,source_digest:expected.sourceDigest.toUpperCase()}]) {
      const stale=fixture({authorization:grant(patch)});
      await assert.rejects(stale.read({...request,expected}),{status:409,code:'stale_publication'});
      assert.equal(stale.calls.length,1,'refuse before asking the preview worker for a file');
    }
  }
});

test('HEAD checks the origin without returning content, and GET preserves static bytes',async()=>{
  const head = fixture({artifact:file(null)});
  assert.equal((await head.read({method:'HEAD'})).body,undefined);
  assert.equal(head.calls[1].options.method,'HEAD');
  const bytes = Buffer.from([0,255,128,32]);
  const artifact = file(bytes,'image/png');
  artifact.headers.delete('Content-Security-Policy');
  const image = fixture({artifact});
  const result = await image.read({path:'/assets/images/card-1.png'});
  assert.equal(image.calls[1].url,origin+'/assets/images/card-1.png');
  assert.deepEqual(result.body,bytes);
  assert.equal(result.headers['Content-Type'],'image/png');
});

test('non-static paths, unsupported methods and invalid targets stop before either request',async()=>{
  for (const path of ['', 'x', '//example.test', '/./x', '/../x', '/.hidden','/a/%2e/b', '/a//b', '/a/',
    '/a?query=1','/a#hash','/a\\b','/API','/api/users','/__draft/exchange','/_next/a','/Sw.Js','/'+'a'.repeat(512)]) {
    await refused({},0,{path});
  }
  for (const method of ['POST','PUT','OPTIONS','DELETE','get']) await refused({},0,{method});
  for (const patch of [{appId:''},{appId:'wrong.host'},{appId:'a'.repeat(56)},{appId:'-bad'},{jobId:''},{key:''}]) {
    await refused({},0,{owner:{...target,...patch}});
  }
});

test('a grant must bind the exact creator operation, derived HTTPS host, syntax and expiry',async()=>{
  for (const patch of [
    {schema:'creator_preview_v2'},{app_id:'ab3-x'},{job_id:'job-8'},{grant:null},{grant:123},
    {grant:payload.grant.replace('v1.','v2.')},{grant:payload.grant.slice(0,-1)},
    {grant:payload.grant.toUpperCase()},{expires_at:null},{expires_at:'invalid'},
    {expires_at:signed(29).expires_at},signed(0),signed(-1),signed(31),
  ]) await refused({authorization:grant(patch)},1);
  for (const address of ['https://preview-other.overskill.app',origin+'/',origin+':443',origin+'/index.html',
    origin+'?test',origin+'#fragment',origin+'.example.test',origin.replace('https:','http:'),
    'https://login@preview-ab3-x.overskill.app',target.builder]) {
    await refused({authorization:grant({origin:address})},1);
  }
});

test('both upstream responses require private no-store policy and prohibit redirects or cookies',async()=>{
  for (const stage of ['authorization','artifact']) {
    for (const [name,value] of [
      ['Cache-Control','private'],['Cache-Control','no-store'],['Cache-Control','private, no-store, public'],
      ['CDN-Cache-Control','max-age=60'],['Cloudflare-CDN-Cache-Control',null],
      ['Location','https://other.example.test'],['Set-Cookie','session=upstream'],
    ]) {
      const res = stage==='authorization' ? grant() : file();
      if (value===null) res.headers.delete(name); else res.headers.set(name,value);
      await refused({[stage]:res},stage==='authorization' ? 1 : 2);
    }
    const followed = stage==='authorization' ? grant() : file();
    Object.defineProperty(followed,'redirected',{value:true});
    await refused({[stage]:followed},stage==='authorization' ? 1 : 2);
    for (const status of [206,302,401,404,503]) {
      const res = new Response('upstream-only',{status,headers:privateHeaders});
      await refused({[stage]:res},stage==='authorization' ? 1 : 2);
    }
  }
});

test('grant JSON requires both credential variants in Vary and stays within 4096 bytes',async()=>{
  for (const [name,value] of [['Vary','Authorization'],['Vary','X-API-Key'],['Content-Type','text/plain']]) {
    const authorization = grant();
    authorization.headers.set(name,value);
    await refused({authorization},1);
  }
  const json = JSON.stringify(payload);
  const response = body=>new Response(body,{headers:grant().headers});
  const invalid = fixture({authorization:response('{')});
  await assert.rejects(invalid.read());
  assert.equal(invalid.calls.length,1);
  await refused({authorization:response(json.padEnd(4097))},1);
  assert.equal((await fixture({authorization:response(json.padEnd(4096))}).read()).status,200);
});

test('HTML requires one explicit builder frame policy and static files require a supported MIME type',async()=>{
  for (const policy of [null,"default-src 'self'","frame-ancestors *",'frame-ancestors '+target.builder+'.example.test',
    'frame-ancestors https://builder.agency.test','frame-ancestors '+target.builder+"; frame-ancestors 'self'"]) {
    const artifact = file();
    if (policy) artifact.headers.set('Content-Security-Policy',policy);
    else artifact.headers.delete('Content-Security-Policy');
    await refused({artifact},2);
  }
  for (const [path,mime] of [['/','text/plain'],['/index.html','text/javascript'],['/assets/app.js','application/octet-stream']]) {
    await refused({artifact:file('fixture',mime)},2,{path});
  }
});

test('loss of access after the grant or after the final byte and expiry during a read suppress the result',async()=>{
  await refused({},1,{current:()=>false});
  let checks = 0;
  await refused({},2,{current:()=>++checks === 1});
  assert.equal(checks,2);
  const delayed = fixture({artifact:file(new ReadableStream({
    pull(controller) { delayed.advance(30_000); controller.enqueue(Buffer.from('late')); controller.close(); },
  },{highWaterMark:0}))});
  await assert.rejects(delayed.read(),{code:'draft_unavailable'});
  assert.equal(delayed.calls.length,2);
});

test('even a split credential or an oversized stream never reaches the client',async()=>{
  for (const value of [payload.grant,target.key]) {
    const body = new ReadableStream({start(c) {
      c.enqueue(Buffer.from('before '+value.slice(0,8)));
      c.enqueue(Buffer.from(value.slice(8)+' after'));
      c.close();
    }});
    await refused({artifact:file(body)},2);
  }
  const size = 8*1024*1024;
  const atLimit = fixture({artifact:file(Buffer.alloc(size),'image/png')});
  assert.equal((await atLimit.read({path:'/a.png'})).body.length,size);
  let cancelled = false;
  const body = new ReadableStream({
    start(c) { c.enqueue(Buffer.alloc(size)); c.enqueue(Buffer.alloc(1)); },
    cancel() { cancelled = true; },
  });
  await refused({artifact:file(body)},2);
  assert.equal(cancelled,true);
});

test('only a matching approved root document reports a deadline to the builder and no timing to the draft',async()=>{
  const expected={previewVerificationId:731, sourceDigest:'7f'.repeat(32)};
  const proof={preview_verification_id:731,source_digest:expected.sourceDigest};
  const iso=d=>new Date(now+d).toISOString();
  const value={checked_at:iso(0),submit_by:iso(300_000),expires_at:iso(1_200_000)};
  async function read(publication_window, input={}, artifact=file()){
    const calls=[];
    const mock=fixture({authorization:grant({...proof,publication_window}),artifact});
    const reply=await mock.read({expected,report:info=>calls.push(info && {...info}),...input});
    assert.equal(reply.status,200);
    assert.ok(!JSON.stringify([reply,mock.calls[1]]).includes('submit_by'));
    assert.ok(!JSON.stringify([reply,mock.calls[1]]).includes(value.submit_by));
    return calls;
  }
  for(const method of ['GET','HEAD']){
    assert.deepEqual(await read(value,{method}),[{submitBy:now+300_000,expiresAt:now+1_200_000}]);
    assert.deepEqual(await read({...value,submit_by:iso(-1_000_000),expires_at:iso(-100_000)},{method}),
      [{submitBy:now-1_000_000,expiresAt:now-100_000}]);
  }
  for(const bad of [undefined,null,{},'bad',{...value,checked_at:iso(-60_000)},{...value,checked_at:iso(40_000)},
    {...value,expires_at:iso(1_200_001)},{...value,submit_by:iso(300_000).replace('.000Z','Z')},
    {...value,submit_by:iso(604_800_000),expires_at:iso(605_700_000)}]){
    assert.deepEqual(await read(bad),[null]);
  }
  assert.deepEqual(await read(value,{expected:undefined}),[]);
  assert.deepEqual(await read(value,{path:'/app.js'},file('void 0','text/javascript')),[]);
  assert.deepEqual(await read(value,{},file('')),[]);
});
