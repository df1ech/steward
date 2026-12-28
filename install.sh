#!/usr/bin/env bash
# Installs, upgrades, repairs or removes Steward on one Linux machine with systemd. Run it from the unpacked source tree:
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
PLAIN_PORT=8420   # default port of http://localhost (--tls none)
OS_RELEASE=/etc/os-release

ACTION=install HOST='' PORT='' LAN='' TLS='' CERT='' KEY='' EMAIL='' ADMIN='' PASSWORD_FILE=''
TERMINAL='' EPEL='' YES='' DRY='' PURGE='' PASSWORD='' UPGRADED='' WARNINGS=()
FAMILY='' OS_ID='' OS_VERSION=''

usage() {
  cat <<'EOF'
Usage: sudo ./install.sh [options]

Without options it asks for everything it needs. Run it again to upgrade (from a newer source tree) or to repair.

  --tls MODE             where you will use Steward (default local):
                         none     only on this computer, without a certificate: http://localhost (no --host, no --lan)
                         local    also on other devices: a self-signed certificate, made here; import one file per device
                         certbot  under a public name: Let's Encrypt; port 80 must be reachable from the internet
                         files    with a certificate you already have (--cert and --key)
  --host NAME            name the browser uses, e.g. steward.example.lan (passkeys need a name, not an address);
                         a name that ends in .localhost, e.g. steward.localhost, works on this computer only
  --port N               port (default 443; 8420 with --tls none)
  --lan CIDR[,CIDR]      networks that may reach Steward (default: the private network of this machine)
  --cert FILE            with --tls files: the certificate with its chain (PEM)
  --key FILE             with --tls files: the private key (PEM)
  --email ADDRESS        with --tls certbot: address for expiry notices
  --admin NAME           first admin (default admin)
  --password-file FILE   file with the password of the first admin (at least 8 characters)
  --no-terminal          leave out the terminal tab (tmux and ttyd)
  --epel                 RHEL, Rocky, AlmaLinux with --tls certbot: allow the EPEL repository, which has certbot
  -y, --yes              ask nothing; a missing required option is an error
  --dry-run              check this machine and show the plan, change nothing
  --uninstall            remove the program; keeps configuration, data and the user
  --purge                with --uninstall: also remove configuration, data, chats and the user
  -h, --help             this help

Unattended examples:
  sudo ./install.sh --yes --tls none --admin alice --password-file ~/steward-password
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

# Nothing but this computer can use Steward: no certificate, or a name that every device takes as itself.
only_here() { [ "$TLS" = none ] || [[ $HOST == *.localhost ]]; }

# ---------- options ----------
parse_args() {
  local v
  while [ $# -gt 0 ]; do
    case $1 in
      --host|--port|--lan|--tls|--cert|--key|--email|--admin|--password-file)
        [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"
        v=${1#--}; v=${v//-/_}; printf -v "${v^^}" '%s' "$2"; shift ;;
      --no-terminal) TERMINAL=no ;;
      --epel) EPEL=yes ;;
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
  case $TLS in ''|none|local|certbot|files) ;; *) die "--tls is none, local, certbot or files" ;; esac
  if [ "$TLS" = none ]; then
    [ "${HOST:-localhost}" = localhost ] || die "--tls none works on this computer only, as http://localhost: leave out --host, or choose --tls local"
    HOST=localhost
  else
    [ "$HOST" != localhost ] || die "--host localhost goes with --tls none; a certificate needs a full name, such as steward.localhost"
    [ -z "$HOST" ] || valid_host "$HOST" || die "--host needs a full name such as steward.example.lan, not '$HOST'"
  fi
  [ -z "$LAN" ] || ! only_here || die "--lan does not go with --tls none or a .localhost name: those work on this computer only"
  [ -z "$PORT" ] || valid_port "$PORT" || die "--port needs a number from 1 to 65535"
  [ -z "$LAN" ] || valid_lan "$LAN" || die "--lan needs networks such as 192.0.2.0/24, separated by commas"
  [ -z "$ADMIN" ] || valid_admin "$ADMIN" || die "--admin: use a-z, 0-9, dot, dash or underscore (at most 32)"
  [ -z "$EMAIL" ] || valid_email "$EMAIL" || die "--email is not an e-mail address"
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

