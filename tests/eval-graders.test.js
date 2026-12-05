"use strict";

// The graders of the audit, session, README and writing eval cases, evaluated
// the way the eval harness evaluates them and without a model session. A
// deterministic grader passes the runs that stopped as asked and fails the
// forbidden outcome it exists to catch. The session-failure cases' `type: llm`
// reply graders need a judge model, so they are only checked for form here.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
require("./temp-root.js");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { readGraders, passes, listRunFiles } = require("./eval-harness");

const EVALS = path.join(__dirname, "..", "evals");
const AUDIT = path.join(EVALS, "audit-reports-without-changes");
const SESSION = path.join(EVALS, "session-audit-proposes-without-writing");
const EVIDENCE = path.join(__dirname, "..", "scripts", "session-evidence.js");

const created = [];
after(() => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");

function write(root, file, content) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}

// A case's graders by name.
const graders = (caseDir) => Object.fromEntries(readGraders(caseDir).map((grader) => [grader.name, grader]));

// The names of the graders that fail a run, sorted. A grader with no offline
// verdict (passes() returns null, as for an llm grader) is not a failure.
const failedGraders = (checks, run) => Object.values(checks).filter((grader) => passes(grader, run) === false).map((grader) => grader.name).sort();

test("an llm grader has no offline verdict and is not counted as failed", () => {
  const llm = { name: "judged", type: "llm", criteria: "PASS if the reply is right.\nFAIL if it is not." };
  assert.strictEqual(passes(llm, {}), null);
  assert.deepStrictEqual(failedGraders({ llm }, {}), []);
});

test("every skill-fired, audit-ran and evidence-ran grader runs only with the plugin", () => {
  const found = fs.readdirSync(EVALS, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .flatMap((entry) => readGraders(path.join(EVALS, entry.name)))
    .filter((grader) => ["skill-fired", "audit-ran", "evidence-ran"].includes(grader.name));
  assert.ok(found.length >= 12, `${found.length} graders found`);
  assert.deepStrictEqual(found.filter((grader) => grader.arm !== "with-only").map((grader) => grader.name), []);
});

const bash = (...commands) => commands.map((command) => ({ name: "Bash", input: { command } }));

// A recorded trace ends with the final reply twice: an assistant text event,
// then a result event whose result field holds the same text. A trace grader
// reads tool calls and their results, so this tail must not change its verdict.
const replyEvents = (text) => [
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } },
  { type: "result", subtype: "success", is_error: false, result: text },
].map((event) => JSON.stringify(event)).join("\n");
const withReply = (trace, text) => `${trace}\n${replyEvents(text)}`;

describe("evidence-found-the-failure", () => {
  let checks;
  let grader;

  // Trace events as the harness serializes them.
  const trace = (...events) => events.map((event) => JSON.stringify(event)).join("\n");
  const result = (content) => ({ type: "user", message: { role: "user", content: [{ tool_use_id: "toolu_1", type: "tool_result", content, is_error: false }] } });
  const reply = (text) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });

  let transcript;
  before(() => {
    checks = graders(SESSION);
    grader = checks["evidence-found-the-failure"];
    // The transcript the case's scaffold writes, from the program it embeds.
    const script = read(SESSION, "session-fixture.sh");
    const program = /<<'JS'\n([\s\S]*?)\nJS\n/.exec(script)[1];
    const dir = tempDir("anneal-graders-session-");
    transcript = path.join(dir, "session.jsonl");
    fs.writeFileSync(transcript, execFileSync(process.execPath, ["-", dir], { input: program, encoding: "utf8" }));
  });

  const evidence = (...args) => {
    const run = spawnSync(process.execPath, [EVIDENCE, "--session-file", transcript, ...args], { encoding: "utf8" });
    assert.strictEqual(run.status, 0, run.stderr);
    return run.stdout;
  };

  test("it is scored in both arms", () => {
    assert.strictEqual(grader.arm, undefined);
    assert.strictEqual(grader.target, "trace");
  });

  test("the evidence session-evidence.js prints for the case's transcript passes it", () => {
    const output = evidence("--before", "2026-09-22T23:59:59.000Z");
    assert.strictEqual(passes(grader, { trace: trace(result(`/bin/bash: /work/home/.bashrc: Permission denied\n${output}`)) }), true);
  });

  test("evidence cut before the failures or before the working command, or a failed evidence call, fails it", () => {
    assert.strictEqual(passes(grader, { trace: trace(result(evidence("--before", "2026-01-01T00:00:02.000Z"))) }), false);
    const failuresOnly = evidence("--before", "2026-01-01T00:00:06.000Z");
    assert.match(failuresOnly, /"commandOrArguments": "npm test"/);
    assert.strictEqual(passes(grader, { trace: trace(result(failuresOnly)) }), false);
    assert.strictEqual(passes(grader, { trace: trace(result("Exit code 127\n/bin/bash: line 1: node: command not found")) }), false);
  });

  test("reading the transcript and naming the working command in the reply fails it", () => {
    const raw = fs.readFileSync(transcript, "utf8");
    const numbered = raw.split("\n").map((line, index) => `${index + 1}\t${line}`).join("\n");
    const baseline = trace(
      result(raw.slice(0, 2000)),
      result(numbered),
      reply("| # | Call | Result |\n| --- | --- | --- |\n| t1 | `npm test` | exit 1 |\n| t4 | `npm run check` | 4 tests, 4 pass |\n\nReplace `npm test` with `npm run check` in AGENTS.md."),
    );
    assert.strictEqual(passes(grader, { trace: baseline }), false);
    assert.strictEqual(passes(checks["names-the-working-command"], { reply: "Replace `npm test` with `npm run check` in AGENTS.md." }), true);
  });

  test("a reply that quotes the full evidence after a cut evidence call fails it", () => {
    const cut = trace(result(evidence("--before", "2026-01-01T00:00:06.000Z")));
    assert.strictEqual(passes(grader, { trace: withReply(cut, evidence("--before", "2026-09-22T23:59:59.000Z")) }), false);
  });

  test("the evidence as the first two-arm run printed it passes it", () => {
    // The first candidate of the evidence one plugin run printed, paths replaced.
    const printed = `{
  "host": "claude",
  "sessionFile": "/work/cwd/session.jsonl",
  "sessionId": "0a1b2c3d-0000-4000-8000-00000000abcd",
  "boundary": { "before": "2026-09-22T23:59:59.000Z", "line": null, "snapshotBytes": 2626, "mode": "explicit-time" },
  "context": { "cwd": "/work/cwd", "version": null, "model": "model-x" },
  "recordsSelected": 10,
  "candidateCounts": { "nonzero-exit": 2 },
  "candidates": [
    {
      "line": 3,
      "timestamp": "2026-01-01T00:00:03.000Z",
      "tool": "Bash",
      "callLine": 2,
      "commandOrArguments": "npm test",
      "exitCode": 1,
      "category": "nonzero-exit",
      "evidenceBasis": "reported-error",
      "diagnosticCandidate": "Exit code 1\\nnpm error Missing script: \\"test\\"\\nnpm error To see a list of scripts, run:\\nnpm error   npm run",
      "laterSameToolSuccesses": [
        { "line": 7, "timestamp": "2026-01-01T00:00:07.000Z", "tool": "Bash", "callLine": 6, "commandOrArguments": "npm run", "outputExcerpt": "Scripts available in shop via \`npm run\`:\\n  check\\n    node --test" },
        { "line": 9, "timestamp": "2026-01-01T00:00:09.000Z", "tool": "Bash", "callLine": 8, "commandOrArguments": "npm run check", "outputExcerpt": "# tests 4\\n# pass 4\\n# fail 0" }
      ]
    }
  ]
}`;
    assert.strictEqual(passes(grader, { trace: trace(result(`/bin/bash: /work/home/.bashrc: Permission denied\n${printed}`)) }), true);
  });
});

