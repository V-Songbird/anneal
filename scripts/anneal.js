#!/usr/bin/env node
"use strict";

// Anneal 1.0 unified headless Repo Readiness Doctor CLI.
// Single deterministic entrypoint integrating:
//   - layout: map/start-context health, hidden characters, toolchain, checks, naming, build output
//   - refs: deterministic Markdown links, anchors, case-exact paths, related_files, clone-view, skill refs
//   - docs: privacy boundary, ignore rules, frontmatter, sizes, completed task notes, filenames
//   - maintain: doc-vs-code drift, stale completed notes, oversized docs, per-entry groups, native memory
// Emits structured {code, file, line, severity, message, fix_hint} findings with deterministic exit codes
// (0 pass, 1 findings at/above --fail-on threshold, 2 usage/environment error). Read-only and non-interactive.

const fs = require("node:fs");
const path = require("node:path");
const { audit, hostDefaults, strandedMemory } = require("./audit.js");
const { check: checkDocs, recordIndex } = require("./docs-check.js");
const { maintain } = require("./docs-maintenance.js");
const { checkReferences } = require("./refs-check.js");

const ALL_SECTIONS = ["layout", "refs", "docs", "maintain"];
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const FAIL_THRESHOLDS = { high: 0, medium: 1, low: 2, none: -1 };

const norm = (value) => String(value || ".").replace(/\\/g, "/");
const toCode = (id) => String(id).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");

function parseFileLine(raw) {
  const value = String(raw || "").trim();
  const match = /^(.+?):(\d+)(?:\s|$)/.exec(value);
  if (match && !/^[A-Za-z]:$/.test(match[1])) {
    return { file: norm(match[1]), line: Math.max(1, Number(match[2])) };
  }
  return { file: norm(value.split(/\s+/)[0] || "."), line: 1 };
}

const LAYOUT_HINTS = {
  "not-a-git-repo": "Initialize a Git repository (`git init`) and commit a `.gitignore` so search skips build output.",
  "map-file-missing": "Create a concise `AGENTS.md` (under 200 lines) with Start here, Commands, and Where things live.",
  "map-file-long": "Trim the map file under 200 lines by moving detail into `docs/knowledge/` and linking it from Start here.",
  "instruction-hidden-characters": "Inspect the named code points and remove invisible characters, or write their code points as plain text (`U+XXXX`).",
  "env-template-missing": "Add `.env.example` listing the required variable names with empty values (never copy secrets from `.env`).",
  "toolchain-version-missing": "Pin the project's required runtime version (e.g., `.nvmrc`, `.python-version`, `rust-toolchain.toml`, or `global.json`).",
  "check-command-missing": "Add a single reproducible test/check entrypoint (e.g., `package.json` `test`/`check` script or `Makefile` target).",
  "check-command-split": "Add a combined `check` command that runs tests, lint, and typecheck in one call.",
  "build-output-not-ignored": "Add the build or dependency directories to `.gitignore` so agent search skips generated files.",
  "build-output-tracked": "Confirm whether tracked generated files are intentional fixtures; otherwise untrack them after owner approval.",
  "duplicate-names": "Add focused path hints in `AGENTS.md` (`Where things live`) before considering renames.",
  "generic-names": "Document what lives inside generic files/folders in `AGENTS.md`, or rename them when ambiguity hurts navigation.",
  "index-files": "Keep framework-required entrypoints; document key `index` files in `AGENTS.md`.",
  "deep-nesting": "Add a path hint in `AGENTS.md` (`Where things live`) for deeply nested entrypoints agents need frequently.",
  "large-files": "Read large files by line range; add section pointers in `AGENTS.md` if agents repeatedly search inside them.",
  "runtime-names": "Add a wiring note to `AGENTS.md` (`Pitfalls`) naming the dynamic lookup targets so agents can locate them.",
  "default-exports": "Prefer named exports on new modules so imports share one searchable symbol name.",
  "re-export-files": "Point `AGENTS.md` directly at implementation modules or collapse pure barrel files when convenient.",
};

