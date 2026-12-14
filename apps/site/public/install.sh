#!/bin/sh
# Diatomic installer for macOS and Linux. No Node.js needed: it brings its own.
#
#   curl -fsSL https://diatomic.app/install.sh | sh
#
# What it does, all inside ~/.diatomic (or $DIATOMIC_HOME), with no sudo:
#   1. Downloads the current Node.js LTS from nodejs.org and checks its SHA-256 against the
#      release's SHASUMS256.txt, unless a Node.js 22 or newer is already on your PATH.
#   2. Installs @diatomic-app/cli from npm (npm checks the package's integrity).
#   3. Puts a `diatomic` command in ~/.diatomic/bin and tells you how to add it to your PATH.
#
# Options, as environment variables:
#   DIATOMIC_HOME          where to install (default ~/.diatomic)
#   DIATOMIC_VERSION       CLI version or npm tag (default latest)
#   DIATOMIC_NODE_VERSION  Node.js version to download, e.g. v24.11.0 (default: current LTS)
#   DIATOMIC_OWN_NODE=1    always download Node.js, even if one is on your PATH
#
# To uninstall: rm -rf ~/.diatomic, and remove the PATH line from your shell profile.

set -eu

HOME_DIR="${DIATOMIC_HOME:-$HOME/.diatomic}"
CLI_VERSION="${DIATOMIC_VERSION:-latest}"
NODE_DIST="https://nodejs.org/dist"
MIN_NODE_MAJOR=22

say() { printf '%s\n' "$*"; }
fail() { printf 'diatomic install: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "needs $1, which isn't installed"; }

fetch() {
  # fetch URL FILE
  if command -v curl >/dev/null 2>&1; then curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q --https-only -O "$2" "$1"
  else fail "needs curl or wget"; fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else fail "needs sha256sum or shasum to check the download"; fi
}

platform() {
  os=$(uname -s)
  arch=$(uname -m)
  case "$os" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "this installer is for macOS and Linux. On Windows, use install.ps1: https://diatomic.app/install.ps1" ;;
  esac
  case "$arch" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "unsupported processor: $arch" ;;
  esac
  # Apple silicon running this shell under Rosetta still gets the native build.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    arch=arm64
  fi
  echo "$os-$arch"
}

node_ok() {
  # Is there a Node.js new enough on the PATH?
  command -v node >/dev/null 2>&1 || return 1
  major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  [ "$major" -ge "$MIN_NODE_MAJOR" ]
}

latest_lts() {
  # The newest LTS release, from nodejs.org's release index.
  fetch "$NODE_DIST/index.json" "$TMP/index.json"
  tr '{' '\n' <"$TMP/index.json" | grep '"lts":"' | head -n 1 | sed 's/.*"version":"\([^"]*\)".*/\1/'
}

install_node() {
  target=$(platform)
  version="${DIATOMIC_NODE_VERSION:-}"
  [ -n "$version" ] || version=$(latest_lts)
  case "$version" in v*) ;; *) version="v$version" ;; esac
  name="node-$version-$target"
  say "Downloading Node.js $version ($target)..."
  fetch "$NODE_DIST/$version/$name.tar.gz" "$TMP/$name.tar.gz"
  fetch "$NODE_DIST/$version/SHASUMS256.txt" "$TMP/SHASUMS256.txt"
  want=$(grep " $name.tar.gz\$" "$TMP/SHASUMS256.txt" | cut -d' ' -f1)
  [ -n "$want" ] || fail "no checksum for $name.tar.gz in SHASUMS256.txt"
  got=$(sha256 "$TMP/$name.tar.gz")
  [ "$want" = "$got" ] || fail "Node.js download doesn't match its checksum (wanted $want, got $got)"
  rm -rf "$HOME_DIR/node.new"
  mkdir -p "$HOME_DIR/node.new"
  tar -xzf "$TMP/$name.tar.gz" -C "$HOME_DIR/node.new" --strip-components=1
  rm -rf "$HOME_DIR/node"
  mv "$HOME_DIR/node.new" "$HOME_DIR/node"
  NODE="$HOME_DIR/node/bin/node"
  NPM="$HOME_DIR/node/bin/npm"
}

main() {
  need uname
  need tar
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT INT TERM
  mkdir -p "$HOME_DIR/bin"

  if [ "${DIATOMIC_OWN_NODE:-0}" != 1 ] && node_ok && command -v npm >/dev/null 2>&1; then
    NODE=$(command -v node)
    NPM=$(command -v npm)
    say "Using your Node.js $(node --version)."
  else
    install_node
  fi

  say "Installing @diatomic-app/cli@$CLI_VERSION..."
  # Into Diatomic's own folder, so it needs no sudo and leaves global packages alone.
  PATH="$(dirname "$NODE"):$PATH" "$NPM" install --global --prefix "$HOME_DIR/cli" \
    --no-fund --no-audit --loglevel=error "@diatomic-app/cli@$CLI_VERSION"

  # The command runs the CLI with the Node.js it was installed with.
  cat >"$HOME_DIR/bin/diatomic" <<EOF
#!/bin/sh
# So \`diatomic setup\` points agents at this command, not at npx.
export DIATOMIC_LAUNCHER="$HOME_DIR/bin/diatomic"
exec "$NODE" "$HOME_DIR/cli/lib/node_modules/@diatomic-app/cli/dist/main.js" "\$@"
EOF
  chmod +x "$HOME_DIR/bin/diatomic"
  installed=$("$HOME_DIR/bin/diatomic" --version 2>/dev/null || echo "")
  [ -n "$installed" ] || fail "installed, but \`diatomic --version\` didn't run"

  say ""
  say "Diatomic $installed is installed in $HOME_DIR."
  case ":$PATH:" in
    *":$HOME_DIR/bin:"*) say "Run \`diatomic\` in a project folder to start." ;;
    *)
      profile="$HOME/.profile"
      case "${SHELL:-}" in
        */zsh) profile="$HOME/.zshrc" ;;
        */bash) [ "$(uname -s)" = Darwin ] && profile="$HOME/.bash_profile" || profile="$HOME/.bashrc" ;;
        */fish) profile="$HOME/.config/fish/config.fish" ;;
      esac
      say "Add it to your PATH, then open a new terminal:"
      say ""
      case "$profile" in
        *config.fish) say "  echo 'fish_add_path $HOME_DIR/bin' >> $profile" ;;
        *) say "  echo 'export PATH=\"$HOME_DIR/bin:\$PATH\"' >> $profile" ;;
      esac
      say ""
      say "Then run \`diatomic\` in a project folder to start."
      ;;
  esac
}

main "$@"
