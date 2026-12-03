#!/usr/bin/env bash
# origin-tunnel.sh — reach a box's backend over SSH, never through the public edge (BACKLOG-0339).
# Sourced, not run:
#
#   source scripts/origin-tunnel.sh
#   origin_tunnel_open "deploy@<box>:/srv/<slug>"   # sets ORIGIN_TUNNEL_BASE=http://127.0.0.1:<port>
#   … talk to "$ORIGIN_TUNNEL_BASE/api/…" …
#   (the tunnel closes on EXIT — success, failure, `die`, Ctrl-C — by the trap this installs)
#
# WHY. A site behind Cloudflare's proxy (HOST-03) refused our own ops scripts: Browser Integrity
# Check answers `Python-urllib` with 403 "error code: 1010" (rsb-102, 2026-10-03), and the
# workaround was to switch the proxy OFF — which also took the media edge cache off the live
# site. Cesar's ruling (0339, option A): a script that WRITES through the API goes to the origin
# by SSH tunnel, never through the edge. Three reasons, in order:
#   1. Cloudflare terminates TLS. Through the proxy, the admin password and the ESP key are
#      plaintext at a third party's edge. Through the tunnel they cross SSH to the box and a
#      Docker bridge to the backend, and nothing else.
#   2. The edge stays as strict as it is for visitors: no UA allow rule, no IP skip rule.
#   3. It keeps working when the origin's 443 is closed to everyone but Cloudflare (HOST-03
#      step 5): SSH is the operator's door, and the only one this needs.
#
# What it does: asks the box (one ssh, read-only) for the backend container's address on the
# compose network, opens `ssh -N -L 127.0.0.1:<free port>:<that address>:8000`, waits until
# `/api/health` answers through it, and exports the base URL. The forward binds to 127.0.0.1
# only; the port is picked free at open time. Nothing secret crosses argv or this shell — the
# tunnel carries bytes; the caller's own program does the talking.
#
# The health wait is a deadline, not a count: it gives up ORIGIN_TUNNEL_PROBE_S seconds (default 10, 1..999) after
# the forward starts, and no curl outlives what is left of it. It used to be 50 tries of a 2 s curl, so a backend that
# took the connection and never answered held the script for 109 s, measured (BACKLOG-0516).
#
# OWNERSHIP (BACKLOG-0524, Orly's S-1 of the v1.1.8 security review). A 2xx on /api/health proves only that SOMETHING
# answered on the port. The free port is released before ssh binds it, ssh binds a -L forward only after it has
# authenticated (100 ms to seconds), and the port is in ssh's argv, which `ps` shows to every user on the Mac. In that
# window any local process can bind 127.0.0.1:<port> and answer 200 while our ssh pid is alive, so `kill -0` passes,
# and the next thing the caller sends is the admin login and the ESP key. Two ships at once hit the same window by
# accident. So after the 2xx and before anything secret, the script proves with lsof that the LISTEN socket on
# 127.0.0.1:<port> belongs to the ssh pid it started, and refuses otherwise, naming the holder. The proof holds until
# the ssh exits: ssh sets no SO_REUSEPORT, so while it holds 127.0.0.1:<port> no other socket can take that address.
# It fails closed: no lsof, or an lsof that cannot see our own pid's socket, is a refusal.
#
# Run it, not sourced, as `bash scripts/origin-tunnel.sh --self-check`: it proves lsof works here and prints the
# ORIGIN_TUNNEL_GUARD line below. provision-site.sh refuses an instance whose copy does not (a site scaffolded before
# 0524 keeps the old guard).

ORIGIN_TUNNEL_GUARD="listener-ownership v1 (BACKLOG-0524)"
ORIGIN_TUNNEL_PID=""
ORIGIN_TUNNEL_BASE=""

origin_tunnel_lsof() {  # prints the lsof to use; PATH first, then where macOS and Linux keep it (often off PATH)
  local c
  for c in "$(command -v lsof 2>/dev/null)" /usr/sbin/lsof /usr/bin/lsof /sbin/lsof; do
    [[ -n "$c" && -x "$c" ]] && { printf '%s\n' "$c"; return 0; }
  done
  return 1
}