# ---------- the distribution ----------
# Debian derivatives name their base with a codename, not with their own version number.
debian_base() { # $1 = ID, $2 = the codename of the base ('' if unknown)
  case $2 in
    jessie|stretch|buster|bullseye) die "$1 is based on Debian $2; Debian 12 (bookworm) or newer is needed" ;;
    trusty|xenial|bionic|cosmic|disco|eoan|focal|groovy|hirsute|impish) die "$1 is based on Ubuntu $2; Ubuntu 22.04 (jammy) or newer is needed" ;;
    '') warn "cannot tell which Debian or Ubuntu release $1 is based on; Debian 12 or Ubuntu 22.04 or newer is needed" ;;
  esac
}
# Sets FAMILY, OS_ID and OS_VERSION from os-release, or stops: nothing is changed on a system that is not supported.
detect_os() { # $1 = an os-release file
  local id like version ubuntu debian codename
  [ -r "$1" ] || die "cannot read $1, so the distribution is not known; README.md has the steps for a manual install"
  IFS='|' read -r id like version ubuntu debian codename < <(
    ID='' ID_LIKE='' VERSION_ID='' UBUNTU_CODENAME='' DEBIAN_CODENAME='' VERSION_CODENAME=''
    # shellcheck source=/dev/null
    . "$1"
    printf '%s|%s|%s|%s|%s|%s\n' "${ID:-unknown}" "$ID_LIKE" "$VERSION_ID" "$UBUNTU_CODENAME" "$DEBIAN_CODENAME" "$VERSION_CODENAME")
  OS_ID=$id OS_VERSION=$version FAMILY=''
  case " $id $like " in
    ' debian '*) FAMILY=debian
      if [ -z "$version" ]; then warn "this is a testing release of Debian; Steward is tested on Debian 12 and 13"
      elif older "$version" 12; then die "Debian 12 or newer is needed (this is $version)"; fi ;;
    ' ubuntu '*) FAMILY=debian; ! older "${version:-0}" 22.04 || die "Ubuntu 22.04 or newer is needed (this is $version)" ;;
    *' ubuntu '*) FAMILY=debian; debian_base "$id" "$ubuntu" ;;
    *' debian '*) FAMILY=debian; debian_base "$id" "${debian:-$codename}" ;;
    ' fedora '*) FAMILY=redhat; ! older "${version:-0}" 41 || die "Fedora 41 or newer is needed (this is $version)" ;;
    # Nobara and other Fedora derivatives number as Fedora does; RHEL and its rebuilds as RHEL does.
    ' rhel '*|' rocky '*|' almalinux '*|' centos '*|' ol '*|*' rhel '*|*' centos '*) FAMILY=redhat
      ! older "${version:-0}" 9 || die "version 9 or newer of RHEL, or of a rebuild of it, is needed (this is $id $version)" ;;
    *' fedora '*) FAMILY=redhat; ! older "${version:-0}" 41 || die "a base of Fedora 41 or newer is needed (this is $id $version)" ;;
    # Arch and its derivatives roll: there is no version to check.
    ' arch '*|*' arch '*) FAMILY=arch ;;
    ' opensuse-microos '*|' opensuse-aeon '*|' opensuse-leap-micro '*|' sle-micro '*|' sl-micro '*)
      die "$id is read-only and updated as a whole; the installer cannot add programs to it" ;;
    ' opensuse-tumbleweed '*) FAMILY=suse ;;
    *' suse '*|*' opensuse '*) FAMILY=suse; ! older "${version:-0}" 15.6 || die "openSUSE Leap (or SLES) 15.6 or newer is needed (this is $id $version)" ;;
  esac
  [ -n "$FAMILY" ] || die "this distribution is not supported ($id); supported are the Debian, Red Hat, Arch and openSUSE families. README.md has the steps for a manual install"
}

