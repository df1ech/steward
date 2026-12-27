#!/usr/bin/env bash
# Installs, upgrades, repairs or removes Steward on one Debian or Ubuntu machine. Run it from the unpacked source tree:
#   sudo ./install.sh             asks what it needs, shows a summary, then installs
#   sudo ./install.sh --help      every option, for an unattended install too
# Running it again is safe: configuration, data and users are kept, and files changed by hand are never overwritten.
# The units, the sudoers file and the root helpers name the user `steward` and the folders below, so those are fixed.
set -Eeuo pipefail
umask 022

SRC=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)
SU=steward
SU_HOME=/home/steward
BASE=/opt/steward
APP=$BASE/app
DATA=/var/lib/steward
CONF=/etc/steward
SBIN=/usr/local/sbin
UNITS=/etc/systemd/system
STATE=$CONF/installer.state
LOG=/var/log/steward-install.log
LEVER_BACKUPS=/var/backups/steward-lever
NODE_MAJOR=24
TTYD_VERSION=1.7.7
# shellcheck disable=SC2034  # used by name, see ttyd_program
TTYD_SHA_x86_64=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55
# shellcheck disable=SC2034
TTYD_SHA_aarch64=b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165
ENROLL_MINUTES=60

ACTION=install HOST='' PORT='' LAN='' TLS='' CERT='' KEY='' EMAIL='' ADMIN='' PASSWORD_FILE=''
TERMINAL='' YES='' DRY='' PURGE='' PASSWORD='' UPGRADED='' WARNINGS=()

usage() {
  cat <<'EOF'
Usage: sudo ./install.sh [options]

Without options it asks for everything it needs. Run it again to upgrade (from a newer source tree) or to repair.

  --host NAME            name the browser uses, e.g. steward.example.lan (passkeys need a name, not an address)
  --port N               HTTPS port (default 443)
  --lan CIDR[,CIDR]      networks that may reach Steward (default: the private network of this machine)
  --tls MODE             local    own certificate authority on this machine; import its certificate on your devices
                         certbot  Let's Encrypt; the name must be public and port 80 reachable from the internet
                         files    a certificate you already have (--cert and --key)
  --cert FILE            with --tls files: the certificate with its chain (PEM)
  --key FILE             with --tls files: the private key (PEM)
  --email ADDRESS        with --tls certbot: address for expiry notices
  --admin NAME           first admin (default admin)
  --password-file FILE   file with the password of the first admin (at least 8 characters)
  --no-terminal          leave out the terminal tab (tmux and ttyd)
  -y, --yes              ask nothing; a missing required option is an error
  --dry-run              check this machine and show the plan, change nothing
  --uninstall            remove the program; keeps configuration, data and the user
  --purge                with --uninstall: also remove configuration, data, chats and the user
  -h, --help             this help

Unattended example:
  sudo ./install.sh --yes --host steward.example.lan --tls local --admin alice --password-file ~/steward-password
EOF
}

