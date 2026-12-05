"use strict";

// Antigravity transcript reader and auto-discovery tests:
// <appDataDir>/brain/<id>/.system_generated/logs/transcript.jsonl
// Covers single-session detours/failures/stalls (session-evidence.js) and multi-session
// auto-discovery of repeated commands, lookups and navigation detours (session-repeats.js).

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
require("./temp-root.js");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { analyzeAntigravity, detectHost, findTranscript } = require("../scripts/session-evidence.js");
const { decodeArgs, extractUserPrompt } = require("../scripts/session-evidence-antigravity.js");

const EVIDENCE = path.join(__dirname, "..", "scripts", "session-evidence.js");
const REPEATS = path.join(__dirname, "..", "scripts", "session-repeats.js");
const ANNEAL = path.join(__dirname, "..", "scripts", "anneal.js");

const created = [];
after(() => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

function writeAntigravitySession(appDataDir, id, records) {
  const file = path.join(appDataDir, "brain", id, ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`);
  return file;
}

function encodeArgs(obj) {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, JSON.stringify(v)]));
}

function buildRecords(root, { prompt = "Fix the test failure.", extraCalls = [], secondPrompt = "Run session review." } = {}) {
  let step = 0;
  const ts = (sec) => `2026-12-05T04:00:${String(sec).padStart(2, "0")}Z`;
  const recs = [
    {
      step_index: step++,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: ts(1),
      content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>`,
    },
    {
      step_index: step++,
      source: "SYSTEM_SDK",
      type: "SYSTEM_MESSAGE",
      status: "DONE",
      created_at: ts(1),
      content: "RAZOR ACTIVE",
    },
    {
      step_index: step++,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: ts(2),
      model: "gemini-4-neon-high",
      tool_calls: [
        { name: "read_file", args: encodeArgs({ Path: path.join(root, "src", "wrong.js") }) },
        { name: "run_command", args: encodeArgs({ CommandLine: "npm test", Cwd: root }) },
      ],
    },
    {
      step_index: step++,
      source: "MODEL",
      type: "GENERIC",
      status: "ERROR",
      error: "file does not exist",
      created_at: ts(3),
      content: "Created At: 2026-12-04T22:00:03-06:00\nCompleted At: 2026-12-04T22:00:03-06:00\nEncountered error in step: File does not exist",
    },
    {
      step_index: step++,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: ts(4),
      content: "Created At: 2026-12-04T22:00:04-06:00\nCompleted At: 2026-12-04T22:00:04-06:00\nCommand exited with code 1.\n\nCommand output:\nnpm error Missing script: \"test\"\n",
    },
    {
      step_index: step++,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: ts(5),
      model: "gemini-4-neon-high",
      tool_calls: [
        { name: "read_file", args: encodeArgs({ Path: path.join(root, "packages", "cart", "wrong.js") }) },
        { name: "run_command", args: encodeArgs({ CommandLine: "npm run check", Cwd: root }) },
        ...extraCalls,
      ],
    },
    {
      step_index: step++,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: ts(6),
      content: "Created At: 2026-12-04T22:00:06-06:00\nCompleted At: 2026-12-04T22:00:06-06:00\nShowing lines 1-5 of 5\n1: module.exports = 1;\n",
    },
    {
      step_index: step++,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: ts(7),
      content: "Created At: 2026-12-04T22:00:07-06:00\nCompleted At: 2026-12-04T22:00:07-06:00\nCommand exited with code 0.\n\nCommand output:\n# pass 4\n",
    },
  ];
  for (let i = 0; i < extraCalls.length; i++) {
    recs.push({
      step_index: step++,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: ts(8 + i),
      content: "Created At: 2026-12-04T22:00:08-06:00\nCompleted At: 2026-12-04T22:00:08-06:00\nCommand exited with code 0.\n\nCommand output:\nok\n",
    });
  }
  recs.push({
    step_index: step++,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: ts(20),
    model: "gemini-4-neon-high",
    content: "Tests pass. Would you like me to continue?",
  });
  recs.push({
    step_index: step++,
    source: "USER_EXPLICIT",
    type: "USER_INPUT",
    status: "DONE",
    created_at: ts(25),
    content: `<USER_REQUEST>\n${secondPrompt}\n</USER_REQUEST>`,
  });
  return recs;
}

