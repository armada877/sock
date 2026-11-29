hc_connect_json() {
  local session="$1" base="$2"
  printf '["env","-u","HC_SOCKET","-u","HC_SESSION","XDG_RUNTIME_DIR=%s/hc-run","XDG_STATE_HOME=%s/hc-state","XDG_CONFIG_HOME=%s/hc-config","hc","connect","--session","%s"]' \
    "$base" "$base" "$base" "$session"
}

hc_prepare() {
  local session="$1" base="$2"
  mkdir -p -m 700 "$base/hc-run" "$base/hc-state" "$base/hc-config"
  export SOCKET_HC_CONNECT
  SOCKET_HC_CONNECT="$(hc_connect_json "$session" "$base")"
}
