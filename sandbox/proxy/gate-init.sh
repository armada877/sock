#!/bin/sh
set -eu
RULES=/etc/gate.nft
TABLE=sb_gate
REFERENCE=sb_gate_reference
NFT=/usr/sbin/nft

load_reference() {
  sed "s/table inet $TABLE /table inet $REFERENCE /" "$RULES" | "$NFT" -f -
}

listing_of() {
  "$NFT" list table inet "$1" | sed "s/table inet $1 /table inet $TABLE /"
}

only_expected_table() {
  [ "$("$NFT" list tables)" = "table inet $TABLE" ]
}

rules_match() {
  load_reference
  if [ "$(listing_of "$TABLE")" = "$(listing_of "$REFERENCE")" ] && only_expected_table_with_reference; then
    "$NFT" delete table inet "$REFERENCE"
    only_expected_table || return 1
    listing_of "$TABLE"
  else
    "$NFT" delete table inet "$REFERENCE" || true
    return 1
  fi
}

only_expected_table_with_reference() {
  [ "$("$NFT" list tables | sort)" = "$(printf 'table inet %s\ntable inet %s' "$REFERENCE" "$TABLE" | sort)" ]
}

case "${1:-}" in
  gate-init)
    "$NFT" -f "$RULES"
    rules_match
    ;;
  gate-verify)
    rules_match
    ;;
  *)
    exit 2
    ;;
esac
