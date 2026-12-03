#!/usr/bin/env python3
"""tls-gate.py — the certificate store and TLS gates of scripts/deploy-box.sh (BACKLOG-0387, 0388).

On 2026-10-06 a slug swap started the new Caddy with an EMPTY ./caddy-data. Caddy began obtaining certificates for
the apex and www at the swap, Cloudflare got no valid origin TLS, and the site answered 525 for about 20 minutes
until a person ran the rollback. Every deploy before it had relied on Caddy issuing a certificate quickly at the swap.
This program is what deploy-box.sh asks instead of relying on that. Stdlib only: it runs with the box's python3, and
inside the instance's backend image for the throwaway handshake.

    tls-gate.py hosts --caddyfile <file>             the hosts the Caddyfile serves over TLS, one per line
    tls-gate.py store <caddy-data> <host…>           every host has a certificate in the store, valid > --min-days
    tls-gate.py carry <old caddy-data> <new caddy-data>
                                                     NEW's store := a copy of OLD's (cp -a), owner and modes kept,
                                                     then proved file by file
    tls-gate.py probe <addr> <port> <host…>          a TLS handshake per host, SNI = the host, the chain and the name
                                                     verified (--cafile, else the system store), valid > --min-days
    tls-gate.py throwaway --caddyfile F --caddy-image I --probe-image P --store D <host…>
                                                     NEW's Caddy, run BEFORE the swap in a container with no network
                                                     on a COPY of the carried store, answers `probe` for every host

Every subcommand prints one line per host and exits 0 only if every host passed; a failure names the host and why.
No certificate or key byte is ever printed: names, issuers and dates only.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HOST_RE = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")
DAY = 86400


def fail(msg: str) -> int:
    print(f"TLS GATE FAIL: {msg}", file=sys.stderr)
    return 1


# --- hosts -------------------------------------------------------------------------------------------------------------
def served_hosts(text: str) -> list[str]:
    """The site addresses Caddy serves over TLS: every top-level block's address list, minus http:// and :port-only
    addresses (those get no certificate). `https://www.x` and `www.x` are the same host."""
    hosts: list[str] = []
    for line in text.splitlines():
        if not line or line[0] in " \t#({}" or not line.rstrip().endswith("{"):
            continue
        for addr in re.split(r"[,\s]+", line.rstrip()[:-1].strip()):
            if not addr or addr.startswith("http://") or addr.startswith(":"):
                continue
            addr = addr.removeprefix("https://").split("/", 1)[0]
            host, _, port = addr.partition(":")
            if port and port != "443":
                continue
            host = host.lower()
            if HOST_RE.match(host) and host not in hosts:
                hosts.append(host)
    return hosts


def cmd_hosts(a: argparse.Namespace) -> int:
    hosts = served_hosts(Path(a.caddyfile).read_text())
    if not hosts:
        return fail(f"{a.caddyfile} serves no host over TLS")
    print("\n".join(hosts))
    return 0


# --- store -------------------------------------------------------------------------------------------------------------
def decode_cert(path: Path) -> dict:
    # CPython's own PEM decoder (the one getpeercert() uses), so no third-party parser is needed on the box.
    decode = getattr(getattr(ssl, "_ssl"), "_test_decode_cert")
    return decode(str(path))


def names_of(cert: dict) -> list[str]:
    return [v.lower() for k, v in cert.get("subjectAltName", ()) if k == "DNS"]


def covers(name: str, host: str) -> bool:
    if name == host:
        return True
    return name.startswith("*.") and "." in host and host.split(".", 1)[1] == name[2:]


def store_certs(data: Path, host: str) -> list[tuple[str, dict]]:
    """Every certificate Caddy's file storage holds for host: <data>/caddy/certificates/<issuer>/<name>/<name>.crt,
    the name being the host or its wildcard (`wildcard_.example.com`). Each must have its key beside it."""
    base = data / "caddy" / "certificates"
    found = []
    names = [host]
    if "." in host:
        names.append("wildcard_." + host.split(".", 1)[1])
    for issuer in sorted(base.glob("*")) if base.is_dir() else []:
        for n in names:
            crt, key = issuer / n / f"{n}.crt", issuer / n / f"{n}.key"
            if crt.is_file() and key.is_file():
                found.append((issuer.name, decode_cert(crt)))
    return found


def cmd_store(a: argparse.Namespace) -> int:
    data, bad = Path(a.data), []
    if not data.is_dir():
        return fail(f"no certificate store at {data}")
    now = time.time()
    for host in a.hosts:
        best = None
        for issuer, cert in store_certs(data, host):
            if any(covers(n, host) for n in names_of(cert)):
                left = (ssl.cert_time_to_seconds(cert["notAfter"]) - now) / DAY
                if best is None or left > best[1]:
                    best = (issuer, left, cert["notAfter"])
        if best is None:
            bad.append(f"{host}: no certificate for it in {data}")
            print(f"  {host}: NO CERTIFICATE in the store")
        elif best[1] <= a.min_days:
            bad.append(f"{host}: its certificate expires {best[2]} ({best[1]:.1f} days, need > {a.min_days})")
            print(f"  {host}: expires {best[2]} — {best[1]:.1f} days left")
        else:
            print(f"  {host}: {best[0]} · until {best[2]} ({best[1]:.0f} days)")
    if bad:
        return fail("; ".join(bad))
    print(f"store OK: {len(a.hosts)} host(s), each valid > {a.min_days} days")
    return 0


# --- carry -------------------------------------------------------------------------------------------------------------
def tree(root: Path) -> dict[str, tuple]:
    out = {}
    for dirpath, dirnames, filenames in os.walk(root):
        for name in [""] + dirnames + filenames if dirpath == str(root) else dirnames + filenames:
            p = Path(dirpath) / name if name else Path(dirpath)
            st = os.lstat(p)
            rel = str(p.relative_to(root))
            if os.path.islink(p):
                what = ("link", os.readlink(p))
            elif p.is_file():
                what = ("file", st.st_size, hashlib.sha256(p.read_bytes()).hexdigest())
            else:
                what = ("dir",)
            out[rel] = (st.st_uid, st.st_gid, st.st_mode & 0o7777) + what
    return out


def cmd_carry(a: argparse.Namespace) -> int:
    old, new = Path(a.old), Path(a.new)
    if not old.is_dir():
        return fail(f"OLD has no certificate store at {old} — nothing to carry")
    if os.path.lexists(new):
        # NEW has not served yet (the carry runs before its first `up`): what is there is a stale earlier attempt.
        shutil.rmtree(new) if new.is_dir() and not new.is_symlink() else new.unlink()
    r = subprocess.run(["cp", "-a", str(old), str(new)], capture_output=True, text=True)
    if r.returncode != 0:
        return fail(f"cp -a {old} {new}: {r.stderr.strip()[:300]}")
    a_t, b_t = tree(old), tree(new)
    if a_t != b_t:
        diff = sorted(k for k in set(a_t) | set(b_t) if a_t.get(k) != b_t.get(k))
        return fail(f"the copy differs from {old} at {len(diff)} path(s): {', '.join(diff[:10])}")
    crts = sum(1 for k in a_t if k.endswith(".crt"))
    print(f"carry OK: {len(a_t)} entries, {crts} certificate(s), owner, group and mode identical to {old}")
    return 0


# --- probe -------------------------------------------------------------------------------------------------------------
def handshake(addr: str, port: int, host: str, cafile: str | None) -> dict:
    ctx = ssl.create_default_context(cafile=cafile) if cafile else ssl.create_default_context()
    with socket.create_connection((addr, port), timeout=5) as raw:
        with ctx.wrap_socket(raw, server_hostname=host) as tls:  # verifies the chain AND the name (SNI = host)
            return tls.getpeercert()


def cmd_probe(a: argparse.Namespace) -> int:
    deadline = time.time() + a.wait
    bad = []
    for host in a.hosts:
        while True:
            try:
                cert = handshake(a.addr, a.port, host, a.cafile)
                left = (ssl.cert_time_to_seconds(cert["notAfter"]) - time.time()) / DAY
                if left <= a.min_days:
                    raise ValueError(f"served certificate expires {cert['notAfter']} ({left:.1f} days)")
                print(f"  {host}: handshake OK on {a.addr}:{a.port} · until {cert['notAfter']} ({left:.0f} days)")
                break
            except (OSError, ssl.SSLError, ValueError) as e:
                if time.time() >= deadline:
                    why = getattr(e, "verify_message", None) or getattr(e, "reason", None) or str(e)
                    bad.append(f"{host}: {type(e).__name__}: {why}")
                    print(f"  {host}: NO VALID TLS on {a.addr}:{a.port} — {why}")
                    break
                time.sleep(1)
    if bad:
        return fail("; ".join(bad))
    print(f"probe OK: {len(a.hosts)} host(s) answer with a valid certificate")
    return 0


# --- throwaway ---------------------------------------------------------------------------------------------------------
TW_PREFIX = "tailor-0388-"   # the throwaway's temp dirs and containers carry the pid of the run that made them


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def sweep_stale(docker: list[str]) -> None:
    """DOD-3 L-5: a run killed by SIGKILL or a dropped ssh never reaches its `finally`, and left a root-owned copy of the
    PRIVATE KEYS in the temp dir and a container running. Every run first removes what a dead run left: a
    tailor-0388-<pid>-* dir or a tailor-0388-tls-<pid> container whose pid is gone (and a dir in the old, pid-less
    naming once it is an hour old). A live run's are left alone."""
    for p in Path(tempfile.gettempdir()).glob(TW_PREFIX + "*"):
        m = re.match(re.escape(TW_PREFIX) + r"(\d+)-", p.name)
        stale = (not _pid_alive(int(m.group(1)))) if m else (time.time() - p.stat().st_mtime > 3600)
        if stale and p.is_dir() and not p.is_symlink():
            shutil.rmtree(p, ignore_errors=True)
    r = subprocess.run(docker + ["ps", "-a", "--filter", f"name={TW_PREFIX}tls-", "--format", "{{.Names}}"],
                       capture_output=True, text=True)
    for n in r.stdout.split() if r.returncode == 0 else []:
        m = re.fullmatch(re.escape(TW_PREFIX) + r"tls-(\d+)", n)
        if m and not _pid_alive(int(m.group(1))):
            subprocess.run(docker + ["rm", "-f", n], capture_output=True)


