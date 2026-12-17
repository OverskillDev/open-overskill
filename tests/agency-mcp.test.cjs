const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { Client } = require("@modelcontextprotocol/client");
const { StdioClientTransport } = require("@modelcontextprotocol/client/stdio");

const root = resolve(__dirname, "..");
const marker = "fixture-never-display";
const { execFileSync } = require("node:child_process");

function serverCopy(t) {
  const copy = fs.mkdtempSync(join(tmpdir(), "agency-mcp-"));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.mkdirSync(join(copy, "scripts"));
  for (const file of ["agency-brand.mjs", "agency-mcp.mjs", "agent-handoff.mjs", "agent-quiz.mjs"]) {
    fs.copyFileSync(join(root, "scripts", file), join(copy, "scripts", file));
  }
  fs.mkdirSync(join(copy, "lib"));
  for (const file of ["agency-brand-profile.ts", "quiz-template.ts", "white-label.ts"]) {
    fs.copyFileSync(join(root, "lib", file), join(copy, "lib", file));
  }
  fs.symlinkSync(join(root, "node_modules"), join(copy, "node_modules"), "dir");
  return copy;
}

async function connect(t, mode, directory = root) {
  const client = new Client({ name: "starter-test", version: "1.0.0" }, { versionNegotiation: { mode } });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(directory, "scripts/agency-mcp.mjs")],
    cwd: tmpdir(), env: { OVERSKILL_PARTNER_API_KEY: marker },
  });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal(client.getServerVersion().name, "open-overskill");
  assert.equal(client.getNegotiatedProtocolVersion(), mode === "legacy" ? "2025-11-25" : mode.pin);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    "agency_capabilities", "plan_agency_setup", "prepare_agency_brand", "prepare_agency_handoff", "prepare_agency_quiz", "read_agency_guide",
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.openWorldHint, false);
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  const call = async (name, args = {}, error = false) => {
    const response = await client.callTool({ name, arguments: args });
    const serialized = JSON.stringify(response);
    for (const value of [directory, root, marker]) assert.ok(!serialized.includes(value));
    assert.equal(!!response.isError, error, response.content[0].text);
    if (response.structuredContent) assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
    return response.structuredContent ?? response.content[0].text;
  };
  return Object.assign(call, { instructions: client.getInstructions(), tools, client });
}

