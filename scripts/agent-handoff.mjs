#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { prepareBrand } from "./agency-brand.mjs";
import { loadCodec, prepareQuiz } from "./agent-quiz.mjs";

export const handoffLimit = 16 * 1024;
class HandoffError extends Error {}

function fields(value, names) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

// Keep the original JSON intact until both import files have passed Admin's
// checks. Sending each part separately loses duplicate fields and the workflow.
export function prepareHandoff(json) {
  if (typeof json !== "string" || Buffer.byteLength(json) > handoffLimit) {
    throw new HandoffError("Keep the website JSON within 16 KB.");
  }
  let problem = "Pass just the original JSON block at the end of Copy prompt.";
  try {
    const input = JSON.parse(json);
    const filesOnly = input?.workflow === "files-only";
    problem = "Use exactly brand and quiz. Only Files only adds a workflow field set to files-only.";
    if (!fields(input, filesOnly ? ["workflow", "brand", "quiz"] : ["brand", "quiz"])) throw new Error();
    problem = "Use just the public builder name in brand. Check the name and leave out links or private details.";
    if (!fields(input.brand, ["name"]) || !loadCodec().validButtonText(input.brand.name)) throw new Error();
    const brand = JSON.parse(prepareBrand(input.brand));
    problem = "Check the quiz wording and supply two to five distinct answers. Leave out links and private details.";
    const quiz = JSON.parse(prepareQuiz(Buffer.from(JSON.stringify(input.quiz))));

    // JSON.parse keeps the last value for a repeated key. Every valid input
    // has the envelope keys, one name, five quiz fields and two per answer.
    const keys = json.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1;
    if (keys !== Object.keys(input).length + 1 + 5 + 2 * quiz.content.choices.length) {
      problem = "Remove duplicate fields or copy the original website prompt again.";
      throw new Error();
    }
    const { mark, assistant, welcome, color, customColor } = brand;
    return {
      workflow: filesOnly ? "files-only" : "website",
      files: { brand, quiz },
      defaultValues: { mark, assistant, welcome, color, customColor },
      stop: filesOnly ? "before_setup" : "at_unassigned_draft",
    };
  } catch {
    // Native parser and schema errors can quote private input or paths.
    throw new HandoffError(problem);
  }
}

async function main() {
  try {
    if (process.argv.length !== 2 || process.stdin.isTTY) {
      throw new HandoffError("Send just the website JSON block on stdin without command arguments.");
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > handoffLimit) throw new HandoffError("Keep the website JSON within 16 KB.");
      chunks.push(chunk);
    }
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    process.stdout.write(JSON.stringify(prepareHandoff(json), null, 2) + "\n");
  } catch (error) {
    console.error(error instanceof HandoffError ? error.message : "Check the UTF-8 input and starter installation.");
    process.exitCode = 1;
  }
}

const isMain = import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href);
if (isMain) await main();