def _exit_on_signal(signum, _frame):  # SIGTERM / SIGHUP (an ssh hang-up) → SystemExit, so `finally` cleans up
    raise SystemExit(128 + signum)


def cmd_throwaway(a: argparse.Namespace) -> int:
    """NEW's Caddy (its image, its rendered Caddyfile) on a COPY of the carried store, in a container with NO network:
    nothing binds a host port (OLD still owns 443), no ACME request leaves the box, and nothing it writes reaches NEW's
    real store. The probe runs in a second container that shares its network namespace. The copy of the store (keys
    included) lives in a 0700 temp dir that every exit path removes (L-5)."""
    me = Path(__file__).resolve()
    name = f"{TW_PREFIX}tls-{os.getpid()}"
    docker = ["docker"]
    sweep_stale(docker)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, _exit_on_signal)
    tmp = Path(tempfile.mkdtemp(prefix=f"{TW_PREFIX}{os.getpid()}-"))   # 0700: no one else on the box reads the keys
    try:
        r = subprocess.run(["cp", "-a", a.store, str(tmp / "data")], capture_output=True, text=True)
        if r.returncode != 0:
            return fail(f"could not copy {a.store} for the throwaway: {r.stderr.strip()[:300]}")
        r = subprocess.run(docker + ["run", "-d", "--name", name, "--network", "none",
                                     "-v", f"{Path(a.caddyfile).resolve()}:/etc/caddy/Caddyfile:ro",
                                     "-v", f"{tmp / 'data'}:/data", a.caddy_image],
                           capture_output=True, text=True)
        if r.returncode != 0:
            return fail(f"the throwaway Caddy did not start: {r.stderr.strip()[:300]}")
        mounts = ["-v", f"{me}:/tmp/tls-gate.py:ro"]
        probe = ["python", "/tmp/tls-gate.py", "probe", "127.0.0.1", "443", *a.hosts,
                 "--wait", str(a.wait), "--min-days", str(a.min_days)]
        if a.cafile:
            mounts += ["-v", f"{Path(a.cafile).resolve()}:/tmp/tls-gate-ca.pem:ro"]
            probe += ["--cafile", "/tmp/tls-gate-ca.pem"]
        r = subprocess.run(docker + ["run", "--rm", "--network", f"container:{name}", *mounts,
                                     "--entrypoint", probe[0], a.probe_image, *probe[1:]],
                           capture_output=True, text=True)
        sys.stdout.write(r.stdout)
        if r.returncode != 0:
            logs = subprocess.run(docker + ["logs", "--tail", "15", name], capture_output=True, text=True)
            tail = [ln for ln in (logs.stdout + logs.stderr).splitlines() if '"level":"error"' in ln][-3:]
            for ln in tail:
                print(f"  caddy: {ln[:240]}")
            return fail(f"NEW's Caddy, on the carried store, does not serve valid TLS: {r.stderr.strip()[-400:]}")
        print(f"throwaway OK: NEW's Caddy ({a.caddy_image}) on the carried store answers {len(a.hosts)} host(s)")
        return 0
    finally:
        subprocess.run(docker + ["rm", "-f", name], capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)