test("legacy stdio discovers local guides and reads setup sections from another working directory", async t => {
  const call = await connect(t, "legacy");
  const info = await call("agency_capabilities");
  assert.match(info.limits, /Hosted activation requires separate approval/);
  assert.ok(info.simulated.includes("Credit usage"));
  const guides = ["README.md", "SETUP_WITH_AN_AGENT.md", "WHITE_LABEL.md", "skills/open-overskill/SKILL.md", "llms.txt",
    "EXAMPLES.md", "CUSTOMER_AUTH.md"];
  if (!fs.existsSync(join(root, "RELEASE_STATUS.md"))) guides.push("HOSTED_PILOT.md");
  assert.deepEqual(info.guides, guides);
  for (const guide of info.guides) {
    const text = await call("read_agency_guide", { guide });
    assert.match(text, /overskill|builder|agency/i);
  }
  const section = await call("read_agency_guide", { guide: "WHITE_LABEL.md", section: "Brand your builder" });
  assert.match(section, /^### Brand your builder/);
  assert.match(section, /Upload logo/);
  assert.doesNotMatch(section, /### Who can see/);
  const clients = await call("read_agency_guide", { guide: "EXAMPLES.md", section: "Run an agency with two clients" });
  assert.match(clients, /Bob and Cara/);
  const accounts = await call("read_agency_guide", { guide: "CUSTOMER_AUTH.md", section: "Invite the first agency clients" });
  assert.match(accounts, /invitation list/);
  if (guides.includes("HOSTED_PILOT.md")) {
    const install = await call("read_agency_guide", { guide: "HOSTED_PILOT.md", section: "First installation only" });
    assert.match(install, /explicit approval/);
    for (const action of ["review_billing", "confirm_ultra_with_sales", "confirm_workspace_with_sales", "wait_for_activation"])
      assert.ok(install.includes(action));
    assert.match(install, /Pack review.*Quiz only/);

    assert.match(install, /npm run agency:verify/);
    for (const reason of ["agency_signin_unavailable", "agency_signin_mismatch", "agency_signin_incomplete"])
      assert.ok(install.includes(reason));
    assert.match(install, /real sign-in and callback/);
    assert.match(install, /Share only the reason code/);
  }
  await call("read_agency_guide", { guide: "WHITE_LABEL.md", section: "missing" }, true);
});

test("2026 stdio validates public Admin fields and plans a gated local demo without applying settings", async t => {
  const call = await connect(t, { pin: "2026-07-28" });
  const plan = await call("plan_agency_setup");
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.setup, ["npm run setup", "npm run doctor -- --customer"]);
  assert.deepEqual(plan.requiredDoctor, { ready: true, demo: true, target: "customer" });
  assert.equal(plan.startIfReady, "npm run dev");
  assert.equal(plan.settings.name, "Forma Studio");
  assert.equal(plan.settings.mark, "FS");
  assert.equal(plan.settings.support, "team@example.invalid");
  const custom = { name: "Lake Studio", support: "Team@example.invalid", customColor: "#ABc345", appLimit: 100, dailyLimit: 1000 };
  const { settings, defaults } = await call("plan_agency_setup", custom);
  assert.deepEqual(settings, { ...plan.settings, ...custom, mark: "", customColor: "#abc345" });
  assert.deepEqual(defaults.sort(), ["assistant", "instructions", "mark", "welcome"]);
  for (const input of [
    { name: " " }, { name: "a".repeat(37) }, { mark: "abcd" }, { assistant: "a".repeat(29) },
    { welcome: "hello\nworld" }, { instructions: "a\u202eb" }, { support: "missing-email" },
    { instructions: "a".repeat(501) }, { customColor: "#fff" }, { appLimit: 0 }, { appLimit: 101 },
    { dailyLimit: 1.5 }, { dailyLimit: 1001 }, { instructions: "password=" + marker }, { token: marker },
    { logo: ".env.local" }, { apply: true },
  ]) await call("plan_agency_setup", input, true);
  assert.deepEqual(await call("plan_agency_setup"), plan);
});

for (const mode of ["legacy", { pin: "2026-07-28" }]) {
  test("MCP exposes the local onboarding documents in full in " + (mode.pin || mode), async t => {
    const { client } = await connect(t, mode);
    const { resources } = await client.listResources();
    const docs = new Map([
      ["llms.txt", "text/plain"],
      ["SETUP_WITH_AN_AGENT.md", "text/markdown"],
      ["skills/open-overskill/SKILL.md", "text/markdown"],
      ["openapi.json", "application/json"],
    ]);
    assert.deepEqual(resources.map(entry => entry.uri).sort(), [...docs.keys()].map(file => "overskill://starter/" + file).sort());
    for (const [file, mimeType] of docs) {
      const uri = "overskill://starter/" + file;
      assert.equal(resources.find(item => item.uri === uri).mimeType, mimeType);
      const { contents: [content] } = await client.readResource({ uri });
      assert.equal(content.uri, uri);
      assert.equal(content.mimeType, mimeType);
      assert.equal(content.text, fs.readFileSync(join(root, file), "utf8"));
      assert.ok(!content.text.includes(marker));
      if (file === "openapi.json") {
        const operation = JSON.parse(content.text).paths["/api/agent/setup"].get;
        assert.match(operation.description, /Files only.*skip.*Working demo/i);
      }
    }
  });

  test("MCP reads only the listed local documents from regular files in " + (mode.pin || mode), async t => {
    const copy = serverCopy(t);
    fs.writeFileSync(join(copy, ".env.local"), marker);
    fs.symlinkSync(".env.local", join(copy, "llms.txt"));
    fs.mkdirSync(join(copy, "other/open-overskill"), { recursive: true });
    fs.symlinkSync("other", join(copy, "skills"), "dir");
    fs.writeFileSync(join(copy, "other/open-overskill/SKILL.md"), marker);
    fs.writeFileSync(join(copy, "openapi.json"), marker.repeat(20000));
    const { client } = await connect(t, mode, copy);
    for (const file of [".env.local", "llms.txt", "skills/open-overskill/SKILL.md", "openapi.json", "SETUP_WITH_AN_AGENT.md"]) {
      await assert.rejects(client.readResource({ uri: "overskill://starter/" + file }),
        error => !error.message.includes(marker) && !error.message.includes(copy));
    }
  });

  test("MCP discovery separates Files only from Working demo before setup in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    assert.match(call.instructions, /agency_capabilities.*prepare_agency_handoff.*files-only.*Working demo/);
    const description = name => call.tools.find(tool => tool.name === name).description;
    assert.match(description("agency_capabilities"), /Files only.*Working demo/);
    assert.match(description("plan_agency_setup"), /local demo only.*Files only.*prepare_agency_brand.*prepare_agency_quiz/i);
    const { localDemo } = await call("agency_capabilities");
    const files = localDemo.find(step => step.startsWith("Files only"));
    assert.match(files, /files-only.*prepare_agency_handoff.*before_setup.*structuredContent\.files\.brand.*structuredContent\.files\.quiz.*stop/i);
    assert.doesNotMatch(files, /plan_agency_setup|npm run|\/api\/|--apply/);
    const demo = localDemo.find(step => step.startsWith("Working demo"));
    assert.match(demo, /brand and quiz.*prepare_agency_handoff.*at_unassigned_draft.*Use the website prompt.*unsaved, unassigned/i);
    assert.ok(localDemo.some(step => /two-client tour.*separately requested/i.test(step)));
    const plan = await call("plan_agency_setup", { name: "Harborlight Studio" });
    assert.match(plan.prerequisites, /Files only.*stop before setup/i);
    assert.match(plan.walkthrough.join(" "), /Working demo.*website prompt.*workflow=website.*unsaved, unassigned/);
    assert.match(plan.walkthrough.join(" "), /original validated brand object on stdin.*Do not pass the exported files.brand/);
    for (const text of [demo, plan.walkthrough.join(" ")]) {
      assert.match(text, /brand is saved locally.*draft stays in this tab.*Explore as Alice → Templates → Import quiz → campaign.quiz.json/);
    }
    await call("plan_agency_setup", { workflow: "files-only", name: "Harborlight Studio" }, true);
  });

  test("prepare_agency_handoff checks both parts before returning either in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const handoff = (json, error) => call("prepare_agency_handoff", { json }, error);
    const brand = { name: "Café Studio" };
    const quiz = {
      title: "First workout", headline: "Find your class", question: "What do you enjoy?", cta: "Find times",
      choices: [{ label: "Music", result: "Try a dance class." }, { label: "Weights", result: "Try strength training." }],
    };
    const custom = { ...brand, mark: "", assistant: "Dawn", welcome: "Find your next class", customColor: "#5Ac842" };
    const preparedQuiz = await call("prepare_agency_quiz", quiz);
    for (const input of [
      { brand, quiz }, { workflow: "files-only", brand, quiz },
      { brand: custom, quiz }, { workflow: "files-only", brand: custom, quiz },
    ]) {
      const json = JSON.stringify(input, null, 2);
      const report = await handoff(json);
      const profile = await call("prepare_agency_brand", input.brand);
      assert.deepEqual(report.files, { brand: profile, quiz: preparedQuiz });
      const { mark, assistant, welcome, color, customColor } = profile;
      assert.deepEqual(report.defaultValues, input.brand === custom ? { color } : { mark, assistant, welcome, color, customColor });
      assert.equal(report.workflow, input.workflow || "website");
      assert.equal(report.stop, input.workflow ? "before_setup" : "at_unassigned_draft");
      const cli = execFileSync(process.execPath, [join(root, "scripts/agent-handoff.mjs")], {
        cwd: tmpdir(), input: json, encoding: "utf8", env: { PATH: process.env.PATH },
      });
      assert.deepEqual(JSON.parse(cli), report);
    }
    for (const json of [
      JSON.stringify({ workflow: "website", brand, quiz }),
      JSON.stringify({ workflow: "files-only", brand, quiz, audience: marker }),
      JSON.stringify({ brand: { name: marker }, quiz: { ...quiz, choices: [] } }),
      JSON.stringify({ brand: { name: marker + "@example.invalid" }, quiz }),
      JSON.stringify({ brand, quiz }).replace('"name":', '"name":"' + marker + '","name":'),
      JSON.stringify({ brand: { ...brand, mark: "CS" }, quiz }),
      JSON.stringify({ brand: { ...custom, welcome: marker + "@example.invalid" }, quiz }),
      JSON.stringify({ workflow: "files-only", brand: { ...custom, support: "help@example.invalid" }, quiz }),
      JSON.stringify({ workflow: "files-only", brand: custom, quiz }).replace('"welcome":', '"welcome":"' + marker + '","w\\u0065lcome":'),
    ]) {
      const error = await handoff(json, true);
      assert.equal(typeof error, "string");
      assert.doesNotMatch(error, /open-overskill-(brand|quiz)|Café Studio|First workout/);
    }
    await handoff({ brand, quiz }, true);
    await call("prepare_agency_handoff", { json: JSON.stringify({ brand, quiz }), apply: true }, true);
  });

  test("prepare_agency_brand returns only the portable CLI file in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const info = await call("agency_capabilities");
    assert.ok(info.localDemo.some(step => step.includes("prepare_agency_brand")));
    const input = { name: "Café Studio", mark: "CS", assistant: "Leaf", welcome: "What will you build?", customColor: "#ABc345" };
    const packet = await call("prepare_agency_brand", input);
    assert.deepEqual(packet, { format: "open-overskill-brand", version: 1, ...input, color: "iris", customColor: "#abc345" });
    const cli = execFileSync(process.execPath, [join(root, "scripts/agent-brand.mjs"), "--export"], {
      cwd: tmpdir(), input: JSON.stringify(input), encoding: "utf8", env: {},
    });
    assert.equal(cli, JSON.stringify(packet, null, 2) + "\n");
    const minimal = await call("prepare_agency_brand", { name: input.name });
    assert.equal(minimal.mark, "");
    assert.equal(minimal.customColor, "#341c72");
    assert.equal(minimal.assistant, "Fern");
    await call("prepare_agency_brand", {}, true);
    for (const invalid of [
      { name: " " }, { name: "@" + marker }, { assistant: "a".repeat(29) }, { mark: "abcd" },
      { welcome: "https://example.invalid/" + marker }, { customColor: "#abc" },
      { support: "help@example.invalid" }, { instructions: marker }, { logo: marker },
      { appLimit: 2 }, { dailyLimit: 4 }, { color: "iris" }, { apply: true },
    ]) await call("prepare_agency_brand", { ...input, ...invalid }, true);
    assert.deepEqual(await call("prepare_agency_brand", input), packet);
  });

  test("brand export errors stay private and an agent can correct the plan in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    for (const [field, value] of [
      ["name", "Studio @ Main"], ["mark", "@FS"], ["assistant", "@" + marker],
      ["welcome", "Visit www.example.invalid/" + marker], ["welcome", "\ufeff" + marker],
    ]) {
      const error = await call("plan_agency_setup", { [field]: value }, true);
      assert.ok(error.includes("Check " + field + " for brand export"));
      assert.ok(!error.includes(value));
    }
    const { planBrand } = await import("../scripts/agency-brand.mjs");
    const input = { name: "Café Studio", mark: "山", assistant: "Fern", welcome: "Choose your class 🌱", support: "team@example.invalid" };
    const plan = await call("plan_agency_setup", input);
    assert.equal(plan.dryRun, true);
    assert.deepEqual(plan.settings, planBrand(input));
  });

  test("agents route client lookups to the owner without handling references in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const section = "Find a client by account reference";
    const index = await call("read_agency_guide", { guide:"SETUP_WITH_AN_AGENT.md", section:"Optional MCP server" });
    assert.ok(index.includes("`WHITE_LABEL.md` | `" + section + "`"));
    const skill = await call("read_agency_guide", { guide:"skills/open-overskill/SKILL.md" });
    assert.ok(skill.includes(section));
    assert.match(skill,/Never take a real reference as input or operate the live console/);
    const guide = await call("read_agency_guide", { guide:"WHITE_LABEL.md", section });
    assert.match(guide,/Admin → Creators.*Find client.*leaves access, credits and apps unchanged/);
    assert.match(guide,/No match.*Never pick someone by name/);
    assert.match(guide,/verify the client’s identity.*Resume.*Refresh limits/);
    assert.match(guide,/Keep real references out of chat, prompts, URLs and tool calls/);
  });

  test("agents distinguish verified enrollment, invitation and a fixed pilot roster in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const guide = (guide, section) => call("read_agency_guide", { guide, section });
    const skill = await guide("skills/open-overskill/SKILL.md");
    assert.match(skill, /Invite the first agency clients.*When access changes/);
    assert.match(skill, /Never ask for identity values or email links/);
    const section = "Help a verified client sign in";
    assert.ok(skill.includes(section));
    const index = await guide("SETUP_WITH_AN_AGENT.md", "Optional MCP server");
    assert.ok(index.includes("`SETUP_WITH_AN_AGENT.md` | `" + section + "`"));
    const help = await guide("SETUP_WITH_AN_AGENT.md", section);
    assert.match(help, /Verify your email.*another device.*Account updated.*same account/);
    assert.match(help, /Check your invitation.*owner.*private window/);
    assert.match(help, /Create workspace.*existing app.*stop here/);
    assert.match(help, /before the invitation.*Continue securely/);
    assert.match(help, /Copy reference.*Refresh creators.*never with the agent.*If they differ, stop/);
    const enrollment = await guide("CUSTOMER_AUTH.md", "Invite the first agency clients");
    assert.match(enrollment, /this specific OIDC application/);
    assert.match(enrollment, /fresh sign-in.*Continue securely/);
    const change = await guide("CUSTOMER_AUTH.md", "When access changes");
    assert.match(change, /Ordinary managed installation.*add a second client/);
    assert.match(change, /Supervised pilot.*both client subjects and the buyer.*blocks startup/);
    assert.match(change, /keep the original volume and settings/);
    const operator = await guide("WHITE_LABEL.md", "Invite or remove a client");
    assert.match(operator, /label correction requires a fresh invitation/);
    assert.match(operator, /Changing either subject or the buyer blocks startup/);
  });

  test("agents distinguish setup support from interrupted setup in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const section = "Help a client finish workspace setup";
    const index = await call("read_agency_guide", { guide:"SETUP_WITH_AN_AGENT.md", section:"Optional MCP server" });
    assert.ok(index.includes("`WHITE_LABEL.md` | `" + section + "`"));
    const skill = await call("read_agency_guide", { guide:"skills/open-overskill/SKILL.md" });
    assert.ok(skill.includes(section));
    assert.match(skill,/Do not collect the reference, infer account history, retry setup or attempt recovery/);
    const guide = await call("read_agency_guide", { guide:"WHITE_LABEL.md", section });
    assert.match(guide,/Workspace setup needs support.*Contact support.*privately.*Keep the original account/);
    assert.match(guide,/Workspace setup needs review.*only if .*Locate existing workspace/);
    assert.match(guide,/Keep real client data out of AI chats and agent tools/);
    assert.doesNotMatch(guide,/creator_account_link_required|### I left the editor/);
  });

  test("agents distinguish returning buyers, restored pilots and payment reversals in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const read = (guide, section) => call("read_agency_guide", { guide, section });
    const skill = await read("skills/open-overskill/SKILL.md");
    const index = await read("SETUP_WITH_AN_AGENT.md", "Optional MCP server");
    const section = "Help a paying client return";
    const payments = "Review activity or find an earlier payment";
    for (const [guide, heading] of [
      ["SETUP_WITH_AN_AGENT.md", section], ["WHITE_LABEL.md", payments], ["HOSTED_PILOT.md", "Before reopening"],
    ]) {
      assert.ok(skill.includes(heading));
      assert.ok(index.includes("`" + guide + "` | `" + heading + "`"));
    }
    const help = await read("SETUP_WITH_AN_AGENT.md", section);
    assert.match(help, /identifiers, receipts and credentials out of agent chats and tools/);
    assert.match(help, /Restored pilot.*pauses and outstanding payments.*before reinviting.*stay closed.*Recovery help/);
    assert.match(help, /Check your original workspace.*privately with the owner.*out of agent prompts.*cannot create a workspace/);

    assert.match(help, /No purchase record in this backup.*cannot prove payment or failure.*Don’t pay again.*out of agent tools/);
    for (const guide of [help, skill]) {
      assert.match(guide, /email ask you to pay again.*Leave the email link closed.*Don’t pay again.*Refresh purchase/);
      assert.match(guide, /Previous purchases → Check status.*Get billing help.*Help.*button is missing.*that order’s.*Billing support details.*privately.*out of agent chats and tools/);
      assert.match(guide, /Payment pending.*open link after payment was submitted.*Refresh purchase.*unsure.*leave checkout closed.*Get billing help.*Only the buyer.*Never check that box or open checkout/);
      assert.match(guide, /Review receipt.*Review credits.*no order is listed/);
      assert.match(guide, /First build declined.*no new app.*Check your first build.*result is unknown.*Refresh saved apps/);
      assert.match(guide, /Keep your app idea.*Copy app idea.*Show text.*original tab.*Never ask for the text/);
      assert.match(guide, /(?:Don’t|Never) retry or pay again.*Review receipt.*Get billing help.*agency.*out of agent prompts/);
    }
    assert.match(help, /Review updated quiz.*Links by answer.*Reuse a saved button.*Cancel.*Replace saved quiz.*Leave that choice to the client.*private links out of agent tools/);
    assert.match(skill, /Review updated quiz.*Never match by position or replace a client’s save.*Only the client who saved the quiz chooses the buttons and confirms.*Replace saved quiz/);
    assert.match(skill, /No purchase record in this backup.*cannot confirm.*without collecting order details/);
    assert.match(skill, /Reinviting cannot create a workspace.*Never accept an account reference/);
    assert.match(help, /Check your invitation.*same verified account.*fresh sign-in.*Continue securely/);
    assert.match(help, /Resume quiz.*payment alone does not approve a supervised build/);
    assert.match(help, /expected saved work.*Create workspace.*stop/);
    assert.match(help, /Sign-in removed.*label correction.*active plan.*Access removed.*Reinvite.*Preview return message/);
    assert.match(help, /Paused.*review receipts.*pause in place.*Resume.*plan is inactive/);
    assert.match(help, /original account.*Check account.*Your apps.*Credits & account.*Refresh purchase.*Previous purchases → Check status/);
    assert.match(help, /missing receipt.*Don’t pay again or create a replacement workspace.*Payment reversed/);
    assert.match(await read("WHITE_LABEL.md", payments), /Refresh purchase.*Previous purchases.*Check status/);
    if ((await call("agency_capabilities")).guides.includes("HOSTED_PILOT.md")) {
      assert.match(await read("HOSTED_PILOT.md", "Before reopening"), /Restored pilot.*Recovery help/);
    }
  });

  test("agents can explain billing support without collecting client data in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const section = "Help a client after a payment reversal";
    const index = await call("read_agency_guide", { guide: "SETUP_WITH_AN_AGENT.md", section: "Optional MCP server" });
    assert.ok(index.includes("`WHITE_LABEL.md` | `" + section + "`"));
    const skill = await call("read_agency_guide", { guide: "skills/open-overskill/SKILL.md" });
    assert.ok(skill.includes(section));
    const guidance = await call("read_agency_guide", { guide: "WHITE_LABEL.md", section });
    assert.ok(guidance.startsWith("### " + section));
    assert.match(guidance, /Previous purchases.*Billing support details → Copy support details.*manually/);
    assert.match(guidance, /privately.*Help.*doesn’t match.*time of the payment attempt/);
    assert.match(guidance, /authorized payment responder.*Do not ask the client to pay again/);
    for (const text of [skill, guidance]) assert.match(text, /Keep real client data out of AI chats and agent tools/);
    assert.doesNotMatch(guidance, /### Connect a client domain/);
  });

  test("prepare_agency_quiz returns the CLI file and no sharing instructions in " + (mode.pin || mode), async t => {
    const call = await connect(t, mode);
    const guide = await call("read_agency_guide", { guide: "SETUP_WITH_AN_AGENT.md", section: "Prepare a quiz from your own wording" });
    const website = await call("read_agency_guide", { guide: "SETUP_WITH_AN_AGENT.md", section: "Use the website prompt" });
    assert.match(website, /--port PORT.*links[.]admin.*--port PORT --apply/);
    assert.match(website, /plain `\/admin`/);
    const plan = await call("plan_agency_setup", { name: "Willow Agency" });
    const instructions = plan.walkthrough.join(" ");
    for (const source of [website, instructions]) {
      assert.ok(source.includes("/api/agent/setup?workflow=website"));
      assert.ok(source.includes("version 2"));
      assert.ok(source.includes("--workflow website --port PORT"));
      assert.ok(source.includes("defaultValues"));
    }
    assert.match(instructions, /website prompt.*--port PORT.*links[.]admin.*plain \/admin.*unsaved, unassigned draft/);
    assert.doesNotMatch(instructions, /Bob|Cara|Publish demo|Selected creators|\/admin[?]/);
    const example = guide.split("<<'JSON'\n")[1].split("\nJSON\n")[0];
    const content = JSON.parse(example);
    const packet = await call("prepare_agency_quiz", content);
    assert.deepEqual(packet, { format: "open-overskill-quiz", version: 1, content });
    const cli = execFileSync(process.execPath, [join(root, "scripts/agent-quiz.mjs")], {
      cwd: tmpdir(), input: example, encoding: "utf8", env: { PATH: process.env.PATH },
    });
    assert.equal(cli, JSON.stringify(packet, null, 2) + "\n");
    const [choice] = content.choices;
    for (const invalid of [
      { audience: "all" }, { version: 1 }, { title: " " }, { choices: [choice] },
      { choices: [choice, { ...choice, label: choice.label.toUpperCase() }] },
      { choices: [choice, { ...choice, label: "Other", destination: "https://example.invalid" }] },
      { question: "Use https://example.invalid/" + marker }, { cta: "a".repeat(43) },
    ]) await call("prepare_agency_quiz", { ...content, ...invalid }, true);
    assert.deepEqual(await call("prepare_agency_quiz", content), packet);
  });
}