# ---------- output ----------
if [ -t 1 ]; then B=$'\e[1m' G=$'\e[32m' Y=$'\e[33m' R=$'\e[31m' N=$'\e[0m'; else B='' G='' Y='' R='' N=''; fi
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
good() { printf '  %sok%s  %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s   %s\n' "$Y" "$N" "$*" >&2; WARNINGS+=("$*"); }
die() { printf '\n%sinstall: %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
# Runs a command with its output in the log; on failure the end of that output is shown.
logged() {
  local from
  from=$(($(wc -l < "$LOG") + 1))
  printf '\n$ %s\n' "$*" >> "$LOG"
  "$@" >> "$LOG" 2>&1 < /dev/null && return 0
  tail -n "+$from" "$LOG" | tail -n 25 | sed 's/^/      /' >&2
  return 1
}
on_error() {
  [ "$BASH_SUBSHELL" = 0 ] || return 0
  printf '\n%sinstall: stopped at line %s. Log: %s. After fixing the cause, run the installer again.%s\n' "$R" "$1" "$LOG" "$N" >&2
}

# ---------- validation ----------
valid_host() {
  [ "${#1}" -le 253 ] && [[ $1 =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] && [[ ! $1 =~ ^[0-9.]+$ ]]
}
valid_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }
valid_admin() { [[ $1 =~ ^[a-z0-9][a-z0-9._-]{0,31}$ ]]; }
valid_email() { [[ $1 =~ ^[^[:space:]@\"]+@[^[:space:]@\"]+\.[^[:space:]@\"]+$ ]]; }
valid_cidr() {
  local o
  [[ $1 =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})/([0-9]{1,2})$ ]] || return 1
  for o in "${BASH_REMATCH[@]:1:4}"; do [ "$((10#$o))" -le 255 ] || return 1; done
  [ "$((10#${BASH_REMATCH[5]}))" -ge 1 ] && [ "$((10#${BASH_REMATCH[5]}))" -le 32 ]
}
valid_lan() {
  local c list
  IFS=, read -ra list <<< "$1"
  [ "${#list[@]}" -gt 0 ] || return 1
  for c in "${list[@]}"; do valid_cidr "$c" || return 1; done
}
private_address() { [[ $1 =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.) ]]; }
older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }  # $1 older than $2
toml_list() { local IFS=, x out=''; for x in $1; do out+="${out:+, }\"$x\""; done; printf '[%s]' "$out"; }

# ---------- options ----------
parse_args() {
  local v
  while [ $# -gt 0 ]; do
    case $1 in
      --host|--port|--lan|--tls|--cert|--key|--email|--admin|--password-file)
        [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"
        v=${1#--}; v=${v//-/_}; printf -v "${v^^}" '%s' "$2"; shift ;;
      --no-terminal) TERMINAL=no ;;
      -y|--yes) YES=1 ;;
      --dry-run) DRY=1 ;;
      --uninstall) ACTION=uninstall ;;
      --purge) PURGE=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
    shift
  done
  HOST=${HOST,,}
  [ -z "$HOST" ] || valid_host "$HOST" || die "--host needs a full name such as steward.example.lan, not '$HOST'"
  [ -z "$PORT" ] || valid_port "$PORT" || die "--port needs a number from 1 to 65535"
  [ -z "$LAN" ] || valid_lan "$LAN" || die "--lan needs networks such as 192.0.2.0/24, separated by commas"
  [ -z "$ADMIN" ] || valid_admin "$ADMIN" || die "--admin: use a-z, 0-9, dot, dash or underscore (at most 32)"
  [ -z "$EMAIL" ] || valid_email "$EMAIL" || die "--email is not an e-mail address"
  case $TLS in ''|local|certbot|files) ;; *) die "--tls is local, certbot or files" ;; esac
  [ -z "$CERT$KEY" ] || [ "${TLS:=files}" = files ] || die "--cert and --key belong to --tls files"
  [ -z "$PURGE" ] || [ "$ACTION" = uninstall ] || die "--purge only works with --uninstall"
}

# ---------- state: what this installer wrote (KEY=value, and "file <sha256> <path>") ----------
state_get() { [ ! -f "$STATE" ] || sed -n "s/^$1=//p" "$STATE" | tail -n 1; }
state_sum() { [ ! -f "$STATE" ] || awk -v p="$1" '$1 == "file" && $3 == p { s = $2 } END { print s }' "$STATE"; }
state_write() { # $1 = grep pattern of the lines to replace, $2 = new line
  { [ ! -f "$STATE" ] || grep -v -- "$1" "$STATE" || true; printf '%s\n' "$2"; } > "$STATE.new"
  chmod 0600 "$STATE.new"; mv -f "$STATE.new" "$STATE"
}
state_set() { state_write "^$1=" "$1=$2"; }
sum_of() { sha256sum < "$1" | cut -d' ' -f1; }
# Installs a file that belongs to the installer. One that was changed by hand stays; the new one is put next to it.
managed() { # $1 source, $2 destination, $3 mode
  local new; new=$(sum_of "$1")
  if [ -e "$2" ] && [ "$(sum_of "$2")" != "$new" ] && [ "$(sum_of "$2")" != "$(state_sum "$2")" ]; then
    install -o root -g root -m "$3" "$1" "$2.steward-new"
    warn "$2 was changed by hand and is kept; the new one is $2.steward-new"
    return 0
  fi
  install -o root -g root -m "$3" "$1" "$2"
  state_write "^file [0-9a-f]* $2\$" "file $new $2"
}