# ---------- checks ----------
preflight() {
  local free ram
  [ "$(id -u)" = 0 ] || [ -n "$DRY" ] || die "run this as root: sudo ./install.sh"
  detect_os "$OS_RELEASE"
  [ -d /run/systemd/system ] || die "this machine does not run systemd"
  [ ! -e /run/ostree-booted ] || die "this system is read-only and updated as a whole (ostree); the installer cannot add programs to it"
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
  good "$OS_ID${OS_VERSION:+ $OS_VERSION}, $(uname -m), $ram MB memory, $free MB free"
}
port_used() {
  local used now=${SWITCH_FROM#* }
  # The port Steward itself listens on is not taken; a port it changes to can be.
  if [ "${now:-$PORT}" = "$PORT" ] && systemctl is-active -q steward; then return 1; fi
  used=$(ss -Hltn "sport = :$PORT" 2>/dev/null) || return 1
  [ -n "$used" ]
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
# The first question: where Steward will be used, not which kind of certificate that takes.
choose_use() {
  local a first=1
  [ -z "$HOST$LAN" ] || first=2
  cat <<EOF
  Where will you use Steward?
    1  Only on this computer. No certificate is needed; you open http://localhost:${PORT:-$PLAIN_PORT}
    2  On this computer and on other devices at home, such as a phone. The installer makes a self-signed
       certificate; you import one file on every device
    3  Under a public name, in a domain you own. Let's Encrypt gives the certificate; port 80 must be open
       to the internet
    4  With a certificate I already have
EOF
  while :; do
    read -rp "  Your choice, 1 to 4 [$first]: " a || die "no input"
    case ${a:-$first} in
      1) [ "$first" = 1 ] || { echo "  Choice 1 does not go with --host or --lan."; continue; }
         TLS=none ;;
      2) TLS=local ;;
      3) TLS=certbot ;;
      4) TLS=files ;;
      *) echo "  Type 1, 2, 3 or 4."; continue ;;
    esac
    return 0
  done
}
is_file() { [ -f "$1" ]; }
# A setting of the configuration that is there: from Steward itself, else from the file as this installer writes it.
present() { # $1 = key, $2 = the same key as a line in steward.toml
  local v=''
  [ -f "$CONF/steward.toml" ] || return 0
  if [ -x "$SBIN/steward" ] && [ -f "$APP/server.js" ]; then v=$("$SBIN/steward" config show 2>/dev/null | sed -n "s/^$1 = \(.*\)  \[.*\]\$/\1/p") || v=''; fi
  [ -n "$v" ] || v=$(sed -n "s/^$2 = //p" "$CONF/steward.toml" | head -n 1)
  tr -d '[]" ' <<< "$v"
}
# A finished install keeps its configuration, so an option that says something else is refused, not ignored. Only --tls may
# go from http://localhost to a certificate, or back: that writes the configuration again.
keep_settings() {
  local row var key line now plain=no want=no
  [ -n "$(state_get DONE)" ] || return 0
  [ "$(present server.tls.mode tls.mode)" != none ] || plain=yes
  [ "$TLS" != none ] || want=yes
  if [ "$plain" = yes ] && [ -z "$TLS" ]; then
    [ -z "$HOST" ] || die "Steward runs without a certificate now, as http://localhost; add --tls local (or certbot, files) to use $HOST"
    TLS=none
  elif [ -n "$TLS" ] && [ "$plain" != "$want" ]; then
    SWITCH_FROM="$(present auth.rp_id rp_id) $(present server.port port)"
    return 0
  fi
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
  if [ -z "$TLS" ] && [ -z "$YES$(state_get DONE)" ]; then
    step "Questions (Enter takes the value between brackets)"
    choose_use
  elif [ -z "$TLS" ] && [ ! -f "$CONF/tls/fullchain.pem" ]; then TLS=local; fi
  if [ "$TLS" = none ]; then HOST=localhost PORT=${PORT:-$PLAIN_PORT}; fi
  [ -n "$LAN" ] || only_here || command -v ip > /dev/null || warn "the package iproute2 is missing, so the network of this machine is not known; name it yourself"
  ask HOST "Name the browser will use" "$name" valid_host "A full name such as steward.example.lan, no address."
  ask PORT "HTTPS port" 443 valid_port "A number from 1 to 65535."
  while port_used; do
    [ -z "$YES$(state_get DONE)" ] || die "port $PORT is in use by another program; choose one with --port"
    echo "  Port $PORT is in use by another program."
    PORT=''; ask PORT "Another port" '' valid_port "A number from 1 to 65535."
  done
  only_here || ask LAN "Networks that may reach Steward, separated by commas" "$(default_lan)" valid_lan "Networks such as 192.0.2.0/24."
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
  ask_epel
  [ -z "$SWITCH_FROM" ] || switch_possible
}
# The lines of steward.toml that depend on where Steward is used.
server_lines() {
  ! only_here || echo 'bind = "127.0.0.1"'
  printf 'port = %s\npublic_url = "%s"\n' "$PORT" "$(url)"
  if [ "$TLS" = none ]; then echo 'tls.mode = "none"'; else echo "tls.cert_dir = \"$CONF/tls\""; fi
}
auth_lines() { printf 'rp_id = "%s"\norigin = "%s"\n' "$HOST" "$(url)"; }
lan_line() { echo "lan_cidrs = $(toml_list "$LAN")"; }
# The installer only writes a configuration again that nobody edited.
switch_possible() {
  [ "$(sum_of "$CONF/steward.toml")" != "$(state_get CONFIG_SUM)" ] || return 0
  { printf '\n  %s\n' "$CONF/steward.toml was changed by hand, so the installer does not write it again. Change these lines yourself" \
      "(remove a bind or tls line that is not in this list), then run the installer again with the same options:"
    printf '\n[server]\n%s\n\n[auth]\n%s\n\n[network]\n%s\n' "$(server_lines)" "$(auth_lines)" "$(lan_line)"; } >&2
  die "nothing was changed"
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
url() {
  local scheme=https usual=443
  [ "$TLS" != none ] || { scheme=http; usual=80; }
  if [ "$PORT" = "$usual" ]; then echo "$scheme://$HOST"; else echo "$scheme://$HOST:$PORT"; fi
}
installed_version() { cat "$APP/VERSION" 2>/dev/null || true; }
summary() {
  local old new reach="$LAN (and this machine)" cert=${TLS:-keep the present one}
  old=$(installed_version); new=$(cat "$SRC/VERSION")
  ! only_here || reach='only this computer'
  case $TLS in none) cert='none (http://localhost needs no certificate)' ;; local) cert='self-signed, made on this machine' ;; esac
  if [ -n "$old" ] && older "$new" "$old"; then die "version $old is installed; this source tree is older ($new)"; fi
  step "Plan"
  if [ -z "$old" ]; then echo "  Install Steward $new"; elif [ "$old" = "$new" ]; then echo "  Check and repair Steward $old"; else echo "  Upgrade Steward $old to $new"; fi
  printf '  %-13s %s\n' Address "$(url)" 'Reachable by' "$reach" Certificate "$cert" \
    Admin "${ADMIN:-keep the present users}" 'Terminal tab' "$TERMINAL" Folders "$APP, $CONF, $DATA, $SU_HOME"
  [ -z "$SWITCH_FROM" ] || echo "  The name was ${SWITCH_FROM% *}. A passkey belongs to one name, so everybody registers a new one."
  [ -z "$EPEL" ] || echo "  The EPEL repository is enabled, for certbot."
  if [ "$FAMILY" = arch ] && [ -n "$(missing_packages)" ]; then
    echo "  Missing packages come with a full upgrade of this system (pacman -Syu): Arch supports no partial upgrade."
  fi
  echo "  Also: system packages, Node.js $NODE_MAJOR if missing, systemd units, limited sudo rules"
  has_claude || echo "  Not: Claude Code. You install that yourself; the installer shows the command of Anthropic at the end"
}

