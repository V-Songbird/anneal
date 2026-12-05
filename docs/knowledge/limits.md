---
type: knowledge
summary: "Every current limit of Anneal in full: what its findings, import rewriting, session reviews, redaction and documentation checks do not cover, and which behavior is observed, tested or unverified on each host; read before relying on an Anneal finding, and before changing a script."
related_files:
  - README.md
  - docs/knowledge/how-it-works.md
---

# Anneal limits

This page states each limit of Anneal in full. The README names the ones that matter most, under [Good to know](../../README.md#good-to-know).

Anneal is experimental. It has no support or stability promise, and it can change or disappear without a migration path.

| Limit | What it means for you |
| --- | --- |
| Findings are estimates | Findings are heuristics. Framework conventions and project instructions take precedence. A flagged `index` file may be what your framework expects. |
| A sandbox can hide an ignore file | When Git cannot read an ignore file, such as a global excludes file a sandbox denies, the audit names it in a `limitation:` line. A folder only that file ignores shows in `build-output-not-ignored`, which still holds for a clone. |
| A map is matched by its paths | Observations match the paths a map names, not what its sentences mean. "The pricing package" without a path counts as not named. Headings are read in Markdown only. |
| A session review reads one session | A session audit reads one session, so "repeated" means repeated inside it. A cause rests on names, paths and order alone: a later file with the same name can be another file. |
| The many-sessions pass matches text | Two commands doing one job in different words are two steps. It lists without judging, and most repeated reads are ordinary work. A command is cut at 480 characters, a prompt key at 120. |
| Multi-host transcript discovery relies on local folders | It auto-discovers Claude Code project folders, Codex rollouts, and Antigravity transcripts under `<appDataDir>/brain/<id>/.system_generated/logs/transcript.jsonl` (matched by repository path in the transcript head). Codex discovery is held by fixtures only. |
| Saved-session formats can change | Transcript parsing depends on formats covered by tests, so a host format change can break it. On Codex, a result with no exit code takes its outcome from wrappers and records current rollouts show. On Antigravity, tool calls in `PLANNER_RESPONSE` are paired with subsequent `GENERIC` steps in FIFO order. Shell recognition is small: an unknown pipeline, substitution or redirect counts as mixed. |
| Redaction is best effort | Redaction of credentials, your home directory and your account name is best effort, and the session file path is copied unredacted. Session review's draft check uses the same patterns, so a clean result does not prove a draft safe. Read an excerpt before you share it. |
| Documentation checks are limited | They cover links, anchors, case-exact paths, `related_files`, privacy boundaries, frontmatter and drift against the local tree; they do not scan Git history or verify external URLs. |
| Host coverage differs | The audits, doctor CLI and session review have been tested with fixtures and live runs on Claude Code and Antigravity; Codex live execution is unverified. With `--sandbox`, headless `agy` runs no shell command. |
