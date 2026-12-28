// Spotlight: async Gio.Subprocess runner for AI CLI providers
// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {
    PROVIDERS,
    buildAgyPersistentCommand,
    buildProviderCommand,
    buildTerminalResumeArgs,
    detectAuthPrompt,
    extractAuthUrl,
    formatAgyStreamInput,
    getProviderById,
    parseProviderLine,
} from './providers.js';
import {resolveTerminal} from '../projects/projectCatalog.js';

const MAX_STDERR_CHARS = 4096;

function getFallbackBinDirs() {
    const home = GLib.get_home_dir();
    return [
        GLib.build_filenamev([home, '.local', 'bin']),
        GLib.build_filenamev([home, '.bun', 'bin']),
        GLib.build_filenamev([home, '.npm-global', 'bin']),
        '/usr/local/bin',
    ];
}

export function resolveProviderBinary(providerId) {
    const provider = getProviderById(providerId);
    const inPath = GLib.find_program_in_path(provider.binary);
    if (inPath)
        return inPath;

    for (const dir of getFallbackBinDirs()) {
        const candidate = GLib.build_filenamev([dir, provider.binary]);
        if (GLib.file_test(candidate, GLib.FileTest.IS_EXECUTABLE))
            return candidate;
    }
    return null;
}

export function detectProviders() {
    return PROVIDERS.map(p => ({
        ...p,
        binaryPath: resolveProviderBinary(p.id),
    }));
}

function buildEnhancedPath() {
    const current = GLib.getenv('PATH') ?? '/usr/bin:/bin';
    const parts = current.split(':').filter(Boolean);
    const set = new Set(parts);
    for (const dir of getFallbackBinDirs()) {
        if (!set.has(dir)) {
            parts.push(dir);
            set.add(dir);
        }
    }
    return parts.join(':');
}

export function applySessionEnv(launcher) {
    launcher.setenv('PATH', buildEnhancedPath(), true);
    launcher.set_cwd(GLib.get_home_dir());
    // Forward the real user session bus in nested dbus-run-session devkit runs so
    // CLIs can still reach gnome-keyring-daemon.
    const runtimeBus = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'bus']);
    if (GLib.file_test(runtimeBus, GLib.FileTest.EXISTS)) {
        const realBusAddr = `unix:path=${runtimeBus}`;
        if (GLib.getenv('DBUS_SESSION_BUS_ADDRESS') !== realBusAddr)
            launcher.setenv('DBUS_SESSION_BUS_ADDRESS', realBusAddr, true);
    }
}

function attachStreamReaders({
    providerId,
    proc,
    cancellable,
    stdinPipe,
    stdinClosed,
    onEvent,
    onTurnComplete = null,
    onClose,
}) {
    const stdoutStream = new Gio.DataInputStream({
        base_stream: proc.get_stdout_pipe(),
        close_base_stream: true,
    });
    const stderrStream = new Gio.DataInputStream({
        base_stream: proc.get_stderr_pipe(),
        close_base_stream: true,
    });

    let stderrBuf = '';
    let stdoutDone = false;
    let stderrDone = false;
    let procDone = false;
    let procOk = false;
    let exitError = null;
    let cancelled = false;
    let closed = false;
    let authPending = false;

    const maybeFinish = () => {
        if (closed || cancelled || !stdoutDone || !stderrDone || !procDone)
            return;
        closed = true;
        onClose?.({
            ok: procOk,
            exitError,
            stderr: stderrBuf.trim(),
        });
    };

    const handleNonJsonLine = line => {
        if (detectAuthPrompt(line)) {
            authPending = true;
            onEvent?.({authRequired: true, authUrl: extractAuthUrl(line)});
            return true;
        }
        if (authPending) {
            const url = extractAuthUrl(line);
            if (url) {
                onEvent?.({authRequired: true, authUrl: url});
                return true;
            }
        }
        return false;
    };

    const readNextStdout = () => {
        if (cancelled)
            return;
        stdoutStream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, res) => {
            if (cancelled)
                return;
            let line = null;
            try {
                [line] = stream.read_line_finish_utf8(res);
            } catch (e) {
                stdoutDone = true;
                if (!cancelled && !exitError)
                    exitError = e.message;
                maybeFinish();
                return;
            }
            if (line === null) {
                stdoutDone = true;
                maybeFinish();
                return;
            }
            const parsed = parseProviderLine(providerId, line);
            if (parsed) {
                if (authPending && (parsed.delta || parsed.fullText || parsed.sessionId)) {
                    authPending = false;
                    onEvent?.({authResolved: true});
                }
                onEvent?.(parsed);
                if (onTurnComplete && parsed.done) {
                    onTurnComplete({
                        error: parsed.error || null,
                        fullText: parsed.fullText,
                        sessionId: parsed.sessionId,
                    });
                }
            } else {
                handleNonJsonLine(line);
            }
            readNextStdout();
        });
    };

    const readNextStderr = () => {
        if (cancelled)
            return;
        stderrStream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, res) => {
            if (cancelled)
                return;
            let line = null;
            try {
                [line] = stream.read_line_finish_utf8(res);
            } catch {
                stderrDone = true;
                maybeFinish();
                return;
            }
            if (line === null) {
                stderrDone = true;
                maybeFinish();
                return;
            }
            handleNonJsonLine(line);
            if (stderrBuf.length < MAX_STDERR_CHARS)
                stderrBuf = `${stderrBuf}${line}\n`.slice(0, MAX_STDERR_CHARS);
            readNextStderr();
        });
    };

    proc.wait_check_async(cancellable, (obj, res) => {
        procDone = true;
        if (cancelled)
            return;
        try {
            procOk = obj.wait_check_finish(res);
        } catch (e) {
            procOk = false;
            exitError = e.message;
        }
        maybeFinish();
    });

    readNextStdout();
    readNextStderr();

    const writeLine = text => {
        if (cancelled || closed || stdinClosed || !stdinPipe)
            return false;
        try {
            const bytes = new TextEncoder().encode(`${text}\n`);
            stdinPipe.write_all(bytes, null);
            stdinPipe.flush(null);
            return true;
        } catch (e) {
            console.warn(`[Spotlight] Failed to write to stdin: ${e.message}`);
            return false;
        }
    };

    return {
        writeStdin: writeLine,
        cancel() {
            if (cancelled || closed)
                return;
            cancelled = true;
            cancellable.cancel();
            try {
                proc?.force_exit();
            } catch {
                // Process may have already exited.
            }
        },
    };
}

