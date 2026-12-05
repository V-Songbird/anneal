"use strict";

// Antigravity transcripts: <appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl
// (default appDataDir: ~/.gemini/antigravity, or ANTIGRAVITY_HOME / ANTIGRAVITY_APP_DATA_DIR).
// analyzeAntigravity reads one into the evidence session-evidence.js prints, reusing the shared
// record, shell, navigation, stall and redaction helpers.

const fs = require("node:fs");
const path = require("node:path");
const { HOME, bounded, directory, excerpt, failureExcerpt, timeOf } = require("./session-evidence-redaction.js");
const {
  BROWSER_MISSING, COMMAND_NOT_FOUND, MISSING, OPAQUE, boundaryOf, callEntry, coverageOf, cutoffOf, diagnose, issue, keepLargest,
  keepLast, lineOf, missingIn, noCall, noteBounds, records, selects, settle, tracker,
} = require("./session-evidence-records.js");
const { CONTENT, normalizePath, shellShape } = require("./session-evidence-shell.js");
const { answered, called, navigationOf, navigator, phaseOf, siblings } = require("./session-evidence-navigation.js");
const { prompted, said, stallTracker, stallsOf, worked } = require("./session-evidence-stall.js");

const WINDOWS = process.platform === "win32";
const SHELL_TOOLS = new Set(["run_command"]);
const FILE_TOOLS = new Map([
  ["read_file", "read"],
  ["view_file", "read"],
  ["view_file_outline", "read"],
  ["view_code_item", "read"],
  ["grep_search", "search"],
  ["find_by_name", "search"],
  ["list_dir", "search"],
  ["edit_file", "edit"],
  ["replace_file_content", "edit"],
  ["multi_replace_file_content", "edit"],
  ["write_file", "write"],
  ["write_to_file", "write"],
]);
const ANTIGRAVITY_OPAQUE = /^(?:invoke_subagent|run_workflow|call_mcp_tool|webview_browser|swarm|image-generator)$/;
const EXIT = /^Command exited with code (-?\d+)\./m;
const TRUNCATED_OUTPUT = /^(?:Partial read \(lines .*\)|The tool's output was truncated due to being too long\.|<truncated \d+ bytes>)/m;
const HOOK_DENIAL = /^(?:PreToolUse|Hook)[\s:][\s\S]*?(?:denied|refuses|blocked)|^anneal refuses this write:/i;
const ANTIGRAVITY_DIAGNOSTICS = [
  ["blocked", HOOK_DENIAL],
  ["edit-no-match", /Target (?:not found|did not match)|No match found for Target/i],
  ["browser-executable-missing", BROWSER_MISSING],
  ["port-in-use", /\bEADDRINUSE\b|\bPort \d+ is in use\b/i],
  ["command-not-found", COMMAND_NOT_FOUND],
  ["permission-denied", /(?:Access is denied\.|Permission denied|Operation not permitted|\bEPERM\b)/i],
  ["tool-error", /^Encountered error in step\b/m],
];

function antigravityHome(env = process.env) {
  return env.ANTIGRAVITY_HOME || env.ANTIGRAVITY_APP_DATA_DIR || (HOME ? path.join(HOME, ".gemini", "antigravity") : null);
}

// Decode Antigravity's JSON-stringified tool_call args (e.g. "\"v:\\\\projects\\\\...\"").
function decodeArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== "object") return {};
  const decoded = {};
  for (const [key, value] of Object.entries(rawArgs)) {
    if (typeof value !== "string") {
      decoded[key] = value;
      continue;
    }
    try {
      decoded[key] = JSON.parse(value);
    } catch {
      decoded[key] = value;
    }
  }
  return decoded;
}

// Extract the user's typed request from Antigravity's <USER_REQUEST> envelope.
function extractUserPrompt(content) {
  const text = String(content || "");
  const tagged = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/.exec(text);
  if (tagged) return tagged[1].trim();
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "")
    .trim();
}

