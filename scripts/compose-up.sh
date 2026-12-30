#!/bin/sh
# Recompute the proxy's file identity on every start, including in-place edits.
set +x
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo"

caddyfile_digest() {
  if command -v sha256sum >/dev/null 2>&1; then
    digest=$(sha256sum < "$1")
  else
    digest=$(shasum -a 256 < "$1")
  fi
  digest=${digest%% *}
  case "$digest" in
    ''|*[!0-9a-f]*) echo "Could not hash $1." >&2; exit 1 ;;
  esac
  [ "${#digest}" -eq 64 ] || { echo "Could not hash $1." >&2; exit 1; }
  printf '%s\n' "$digest"
}

# Let Compose select the digest alongside the bind mount. Never parse .env or
# reuse an inherited digest. Single-host installs need only the original file.
CADDYFILE_SHA256=$(caddyfile_digest Caddyfile)
CUSTOM_DOMAINS_CADDYFILE_SHA256=
if [ -f Caddyfile.custom-domains ]; then
  CUSTOM_DOMAINS_CADDYFILE_SHA256=$(caddyfile_digest Caddyfile.custom-domains)
fi
CUSTOM_DOMAINS_HANDSHAKE_SHA256=
if [ -f haproxy.custom-domains.cfg ]; then
  CUSTOM_DOMAINS_HANDSHAKE_SHA256=$(caddyfile_digest haproxy.custom-domains.cfg)
fi
export CADDYFILE_SHA256 CUSTOM_DOMAINS_CADDYFILE_SHA256 CUSTOM_DOMAINS_HANDSHAKE_SHA256

# Preserve Compose's .env selection, project identity, arguments and exit status.
exec docker compose up "$@"
