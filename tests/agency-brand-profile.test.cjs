const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const ts = require("typescript");

function load(name) {
  const source = readFileSync(join(__dirname, "..", "lib", name + ".ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, load);
  return exports;
}

const { encodeProfile, decodeProfile, maxProfileBytes } = load("agency-brand-profile");
const header = { format: "open-overskill-brand", version: 1 };
const brand = {
  name: "Harbor Studio", mark: "HS", assistant: "Flora", welcome: "What will you build?",
  color: "iris", customColor: "#006b5d",
};
const settings = {
  ...brand, logo: "data:image/png;base64,example", support: "agency@example.invalid",
  instructions: "Keep these on the original builder", appLimit: 8, dailyLimit: 12,
};
const file = { ...header, ...brand };
const json = JSON.stringify(file);
function rejects(action) {
  assert.throws(action, error => error.message === "Invalid Open Overskill brand profile.");
}

test("a saved builder exports only the six presentation fields and the profile header", () => {
  const source = Object.freeze({
    ...settings,
    get accounts() { throw new Error("Unexpected account read"); },
    toJSON() { throw new Error("Unexpected settings serialization"); },
  });
  const text = encodeProfile(source);
  assert.deepEqual(JSON.parse(text), file);
  assert.deepEqual(decodeProfile(text), brand);
  assert.equal(encodeProfile({ ...settings, ...decodeProfile(text) }), text);
});

test("brand plans from the CLI and MCP use the same portable fields as Admin", async () => {
  const { planBrand } = await import("../scripts/agency-brand.mjs");
  for (const input of [
    {}, { name: "Café Studio" },
    { name: "Café Studio", mark: "山", assistant: "Fern", welcome: "Choose your class 🌱", support: "team@example.invalid" },
    { name: "A".repeat(36), mark: "ABC", assistant: "B".repeat(28), welcome: "C".repeat(80), customColor: "#ABc345" },
  ]) {
    const plan = planBrand(input);
    const { name, mark, assistant, welcome, customColor } = plan;
    const text = encodeProfile({ ...plan, color: "iris" });
    assert.deepEqual(decodeProfile(text), { name, mark, assistant, welcome, customColor, color: "iris" });
    assert.ok(!text.includes(plan.support));
  }
  for (const bad of ["\ufeffHello", "Title\u2028", "Hello\u200b", "Hi\ud800", "name@example.invalid", "<b>Hi</b>", "https://example.invalid"]) {
    rejects(() => encodeProfile({ ...settings, welcome: bad }));
    assert.throws(() => planBrand({ welcome: bad }));
  }
});

test("all presets round trip without a hex override, including an empty mark and multilingual copy", () => {
  const { palettes } = load("white-label");
  for (const color of Object.keys(palettes)) {
    const text = encodeProfile({
      ...settings, name: "  Café  ", mark: "", assistant: "山", welcome: 'Choose: "A:B" \\ 🌱',
      color, customColor: undefined,
    });
    const expected = { name: "Café", mark: "", assistant: "山", welcome: 'Choose: "A:B" \\ 🌱', color };
    assert.deepEqual(JSON.parse(text), { ...header, ...expected });
    assert.deepEqual(decodeProfile(text), expected);
  }
  assert.deepEqual(decodeProfile(json.replace("#006b5d", "#006B5D")), brand);
});

test("a profile rejects extra fields, omitted fields, other file types and duplicate JSON keys", () => {
  for (const key of ["name", "mark", "assistant", "welcome", "color", "format", "version"]) {
    rejects(() => decodeProfile(JSON.stringify({ ...file, [key]: undefined })));
  }
  for (const key of ["support", "instructions", "logo", "appLimit", "dailyLimit", "teamId", "constructor", "__proto__"]) {
    rejects(() => decodeProfile(JSON.stringify({ ...file, [key]: null })));
  }
  for (const bad of [
    "", "null", "false", "[{}]", json + json, '{"name":"never echo this",', JSON.stringify(settings),
    JSON.stringify({ ...file, version: "1" }), JSON.stringify({ ...file, version: 2 }),
    JSON.stringify({ ...file, format: "open-overskill-quiz" }),
    '{"name":"other",' + json.slice(1), '{"na\\u006de":"other",' + json.slice(1),
    '{"version":{"secret":"hidden"},' + json.slice(1),
  ]) rejects(() => decodeProfile(bad));
});

test("field limits match the Admin form and apply before trimming on both read and write", () => {
  for (const [key, max] of Object.entries({ name: 36, mark: 3, assistant: 28, welcome: 80 })) {
    const value = "A".repeat(max);
    assert.equal(decodeProfile(encodeProfile({ ...settings, [key]: value }))[key], value);
    for (const bad of [null, true, ["A"], {}, value + " ", ...(key === "mark" ? [] : ["", "  "])]) {
      rejects(() => encodeProfile({ ...settings, [key]: bad }));
      rejects(() => decodeProfile(JSON.stringify({ ...file, [key]: bad })));
    }
  }
  for (const bad of [
    { color: "other" }, { color: "toString" }, { color: "__proto__" }, { color: ["iris"] },
    { customColor: null }, { customColor: 42 }, { customColor: "#123" }, { customColor: "#12345678" },
    { customColor: "123abc" }, { customColor: "#123abc " },
  ]) {
    rejects(() => encodeProfile({ ...settings, ...bad }));
    rejects(() => decodeProfile(JSON.stringify({ ...file, ...bad })));
  }
});

test("invalid text and common accidental credential pastes fail without echoing contents", () => {
  const filler = "Example77".repeat(3);
  for (const welcome of [
    "Headline\n", "Hi\tthere", "\u0085Hi", "Hi\u2028", "\u202eHi", "Hi\u2069", "Hi\u200f", "Hi\u061c",
    "Hi\u200b", "\ufeffHi", "Hi\ud800", "Hi\ufffd", "<b>Heading</b>", "https://example.invalid",
    "Bearer " + filler, "API_KEY=" + filler, "Password: " + filler, "-----BEGIN " + "PRIVATE KEY-----",
    "sk-" + filler, "os_" + filler, "ghp_" + filler, "xoxb-" + filler, "whsec_" + filler,
    "eyJ" + filler + ".eyJ" + filler + ".example",
  ]) {
    rejects(() => encodeProfile({ ...settings, welcome }));
    rejects(() => decodeProfile(JSON.stringify({ ...file, welcome })));
  }
});

test("the 4 KiB limit measures UTF-8 bytes, including otherwise valid JSON whitespace", () => {
  assert.equal(maxProfileBytes, 4096);
  const multibyte = JSON.stringify({ ...file, assistant: "🌱" });
  const boundary = multibyte + " ".repeat(maxProfileBytes - Buffer.byteLength(multibyte));
  assert.equal(decodeProfile(boundary).assistant, "🌱");
  assert.ok(boundary.length + 1 < maxProfileBytes);
  rejects(() => decodeProfile(boundary + " "));
  rejects(() => decodeProfile(json.padEnd(maxProfileBytes + 1)));
});
