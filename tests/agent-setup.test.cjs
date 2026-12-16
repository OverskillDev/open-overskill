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
const website = "?workflow=website";
const probe = (env = {}, headers = {}, query = "") => handler(env)(new Request("http://"+host+"/api/agent/setup"+query, {
  headers: { host, ...headers },
}));

function exact(s) {
  if (Object.hasOwn(s,"const")) return s.const;
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, Object.keys(s.properties));
  return Object.fromEntries(s.required.map(k=>[k,exact(s.properties[k])]));
}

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
  assert.deepEqual(body, exact(schema));
  assert.deepEqual(body, {
    version: 1, mode: "demo", liveActions: false,
    pages: { example: "/?example=agency#agency", admin: "/admin?example=agency&walkthrough=quiz",
      workspace: "/workspace", help: "/help" },
    docs: { index: "/llms.txt", api: "/openapi.json" },
    steps: ["preview_brand", "save_in_demo", "import_quiz", "verify_client_isolation"],
  });
  assert.match(spec.paths["/api/agent/setup"].get.description, /optional two-client tour.*website prompt.*plain \/admin.*unassigned quiz draft/);
  assert.equal(body.liveActions, false);
  assert.equal(body.mode, "demo");
  assert.equal(body.version, 1);
  assert.doesNotMatch(JSON.stringify(body), /private-test-marker/);
  assert.equal((await probe({ OPEN_OVERSKILL_ORIGIN: "http://127.0.0.1:3589" },{ host:"127.0.0.1:3589" })).status,200);
});

test("website discovery offers only plain Admin and stops at a private unsaved draft", async () => {
  const get = spec.paths["/api/agent/setup"].get;
  const [parameter] = get.parameters;
  assert.equal(parameter.name, "workflow");
  assert.equal(parameter.in, "query");
  assert.equal(parameter.required, false);
  assert.deepEqual(parameter.schema.enum, ["website"]);
  const variants = get.responses["200"].content["application/json"].schema.oneOf;
  assert.deepEqual(variants.map(s => s.$ref), ["#/components/schemas/Setup", "#/components/schemas/WebsiteSetup"]);
  const alt = "127.0.0.1:3589";
  const r = await probe({ OPEN_OVERSKILL_ORIGIN: "http://"+alt, OPEN_OVERSKILL_OPERATOR_TOKEN: "private-test-marker" },
    { host: alt, origin: "http://"+alt }, website);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.has("set-cookie"), false);
  const body = await r.json();
  assert.deepEqual(body, exact(spec.components.schemas.WebsiteSetup));
  assert.equal(body.version, 2);
  assert.equal(body.workflow, "website");
  assert.equal(body.mode, "demo");
  assert.equal(body.liveActions, false);
  assert.equal(body.pages.admin, "/admin");
  assert.ok(body.steps.includes("verify_every_answer"));
  assert.equal(body.steps.at(-1), "stop_at_unassigned_draft");
  assert.deepEqual(body.stop, { quiz: "unsaved", audience: "none", publish: false });
  assert.doesNotMatch(JSON.stringify(body), /walkthrough|verify_client_isolation|private-test-marker/);
});

test("unsupported and ambiguous queries never default to a client tour", async () => {
  const get = handler({});
  for (const query of ["?workflow", "?workflow=", "?workflow=Website", "?workflow=tour",
    "?version=2", website+"&workflow=website", website+"&workflow=tour", website+"&other=1", "?other=1&workflow=website"]) {
    const r = await get(new Request("http://"+host+"/api/agent/setup"+query, { headers: { host } }));
    assert.equal(r.status, 404, query);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(await r.text(), "");
  }
});

