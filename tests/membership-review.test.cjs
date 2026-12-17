const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const ts = require("typescript");

const cache = {};
function load(name) {
  if (!cache[name]) {
    const source = readFileSync(join(__dirname, "..", "lib", name + ".ts"), "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    cache[name] = {};
    new Function("exports", "require", outputText)(cache[name], load);
  }
  return cache[name];
}
const { reviewMembership } = load("membership-review");
const { practiceButton } = load("./white-label");
const { parseQuizFile, serializeQuizFile } = load("quiz-template");
const review = (...counts) => reviewMembership(counts.map(String));

test("membership review measures the same group and selects the largest absolute drop", () => {
  const cedar = review(120,96,54,35);
  assert.equal(cedar.focus,1);
  assert.equal(cedar.loss,42);
  assert.deepEqual(cedar.rates,[80,56.25,3500/54]);
  const peak = review(100,86,76,27);
  assert.equal(peak.focus,2);
  assert.equal(peak.loss,49);
  assert.equal(review(40,25,15,1).focus,0);
  const tie = review(15,10,5,0);
  assert.equal(tie.focus,0);
  assert.match(tie.advice,/tied/);
  assert.deepEqual(review(15,0,0,0).rates,[0,null,null]);
  for (const n of [0,12,9999999]) {
    const even = review(n,n,n,n);
    assert.equal(even.content,null);
    assert.equal(even.focus,null);
    assert.equal(even.loss,0);
  }
});

test("membership totals must be complete, whole and nonincreasing", () => {
  for (const input of ["", " ", "-1", "1.2", "+2", "2e2", "1,000", "10000000", "1\n", "sample", null, 5]) {
    const result = reviewMembership([input,"0","0","0"]);
    assert.deepEqual(result.invalid,[0]);
    assert.equal("content" in result,false);
  }
  for (const counts of [[],[1,1,1],[1,1,1,1,1],[10,11,6,2],[10,1,2,1],[10,2,1,2]]) {
    assert.ok(review(...counts).error);
  }
  assert.deepEqual(review(1,2,3,4).invalid,[1,2,3]);
});

test("only reusable wording reaches the quiz file, with the correct local destination", () => {
  for (const [a,b,title,destination] of [
    [[19,6,5,4],[350,114,89,29],"Plan a first visit","calendar"],
    [[120,96,54,35],[250,240,50,48],"Return to your visit","calendar"],
    [[100,86,76,27],[800,795,785,8],"First week plan","offer"],
  ]) {
    const content = review(...a).content;
    assert.equal(content.title,title);
    assert.equal(practiceButton(content.cta).id,destination);
    assert.equal(content.choices.length,3);
    const bytes = Buffer.from(serializeQuizFile(content));
    assert.deepEqual(parseQuizFile(bytes),content);
    assert.equal(serializeQuizFile(review(...b).content),bytes.toString());
    content.choices[0].label = "One client’s edits";
    assert.equal(serializeQuizFile(review(...a).content),bytes.toString());
  }
});
