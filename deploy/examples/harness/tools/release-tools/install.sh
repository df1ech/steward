#!/bin/bash
# Install the pinned publication tools on a Debian x86_64 workbench. Run as root, from a copy of this directory:
#   ./install.sh
# Distro packages come from apt; the rest is listed in tools.tsv and checked against its sha256 before unpacking.
# Everything lands in RELEASE_TOOLS_DIR (default /opt/release-tools), with links in /usr/local/bin.
set -euo pipefail
src=$(dirname "$(readlink -f "$0")")
dest=${RELEASE_TOOLS_DIR:-/opt/release-tools}
bin=${RELEASE_TOOLS_BIN:-/usr/local/bin}
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "only x86_64 downloads are listed" >&2; exit 1; }

DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  ca-certificates curl git jq xz-utils shellcheck shfmt reuse git-filter-repo yamllint codespell >/dev/null

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
install -d -m 755 "$dest" "$dest/bin"
while IFS=$'\t' read -r name version sha url member; do
  case "$name" in ''|'#'*) continue ;; esac
  if [ "$(cat "$dest/.$name.sha256" 2>/dev/null || true)" = "$sha" ]; then echo "ok        $name $version"; continue; fi
  mkdir "$tmp/$name"
  curl -fsSL --retry 3 --max-time 600 -o "$tmp/$name.dl" "$url"
  echo "$sha  $tmp/$name.dl" | sha256sum --check --quiet -
  case "$member" in
    -) install -m 755 "$tmp/$name.dl" "$dest/bin/$name" ;;
    '*tree*')
      tar -xf "$tmp/$name.dl" -C "$tmp/$name" --strip-components=1 --no-same-owner
      rm -rf "${dest:?}/$name"; mv "$tmp/$name" "$dest/$name" ;;
    *)
      tar -xf "$tmp/$name.dl" -C "$tmp/$name" --no-same-owner
      install -m 755 "$tmp/$name/$member" "$dest/bin/$name" ;;
  esac
  echo "$sha" >"$dest/.$name.sha256"
  echo "installed $name $version"
done <"$src/tools.tsv"

install -d -m 755 "$dest/npm"
install -m 644 "$src/package.json" "$src/package-lock.json" "$dest/npm/"
PATH=$dest/node/bin:$PATH npm ci --prefix "$dest/npm" --ignore-scripts --no-audit --no-fund --loglevel=error
for t in markdownlint-cli2 license-checker-rseidelsohn; do
  printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$dest/node/bin/node" "$(readlink -f "$dest/npm/node_modules/.bin/$t")" >"$dest/bin/$t"
  chmod 755 "$dest/bin/$t"
done
chown -R root:root "$dest"; chmod -R go-w "$dest"
for f in "$dest"/bin/*; do ln -sfn "$f" "$bin/$(basename "$f")"; done
for t in node npm npx; do ln -sfn "$dest/node/bin/$t" "$bin/$t"; done
