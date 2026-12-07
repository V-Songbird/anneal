> [!IMPORTANT]
> **Archived — Superseded by [Foundry 2.0](https://github.com/V-Songbird/foundry).** Standalone Foundry 1.x `anneal` has been compiled into **[Foundry 2.0](https://github.com/V-Songbird/foundry)** (`foundry@2.0.0`), a single zero-dependency 3-host plugin and unified CLI. The Foundry 1.x marketplace snapshot is preserved at tag [`archive/marketplace-v1`](https://github.com/V-Songbird/foundry/tree/archive/marketplace-v1), and Claude Desktop UI mod tooling now lives in standalone **[Mod Kit](https://github.com/V-Songbird/mod-kit)**.
>
> **Upgrade from Foundry 1.x (Claude Code):**
> ```shell
> claude plugin uninstall anneal@foundry
> claude plugin marketplace update foundry
> claude plugin install foundry@foundry
> ```

<div align="center">
  <img src="assets/banner-light.png#gh-light-mode-only" alt="Anneal" width="900" />
  <img src="assets/banner-dark.png#gh-dark-mode-only" alt="Anneal" width="900" />
  <h1>Anneal</h1>
  <p><strong>Stop your AI from getting lost in look-alike folders or trusting outdated docs.</strong></p>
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

Real codebases accumulate look-alike folders, leftover files and guides that lag behind the code. Without a short map, every new AI chat burns turns opening decoy files and following broken instructions.

Anneal scans your repository locally in seconds without spending AI model tokens on the scan. It pinpoints navigation traps, broken links and outdated docs, and reviews past chats across Claude Code, Codex and Antigravity to see where sessions got stuck.

Audits report findings first and change zero files until you approve a specific fix. Anneal also blocks hidden characters in instruction files.

<p align="center"><img src="assets/mascot.svg" alt="An AI bot spins dizzy among three look-alike discount.js paths. Ember holds the Anneal line and points straight to cart/discount.js." width="700"></p>

*Ember and the Foundry workbench. Illustration, not a timing measurement.*

<p align="center"><img src="assets/example.svg" alt="Visual preview of Anneal scanning a repo. It highlights cart/discount.js among decoys, flags a broken link in docs/install.md, and edits 0 files." width="700"></p>

## Install

You need Claude Code 2.1.323 or later, [Node.js](https://nodejs.org) 22 or later (runs Anneal locally), and Git (tracks repository files).

1. Open Claude Code.
2. Type these two lines, one at a time:

   ```text
   /plugin marketplace add V-Songbird/foundry
   /plugin install anneal@foundry
   ```

3. Start a new session.

To check that it worked, run `claude plugin list` in a terminal. The list names `anneal`.

Using Codex or Antigravity? Follow the [install guide](docs/knowledge/install.md). To get a new version, follow [Update](docs/knowledge/install.md#update).

## How to use it

- **`/anneal:overview`** scans your repo locally and shows what to run next.
- **`/anneal:repo-layout audit`** lists confusing folders, missing maps and broken links without changing files.
- **`/anneal:repo-layout`** proposes targeted map fixes and waits for your approval.
- **`/anneal:session-review`** checks past chats across all three hosts for recurring navigation stalls.
- **`/anneal:repo-docs`** reports broken links and drifted documentation pages.

Codex and Antigravity use [other names](docs/knowledge/how-it-works.md#what-you-can-do). Most people never change a setting; [Anneal settings](docs/knowledge/settings.md) lists the one switch.

## Does it work?

In recorded test sessions (November 9, 2026), Opus 5.5 ran 90 isolated sessions through Anthropic's Agent SDK test runner (not the Claude Code CLI). Automatic checks and Sonnet 5.5 judges graded 15 cases, and 13 passed all three runs. In 12 separate Opus 5 navigation runs, two `Start here` lines cut contract characters read by 75% (31,000 vs 123,000).

<p align="center"><img src="assets/hero.svg" alt="90 Agent SDK runs on Opus 5.5: 13 of 15 cases clean. In 12 Opus 5 map runs, chars read dropped 75%." width="700"></p>

**Anneal scored 1 of 3 against 3 of 3 on one help-page reply check and stopped when Git had no user identity. One retired pre-1.0 file-move step also cost $0.58 against $0.27.**

No Codex or Antigravity session has been measured yet. Results vary between runs. [Anneal benchmarks](docs/knowledge/benchmarks.md) holds every batch, replay and loss.

## Good to know

- **Findings are heuristics.** Your framework's folder conventions always come first.
- **Redacting past-chat excerpts is best effort.** Read any excerpt before sharing it publicly.
- **Doc checks stay offline.** Anneal checks local files and links, not external websites.
- **Codex live sessions are unmeasured.** Claude Code and Antigravity ran live; Codex is fixture-tested.

[Anneal limits](docs/knowledge/limits.md) lists every limit in full.

**Next on the Foundry workbench:** Pair Anneal with [Foreman](https://github.com/V-Songbird/foreman) so every new chat remembers your roadmap, or add [Collet](https://github.com/V-Songbird/collet) to lock edits inside one task.

## Learn more

[How Anneal works](docs/knowledge/how-it-works.md) · [Install and update](docs/knowledge/install.md) · [Anneal settings](docs/knowledge/settings.md) · [Anneal limits](docs/knowledge/limits.md) · [Anneal benchmarks](docs/knowledge/benchmarks.md)

Release notes are on the [Anneal releases page](https://github.com/V-Songbird/anneal/releases). Report a bug on [Anneal's issue tracker](https://github.com/V-Songbird/anneal/issues), a vulnerability as [SECURITY.md](SECURITY.md) says. To change Anneal, read [CONTRIBUTING.md](CONTRIBUTING.md). [Foundry](https://github.com/V-Songbird/foundry) lists the whole family.

## License

MIT, see [LICENSE](LICENSE).
