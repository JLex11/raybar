// Spotlight: local project launcher (`p ` prefix)
// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {normalizeText} from '../windows/windowCatalog.js';

const EDITOR_CANDIDATES = ['antigravity', 'code', 'zed', 'cursor', 'xdg-open'];
const TERMINAL_CANDIDATES = ['kgx', 'ptyxis', 'gnome-terminal', 'ghostty', 'kitty', 'alacritty'];
const CACHE_TTL_MS = 15000;
const projectCache = new Map();

export function invalidateProjectsCache() {
    projectCache.clear();
}

function filterEntries(entries, query = '') {
    const terms = normalizeText(query).trim().split(/\s+/).filter(Boolean);
    if (terms.length === 0)
        return entries;
    return entries.filter(entry => terms.every(t => entry._normName.includes(t)));
}

function getFreshCache(rootPath) {
    const cached = projectCache.get(rootPath);
    if (!cached)
        return null;
    if (Date.now() - cached.timestamp >= CACHE_TTL_MS) {
        projectCache.delete(rootPath);
        return null;
    }
    return cached.entries;
}

export function filterCachedProjects(projectsDir, query = '') {
    const rootPath = expandHome(projectsDir);
    const cached = getFreshCache(rootPath);
    if (cached === null)
        return null;
    return filterEntries(cached, query);
}

function enumerateChildrenAsync(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.enumerate_children_async(
            'standard::name,standard::type,time::modified',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (obj, res) => {
                try {
                    resolve(obj.enumerate_children_finish(res));
                } catch (e) {
                    reject(e);
                }
            },
        );
    });
}

function nextFilesAsync(enumerator, count, cancellable) {
    return new Promise((resolve, reject) => {
        enumerator.next_files_async(
            count,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (obj, res) => {
                try {
                    resolve(obj.next_files_finish(res));
                } catch (e) {
                    reject(e);
                }
            },
        );
    });
}

function hasGitDirAsync(fullPath, cancellable) {
    const gitFile = Gio.File.new_for_path(GLib.build_filenamev([fullPath, '.git']));
    return new Promise(resolve => {
        gitFile.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (obj, res) => {
                try {
                    obj.query_info_finish(res);
                    resolve(true);
                } catch {
                    resolve(false);
                }
            },
        );
    });
}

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

export async function listProjectsAsync(projectsDir, query = '', cancellable = null) {
    const rootPath = expandHome(projectsDir);
    const cached = getFreshCache(rootPath);
    if (cached !== null)
        return filterEntries(cached, query);

    if (cancellable?.is_cancelled())
        return [];

    const rootFile = Gio.File.new_for_path(rootPath);
    const candidates = [];
    let enumerator = null;
    try {
        enumerator = await enumerateChildrenAsync(rootFile, cancellable);
        while (!cancellable?.is_cancelled()) {
            const infos = await nextFilesAsync(enumerator, 64, cancellable);
            if (!infos || infos.length === 0)
                break;
            for (const info of infos) {
                if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                    continue;
                const name = info.get_name();
                if (name.startsWith('.') || name === 'node_modules')
                    continue;
                candidates.push({
                    name,
                    fullPath: GLib.build_filenamev([rootPath, name]),
                    mtime: info.get_attribute_uint64('time::modified'),
                });
            }
        }
    } catch (e) {
        if (!cancellable?.is_cancelled())
            console.error(`[Spotlight] Failed to list projects in ${rootPath}: ${e.message}`);
        return [];
    } finally {
        enumerator?.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
    }

    if (cancellable?.is_cancelled())
        return [];

    const entries = await Promise.all(candidates.map(async c => {
        const isGit = await hasGitDirAsync(c.fullPath, cancellable);
        return {
            id: `project:${c.fullPath}`,
            name: c.name,
            _normName: normalizeText(c.name),
            path: c.fullPath,
            mtime: c.mtime,
            isGit,
            subtitle: isGit ? `${c.fullPath} · git` : c.fullPath,
        };
    }));

    if (cancellable?.is_cancelled())
        return [];

    entries.sort((a, b) => b.mtime - a.mtime);
    projectCache.set(rootPath, {timestamp: Date.now(), entries});
    return filterEntries(entries, query);
}

export function listProjects(projectsDir, query = '') {
    const rootPath = expandHome(projectsDir);
    const cached = getFreshCache(rootPath);
    if (cached !== null)
        return filterEntries(cached, query);

    const rootFile = Gio.File.new_for_path(rootPath);
    if (!rootFile.query_exists(null))
        return [];

    const entries = [];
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
            const fullPath = GLib.build_filenamev([rootPath, name]);
            const mtime = info.get_attribute_uint64('time::modified');
            const isGit = Gio.File.new_for_path(GLib.build_filenamev([fullPath, '.git'])).query_exists(null);
            entries.push({
                id: `project:${fullPath}`,
                name,
                _normName: normalizeText(name),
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

    entries.sort((a, b) => b.mtime - a.mtime);
    projectCache.set(rootPath, {timestamp: Date.now(), entries});
    return filterEntries(entries, query);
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
