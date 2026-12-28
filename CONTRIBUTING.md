# Contributing to Steward

Thanks for helping. A few rules keep the code small and safe to run.

## Before you start
- Open an issue first for anything larger than a small fix, so the design can be agreed before you write it.
- Security problems: report them privately, see [SECURITY.md](SECURITY.md), not in a public issue.
- Everyone follows the [code of conduct](CODE_OF_CONDUCT.md). Contributions fall under the
  licence of the project, the [GNU AGPL, version 3](LICENSE).

## Setting up

```bash
npm ci
npm test
```

You need Node.js 24 or newer. The tests use neither your own Steward nor your Claude login.

## Code
- Follow [docs/CODE-STYLE.md](docs/CODE-STYLE.md): plain ES modules, one responsibility per module, one error and
  logging pattern, comments that say *why* (never history, dates or version numbers: those go in `CHANGELOG.md`).
- English only: identifiers, strings, comments, commit messages. Text the user sees goes through `t()` with its
  translations in `public/js/language-*.js`.
- No new dependencies without discussion: Steward runs with a reviewed lock file, and `package-lock.json` changes
  are a separate, deliberate step.
- Nothing site-specific in code: no host names, addresses, user names, home paths or secrets. Everything about a
  site comes from `/etc/steward` (see `lib/config.js`); `bin/test-no-site-data.mjs` checks this.

## Tests
- `npm test` runs every `bin/test-*.mjs` in its own process with a throwaway data folder; it must be green.
- Every fix comes with a test that fails without it; a new `lib/` module comes with `bin/test-<name>.mjs`
  (`bin/test-coverage-map.mjs` fails otherwise). Tests import `bin/fixtures/env.mjs` first, so they never read
  `/etc/steward` or a live database, and they use no network beyond loopback (`STEWARD_TEST_INTERNET=1` adds the checks against real sites). No other
  `STEWARD_*` variable of your shell reaches a test.
- Browser tests need Playwright (`npm install --no-save playwright && npx playwright install chromium`); without it
  they are reported as skipped. `STEWARD_REQUIRE_BROWSER=1` (the staging gate sets it) makes a skip fail. Screenshots
  go to `STEWARD_SHOTS_DIR` (default: `steward-shots-<uid>` in the temporary folder), never into the source tree.
- `npm run lint` (Biome) must not report errors or add warnings; the per-file overrides in `biome.json` may only shrink
  (`bin/test-lint.mjs` checks both). Lint and the type check need Biome and `tsc` with `@types/node` on the machine;
  without them their tests are reported as not run.
- On GitHub `.github/workflows/ci.yml` runs all of this for every pull request, and also ShellCheck and a scan for secrets
  (gitleaks). A made-up secret in a test gets `// gitleaks:allow (made-up value)` on its own line. The versions of the test
  tools are pinned in `.github/tools/`.
- `steward-lever` only installs a tree on which the whole suite was green (see `docs/architecture/delivery.md`).

## Documentation
- Everything a user or an administrator needs is in [the manual](#the-manual), and only there; the README and `docs/README.md`
  link to it. How the code works is in `docs/architecture/`.
- A change in behaviour, a setting, a command or an API route also changes that text. `bin/test-doc-facts.mjs` checks links,
  settings, environment variables, defaults and Markdown hygiene. `bin/test-doc-examples.mjs` checks that the manual's work
  plan example runs through the plan parser and that `lib/agent/local-rules.md` reaches the local model prompt.
- What leaves the machine belongs in "What leaves your network" in chapter 1, what is stored in "Where everything is" in chapter 15.
- A new or updated bundled library or direct dependency belongs in `THIRD_PARTY_NOTICES.md`.

## Changes
- One topic per pull request, with a short description of what and why.
- Every delivered change raises the version: `node bin/new-version.mjs "what changed"` (writes `VERSION`,
  `package.json` and a `CHANGELOG.md` entry).

## The manual
The text is in `docs/manual/chapters/`, the images in `docs/manual/img/`. The Help in Steward and the PDF are built from them
and are in the repository too, so commit them together with the text.

- `node bin/build-manual.mjs` builds the Help (`docs/manual/help/`) and names every broken link and missing or unused image.
- `node bin/build-manual.mjs --pdf` also makes the PDF, only when its content changed: do this once, when the text is final,
  because every version of the PDF stays in the git history. It needs `weasyprint`, `python3-pil`, `python3-fonttools` and
  the DejaVu and Noto Color Emoji fonts.
- `docs/manual/manual.json` holds the version, the date and the licence on the cover.
- A new page, Settings tab or window with a **?** gets its section in `public/js/help-links.js`.

`bin/test-manual.mjs` fails when the Help or the PDF does not belong to the text.