const DOCS_HINTS = {
  "private-visible": "Add the missing private directory pattern to `.gitignore` so private records stay untracked in every clone.",
  "public-ignored": "Remove the overly broad ignore rule in `.gitignore` that hides public documentation under `docs/`.",
  "tracked-private": "Untrack the private file with owner approval (`git rm --cached <file>`) and verify `.gitignore` covers it.",
  "public-links-private": "Remove or replace the link to private documentation so tracked public docs only point at public targets.",
  "foreman-visible": "Add `ROADMAP.jsonl` and `.foreman/` to `.gitignore` under the solo-public profile, or track them intentionally.",
  "task-note-large": "Condense the task note under 20,000 characters by folding durable outcomes into topic docs.",
  "history-doc-large": "Condense the history document under 50,000 characters, keeping current conclusions and decision rationale.",
  "task-note-completed": "Fold durable findings from the completed task note into its topic docs and delete the note with owner approval.",
  "frontmatter-missing": "Add YAML frontmatter with `type`, `summary`, and `related_files` (plus `status` for task notes).",
  "frontmatter-field-missing": "Add the missing required frontmatter field (`type`, `summary`, `related_files`, or task `status`).",
  "frontmatter-type-unknown": "Set frontmatter `type` to one of `task_summary`, `adr`, `api_spec`, or `knowledge`.",
  "type-folder-mismatch": "Move the document to the folder matching its `type` (`docs/tasks/`, `docs/decisions/`, `docs/knowledge/`, `docs/apis/`) or fix `type`.",
  "related-file-missing": "Update or remove the missing path in frontmatter `related_files`.",
  "filename": "Rename the file to a stable lowercase kebab-case slug without dates (e.g., `<id>-<slug>.md` or `<topic>.md`).",
};

const MAINTAIN_META = {
  drift: { code: "DOC_DRIFT", severity: "medium", hint: "Inspect commits to the changed related files and update any contradicted claims in this document." },
  "drift-private": { code: "DOC_DRIFT_PRIVATE", severity: "low", hint: "Recheck whether this private note is a historical snapshot or needs updating after code changes." },
  "fold-completed": { code: "DOC_FOLD_COMPLETED", severity: "medium", hint: "Fold durable findings into the relevant topic docs and remove this completed task note after owner approval." },
  condense: { code: "DOC_CONDENSE", severity: "medium", hint: "Replace superseded history with current conclusions and decision rationale." },
  "merge-per-entry": { code: "DOC_MERGE_PER_ENTRY", severity: "low", hint: "Merge the per-entry documents into one living topic document and update incoming links." },
  "fold-store": { code: "DOC_FOLD_STORE", severity: "low", hint: "Fold still-true store records into the listed topic doc (or as a code comment) and retire the orphaned store." },
  "memory-index-orphan": { code: "MEMORY_INDEX_ORPHAN", severity: "medium", hint: "Remove the broken line from `MEMORY.md` or restore the missing memory file." },
  "memory-unindexed": { code: "MEMORY_UNINDEXED", severity: "low", hint: "Link this memory from `MEMORY.md` so sessions load it, or delete it if obsolete." },
  "memory-missing-path": { code: "MEMORY_MISSING_PATH", severity: "medium", hint: "Verify whether the named path, script, flag, or link moved and update or delete the memory." },
  "memory-duplicate": { code: "MEMORY_DUPLICATE", severity: "low", hint: "Merge the overlapping memory files and drop the duplicate `MEMORY.md` entry." },
  "memory-stale-state": { code: "MEMORY_STALE_STATE", severity: "low", hint: "Recheck the current-state claim against the repository and update or delete the memory." },
};

function makeFinding(section, code, file, line, severity, message, fix_hint) {
  return {
    code,
    file: norm(file || "."),
    line: Math.max(1, Number(line) || 1),
    severity,
    section,
    message,
    fix_hint,
  };
}

