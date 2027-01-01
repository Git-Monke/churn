//! Executable checks for the VPN shell helpers shared by `vpn-check` and
//! `vpn-status`. The live gate covers the full stack; these pin the pure
//! validation and status-parsing edge cases without Docker.

use std::path::PathBuf;
use std::process::{Command, Output};

fn run_script(body: &str) -> Output {
    let lib = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("torrent/scripts/vpn-lib.sh");
    Command::new("sh")
        .arg("-c")
        .arg(format!(". \"$VPN_LIB\"\n{body}"))
        .env("VPN_LIB", lib)
        .output()
        .expect("run sh")
}

fn assert_success(output: Output) {
    assert!(
        output.status.success(),
        "stdout: {}\nstderr: {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn public_ipv4_check_accepts_public_and_rejects_private_or_malformed() {
    assert_success(run_script(
        r#"
set -eu
for ip in 45.134.142.202 1.1.1.1 223.255.255.255; do
    vpn_is_public_ipv4 "$ip" || { echo "rejected public $ip"; exit 1; }
done
for ip in "" 10.0.0.1 127.0.0.1 172.16.0.1 192.168.1.1 169.254.1.1 \
    100.64.0.1 224.0.0.1 0.0.0.0 01.2.3.4 1.2.3 1.2.3.4.5 256.1.1.1 \
    1.2.3.4x 1..2.3; do
    if vpn_is_public_ipv4 "$ip"; then echo "accepted non-public $ip"; exit 1; fi
done
"#,
    ));
}

#[test]
fn tunnel_status_requires_running_and_clears_on_fetch_failure() {
    assert_success(run_script(
        r#"
set -eu
curl() { printf '{"status":"running"}'; }
vpn_fetch_vpn_status && vpn_tunnel_running || exit 1
curl() { printf '{"status":"stopped"}'; }
vpn_fetch_vpn_status || exit 1
if vpn_tunnel_running; then echo "stopped tunnel accepted"; exit 1; fi
curl() { return 7; }
if vpn_fetch_vpn_status; then echo "failed fetch accepted"; exit 1; fi
if vpn_tunnel_running; then echo "stale running state kept"; exit 1; fi
"#,
    ));
}

#[test]
fn observed_exit_falls_back_only_when_url_not_pinned() {
    assert_success(run_script(
        r#"
set -eu
unset VPN_CHECK_URL || true
curl() {
    for last; do :; done
    case "$last" in
        https://ipinfo.io/json) return 22 ;;
        https://api.ipify.org?format=json) printf '{"ip":"45.134.142.202"}' ;;
        *) return 22 ;;
    esac
}
vpn_fetch_observed_exit || { echo "default fallback failed"; exit 1; }
[ "$VPN_OBSERVED_IP" = "45.134.142.202" ] || exit 1

# JSON body without an ip field is rejected and falls back too.
curl() {
    for last; do :; done
    case "$last" in
        https://ipinfo.io/json) printf '{"status":429}' ;;
        https://api.ipify.org?format=json) printf '{"ip":"45.134.142.202"}' ;;
        *) return 22 ;;
    esac
}
vpn_fetch_observed_exit || { echo "non-ip body fallback failed"; exit 1; }
[ "$VPN_OBSERVED_IP" = "45.134.142.202" ] || exit 1

# Pinned VPN_CHECK_URL must not silently switch endpoints.
VPN_CHECK_URL=https://example.invalid/ip
export VPN_CHECK_URL
curl() { return 22; }
if vpn_fetch_observed_exit; then echo "pinned url fell back"; exit 1; fi
[ -z "$VPN_OBSERVED_IP" ] || exit 1
"#,
    ));
}