export function spawnProviderStream({
    providerId,
    binaryPath,
    prompt,
    sessionId = null,
    model = null,
    fastMode = true,
    onEvent,
    onClose,
}) {
    const argv = buildProviderCommand(providerId, {binaryPath, prompt, sessionId, model, fastMode});
    const cancellable = new Gio.Cancellable();
    let proc = null;
    let stdinPipe = null;
    let stdinClosed = false;

    try {
        const launcher = Gio.SubprocessLauncher.new(
            Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_PIPE,
        );
        applySessionEnv(launcher);
        // Prevent headless CLIs from opening browser OAuth tabs that steal focus or hang.
        launcher.setenv('BROWSER', '/bin/false', true);
        proc = launcher.spawnv(argv);
        stdinPipe = proc.get_stdin_pipe();
        // codex exec and opencode run read piped stdin until EOF before starting; keep
        // stdin open only for agy so an OAuth code or follow-up can be sent inline.
        if (providerId !== 'agy') {
            stdinClosed = true;
            try {
                stdinPipe?.close(null);
            } catch {
                // Stdin pipe may already be closed.
            }
        }
    } catch (e) {
        onClose?.({ok: false, exitError: e.message, stderr: ''});
        return {cancel() {}, writeStdin: () => false};
    }

    return attachStreamReaders({
        providerId,
        proc,
        cancellable,
        stdinPipe,
        stdinClosed,
        onEvent,
        onClose,
    });
}

export function spawnAgyPersistentSession({
    binaryPath,
    sessionId = null,
    model = null,
    fastMode = true,
    onEvent,
    onTurnComplete,
    onClose,
}) {
    const argv = buildAgyPersistentCommand({binaryPath, sessionId, model, fastMode});
    const cancellable = new Gio.Cancellable();
    let proc = null;
    let stdinPipe = null;

    try {
        const launcher = Gio.SubprocessLauncher.new(
            Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_PIPE,
        );
        applySessionEnv(launcher);
        launcher.setenv('BROWSER', '/bin/false', true);
        proc = launcher.spawnv(argv);
        stdinPipe = proc.get_stdin_pipe();
    } catch (e) {
        onClose?.({ok: false, exitError: e.message, stderr: ''});
        return {
            sendTurn: () => false,
            writeStdin: () => false,
            cancel() {},
        };
    }

    const handle = attachStreamReaders({
        providerId: 'agy',
        proc,
        cancellable,
        stdinPipe,
        stdinClosed: false,
        onEvent,
        onTurnComplete,
        onClose,
    });

    return {
        sendTurn: prompt => handle.writeStdin(formatAgyStreamInput(prompt)),
        writeStdin: handle.writeStdin,
        cancel: handle.cancel,
    };
}

export function openChatInTerminal(providerId, sessionId = null) {
    const binaryPath = resolveProviderBinary(providerId);
    const term = resolveTerminal();
    if (!binaryPath || !term)
        return false;

    const resumeArgs = buildTerminalResumeArgs(providerId, {binaryPath, sessionId});
    let argv;
    if (term === 'kgx' || term === 'ptyxis' || term === 'gnome-terminal')
        argv = [term, '--', ...resumeArgs];
    else if (term === 'ghostty' || term === 'alacritty')
        argv = [term, '-e', ...resumeArgs];
    else if (term === 'kitty')
        argv = [term, ...resumeArgs];
    else
        return false;

    try {
        const launcher = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.NONE);
        applySessionEnv(launcher);
        launcher.spawnv(argv);
        return true;
    } catch (e) {
        console.error(`[Spotlight] Failed to open AI chat in ${term}: ${e.message}`);
        return false;
    }
}