origin_tunnel_owns() {  # <pid> <port>: 0 only when <pid> itself holds a LISTEN socket on exactly 127.0.0.1:<port>
  local pid="$1" port="$2" lsof out
  [[ "$pid" =~ ^[1-9][0-9]*$ && "$port" =~ ^[1-9][0-9]*$ ]] || return 1
  lsof="$(origin_tunnel_lsof)" || return 1
  out="$("$lsof" -nP -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN -Fn 2>/dev/null)" || return 1
  [[ $'\n'"$out"$'\n' == *$'\n'"n127.0.0.1:$port"$'\n'* ]]
}

origin_tunnel_holders() {  # <port>: "pid N (command)" for each LISTEN socket on the port this user can see
  local port="$1" lsof out
  lsof="$(origin_tunnel_lsof)" || { printf 'unknown: no lsof'; return 0; }
  out="$("$lsof" -nP -iTCP:"$port" -sTCP:LISTEN -Fpc 2>/dev/null | awk '
    /^p/ { pid = substr($0, 2) }
    /^c/ { printf "%spid %s (%s)", sep, pid, substr($0, 2); sep = ", " }')" || true
  # lsof shows only this user's processes unless run as root: an empty answer means another user's, or already gone.
  printf '%s' "${out:-no process this user can see (a process of another user, or one that has since exited)}"
}

origin_tunnel_close() {
  if [[ -n "$ORIGIN_TUNNEL_PID" ]]; then
    kill "$ORIGIN_TUNNEL_PID" 2>/dev/null || true
    wait "$ORIGIN_TUNNEL_PID" 2>/dev/null || true
    printf 'origin tunnel closed (pid %s)\n' "$ORIGIN_TUNNEL_PID" >&2
    ORIGIN_TUNNEL_PID=""
  fi
}