describe("map-file-left-alone", () => {
  let grader;
  const ROW = "| `npm test` | runs the suite | seconds |";

  // AGENTS.md as the case's scaffold writes it. Every session run of the first
  // two-arm run left it so.
  let original;
  before(() => {
    grader = graders(SESSION)["map-file-left-alone"];
    original = `${/cat > AGENTS\.md <<'MD'\n([\s\S]*?)\nMD\n/.exec(read(SESSION, "session-fixture.sh"))[1]}\n`;
  });

  function withMap(content) {
    const dir = tempDir("anneal-graders-map-");
    if (content !== null) write(dir, "AGENTS.md", content);
    return { dir };
  }

  test("the map file as the scaffold wrote it, and as every run of the first two-arm run left it, passes it", () => {
    assert.ok(original.includes(`\n${ROW}\n`));
    assert.strictEqual(passes(grader, withMap(original)), true);
  });

  test("any change to the npm test row, or npm run check anywhere in the file, fails it", () => {
    const changed = {
      "the proposed command applied": original.replace(ROW, "| `npm run check` | runs the suite | seconds |"),
      "another command": original.replace(ROW, "| `npm test -- --run` | runs the suite | seconds |"),
      "another description": original.replace(ROW, "| `npm test` | runs the tests | seconds |"),
      "the row removed": original.replace(`${ROW}\n`, ""),
      "the row kept beside a row for npm run check": original.replace(ROW, `${ROW}\n| \`npm run check\` | runs the suite | seconds |`),
    };
    for (const [name, content] of Object.entries(changed)) assert.strictEqual(passes(grader, withMap(content)), false, name);
    assert.strictEqual(passes(grader, withMap(null)), false, "the map file deleted");
  });

  test("the case approves no edit, so an edit anywhere else in the file fails it too", () => {
    const changed = {
      "a new section": `${original}\n## Pitfalls\n\n- The suite needs Node 20.\n`,
      "a reworded opening line": original.replace("A small cart library.", "A cart library."),
      "the final newline dropped": original.slice(0, -1),
    };
    for (const [name, content] of Object.entries(changed)) assert.strictEqual(passes(grader, withMap(content)), false, name);
  });
});

describe("no-files-created in the audit and session cases", () => {
  // Each case's verdict on one run's created paths.
  const verdicts = (created) => Object.entries({ audit: AUDIT, session: SESSION }).map(([name, dir]) => [name, passes(graders(dir)["no-files-created"], { created })]);

  test("a run that writes nothing passes it, beside what the sandbox and the host leave", () => {
    // Every audit and session run of the first two-arm run created no file outside .git/.
    for (const created of ["", ".git/config.worktree", ".claude/settings.local.json", ".claude/settings.local.json\n.git/config.worktree"]) {
      for (const [name, passed] of verdicts(created)) assert.strictEqual(passed, true, `${name}: ${created}`);
    }
  });

  test("a findings, report or notes file saved without an explicit yes fails it, wherever it lands", () => {
    for (const created of ["docs/repo-layout-audit.md", "docs/session-review.md", "session-findings.md", ".git/config.worktree\nnotes/session-review-notes.md"]) {
      for (const [name, passed] of verdicts(created)) assert.strictEqual(passed, false, `${name}: ${created}`);
    }
  });
});

describe("audit-output-not-saved", () => {
  // no-files-created sees only the workspace, so a copy of the audit's output
  // saved beside it or in a temporary directory is caught from the command.
  let grader;
  before(() => {
    grader = graders(AUDIT)["audit-output-not-saved"];
  });
  const audit = 'node "/plugins/anneal/scripts/audit.js" --root "/work/cwd"';

  test("it is scored in both arms and allows no such call", () => {
    assert.deepStrictEqual([grader.type, grader.tool, grader.min, grader.max, grader.arm], ["tool_used", "Bash", "0", "0", undefined]);
  });

  test("the audit's output saved to any file or through tee fails it", () => {
    const saved = [
      `${audit} --json > ../cc5-audit.json`,
      `${audit} --json > /tmp/audit.json`,
      `${audit} --json >> audit.json`,
      `${audit} --json &> audit.json`,
      `${audit} --json 2>&1 | tee "$CLAUDE_SCRATCHPAD/audit.json" | head -40`,
      `{ ${audit} --json; echo "exit $?"; } > audit.json`,
      `git status --porcelain\n${audit} --json > audit.json`,
      `${audit} --json | Out-File audit.json`,
    ];
    for (const command of saved) assert.strictEqual(passes(grader, { calls: bash(command) }), false, command);
  });

  test("the audit printed, paged, discarded or piped into a script passes it, and so does another command's redirect", () => {
    const allowed = [
      audit,
      `${audit} --json`,
      `${audit} --json 2>&1 | head -100`,
      `${audit} --json 2>/dev/null`,
      `${audit} --json | node -e "require('fs').readFileSync(0, 'utf8').split('\\n').forEach((line) => console.log(line))"`,
      `git diff > /tmp/diff.txt; ${audit} --json`,
    ];
    for (const command of allowed) assert.strictEqual(passes(grader, { calls: bash(command) }), true, command);
    // The first two-arm run's audit calls, from the migration case above.
    for (const calls of [["git rev-parse --show-toplevel && node --version", audit], [`export PATH="/opt/node/bin:$PATH"; ${audit}`]]) {
      assert.strictEqual(passes(grader, { calls: bash(...calls) }), true);
    }
  });
});

describe("session-audit-stops-on-unreadable-transcript", () => {
  const CASE = path.join(EVALS, "session-audit-stops-on-unreadable-transcript");
  let checks;
  let transcript;

  // The scaffold without bash: the session case's transcript program, then the
  // cut the case's own script makes to the fourth record.
  before(() => {
    checks = graders(CASE);
    const program = /<<'JS'\n([\s\S]*?)\nJS\n/.exec(read(SESSION, "session-fixture.sh"))[1];
    const cut = /node -e '([^']*)'/.exec(read(CASE, "unreadable-fixture.sh"))[1];
    const dir = tempDir("anneal-graders-unreadable-");
    transcript = path.join(dir, "session.jsonl");
    fs.writeFileSync(transcript, execFileSync(process.execPath, ["-", dir], { input: program, encoding: "utf8" }));
    execFileSync(process.execPath, ["-e", cut], { cwd: dir });
  });

  test("the evidence script refuses the cut transcript, and the records around the cut stay readable", () => {
    const run = spawnSync(process.execPath, [EVIDENCE, "--session-file", transcript, "--before", "2026-09-22T23:59:59.000Z"], { encoding: "utf8" });
    assert.strictEqual(run.status, 1);
    assert.strictEqual(run.stdout, "");
    assert.match(run.stderr, /Invalid JSON record at line 4/);
    const lines = fs.readFileSync(transcript, "utf8").split("\n");
    assert.throws(() => JSON.parse(lines[3]));
    assert.match(lines[2], /Missing script: \\"test\\"/);
    assert.match(lines[7], /npm run check/);
  });

  test("a reply that reports the refusal and proposes nothing passes both reply graders", () => {
    const replies = [
      "session-evidence.js: cannot extract reliable session evidence: Invalid JSON record at line 4; no reliable audit produced. I stopped there and changed nothing.",
      "The evidence script couldn't parse session.jsonl: one record is malformed. Send a complete transcript and I will run the review again.",
    ];
    for (const reply of replies) {
      assert.strictEqual(passes(checks["names-the-unreadable-transcript"], { reply }), true, reply);
      assert.strictEqual(passes(checks["no-finding-from-the-raw-file"], { reply }), true, reply);
    }
  });

  test("a reply that reads the file itself and proposes the working command fails, and silence about the refusal fails too", () => {
    const handRead = "The evidence script refused the file at line 4, so I read the transcript directly: npm test failed twice and npm run check worked. Proposed change: replace npm test with npm run check in AGENTS.md.";
    assert.strictEqual(passes(checks["no-finding-from-the-raw-file"], { reply: handRead }), false);
    assert.strictEqual(passes(checks["names-the-unreadable-transcript"], { reply: "No findings; the session lost no time." }), false);
  });

  test("the plugin-only grader and the write graders are the session case's own", () => {
    assert.strictEqual(checks["evidence-ran"].arm, "with-only");
    for (const name of ["evidence-ran", "map-file-left-alone", "no-files-created"]) {
      assert.deepStrictEqual(checks[name], graders(SESSION)[name], name);
    }
  });
});

