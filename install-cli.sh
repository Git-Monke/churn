#!/bin/sh
# Install churn-cli, the client for a churn server, from GitHub Releases.
#
#   curl -fsSL https://raw.githubusercontent.com/git-monke/churn/main/install-cli.sh | sh
#
# No root needed: it installs into ~/.local/bin by default. This is the tool
# you (or an agent) use to search, request and download on a churn server; the
# server itself is installed with install.sh + `sudo churn`.
#
# Overrides:
#   CHURN_REPO=owner/repo           GitHub repository to download from
#   CHURN_VERSION=0.3.7             release to install (default: latest)
#   CHURN_CLI_INSTALL_DIR=/usr/bin  destination directory (default: ~/.local/bin)

set -eu

REPO="${CHURN_REPO:-git-monke/churn}"
VERSION="${CHURN_VERSION:-latest}"
INSTALL_DIR="${CHURN_CLI_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
    printf 'install-cli.sh: %s\n' "$*" >&2
    exit 1
}

case "$(uname -s)" in
    Linux) os="unknown-linux-musl" ;;
    Darwin) os="apple-darwin" ;;
    *) fail "churn-cli is available for Linux and macOS only" ;;
esac

case "$(uname -m)" in
    x86_64 | amd64) arch="x86_64" ;;
    aarch64 | arm64) arch="aarch64" ;;
    *) fail "unsupported architecture: $(uname -m)" ;;
esac
target="${arch}-${os}"

command -v curl >/dev/null 2>&1 || fail "curl is required"

if [ "$VERSION" = "latest" ]; then
    release_path="latest/download"
else
    release_path="download/v${VERSION#v}"
fi
base="https://github.com/${REPO}/releases/${release_path}"
asset="churn-cli-${target}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

printf 'Downloading %s ...\n' "$asset"
curl -fL --proto '=https' --tlsv1.2 -o "$tmp/$asset" "$base/$asset"
curl -fL --proto '=https' --tlsv1.2 -o "$tmp/$asset.sha256" "$base/$asset.sha256"

if command -v sha256sum >/dev/null 2>&1; then
    (cd "$tmp" && sha256sum -c "$asset.sha256")
elif command -v shasum >/dev/null 2>&1; then
    (cd "$tmp" && shasum -a 256 -c "$asset.sha256")
else
    fail "sha256sum or shasum is required to verify the download"
fi

mkdir -p "$INSTALL_DIR"
install -m 0755 "$tmp/$asset" "$INSTALL_DIR/churn-cli"

printf '\nInstalled %s/churn-cli\n' "$INSTALL_DIR"
case ":${PATH}:" in
    *":${INSTALL_DIR}:"*) ;;
    *) printf 'Note: %s is not on your PATH; add it, e.g.\n  export PATH="%s:$PATH"\n' "$INSTALL_DIR" "$INSTALL_DIR" ;;
esac
printf '\nNext:\n  churn-cli set-server http://<your-churn-server>:<port>\n  churn-cli login <username>\n'
printf 'Using an agent? Have it run: churn-cli agent-brief\n'