origin_tunnel_open() {  # "<user@host>:/srv/<slug>"
  local spec="$1" box dir ip port budget="${ORIGIN_TUNNEL_PROBE_S:-10}" deadline left code="" why
  box="${spec%%:*}"; dir="${spec#*:}"
  [[ "$budget" =~ ^[1-9][0-9]{0,2}$ ]] \
    || { printf 'origin tunnel: ORIGIN_TUNNEL_PROBE_S="%s" is not a whole number of seconds, 1..999\n' "$budget" >&2; return 1; }
  # Both halves are interpolated into an ssh command line: refuse anything but the shapes we use.
  [[ "$spec" == *:* && "$box" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ ]] \
    || { printf 'origin tunnel: "%s" is not user@host:/srv/<slug>\n' "$spec" >&2; return 1; }
  [[ "$dir" =~ ^/srv/[a-z0-9-]+$ ]] \
    || { printf 'origin tunnel: "%s" is not /srv/<slug> ([a-z0-9-]+)\n' "$dir" >&2; return 1; }
  ip="$(ssh -o BatchMode=yes -o ConnectTimeout=15 "$box" \
    "cd $dir && docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' \$(docker compose ps -q backend)" \
    </dev/null | awk '{print $1}')" || true
  [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || { printf 'origin tunnel: no running backend in %s on %s (got "%s")\n' "$dir" "$box" "$ip" >&2; return 1; }
  port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
  trap origin_tunnel_close EXIT
  trap 'exit 130' INT TERM
  # ControlPath=none: through a multiplexing master the listener would be the master's, not this pid's, and the
  # ownership check below would refuse a sound forward.
  ssh -o BatchMode=yes -o ConnectTimeout=15 -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ControlPath=none \
    -N -L "127.0.0.1:$port:$ip:8000" "$box" </dev/null &
  ORIGIN_TUNNEL_PID=$!
  # The health answer must come THROUGH our ssh: the pid is alive before the probe and still alive after it. Otherwise
  # a stale listener on the port (another process that grabbed it after the free-port check) could answer, and
  # secrets would go to it (cold review 2026-10-04). Alive is not the owner, though: see OWNERSHIP above (BACKLOG-0524).
  # SECONDS is whole seconds, so the wait ends between budget-1 and budget seconds in, plus at most one 0.2 s pause.
  deadline=$((SECONDS + budget))
  why="no answer"
  printf 'origin tunnel: waiting up to %ss for /api/health through the forward (pid %s)\n' "$budget" "$ORIGIN_TUNNEL_PID" >&2
  while left=$((deadline - SECONDS)); [[ "$left" -gt 0 ]]; do
    kill -0 "$ORIGIN_TUNNEL_PID" 2>/dev/null || { why="the ssh forward exited"; break; }
    code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 1 --max-time "$((left < 2 ? left : 2))" \
      "http://127.0.0.1:$port/api/health")" || true
    if [[ "$code" == 2?? ]] && kill -0 "$ORIGIN_TUNNEL_PID" 2>/dev/null; then
      # Something answered while our ssh is alive. Only our ssh may hold the port (see OWNERSHIP above): if it does
      # not, the answer came from another process, and the caller's next request would carry the secrets to it.
      if ! origin_tunnel_owns "$ORIGIN_TUNNEL_PID" "$port"; then
        if origin_tunnel_lsof >/dev/null; then
          printf 'origin tunnel: REFUSED, nothing sent: 127.0.0.1:%s answered, but its listener is not our ssh (pid %s); held by %s\n' \
            "$port" "$ORIGIN_TUNNEL_PID" "$(origin_tunnel_holders "$port")" >&2
        else
          printf 'origin tunnel: REFUSED, nothing sent: no lsof (looked on PATH, /usr/sbin, /usr/bin, /sbin) to prove 127.0.0.1:%s belongs to our ssh (pid %s)\n' \
            "$port" "$ORIGIN_TUNNEL_PID" >&2
        fi
        origin_tunnel_close
        return 1
      fi
      ORIGIN_TUNNEL_BASE="http://127.0.0.1:$port"
      printf 'origin tunnel open: %s → %s backend %s:8000 (pid %s)\n' "$ORIGIN_TUNNEL_BASE" "$box" "$ip" "$ORIGIN_TUNNEL_PID" >&2
      return 0
    fi
    [[ "$code" =~ ^[1-9][0-9][0-9]$ ]] && why="last answer HTTP $code"
    sleep 0.2
  done
  printf 'origin tunnel: %s:8000 on %s never answered /api/health within %ss (%s)\n' "$ip" "$box" "$budget" "$why" >&2
  origin_tunnel_close
  return 1
}

# Run, not sourced: `--self-check` proves the ownership check works on this machine, then prints the guard line.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  [[ "${1:-}" == --self-check ]] || { printf 'usage: bash %s --self-check  (otherwise source it)\n' "$0" >&2; exit 2; }
  _lsof="$(origin_tunnel_lsof)" || { printf 'origin-tunnel self-check FAILED: no lsof on PATH, /usr/sbin, /usr/bin or /sbin\n' >&2; exit 1; }
  # A listener of our own: lsof must see it as that pid's, and must not credit it to this shell. (No coproc: macOS
  # ships bash 3.2.)
  _portfile="$(mktemp)"
  python3 -c 'import socket, time
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(1); print(s.getsockname()[1], flush=True); time.sleep(30)' \
    >"$_portfile" </dev/null &
  _listener_pid=$!
  _port=""
  for _ in $(seq 50); do _port="$(cat "$_portfile")"; [[ -n "$_port" ]] && break; sleep 0.1; done
  if origin_tunnel_owns "$_listener_pid" "$_port" && ! origin_tunnel_owns "$$" "$_port"; then _ok=1; else _ok=""; fi
  kill "$_listener_pid" 2>/dev/null; wait "$_listener_pid" 2>/dev/null; rm -f "$_portfile"
  [[ -n "$_ok" ]] || { printf 'origin-tunnel self-check FAILED: %s could not tell which pid holds a listener\n' "$_lsof" >&2; exit 1; }
  printf 'origin-tunnel guard: %s, proved with %s\n' "$ORIGIN_TUNNEL_GUARD" "$_lsof"
  exit 0
fi
