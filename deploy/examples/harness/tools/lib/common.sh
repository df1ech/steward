# shellcheck shell=bash disable=SC2034
# Shared helpers for homelab-tools. Sourced, not executed.
# Configuration lives outside the repo so the tools stay publishable:
#   ${HOMELAB_TOOLS_CONFIG:-$HOME/.config/homelab-tools/config}  (KEY=VALUE, shell syntax)
#   ${HOMELAB_TOOLS_HOSTS:-$HOME/.config/homelab-tools/hosts}    ("alias user@host" per line)

HT_CONFIG="${HOMELAB_TOOLS_CONFIG:-$HOME/.config/homelab-tools/config}"
HT_HOSTS="${HOMELAB_TOOLS_HOSTS:-$HOME/.config/homelab-tools/hosts}"
# shellcheck disable=SC1090
[ -r "$HT_CONFIG" ] && . "$HT_CONFIG"

: "${HT_MAX_LINES:=120}"          # default output cap (lines)
: "${HT_MAX_LINE_BYTES:=2000}"    # longest line shown when capped (bytes); 0 = no limit per line
: "${HT_SSH_TIMEOUT:=8}"          # ssh ConnectTimeout (seconds)
: "${HT_OUTPUT_DIR:=${XDG_RUNTIME_DIR:-/tmp}/homelab-tools-$(id -u)}"
: "${HT_KEEP_OUTPUTS:=50}"        # number of saved full outputs to keep

ht_die() { echo "$(basename "$0"): $*" >&2; exit 2; }

# Mask common secret shapes so they never reach the chat or the saved file. Line based and streaming (used on live
# output too); the number of lines never changes. Best effort: see "Safety notes" in the README.
# The patterns match plan-opschonen's value rules in intent; tests/test_common.py holds the table of cases.
ht_mask() { perl -e "$HT_MASK_PERL"; }