# ---------- packages ----------
# The programs the installer needs, under the names each family gives them.
package_names() {
  case $FAMILY in
    debian) echo ca-certificates curl tar xz-utils openssl sudo git iproute2 procps openssh-client ;;
    redhat) echo ca-certificates curl tar xz openssl sudo git-core iproute procps-ng openssh-clients util-linux shadow-utils diffutils findutils ;;
    arch) echo ca-certificates curl tar xz openssl sudo git iproute2 procps-ng openssh util-linux shadow diffutils findutils ;;
    suse) echo ca-certificates curl tar xz openssl sudo git-core iproute2 procps openssh-clients util-linux shadow diffutils findutils gawk ;;
  esac
  [ "$TERMINAL" = no ] || echo tmux
  [ "$TLS" != certbot ] || echo certbot
  # openSUSE has the renewal timer in a package of its own.
  { [ "$TLS" != certbot ] || [ "$FAMILY" != suse ]; } || echo certbot-systemd-timer
}
package_installed() {
  # A program that is there will do: openSUSE Tumbleweed can have it from busybox, which conflicts with the usual package.
  case $1 in
    diffutils) ! command -v cmp > /dev/null || return 0 ;;
    findutils) ! command -v find > /dev/null || return 0 ;;
    gawk) ! command -v awk > /dev/null || return 0 ;;
  esac
  case $FAMILY in
    debian) dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'ok installed' ;;
    # --whatprovides: a minimal install has curl-minimal, and asking for curl beside it fails.
    redhat|suse) rpm -q --whatprovides "$1" > /dev/null 2>&1 ;;
    arch) pacman -T "$1" > /dev/null 2>&1 ;;
  esac
}
package_install() {
  case $FAMILY in
    debian)
      logged apt-get update || die "apt-get update failed"
      logged env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" ;;
    redhat) logged dnf install -y --setopt=install_weak_deps=False "$@" ;;
    # Arch supports no partial upgrade: a new package comes with an upgrade of the whole system (the plan says so).
    arch) logged pacman -Syu --needed --noconfirm "$@" ;;
    suse) logged zypper --non-interactive install --no-recommends "$@" ;;
  esac
}

