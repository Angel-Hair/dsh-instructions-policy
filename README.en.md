<div align="center">
<img src="./docs/banner.png" alt="dsh-instructions-policy" width="880" />

# dsh-instructions-policy

![license](https://img.shields.io/badge/license-MPL--2.0-blue.svg)
![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.1%20%3C1.0.0-blue.svg)
[![npm version](https://img.shields.io/npm/v/dsh-instructions-policy.svg)](https://www.npmjs.com/package/dsh-instructions-policy)

[简体中文](README.md) · **English**

</div>

---

Session-scoped policy for **DeepSeek Harness (DSH)** workspace instructions: choose the root `AGENTS.md`, switch user-level instructions off, switch subdirectory instructions off — without copying a single preset file.

## When you need it

DSH always reads three kinds of instructions: the project root's `AGENTS.md` / `CLAUDE.md`, the user-level `~/.dsh/AGENTS.md` and `~/.agents/AGENTS.md`, and — after a subdirectory file is read — that directory's `AGENTS.md`. There is no per-session switch for any of this, and changing a preset means copying the whole `config.plugins` list, which drifts on every DSH upgrade.

This plugin does two things instead:

1. **It leaves presets alone**: the shipped instruction loader is replaced at the Loader's module import seam, so official presets keep upgrading as usual;
2. **It makes the policy session state**: `/instructions` and the Web menu can change it, and the policy is replayed from events the session log already declares, so resume, compaction, and fork never lose it.

*Note: "project root" follows the official mechanism — the first directory containing `.git` when walking up from the working directory, or the working directory itself when none is found.*

## How it works

The plugin replaces the shipped instruction loader at the Loader's module import seam and adds one host row plus one session projection:

- every preset imports the shipped package as usual but receives this plugin's policy loader, so Standard / PTC / Creator need no changes;
- each step replays the policy from the session log, folds what the model has already seen, and injects only a changed baseline or new subdirectory instructions;
- the Web menu reads policy, lock state and loaded files from the projection; writes go through `/instructions`.

See [DESIGN.md](DESIGN.md) for the trade-offs and internals.

## Alignment and constraints

The project stays as close to the official plugin model as possible; the table below records the alignment and this project's own constraints.

<details>
<summary>Expand the conventions table</summary>

| Upstream convention | How this project complies |
|---|---|
| Official extension points only; the agent loop is untouched | `agent/pre-step`, `tools/result`, the command service, client slots |
| Model-visible ⟺ in the session log | both instruction text and policy are rebuilt from the session log |
| Prefer capabilities of the running version | reuses the installed version's instruction renderer |

**Following `agent-instructions`**: budgets, truncation, escaping, and `changes` record only what was actually rendered. Those are that package's behaviour, not a generic plugin rule.

**This project's own constraints**: zero runtime dependencies; no preset or shipped loader is copied.

</details>

## Usage

### Web

An "Instruction policy" button appears to the left of the composer (next to the permission control); click it to open the menu.

![Instruction policy menu next to the permission control](docs/chip.png)

### Command line

Type `/instructions` in the composer; without arguments it shows the current policy, the project root, and the files that are actually loaded.

| Command | Purpose |
|---|---|
| `/instructions` | Show the current policy, project root and loaded files |
| `/instructions root default` | Restore `AGENTS.md` / `CLAUDE.md` from the project root |
| `/instructions root off` | Skip the project-root layer (working and intermediate directories still load) |
| `/instructions root custom <path>` | Replace the project-root layer with one file |
| `/instructions global on\|off` | Switch user-level instructions (`~/.dsh`, `~/.agents`) |
| `/instructions nested on\|off` | Switch subdirectory instructions |
| `/instructions readme on\|off` | Whether subdirectory instructions also load that directory's `README.md` |
| `/instructions nested on backfill` | Turn on subdirectory instructions and back-fill directories already read (one-shot) |
| `/instructions readme on backfill` | Same, for README only |

The project-root file, custom root file and user-level switch are decided when the task starts and are **locked after the first turn**; subdirectory instructions and README can change at any time and apply next step.

Subdirectory instructions fire only when a file inside a subdirectory is read or edited; `cd` or a directory listing in a shell does not count. README joins only through subdirectory instructions and never enters the project-root chain. Re-opening subdirectory instructions or README does **not** back-fill directories read earlier; they wait for the next read. Add `backfill` to back-fill immediately (next step only).

The Web asks once each time these two switches are turned on, warning that back-filling may add context; "Back-fill" is equivalent to `backfill`, "Skip" to a plain `on`. The command line has no dialog, so it uses `backfill`.

The `files:` line of `/instructions show` lists the files that actually entered the text; baseline files dropped by the budget appear under `not loaded (budget):`. Command results follow the UI language (`locale`); model-visible instruction text stays English.

## Install

### Prerequisites

- DSH is installed and has been started at least once (`dsh --version` prints a version).
- Node.js follows DSH: 0.2.2 requires ≥ 24.9, 0.2.1 requires `^22.19.0 || >=24.0.0`; defer to DSH's `engines`.
- `pnpm` is on `PATH`: `dsh plugin` forwards its arguments to pnpm in the profile directory.
- DSH `>=0.2.1-rc.5 <1.0.0-0` (all 0.x releases are admitted; 1.0 and its prereleases need re-validation).

### Steps

1. Install the plugin into a profile (`web` is the default Web profile name):

   ```sh
   # from npm (recommended)
   dsh plugin --profile web add dsh-instructions-policy
   # from GitHub (source install; see allowBuilds below for pnpm ≥10)
   dsh plugin --profile web add github:Angel-Hair/dsh-instructions-policy
   # local development: run this in the checkout
   dsh plugin --profile web add link:.
   ```

   After a successful install DSH adds the dependency to `dsh.profile.bundles` automatically because the package declares `dsh.bundle.patch`; no manual `package.json` edit is needed. The Plugins page can confirm or toggle it.

   A GitHub source install runs this package's `prepare` build, which pnpm ≥10 blocks for dependencies. If the first `add` fails with `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`, add the printed key to `allowBuilds` in `~/.dsh/profiles/web/pnpm-workspace.yaml` and rerun, or install from npm instead.

2. Restart `dsh web` and confirm the log line:

   ```
   instructions-policy: redirecting @deepseek-ai/dsh-agent-instructions for N preset row(s)
   ```

3. Open any new task: the "Instruction policy" button should appear at the left of the composer tool row; or run `/instructions show` to verify the project root and loaded files.

After upgrading, restart `dsh web`; if the interface does not change, force-reload the browser with Ctrl+F5.

### Upgrade / uninstall

```sh
# npm / GitHub install: upgrade to the latest version (including minor/major)
dsh plugin --profile web update --latest dsh-instructions-policy

# link install: git pull in the repository, then restart dsh web

# uninstall: removes the dependency and its dsh.profile.bundles entry
dsh plugin --profile web remove dsh-instructions-policy
```

After uninstalling, the redirect disappears and DSH returns to the default instruction loader; instruction messages already written to session logs stay in the history.

## Optional manual acceptance

To confirm the plugin is actually taking effect, download the [acceptance fixture](https://github.com/Angel-Hair/dsh-instructions-policy/releases/latest/download/instructions-fixture.zip) and follow the steps below. (The plugin itself does not depend on this fixture.)

<details>
<summary>Expand the manual acceptance steps</summary>

1. Extract it into a standalone directory. (The parent directory must not contain files that could interfere with the test, such as `.git` or `AGENTS.md`.)
2. In DSH, create a new task and choose the `/sub` directory under the extracted `/instructions-fixture`.
3. Send the sample instruction below to the **AI session in that workspace**, or follow the A–F scenarios in the packaged `VERIFY.md`. (**Setting the reasoning effort to Low/High is recommended to avoid unnecessary cost.**)

Sample instruction:

> This session is for testing the `dsh-instructions-policy` plugin and is currently a fresh session. Current settings: [root file on/off/custom], [user-global root file on/off], [subdirectory instructions on/off]. Please confirm whether the state is correct. (Note: you only need to report the state; you do not need to fully understand how the plugin works.)

</details>

## Configuration

<details>
<summary>Expand the configuration reference</summary>

Defaults live in [cordis.patch.yml](cordis.patch.yml). To change them, override the row by `id` in `~/.dsh/profiles/web/cordis.patch.yml` (replace `web` with your profile); **DSH replaces a row's `config` wholesale, with no deep merge**, so restate every field you need:

```yaml
- id: instructions-policy
  config:
    maxBytes: 16384
    maxSourceBytes: 1048576
    locale: auto
    projectRootMarkers: ['.git']
    instructionFileCandidates: ['AGENTS.md', 'CLAUDE.md']
    localInstructionFileCandidates: ['AGENTS.local.md', 'CLAUDE.local.md']
    readmeInstructionFileCandidates: ['README.md']
    policy:
      root: default
      file: null
      global: true
      nested: true
      readme: true
```

| Field | Default | Meaning |
|---|---|---|
| `policy.root` | `default` | `default` reads the project-root candidates; `off` skips that layer; `custom` replaces it with `policy.file` |
| `policy.file` | `null` | The custom root file. The Web menu's "Custom root file" action imports an attachment reference; `/instructions root custom <path>` writes a live path instead |
| `policy.global` | `true` | Whether `~/.dsh/AGENTS.md` and `~/.agents/AGENTS.md` load (`$DSH_HOME` / `$DSH_AGENTS_HOME` override the roots; the UI shows the variable name) |
| `policy.nested` | `true` | Whether a touched subdirectory's instructions are appended |
| `policy.readme` | `true` | Whether subdirectory instructions also carry `readmeInstructionFileCandidates` (follows `nested`) |
| `locale` | `auto` | Language of `/instructions` results: `auto` follows the language chosen in DSH, then the system language; `zh` / `en` pin it; an untranslated language falls back to English |
| `maxBytes` | `65536` | Byte budget for an instruction message. The shipped renderer applies it per chain (user-global / project), so a merged frame can reach 2×; the built-in fallback applies it to the whole message. `0` disables instruction loading |
| `maxSourceBytes` | `1048576` | Per-file read cap; a larger file counts as absent |
| `projectRootMarkers` | `['.git']` | Directory entries that identify the project root while walking up |
| `instructionFileCandidates` | `['AGENTS.md', 'CLAUDE.md']` | Base candidates read in every directory |
| `localInstructionFileCandidates` | `['AGENTS.local.md', 'CLAUDE.local.md']` | Local overlays read after the base candidates |
| `readmeInstructionFileCandidates` | `['README.md']` | Candidates used by subdirectory instructions only (never the baseline) |

`maxSourceBytes`, `projectRootMarkers`, `instructionFileCandidates`, `localInstructionFileCandidates`, and `readmeInstructionFileCandidates` are advanced fields that rarely need changing. Candidate names must be plain same-directory file names; an unusable name fails at startup.

</details>

## Compatibility and known limitations

- This plugin replaces the shipped loader. A normal single-plugin install does not conflict, but do not mount the official loader in the same session: the two baseline/nested states would replace each other.
- This plugin's `changes.scope` is a displayPath, where the official loader uses a per-candidate key. After uninstalling or switching to a profile without the plugin, the official loader may re-read old messages and duplicate or misclassify them; start a new session or compact once first.
- It depends on `ctx.loader.internal` (an undocumented import seam). If upstream renames it or changes the implementation, the `apply` phase and the first pre-step self-check warn `policy inactive` and the policy falls back to the official default behaviour instead of silently corrupting the prompt.
- `engines.dsh` only blocks 1.0 (and 1.0 prereleases): 0.x minor upgrades pass. When something breaks, check the `redirecting …` log line and the `policy inactive` self-check first.

## Feedback

<details>
<summary>Expand the feedback</summary>

The plugin ships no logging of its own: it keeps zero runtime dependencies and writes no files. Diagnostics go through DSH's logger to the terminal running `dsh web` (Cordis' console logger). There is no log directory under `~/.dsh`, and the session JSONL records session events only, not logger output — so the "logs" a report needs are those terminal lines.

When filing an issue, include:

- DSH version (`dsh --version`), plugin version (the profile `package.json` or `node_modules/dsh-instructions-policy/package.json`), and the OS.
- The profile's `dsh.profile.bundles`, plus any line in `~/.dsh/profiles/web/cordis.patch.yml` (replace `web` with your profile) related to this plugin.
- Every line containing `instructions-policy` in the terminal that started `dsh web` (`redirecting …`, `policy inactive`, `compose failed`, …). If the terminal is gone, redirect and reproduce:

  ```powershell
  dsh web *> dsh.log        # PowerShell
  # dsh web > dsh.log 2>&1  # cmd / bash
  ```

- The full `/instructions show` output (including the project root and the files actually loaded).
- Minimal reproduction steps, expected result, and actual result; redact private paths and repository names first.

Bar for a report: **reproducible** (steps), **versioned** (DSH + plugin + OS), **logged** (terminal output + `/instructions show`), **differential** (expected vs actual).

</details>

## License

Released under the [Mozilla Public License 2.0](LICENSE); copyright and Exhibit A notice are in [NOTICE](NOTICE).

Copyright (c) 2026 dsh-instructions-policy contributors.
