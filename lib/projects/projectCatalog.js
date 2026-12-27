// Spotlight: local project launcher (`p ` prefix)
// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {normalizeText} from '../windows/windowCatalog.js';

const EDITOR_CANDIDATES = ['antigravity', 'code', 'zed', 'cursor', 'xdg-open'];
const TERMINAL_CANDIDATES = ['kgx', 'ptyxis', 'gnome-terminal', 'ghostty', 'kitty', 'alacritty'];

function expandHome(dirPath) {
    if (!dirPath)
        return GLib.build_filenamev([GLib.get_home_dir(), 'Proyectos']);
    if (dirPath === '~')
        return GLib.get_home_dir();
    if (dirPath.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), dirPath.slice(2)]);
    return dirPath;
}

export function resolveEditor(pref = 'auto') {
    if (pref && pref !== 'auto') {
        const found = GLib.find_program_in_path(pref);
        if (found)
            return found;
    }
    for (const candidate of EDITOR_CANDIDATES) {
        const found = GLib.find_program_in_path(candidate);
        if (found)
            return found;
    }
    return 'xdg-open';
}

export function resolveTerminal() {
    for (const candidate of TERMINAL_CANDIDATES) {
        const found = GLib.find_program_in_path(candidate);
        if (found)
            return candidate;
    }
    return null;
}

export function listProjects(projectsDir, query = '') {
    const rootPath = expandHome(projectsDir);
    const rootFile = Gio.File.new_for_path(rootPath);
    if (!rootFile.query_exists(null))
        return [];

    const terms = normalizeText(query).trim().split(/\s+/).filter(Boolean);
    const results = [];
    let enumerator = null;
    try {
        enumerator = rootFile.enumerate_children(
            'standard::name,standard::type,time::modified',
            Gio.FileQueryInfoFlags.NONE,
            null,
        );
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                continue;
            const name = info.get_name();
            if (name.startsWith('.') || name === 'node_modules')
                continue;
            if (terms.length > 0) {
                const normName = normalizeText(name);
                if (!terms.every(t => normName.includes(t)))
                    continue;
            }
            const fullPath = GLib.build_filenamev([rootPath, name]);
            const mtime = info.get_attribute_uint64('time::modified');
            const isGit = Gio.File.new_for_path(GLib.build_filenamev([fullPath, '.git'])).query_exists(null);
            results.push({
                id: `project:${fullPath}`,
                name,
                path: fullPath,
                mtime,
                isGit,
                subtitle: isGit ? `${rootPath}/${name} · git` : `${rootPath}/${name}`,
            });
        }
    } catch (e) {
        console.error(`[Spotlight] Failed to list projects in ${rootPath}: ${e.message}`);
    } finally {
        enumerator?.close(null);
    }

    results.sort((a, b) => b.mtime - a.mtime);
    return results;
}

export function openProjectInEditor(projectPath, editorPref = 'auto') {
    const editor = resolveEditor(editorPref);
    try {
        Gio.Subprocess.new([editor, projectPath], Gio.SubprocessFlags.NONE);
    } catch (e) {
        console.error(`[Spotlight] Failed to open project with ${editor}: ${e.message}`);
    }
}

export function openProjectInTerminal(projectPath) {
    const term = resolveTerminal();
    if (!term)
        return false;
    try {
        let argv;
        if (term === 'kgx' || term === 'ptyxis' || term === 'gnome-terminal')
            argv = [term, `--working-directory=${projectPath}`];
        else if (term === 'kitty')
            argv = [term, '--directory', projectPath];
        else if (term === 'alacritty')
            argv = [term, '--working-directory', projectPath];
        else if (term === 'ghostty')
            argv = [term, `--working-directory=${projectPath}`];
        else
            argv = [term];
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        return true;
    } catch (e) {
        console.error(`[Spotlight] Failed to open terminal ${term}: ${e.message}`);
        return false;
    }
}

export function openProjectInFiles(projectPath) {
    try {
        Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(projectPath).get_uri(), null);
    } catch (e) {
        console.error(`[Spotlight] Failed to open files for ${projectPath}: ${e.message}`);
    }
}