# ---------- checks ----------
preflight() {
  local id version_id free ram
  [ "$(id -u)" = 0 ] || [ -n "$DRY" ] || die "run this as root: sudo ./install.sh"
  [ -d /run/systemd/system ] || die "this machine does not run systemd"
  # shellcheck source=/dev/null
  read -r id version_id < <(. /etc/os-release; echo "${ID:-unknown} ${VERSION_ID:-0}")
  case $id in
    debian) older "$version_id" 12 && die "Debian 12 or newer is needed (this is $version_id)" ;;
    ubuntu) older "$version_id" 22.04 && die "Ubuntu 22.04 or newer is needed (this is $version_id)" ;;
    *) die "only Debian and Ubuntu are supported (this is $id); README.md has the steps for a manual install" ;;
  esac
  case $(uname -m) in x86_64|aarch64) ;; *) die "no builds for $(uname -m): x86_64 or aarch64 is needed" ;; esac
  for f in VERSION server.js package-lock.json deploy/steward.service deploy/steward-cert; do
    [ -f "$SRC/$f" ] || die "$SRC is not a complete source tree ($f is missing)"
  done
  case $SRC/ in "$APP"/*) die "run the installer from a separate source tree, not from $APP" ;; esac
  free=$(df -Pm /opt | awk 'NR == 2 { print $4 }'); [ "$free" -ge 1500 ] || die "1.5 GB free space is needed in /opt (now $free MB)"
  ram=$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo); [ "$ram" -ge 1800 ] || warn "only $ram MB memory; 2 GB or more is advised"
  if getent passwd "$SU" > /dev/null; then
    [ "$(getent passwd "$SU" | cut -d: -f6)" = "$SU_HOME" ] || die "user $SU exists with another home folder than $SU_HOME"
    [ "$(id -u "$SU")" != 0 ] || die "user $SU is root; Steward never runs as root"
  fi
  if [ -e "$APP" ] && [ "$(id -u)" = 0 ] && [ ! -f "$STATE" ]; then
    die "$APP was not installed by this installer; it does not touch a manual install (README.md, or steward-lever)"
  fi
  good "$id $version_id, $(uname -m), $ram MB memory, $free MB free"
}
port_free() {
  local used
  ! systemctl is-active -q steward || return 0
  used=$(ss -Hltn "sport = :$PORT" 2>/dev/null) || return 0
  [ -z "$used" ] || die "port $PORT is in use by another program; choose one with --port"
}

# ---------- questions ----------
ask() { # $1 variable, $2 question, $3 default, $4 validator, $5 what is wrong
  local a
  [ -z "${!1}" ] || return 0
  if [ -n "$YES" ]; then
    [ -n "$3" ] || die "--${1,,} is required with --yes"
    printf -v "$1" '%s' "$3"; return 0
  fi
  while :; do
    read -rp "  $2${3:+ [$3]}: " a || die "no input"
    a=${a:-$3}
    if "$4" "$a"; then printf -v "$1" '%s' "$a"; return 0; fi
    echo "  $5"
  done
}
confirm() { local a; [ -z "$YES" ] || return 0; read -rp "  $1 [y/N]: " a || a=; [[ ${a,,} == y || ${a,,} == yes ]]; }
main_address() { { ip -4 route get 192.0.2.1 2>/dev/null || true; } | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1; }
# The network of the main address, only when it is private: on a rented server that network is full of strangers.
default_lan() {
  local a dev
  a=$(main_address); private_address "${a:-x}" || return 0
  dev=$(ip -4 route get 192.0.2.1 | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n 1)
  ip -4 route show dev "$dev" scope link | awk '$1 ~ /\// { print $1; exit }'
}
is_tls_mode() { [[ $1 =~ ^(local|certbot|files)$ ]]; }
is_file() { [ -f "$1" ]; }
# A setting of the configuration that is there: from Steward itself, else from the file as this installer writes it.
present() { # $1 = key, $2 = the same key as a line in steward.toml
  local v=''
  [ -f "$CONF/steward.toml" ] || return 0
  if [ -x "$SBIN/steward" ] && [ -f "$APP/server.js" ]; then v=$("$SBIN/steward" config show 2>/dev/null | sed -n "s/^$1 = \(.*\)  \[.*\]\$/\1/p") || v=''; fi
  [ -n "$v" ] || v=$(sed -n "s/^$2 = //p" "$CONF/steward.toml" | head -n 1)
  tr -d '[]" ' <<< "$v"
}
# A finished install keeps its configuration, so an option that says something else is refused, not ignored.
keep_settings() {
  local row var key line now
  [ -n "$(state_get DONE)" ] || return 0
  for row in 'HOST auth.rp_id rp_id' 'PORT server.port port' 'LAN network.lan_cidrs lan_cidrs'; do
    read -r var key line <<< "$row"
    now=$(present "$key" "$line")
    [ -n "$now" ] || continue
    [ -z "${!var}" ] || [ "${!var}" = "$now" ] || die "--${var,,} is now $now; change it in $CONF/steward.toml and run: steward restart"
    printf -v "$var" '%s' "$now"
  done
}
questions() {
  local name
  name=$(hostname -f 2>/dev/null || true); name=${name,,}; valid_host "$name" || name=
  keep_settings
  [ -n "$LAN" ] || command -v ip > /dev/null || warn "the package iproute2 is missing, so the network of this machine is not known; name it yourself"
  [ -n "$YES" ] || step "Questions (Enter takes the value between brackets)"
  ask HOST "Name the browser will use" "$name" valid_host "A full name such as steward.example.lan, no address."
  ask PORT "HTTPS port" 443 valid_port "A number from 1 to 65535."
  ask LAN "Networks that may reach Steward, separated by commas" "$(default_lan)" valid_lan "Networks such as 192.0.2.0/24."
  if [ -z "$TLS" ] && [ ! -f "$CONF/tls/fullchain.pem" ]; then
    [ -n "$YES" ] || printf '%s\n' '  Certificate: local   = own authority, import one certificate on your devices' \
      "               certbot = Let's Encrypt, needs a public name and port 80 open" '               files   = you already have a certificate'
    ask TLS "Certificate" local is_tls_mode "local, certbot or files."
  fi
  case $TLS in
    files) ask CERT "Certificate file with chain" '' is_file "That file does not exist."
           ask KEY "Private key file" '' is_file "That file does not exist."
           is_file "$CERT" && is_file "$KEY" || die "the file of --cert or --key does not exist" ;;
    certbot) ask EMAIL "E-mail address for Let's Encrypt" '' valid_email "That is not an e-mail address." ;;
  esac
  [ -z "$PASSWORD_FILE" ] || is_file "$PASSWORD_FILE" || die "$PASSWORD_FILE does not exist"
  if [ -z "$(state_get DONE)" ]; then
    ask ADMIN "Name of the first admin" admin valid_admin "a-z, 0-9, dot, dash or underscore."
    ask_password
  fi
  [ -n "$TERMINAL" ] || TERMINAL=$(state_get TERMINAL)
  TERMINAL=${TERMINAL:-yes}
}
ask_password() {
  local again
  if [ -n "$PASSWORD_FILE" ]; then
    IFS= read -r PASSWORD < "$PASSWORD_FILE" || true
    [ "${#PASSWORD}" -ge 8 ] || die "the password in $PASSWORD_FILE is shorter than 8 characters"
    return 0
  fi
  [ -z "$YES$DRY" ] || return 0
  while :; do
    read -rsp "  Password for $ADMIN (at least 8 characters): " PASSWORD; echo
    [ "${#PASSWORD}" -ge 8 ] || { echo "  Too short."; continue; }
    read -rsp "  Once more: " again; echo
    [ "$PASSWORD" = "$again" ] && return 0
    echo "  The two differ."
  done
}
url() { if [ "$PORT" = 443 ]; then echo "https://$HOST"; else echo "https://$HOST:$PORT"; fi; }
installed_version() { cat "$APP/VERSION" 2>/dev/null || true; }
summary() {
  local old new; old=$(installed_version); new=$(cat "$SRC/VERSION")
  if [ -n "$old" ] && older "$new" "$old"; then die "version $old is installed; this source tree is older ($new)"; fi
  step "Plan"
  if [ -z "$old" ]; then echo "  Install Steward $new"; elif [ "$old" = "$new" ]; then echo "  Check and repair Steward $old"; else echo "  Upgrade Steward $old to $new"; fi
  printf '  %-13s %s\n' Address "$(url)" 'Reachable by' "$LAN (and this machine)" Certificate "${TLS:-keep the present one}" \
    Admin "${ADMIN:-keep the present users}" 'Terminal tab' "$TERMINAL" Folders "$APP, $CONF, $DATA, $SU_HOME"
  echo "  Also: Debian packages, Node.js $NODE_MAJOR if missing, Claude Code for user $SU, systemd units, limited sudo rules"
}

# ---------- steps ----------
packages() {
  local want=(ca-certificates curl tar xz-utils openssl sudo git iproute2 procps openssh-client) p missing=()
  step "Packages"
  [ "$TERMINAL" = no ] || want+=(tmux)
  [ "$TLS" != certbot ] || want+=(certbot)
  for p in "${want[@]}"; do dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'ok installed' || missing+=("$p"); done
  if [ "${#missing[@]}" -gt 0 ]; then
    logged apt-get update || die "apt-get update failed"
    logged env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}" || die "installing packages failed"
  fi
  good "${want[*]}"
}
fetch() { logged curl -fsSL --proto '=https' --retry 3 --connect-timeout 15 -o "$2" "$1" || die "download failed: $1"; }
os_user() {
  step "User $SU"
  getent passwd "$SU" > /dev/null || logged useradd --system --user-group --create-home --home-dir "$SU_HOME" --shell /bin/bash "$SU"
  install -d -o "$SU" -g "$SU" -m 0700 "$DATA"
  good "unprivileged user, home $SU_HOME"
}
node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge "$NODE_MAJOR" ]; }
# Node.js: the one of an earlier run, else a new enough one of the system, else the official build under /opt/steward.
node_js() {
  local arch name sum tmp
  step "Node.js"
  NODE=$([ ! -f "$CONF/env" ] || sed -n 's/^STEWARD_NODE=//p' "$CONF/env" | tail -n 1)
  if ! node_ok "${NODE:-/none}"; then
    NODE=$(readlink -f "$(command -v node || echo /none)")
    case $NODE in /usr/*) node_ok "$NODE" && [ -x "$(dirname "$NODE")/npm" ] || NODE='' ;; *) NODE='' ;; esac
  fi
  if [ -z "$NODE" ]; then
    case $(uname -m) in x86_64) arch=x64 ;; *) arch=arm64 ;; esac
    tmp=$(mktemp -d)
    fetch "https://nodejs.org/dist/latest-v$NODE_MAJOR.x/SHASUMS256.txt" "$tmp/sums"
    read -r sum name < <(grep -E "  node-v[0-9.]+-linux-$arch\.tar\.xz$" "$tmp/sums") || die "no Node.js build for $arch found"
    fetch "https://nodejs.org/dist/latest-v$NODE_MAJOR.x/$name" "$tmp/$name"
    echo "$sum  $tmp/$name" | sha256sum -c --quiet || die "checksum of $name is wrong"
    install -d -m 0755 "$BASE"
    tar -C "$BASE" --no-same-owner -xJf "$tmp/$name"
    ln -sfnT "${name%.tar.xz}" "$BASE/node"
    rm -rf "$tmp"
    NODE=$BASE/node/bin/node
  fi
  node_ok "$NODE" || die "$NODE does not work"
  good "$("$NODE" --version) ($NODE)"
}
# The source tree without the files that were given as options: everybody may read the program folder, so a password or a
# private key that lies next to install.sh must not end up there.
copy_source() { # $1 = folder of the new tree
  local f skip=()
  for f in "$PASSWORD_FILE" "$CERT" "$KEY"; do
    [ -n "$f" ] || continue
    f=$(readlink -f "$f")
    case $f in "$SRC"/*) skip+=("--exclude=./${f#"$SRC"/}") ;; esac
  done
  tar -C "$SRC" --anchored --no-wildcards --exclude=./node_modules --exclude=./.git --exclude=./data "${skip[@]}" -cf - . | tar -C "$1" --no-same-owner -xf -
}
build_tree() { # $1 = folder of the new tree
  local bin; bin=$(dirname "$NODE")
  rm -rf "$1"; install -d -m 0755 "$1"
  copy_source "$1"
  chown -R root:root "$1"; chmod -R u=rwX,go=rX "$1"
  # Install scripts of packages stay off: better-sqlite3 brings its native module ready-made.
  (cd "$1" && export PATH="$bin:$PATH" && logged "$bin/npm" ci --omit=dev --ignore-scripts --no-audit --no-fund) || die "npm ci failed"
  native_ok "$1" || die "the SQLite module does not load on this machine (see $LOG)"
}
native_ok() { (cd "$1" && "$NODE" -e 'new (require("better-sqlite3"))(":memory:").prepare("select 1").get()' >> "$LOG" 2>&1); }
app_code() {
  local old new; old=$(installed_version); new=$(cat "$SRC/VERSION")
  step "Program"
  if [ "$old" = "$new" ] && [ -f "$APP/server.js" ] && native_ok "$APP"; then good "version $old is already there"; return 0; fi
  build_tree "$APP.new"
  if [ -n "$old" ]; then
    systemctl stop steward || true
    # As the Steward user: root must not follow a link in a folder that user can write to.
    runuser -u "$SU" -- sh -c 'umask 077; rm -rf "$1" && mkdir "$1" && for f in "$2" "$2-wal" "$2-shm"; do [ ! -e "$f" ] || cp -- "$f" "$1/"; done' sh "$DATA/before-upgrade" "$DATA/steward.db"
    rm -rf "$APP.previous"; mv -T "$APP" "$APP.previous"; UPGRADED=$old
  fi
  rm -rf "$APP"; mv -T "$APP.new" "$APP"
  good "version $new in $APP (owned by root)"
}
claude_code() {
  local tmp bin=$SU_HOME/.local/bin/claude
  step "Claude Code"
  if ! runuser -u "$SU" -- test -x "$bin"; then
    tmp=$(mktemp); fetch https://claude.ai/install.sh "$tmp"; chmod 0644 "$tmp"
    logged as_steward bash "$tmp" || die "installing Claude Code failed"
    rm -f "$tmp"
  fi
  good "$(as_steward "$bin" --version)"
}
as_steward() { (cd "$SU_HOME" && exec runuser -u "$SU" -- env -i HOME="$SU_HOME" USER="$SU" LOGNAME="$SU" SHELL=/bin/bash TERM="${TERM:-dumb}" LANG=C.UTF-8 PATH="$SU_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "$@"); }
write_config() {
  local units='"steward"' addr tmp
  step "Configuration"
  install -d -o root -g "$SU" -m 0750 "$CONF"
  [ -f "$STATE" ] || install -m 0600 /dev/null "$STATE"
  # A file of an earlier run that did not finish is written again, unless it was edited since.
  if [ -f "$CONF/steward.toml" ] && { [ -n "$(state_get DONE)" ] || [ "$(sum_of "$CONF/steward.toml")" != "$(state_get CONFIG_SUM)" ]; }; then good "kept $CONF/steward.toml"
  else
    [ "$TERMINAL" = no ] || units+=', "claude-ttyd", "claude-tmux"'
    [ "$TLS" != certbot ] || units+=', "certbot.timer"'
    addr=$(main_address)
    tmp=$(mktemp)
    cat > "$tmp" <<EOF
# Steward settings, written by install.sh. Every key, with explanation: $APP/deploy/config/steward.example.toml
# After a change: sudo steward config check && sudo steward restart
schema = 1

[server]
port = $PORT
public_url = "$(url)"
tls.cert_dir = "$CONF/tls"
status_services = [$units]

[auth]
rp_id = "$HOST"
origin = "$(url)"
first_admin = "${ADMIN:-admin}"

[self]
addresses = $(toml_list "$addr")
hostnames = $(toml_list "$(hostname -s | tr '[:upper:]' '[:lower:]')")

[network]
lan_cidrs = $(toml_list "$LAN")
EOF
    install -m 0640 "$tmp" "$CONF/steward.toml"; rm -f "$tmp"
    state_set CONFIG_SUM "$(sum_of "$CONF/steward.toml")"
    good "created $CONF/steward.toml"
  fi
  if [ ! -f "$CONF/targets.toml" ]; then
    cat > "$CONF/targets.toml" <<EOF
# The machines Claude may work on over SSH; empty = only this machine.
# Examples of every kind: $APP/deploy/config/targets.example.toml
EOF
  fi
  logged sh "$SRC/deploy/install-config.sh" --dir "$CONF" --user "$SU"
  chown root:"$SU" "$CONF/steward.toml" "$CONF/targets.toml"; chmod 0640 "$CONF/steward.toml" "$CONF/targets.toml"
  if ! grep -qsxF "STEWARD_NODE=$NODE" "$CONF/env"; then
    { grep -v '^STEWARD_NODE=' "$CONF/env" 2>/dev/null || true; echo "STEWARD_NODE=$NODE"; } > "$CONF/env.new"
    chown root:"$SU" "$CONF/env.new"; chmod 0640 "$CONF/env.new"; mv -f "$CONF/env.new" "$CONF/env"
  fi
}
system_files() {
  local f tmp
  step "Service files"
  install -d -m 0755 "$SBIN" /usr/local/bin "$UNITS/steward.service.d"
  managed "$SRC/deploy/steward-cli" "$SBIN/steward" 0755
  for f in steward-start-watcher steward-lever steward-cert helpers/steward-fallback helpers/steward-change-log; do
    managed "$SRC/deploy/$f" "$SBIN/$(basename "$f")" 0755
  done
  managed "$SRC/deploy/steward.service" "$UNITS/steward.service" 0644
  # The certificate is a copy that the Steward group may read, so the unit needs no extra group.
  tmp=$(mktemp); printf '[Service]\nSupplementaryGroups=\n' > "$tmp"
  managed "$tmp" "$UNITS/steward.service.d/10-installer.conf" 0644; rm -f "$tmp"
  managed "$SRC/deploy/steward-cert.service" "$UNITS/steward-cert.service" 0644
  managed "$SRC/deploy/steward-cert.timer" "$UNITS/steward-cert.timer" 0644
  visudo -cqf "$SRC/deploy/sudoers.steward" || die "deploy/sudoers.steward is not valid"
  managed "$SRC/deploy/sudoers.steward" /etc/sudoers.d/steward 0440
  good "units, root helpers and sudo rules"
  if [ "$TERMINAL" != no ]; then
    ttyd_program
    managed "$SRC/deploy/claude-tmux-start" "$SBIN/claude-tmux-start" 0755
    managed "$SRC/deploy/claude-terminal" "$SBIN/claude-terminal" 0755
    managed "$SRC/deploy/claude-tmux.service" "$UNITS/claude-tmux.service" 0644
    managed "$SRC/deploy/claude-ttyd.service" "$UNITS/claude-ttyd.service" 0644
    good "terminal tab"
  fi
  systemctl daemon-reload
}
ttyd_program() {
  local arch sum tmp
  [ ! -x /usr/local/bin/ttyd ] || return 0
  arch=$(uname -m); sum=TTYD_SHA_$arch; tmp=$(mktemp)
  fetch "https://github.com/tsl0922/ttyd/releases/download/$TTYD_VERSION/ttyd.$arch" "$tmp"
  echo "${!sum}  $tmp" | sha256sum -c --quiet || die "checksum of ttyd is wrong"
  managed "$tmp" /usr/local/bin/ttyd 0755; rm -f "$tmp"
}
certificate() {
  step "Certificate"
  case $TLS in
    '') "$SBIN/steward-cert" check "$HOST" || die "the present certificate does not fit $HOST; choose a new one with --tls" ;;
    local) "$SBIN/steward-cert" local "$HOST" ;;
    files) "$SBIN/steward-cert" install "$HOST" "$CERT" "$KEY" ;;
    certbot)
      install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
      cat > /etc/letsencrypt/renewal-hooks/deploy/steward <<EOF
#!/bin/sh
# Written by the Steward installer: gives Steward a renewed certificate.
[ "\$(basename "\$RENEWED_LINEAGE")" = "$HOST" ] || exit 0
exec $SBIN/steward-cert install "$HOST" "\$RENEWED_LINEAGE/fullchain.pem" "\$RENEWED_LINEAGE/privkey.pem"
EOF
      chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/steward
      logged certbot certonly --standalone --non-interactive --agree-tos --keep-until-expiring --cert-name "$HOST" -d "$HOST" -m "$EMAIL" \
        || die "Let's Encrypt gave no certificate: is $HOST public and port 80 reachable? Otherwise use --tls local"
      "$SBIN/steward-cert" install "$HOST" "/etc/letsencrypt/live/$HOST/fullchain.pem" "/etc/letsencrypt/live/$HOST/privkey.pem" ;;
  esac
}
first_admin() {
  [ -n "$ADMIN" ] || return 0
  if "$SBIN/steward" user list 2>/dev/null | awk '{ print $1 }' | grep -qxF -- "$ADMIN"; then return 0; fi
  step "First admin"
  if [ -z "$PASSWORD" ]; then warn "no password given; create the admin with: sudo steward user add $ADMIN --admin"; return 0; fi
  printf '%s' "$PASSWORD" | "$SBIN/steward" user add "$ADMIN" --admin >> "$LOG" 2>&1 || die "creating $ADMIN failed (see $LOG)"
  PASSWORD='' ADMIN_NEW=1
  good "$ADMIN"
}
healthy() {
  local i v; v=$(cat "$APP/VERSION")
  for ((i = 0; i < 30; i++)); do
    ! systemctl is-failed -q steward || return 1
    curl -ks --max-time 3 --resolve "$HOST:$PORT:127.0.0.1" "https://$HOST:$PORT/healthz" 2>/dev/null | grep -qF "\"version\":\"$v\"" && return 0
    sleep 1
  done
  return 1
}
# A version that kept crashing used up the start limit of the unit, and that would stop a good one as well.
restart_service() { systemctl reset-failed steward 2>/dev/null || true; logged systemctl restart steward || true; }
start_service() {
  step "Start"
  "$SBIN/steward" config check >> "$LOG" 2>&1 || { "$SBIN/steward" config check >&2 || true; die "the configuration is not right (see above)"; }
  [ ! -f "$CONF/tls/ca/ca.pem" ] || logged systemctl enable --now steward-cert.timer
  [ "$TERMINAL" = no ] || logged systemctl enable --now claude-tmux claude-ttyd || warn "the terminal tab does not start: journalctl -u claude-ttyd"
  logged systemctl enable steward
  restart_service
  if healthy; then good "Steward $(cat "$APP/VERSION") answers on port $PORT"; WAS=$UPGRADED; UPGRADED=''; state_set DONE 1; return 0; fi
  journalctl -u steward -n 20 --no-pager -o cat >&2 || true
  die "Steward does not answer; the last log lines are above (journalctl -u steward)"
}
# Whatever stops an upgrade after the swap (a failed step, Ctrl-C), the version from before comes back with its database.
roll_back() {
  local old=$UPGRADED
  [ -n "$old" ] || return 0
  trap - EXIT ERR; set +e; UPGRADED=''
  systemctl stop steward
  rm -rf "$APP.failed"; mv -T "$APP" "$APP.failed"; mv -T "$APP.previous" "$APP"
  runuser -u "$SU" -- sh -c 'rm -f -- "$2" "$2-wal" "$2-shm" && cp -- "$1"/* "$3/"' sh "$DATA/before-upgrade" "$DATA/steward.db" "$DATA"
  restart_service
  if healthy; then printf '%sinstall: version %s is back and running; the new one is in %s%s\n' "$Y" "$old" "$APP.failed" "$N" >&2
  else printf '%sinstall: version %s was put back but does not answer: journalctl -u steward%s\n' "$R" "$old" "$N" >&2; fi
}
sign_in() {
  local bin=$SU_HOME/.local/bin/claude
  if as_steward "$bin" auth status > /dev/null 2>&1; then return 0; fi
  SIGN_IN=1
  [ -z "$YES" ] && [ -t 0 ] || return 0
  step "Sign in to Claude"
  confirm "Sign in with your Anthropic account now (opens a link)?" || return 0
  if as_steward "$bin" auth login; then SIGN_IN=''; else warn "signing in did not work"; fi
}
finish() {
  local n=1 addr; addr=$(main_address)
  if [ -n "$ADMIN_NEW" ]; then "$SBIN/steward" user passkey-enroll "$ADMIN" "$ENROLL_MINUTES" >> "$LOG" 2>&1 || true; fi
  step "Done: Steward $(cat "$APP/VERSION") runs at $(url)"
  if [ "${#WARNINGS[@]}" -gt 0 ]; then echo "  Look at these first:"; printf '   - %s\n' "${WARNINGS[@]}"; fi
  [ -z "$WAS" ] || echo "  Upgraded from $WAS; that version is still in $APP.previous."
  [ -n "$ADMIN_NEW$SIGN_IN" ] || return 0
  echo "  Still to do:"
  if ! getent ahostsv4 "$HOST" | awk '{ print $1 }' | grep -qxF -- "$addr"; then
    echo "  $((n++)). Let your DNS (or the hosts file of your devices) point $HOST to $addr."
  fi
  if [ "$TLS" = local ]; then
    echo "  $((n++)). Import this certificate as a trusted authority on every device that will use Steward:"
    echo "       $CONF/tls/ca/ca.pem   (valid for $HOST only; show it with: sudo cat $CONF/tls/ca/ca.pem)"
  fi
  if [ -n "$SIGN_IN" ]; then
    echo "  $((n++)). Sign in to Claude as the user $SU:"
    echo "       sudo -iu $SU $SU_HOME/.local/bin/claude auth login"
  fi
  if [ -n "$ADMIN_NEW" ]; then
    echo "  $((n++)). Open $(url), log in as $ADMIN and register a passkey. That is possible for $ENROLL_MINUTES minutes; later:"
    echo "       sudo steward user passkey-enroll $ADMIN"
  fi
  if command -v ufw > /dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then echo "  $((n++)). The firewall ufw is on: allow port $PORT from $LAN."; fi
  echo "  Settings: $CONF/steward.toml. Machines Claude may work on: $CONF/targets.toml. Management: sudo steward"
}

uninstall() {
  local f
  [ -f "$STATE" ] && { [ -e "$APP" ] || [ -n "$PURGE" ]; } || die "nothing here that this installer installed"
  step "Remove Steward $(installed_version)"
  if [ -n "$PURGE" ]; then echo "  Also removed: $CONF, $DATA, $LEVER_BACKUPS and $SU_HOME, with all chats, users and the Claude sign-in. There is no way back."
  else echo "  Kept: $CONF, $DATA and $SU_HOME."; fi
  [ -z "$DRY" ] || { echo "  Dry run: nothing was changed."; return 0; }
  confirm "Go on?" || die "nothing was changed"
  for f in steward-cert.timer claude-ttyd claude-tmux steward; do systemctl disable --now "$f" >> "$LOG" 2>&1 || true; done
  while read -r f; do rm -f -- "$f" "$f.steward-new"; done < <(awk '$1 == "file" { print $3 }' "$STATE")
  rmdir "$UNITS/steward.service.d" 2>/dev/null || true
  rm -f /etc/letsencrypt/renewal-hooks/deploy/steward
  systemctl daemon-reload
  # app.vorige and the backups below are of the delivery helper (steward-lever).
  rm -rf "$APP" "$APP.new" "$APP.previous" "$APP.failed" "$APP.vorige" "$BASE/node" "$BASE"/node-v*-linux-*
  rmdir "$BASE" 2>/dev/null || true
  if [ -n "$PURGE" ]; then
    pkill -KILL -u "$SU" || true
    rm -rf "$CONF" "$DATA" "$LEVER_BACKUPS"
    userdel -r "$SU" >> "$LOG" 2>&1 || warn "user $SU was not removed completely (see $LOG)"
  else
    state_write '^file ' "REMOVED=$(date +%F)"
  fi
  good "removed; Debian packages were left in place"
}

main() {
  parse_args "$@"
  [ -n "$YES$DRY" ] || [ -t 0 ] || die "no terminal to ask questions on: use --yes with the options of --help"
  [ -z "$DRY" ] || YES=1
  if [ "$ACTION" = uninstall ]; then
    [ "$(id -u)" = 0 ] || die "run this as root: sudo ./install.sh --uninstall"
    [ -n "$DRY" ] || { touch "$LOG"; chmod 0600 "$LOG"; }
    uninstall; return 0
  fi
  step "Check this machine"
  preflight
  questions
  port_free
  summary
  [ -z "$DRY" ] || { printf '\n  Dry run: nothing was changed.\n'; return 0; }
  confirm "Go on?" || die "nothing was changed"
  touch "$LOG"; chmod 0600 "$LOG"
  trap 'on_error $LINENO' ERR
  trap roll_back EXIT
  packages
  os_user
  node_js
  write_config
  app_code
  claude_code
  system_files
  certificate
  state_set TERMINAL "$TERMINAL"
  first_admin
  start_service
  sign_in
  finish
}
SIGN_IN='' NODE='' WAS='' ADMIN_NEW=''
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
