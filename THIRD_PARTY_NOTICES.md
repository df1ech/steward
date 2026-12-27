# Third-party software

Steward itself is under the [GNU AGPL, version 3](LICENSE). It uses the software below, each under its own licence.

## In this repository

| Component | Version | Licence | Place |
|---|---|---|---|
| [Mermaid](https://github.com/mermaid-js/mermaid) | 11.17.2 | MIT ([text](public/vendor/mermaid/LICENSE)) | `public/vendor/mermaid/` |

`docs/manual/steward-manual.pdf` contains parts of the fonts [DejaVu](https://dejavu-fonts.github.io/License.html) (Bitstream Vera
licence, changes in the public domain) and [Noto Color Emoji](https://github.com/googlefonts/noto-emoji) (SIL Open Font License 1.1).

## Installed by npm

These are not in this repository; `npm ci` downloads them with their licence texts into `node_modules`.

| Package | Version | Licence |
|---|---|---|
| `@fastify/static` | 10.1.10 | MIT |
| `@highlightjs/cdn-assets` | 11.12.0 | BSD-3-Clause |
| `@simplewebauthn/browser` | 14.0.0 | MIT |
| `@simplewebauthn/server` | 14.0.3 | MIT |
| `@xterm/addon-clipboard` | 0.2.0 | MIT |
| `@xterm/addon-fit` | 0.11.0 | MIT |
| `@xterm/xterm` | 6.0.0 | MIT |
| `better-sqlite3` | 13.0.3 | MIT |
| `dompurify` | 3.5.2 | (MPL-2.0 OR Apache-2.0) |
| `fastify` | 5.12.8 | MIT |
| `marked` | 18.0.14 | MIT |
| `smol-toml` | 1.9.1 | BSD-3-Clause |
| `web-push` | 3.6.7 | MPL-2.0 |

With everything they need themselves there are 123 packages: 96 × MIT, 9 × BSD-3-Clause, 6 × BlueOak-1.0.0, 6 × ISC, 2 × Apache-2.0, 2 × 0BSD, 1 × (MPL-2.0 OR Apache-2.0), 1 × MPL-2.0. The exact
list is in `package-lock.json`.

Whoever distributes Steward **with** `node_modules`, for example as a container image, has to include those licence texts.

## Needed, but not included

- [Claude Code](https://code.claude.com/docs) by Anthropic, under Anthropic's own terms. It is not open source and may not
  be passed on with Steward in modified form.
- Optional: [ttyd](https://github.com/tsl0922/ttyd) and [tmux](https://github.com/tmux/tmux).

Claude and Claude Code are trademarks of Anthropic. Other names belong to their owners.