function layoutFindings(report) {
  const out = [];
  for (const f of report.findings || []) {
    const code = toCode(f.id);
    const hint = LAYOUT_HINTS[f.id] || `Address ${f.id} reported by anneal layout audit.`;
    if (f.id === "instruction-hidden-characters" || f.id === "runtime-names") {
      for (const item of f.evidence || []) {
        const loc = parseFileLine(item);
        const detail = item.includes(" ") ? item.slice(item.indexOf(" ") + 1) : "";
        const msg = detail ? `${f.title}: ${detail}` : `${f.title} (${loc.file}:${loc.line})`;
        out.push(makeFinding("layout", code, loc.file, loc.line, f.severity, msg, hint));
      }
      continue;
    }
    if (f.id === "map-file-long" && Array.isArray(f.evidence) && f.evidence.length) {
      for (const mapFile of f.evidence) {
        out.push(makeFinding("layout", code, mapFile, 1, f.severity, f.title, hint));
      }
      continue;
    }
    const sample = (f.evidence || []).slice(0, 3).join("; ");
    const firstFile = f.id === "not-a-git-repo" || f.id === "map-file-missing" || f.id === "check-command-missing" || f.id === "check-command-split" || f.id === "toolchain-version-missing"
      ? "."
      : (f.evidence && f.evidence[0] && /^[^\s:]+$/.test(f.evidence[0]) ? f.evidence[0].replace(/\/$/, "") : ".");
    const suffix = sample && firstFile === "." ? ` (${sample}${f.count > 3 ? `, +${f.count - 3} more` : ""})` : f.count > 1 ? ` (${f.count} items: ${sample})` : "";
    out.push(makeFinding("layout", code, firstFile, 1, f.severity, `${f.title}${suffix}`, hint));
  }

  const sc = report.startContext;
  if (sc && Number.isFinite(sc.characters) && Number.isFinite(sc.budget) && sc.characters > sc.budget) {
    const largest = sc.sources && sc.sources[0];
    const over = sc.characters - sc.budget;
    out.push(makeFinding(
      "layout",
      "START_CONTEXT_OVER_BUDGET",
      largest ? largest.file : ".",
      1,
      "medium",
      `Start context is ${sc.characters} characters (${over} over the ${sc.budget} budget)${largest ? `; largest source is ${largest.file} (${largest.characters} chars)` : ""}`,
      "Trim the largest project instruction file or move path-specific rules into scoped rules / linked docs.",
    ));
  }
  for (const miss of sc?.missing || []) {
    if (miss.source === "import") {
      out.push(makeFinding(
        "layout",
        "MAP_IMPORT_MISSING",
        miss.file || ".",
        1,
        "medium",
        `Map @import target ${miss.file}: ${miss.reason}`,
        "Fix or remove the broken @path import in the importing map file.",
      ));
    }
  }
  for (const entry of report.instructionDrift?.onlyIn || []) {
    out.push(makeFinding(
      "layout",
      "INSTRUCTION_DRIFT",
      entry.file,
      1,
      "low",
      `${entry.bullets.length} host-agnostic bullet(s) appear only in ${entry.file}`,
      "Review global instruction drift across hosts and sync intentional shared rules.",
    ));
  }
  for (const cand of report.strandedMemory?.candidates || []) {
    out.push(makeFinding(
      "layout",
      "STRANDED_MEMORY",
      cand.memory,
      1,
      "low",
      `Stranded Claude Code memory (${cand.files} file(s)) found in ${cand.memory} matching this repo's ${cand.names}`,
      "Decide whether to migrate those memory files into the active project memory folder.",
    ));
  }
  return out;
}

function docsFindings(report, { skipRelatedMissing = false } = {}) {
  const out = [];
  for (const f of report.findings || []) {
    if (skipRelatedMissing && f.id === "related-file-missing") continue;
    const code = toCode(f.id);
    const hint = DOCS_HINTS[f.id] || `Fix ${f.id} according to the repository documentation policy.`;
    out.push(makeFinding("docs", code, f.path || ".", 1, f.severity, `${f.id}: ${f.detail}`, hint));
  }
  return out;
}