describe("Antigravity session-review support", () => {
  test("decodes JSON-encoded tool args and strips USER_REQUEST envelopes", () => {
    assert.deepStrictEqual(decodeArgs({ Path: '"v:\\\\repo\\\\a.js"', StartLine: "10" }), { Path: "v:\\repo\\a.js", StartLine: 10 });
    assert.strictEqual(extractUserPrompt("<USER_REQUEST>\nCheck docs\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"), "Check docs");
  });

  test("detectHost, findTranscript, and session-evidence.js auto-discover Antigravity transcripts by conversation ID", () => {
    const appData = tempDir("anneal-ag-home-");
    const repo = tempDir("anneal-ag-repo-");
    const convId = "713d31d8-0feb-4daa-82ca-a768072a647c";
    const file = writeAntigravitySession(appData, convId, buildRecords(repo, { secondPrompt: "continue" }));

    assert.strictEqual(detectHost(file), "antigravity");
    assert.deepStrictEqual(findTranscript("antigravity", convId, { antigravity: appData }), [file]);

    const cleanEnv = { ...process.env, ANTIGRAVITY_HOME: appData, ANTIGRAVITY_CONVERSATION_ID: convId };
    delete cleanEnv.CLAUDE_CODE_SESSION_ID;
    delete cleanEnv.CODEX_THREAD_ID;

    const ran = spawnSync(process.execPath, [EVIDENCE], { encoding: "utf8", env: cleanEnv, stdio: ["ignore", "pipe", "pipe"] });
    assert.strictEqual(ran.status, 0, ran.stderr);
    const out = JSON.parse(ran.stdout);
    assert.strictEqual(out.host, "antigravity");
    assert.strictEqual(out.sessionId, convId);
    assert.strictEqual(out.context.model, "gemini-4-neon-high");
    assert.strictEqual(out.coverage.calls, 4);
    assert.strictEqual(out.coverage.answered, 4);
    assert.strictEqual(out.candidateCounts["missing-path"], 1);
    assert.strictEqual(out.candidateCounts["nonzero-exit"], 1);
    const nav = out.navigationCandidates.find((c) => c.kind === "missing-path");
    assert.ok(nav, "missing-path navigation candidate found");
    assert.strictEqual(nav.candidateCause, "wrong-location");
    assert.strictEqual(nav.scope, "map-file");
    const cmdFailure = out.candidates.find((c) => c.category === "nonzero-exit");
    assert.strictEqual(cmdFailure.laterSameToolSuccesses.length, 1);
    assert.strictEqual(cmdFailure.laterSameToolSuccesses[0].commandOrArguments, "npm run check");

    // Full cutoff with --before captures the stall turn before "continue".
    const full = analyzeAntigravity(file, new Date("2026-12-05T05:00:00Z"), 10);
    assert.strictEqual(full.stallCandidates.length, 1);
    assert.strictEqual(full.stallCandidates[0].candidateCause, "offer-to-continue");
  });

  test("session-repeats.js auto-discovers Antigravity transcripts by repo path, skips running conversation and unrelated repos", () => {
    const appData = tempDir("anneal-ag-repeats-home-");
    const empty = tempDir("anneal-ag-empty-");
    const repo = tempDir("anneal-ag-repeats-repo-");
    const otherRepo = tempDir("anneal-ag-other-repo-");
    const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(empty, "gitconfig") };
    fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "[core]\n\tlongpaths = true\n");
    execFileSync("git", ["-C", repo, "init", "-q"], { env: gitEnv });
    const repoTop = path.resolve(execFileSync("git", ["-C", repo, "rev-parse", "--show-toplevel"], { encoding: "utf8", env: gitEnv }).trim());
    fs.writeFileSync(path.join(repoTop, "AGENTS.md"), "# Shop\n\nRun `npm run check`.\n");

    const ids = [
      "11111111-0000-4000-8000-000000000001",
      "11111111-0000-4000-8000-000000000002",
      "11111111-0000-4000-8000-000000000003",
      "11111111-0000-4000-8000-000000000004",
      "11111111-0000-4000-8000-000000000005",
    ];
    for (let i = 0; i < 3; i++) {
      writeAntigravitySession(appData, ids[i], buildRecords(repoTop, {
        extraCalls: [{ name: "run_command", args: encodeArgs({ CommandLine: "git status --short --ignored", Cwd: repoTop }) }],
      }));
    }
    // 4th session is currently running and must be skipped.
    writeAntigravitySession(appData, ids[3], buildRecords(repoTop));
    // 5th session belongs to a different repository and must not be discovered.
    writeAntigravitySession(appData, ids[4], buildRecords(otherRepo));

    const env = {
      ...gitEnv,
      ANTIGRAVITY_HOME: appData,
      ANTIGRAVITY_CONVERSATION_ID: ids[3],
    };
    for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete env[k];

    const ran = spawnSync(
      process.execPath,
      [REPEATS, "--root", repoTop, "--claude-home", empty, "--codex-home", empty, "--antigravity-home", appData],
      { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] },
    );
    assert.strictEqual(ran.status, 0, ran.stderr);
    const out = JSON.parse(ran.stdout);
    assert.deepStrictEqual(out.sessionsRead, { claude: 0, codex: 0, antigravity: 3, subagentTranscripts: 0 });
    assert.strictEqual(out.skipped.length, 1);
    assert.strictEqual(out.skipped[0].reason, "running-session");
    const repeatedCmd = out.findings.commands.find((f) => f.step === "git status --short --ignored");
    assert.ok(repeatedCmd, "repeated Antigravity command detected");
    assert.strictEqual(repeatedCmd.sessions, 3);
    assert.strictEqual(repeatedCmd.namedInMap, false);
    const namedCmd = out.findings.commands.find((f) => f.step === "npm run check");
    assert.ok(namedCmd && namedCmd.namedInMap === true);
    const sharedDetour = out.findings.navigation.find((f) => f.navigationKind === "missing-path" && f.candidateCause === "wrong-location");
    assert.ok(sharedDetour, "shared Antigravity navigation detour detected across 3 sessions");
    assert.strictEqual(sharedDetour.sessions, 3);

    // Unified anneal.js repeats delegates cleanly too.
    const viaAnneal = spawnSync(
      process.execPath,
      [ANNEAL, "repeats", "--root", repoTop, "--claude-home", empty, "--codex-home", empty, "--antigravity-home", appData],
      { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] },
    );
    assert.strictEqual(viaAnneal.status, 0, viaAnneal.stderr);
    assert.deepStrictEqual(JSON.parse(viaAnneal.stdout).sessionsRead, out.sessionsRead);
  });
});