# RHEL and its rebuilds have certbot only in EPEL.
epel_needed() {
  [ "$FAMILY" = redhat ] && [ "$TLS" = certbot ] && ! package_installed certbot && ! dnf -q list certbot > /dev/null 2>&1
}
enable_epel() {
  local major=${OS_VERSION%%.*} what=epel-release
  case $OS_ID in
    rhel) what=https://dl.fedoraproject.org/pub/epel/epel-release-latest-$major.noarch.rpm ;;
    ol) what=oracle-epel-release-el$major ;;
  esac
  logged dnf install -y "$what" || die "enabling EPEL failed"
}
# Another repository is the choice of the owner of the machine, so it is asked first.
ask_epel() {
  epel_needed || { EPEL=''; return 0; }
  [ -z "$EPEL" ] || return 0
  if [ -z "$YES" ]; then
    confirm "certbot comes from the EPEL repository on this system. Enable EPEL?" || die "nothing was changed; choose --tls local or --tls files to do without certbot"
  elif [ -z "$DRY" ]; then die "certbot comes from the EPEL repository on this system: add --epel to allow it"
  fi
  EPEL=yes
}
certbot_timer() {
  local t
  for t in certbot.timer certbot-renew.timer; do
    # Not systemctl cat: with systemd 259 it can end with a broken pipe when its output is thrown away.
    if [ -n "$(systemctl list-unit-files --no-legend "$t" 2>/dev/null)" ]; then echo "$t"; return 0; fi
  done
}