// Strip Antigravity's Created At / Completed At wrapper header lines from GENERIC tool output.
function stripTimestamps(content) {
  const lines = String(content || "").split(/\r?\n/);
  let i = 0;
  while (i < lines.length && /^(?:Created At|Completed At):\s+/.test(lines[i])) i += 1;
  return lines.slice(i).join("\n");
}

function conversationIdFromPath(file) {
  const match = /[\\/]brain[\\/]([^\\/]+)[\\/]\.system_generated[\\/]logs[\\/]transcript(?:_full)?\.jsonl$/i.exec(file);
  return match ? match[1] : null;
}

function isAntigravityRecord(row) {
  return Boolean(row) && typeof row === "object" && Number.isInteger(row.step_index) && typeof row.type === "string"
    && (typeof row.source === "string" || typeof row.created_at === "string");
}

function antigravityShape(tool, args, cwd) {
  if (SHELL_TOOLS.has(tool)) {
    const command = typeof args.CommandLine === "string" ? args.CommandLine : "";
    const dir = typeof args.Cwd === "string" && args.Cwd ? args.Cwd : cwd;
    return shellShape(command, dir, cwd);
  }
  const operation = FILE_TOOLS.get(tool) || "other";
  if (operation === "other") return { operation, path: null, opaque: ANTIGRAVITY_OPAQUE.test(String(tool)) || OPAQUE.test(String(tool)) };
  const named = [args.Path, args.AbsolutePath, args.TargetFile, args.SearchPath, args.SearchDirectory, args.DirectoryPath]
    .find((value) => typeof value === "string" && value);
  const whole = operation === "read" && args.StartLine === undefined && args.EndLine === undefined && args.ByteOffset === undefined;
  return { operation, path: normalizePath(named === undefined && operation === "search" ? cwd : named, cwd, true), whole };
}

function inferCwd(tool, args, currentCwd) {
  if (typeof args.Cwd === "string" && args.Cwd) return args.Cwd;
  if (currentCwd) return currentCwd;
  const candidate = [args.Path, args.AbsolutePath, args.TargetFile, args.SearchPath, args.SearchDirectory, args.DirectoryPath]
    .find((value) => typeof value === "string" && path.isAbsolute(value));
  if (!candidate) return null;
  let dir = path.dirname(candidate);
  while (dir && path.dirname(dir) !== dir) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    dir = path.dirname(dir);
  }
  return path.dirname(candidate);
}

// Discover Antigravity transcripts under <home>/brain/<id>/.system_generated/logs/transcript.jsonl
// whose initial slice references any of the repository's paths.
function discoverAntigravity(paths, home) {
  if (!home) return [];
  const brain = path.join(home, "brain");
  let entries = [];
  try {
    entries = fs.readdirSync(brain, { withFileTypes: true });
  } catch {
    return [];
  }
  const needles = paths.map((dir) => dir.replace(/\\/g, "/").replace(/\/+$/, "")).filter(Boolean);
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = needles.length
    ? new RegExp(`(?:${needles.map(escape).join("|")})(?=[/"'\\s;|&)\\\\]|$)`, WINDOWS ? "i" : "")
    : null;
  if (!pattern) return [];

  const matched = [];
  const chunk = Buffer.alloc(65536);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(brain, entry.name, ".system_generated", "logs", "transcript.jsonl");
    if (!fs.existsSync(file)) continue;
    let fd;
    try {
      fd = fs.openSync(file, "r");
      const bytes = fs.readSync(fd, chunk, 0, chunk.length, 0);
      const head = chunk.toString("utf8", 0, bytes).replace(/\\+/g, "/");
      if (pattern.test(head)) matched.push(file);
    } catch {
      continue;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    }
  }
  return matched.sort();
}

function findAntigravityTranscript(sessionId, home) {
  if (!home || !sessionId) return [];
  const file = path.join(home, "brain", sessionId, ".system_generated", "logs", "transcript.jsonl");
  return fs.existsSync(file) ? [file] : [];
}