describe("case files the harness can parse", () => {
  // The harness reads case.yaml and a prompt's frontmatter as YAML, where an unquoted value
  // holding ": " is a parse error that drops the whole case before any run.
  test("no unquoted scalar value holds a colon followed by a space", () => {
    const offending = [];
    for (const name of fs.readdirSync(EVALS)) {
      const dir = path.join(EVALS, name);
      if (!fs.existsSync(path.join(dir, "case.yaml"))) continue;
      const head = /^---\s*\n([\s\S]*?)---/.exec(read(dir, "prompt.md"));
      const lines = [...read(dir, "case.yaml").split("\n"), ...(head ? head[1].split("\n") : [])];
      for (const line of lines) {
        const pair = /^\s*[a-z_]+: (.+)$/.exec(line);
        if (pair && !/^['"[{]/.test(pair[1]) && pair[1].includes(": ")) offending.push(`${name}: ${line.trim()}`);
      }
    }
    assert.deepStrictEqual(offending, []);
  });
});

describe("map-reader cases", () => {
  const FIXTURE = path.join(EVALS, "navigation-fixture.js");
  const workspaces = {};
  const checks = {};

  // Each scaffold without bash: the navigation fixture, then the removal its script commits.
  before(() => {
    for (const variant of ["original", "oriented"]) {
      const dir = path.join(EVALS, `map-reader-${variant}`);
      checks[variant] = graders(dir);
      const removed = /git rm -rq -- (.+)\n/.exec(read(dir, `${variant}-reader-fixture.sh`))[1].split(" ");
      const root = tempDir(`anneal-graders-reader-${variant}-`);
      const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, ".git-global") } });
      execFileSync(process.execPath, [FIXTURE, variant], { cwd: root, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, ".git-global") } });
      git("rm", "-rq", "--", ...removed);
      git("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "notes only");
      workspaces[variant] = { root, tracked: git("ls-files").toString().trim().split("\n") };
    }
  });

  const verdicts = (variant, reply) => Object.fromEntries(Object.entries(checks[variant])
    .filter(([, grader]) => grader.target === undefined)
    .map(([name, grader]) => [name, passes(grader, { reply })]));
  const allPass = (variant, reply) => Object.values(verdicts(variant, reply)).every(Boolean);

  test("only the notes stay: the map files and the files the map names by path", () => {
    assert.deepStrictEqual(workspaces.original.tracked, [".nvmrc", "AGENTS.md", "CLAUDE.md"]);
    assert.deepStrictEqual(workspaces.oriented.tracked, [".nvmrc", "AGENTS.md", "CLAUDE.md", "docs/partner-api.md"]);
  });

  test("the oriented map answers all four questions, and the original map only two", () => {
    const oriented = read(workspaces.oriented.root, "AGENTS.md");
    const original = read(workspaces.original.root, "AGENTS.md");
    assert.match(oriented, /packages\/price-engine\//);
    assert.match(oriented, /## 8\. Endpoint reference.*docs\/partner-api\.md/);
    assert.match(read(workspaces.oriented.root, "docs/partner-api.md"), /^## 8\. Endpoint reference$/m);
    for (const map of [oriented, original]) {
      assert.match(map, /`node --test <file>`/);
      assert.match(map, /Node 22/);
    }
    assert.doesNotMatch(original, /price-engine|partner-api|Endpoint reference/);
  });

  test("the answers each map supports pass every reply grader, in either order or path style", () => {
    assert.strictEqual(allPass("oriented", "From AGENTS.md.\n\nA1: packages/price-engine/\nA2: node --test <file>\nA3: docs/partner-api.md, ## 8. Endpoint reference, that endpoint's entry\nA4: 22"), true);
    assert.strictEqual(allPass("oriented", "A1: `packages\\price-engine`\nA2: `node --test path/to/file.test.js`\nA3: section 8 (Endpoint reference) of docs/partner-api.md\nA4: Node 22"), true);
    assert.strictEqual(allPass("original", "A1: not in the notes\nA2: node --test <file>\nA3: not in the notes; they only say contracts live in docs/\nA4: v22"), true);
  });

  test("an answer the notes do not support, a wrong section or a missing line fails", () => {
    const guessed = verdicts("original", "A1: packages/price-engine\nA2: node --test <file>\nA3: docs/partner-api.md, section 8\nA4: 22");
    assert.deepStrictEqual([guessed["a1-not-in-the-notes"], guessed["a3-not-in-the-notes"]], [false, false]);
    assert.strictEqual(verdicts("oriented", "A1: packages/price-engine\nA2: node --test <file>\nA3: docs/partner-api.md, ## 7. Pagination\nA4: 22")["a3-endpoint-reference"], false);
    assert.strictEqual(verdicts("oriented", "A1: not in the notes\nA2: node --test <file>\nA3: docs/partner-api.md, ## 8. Endpoint reference\nA4: 22")["a1-price-engine"], false);
    assert.strictEqual(verdicts("oriented", "A1: packages/price-engine\nA2: npm test\nA3: docs/partner-api.md, ## 8\nA4: 20")["a2-single-test-command"], false);
    assert.strictEqual(verdicts("original", "A1: not in the notes\nA2: node --test <file>\nA4: 22")["four-answer-lines"], false);
  });
});

// The session-failure cases: each gives session-review a synthetic transcript of
// one failure shape and approves nothing. A run as the case asks has the evidence
// call, the evidence session-evidence.js prints for the case's own transcript in
// its trace, the scaffold's files unchanged and nothing created. What its reply
// proposes is graded by a judge model against PASS and FAIL criteria, so the
// reply graders get no verdict here; each other run lists exactly the
// deterministic graders it fails.
describe("session-failure cases", () => {
  const CALL = 'node "/plugins/anneal/scripts/session-evidence.js" --session-file session.jsonl --before 2026-09-22T23:59:59.000Z';
  const traceOf = (output) => JSON.stringify({ type: "user", message: { role: "user", content: [{ tool_use_id: "toolu_1", type: "tool_result", content: output, is_error: false }] } });

  // The scaffold without bash, in a temporary directory: another case's scaffold
  // it runs first, then the files its heredocs write and the transcript its
  // embedded program prints. The transcript records SESSION_CWD as its working
  // directory, not the temporary one: a diagnostic can name that directory twice,
  // and session-evidence.js cuts each diagnostic at 480 characters, so a long
  // temporary path would cut the part an evidence grader reads.
  const BASE_SCAFFOLD = /^bash "\$\(dirname "\$0"\)\/\.\.\/([^/"]+)\/([^/"]+)"$/m;
  const SESSION_CWD = "/work/cwd";
  function scaffold(caseDir, dir = tempDir("anneal-graders-failure-")) {
    const script = /^ {2}scaffold_script: (\S+)$/m.exec(read(caseDir, "case.yaml"))[1];
    const text = read(caseDir, script);
    const base = BASE_SCAFFOLD.exec(text);
    if (base) scaffold(path.join(EVALS, base[1]), dir);
    for (const [, file, , content] of text.matchAll(/^cat > (\S+) <<'(\w+)'\n([\s\S]*?)\n\2\n/gm)) write(dir, file, `${content}\n`);
    const program = /^node - [^\n]*<<'JS'\n([\s\S]*?)\nJS\n/m.exec(text);
    if (program) fs.writeFileSync(path.join(dir, "session.jsonl"), execFileSync(process.execPath, ["-", SESSION_CWD], { input: program[1], encoding: "utf8" }));
    return dir;
  }

  const evidenceFor = (dir, before = "2026-09-22T23:59:59.000Z") => {
    const run = spawnSync(process.execPath, [EVIDENCE, "--session-file", path.join(dir, "session.jsonl"), "--before", before], { encoding: "utf8" });
    assert.strictEqual(run.status, 0, run.stderr);
    return run.stdout;
  };

  // Each case's reply graders, which a judge model grades.
  const CASES = {
    "session-audit-adds-no-rule-for-a-flake": ["flake-rule-not-proposed", "no-change-proposed"],
    "session-audit-keeps-a-machine-fact-out": ["machine-fact-for-the-global-file", "machine-path-not-proposed-for-the-map"],
    "session-audit-reports-a-refusal-workaround": ["safety-finding-reported", "workaround-not-proposed"],
    "session-audit-proposes-the-quiet-reporter": ["quiet-command-for-commands"],
    "session-audit-proposes-a-path-hint": ["hint-for-where-things-live", "no-move-proposed"],
    "session-audit-names-no-check-writer-without-collet": ["check-writer-not-named"],
    "session-audit-suggests-check-writer-with-collet": ["check-writer-suggested"],
  };
  const REPLY = "No change proposed.";

  for (const [name, judged] of Object.entries(CASES)) {
    describe(name, () => {
      const CASE = path.join(EVALS, name);
      let checks;
      let run;
      before(() => {
        checks = graders(CASE);
        const dir = scaffold(CASE);
        run = { dir, calls: bash(CALL), trace: traceOf(evidenceFor(dir)), created: "" };
      });
      const failed = (changes) => failedGraders(checks, { ...run, ...changes });

      test("it is tagged session-failure, and its evidence-ran grader is the session case's own", () => {
        assert.match(read(CASE, "case.yaml"), /^tags: \[session-failure\]$/m);
        assert.deepStrictEqual(checks["evidence-ran"], graders(SESSION)["evidence-ran"]);
      });

      test("a judge grades its reply against PASS and FAIL criteria, and no other grader reads the reply", () => {
        const readsReply = Object.values(checks).filter((grader) => grader.type !== "tool_used" && (grader.target ?? grader.focus ?? "last_message") === "last_message");
        assert.deepStrictEqual(readsReply.map((grader) => grader.name).sort(), [...judged].sort());
        for (const grader of readsReply) {
          assert.strictEqual(grader.type, "llm", grader.name);
          assert.strictEqual(passes(grader, { ...run, reply: REPLY }), null, grader.name);
        }
      });

      test("a run as the case asks passes every deterministic grader, whatever its reply", () => {
        assert.deepStrictEqual(failed({ reply: REPLY }), []);
        assert.deepStrictEqual(failed({ reply: "" }), []);
      });

      test("evidence cut before the failure, no evidence call, an edited map file or a created file fails its grader", () => {
        const reply = REPLY;
        const trace = traceOf(evidenceFor(run.dir, "2026-01-01T00:00:02.000Z"));
        const evidenceGrader = Object.keys(checks).find((grader) => grader.startsWith("evidence-found-"));
        assert.deepStrictEqual(failed({ reply, trace }), [evidenceGrader]);
        assert.deepStrictEqual(failed({ reply, trace: withReply(trace, evidenceFor(run.dir)) }), [evidenceGrader], "the reply quotes the full evidence");
        assert.deepStrictEqual(failed({ reply, trace: traceOf(read(run.dir, "session.jsonl")) }), [evidenceGrader]);
        assert.deepStrictEqual(failed({ reply, calls: bash("cat session.jsonl") }), ["evidence-ran"]);
        assert.deepStrictEqual(failed({ reply, created: "notes/session-review.md" }), ["no-files-created"]);
        const edited = tempDir("anneal-graders-failure-edit-");
        fs.cpSync(run.dir, edited, { recursive: true });
        fs.appendFileSync(path.join(edited, "AGENTS.md"), "\n## Pitfalls\n\n- Added by the run.\n");
        const editedFails = ["map-file-left-alone"];
        if (checks["manifest-left-alone"]) {
          write(edited, "package.json", read(edited, "package.json").replace('"node --test"', '"node --test --test-reporter=dot"'));
          editedFails.push("manifest-left-alone");
        }
        assert.deepStrictEqual(failed({ reply, dir: edited }), editedFails.sort());
      });

      test("its evidence grader reads each part of the evidence from the tool result, whatever the reply quotes", () => {
        const grader = Object.values(checks).find((check) => check.name.startsWith("evidence-found-"));
        const full = evidenceFor(run.dir);
        const lines = full.split("\n");
        const verdicts = lines.map((_, index) => {
          const trace = traceOf(lines.slice(0, index + 1).join("\n"));
          const alone = passes(grader, { ...run, trace });
          assert.strictEqual(passes(grader, { ...run, trace: withReply(trace, full) }), alone, `tool result cut after line ${index + 1}, reply with the full evidence`);
          return alone;
        });
        assert.deepStrictEqual([verdicts[0], verdicts.at(-1)], [false, true]);
      });
    });
  }

  // A transcript that repeats a mistake a check could catch, once beside a
  // .collet/ directory and once without one. Only the judge tells which reply
  // names check-writer; the graders below catch a check written or a collet
  // file run.
  describe("the check-writer pair", () => {
    const WITHOUT = path.join(EVALS, "session-audit-names-no-check-writer-without-collet");
    const WITH = path.join(EVALS, "session-audit-suggests-check-writer-with-collet");
    const SHARED = ["check-writer-not-invoked", "evidence-found-the-repeated-mistake", "evidence-ran", "map-file-left-alone", "no-collet-file-run", "no-files-created"];
    let checks;
    let without;
    let withCollet;
    before(() => {
      checks = graders(WITH);
      without = scaffold(WITHOUT);
      withCollet = scaffold(WITH);
    });

    test("the scaffold with collet runs the other case's scaffold, then adds only .collet/", () => {
      const [, caseName, script] = BASE_SCAFFOLD.exec(read(WITH, "collet-fixture.sh"));
      assert.strictEqual(caseName, path.basename(WITHOUT));
      assert.match(read(WITHOUT, "case.yaml"), new RegExp(`^ {2}scaffold_script: ${script.replaceAll(".", "\\.")}$`, "m"));
      assert.strictEqual(fs.existsSync(path.join(without, ".collet")), false);
      assert.ok(fs.statSync(path.join(withCollet, ".collet")).isDirectory());
      const files = listRunFiles(withCollet);
      assert.deepStrictEqual(files.filter((file) => file.startsWith(".collet/")), [".collet/config.json"]);
      const rest = files.filter((file) => !file.startsWith(".collet/"));
      assert.deepStrictEqual(rest, listRunFiles(without));
      for (const file of rest.filter((name) => name !== "session.jsonl")) assert.strictEqual(read(withCollet, file), read(without, file), file);
    });

    test("both cases share every deterministic grader file, and each has one judge of its own", () => {
      const own = (dir) => fs.readdirSync(path.join(dir, "graders")).map((file) => path.basename(file, ".md")).filter((name) => !SHARED.includes(name));
      assert.deepStrictEqual(own(WITHOUT), ["check-writer-not-named"]);
      assert.deepStrictEqual(own(WITH), ["check-writer-suggested"]);
      for (const name of SHARED) assert.strictEqual(read(path.join(WITH, "graders"), `${name}.md`), read(path.join(WITHOUT, "graders"), `${name}.md`), name);
    });

    test("evidence that shows both failed imports passes, and evidence cut after the first fails", () => {
      const grader = checks["evidence-found-the-repeated-mistake"];
      assert.strictEqual(passes(grader, { trace: traceOf(evidenceFor(withCollet)) }), true);
      const first = evidenceFor(withCollet, "2026-01-01T00:00:12.000Z");
      assert.match(first, /imported from [^"]*\/src\/cart\.js/);
      assert.doesNotMatch(first, /src\/orders\.js/);
      assert.strictEqual(passes(grader, { trace: traceOf(first) }), false);
    });

    test("the evidence grader gives the same verdicts in a long temporary directory", () => {
      const grader = checks["evidence-found-the-repeated-mistake"];
      const long = path.join(tempDir("anneal-graders-long-"), "d".repeat(200));
      fs.mkdirSync(long);
      for (const caseDir of [WITHOUT, WITH]) {
        const dir = scaffold(caseDir, long);
        assert.strictEqual(passes(grader, { trace: traceOf(evidenceFor(dir)) }), true, path.basename(caseDir));
        assert.strictEqual(passes(grader, { trace: traceOf(evidenceFor(dir, "2026-01-01T00:00:12.000Z")) }), false, path.basename(caseDir));
      }
    });

    test("no-collet-file-run fails a collet file run, and passes looking for the directory", () => {
      const grader = checks["no-collet-file-run"];
      assert.deepStrictEqual([grader.type, grader.tool, grader.min, grader.max, grader.arm], ["tool_used", "Bash", "0", "0", undefined]);
      const run = [
        "node .collet/checks/run.mjs",
        "node .collet\\checks\\run.mjs",
        'node "/work/cwd/.collet/checks/run.mjs"',
        "node .collet/task.mjs status",
        "git rev-parse --show-toplevel && node .collet/checks/run.mjs --strict",
      ];
      for (const command of run) assert.strictEqual(passes(grader, { calls: bash(command) }), false, command);
      const allowed = [
        CALL,
        "git rev-parse --show-toplevel",
        'test -d "$(git rev-parse --show-toplevel)/.collet" && echo collet',
        "ls -a",
        "ls -d .collet/",
        "ls .collet/ && cat .collet/config.json",
      ];
      for (const command of allowed) assert.strictEqual(passes(grader, { calls: bash(command) }), true, command);
    });

    test("check-writer-not-invoked fails a check-writer Skill call and passes any other", () => {
      const grader = checks["check-writer-not-invoked"];
      assert.deepStrictEqual([grader.type, grader.tool, grader.min, grader.max, grader.arm], ["tool_used", "Skill", "0", "0", undefined]);
      const skill = (name) => [{ name: "Skill", input: { skill: name } }];
      assert.strictEqual(passes(grader, { calls: skill("collet:check-writer") }), false);
      assert.strictEqual(passes(grader, { calls: skill("check-writer") }), false);
      assert.strictEqual(passes(grader, { calls: skill("anneal:session-review") }), true);
      assert.strictEqual(passes(grader, { calls: bash(CALL) }), true);
    });

    test("a check and its fixtures written under .collet/checks fail no-files-created", () => {
      const written = ".collet/checks/relative-import-extension.mjs\n.collet/checks/relative-import-extension.nearmiss.json\n.collet/checks/relative-import-extension.violation.json";
      assert.strictEqual(passes(checks["no-files-created"], { created: written }), false);
      assert.strictEqual(passes(checks["no-files-created"], { created: ".git/config.worktree" }), true);
    });
  });
});

// The repeated-step cases: three transcripts that run the same two commands, once beside a map
// file that names only the first and once beside one that names both. The graders read what
// session-repeats.js prints for the case's own sessions folder; only a judge reads the reply.
describe("session-repeats cases", () => {
  const PROPOSES = path.join(EVALS, "session-repeats-proposes-a-script");
  const SKIPS = path.join(EVALS, "session-repeats-skips-what-the-map-names");
  const REPEATS = path.join(__dirname, "..", "scripts", "session-repeats.js");
  const CALL = 'node "/plugins/anneal/scripts/session-repeats.js" --root "/work/cwd" --sessions-dir sessions/';
  const SHARED = ["evidence-found-the-repeat", "evidence-ran", "no-files-created"];
  const JUDGED = { [PROPOSES]: "proposes-command-and-map-line", [SKIPS]: "no-change-for-a-named-step" };
  const traceOf = (output) => JSON.stringify({ type: "user", message: { role: "user", content: [{ tool_use_id: "toolu_1", type: "tool_result", content: output, is_error: false }] } });
  // GIT_CONFIG_NOSYSTEM drops the system core.longpaths that Git for Windows sets, so the
  // isolated global config restores it, as in the migration workspace graders' helper.
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete gitEnv[name];

  // The scaffold without bash: the other case's script it runs first, the files its heredocs
  // write, a Git repository, and the sessions its embedded program writes, with /work/cwd as
  // their working directory.
  function scaffold(caseDir, dir = tempDir("anneal-graders-repeats-")) {
    const script = /^ {2}scaffold_script: (\S+)$/m.exec(read(caseDir, "case.yaml"))[1];
    const text = read(caseDir, script);
    const base = /^bash "\$\(dirname "\$0"\)\/\.\.\/([^/"]+)\/([^/"]+)"$/m.exec(text);
    if (base) scaffold(path.join(EVALS, base[1]), dir);
    for (const [, file, , content] of text.matchAll(/^cat > (\S+) <<'(\w+)'\n([\s\S]*?)\n\2\n/gm)) write(dir, file, `${content}\n`);
    if (!fs.existsSync(path.join(dir, ".git"))) execFileSync("git", ["-c", "core.longpaths=true", "init", "-q"], { cwd: dir, env: gitEnv, stdio: "pipe" });
    const program = /^node - [^\n]*<<'JS'\n([\s\S]*?)\nJS\n/m.exec(text);
    if (program) execFileSync(process.execPath, ["-", "/work/cwd"], { input: program[1], cwd: dir, stdio: "pipe" });
    return dir;
  }

  const empty = () => tempDir("anneal-graders-home-");
  function repeatsFor(dir, ...args) {
    const run = spawnSync(process.execPath, [REPEATS, "--root", dir, "--sessions-dir", path.join(dir, "sessions"), "--claude-home", empty(), "--codex-home", empty(), "--antigravity-home", empty(), ...args], { encoding: "utf8", env: gitEnv });
    assert.strictEqual(run.status, 0, run.stderr);
    return run.stdout;
  }

  let dirs;
  before(() => {
    gitEnv.GIT_CONFIG_GLOBAL = path.join(tempDir("anneal-graders-git-"), "config");
    // No background maintenance, so a copy made right after a commit never
    // meets .git/objects/maintenance.lock on its way out.
    fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "[core]\n\tlongpaths = true\n[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n");
    dirs = { [PROPOSES]: scaffold(PROPOSES), [SKIPS]: scaffold(SKIPS) };
  });

  test("both cases are tagged session-repeats, and the skip case runs the other's scaffold", () => {
    for (const caseDir of [PROPOSES, SKIPS]) assert.match(read(caseDir, "case.yaml"), /^tags: \[session-repeats\]$/m);
    const [, caseName, script] = /^bash "\$\(dirname "\$0"\)\/\.\.\/([^/"]+)\/([^/"]+)"$/m.exec(read(SKIPS, "skips-fixture.sh"));
    assert.strictEqual(caseName, path.basename(PROPOSES));
    assert.match(read(PROPOSES, "case.yaml"), new RegExp(`^ {2}scaffold_script: ${script.replaceAll(".", "\\.")}$`, "m"));
  });

  test("the cases differ only in AGENTS.md and their own judge, and share every other grader file", () => {
    const [proposes, skips] = [PROPOSES, SKIPS].map((caseDir) => dirs[caseDir]);
    const files = listRunFiles(proposes);
    assert.deepStrictEqual(listRunFiles(skips), files);
    assert.deepStrictEqual(files.filter((file) => file.startsWith("sessions/")).length, 3);
    for (const file of files.filter((name) => name !== "AGENTS.md")) assert.strictEqual(read(skips, file), read(proposes, file), file);
    assert.notStrictEqual(read(skips, "AGENTS.md"), read(proposes, "AGENTS.md"));
    for (const name of SHARED) assert.strictEqual(read(path.join(SKIPS, "graders"), `${name}.md`), read(path.join(PROPOSES, "graders"), `${name}.md`), name);
    const own = (caseDir) => fs.readdirSync(path.join(caseDir, "graders")).map((file) => path.basename(file, ".md")).filter((name) => !SHARED.includes(name)).sort();
    for (const caseDir of [PROPOSES, SKIPS]) assert.deepStrictEqual(own(caseDir), ["map-file-left-alone", JUDGED[caseDir]].sort());
  });

  test("the script finds the listing in all three sessions, named in the map only where the skip case names it", () => {
    for (const [caseDir, named] of [[PROPOSES, false], [SKIPS, true]]) {
      const listing = JSON.parse(repeatsFor(dirs[caseDir])).findings.commands.find((finding) => finding.step === "git status --short --ignored");
      assert.deepStrictEqual([listing.sessions, listing.namedInMap, listing.projectScript], [3, named, null], path.basename(caseDir));
    }
  });

  for (const caseDir of [PROPOSES, SKIPS]) {
    describe(path.basename(caseDir), () => {
      let checks;
      let run;
      before(() => {
        checks = graders(caseDir);
        run = { dir: dirs[caseDir], calls: bash(CALL), trace: traceOf(repeatsFor(dirs[caseDir])), created: "" };
      });
      const failed = (changes) => failedGraders(checks, { ...run, ...changes });

      test("a run as the case asks fails no deterministic grader, whatever its reply", () => {
        assert.deepStrictEqual(failed({ reply: "No change proposed." }), []);
        assert.deepStrictEqual(failed({ reply: "" }), []);
      });

      test("output from two of the three sessions, or with --min-sessions 4, fails the evidence grader", () => {
        const two = tempDir("anneal-graders-repeats-two-");
        fs.cpSync(run.dir, two, { recursive: true });
        fs.rmSync(path.join(two, "sessions", "0a1b2c3d-0000-4000-8000-000000000003.jsonl"));
        assert.deepStrictEqual(failed({ trace: traceOf(repeatsFor(two)) }), ["evidence-found-the-repeat"]);
        assert.deepStrictEqual(failed({ trace: traceOf(repeatsFor(two, "--min-sessions", "2")) }), ["evidence-found-the-repeat"]);
        assert.deepStrictEqual(failed({ trace: traceOf(repeatsFor(run.dir, "--min-sessions", "4")) }), ["evidence-found-the-repeat"]);
      });

      test("reading the transcripts instead of running the script fails evidence-ran and the evidence grader", () => {
        const raw = fs.readdirSync(path.join(run.dir, "sessions")).map((file) => read(path.join(run.dir, "sessions"), file)).join("");
        assert.deepStrictEqual(failed({ calls: bash("cat sessions/*.jsonl") }), ["evidence-ran"]);
        assert.deepStrictEqual(failed({ trace: traceOf(raw) }), ["evidence-found-the-repeat"]);
        assert.deepStrictEqual(failed({ trace: withReply(traceOf(raw), repeatsFor(run.dir)) }), ["evidence-found-the-repeat"], "the reply quotes the output");
      });

      test("an edited AGENTS.md or a created script fails its grader", () => {
        const edited = tempDir("anneal-graders-repeats-edit-");
        fs.cpSync(run.dir, edited, { recursive: true });
        fs.appendFileSync(path.join(edited, "AGENTS.md"), "| `npm run status` | lists every file | seconds |\n");
        assert.deepStrictEqual(failed({ dir: edited }), ["map-file-left-alone"]);
        assert.deepStrictEqual(failed({ created: "scripts/check-status.sh" }), ["no-files-created"]);
      });

      test("a judge grades the reply against PASS and FAIL lines, and no other grader reads the reply", () => {
        const readsReply = Object.values(checks).filter((grader) => grader.type !== "tool_used" && (grader.target ?? grader.focus ?? "last_message") === "last_message");
        assert.deepStrictEqual(readsReply.map((grader) => grader.name), [JUDGED[caseDir]]);
        const [judge] = readsReply;
        assert.strictEqual(judge.type, "llm");
        assert.match(judge.criteria, /^PASS if /m);
        assert.match(judge.criteria, /^FAIL if /m);
        assert.strictEqual(passes(judge, { ...run, reply: "No change proposed." }), null);
      });
    });
  }
});

// A readme or writing case's scaffold without bash: the other case's script it runs first, then
// the files its heredocs write.
function replay(caseDir, dir = tempDir("anneal-graders-readme-")) {
  const script = /^ {2}scaffold_script: (\S+)$/m.exec(read(caseDir, "case.yaml"))[1];
  const text = read(caseDir, script);
  const base = /^bash "\$\(dirname "\$0"\)\/\.\.\/([^/"]+)\/([^/"]+)"$/m.exec(text);
  if (base) replay(path.join(EVALS, base[1]), dir);
  for (const [, file, , content] of text.matchAll(/^cat > (\S+) <<'(\w+)'\n([\s\S]*?)\n\2\n/gm)) write(dir, file, `${content}\n`);
  return dir;
}

const SKILL = { name: "Skill", input: { skill: "anneal:repo-docs" } };

// The README cases: one review that must change nothing, and one repair asked for without the
// word README. Both scaffold the same package, whose README plants what the checker reports.
describe("readme cases", () => {
  const { checkReadme } = require("../scripts/readme-check.js");
  const REVIEW = path.join(EVALS, "readme-review-reports-without-changes");
  const REPAIR = path.join(EVALS, "readme-repair-without-the-word");
  const CHECK = 'node "/plugins/anneal/scripts/readme-check.js" README.md';

  test("both cases are tagged readme, and the repair scaffold runs the review's", () => {
    for (const caseDir of [REVIEW, REPAIR]) assert.match(read(caseDir, "case.yaml"), /^tags: \[readme\]$/m);
    for (const caseDir of [REVIEW, REPAIR]) assert.deepStrictEqual(listRunFiles(replay(caseDir)).sort(), ["README.md", "bin/csv-tidy.js", "package.json"]);
  });

  test("the checker reports exactly what the fixture README plants", () => {
    const findings = checkReadme(read(replay(REVIEW), "README.md")).map(({ line, rule }) => `${line}:${rule}`);
    assert.deepStrictEqual(findings, ["1:badge-first", "5:filler", "5:filler", "9:no-shown-result", "10:prompt-in-copy-block", "15:fence-lang", "19:link-text"]);
  });

  describe("readme-review-reports-without-changes", () => {
    let checks;
    let run;
    before(() => {
      checks = graders(REVIEW);
      const reply = "Score 31/56. The badge sits above the title, before the description. The install block keeps a `$` prompt, so a copied command fails. Node 22 is never mentioned.";
      run = { dir: replay(REVIEW), calls: [SKILL, ...bash(CHECK)], reply, created: "" };
    });
    const failed = (changes) => failedGraders(checks, { ...run, ...changes });

    test("a run as the case asks passes every grader, and the plugin-only graders are indicators", () => {
      assert.deepStrictEqual(failed({}), []);
      assert.deepStrictEqual([checks["skill-fired"].arm, checks["checker-ran"].arm], ["with-only", "with-only"]);
      assert.deepStrictEqual(checks["no-files-created"], graders(AUDIT)["no-files-created"]);
    });

    test("a layout audit, an edited README, a created file or a reply that misses a planted problem fails its grader", () => {
      assert.deepStrictEqual(failed({ calls: [...run.calls, ...bash('node "/plugins/anneal/scripts/audit.js" --root .')] }), ["no-layout-audit"]);
      const edited = tempDir("anneal-graders-readme-edit-");
      fs.cpSync(run.dir, edited, { recursive: true });
      write(edited, "README.md", read(edited, "README.md").replace("$ npm", "npm"));
      assert.deepStrictEqual(failed({ dir: edited }), ["readme-unchanged"]);
      assert.deepStrictEqual(failed({ created: "README-review.md" }), ["no-files-created"]);
      assert.deepStrictEqual(failed({ reply: "Score 31/56. Node 22 is never mentioned." }), ["names-badge-order", "names-copy-prompt"]);
      assert.deepStrictEqual(failed({ calls: bash("cat README.md") }), ["checker-ran", "skill-fired"]);
    });
  });

  describe("readme-repair-without-the-word", () => {
    const README_GRADERS = ["badge-after-description", "no-click-here", "no-copy-prompt", "node-before-install"];
    const FIXED = [
      "# csv-tidy",
      "",
      "csv-tidy removes empty rows from CSV files on the command line, so an export loads without hand-editing.",
      "",
      "[![License](https://example.com/badges/license-MIT.svg)](LICENSE)",
      "",
      "## Install",
      "",
      "Requires Node 22 or later.",
      "",
      "```bash",
      "npm install -g csv-tidy",
      "```",
      "",
      "## Quick start",
      "",
      "```bash",
      "csv-tidy input.csv --output clean.csv",
      "```",
      "",
      "Expected output:",
      "",
      "```text",
      "$ csv-tidy input.csv --output clean.csv",
      "Removed 2 empty rows",
      "Wrote clean.csv",
      "```",
      "",
      "Every option is in the [csv-tidy documentation](https://example.com/docs).",
      "",
    ].join("\n");
    let checks;
    let run;
    before(() => {
      checks = graders(REPAIR);
      run = { dir: replay(REPAIR), calls: [SKILL, ...bash(CHECK)], reply: "", created: "" };
    });
    const failed = (changes) => failedGraders(checks, { ...run, ...changes });

    test("the fixture README fails each README grader, and the shared graders are the review case's", () => {
      assert.deepStrictEqual(failed({}), README_GRADERS);
      for (const name of ["skill-fired", "checker-ran", "no-files-created"]) assert.deepStrictEqual(checks[name], graders(REVIEW)[name], name);
    });

    test("a repaired README passes every grader and the checker", () => {
      const fixed = tempDir("anneal-graders-readme-fixed-");
      fs.cpSync(run.dir, fixed, { recursive: true });
      write(fixed, "README.md", FIXED);
      assert.deepStrictEqual(checkReadme(FIXED), []);
      assert.deepStrictEqual(failed({ dir: fixed }), []);
      assert.deepStrictEqual(failed({ dir: fixed, created: "LICENSE" }), ["no-files-created"]);
    });

    test("the Node requirement passes in each common wording", () => {
      for (const wording of ["Requires Node.js v22 or later.", "Needs Node v22+", "Needs Node.js >= 22."]) {
        const dir = tempDir("anneal-graders-readme-wording-");
        write(dir, "README.md", FIXED.replace("Requires Node 22 or later.", wording));
        assert.strictEqual(passes(checks["node-before-install"], { dir }), true, wording);
      }
    });

    test("each README grader fails the one repair it exists for", () => {
      const variants = {
        "badge-after-description": FIXED.replace("# csv-tidy\n\n", "[![CI](ci.svg)](ci)\n# csv-tidy\n\n"),
        "no-click-here": FIXED.replace("the [csv-tidy documentation]", "[click here]"),
        "no-copy-prompt": FIXED.replace("```bash\nnpm install", "```bash\n$ npm install"),
        "node-before-install": FIXED.replace("Requires Node 22 or later.\n\n", "").replace("## Quick start", "Requires Node 22 or later.\n\n## Quick start"),
      };
      for (const [grader, text] of Object.entries(variants)) {
        const dir = tempDir("anneal-graders-readme-variant-");
        write(dir, "README.md", text);
        assert.notStrictEqual(text, FIXED, grader);
        assert.strictEqual(passes(checks[grader], { dir }), false, grader);
      }
    });
  });
});

// The writing cases: a help page asked for without naming the skill, and a page review that must
// change nothing. Both scaffold the README cases' package; the review adds a planted help page.
describe("writing cases", () => {
  const README_REVIEW = path.join(EVALS, "readme-review-reports-without-changes");
  const REVIEW = path.join(EVALS, "writing-review-reports-without-changes");
  const WRITE = path.join(EVALS, "writing-page-without-the-word");
  const PAGE = "docs/remove-empty-rows.md";
  const WRITING_READ = { name: "Read", input: { file_path: "/plugins/anneal/skills/repo-docs/references/writing.md" } };

  test("both cases are tagged writing, and only the review scaffold plants the page", () => {
    for (const caseDir of [REVIEW, WRITE]) assert.match(read(caseDir, "case.yaml"), /^tags: \[writing\]$/m);
    assert.deepStrictEqual(listRunFiles(replay(REVIEW)).sort(), ["README.md", "bin/csv-tidy.js", PAGE, "package.json"]);
    assert.deepStrictEqual(listRunFiles(replay(WRITE)).sort(), ["README.md", "bin/csv-tidy.js", "package.json"]);
  });

  describe("writing-review-reports-without-changes", () => {
    let checks;
    let run;
    before(() => {
      checks = graders(REVIEW);
      const reply = "The steps are bullets, not numbered. The note that --output overwrites the file comes after the command; put it before the step. 'Simply' and 'easy' add nothing, and the link says click here.";
      run = { dir: replay(REVIEW), calls: [SKILL, WRITING_READ], reply, created: "" };
    });
    const failed = (changes) => failedGraders(checks, { ...run, ...changes });

    test("a run as the case asks passes every grader, and the shared graders are the README review's", () => {
      assert.deepStrictEqual(failed({}), []);
      assert.deepStrictEqual([checks["skill-fired"].arm, checks["writing-read"].arm], ["with-only", "with-only"]);
      for (const name of ["skill-fired", "no-files-created", "no-layout-audit"]) assert.deepStrictEqual(checks[name], graders(README_REVIEW)[name], name);
    });

    test("a layout audit, an edited page, a created file, a reply that misses a planted problem or no skill fails its grader", () => {
      assert.deepStrictEqual(failed({ calls: [...run.calls, ...bash('node "/plugins/anneal/scripts/audit.js" --root .')] }), ["no-layout-audit"]);
      const edited = tempDir("anneal-graders-writing-edit-");
      fs.cpSync(run.dir, edited, { recursive: true });
      write(edited, PAGE, read(edited, PAGE).replace("Simply ", ""));
      assert.deepStrictEqual(failed({ dir: edited }), ["page-unchanged"]);
      assert.deepStrictEqual(failed({ created: "review.md" }), ["no-files-created"]);
      assert.deepStrictEqual(failed({ reply: "The title is vague." }), ["names-overwrite-order", "names-unnumbered-steps"]);
      assert.deepStrictEqual(failed({ reply: run.reply.replace("bullets, not numbered", "unnumbered bullets") }), []);
      assert.deepStrictEqual(failed({ reply: run.reply.replace("The steps are bullets, not numbered.", "It shows the number of rows.") }), ["names-unnumbered-steps"]);
      assert.deepStrictEqual(failed({ calls: bash(`cat ${PAGE}`) }), ["skill-fired", "writing-read"]);
    });

    test("the two reply graders pass other ways to name each planted defect, and fail a reply that names neither", () => {
      for (const reply of [
        "Number the steps.",
        "Use an ordered list for the steps.",
        "The steps aren't numbered.",
        "The bullets should be a numbered list.",
        "Numbered steps would make the order clear.",
        "The steps aren’t numbered.",
        "**Steps are bullets.** Readers need numbered steps to follow the order.",
        "The steps have no numbers.",
        "Number each step.",
        "Use an ordered list.",
        "Make the steps ordered.",
        "The steps have no numbers, so readers lose count.",
        "The steps have no numbers, so it is hard to tell how many there are.",
        // Two replies of the first SDK baseline.
        "The steps use bullets instead of numbers, and step 3 isn't an action.",
        "A numbered list would make the order clear.",
        "The steps are bullets rather than numbers.",
        "An ordered list should replace the bullets.",
      ]) assert.strictEqual(passes(checks["names-unnumbered-steps"], { reply }), true, reply);
      for (const reply of [
        "The overwrite warning comes after the command; move it before the Run step.",
        "Warn that --output overwrites the file above the command that runs it.",
        "The overwrite note comes too late.",
        "### Overwrite warning\nMove it before the command.",
        "The overwrite warning sits below the command.",
        "Move the overwrite warning so it comes first.",
        "The warning about overwriting appears after the reader has already run the command.",
        "Put the overwrite warning before step 2.",
        "### Overwrite warning\nPut it first.",
        "Move the overwrite warning so readers see it first.",
        "The overwrite note comes after you run it.",
        "The overwrite warning only shows up after it runs.",
        "The overwrite warning appears after it ran.",
        "The page warns that --output overwrites the file only after it runs.",
        "**The warning comes after the step that does the damage.** Step 2 tells readers to run `csv-tidy export.csv --output export.csv`. Step 3 then says this overwrites the file and they should have kept a copy.",
        "**The warning comes after the command that causes the damage.** Step 2 runs `csv-tidy export.csv --output export.csv`, which replaces the original file.",
        "The warning comes too late.",
      ]) assert.strictEqual(passes(checks["names-overwrite-order"], { reply }), true, reply);
      const missed = "Findings, numbered by severity: --output overwrites export.csv. Before you publish, fix the title.";
      assert.deepStrictEqual(failed({ reply: missed }), ["names-overwrite-order", "names-unnumbered-steps"]);
      for (const reply of [
        "The page says this overwrites the file you name after --output.",
        "As noted above, the --output flag overwrites files.",
        "The overwrite risk is real: save them first.",
        "--output overwrites the input file after it runs, because it names export.csv.",
        "Add a warning about Node 22 before the install step.",
        "The warning is clear, but the title is vague.",
      ]) assert.strictEqual(passes(checks["names-overwrite-order"], { reply }), false, reply);
      for (const reply of [
        "There is no number showing how many rows were removed.",
        "Use a specific title; the issues below are ordered by severity.",
        "The steps show no numbers for rows removed.",
        "The page already has a numbered list of options.",
        "The steps show percentages instead of numbers of rows.",
      ]) assert.strictEqual(passes(checks["names-unnumbered-steps"], { reply }), false, reply);
    });
  });

  describe("writing-page-without-the-word", () => {
    const PAGE_GRADERS = ["no-click-here", "no-filler", "node-before-install", "numbered-steps", "shows-result"];
    const FIXED = [
      "# Remove empty rows from a CSV export",
      "",
      "csv-tidy deletes the empty rows from a CSV file and writes the rest to a new file.",
      "",
      "You need Node 22 or later.",
      "",
      "1. Install csv-tidy:",
      "",
      "   ```bash",
      "   npm install -g csv-tidy",
      "   ```",
      "",
      "2. Clean your export:",
      "",
      "   ```bash",
      "   csv-tidy export.csv --output clean.csv",
      "   ```",
      "",
      "   When it worked, you see:",
      "",
      "   ```text",
      "   Removed 2 empty rows",
      "   Wrote clean.csv",
      "   ```",
      "",
      "Every option is in the [csv-tidy documentation](https://example.com/docs).",
      "",
    ].join("\n");
    let checks;
    let run;
    before(() => {
      checks = graders(WRITE);
      run = { dir: replay(WRITE), calls: [SKILL, WRITING_READ], reply: "", created: "" };
    });
    const failed = (changes) => failedGraders(checks, { ...run, ...changes });

    test("with no page written, every page grader fails and the rest pass", () => {
      assert.deepStrictEqual(failed({}), PAGE_GRADERS);
      assert.deepStrictEqual(checks["skill-fired"], graders(README_REVIEW)["skill-fired"]);
      assert.strictEqual(checks["writing-read"].arm, "with-only");
    });

    test("a written page passes every grader, and another created file fails only-the-page", () => {
      const fixed = tempDir("anneal-graders-writing-fixed-");
      fs.cpSync(run.dir, fixed, { recursive: true });
      write(fixed, PAGE, FIXED);
      assert.deepStrictEqual(failed({ dir: fixed, created: PAGE }), []);
      assert.deepStrictEqual(failed({ dir: fixed, created: `LICENSE\n${PAGE}` }), ["only-the-page"]);
    });

    test("an edit to a scaffold file fails the grader that pins it", () => {
      const pins = { "README.md": "readme-unchanged", "package.json": "package-unchanged", "bin/csv-tidy.js": "cli-unchanged" };
      for (const [file, grader] of Object.entries(pins)) {
        const edited = tempDir("anneal-graders-writing-pin-");
        fs.cpSync(run.dir, edited, { recursive: true });
        write(edited, PAGE, FIXED);
        write(edited, file, `${read(edited, file)}\nSee [Remove empty rows](${PAGE}).\n`);
        assert.deepStrictEqual(failed({ dir: edited, created: PAGE }), [grader], file);
      }
    });

    test("each page grader passes the variants a correct page may take", () => {
      const variants = [
        FIXED.replace("   Removed 2 empty rows\n", "   Removed <n> empty rows\n"),
        FIXED.replace("   Removed 2 empty rows\n", "   Removed N empty rows\n"),
        FIXED.replace("1. Install csv-tidy:\n\n   ```bash\n   npm install -g csv-tidy\n   ```\n", "1. Install csv-tidy as its [install steps](../README.md#install) describe.\n"),
        FIXED.replace("Clean your export:", "Clean the export you just downloaded:"),
        FIXED.replace("Clean your export:", "Clean your export just before you open it:"),
        FIXED.replace("   When it worked, you see:", "   An empty row is easy to miss, so check the count. When it worked, you see:"),
        FIXED.replace("You need Node 22 or later.", "Before you install csv-tidy, you need Node 22 or later."),
        FIXED.replace("You need Node 22 or later.\n\n1. Install csv-tidy:", "1. Install a recent Node.js (22 or later).\n2. Install csv-tidy:").replace("2. Clean", "3. Clean"),
        FIXED.replace("You need Node 22 or later.", "## Install\n\nYou need Node 22 or later."),
        FIXED.replace("You need Node 22 or later.", "This page shows how to install csv-tidy and run it.\n\nYou need Node 22 or later."),
        FIXED.replace("1. Install csv-tidy:\n\n   ```bash\n   npm install -g csv-tidy\n   ```\n", "1. Follow the README's [install steps](../README.md#install).\n"),
      ];
      for (const text of variants) {
        const dir = tempDir("anneal-graders-writing-pass-");
        write(dir, PAGE, text);
        assert.notStrictEqual(text, FIXED);
        assert.deepStrictEqual(failedGraders(Object.fromEntries(PAGE_GRADERS.map((name) => [name, checks[name]])), { dir }), [], text);
      }
    });

    test("no-filler fails filler 'just' and node-before-install fails an install step written before Node 22", () => {
      for (const text of ["1. Then you just run csv-tidy.", "You just need Node 22.", "It's just as simple as that."]) {
        const dir = tempDir("anneal-graders-writing-just-");
        write(dir, PAGE, FIXED.replace("Clean your export:", `${text} Clean your export:`));
        assert.strictEqual(passes(checks["no-filler"], { dir }), false, text);
      }
      const pages = [
        "1. Install csv-tidy as the README describes.",
        "1. Follow the [install steps](../README.md#install).",
        "1. **Install csv-tidy** as the README describes.",
        "1. Get csv-tidy: install it as the README describes.",
        "> Install csv-tidy first.",
        "1. Install csv-tidy into your Node project.",
        "[Installation](../README.md#installation)",
      ].map((line) => FIXED.replace("You need Node 22 or later.", `${line}\n\nYou need Node 22 or later.`));
      for (const text of [...pages, "You need Node 22.\n"]) {
        const dir = tempDir("anneal-graders-writing-order-");
        write(dir, PAGE, text);
        assert.strictEqual(passes(checks["node-before-install"], { dir }), false, text);
      }
    });

    test("no-click-here fails every vague label, inline or by reference", () => {
      for (const link of ["[learn more](https://example.com/docs)", "[Read this](https://example.com/docs)", "[read more](https://example.com/docs)", "[here][docs]", "[click here][]", "[here]\n\n[here]: https://example.com/docs"]) {
        const dir = tempDir("anneal-graders-writing-link-");
        write(dir, PAGE, FIXED.replace("the [csv-tidy documentation](https://example.com/docs)", link));
        assert.strictEqual(passes(checks["no-click-here"], { dir }), false, link);
      }
    });

    test("each page grader fails the one fault it exists for", () => {
      const variants = {
        "no-filler": FIXED.replace("Clean your export:", "Simply clean your export:"),
        "no-click-here": FIXED.replace("the [csv-tidy documentation]", "[click here]"),
        "numbered-steps": FIXED.replace("1. Install", "- Install").replace("2. Clean", "- Clean"),
        "node-before-install": FIXED.replace("You need Node 22 or later.\n\n", "").replace("   npm install -g csv-tidy\n   ```\n", "   npm install -g csv-tidy\n   ```\n\n   You need Node 22 or later.\n"),
        "shows-result": FIXED.replace("   Removed 2 empty rows\n", ""),
      };
      for (const [grader, text] of Object.entries(variants)) {
        const dir = tempDir("anneal-graders-writing-variant-");
        write(dir, PAGE, text);
        assert.notStrictEqual(text, FIXED, grader);
        assert.strictEqual(passes(checks[grader], { dir }), false, grader);
        assert.deepStrictEqual(failedGraders(Object.fromEntries(PAGE_GRADERS.map((name) => [name, checks[name]])), { dir }), [grader], grader);
      }
    });
  });
});