test("source reads only the public hosting guide and refuses a missing or linked copy", async t => {
  const copy = serverCopy(t);
  fs.mkdirSync(join(copy, "release"));
  const guide = "HOSTED_PILOT.md";
  const path = join(copy, "release/public-hosting.md");
  const title = "# Hosting and recovery for an agency builder\n";
  fs.writeFileSync(join(copy, guide), title + marker);
  const call = await connect(t, { pin: "2026-07-28" }, copy);
  await call("read_agency_guide", { guide }, true);
  fs.writeFileSync(path, title + "Public checklist");
  assert.equal(await call("read_agency_guide", { guide }), title + "Public checklist");
  await call("read_agency_guide", { guide: "release/public-hosting.md" }, true);
  fs.unlinkSync(path);
  fs.symlinkSync("../" + guide, path);
  await call("read_agency_guide", { guide }, true);
});

test("the starter reads its public hosting checklist, while mixed and review copies refuse private content", async t => {
  const copy = serverCopy(t);
  const guide = "HOSTED_PILOT.md";
  const title = "# Hosting and recovery for an agency builder\n";
  const call = await connect(t, "legacy", copy);
  fs.writeFileSync(join(copy, guide), title + "Public checklist");
  assert.equal(await call("read_agency_guide", { guide }), title + "Public checklist");
  fs.writeFileSync(join(copy, guide), "# Other guide\n### First installation only\n" + marker);
  await call("read_agency_guide", { guide, section: "First installation only" }, true);
  fs.writeFileSync(join(copy, "RELEASE_STATUS.md"), marker);
  fs.writeFileSync(join(copy, guide), title + marker);
  const review = await connect(t, "legacy", copy);
  assert.ok(!(await review("agency_capabilities")).guides.includes(guide));
  await review("read_agency_guide", { guide }, true);
});

test("guide reads reject unlisted files, missing files and symlinks without exposing paths or content", async t => {
  const copy = serverCopy(t);
  fs.writeFileSync(join(copy, ".env.local"), marker);
  fs.symlinkSync(".env.local", join(copy, "README.md"));
  fs.mkdirSync(join(copy, "other/open-overskill"), { recursive: true });
  fs.writeFileSync(join(copy, "other/open-overskill/SKILL.md"), marker);
  fs.symlinkSync("other", join(copy, "skills"), "dir");
  const before = fs.readdirSync(copy);
  const call = await connect(t, "legacy", copy);
  for (const guide of [".env.local", "../README.md", join(copy, ".env.local"), "README.md", "skills/open-overskill/SKILL.md", "llms.txt"]) {
    await call("read_agency_guide", { guide }, true);
  }
  await call("agency_capabilities", { path: ".env.local" }, true);
  await call("plan_agency_setup");
  assert.deepEqual(fs.readdirSync(copy), before);
  assert.equal(fs.readFileSync(join(copy, ".env.local"), "utf8"), marker);
});
