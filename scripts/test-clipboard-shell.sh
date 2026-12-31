#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export BUN_INSTALL_CACHE_DIR="${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}"
if [[ "${TEST_NATIVE:-0}" == 1 ]]; then
    # The local Rust bundle uses the reference highlighter for byte-for-byte parity.
    export TEST_HIGHLIGHTER=highlight
    export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
fi
export HOME="$work/home" XDG_RUNTIME_DIR="$work/runtime" XDG_STATE_HOME="$work/state"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR" "$XDG_STATE_HOME"
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS
export XDG_DATA_HOME="$work/data" XDG_CONFIG_HOME="$work/config" XDG_CACHE_HOME="$work/cache"
bash scripts/install.sh
runtime="$HOME/.local/share/gnome-shell/extensions/spotlight@nin"
export TEST_WORKER="$runtime/worker/worker.js"
if [[ "${TEST_HIGHLIGHTER:-prism-standalone}" == prism-standalone ]]; then
    test ! -e "$runtime/worker/classic.js"
    test ! -e "$runtime/worker/highlight.js.LICENSE"
    gjs -m scripts/test-prism.mjs --standalone "$TEST_WORKER"
elif [[ "${TEST_HIGHLIGHTER:-highlight}" != highlight ]]; then
    gjs -m scripts/test-prism.mjs "$TEST_WORKER"
fi
if [[ "${TEST_NATIVE:-0}" == 1 ]]; then
    cargo build --manifest-path clipboard/native/Cargo.toml --locked --release --target-dir clipboard/native/target
    mv "$runtime/worker" "$work/source"
    export TEST_SOURCE_WORKER="$work/source/worker.js"
    mkdir "$runtime/worker"
    cp "$work/source/"*.LICENSE "$work/source/NOTICE" "$runtime/worker/"
    cp clipboard/native/workerCommand.js "$runtime/clipboard/lib/common/"
    export TEST_WORKER="$runtime/worker/spotlight-worker"
    install -m 755 clipboard/native/target/release/spotlight-worker "$TEST_WORKER"
    node scripts/test-worker.mjs "$TEST_WORKER"
    /usr/bin/python3 scripts/test-worker-parity.py "$TEST_SOURCE_WORKER" "$TEST_WORKER"
    cp "$runtime/schemas/gschemas.compiled" "$runtime/"
    GIO_USE_VFS=local gjs -m scripts/test-storage.mjs "$runtime"
    rm "$runtime/gschemas.compiled"
fi
/usr/bin/python3 scripts/test-import.py
(
    cd "$HOME/.local/share/gnome-shell/extensions/spotlight@nin"
    zip -qr "$work/spotlight.zip" . -x 'schemas/gschemas.compiled'
)
export SHELL_BACKGROUND_IMAGE="$PWD/icons/ai-codex-symbolic.svg"
export SPOTLIGHT_TEST_RECEIVER="$PWD/scripts/test-paste-target.mjs"
export LIBGL_ALWAYS_SOFTWARE=1
check_session() {
    grep -q 'Spotlight shell checks passed' "$1"
    if grep -E 'JS ERROR|Gjs-CRITICAL|Gjs-WARNING.*was disposed|St-CRITICAL|Clutter-CRITICAL|_cogl_framebuffer_add_dependency' "$1"; then
        exit 1
    fi
}
timeout 60s dbus-run-session -- gnome-shell-test-tool --headless \
    --extension "$work/spotlight.zip" "$PWD/scripts/test-clipboard-shell.js" \
    --perf-output "$work/perf.json" 2>&1 | tee "$work/shell.log"
check_session "$work/shell.log"
if [[ "${TEST_MONITORS:-1}" == 2 ]]; then
    export GSETTINGS_BACKEND=keyfile SHELL_PERF_OUTPUT="$work/dual.json"
    gnome-extensions install "$work/spotlight.zip"
    gsettings set org.gnome.shell enabled-extensions "['spotlight@nin']"
    timeout 60s dbus-run-session -- gnome-shell --headless --no-x11 \
        --virtual-monitor 1280x720 --virtual-monitor 1024x600 \
        --wayland-display gnome-shell-test-display --force-animations \
        --automation-script "$PWD/scripts/test-clipboard-shell.js" 2>&1 | tee "$work/dual.log"
    grep -q 'Monitor test' "$work/dual.log"
    check_session "$work/dual.log"
fi
if [[ -n "${TEST_PACKAGE_DIR:-}" ]]; then
    archive=spotlight@nin.zip
    if [[ "${TEST_NATIVE:-0}" == 1 ]]; then
        archive=spotlight-local-rust.zip
    elif [[ "${TEST_HIGHLIGHTER:-prism-standalone}" != prism-standalone ]]; then
        archive="spotlight-test-${TEST_HIGHLIGHTER}.zip"
    fi
    mkdir -p "$TEST_PACKAGE_DIR"
    cp "$work/spotlight.zip" "$TEST_PACKAGE_DIR/$archive"
fi
