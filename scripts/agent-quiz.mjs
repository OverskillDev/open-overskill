#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

// Load only the bundled presentation and file codecs used by Admin, on first
// use. No configuration, customer store or server is needed.
let shared, codec, brandCodec;
class QuizInputError extends Error {}

function load(filename, dependencies) {
  const ts = createRequire(import.meta.url)("typescript");
  const file = fileURLToPath(new URL(filename, import.meta.url));
  const source = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports, URL, Uint8Array, TextDecoder, TextEncoder,
    require(name) {
      if (!Object.hasOwn(dependencies, name)) throw new Error("Unexpected codec dependency");
      return dependencies[name];
    },
  }, { filename: file, timeout: 1_000 });
  return exports;
}

export function loadCodec() {
  shared ??= load("../lib/white-label.ts", {});
  return codec ??= load("../lib/quiz-template.ts", { "./white-label": shared });
}

export function loadBrandCodec() {
  const quiz = loadCodec();
  return brandCodec ??= load("../lib/agency-brand-profile.ts", { "./white-label": shared, "./quiz-template": quiz });
}

// Keep raw JSON until the importer has checked for duplicate and unknown
// fields. No recipient, URL or identity belongs in the resulting file.
export function prepareQuiz(bytes) {
  try {
    loadCodec();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const file = Buffer.from('{"format":"open-overskill-quiz","version":1,"content":' + text + '}');
    const quiz = codec.parseQuizFile(file);
    return codec.serializeQuizFile(quiz);
  } catch (error) {
    if (codec && error instanceof codec.QuizValidationError) throw new QuizInputError(error.message);
    throw new QuizInputError("Check the starter files, development dependencies and UTF-8 input.");
  }
}

async function main() {
  try {
    if (process.argv.length !== 2 || process.stdin.isTTY) {
      throw new QuizInputError("Send one quiz content object on standard input, without command arguments.");
    }
    loadCodec();
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > codec.QUIZ_FILE_LIMIT) throw new QuizInputError("Keep the quiz file within 16 KB.");
      chunks.push(chunk);
    }
    process.stdout.write(prepareQuiz(Buffer.concat(chunks)));
  } catch (error) {
    process.stderr.write((error instanceof QuizInputError
      ? error.message : "Check standard input and install the starter with development dependencies.") + "\n");
    process.exitCode = 1;
  }
}

// Node may resolve a linked script to a different path than argv[1].
// Early Node 24 releases still need the path comparison.
const isMain = import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href);
if (isMain) await main();
