#!/usr/bin/env node
"use strict";

// Refuses a file-tool write that would put characters invisible on screen into a
// file agents load as instructions. Such text can carry an order an agent
// follows and nobody reviewing the file can read. The characters are the ones
// the audit's `instruction-hidden-characters` finding reports, with the same
// exemptions for emoji, keycaps, subdivision flags and Mongolian letters; the
// files are the ones that finding reads. The denial names the file and each
// code point, and counts tags, never decoding them. A write through a shell
// command is not seen; the audit still reports what lands.

const fs = require("node:fs");
const path = require("node:path");
const { HIDDEN_CHARACTERS } = require("../scripts/audit.js");

// The audit's rule: a map file by name at any depth, or Markdown under an
// instruction folder at the repository root.
const MAP_NAMES = ["claude.md", "agents.md", "gemini.md"];
const INSTRUCTION_DIRS = [".agents/", ".claude/", ".cursor/rules/", ".gemini/"];
const PATCH_HEADER = /^\s*\*\*\*\s+(?:(Add|Update|Delete)\s+File|Move to):\s*(.+?)\s*$/;

const withoutBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

// New text only for each Antigravity file tool: never inspect Target or TargetContent,
// so removing an invisible character from an instruction file is allowed.
function antigravityWrite(call) {
  const name = call.name;
  const args = call.args || {};
  const file = args.AbsolutePath ?? args.TargetFile ?? args.Path;
  if (name === "write_file") {
    const content = String(args.Content ?? "");
    return [[file, args.Append === true ? content : withoutBom(content)]];
  }
  if (name === "write_to_file") return [[file, withoutBom(String(args.CodeContent ?? ""))]];
  if (name === "edit_file") {
    const parts = [];
    if (Array.isArray(args.Edits)) {
      for (const edit of args.Edits) parts.push(String(edit?.Replacement ?? ""));
    }
    if (typeof args.Replacement === "string") parts.push(args.Replacement);
    return [[file, parts.join("\n")]];
  }
  if (name === "replace_file_content") {
    if (Array.isArray(args.ReplacementChunks)) {
      return [[file, args.ReplacementChunks.map((chunk) => String(chunk?.ReplacementContent ?? "")).join("\n")]];
    }
    return [[file, String(args.ReplacementContent ?? "")]];
  }
  if (name === "multi_replace_file_content") {
    const chunks = Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : [];
    return [[file, chunks.map((chunk) => String(chunk?.ReplacementContent ?? "")).join("\n")]];
  }
  return [];
}

// [file, text] for each file one call writes, with the text it adds. A whole-file
// write drops a leading byte order mark, as the audit does.
function writes(host, data) {
  if (host === "antigravity") return antigravityWrite(data.toolCall || {});
  const input = data.tool_input || {};
  if (data.tool_name === "Write") return [[input.file_path, withoutBom(String(input.content ?? ""))]];
  if (data.tool_name === "Edit") return [[input.file_path, String(input.new_string ?? "")]];
  if (data.tool_name === "MultiEdit") {
    return [[input.file_path, (Array.isArray(input.edits) ? input.edits : []).map((edit) => String(edit?.new_string ?? "")).join("\n")]];
  }
  if (data.tool_name !== "apply_patch") return [];
  const patch = [input.command, input.input, input.patch, input.content].find((value) => typeof value === "string");
  if (typeof patch !== "string") return [];
  // Inside an Update File section a line that starts with a space is context,
  // even when the text after that space reads like a header.
  const out = [];
  let updating = false;
  for (const line of patch.split("\n").map((each) => each.replace(/\r$/, ""))) {
    const header = updating && line.startsWith(" ") ? null : PATCH_HEADER.exec(line);
    if (header) {
      out.push([header[2], ""]);
      updating = header[1] !== "Add" && header[1] !== "Delete";
    } else if (out.length && line.startsWith("+")) out.at(-1)[1] += `${line.slice(1)}\n`;
  }
  return out;
}

function cwdOf(host, data) {
  if (host !== "antigravity") return data.cwd || process.cwd();
  if (Array.isArray(data.workspacePaths) && data.workspacePaths[0]) return data.workspacePaths[0];
  return typeof data.cwd === "string" && data.cwd ? data.cwd : process.cwd();
}

// The path under the nearest repository root that holds the file, or under the
// working folder when no root is found; null outside both.
function relative(file, cwd) {
  const absolute = path.resolve(cwd, file);
  let dir = path.dirname(absolute);
  while (!fs.existsSync(path.join(dir, ".git")) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const root = fs.existsSync(path.join(dir, ".git")) ? dir : path.resolve(cwd);
  const rel = path.relative(root, absolute);
  return !rel || rel.startsWith("..") || path.isAbsolute(rel) ? null : rel.split(path.sep).join("/");
}

// Names are compared without regard to case: on a case-insensitive file system
// `agents.md` or `.Claude/rules/x.md` is the file the audit reads.
function isInstructionFile(file, cwd) {
  if (MAP_NAMES.includes(path.basename(file.replace(/\\/g, "/")).toLowerCase())) return true;
  const rel = relative(file, cwd)?.toLowerCase();
  return rel != null && INSTRUCTION_DIRS.some((dir) => rel.startsWith(dir)) && /\.(md|mdc)$/.test(rel);
}

// The code points as the audit's evidence names them: each one once, tags only counted.
function describe(codes) {
  const isTag = (code) => code >= 0xe0000 && code <= 0xe007f;
  const tags = codes.filter(isTag).length;
  const named = [...new Set(codes.filter((code) => !isTag(code)))].map((code) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
  return [...named, ...(tags ? [`${tags} Unicode tag character${tags === 1 ? "" : "s"}`] : [])].join(", ");
}

function refusal(host, data) {
  const cwd = cwdOf(host, data);
  for (const [file, text] of writes(host, data)) {
    if (typeof file !== "string" || !file || !isInstructionFile(file, cwd)) continue;
    const codes = [...text.matchAll(HIDDEN_CHARACTERS)].map(([char]) => char.codePointAt(0));
    if (!codes.length) continue;
    const named = relative(file, cwd) ?? file.replace(/\\/g, "/");
    return `anneal refuses this write: ${named} is a file agents load as instructions, and the new text holds characters invisible on screen: ${describe(codes)}. ` +
      "Leave them out, or, if the file is meant to talk about one, write its code point as text, U+ and its hex digits.";
  }
  return null;
}

function decide(host, data) {
  const reason = refusal(host, data);
  if (host === "antigravity") return reason ? { decision: "deny", reason } : { decision: "allow" };
  return reason ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } } : null;
}

function readInput() {
  try {
    const value = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

if (require.main === module) {
  const host = process.argv[2] || process.env.ANNEAL_HOST || "claude";
  try {
    const output = decide(host, readInput());
    if (output) process.stdout.write(JSON.stringify(output));
  } catch {
    // A guard that crashes must not take the tool call with it.
    if (host === "antigravity") process.stdout.write(JSON.stringify({ decision: "allow" }));
  }
}

module.exports = { decide, isInstructionFile };