function analyzeAntigravity(file, before = null, limit = 6, { onCall = null, onPrompt = null } = {}) {
  const warnings = new Set();
  const buffer = fs.readFileSync(file);
  const starts = [];
  for (const [line, row] of records(buffer, warnings)) {
    if (row.type === "USER_INPUT") starts.push({ line, time: timeOf(row) });
  }
  if (before === null && !starts.length) {
    throw new Error("No USER_INPUT prompt boundary found. Supply --before or --before-line for a known audit cutoff.");
  }
  const cutoff = cutoffOf(before, before === null ? starts[starts.length - 1].line : null);
  let cutoffTime = null;

  const track = tracker();
  const nav = navigator(limit, onCall);
  const stalls = stallTracker(limit, onPrompt);
  const failures = [];
  const failedCalls = new WeakMap();
  const counts = {};
  const largest = [];
  const context = {};
  const pendingQueue = [];
  let cwd = null;
  let promptLine = null;
  let selected = 0;

  for (const [line, row] of records(buffer, warnings)) {
    if (line === cutoff.line) cutoffTime = timeOf(row);
    if (!selects(line, row, cutoff)) {
      if (row.type === "GENERIC" && pendingQueue.length) {
        const next = pendingQueue.shift();
        settle(track, next.key, false);
      }
      continue;
    }
    selected += 1;
    if (row.type === "CHECKPOINT") nav.compactions += 1;

    if (row.type === "USER_INPUT") {
      promptLine = line;
      const text = extractUserPrompt(row.content);
      prompted(stalls, { line, timestamp: timeOf(row), text, plain: true, uuid: null });
      continue;
    }

    if (row.type === "PLANNER_RESPONSE") {
      if (row.model) context.model = bounded(row.model);
      const toolCalls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      if (!toolCalls.length && typeof row.content === "string" && row.content.trim()) {
        said(stalls, row.content, line, timeOf(row));
        continue;
      }
      if (toolCalls.length) {
        worked(stalls);
        const messageId = `step-${row.step_index ?? line}`;
        toolCalls.forEach((tc, idx) => {
          const tool = String(tc?.name || "");
          const decoded = decodeArgs(tc?.args);
          const inferred = inferCwd(tool, decoded, cwd);
          if (inferred && !cwd) {
            cwd = inferred;
            context.cwd = directory(cwd);
          } else if (typeof decoded.Cwd === "string" && decoded.Cwd) {
            cwd = decoded.Cwd;
            context.cwd = directory(cwd);
          }
          const shape = antigravityShape(tool, decoded, cwd);
          const input = SHELL_TOOLS.has(tool) && typeof decoded.CommandLine === "string"
            ? decoded.CommandLine
            : JSON.stringify(decoded);
          const key = `ag-${line}-${idx}`;
          const call = callEntry(tool, "main", line, promptLine, phaseOf(nav, "main", promptLine, messageId), shape, input);
          if (issue(track, key, call, shape.opaque)) {
            called(nav, call, shape, {
              actor: "main",
              key,
              message: messageId,
              cwd,
              uuid: null,
              background: SHELL_TOOLS.has(tool) && decoded.IsDaemon === true,
              task: null,
            });
            pendingQueue.push({ key, call });
          }
        });
      }
      continue;
    }

    if (row.type === "GENERIC") {
      const next = pendingQueue.shift();
      const settled = next ? settle(track, next.key, true) : null;
      if (settled === false) continue;
      const call = settled || noCall("main");
      const rawContent = String(row.content ?? "");
      const output = stripTimestamps(rawContent);
      keepLargest(largest, {
        line, characters: output.length, persisted: false, tool: call.tool, actor: call.actor, callLine: call.callLine, path: call.path,
      });

      const exitMatch = EXIT.exec(output);
      const exitCode = exitMatch ? Number(exitMatch[1]) : null;
      const statusError = row.status === "ERROR" || Boolean(row.error);
      const nonzero = exitCode !== null && exitCode !== 0;
      const diagnostic = statusError || nonzero || (SHELL_TOOLS.has(call.tool) && !CONTENT.has(call.operation))
        ? diagnose(ANTIGRAVITY_DIAGNOSTICS, row.error ? `${row.error}\n${output}` : output)
        : null;
      const failed = statusError || nonzero || Boolean(diagnostic);
      const hookDenial = failed && HOOK_DENIAL.test(output);
      worked(stalls, failed ? "failed" : "ok");

      const cutLine = !failed && call.operation === "read" ? lineOf(TRUNCATED_OUTPUT, output) : null;
      answered(nav, call, {
        line,
        timestamp: timeOf(row),
        output,
        size: output.length,
        persisted: false,
        saved: null,
        appended: 0,
        outcome: failed ? "failed" : "ok",
        missing: failed && !hookDenial ? lineOf(MISSING, row.error ? `${row.error}\n${output}` : output) : null,
        cut: cutLine,
      });

      if (failed) {
        const textForMissing = row.error ? `${row.error}\n${output}` : output;
        const named = (hookDenial ? null : missingIn(call.operation, textForMissing)) || diagnostic;
        const category = named ? named.name : nonzero ? "nonzero-exit" : "tool-error";
        const failure = {
          line,
          timestamp: timeOf(row),
          ...call,
          exitCode,
          category,
          evidenceBasis: statusError || nonzero ? "reported-error" : "diagnostic-text-match-only",
          diagnosticCandidate: failureExcerpt(textForMissing, named),
          laterSameToolSuccesses: [],
        };
        failedCalls.set(failure, call);
        keepLast(failures, failure, limit);
        counts[category] = (counts[category] || 0) + 1;
      } else {
        const success = { line, timestamp: timeOf(row), ...call, outputExcerpt: excerpt(output, 350) };
        for (const failure of failures) {
          if (failure.actor === call.actor && failure.tool === call.tool && call.callLine > failure.line
            && !siblings(nav, failedCalls.get(failure), settled) && failure.laterSameToolSuccesses.length < 2) {
            failure.laterSameToolSuccesses.push(success);
          }
        }
      }
    }
  }

  noteBounds(warnings, counts, limit, selected);
  if (selected && !context.model) {
    warnings.add("No PLANNER_RESPONSE records precede the selected cutoff. For a finished session, pass --before-line or --before.");
  }
  const navigation = navigationOf(nav, warnings);
  const stalled = stallsOf(stalls, warnings);
  const boundary = boundaryOf(cutoff, cutoffTime, buffer.length, before === null ? "before-latest-user-input" : null, warnings);

  return {
    sessionFile: file,
    sessionId: bounded(conversationIdFromPath(file)),
    boundary,
    context,
    recordsSelected: selected,
    coverage: coverageOf(track, limit),
    candidateCounts: counts,
    candidates: failures,
    navigationCounts: nav.counts,
    navigationCandidates: navigation,
    ...stalled,
    largestToolTexts: largest,
    warnings: [...warnings].sort(),
    limits: "Counts are status/exit and text candidates, not verified independent failures. Antigravity tool calls are paired "
      + "with subsequent GENERIC result steps in FIFO order; working directory is inferred from run_command Cwd or tool file paths. "
      + "Redaction is best effort. A navigation candidate's cause is a hypothesis, and a scope of none or transient means no change. "
      + "No other session was read.",
  };
}

module.exports = {
  ANTIGRAVITY_FILE_TOOLS: FILE_TOOLS,
  ANTIGRAVITY_SHELL_TOOLS: SHELL_TOOLS,
  analyzeAntigravity,
  antigravityHome,
  conversationIdFromPath,
  decodeArgs,
  discoverAntigravity,
  extractUserPrompt,
  findAntigravityTranscript,
  isAntigravityRecord,
};