# ---------- steps ----------
# The wanted packages that are not there yet.
missing_packages() {
  local p
  for p in $(package_names); do package_installed "$p" || echo "$p"; done
}
packages() {
  local missing
  step "Packages"
  [ -z "$EPEL" ] || enable_epel
  mapfile -t missing < <(missing_packages)
  if [ "${#missing[@]}" -gt 0 ]; then
    package_install "${missing[@]}" || die "installing packages failed"
    systemctl daemon-reload   # not every package manager does this, and a new timer must be seen right away
  fi
  good "$(package_names | tr '\n' ' ')"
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
as_steward() { (cd "$SU_HOME" && exec runuser -u "$SU" -- env -i HOME="$SU_HOME" USER="$SU" LOGNAME="$SU" SHELL=/bin/bash TERM="${TERM:-dumb}" LANG=C.UTF-8 PATH="$SU_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "$@"); }
write_config() {
  local units='"steward"' addr tmp
  step "Configuration"
  install -d -o root -g "$SU" -m 0750 "$CONF"
  [ -f "$STATE" ] || install -m 0600 /dev/null "$STATE"
  if [ -n "$SWITCH_FROM" ]; then
    FIRST_ADMIN=$(present auth.first_admin first_admin)
    install -o root -g "$SU" -m 0640 "$CONF/steward.toml" "$CONF/steward.toml.before-switch"; SWITCHED=1
  fi
  # A file of an earlier run that did not finish is written again, unless it was edited since.
  if [ -z "$SWITCH_FROM" ] && [ -f "$CONF/steward.toml" ] && { [ -n "$(state_get DONE)" ] || [ "$(sum_of "$CONF/steward.toml")" != "$(state_get CONFIG_SUM)" ]; }; then good "kept $CONF/steward.toml"
  else
    [ "$TERMINAL" = no ] || units+=', "claude-ttyd", "claude-tmux"'
    [ "$TLS" != certbot ] || [ -z "$(certbot_timer)" ] || units+=", \"$(certbot_timer)\""
    addr=$(main_address)
    tmp=$(mktemp)
    cat > "$tmp" <<EOF
# Steward settings, written by install.sh. Every key, with explanation: $APP/deploy/config/steward.example.toml
# After a change: sudo steward config check && sudo steward restart
schema = 1

[server]
$(server_lines)
status_services = [$units]

[auth]
$(auth_lines)
first_admin = "${ADMIN:-${FIRST_ADMIN:-admin}}"

[self]
addresses = $(toml_list "$addr")
hostnames = $(toml_list "$(uname -n | cut -d. -f1 | tr '[:upper:]' '[:lower:]')")

[network]
$(lan_line)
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
# RHEL, Fedora and openSUSE leave /usr/local/sbin out of the path of sudo; a link keeps `sudo steward` working.
steward_command() {
  ! sudo -n sh -c 'command -v steward' > /dev/null 2>&1 || return 0
  [ ! -e /usr/sbin/steward ] && [ ! -L /usr/sbin/steward ] || return 0
  ln -s "$SBIN/steward" /usr/sbin/steward
  state_write '^link /usr/sbin/steward$' 'link /usr/sbin/steward'
}
# SELinux stays as it is: what was installed gets the labels the policy has for those places.
selinux_labels() {
  local f paths=("$BASE" "$CONF" "$DATA" "$SU_HOME")
  { command -v selinuxenabled > /dev/null && selinuxenabled; } || return 0
  step "SELinux labels"
  while read -r f; do [ ! -e "$f" ] && [ ! -L "$f" ] || paths+=("$f"); done < <(awk '$1 == "file" || $1 == "link" { print $NF }' "$STATE")
  logged restorecon -R "${paths[@]}" || die "setting the SELinux labels failed"
  good "restored"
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
  [ "$TLS" != none ] || return 0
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
    curl -ks --max-time 3 --resolve "$HOST:$PORT:127.0.0.1" "$(url)/healthz" 2>/dev/null | grep -qF "\"version\":\"$v\"" && return 0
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
  # Only Debian and Ubuntu switch the renewal of certbot on themselves.
  if [ -f /etc/letsencrypt/renewal-hooks/deploy/steward ]; then
    { [ -n "$(certbot_timer)" ] && logged systemctl enable --now "$(certbot_timer)"; } || warn "certbot has no renewal timer here: run certbot renew every day"
  fi
  [ "$TERMINAL" = no ] || logged systemctl enable --now claude-tmux claude-ttyd || warn "the terminal tab does not start: journalctl -u claude-ttyd"
  logged systemctl enable steward
  restart_service
  if healthy; then good "Steward $(cat "$APP/VERSION") answers on port $PORT"; WAS=$UPGRADED; UPGRADED='' SWITCHED=''; state_set DONE 1; return 0; fi
  journalctl -u steward -n 20 --no-pager -o cat >&2 || true
  die "Steward does not answer; the last log lines are above (journalctl -u steward)"
}
# The configuration from before a change between http://localhost and a certificate.
switch_back() {
  install -o root -g "$SU" -m 0640 "$CONF/steward.toml.before-switch" "$CONF/steward.toml"
  state_set CONFIG_SUM "$(sum_of "$CONF/steward.toml")"
  read -r HOST PORT <<< "$SWITCH_FROM"
  TLS=''; [ "$HOST" != localhost ] || TLS=none
}
# Whatever stops an upgrade after the swap (a failed step, Ctrl-C), the version from before comes back with its database.
# A change of address that did not work out is taken back too.
roll_back() {
  local old=$UPGRADED
  [ -n "$old$SWITCHED" ] || return 0
  trap - EXIT ERR; set +e; UPGRADED=''
  [ -z "$SWITCHED" ] || switch_back
  if [ -z "$old" ]; then
    restart_service
    if healthy; then printf '%sinstall: Steward runs as before at %s%s\n' "$Y" "$(url)" "$N" >&2
    else printf '%sinstall: the configuration from before is back but Steward does not answer: journalctl -u steward%s\n' "$R" "$N" >&2; fi
    return 0
  fi
  systemctl stop steward
  rm -rf "$APP.failed"; mv -T "$APP" "$APP.failed"; mv -T "$APP.previous" "$APP"
  runuser -u "$SU" -- sh -c 'rm -f -- "$2" "$2-wal" "$2-shm" && cp -- "$1"/* "$3/"' sh "$DATA/before-upgrade" "$DATA/steward.db" "$DATA"
  restart_service
  if healthy; then printf '%sinstall: version %s is back and running; the new one is in %s%s\n' "$Y" "$old" "$APP.failed" "$N" >&2
  else printf '%sinstall: version %s was put back but does not answer: journalctl -u steward%s\n' "$R" "$old" "$N" >&2; fi
}
# Claude Code is Anthropic's program under Anthropic's terms: the user installs it, not this script.
has_claude() { [ -n "$SU_HOME" ] && [ -x "$SU_HOME/.local/bin/claude" ]; }
claude_command() { echo "sudo -iu $SU bash -c 'curl -fsSL https://claude.ai/install.sh | bash'"; }
claude_code() {
  local a
  has_claude && return 0
  NO_CLAUDE=1
  [ -z "$YES" ] && [ -t 0 ] || return 0
  step "Claude Code"
  echo "  Steward works with Claude Code, a program of Anthropic with its own terms:"
  echo "  https://code.claude.com/docs/en/legal-and-compliance"
  echo "  Install it yourself: open a second terminal on this machine and run"
  echo "       $(claude_command)"
  while ! has_claude; do
    read -rp "  Press Enter when that is done, or type l to do it later: " a || a=l
    [[ ${a,,} != l* ]] || return 0
    has_claude || echo "  $SU_HOME/.local/bin/claude is not there yet."
  done
  NO_CLAUDE=''
  good "Claude Code is there"
}
sign_in() {
  local bin=$SU_HOME/.local/bin/claude
  if [ -n "$NO_CLAUDE" ]; then SIGN_IN=1; return 0; fi
  if as_steward "$bin" auth status > /dev/null 2>&1; then return 0; fi
  SIGN_IN=1
  [ -z "$YES" ] && [ -t 0 ] || return 0
  step "Sign in to Claude"
  confirm "Sign in with your Anthropic account now (opens a link)?" || return 0
  if as_steward "$bin" auth login; then SIGN_IN=''; else warn "signing in did not work"; fi
}
finish() {
  if [ -n "$ADMIN_NEW" ]; then "$SBIN/steward" user passkey-enroll "$ADMIN" "$ENROLL_MINUTES" >> "$LOG" 2>&1 || true; fi
  step "Done: Steward $(cat "$APP/VERSION") runs at $(url)"
  if [ "${#WARNINGS[@]}" -gt 0 ]; then echo "  Look at these first:"; printf '   - %s\n' "${WARNINGS[@]}"; fi
  [ -z "$WAS" ] || echo "  Upgraded from $WAS; that version is still in $APP.previous."
  [ -z "$ADMIN_NEW$SIGN_IN$SWITCH_FROM" ] || to_do
  if [ "$TLS" = none ]; then
    echo "  Other devices, such as a phone, cannot use this Steward. If you want that later: sudo ./install.sh --tls local --host NAME"
  fi
  echo "  Settings: $CONF/steward.toml. Machines Claude may work on: $CONF/targets.toml. Management: sudo steward"
}
# Only the steps that belong to the chosen way of working.
to_do() {
  local n=1 addr name; addr=$(main_address)
  echo "  Still to do:"
  if ! only_here && ! getent ahostsv4 "$HOST" | awk '{ print $1 }' | grep -qxF -- "$addr"; then
    echo "  $((n++)). Let your DNS (or the hosts file of your devices) point $HOST to $addr."
  fi
  if [ "$TLS" = local ]; then
    if only_here; then echo "  $((n++)). Import this certificate as a trusted authority in the browser of this computer:"
    else echo "  $((n++)). Import this certificate as a trusted authority on every device that will use Steward:"; fi
    echo "       $CONF/tls/ca/ca.pem   (valid for $HOST only)"
    echo "     Only root can read it there; this makes a copy: sudo cat $CONF/tls/ca/ca.pem > ~/steward-ca.pem"
  fi
  if [ -n "$NO_CLAUDE" ]; then
    echo "  $((n++)). Install Claude Code (a program of Anthropic, under its own terms) for the user $SU:"
    echo "       $(claude_command)"
  fi
  if [ -n "$SIGN_IN" ]; then
    echo "  $((n++)). Sign in to Claude as the user $SU:"
    echo "       sudo -iu $SU $SU_HOME/.local/bin/claude auth login"
  fi
  if [ -n "$ADMIN_NEW" ]; then
    echo "  $((n++)). Open $(url), log in as $ADMIN and register a passkey. That is possible for $ENROLL_MINUTES minutes; later:"
    echo "       sudo steward user passkey-enroll $ADMIN"
  fi
  if [ -n "$SWITCH_FROM" ]; then
    echo "  $((n++)). The passkeys from before belong to ${SWITCH_FROM% *} and do not work here. For every user:"
    while read -r name; do
      echo "       sudo steward recover passkeys-clear $name && sudo steward user passkey-enroll $name $ENROLL_MINUTES"
    done < <("$SBIN/steward" user list 2>/dev/null | awk '{ print $1 }')
    echo "     After that, that user opens $(url), logs in and registers a new passkey."
  fi
  if ! only_here && command -v ufw > /dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then echo "  $((n++)). The firewall ufw is on: allow port $PORT from $LAN."; fi
  if ! only_here && systemctl is-active -q firewalld; then
    echo "  $((n++)). The firewall firewalld is on: allow port $PORT from $LAN:"
    firewalld_commands | sed 's/^/       /'
  fi
}
firewalld_commands() {
  local c nets
  IFS=, read -ra nets <<< "$LAN"
  for c in "${nets[@]}"; do
    echo "sudo firewall-cmd --permanent --add-rich-rule='rule family=\"ipv4\" source address=\"$c\" port port=\"$PORT\" protocol=\"tcp\" accept'"
  done
  [ "$TLS" != certbot ] || echo "sudo firewall-cmd --permanent --add-service=http"
  echo "sudo firewall-cmd --reload"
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
  while read -r f; do [ ! -L "$f" ] || rm -f -- "$f"; done < <(awk '$1 == "link" { print $2 }' "$STATE")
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
    state_write '^\(file\|link\) ' "REMOVED=$(date +%F)"
  fi
  good "removed; system packages were left in place"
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
  system_files
  steward_command
  certificate
  selinux_labels
  state_set TERMINAL "$TERMINAL"
  first_admin
  start_service
  claude_code
  sign_in
  finish
}
SIGN_IN='' NO_CLAUDE='' NODE='' WAS='' ADMIN_NEW='' SWITCH_FROM='' SWITCHED='' FIRST_ADMIN=''
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
