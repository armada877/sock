#!/bin/sh
set -eu
wait_for_firewall() {
  trap 'exit 143' TERM
  trap 'exit 130' INT
  waited=0
  while [ ! -e /sock/firewall-ready ]; do
    waited=$((waited + 1))
    [ "$waited" -le 30 ] || exit 1
    sleep 1 &
    wait $!
  done
  trap - TERM INT
}

case "${1:-${ROLE:-front}}" in
  gate-init|gate-verify)
    exec /usr/local/bin/gate-init "$1"
    ;;
  gate)
    wait_for_firewall
    rm -f /sock/proxy.sock
    FILTER_LISTEN=unix:/sock/llm.sock FILTER_UPSTREAM="tcp:127.0.0.1:$LLM_PORT" \
      node /usr/local/share/llm-filter.mjs &
    (umask 177; exec socat UNIX-LISTEN:/sock/proxy.sock,fork TCP:127.0.0.1:3128) &
    exec tinyproxy -d -c /etc/tinyproxy/tinyproxy.conf
    ;;
  front)
    FILTER_LISTEN="tcp:0.0.0.0:$LLM_PORT" FILTER_UPSTREAM=unix:/sock/llm.sock \
      node /usr/local/share/llm-filter.mjs &
    exec socat TCP-LISTEN:3128,fork,reuseaddr UNIX-CONNECT:/sock/proxy.sock
    ;;
esac
