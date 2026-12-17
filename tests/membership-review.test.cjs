const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const ts = require("typescript");

const cache = {};
function load(name) {
  if (name === "node:crypto") return require("node:crypto");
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
const { reviewMembership, visitTracker } = load("membership-review");
const { practiceButton } = load("./white-label");
const { parseQuizFile, serializeQuizFile } = load("quiz-template");
const { personalization, quizDraftPersonalization, buildBrief, campaignRequestText } = load("campaigns");
const { campaignPreview } = load("campaign-preview");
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

function firstWeek() {
  const template = review(100,86,76,27).content;
  const client = {
    id:"450102c6-8329-42d3-9cc7-e33ee02aecad", version:1,
    business:"Peak Athletics", color:"iris", question:template.question,
    destination:"https://offer.example.com/peak",
  };
  return { template, client };
}

test("a client can personalize the main button without changing older drafts or build inputs", () => {
  const { client } = firstWeek();
  for (const parse of [personalization,quizDraftPersonalization]) {
    assert.deepEqual(parse(client),client);
    assert.deepEqual(parse({...client,cta:"  Start my first week  "}),{...client,cta:"Start my first week"});
    assert.equal(parse({...client,cta:"a".repeat(42)}).cta,"a".repeat(42));
  }
  const draft = {...client,cta:"Try a class",destination:""};
  assert.deepEqual(quizDraftPersonalization(draft),draft);
  assert.throws(()=>personalization(draft),{status:400});
});

test("draft and build reject unsafe or empty client button text before trimming", () => {
  const { client } = firstWeek();
  for (const parse of [personalization,quizDraftPersonalization]) {
    for (const cta of [null,5,{},[],false,"","   ","x".repeat(43),"Book now\n","\tBook",
      "<b>Join</b>","book.example.com","https://book.example.com","me@example.com",
      "Book\u200bnow","token=placeholder"]) {
      assert.throws(()=>parse({...client,cta}),{status:400});
    }
    assert.throws(()=>parse({...client,cta:"Join",headline:"Change the template"}),{code:"invalid_campaign"});
  }
});

test("a personalized main button reaches the brief, preview and current conversation without replacing answer overrides", () => {
  const { template, client } = firstWeek();
  const routes = [null,{cta:"Meet a coach",destination:"https://book.example.com/coach"},null];
  const copy = {...template,...personalization({...client,cta:"Try a class",routes})};
  const edited = {...copy,...personalization({...client,cta:"See class times",routes})};
  for (const current of [copy,edited]) {
    const brief = buildBrief(current,current === edited);
    const spec = JSON.parse(brief.split("\n").at(-1));
    assert.equal(spec.cta,current === edited ? "See class times" : "Try a class");
    assert.deepEqual(spec.routes,routes);
    const expected = current.choices.map(({label},i) => {
      const { cta, destination } = routes[i] ?? current;
      return label+" · "+cta+" → "+destination;
    });
    assert.deepEqual(campaignRequestText(brief,current).split("\n").slice(2),expected);
    const buttons = [...campaignPreview(current).matchAll(/<summary>([^<]+)<\/summary>/g)];
    assert.deepEqual(buttons.map(match=>match[1]),[current.cta,"Meet a coach",current.cta]);
  }
  const earlier = buildBrief(copy,false);
  assert.equal(campaignRequestText(earlier,edited),earlier);
  assert.equal(campaignRequestText("Try a class",edited),"Try a class");
});

test("client wording and destinations stay out of the agency quiz file and agent configuration", async () => {
  const { prepareQuiz } = await import("../scripts/agent-quiz.mjs");
  const { template, client } = firstWeek();
  const exportQuiz = content => prepareQuiz(Buffer.from(JSON.stringify(content)));
  const original = exportQuiz(template);
  const copy = {...template,...personalization({...client,cta:"Join Peak"})};
  assert.equal(JSON.parse(buildBrief(copy,false).split("\n").at(-1)).cta,"Join Peak");
  assert.equal(exportQuiz(template),original);
  assert.equal(parseQuizFile(Buffer.from(original)).cta,"See sample offer");
  assert.throws(()=>exportQuiz(copy));
});

test("every sample answer prepares a reusable checklist without counts, recipients or visit details", () => {
  const { parseTracker, trackerStart } = load("tracker-demo");
  for (const [counts, title, file, first] of [
    [[19,6,5,4], "Plan your first visit", "first-visit", ["Choose what", "Pick a beginner", "Write down"]],
    [[120,96,54,35], "Plan your return visit", "return-visit", ["Check which", "Pick a new", "Write down"]],
    [[100,86,76,27], "Your first week", "first-week", ["Choose a beginner", "Bring one", "Ask for"]],
  ]) {
    const { focus, content } = review(...counts);
    for (const answer of content.choices.keys()) {
      const plan = visitTracker(focus, answer);
      const { steps } = plan;
      assert.deepEqual(plan, {file, title, steps});
      assert.equal(steps.length, 3);
      assert.ok(steps[0].startsWith(first[answer]));
      const brief = [trackerStart, "Client: Sample Client", "Title: " + title, ...steps.map(step=>"- " + step)].join("\n");
      assert.doesNotMatch(brief, /\d|Cedar|Peak Athletics|Tuesday|Thursday/);
      assert.deepEqual(parseTracker(brief), {client:"Sample Client", title, steps});
      steps[1] = "Edits must stay local";
      assert.notEqual(visitTracker(focus, answer).steps[1], steps[1]);
    }
  }
  for (const invalid of [null, undefined, "", 1.5, -1, 3, "2", NaN]) {
    assert.equal(visitTracker(invalid, 1), null);
    assert.equal(visitTracker(1, invalid), null);
  }
});
