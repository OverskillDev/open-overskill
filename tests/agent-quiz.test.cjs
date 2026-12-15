const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readdirSync, rmSync, symlinkSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const sample = {
  title: "  Café visit  ", headline: "Find a class", question: "What sounds fun?",
  choices: [
    { label: "Bake", result: "Start with a pastry class." },
    { label: "Brew", result: "Try a guided tasting." },
  ], cta: "  See times  ",
};

function run(t, input, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "prepare-quiz-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = spawnSync(process.execPath, [join(__dirname, "../scripts/agent-quiz.mjs"), ...args], {
    cwd: dir, input, encoding: "utf8", timeout: 15000,
    env: { PATH: process.env.PATH, HOME: dir, OPEN_OVERSKILL_HOSTED: "1" },
  });
  assert.ifError(p.error);
  assert.equal(p.signal, null);
  assert.deepEqual(readdirSync(dir), []);
  return p;
}

test("CLI emits only the canonical public file and never writes in the caller's folder", t => {
  const { status, stdout, stderr } = run(t, JSON.stringify(sample));
  assert.equal(status, 0);
  assert.equal(stderr, "");
  assert.equal(stdout, JSON.stringify({
    format: "open-overskill-quiz", version: 1, content: { ...sample, title: "Café visit", cta: "See times" },
  }, null, 2) + "\n");
});

test("agent commands run through a linked scripts directory and never silently succeed", t => {
  const dir = mkdtempSync(join(tmpdir(), "linked-commands-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(join(__dirname, "../scripts"), join(dir, "scripts"), "junction");
  const execute = (command, input, ...args) => {
    const p = spawnSync(process.execPath, [join("scripts", command), ...args], {
      cwd: dir, input, encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH, HOME: dir },
    });
    assert.ifError(p.error);
    return p;
  };
  const valid = execute("agent-quiz.mjs", JSON.stringify(sample));
  assert.equal(valid.status, 0);
  assert.equal(JSON.parse(valid.stdout).content.title, "Café visit");
  const invalid = execute("agent-quiz.mjs", "{}");
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  const brand = execute("agent-brand.mjs", "{}", "--unknown");
  assert.equal(brand.status, 1);
  assert.equal(JSON.parse(brand.stdout).status, "error");
});

test("malformed, duplicate and oversized input produces no import file or echoed text", t => {
  const marker = "do-not-repeat";
  for (const input of [
    '{"title":"' + marker,
    Buffer.from([0xc0, 0xae]),
    JSON.stringify(sample).replace('"title":', '"title":"' + marker + '","\\u0074itle":'),
    JSON.stringify(sample).replace('"label":', '"label":"' + marker + '","label":'),
    JSON.stringify({ ...sample, audience: marker }),
    JSON.stringify({ ...sample, cta: marker + "@example.invalid" }),
    " ".repeat(16_385) + JSON.stringify(sample),
  ]) {
    const { status, stdout, stderr } = run(t, input);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.trim() && !stderr.includes(marker) && !stderr.includes(__dirname));
  }
  assert.equal(run(t, JSON.stringify(sample), "--apply").status, 1);
});

test("quiz preparation uses the same plain text and answer limits as Admin", async () => {
  const { prepareQuiz } = await import("../scripts/agent-quiz.mjs");
  const answers = Array.from({ length: 5 }, (_, i) => ({ label: "Class " + i, result: "Learn more" }));
  const packet = (patch) => prepareQuiz(Buffer.from(JSON.stringify({ ...sample, ...patch })));
  assert.deepEqual(JSON.parse(packet({ choices: answers })).content.choices, answers);
  for (const choices of [
    [], answers.slice(0, 1), [...answers, { label: "Six", result: "Extra" }],
    [answers[0], { ...answers[1], label: " CLASS 0 " }],
    [answers[0], { ...answers[1], result: "x".repeat(201) }],
    [answers[0], { ...answers[1], href: "https://example.invalid" }],
  ]) assert.throws(() => packet({ choices }));
  for (const [field, max] of [["title",56], ["headline",92], ["question",130], ["cta",42]]) {
    assert.equal(JSON.parse(packet({ [field]: "a".repeat(max) })).content[field].length, max);
    assert.throws(() => packet({ [field]: "a".repeat(max + 1) }));
  }
});