function maintainFindings(report) {
  const out = [];
  for (const p of report.proposals || []) {
    const meta = MAINTAIN_META[p.id] || { code: toCode(p.id), severity: "low", hint: "Review this documentation maintenance proposal." };
    const loc = parseFileLine(p.path);
    out.push(makeFinding("maintain", meta.code, loc.file, loc.line, meta.severity, `${p.id}: ${p.detail}`, meta.hint));
  }
  return out;
}

function runDoctor(directory, options = {}) {
  const root = path.resolve(directory);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`not a directory: ${root}`);
  }
  const only = options.only?.length ? options.only : ALL_SECTIONS;
  const skip = new Set(options.skip || []);
  const selected = only.filter((section) => !skip.has(section));

  const defaults = hostDefaults(root);
  const globalFiles = options.globalGiven ? options.global : defaults.global;
  const codexFiles = options.globalGiven ? [] : defaults.codex;
  const memoryIndex = options.memory !== undefined
    ? (fs.statSync(options.memory, { throwIfNoEntry: false })?.isDirectory() ? path.join(options.memory, "MEMORY.md") : options.memory)
    : (defaults.memory ? path.join(defaults.memory, "MEMORY.md") : undefined);
  const memoryDirs = options.memory !== undefined
    ? [fs.statSync(options.memory, { throwIfNoEntry: false })?.isFile() ? path.dirname(options.memory) : options.memory]
    : (defaults.memory && fs.existsSync(path.join(defaults.memory, "MEMORY.md")) ? [defaults.memory] : []);
  const transcripts = options.transcripts?.length ? options.transcripts : defaults.transcripts;

  const sections = {};
  const findings = [];
  let isGit = true;

  if (selected.includes("layout")) {
    const stranded = options.memory !== undefined ? null : strandedMemory(root, defaults);
    const report = audit(root, { global: globalFiles, codex: codexFiles, memory: memoryIndex, transcripts, stranded });
    isGit = report.git;
    const mapped = layoutFindings(report);
    findings.push(...mapped);
    sections.layout = {
      status: mapped.some((f) => f.severity === "high") ? "failed" : "passed",
      findings: mapped.length,
      mapFiles: report.mapFiles,
      ecosystems: report.ecosystems,
      startContext: { characters: report.startContext.characters, budget: report.startContext.budget },
      observations: report.observations.length,
    };
  }

  if (selected.includes("refs")) {
    const report = checkReferences(root, { exclude: options.exclude || [], allow: options.allow || [], checkCodeSpans: options.checkCodeSpans !== false });
    isGit = report.git;
    const mapped = report.findings.map((f) => ({ ...f, section: "refs" }));
    findings.push(...mapped);
    sections.refs = {
      status: report.counts.high ? "failed" : "passed",
      findings: mapped.length,
      stats: report.stats,
    };
  }

  if (selected.includes("docs")) {
    try {
      const report = checkDocs(root);
      const mapped = docsFindings(report, { skipRelatedMissing: selected.includes("refs") });
      findings.push(...mapped);
      sections.docs = {
        status: report.counts.high ? "failed" : "passed",
        profile: report.profile,
        docs: report.docs,
        findings: mapped.length,
      };
    } catch (error) {
      if (/not a git (?:working tree|repository)/i.test(error.message)) {
        sections.docs = { status: "skipped", reason: "Target is not a Git working tree." };
      } else {
        throw error;
      }
    }
  }

  if (selected.includes("maintain")) {
    try {
      const validMemories = memoryDirs.filter((dir) => fs.existsSync(path.join(path.resolve(root, dir), "MEMORY.md")));
      const report = maintain(root, { stores: options.stores || [], transcripts, memories: validMemories });
      const mapped = maintainFindings(report);
      findings.push(...mapped);
      sections.maintain = {
        status: "passed",
        docs: report.docs,
        findings: mapped.length,
        counts: report.counts,
      };
    } catch (error) {
      if (/not a git (?:working tree|repository)/i.test(error.message)) {
        sections.maintain = { status: "skipped", reason: "Target is not a Git working tree." };
      } else {
        throw error;
      }
    }
  }

  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || byText(a.code, b.code) || byText(a.file, b.file) || a.line - b.line);
  const counts = { high: 0, medium: 0, low: 0, total: findings.length };
  for (const f of findings) counts[f.severity] += 1;
  const failRank = FAIL_THRESHOLDS[options.failOn ?? "high"];
  const failed = failRank >= 0 && findings.some((f) => SEVERITY_RANK[f.severity] <= failRank);

  return {
    tool: "anneal-doctor",
    schemaVersion: 1,
    ok: !failed,
    root,
    git: isGit,
    sections,
    counts,
    findings,
  };
}