# shellcheck disable=SC2016 # perl code, nothing to expand
HT_MASK_PERL='
use strict; use warnings; $| = 1;
my $M = "[masked]";
my $KEY = qr/[A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
my $in = 0;   # inside a private key block
while (my $l = <STDIN>) {
  my $nl = $l =~ s/(\r?\n)\z// ? $1 : "";
  if ($in) {
    if ($l =~ /-----END $KEY/) {
      my ($pre, $rest) = (substr($l, 0, $-[0]), substr($l, $-[0]));
      $l = ($pre =~ m{[A-Za-z0-9+/]{4}} ? $M : $pre) . $rest; $in = 0;
    }
    # Key material, its last short line, a blank line or a PEM header. Anything else: the block was cut off, or the
    # BEGIN text was only mentioned (source code), so the rest of the output stays readable.
    elsif ($l =~ m{[A-Za-z0-9+/]{16}} || $l =~ m{^\s*(?:\S+[\s:+-]\s*)?[A-Za-z0-9+/]+={0,2}["\x27,;\\nr+ ]*\z}
           || $l =~ /^\W*(?:Proc-Type|DEK-Info|Version|Comment|Hash)?:?\W*\z/ || $l =~ /\b(?:Proc-Type|DEK-Info): /) {
      print "$M$nl"; next;
    }
    else { $in = 0; }
  }
  $l =~ s/(-----BEGIN $KEY).*?(-----END $KEY)/$1$M$2/g;
  if ($l =~ /-----BEGIN $KEY(?!\Q$M\E-----END)/) {
    my $end = $+[0];
    $l = substr($l, 0, $end) . (length($l) > $end ? " $M" : ""); $in = 1;
  }
  # Authorization header or field: scheme (if any) stays, value goes.
  $l =~ s/(Authorization\\*["\x27]?\s*[:=]\s*\\*["\x27]?(?:(?:Bearer|Basic|Token|Digest|Negotiate|ApiKey)\s+)?)(?!\Q$M\E)[^\s"\x27\\]+/$1$M/ig;
  # A bare "Bearer <value>": something that looks random, or (as written in headers) any long word.
  $l =~ s{\b((?i:Bearer|Basic|Token))(\s+)(?=[^\s"\x27]*(?:\d|=|[a-z][A-Z]))[A-Za-z0-9._~+/=-]{8,}}{$1$2$M}g;
  $l =~ s{\b(Bearer|Token)(\s+)[A-Za-z0-9._~+/=-]{12,}}{$1$2$M}g;
  # user:password@ in a URL, also with an empty user or an @ in the password.
  $l =~ s{(://[^\s/:@"\x27]*:)[^\s/"\x27]+@}{$1$M@}g;
  # curl -u user:password (not a numeric uid:gid, not host:/path).
  $l =~ s{((?:^|(?<=[\s"\x27]))(?:-u\s*|--(?:proxy-)?user[=\s]\s*)["\x27]?[^\s:"\x27]+:)(?!/|\d+(?![^\s"\x27]))[^\s"\x27]+}{$1$M}g;
  # name: value, name=value, "name": "value", \"name\": \"value\"; a quoted value goes as a whole.
  $l =~ s{
    ( (?:pass(?:word|wd|phrase)?|pwd|wachtwoord|secret|token|api[_-]?key|(?:secret|access|private)[_-]key|auth(?!orization))
      \w* (?:\\*["\x27])? \s* (?:=>|[:=]) \s* )
    ( (\\+["\x27]) .*? (?:\3|\z) | " (?:\\.|[^"\\])* (?:"|\z) | \x27 (?:\\.|[^\x27\\])* (?:\x27|\z) | (?!\[masked\]) [^\s"\x27,;&]+ )
  }{my ($name, $value) = ($1, $2); my $q = $value =~ /^(\\*["\x27])/ ? $1 : ""; "$name$q$M$q"}xige;
  $l =~ s/([?&](?:passkey|key|sig|signature)=)(?!\Q$M\E)[^&"\s]+/$1$M/ig;
  # Token formats that need no label.
  $l =~ s/(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{22,}|glpat-[\w-]{20,}|AIza[\w-]{35}|xox[abposr]-[\w-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,})/$M/g;
  $l =~ s/(?<![A-Za-z0-9_-])sk-(?=[\w-]*\d)[\w-]{20,}/$M/g;
  print "$l$nl";
}
'

# Cut every line of stdin to <bytes>, never inside a UTF-8 character, and say how much is gone.
ht_cut_lines() {
  # shellcheck disable=SC2016 # perl code, nothing to expand
  perl -e '
    my $max = shift;
    while (my $l = <STDIN>) {
      my $nl = $l =~ s/(\r?\n)\z// ? $1 : "";
      if (length($l) > $max) {
        my $cut = substr($l, 0, $max);
        $cut =~ s/[\xC0-\xFF][\x80-\xBF]*\z//;
        $l = $cut . "... [" . (length($l) - length($cut)) . " bytes of this line omitted]";
      }
      print "$l$nl";
    }' "$1"
}

# ht_emit <file-with-raw-output> <max-lines>
# Prints masked output. More than max-lines: head+tail; a line over HT_MAX_LINE_BYTES is cut. Whenever something is
# left out, the full (masked) output is kept in a private file whose path is printed. max-lines 0 = no cap at all.
ht_emit() {
  local raw=$1 max=$2 total half saved long
  if [ "$max" -le 0 ]; then ht_mask <"$raw"; return; fi
  total=$(wc -l <"$raw")
  long=$(LC_ALL=C awk -v m="$HT_MAX_LINE_BYTES" 'm > 0 && length($0) > m {n++} END {print n+0}' "$raw")
  if [ "$total" -le "$max" ] && [ "$long" -eq 0 ]; then
    ht_mask <"$raw"
    return
  fi
  (umask 077; mkdir -p "$HT_OUTPUT_DIR")
  saved=$(mktemp "$HT_OUTPUT_DIR/out-$(date +%Y%m%d-%H%M%S)-XXXX.log")
  chmod 600 "$saved"
  ht_mask <"$raw" >"$saved"
  # masked first, cut after: a cut can never separate a secret from the label that gives it away
  if [ "$total" -gt "$max" ]; then
    half=$((max / 2))
    head -n "$half" "$saved" | ht_cut_lines "$HT_MAX_LINE_BYTES"
    echo "... [$((total - 2 * half)) of $total lines omitted; full output: $saved]"
    tail -n "$half" "$saved" | ht_cut_lines "$HT_MAX_LINE_BYTES"
  else
    ht_cut_lines "$HT_MAX_LINE_BYTES" <"$saved"
    [ -z "$(tail -c 1 "$saved")" ] || echo
    echo "... [$long long line(s) cut to $HT_MAX_LINE_BYTES bytes; full output: $saved]"
  fi
  # prune old outputs
  ls -1t "$HT_OUTPUT_DIR"/out-*.log 2>/dev/null | tail -n +$((HT_KEEP_OUTPUTS + 1)) | xargs -r rm -f
}

# ht_resolve <target> -> sets HT_SSH (user@host) and HT_REMOTE_SHELL (command run remotely)
# Targets: an alias from the hosts file, user@host, "ct:<id>"/"ct<id>" (pct exec on HT_PVE_HOST), "local".
ht_resolve() {
  local t=$1 id
  HT_REMOTE_SHELL='bash -s'
  case "$t" in
    local) HT_SSH=''; return ;;
    ct:*|ct[0-9]*)
      id=${t#ct}; id=${id#:}
      [[ $id =~ ^[0-9]+$ ]] || ht_die "bad container id: $t"
      [ -n "${HT_PVE_HOST:-}" ] || ht_die "HT_PVE_HOST not set in $HT_CONFIG"
      HT_SSH=$(ht_lookup "$HT_PVE_HOST") || exit 2
      HT_REMOTE_SHELL="pct exec $id -- bash -s"
      return ;;
  esac
  # never fall back to running locally when the lookup fails
  HT_SSH=$(ht_lookup "$t") || exit 2
  [ -n "$HT_SSH" ] || ht_die "empty ssh target for '$t'"
}

ht_lookup() {
  local t=$1 hit
  if [ -r "$HT_HOSTS" ]; then
    hit=$(awk -v a="$t" '$1==a {print $2; exit}' "$HT_HOSTS")
    [ -n "$hit" ] && { echo "$hit"; return; }
  fi
  [[ $t == *@* ]] && { echo "$t"; return; }
  ht_die "unknown target '$t' (not in $HT_HOSTS and not user@host)"
}

ht_ssh_opts() { echo "-o BatchMode=yes -o ConnectTimeout=$HT_SSH_TIMEOUT -o ServerAliveInterval=15 -o LogLevel=ERROR"; }