def main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="tls-gate.py", description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    h = sub.add_parser("hosts")
    h.add_argument("--caddyfile", required=True)
    s = sub.add_parser("store")
    s.add_argument("data")
    s.add_argument("hosts", nargs="+")
    s.add_argument("--min-days", type=float, default=7)
    c = sub.add_parser("carry")
    c.add_argument("old")
    c.add_argument("new")
    pr = sub.add_parser("probe")
    pr.add_argument("addr")
    pr.add_argument("port", type=int)
    pr.add_argument("hosts", nargs="+")
    pr.add_argument("--cafile")
    pr.add_argument("--wait", type=float, default=0)
    pr.add_argument("--min-days", type=float, default=7)
    t = sub.add_parser("throwaway")
    t.add_argument("--caddyfile", required=True)
    t.add_argument("--caddy-image", required=True)
    t.add_argument("--probe-image", required=True)
    t.add_argument("--store", required=True)
    t.add_argument("--cafile", help="the CA bundle the probe trusts (default on a box: /etc/ssl/certs/ca-certificates.crt)")
    t.add_argument("--wait", type=float, default=30)
    t.add_argument("--min-days", type=float, default=7)
    t.add_argument("hosts", nargs="+")
    a = p.parse_args(argv)
    for host in getattr(a, "hosts", []) or []:
        if not HOST_RE.match(host):
            return fail(f"not a host name: {host!r}")
    return {"hosts": cmd_hosts, "store": cmd_store, "carry": cmd_carry, "probe": cmd_probe,
            "throwaway": cmd_throwaway}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