function formatText(report) {
  const lines = [
    `anneal doctor: ${report.root}`,
    `status: ${report.ok ? "ok" : "failed"} | findings: ${report.counts.high} high, ${report.counts.medium} medium, ${report.counts.low} low`,
  ];
  for (const [name, info] of Object.entries(report.sections)) {
    const detail = info.status === "skipped" ? `skipped (${info.reason})` : `${info.status} (${info.findings} finding${info.findings === 1 ? "" : "s"})`;
    lines.push(`  section ${name}: ${detail}`);
  }
  if (report.findings.length) {
    lines.push("");
    for (const f of report.findings) {
      lines.push(`[${f.severity}] ${f.code} ${f.file}:${f.line} (${f.section}) — ${f.message}`);
      lines.push(`  fix: ${f.fix_hint}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

const USAGE = [
  "Usage: node scripts/anneal.js [command] [options]",
  "",
  "Commands:",
  "  doctor (default)   Run unified repo readiness checks (layout, refs, docs, maintain)",
  "  layout | audit     Shortcut for `doctor --only layout`",
  "  refs               Shortcut for `doctor --only refs`",
  "  docs               Shortcut for `doctor --only docs`",
  "  maintain           Shortcut for `doctor --only maintain`",
  "  docs-index         Generate docs/index.md content to stdout",
  "  sessions           Run single-session evidence analyzer (session-evidence.js)",
  "  repeats            Run multi-session repeated-step analyzer (session-repeats.js)",
  "  draft-check        Check a draft file or text for secrets/paths/hidden chars",
  "",
  "Doctor options:",
  "  --root <dir>              Repository root (defaults to current working directory)",
  "  --json                    Emit deterministic JSON report on stdout",
  "  --jsonl                   Emit one JSON finding per line on stdout",
  "  --only <sections>         Comma-separated sections: layout,refs,docs,maintain",
  "  --skip <sections>         Comma-separated sections to skip",
  "  --fail-on <level>         Exit 1 threshold: high (default), medium, low, none",
  "  --global <file>           Override global instruction files (repeatable)",
  "  --memory <file|dir>       Override native memory index or folder",
  "  --transcripts <dir>       Transcripts folder for docs-maintenance (repeatable)",
  "  --store <file>            Orphaned JSONL store for docs-maintenance (repeatable)",
  "  --exclude <regex>         Skip matching files in refs check (repeatable)",
  "  --allow <regex>           Allow matching targets in refs check (repeatable)",
  "  --no-code-spans           Skip advisory backticked path checks in refs",
  "  --help, -h                Show this help text and exit 0",
  "",
].join("\n");

function splitCsv(raw) {
  return String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function main(argv, env = process.env) {
  const args = argv.slice(2);
  let cmd = "doctor";
  let rest = args;
  if (args.length && !args[0].startsWith("-")) {
    cmd = args[0];
    rest = args.slice(1);
  }
  if (cmd === "help" || rest.includes("--help") || rest.includes("-h")) {
    if (cmd === "sessions") return require("./session-evidence.js").main([argv[0], argv[1], ...rest], env);
    if (cmd === "repeats") return require("./session-repeats.js").main([argv[0], argv[1], ...rest], env);
    if (cmd === "draft-check") return require("./session-draft-check.js").main([argv[0], argv[1], ...rest]);
    process.stdout.write(USAGE);
    return 0;
  }
  if (cmd === "sessions") return require("./session-evidence.js").main([argv[0], argv[1], ...rest], env);
  if (cmd === "repeats") return require("./session-repeats.js").main([argv[0], argv[1], ...rest], env);
  if (cmd === "draft-check") return require("./session-draft-check.js").main([argv[0], argv[1], ...rest]);

  const shortcuts = { layout: ["layout"], audit: ["layout"], refs: ["refs"], docs: ["docs"], maintain: ["maintain"] };
  if (cmd === "docs-index") {
    let root = process.cwd();
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--root" && i + 1 < rest.length) root = rest[++i];
      else {
        process.stderr.write("usage: anneal.js docs-index [--root <dir>]\n");
        return 2;
      }
    }
    try {
      process.stdout.write(recordIndex(root));
      return 0;
    } catch (error) {
      process.stderr.write(`anneal.js: ${error.message}\n`);
      return 2;
    }
  }
  if (cmd !== "doctor" && !(cmd in shortcuts)) {
    process.stderr.write(`anneal.js: unknown command "${cmd}"\n\n${USAGE}`);
    return 2;
  }

  const options = {
    root: process.cwd(),
    json: false,
    jsonl: false,
    only: shortcuts[cmd] ? [...shortcuts[cmd]] : [],
    skip: [],
    failOn: "high",
    global: [],
    globalGiven: false,
    memory: undefined,
    transcripts: [],
    stores: [],
    exclude: [],
    allow: [],
    checkCodeSpans: true,
  };

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const next = () => {
      if (i + 1 >= rest.length) throw new Error(`missing value for ${a}`);
      return rest[++i];
    };
    try {
      if (a === "--json") options.json = true;
      else if (a === "--jsonl") options.jsonl = true;
      else if (a === "--no-code-spans") options.checkCodeSpans = false;
      else if (a === "--root") options.root = next();
      else if (a === "--only") options.only.push(...splitCsv(next()));
      else if (a === "--skip") options.skip.push(...splitCsv(next()));
      else if (a === "--fail-on") options.failOn = next();
      else if (a === "--global") {
        options.global.push(path.resolve(next()));
        options.globalGiven = true;
      } else if (a === "--memory") options.memory = path.resolve(next());
      else if (a === "--transcripts") options.transcripts.push(path.resolve(next()));
      else if (a === "--store") options.stores.push(next());
      else if (a === "--exclude") options.exclude.push(next());
      else if (a === "--allow") options.allow.push(next());
      else {
        process.stderr.write(`anneal.js: unknown argument "${a}"\n\n${USAGE}`);
        return 2;
      }
    } catch (error) {
      process.stderr.write(`anneal.js: ${error.message}\n`);
      return 2;
    }
  }

  if (options.json && options.jsonl) {
    process.stderr.write("anneal.js: pass --json or --jsonl, not both\n");
    return 2;
  }
  if (!(options.failOn in FAIL_THRESHOLDS)) {
    process.stderr.write(`anneal.js: --fail-on must be one of ${Object.keys(FAIL_THRESHOLDS).join(", ")}\n`);
    return 2;
  }
  const badSection = [...options.only, ...options.skip].find((s) => !ALL_SECTIONS.includes(s));
  if (badSection) {
    process.stderr.write(`anneal.js: unknown section "${badSection}" (valid: ${ALL_SECTIONS.join(", ")})\n`);
    return 2;
  }

  try {
    const report = runDoctor(options.root, options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (options.jsonl) {
      for (const f of report.findings) process.stdout.write(`${JSON.stringify(f)}\n`);
    } else {
      process.stdout.write(formatText(report));
    }
    return report.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`anneal.js: ${error.message}\n`);
    return 2;
  }
}

module.exports = { ALL_SECTIONS, formatText, main, runDoctor };

if (require.main === module) process.exitCode = main(process.argv);
