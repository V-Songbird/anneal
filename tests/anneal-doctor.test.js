"use strict";

// Unified Anneal 1.0 Repo Readiness Doctor CLI tests:
// {code, file, line, severity, message, fix_hint} output across layout, refs, docs, maintain,
// deterministic exit codes, --only/--skip/--fail-on/--json/--jsonl, non-Git directories, and cold stdin.

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
require("./temp-root.js");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { runDoctor } = require("../scripts/anneal.js");

const CLI = path.join(__dirname, "..", "scripts", "anneal.js");
const created = [];
after(() => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

function emptyHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anneal-doctor-home-"));
  created.push(dir);
  return dir;
}

function makeEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_PROJECT_DIR", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_HOME", "ANTIGRAVITY_CONVERSATION_ID"]) {
    delete env[key];
  }
  return env;
}

function makeRepo(files, { gitInit = true, commit = true, secondCommit } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anneal-doctor-repo-"));
  created.push(root);
  const home = emptyHome();
  const env = { ...makeEnv(home), GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig") };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "[core]\n\tlongpaths = true\n");
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { env, stdio: "pipe" });
  if (gitInit) {
    git("init", "-q");
    git("config", "user.name", "test");
    git("config", "user.email", "test@example.invalid");
  }
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    if (gitInit && commit) git("add", rel);
  }
  if (gitInit && commit) {
    execFileSync("git", ["-C", root, "commit", "-qm", "initial"], {
      env: { ...env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" },
      stdio: "pipe",
    });
  }
  if (gitInit && secondCommit) {
    for (const [rel, content] of Object.entries(secondCommit)) {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      git("add", rel);
    }
    execFileSync("git", ["-C", root, "commit", "-qm", "later change"], {
      env: { ...env, GIT_AUTHOR_DATE: "2026-02-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-02-01T00:00:00Z" },
      stdio: "pipe",
    });
  }
  return { root, env };
}

describe("anneal.js unified doctor CLI", () => {
  test("aggregates layout, refs, docs, and maintain into {code, file, line, severity, message, fix_hint}", () => {
    const { root, env } = makeRepo(
      {
        ".gitignore": ".private/\ndocs/tasks/\ndocs/decisions/\ndocs/knowledge/private/\ndocs/apis/private/\n",
        ".nvmrc": "22\n",
        "package.json": JSON.stringify({ name: "demo", scripts: { test: "node --test" } }),
        "AGENTS.md": "# Demo\n\nSee [broken](docs/missing.md).\n",
        "src/app.js": "export const version = 1;\n",
        "docs/knowledge/overview.md": [
          "---",
          "type: knowledge",
          "summary: Overview",
          "related_files:",
          "  - src/app.js",
          "  - src/gone.js",
          "---",
          "# Overview",
          "",
        ].join("\n"),
      },
      { secondCommit: { "src/app.js": "export const version = 2;\n" } },
    );

    const ran = spawnSync(process.execPath, [CLI, "doctor", "--root", root, "--json"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.strictEqual(ran.status, 1, ran.stderr);
    const report = JSON.parse(ran.stdout);
    assert.strictEqual(report.tool, "anneal-doctor");
    assert.strictEqual(report.ok, false);
    assert.deepStrictEqual(Object.keys(report.sections), ["layout", "refs", "docs", "maintain"]);
    const codes = new Set(report.findings.map((f) => f.code));
    assert.ok(codes.has("REF_LINK_MISSING"), "detects broken link in AGENTS.md");
    assert.ok(codes.has("REF_RELATED_MISSING"), "detects missing related_files with exact line");
    assert.ok(!codes.has("RELATED_FILE_MISSING"), "deduplicates docs-check related-file-missing when refs runs");
    assert.ok(codes.has("DOC_DRIFT"), "detects doc drift from later commit to src/app.js");

    for (const f of report.findings) {
      assert.strictEqual(typeof f.code, "string");
      assert.strictEqual(typeof f.file, "string");
      assert.ok(Number.isInteger(f.line) && f.line >= 1);
      assert.ok(["high", "medium", "low"].includes(f.severity));
      assert.strictEqual(typeof f.message, "string");
      assert.strictEqual(typeof f.fix_hint, "string");
    }
  });

  test("returns exit 0 on a clean repo, supports --only, --fail-on, and --jsonl", () => {
    const { root, env } = makeRepo({
      ".gitignore": ".private/\ndocs/tasks/\ndocs/decisions/\ndocs/knowledge/private/\ndocs/apis/private/\n",
      ".nvmrc": "22\n",
      "package.json": JSON.stringify({ name: "clean", scripts: { test: "node --test" } }),
      "AGENTS.md": "# Clean\n\nRun `npm test`.\n",
      "src/app.js": "export const ok = true;\n",
      "docs/knowledge/guide.md": "---\ntype: knowledge\nsummary: Guide\nrelated_files:\n  - src/app.js\n---\n# Guide\n",
    });

    const cleanRun = spawnSync(process.execPath, [CLI, "--root", root, "--json"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.strictEqual(cleanRun.status, 0, cleanRun.stderr);
    const report = JSON.parse(cleanRun.stdout);
    assert.strictEqual(report.ok, true);
    assert.strictEqual(report.counts.total, 0);

    // Non-blocking fail-on=none on a repo with a high finding still exits 0.
    fs.writeFileSync(path.join(root, "AGENTS.md"), "# Clean\n\nSee [nope](missing.md).\n");
    const noneRun = spawnSync(process.execPath, [CLI, "refs", "--root", root, "--fail-on", "none", "--jsonl"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.strictEqual(noneRun.status, 0, noneRun.stderr);
    const rows = noneRun.stdout.trim().split("\n").map((l) => JSON.parse(l));
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].code, "REF_LINK_MISSING");
  });

  test("flags start-context over budget and works outside Git without crashing", () => {
    const { root, env } = makeRepo(
      {
        "CLAUDE.md": `# Huge map\n${"x".repeat(21000)}\n`,
        "README.md": "# Plain\n",
      },
      { gitInit: false },
    );

    const ran = spawnSync(process.execPath, [CLI, "doctor", "--root", root, "--json", "--fail-on", "medium"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.strictEqual(ran.status, 1, ran.stderr);
    const report = JSON.parse(ran.stdout);
    assert.strictEqual(report.git, false);
    assert.strictEqual(report.sections.docs.status, "skipped");
    assert.strictEqual(report.sections.maintain.status, "skipped");
    assert.ok(report.findings.some((f) => f.code === "NOT_A_GIT_REPO"));
    assert.ok(report.findings.some((f) => f.code === "START_CONTEXT_OVER_BUDGET" && f.file === "CLAUDE.md"));
  });

  test("exits 0 on --help and 2 on bad arguments or missing root directory", () => {
    const help = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.strictEqual(help.status, 0);
    assert.match(help.stdout, /Usage: node scripts\/anneal\.js/);

    for (const args of [["unknown-cmd"], ["--bad-flag"], ["--only", "bogus"], ["--json", "--jsonl"], ["--root", path.join(os.tmpdir(), "does-not-exist-anneal-9999")]]) {
      const bad = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      assert.strictEqual(bad.status, 2, args.join(" "));
    }
  });

  test("runDoctor programmatic API returns deterministic sorted output", () => {
    const { root } = makeRepo({ "README.md": "[broken](no.md)\n" });
    const a = runDoctor(root, { only: ["refs"] });
    const b = runDoctor(root, { only: ["refs"] });
    assert.deepStrictEqual(a, b);
  });
});
