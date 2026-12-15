const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const { join, resolve, dirname } = require("node:path");
const ts = require("typescript");
const root = resolve(__dirname, "..");
const text = path => readFileSync(join(root, path), "utf8");
const spec = JSON.parse(text("openapi.json"));

// Exercise the real route with each environment isolated from the developer's shell.
function handler(env) {
  function load(file) {
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    const local = name => name.startsWith("node:") ? require(name) :
      load((name.startsWith("@/") ? join(root, name.slice(2)) : resolve(dirname(file), name)) + ".ts");
    new Function("exports", "require", "process", code)(exports, local, { env });
    return exports;
  }
  return load(join(root, "app/api/agent/setup/route.ts")).GET;
}
const host = "127.0.0.1:3577";
const probe = (env = {}, headers = {}) => handler(env)(new Request("http://"+host+"/api/agent/setup", {
  headers: { host, ...headers },
}));

test("demo discovery matches the local OpenAPI response and exposes no account configuration", async () => {
  assert.equal(spec.openapi, "3.1.1");
  assert.equal(spec.servers[0].url.replace("{port}",spec.servers[0].variables.port.default), "http://"+host);
  assert.deepEqual(Object.keys(spec.paths), ["/api/agent/setup","/llms.txt"]);
  for (const path of Object.values(spec.paths)) assert.deepEqual(Object.keys(path),["get"]);
  const r = await probe({ OVERSKILL_MOCK: "1", OPEN_OVERSKILL_OPERATOR_TOKEN: "private-test-marker" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.json();
  const schema = spec.components.schemas.Setup;
  function exact(s) {
    if (Object.hasOwn(s,"const")) return s.const;
    assert.equal(s.additionalProperties, false);
    return Object.fromEntries(s.required.map(k=>[k,exact(s.properties[k])]));
  }
  assert.deepEqual(body, exact(schema));
  assert.match(spec.paths["/api/agent/setup"].get.description, /optional two-client tour.*website prompt.*plain \/admin.*unassigned quiz draft/);
  assert.equal(body.liveActions, false);
  assert.equal(body.mode, "demo");
  assert.equal(body.version, 1);
  assert.doesNotMatch(JSON.stringify(body), /private-test-marker/);
  assert.equal((await probe({ OPEN_OVERSKILL_ORIGIN: "http://127.0.0.1:3589" },{ host:"127.0.0.1:3589" })).status,200);
});

test("live, hosted and mismatched origins disclose no demo capabilities", async () => {
  for (const [env,headers] of [
    [{OVERSKILL_MOCK:"0"}],[{OVERSKILL_MOCK:"false"}],[{OPEN_OVERSKILL_HOSTED:"1"}],
    [{OVERSKILL_LIVE_ENABLED:"1"}],[{OPEN_OVERSKILL_ORIGIN:"http://wrong.invalid"}],
    [{},{host:"wrong.invalid"}],[{},{origin:"https://wrong.invalid"}],
  ]) {
    const r=await probe(env,headers);
    assert.equal(r.status,404);
    assert.equal(await r.text(),"");
  }
});

test("agent discovery points to bundled guides and actual commands", () => {
  const index=text("llms.txt");
  assert.match(index,/^# Open Overskill\n\n> /);
  const skill=text("skills/open-overskill/SKILL.md");
  assert.match(skill,/^---\nname: open-overskill\ndescription: .+\n/);
  const paths=Array.from(index.matchAll(/https:\/\/raw\.githubusercontent\.com\/OverskillDev\/open-overskill\/main\/([^)]+)\)/g),m=>m[1]);
  for (const file of ["AGENTS.md","skills/open-overskill/SKILL.md","openapi.json","SETUP_WITH_AN_AGENT.md"]) assert.ok(paths.includes(file));
  for (const file of paths) assert.ok(existsSync(join(root,file)) || (file==="AGENTS.md" && existsSync(join(root,"release",file))),file);
  const scripts = JSON.parse(text("package.json")).scripts;
  assert.equal(scripts.mcp,"node scripts/agency-mcp.mjs");
  assert.equal(scripts["agent:brand"],"node scripts/agent-brand.mjs");
  assert.equal(scripts["agent:quiz"],"node scripts/agent-quiz.mjs");
  assert.match(skill,/prepare_agency_quiz/);
  assert.match(index,/agent:quiz/);
});
