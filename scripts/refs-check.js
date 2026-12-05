#!/usr/bin/env node
"use strict";

// Deterministic Markdown reference checker for a repository: links, GitHub heading anchors,
// explicit HTML/Markdown ids, frontmatter related_files, case-exact disk paths, clone-view
// integrity (public tracked files pointing at untracked/ignored targets or host paths),
// SKILL.md local references, and stale code-span paths whose top folder exists.
// Read-only, dependency-free, emits {code, file, line, severity, message, fix_hint}.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const SLUGGER_REMOVE = require("./git-hooks/vendor/github-slugger-regex.js");

const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", "target", "coverage",
  ".next", ".nuxt", ".svelte-kit", ".turbo", "__pycache__", ".venv", "venv",
]);
const PRIVATE_PATH = /(^|\/)(\.private|docs\/tasks|docs\/decisions|docs\/knowledge\/private|docs\/apis\/private)(\/|$)/;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const INLINE_LINK = /\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REF_LINK = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/;
const ATX_HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const HTML_ANCHOR = /<a\s+[^>]*(?:id|name)=["']([^"']+)["']/gi;
const EXPLICIT_ID = /\{#([\w-]+)\}/g;
const HOST_ABS_PATH = /^(?:[A-Za-z]:[\\/]|\/(?:Users|home|var|etc|opt|tmp|mnt)\/)/;

const norm = (value) => String(value).replace(/\\/g, "/");

function git(root, args) {
  return spawnSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// Match GitHub's heading slug algorithm (github-slugger).
function githubSlug(raw) {
  const plain = raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/`([^`]*)`/g, "$1");
  return plain.trim().toLowerCase().replace(SLUGGER_REMOVE, "").replace(/ /g, "-");
}

function stripLineSuffix(target) {
  const match = /^(.*?):(\d+)(?:-\d+)?$/.exec(target);
  return match && !/^[A-Za-z]:$/.test(match[1]) ? match[1] : target;
}

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function walkMarkdown(root, dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkMarkdown(root, rel, out);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      out.add(rel);
    }
  }
}

function collectContext(root) {
  const inside = git(root, ["rev-parse", "--is-inside-work-tree"]);
  const isGit = inside.status === 0 && inside.stdout.trim() === "true";
  const tracked = new Set();
  const trackedDirs = new Set();
  const scan = new Set();

  if (isGit) {
    const ls = git(root, ["ls-files", "-z"]);
    if (ls.status === 0) {
      for (const file of ls.stdout.split("\0").filter(Boolean)) {
        tracked.add(file);
        const parts = file.split("/");
        for (let i = 1; i < parts.length; i++) trackedDirs.add(parts.slice(0, i).join("/"));
        if (/\.md$/i.test(file) && fs.existsSync(path.join(root, file))) scan.add(file);
      }
    }
    // Also scan ignored/local docs under docs/ (task notes, private knowledge, etc.).
    if (fs.existsSync(path.join(root, "docs"))) walkMarkdown(root, "docs", scan);
  } else {
    walkMarkdown(root, "", scan);
  }

  let topEntries;
  try {
    topEntries = new Set(fs.readdirSync(root));
  } catch {
    topEntries = new Set();
  }
  return { isGit, tracked, trackedDirs, scan: [...scan].sort(), topEntries };
}

function makeCaseChecker(root) {
  const dirCache = new Map();
  return (absPath) => {
    const rel = path.relative(root, absPath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return true;
    const segments = norm(rel).split("/").filter(Boolean);
    let current = root;
    for (const seg of segments) {
      let names = dirCache.get(current);
      if (!names) {
        try {
          names = new Set(fs.readdirSync(current));
        } catch {
          return true;
        }
        dirCache.set(current, names);
      }
      if (!names.has(seg)) return false;
      current = path.join(current, seg);
    }
    return true;
  };
}

function makeAnchorReader() {
  const cache = new Map();
  return (absFile) => {
    if (cache.has(absFile)) return cache.get(absFile);
    const set = new Set();
    const seen = new Map();
    let text;
    try {
      text = fs.readFileSync(absFile, "utf8");
    } catch {
      cache.set(absFile, set);
      return set;
    }
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    let start = 0;
    if (lines[0] === "---") {
      const close = lines.indexOf("---", 1);
      if (close > 0) start = close + 1;
    }
    let fence = null;
    for (let i = start; i < lines.length; i++) {
      const line = lines[i];
      const f = FENCE.exec(line);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
        continue;
      }
      if (fence) continue;
      for (const m of line.matchAll(HTML_ANCHOR)) set.add(m[1].toLowerCase());
      for (const m of line.matchAll(EXPLICIT_ID)) set.add(m[1].toLowerCase());
      const h = ATX_HEADING.exec(line);
      if (!h) continue;
      const slug = githubSlug(h[1]);
      if (!slug) continue;
      const count = seen.get(slug) ?? 0;
      seen.set(slug, count + 1);
      set.add(count ? `${slug}-${count}` : slug);
    }
    cache.set(absFile, set);
    return set;
  };
}

// Parse frontmatter related_files with exact 1-based line numbers, and return body start index.
function parseFrontmatterRelated(lines) {
  if (lines[0] !== "---") return { bodyStart: 0, related: [] };
  const close = lines.indexOf("---", 1);
  if (close < 0) return { bodyStart: 0, related: [] };
  const related = [];
  for (let i = 1; i < close; i++) {
    const match = /^related_files:\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const value = match[1].trim();
    if (value.startsWith("[")) {
      let combined = value;
      let j = i;
      while (!combined.includes("]") && j + 1 < close) combined += ` ${lines[++j]}`;
      for (const item of combined.replace(/^\[|\]$/g, "").split(",")) {
        const clean = item.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/#.*$/, "");
        if (clean) related.push({ target: clean, line: i + 1 });
      }
    } else if (value === "") {
      for (let j = i + 1; j < close && /^\s*-\s+/.test(lines[j]); j++) {
        const clean = lines[j].replace(/^\s*-\s+/, "").trim().replace(/^(["'])(.*)\1$/, "$2").replace(/#.*$/, "");
        if (clean) related.push({ target: clean, line: j + 1 });
      }
    }
  }
  return { bodyStart: close + 1, related };
}

function relatedCandidates(root, relFile, target) {
  const clean = stripLineSuffix(target);
  const docsMatch = /(?:^|\/)docs\//.exec(relFile);
  const docsBase = docsMatch && docsMatch.index > 0 ? relFile.slice(0, docsMatch.index + 1) : "";
  const candidates = [path.resolve(root, clean)];
  if (docsBase) candidates.push(path.resolve(root, docsBase, clean));
  candidates.push(path.resolve(path.dirname(path.join(root, relFile)), clean));
  return candidates;
}

function checkReferences(directory, { exclude = [], allow = [], checkCodeSpans = true } = {}) {
  const root = path.resolve(directory);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Not a directory: ${root}`);
  }
  const excludePatterns = exclude.map((p) => (p instanceof RegExp ? p : new RegExp(p)));
  const allowPatterns = allow.map((p) => (p instanceof RegExp ? p : new RegExp(p)));
  const ctx = collectContext(root);
  const caseExact = makeCaseChecker(root);
  const anchorsOf = makeAnchorReader();

  const isPublic = (relFile) => ctx.isGit && ctx.tracked.has(relFile) && !PRIVATE_PATH.test(relFile);
  const inClone = (absTarget) => {
    if (!ctx.isGit) return true;
    const rel = path.relative(root, absTarget);
    if (rel === "") return true;
    if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
    const posix = norm(rel).replace(/\/+$/, "");
    return ctx.tracked.has(posix) || ctx.trackedDirs.has(posix);
  };

  const findings = [];
  const stats = { files: 0, links: 0, anchors: 0, relatedFiles: 0, skillRefs: 0, codeSpans: 0, allowed: 0 };

  const add = (code, file, line, severity, message, fix_hint, target) => {
    if (target && allowPatterns.some((re) => re.test(String(target)))) {
      stats.allowed += 1;
      return;
    }
    findings.push({ code, file: norm(file), line: Math.max(1, Number(line) || 1), severity, message, fix_hint });
  };

  const checkResolvedTarget = (relFile, line, kind, raw, absTarget, { anchor = null, clone = true } = {}) => {
    if (!fs.existsSync(absTarget)) {
      const code = kind === "skill-ref" ? "REF_SKILL_PATH_MISSING" : "REF_LINK_MISSING";
      add(code, relFile, line, "high", `Broken ${kind === "skill-ref" ? "skill reference" : "link"} "${raw}": target does not exist`, `Update or remove "${raw}" in ${relFile}:${line} so it points to an existing file or directory.`, raw);
      return;
    }
    if (!caseExact(absTarget)) {
      add("REF_PATH_CASE", relFile, line, "high", `Link "${raw}" differs in letter case from disk (breaks case-sensitive clones)`, `Fix the letter case of "${raw}" in ${relFile}:${line} to match the exact filename on disk.`, raw);
      return;
    }
    if (clone && isPublic(relFile) && !inClone(absTarget)) {
      add("REF_CLONE_VIEW", relFile, line, "high", `Public tracked file links untracked or ignored target "${raw}"`, `Point "${raw}" at a tracked file, or remove the link from public tracked documentation.`, raw);
    }
    if (anchor && !/^L\d/i.test(anchor) && !anchor.includes("/") && !/^gh-(?:light|dark)-mode-only$/i.test(anchor)) {
      stats.anchors += 1;
      if (fs.statSync(absTarget).isFile() && /\.md$/i.test(absTarget)) {
        const want = decodeSafe(anchor).toLowerCase();
        if (!anchorsOf(absTarget).has(want)) {
          const targetRel = norm(path.relative(root, absTarget));
          add("REF_ANCHOR_MISSING", relFile, line, "high", `Broken anchor "#${anchor}" in link "${raw}": no matching heading or id in ${targetRel}`, `Update the fragment "#${anchor}" in ${relFile}:${line} to match an existing heading in ${targetRel}.`, raw);
        }
      }
    }
  };

  const handleLink = (relFile, absFile, line, rawTarget) => {
    let target = rawTarget.trim();
    if (!target) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) return;
    if (target.startsWith("//")) return;
    stats.links += 1;

    let anchor = null;
    const hash = target.indexOf("#");
    if (hash >= 0) {
      anchor = target.slice(hash + 1);
      target = target.slice(0, hash);
    }
    target = target.replace(/\?.*$/, "");
    if (target === "") {
      if (anchor && !/^L\d/i.test(anchor) && !anchor.includes("/")) {
        stats.anchors += 1;
        const want = decodeSafe(anchor).toLowerCase();
        if (!anchorsOf(absFile).has(want)) {
          add("REF_ANCHOR_MISSING", relFile, line, "high", `Broken same-file anchor "#${anchor}": no matching heading or id in ${relFile}`, `Update "#${anchor}" in ${relFile}:${line} to match an existing heading in ${relFile}.`, rawTarget);
        }
      }
      return;
    }
    target = stripLineSuffix(decodeSafe(target));
    if (HOST_ABS_PATH.test(target)) {
      if (isPublic(relFile)) {
        add("REF_ABSOLUTE_HOST_PATH", relFile, line, "high", `Public tracked file links machine-specific path "${rawTarget}"`, `Replace "${rawTarget}" in ${relFile}:${line} with a repository-relative link.`, rawTarget);
      }
      return;
    }
    const absTarget = target.startsWith("/")
      ? path.resolve(root, target.slice(1))
      : path.resolve(path.dirname(absFile), target);
    // Do not reach outside the repository for relative parent escapes from public files without flagging missing/clone.
    checkResolvedTarget(relFile, line, "link", rawTarget, absTarget, { anchor, clone: true });
  };

  for (const relFile of ctx.scan) {
    if (excludePatterns.some((re) => re.test(relFile))) continue;
    const absFile = path.join(root, relFile);
    let text;
    try {
      text = fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }
    stats.files += 1;
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    const { bodyStart, related } = parseFrontmatterRelated(lines);

    for (const item of related) {
      stats.relatedFiles += 1;
      const clean = stripLineSuffix(item.target);
      if (/[*?[{]/.test(clean)) {
        const prefix = clean.split(/[*?[{]/)[0].replace(/[^/]*$/, "");
        if (prefix && !relatedCandidates(root, relFile, prefix).some((c) => fs.existsSync(c))) {
          add("REF_RELATED_GLOB_BASE", relFile, item.line, "low", `related_files glob "${item.target}" base directory does not exist`, `Update or remove "${item.target}" in ${relFile}:${item.line}.`, item.target);
        }
        continue;
      }
      const candidates = relatedCandidates(root, relFile, clean);
      const hit = candidates.find((c) => fs.existsSync(c));
      if (!hit) {
        add("REF_RELATED_MISSING", relFile, item.line, "medium", `related_files entry "${item.target}" does not exist`, `Update or remove "${item.target}" in ${relFile}:${item.line} frontmatter.`, item.target);
      } else if (!caseExact(hit)) {
        add("REF_RELATED_CASE", relFile, item.line, "high", `related_files entry "${item.target}" differs in letter case from disk`, `Fix the letter case of "${item.target}" in ${relFile}:${item.line}.`, item.target);
      }
    }

    const isSkill = path.posix.basename(relFile) === "SKILL.md";
    let fence = null;
    for (let i = bodyStart; i < lines.length; i++) {
      const line = lines[i];
      const ln = i + 1;
      const f = FENCE.exec(line);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
        continue;
      }
      if (fence) continue;

      const prose = line.replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
      for (const m of prose.matchAll(INLINE_LINK)) handleLink(relFile, absFile, ln, m[1]);
      const def = REF_LINK.exec(prose);
      if (def) handleLink(relFile, absFile, ln, def[1]);

      if (!checkCodeSpans) continue;
      for (const m of line.matchAll(/`([^`\s]+)`/g)) {
        let token = m[1];
        if (!token.includes("/") || /^[a-z][a-z0-9+.-]*:\/\//i.test(token)) continue;
        if (/[<>{}$*|=?[\]]|\.\.\.|…/.test(token) || token.startsWith("/") || token.startsWith("~") || /^[A-Za-z]:/.test(token) || token.startsWith("-")) continue;
        if (!/^[\w.@-]+(?:\/[\w.@ -]+)+\/?$/.test(token)) continue;
        token = stripLineSuffix(token.replace(/[),.;:]+$/, "").replace(/#.*$/, ""));
        if (!token || token.endsWith("/")) continue;
        stats.codeSpans += 1;

        if (isSkill && /^(?:references|scripts|assets|agents)\//.test(token)) {
          stats.skillRefs += 1;
          const own = path.resolve(path.dirname(absFile), token);
          const repoCopy = path.resolve(root, token);
          if (!fs.existsSync(own) && !fs.existsSync(repoCopy)) {
            checkResolvedTarget(relFile, ln, "skill-ref", token, own, { clone: true });
          }
          continue;
        }
        // Only flag a prose code-span path when its top-level folder actually exists in the repo,
        // avoiding false positives on hypothetical example paths like `src/foo.js`, MIME types, or `.git/`.
        const cleanRel = token.replace(/^(?:\.\/)+/, "");
        if (cleanRel.startsWith("../") || cleanRel.startsWith(".git/")) continue;
        const firstSeg = cleanRel.split("/")[0];
        if (!ctx.topEntries.has(firstSeg)) continue;
        const tries = [path.resolve(path.dirname(absFile), token), path.resolve(root, cleanRel)];
        if (!tries.some((candidate) => fs.existsSync(candidate))) {
          add("REF_CODE_SPAN_PATH", relFile, ln, "low", `Backticked path "${token}" does not exist under existing folder "${firstSeg}/"`, `Verify whether "${token}" in ${relFile}:${ln} is stale and update or remove it.`, token);
        }
      }
    }
  }

  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || byText(a.code, b.code) || byText(a.file, b.file) || a.line - b.line);
  const counts = { high: 0, medium: 0, low: 0, total: findings.length };
  for (const finding of findings) counts[finding.severity] += 1;

  return { tool: "anneal-refs", schemaVersion: 1, ok: counts.high === 0, root, git: ctx.isGit, stats, counts, findings };
}

function formatSummary(report) {
  const lines = [
    `anneal refs: ${report.root}`,
    `scanned ${report.stats.files} markdown files (links ${report.stats.links}, anchors ${report.stats.anchors}, related_files ${report.stats.relatedFiles})`,
    `findings: ${report.counts.high} high, ${report.counts.medium} medium, ${report.counts.low} low`,
  ];
  for (const f of report.findings) {
    lines.push(`  [${f.severity}] ${f.code} ${f.file}:${f.line} — ${f.message}`);
    lines.push(`    fix: ${f.fix_hint}`);
  }
  return `${lines.join("\n")}\n`;
}

const USAGE = "usage: refs-check.js --root <repository> [--json] [--exclude <regex>]... [--allow <regex>]... [--no-code-spans]\n";

function main(argv) {
  const args = argv.slice(2);
  let root = null;
  let json = false;
  let checkCodeSpans = true;
  const exclude = [];
  const allow = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") {
      process.stdout.write(USAGE);
      return 0;
    }
    if (a === "--json") json = true;
    else if (a === "--no-code-spans") checkCodeSpans = false;
    else if (a === "--root" && i + 1 < args.length) root = args[++i];
    else if (a === "--exclude" && i + 1 < args.length) exclude.push(args[++i]);
    else if (a === "--allow" && i + 1 < args.length) allow.push(args[++i]);
    else {
      process.stderr.write(USAGE);
      return 2;
    }
  }
  if (!root) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const report = checkReferences(root, { exclude, allow, checkCodeSpans });
    process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatSummary(report));
    return report.counts.high ? 1 : 0;
  } catch (error) {
    process.stderr.write(`refs-check.js: ${error.message}\n`);
    return 2;
  }
}

module.exports = { checkReferences, formatSummary, githubSlug, main };

if (require.main === module) process.exitCode = main(process.argv);
