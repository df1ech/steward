# Delivery with steward-lever

## In one paragraph
Steward's own code belongs to root. A change is built and tested in a fresh copy in `/var/lib/steward/lever/` (owned
by the Steward user), then installed by the root helper `steward-lever` (`deploy/steward-lever`), which Steward may
run through sudo with no arguments or with exactly `--check` (`deploy/sudoers.steward`). The caller cannot choose a path.

## Mental model
- The helper copies the tree into a root-only folder first and checks that copy: regular files and folders only (no
  symlinks, devices, setuid), every file owned by the Steward user, at most 100 MB, `VERSION` higher than the running
  one and equal to `package.json`, `package-lock.json` byte-identical (new dependencies need root; npm never runs
  here), `node --check` on every `.js`/`.mjs`.
- Test gate: a green run of the whole suite (`node bin/run-tests.mjs`, or `npm test`) writes a stamp named after the
  hash of the tree into `/var/lib/steward/gate/`. The helper refuses, also with `--check`, a tree without a stamp, so
  run the suite after the last change, `new-version.mjs` included. A run without Playwright stamps the tree with
  "browser tests NOT RUN" and the helper says so. The stamp also names every other file that was skipped and every file
  that left a part out (`partly`). The way around it, used once: `touch /var/lib/steward/lever.nogate`.
  The stamp guards against a forgotten step, not against the Steward user, who writes it.
- Then it takes backups (app copy and database copy, the last five kept), installs the tree as root and restarts
  Steward calmly, waiting for running turns.
- Every delivery raises the version with `node bin/new-version.mjs "description"`, which also adds a CHANGELOG entry.

## Gotchas
- Two plans must not deliver at the same time: the markers `/var/lib/steward/lever*` exist during a delivery.
- A restart ends running turns unless it is calm; use `steward restart --calm`, never `systemctl restart steward`.
- `.gitignore` hides `data/`, `*.key`, `*.pem`, `*.secret` and `*.token`. `steward-lever` itself skips no names, but a
  tree that passes through git (a checkout, a patch) silently lacks such a file. `bin/test-coverage-map.mjs` fails when it
  matches a source file.

## If you change this, check that
- `deploy/steward-lever` and `deploy/sudoers.steward` still agree (the exact arguments allowed).
- A tree the helper refuses leaves the running install untouched; the backups exist before the install starts.
