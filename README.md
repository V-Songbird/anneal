<div align="center">
  <img src="assets/banner-light.png#gh-light-mode-only" alt="Anneal" width="900" />
  <img src="assets/banner-dark.png#gh-dark-mode-only" alt="Anneal" width="900" />
  <h1>Anneal</h1>
  <p><strong>Help the assistant find its way around an existing project.</strong></p>
</div>

<p align="center"><strong>Available on</strong></p>
<table align="center">
  <tr>
    <td align="center"><a href="#install"><img src="assets/edition-claude.svg" alt="" width="80" height="80" /><br />Claude Code</a></td>
    <td align="center"><a href="docs/knowledge/install.md#codex"><img src="assets/edition-codex.svg" alt="" width="80" height="80" /><br />Codex</a></td>
    <td align="center"><a href="docs/knowledge/install.md#antigravity"><img src="assets/edition-antigravity.svg" alt="" width="80" height="80" /><br />Antigravity</a></td>
  </tr>
</table>

<p align="center"><a href="#install"><strong>Install</strong></a> · <a href="#how-to-use-it">How to use it</a> · <a href="#does-it-work">Does it work?</a> · <a href="#learn-more">Learn more</a></p>

## What does it do?

Anneal is an add-on for Claude Code, the AI assistant that writes code for you. It maps confusing folders, catches outdated docs and learns from past chats where the assistant got stuck.

Say three folders hold a `discount.js` file and your guides lag behind recent changes. Without a project map, every chat wastes turns opening decoys and trusting stale pages.

Anneal scans your project locally without an AI model. It spots navigation traps, broken links and doc drift. It also checks past chats across all three hosts and blocks hidden characters. Nothing changes without your approval.

<p align="center"><img src="assets/mascot.svg" alt="Ember stands among three folders that each hold a discount.js. A short map names cart/discount.js, and Ember points at it." width="700"></p>

*Ember is the mascot of the Foundry plugins. The scene is an illustration, not a measurement.*

**You ask:** "What makes this project hard to navigate? Change nothing."

**You get:** a ranked list of navigation traps and doc drift with exact file paths, and zero changed files. This is an illustration.

<details>
<summary>Watch a recorded 20-second audit on Claude Opus 5.5</summary>

<p align="center"><img src="assets/demo.svg" alt="Recorded session on Claude Opus 5.5 through Anthropic's test runner. Anneal names navigation traps in 20 seconds and changes zero files." width="700"></p>

</details>

## Install

You need Claude Code 2.1.323 or later, [Node.js](https://nodejs.org) 22 or later, and Git. Node.js runs Anneal locally. Git keeps a history of your files.

1. Open Claude Code.
2. Type these two lines, one at a time:

   ```text
   /plugin marketplace add V-Songbird/foundry
   /plugin install anneal@foundry
   ```

3. Start a new session.

To check that it worked, run `claude plugin list` in a terminal. The list names `anneal`.

Using Codex or Antigravity? Follow the [install guide](docs/knowledge/install.md).

To get a new version, follow [Update](docs/knowledge/install.md#update).

## How to use it

- **`/anneal:overview`** shows what Anneal finds and what to run next.
- **`/anneal:repo-layout audit`** lists confusing folders, missing maps and broken links. It changes nothing.
- **`/anneal:repo-layout`** proposes targeted map fixes, and waits for your approval.
- **`/anneal:session-review`** checks past chats across all three hosts and proposes map updates.
- **`/anneal:repo-docs`** reports broken links and outdated docs.

Codex and Antigravity use [other names](docs/knowledge/how-it-works.md#what-you-can-do). Most people never change a setting; [Anneal settings](docs/knowledge/settings.md) lists the one switch.

## Does it work?

In recorded test sessions on November 9, 2026, Opus 5.5 ran 90 sessions through Anthropic's test runner, not Claude Code. Automatic file checks and Sonnet 5.5 judges graded 15 cases, and 13 passed all three runs.

**Anneal scored 1 of 3 against 3 of 3 on one reply check and stopped without a Git identity. One recorded Claude Code file-move step (now retired) also cost $0.58 against $0.27.**

<p align="center"><img src="assets/hero.svg" alt="90 Anthropic test-runner sessions on Opus 5.5 (13 of 15 cases clean). Also shows 12 Opus 5 map runs (31,000 vs 123,000 chars read)." width="700"></p>

No Codex or Antigravity session has been measured yet. Results vary between runs.

[Anneal benchmarks](docs/knowledge/benchmarks.md) has every batch and each loss.

## Good to know

- **Findings are estimates.** Your framework's habits come first.
- **Hiding private details is best effort.** Read a past-chat excerpt before sharing it.
- **Doc checks stay local.** Anneal checks local links and drift, not Git history or external sites.
- **Codex live runs are unverified.** Claude Code and Antigravity ran live; Codex is fixture-tested.

[Anneal limits](docs/knowledge/limits.md) lists every limit in full.

## Learn more

[How Anneal works](docs/knowledge/how-it-works.md) · [Install and update](docs/knowledge/install.md) · [Anneal settings](docs/knowledge/settings.md) · [Anneal limits](docs/knowledge/limits.md) · [Anneal benchmarks](docs/knowledge/benchmarks.md)

Release notes are on the [Anneal releases page](https://github.com/V-Songbird/anneal/releases). Report a bug on [Anneal's issue tracker](https://github.com/V-Songbird/anneal/issues), a vulnerability as [SECURITY.md](SECURITY.md) says. To change Anneal, read [CONTRIBUTING.md](CONTRIBUTING.md). [Foundry](https://github.com/V-Songbird/foundry) lists the whole family.

## License

MIT, see [LICENSE](LICENSE).