test("live, hosted and mismatched origins disclose no demo capabilities", async () => {
  for (const [env,headers] of [
    [{OVERSKILL_MOCK:"0"}],[{OVERSKILL_MOCK:"false"}],[{OPEN_OVERSKILL_HOSTED:"1"}],
    [{OVERSKILL_LIVE_ENABLED:"1"}],[{OPEN_OVERSKILL_ORIGIN:"http://wrong.invalid"}],
    [{},{host:"wrong.invalid"}],[{},{origin:"https://wrong.invalid"}],
  ]) {
    for (const query of ["",website]) {
      const r=await probe(env,headers,query);
      assert.equal(r.status,404);
      assert.equal(await r.text(),"");
    }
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
  assert.equal(scripts["agent:handoff"],"node scripts/agent-handoff.mjs");
  assert.equal(scripts["agent:quiz"],"node scripts/agent-quiz.mjs");
  for(const guide of [index,skill,text("SETUP_WITH_AN_AGENT.md")]){
    assert.ok(guide.includes("prepare_agency_brand"));
    assert.ok(guide.includes("agent:brand -- --export"));
  }
  assert.match(skill,/prepare_agency_quiz/);
  assert.match(index,/agent:quiz/);
});

const publicGuide = name => existsSync(join(root, "release", name)) ? "release/"+name : name;

test("entry guides distinguish a files-only prompt from permission to start a demo", () => {
  const instructions=publicGuide("AGENTS.md");
  for (const name of [instructions,"llms.txt","skills/open-overskill/SKILL.md","SETUP_WITH_AN_AGENT.md"]) {
    const guide=text(name);
    assert.ok(guide.includes('"workflow": "files-only"'),name);
    assert.match(guide,/files-only[^\n]*stop/i,name);
    for (const term of ["prepare_agency_handoff", "agent:handoff", "defaultValues", "before_setup", "at_unassigned_draft"]) {
      assert.ok(guide.includes(term), name+" missing "+term);
    }
    assert.match(guide, /original validated `brand` object/i, name);
  }
});

test("the MCP section checks both website tasks together even when read in isolation", () => {
  const section = text("SETUP_WITH_AN_AGENT.md").split("### Optional MCP server\n")[1].split("\n## ")[0];
  assert.match(section, /prepare_agency_handoff.*original JSON block.*string.*`json`/);
  assert.match(section, /Files only.*before_setup.*files\.brand.*files\.quiz.*stop/);
  assert.match(section, /Working demo.*at_unassigned_draft.*original validated.*brand.*files\.quiz/);
  assert.doesNotMatch(section, /call just the two preparation tools|brand and quiz separately/i);
});

test("the published brand and quiz examples work together for both website tasks", async () => {
  const { prepareHandoff } = await import("../scripts/agent-handoff.mjs");
  const guide = text("SETUP_WITH_AN_AGENT.md");
  const custom = JSON.parse(guide.split("## Check a copied prompt\n")[1].split("```json\n")[1].split("\n```")[0]);
  const quiz = JSON.parse(guide.split("### Prepare a quiz from your own wording\n")[1].split("<<'JSON'\n")[1].split("\nJSON\n")[0]);
  assert.equal(custom.mark, "");
  for (const brand of [{ name: custom.name }, custom]) {
    for (const filesOnly of [false, true]) {
      const input = filesOnly ? { workflow: "files-only", brand, quiz } : { brand, quiz };
      const report = prepareHandoff(JSON.stringify(input));
      assert.equal(report.stop, filesOnly ? "before_setup" : "at_unassigned_draft");
      assert.deepEqual(report.files.quiz.content, quiz);
      assert.deepEqual(report.files.brand, {
        format: "open-overskill-brand", version: 1, ...brand, ...report.defaultValues,
      });
      if (brand === custom) assert.deepEqual(report.defaultValues, { color: "iris" });
    }
  }
});

test("owner guides explain how to reopen a private quiz outside the agent's tab", () => {
  for (const name of [publicGuide("AGENTS.md"), publicGuide("README.md"), "llms.txt", "skills/open-overskill/SKILL.md", "SETUP_WITH_AN_AGENT.md"]) {
    const guide = text(name);
    assert.ok(guide.includes("Customize your brand"), name);
    assert.match(guide, /unsaved quiz.*new tab.*Explore as Alice.*Templates → Import quiz.*campaign\.quiz\.json/i, name);
  }
});
