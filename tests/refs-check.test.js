"use strict";

// Deterministic Markdown reference checker tests: links, anchors, case mismatches,
// related_files, clone-view integrity, skill refs, code-span paths, and frontmatter skipping.

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
require("./temp-root.js");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { checkReferences } = require("../scripts/refs-check.js");

const CLI = path.join(__dirname, "..", "scripts", "refs-check.js");
const created = [];
after(() => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRepo(files, { untracked = {}, ignore = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anneal-refs-"));
  created.push(root);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, ".git-global") };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "[core]\n\tlongpaths = true\n");
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { env, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.invalid");
  if (ignore.length) {
    fs.writeFileSync(path.join(root, ".gitignore"), `${ignore.join("\n")}\n`);
    git("add", ".gitignore");
  }
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    git("add", rel);
  }
  git("commit", "-qm", "initial");
  for (const [rel, content] of Object.entries(untracked)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

describe("refs-check.js", () => {
  test("passes on valid links, heading anchors, HTML ids, related_files, and theme fragments", () => {
    const root = makeRepo({
      "README.md": [
        '<img src="assets/banner-light.png#gh-light-mode-only" />',
        "# Project",
        "See [Guide](docs/knowledge/guide.md#quick-start) and [anchor](#custom-id).",
        '<a id="custom-id"></a>',
        "",
      ].join("\n"),
      "assets/banner-light.png": "png",
      "src/app.js": "module.exports = 1;\n",
      "docs/knowledge/guide.md": [
        "---",
        "type: knowledge",
        "summary: Guide",
        "related_files:",
        "  - src/app.js",
        "---",
        "",
        "## Quick start",
        "Run `src/app.js`.",
        "",
      ].join("\n"),
    });
    const report = checkReferences(root);
    assert.strictEqual(report.ok, true);
    assert.deepStrictEqual(report.findings, []);
    assert.ok(report.stats.links >= 2);
    assert.ok(report.stats.anchors >= 2);
    assert.strictEqual(report.stats.relatedFiles, 1);
  });

  test("flags broken links, broken anchors, clone-view leaks, host paths, missing related_files, and stale code spans", () => {
    const root = makeRepo(
      {
        "README.md": [
          "# Demo",
          "Broken file: [missing](docs/missing.md)",
          "Broken anchor: [bad](docs/guide.md#does-not-exist)",
          "Same-file anchor: [nope](#missing-heading)",
          "Clone leak: [secret](.private/notes.md)",
          "Host path: [local](C:/Users/alice/notes.md)",
          "Stale code span: `src/deleted.js`",
          "Ignored example path: `nonexistent_dir/example.js`",
          "",
        ].join("\n"),
        "src/live.js": "export const x = 1;\n",
        "docs/guide.md": [
          "---",
          "type: knowledge",
          "summary: Guide",
          "related_files:",
          "  - src/live.js",
          "  - src/gone.js",
          "---",
          "",
          "## Real heading",
          "",
        ].join("\n"),
        "skills/demo/SKILL.md": [
          "---",
          "name: demo",
          "---",
          "Read `references/missing.md`.",
          "",
        ].join("\n"),
      },
      {
        ignore: [".private/"],
        untracked: { ".private/notes.md": "# Private\n" },
      },
    );
    const report = checkReferences(root);
    assert.strictEqual(report.ok, false);
    const byCode = new Map(report.findings.map((f) => [`${f.code}:${f.file}:${f.line}`, f]));
    assert.ok(byCode.has("REF_LINK_MISSING:README.md:2"));
    assert.ok(byCode.has("REF_ANCHOR_MISSING:README.md:3"));
    assert.ok(byCode.has("REF_ANCHOR_MISSING:README.md:4"));
    assert.ok(byCode.has("REF_CLONE_VIEW:README.md:5"));
    assert.ok(byCode.has("REF_ABSOLUTE_HOST_PATH:README.md:6"));
    assert.ok(byCode.has("REF_CODE_SPAN_PATH:README.md:7"));
    assert.ok(!report.findings.some((f) => f.message.includes("nonexistent_dir/example.js")));
    assert.ok(byCode.has("REF_RELATED_MISSING:docs/guide.md:6"));
    assert.ok(byCode.has("REF_SKILL_PATH_MISSING:skills/demo/SKILL.md:4"));
    for (const f of report.findings) {
      assert.ok(f.code && f.file && Number.isInteger(f.line) && f.line >= 1 && f.severity && f.message && f.fix_hint);
    }
  });

  test("ignores regex text inside YAML frontmatter (such as eval graders)", () => {
    const root = makeRepo({
      "evals/demo/graders/check.md": [
        "---",
        "name: check",
        "pattern: \"\\\\[foo\\\\](bar/baz.md)\"",
        "---",
        "Plain prose only.",
        "",
      ].join("\n"),
    });
    const report = checkReferences(root);
    assert.deepStrictEqual(report.findings, []);
  });

  test("CLI exits 0 when clean, 1 on high findings, 2 on usage error, and never hangs with closed stdin", () => {
    const clean = makeRepo({ "README.md": "# Ok\n" });
    const okRun = spawnSync(process.execPath, [CLI, "--root", clean, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.strictEqual(okRun.status, 0, okRun.stderr);
    assert.strictEqual(JSON.parse(okRun.stdout).ok, true);

    const broken = makeRepo({ "README.md": "[missing](nope.md)\n" });
    const badRun = spawnSync(process.execPath, [CLI, "--root", broken, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.strictEqual(badRun.status, 1);
    assert.strictEqual(JSON.parse(badRun.stdout).counts.high, 1);

    const usage = spawnSync(process.execPath, [CLI], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.strictEqual(usage.status, 2);
  });
});
