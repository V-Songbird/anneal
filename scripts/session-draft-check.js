#!/usr/bin/env node
"use strict";

// Checks a draft before session-review saves or sends it. Accepts --file <path>, a positional
// <file> argument, --text <string>, or piped UTF-8 on standard input (no manual stdin piping
// required). Prints JSON with each hit's line, column, length and kind, never the sensitive text.
// Exit 0 is no hit, 1 is a hit, and 2 is a draft it could not check.

const fs = require("node:fs");
const { draftHits } = require("./session-evidence-redaction.js");

const USAGE = "usage: session-draft-check.js [--file <path> | --text <string> | <path>]\n";

const refuse = (code) => {
  throw Object.assign(new Error(code), { code });
};

function parseInput(args) {
  let file = null;
  let inline = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--file") {
      if (file !== null || inline !== null || i + 1 >= args.length) refuse("expected one file, --text, or standard input");
      file = args[++i];
    } else if (arg === "--text") {
      if (file !== null || inline !== null || i + 1 >= args.length) refuse("expected one file, --text, or standard input");
      inline = args[++i];
    } else if (arg.startsWith("-")) {
      refuse(`unknown option ${arg}`);
    } else {
      if (file !== null || inline !== null) refuse("expected one file, --text, or standard input");
      file = arg;
    }
  }
  return { help: false, file, inline };
}

function readDraft(args) {
  const parsed = parseInput(args);
  if (parsed.help) return { help: true, text: "" };
  let text;
  if (parsed.inline !== null) {
    text = parsed.inline;
  } else if (parsed.file !== null) {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(parsed.file));
  } else {
    if (process.stdin.isTTY) refuse("no draft provided: pass --file <path>, --text <string>, or pipe UTF-8 on stdin");
    text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(0));
  }
  // A NUL means another encoding, such as UTF-16, whose text no pattern would match.
  if (text.includes("\0")) refuse("draft is not UTF-8 text");
  if (!text.trim()) refuse("draft is empty");
  return { help: false, text };
}

function position(text, index) {
  const before = text.slice(0, index);
  return { line: before.split("\n").length, column: index - before.lastIndexOf("\n") };
}

function checkDraft(text) {
  const hits = draftHits(text).map(({ kind, index, length }) => ({ ...position(text, index), length, kind }));
  return { clean: !hits.length, hits };
}

function main(argv = process.argv) {
  let loaded;
  let report;
  try {
    loaded = readDraft(argv.slice(2));
    if (loaded.help) {
      process.stdout.write(USAGE);
      return 0;
    }
    report = checkDraft(loaded.text);
  } catch (error) {
    // Only the code: a Node error's message repeats the path, which can hold the home directory.
    console.error(`Draft not checked: ${error.code || "internal error"}.`);
    return 2;
  }
  console.log(JSON.stringify(report));
  return report.hits.length ? 1 : 0;
}

module.exports = { checkDraft, main };

if (require.main === module) process.exitCode = main(process.argv);
