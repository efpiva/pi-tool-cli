import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, matchesGlob, resolve } from 'node:path';
export function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function patterns(value, key) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value) || value.some(s => typeof s !== 'string' || !s.trim() || /[\r\n]/.test(s))) {
        throw new Error(`${key} must be an array of nonempty single-line strings`);
    }
    return value;
}
export async function loadConfig(agentDir, override = process.env.PI_TOOL_CLI_CONFIG) {
    let settings;
    // An override replaces the entire package config, not Pi's settings.
    if (override === undefined) {
        const text = await readFile(join(agentDir, 'settings.json'), 'utf8').catch((error) => {
            if (error.code !== 'ENOENT')
                throw error;
            return '{}';
        });
        const parsed = JSON.parse(text);
        if (!isRecord(parsed))
            throw new Error('Pi settings must be an object');
        settings = parsed['pi-tool-cli'] ?? {};
    }
    else {
        settings = JSON.parse(override);
    }
    if (!isRecord(settings))
        throw new Error('pi-tool-cli config must be an object');
    const { hide, keep, socketDir = join(homedir(), '.pi-tool-cli', 'run'), stripSystemPromptSections } = settings;
    if (typeof socketDir !== 'string' || !socketDir.trim())
        throw new Error('socketDir must be a nonempty path');
    return {
        hide: patterns(hide, 'hide'),
        keep: patterns(keep, 'keep'),
        stripSystemPromptSections: patterns(stripSystemPromptSections, 'stripSystemPromptSections'),
        socketDir: resolve(socketDir.startsWith('~/') ? join(homedir(), socketDir.slice(2)) : socketDir),
    };
}
function matches(name, glob) {
    return name === glob || matchesGlob(name, glob);
}
export function toolPolicy(config) {
    const kept = (name) => config.keep.some(glob => matches(name, glob));
    const hidden = (name) => !kept(name) && config.hide.some(glob => matches(name, glob));
    return {
        hidden,
        active: (active, available) => [
            ...new Set([...active.filter(name => !hidden(name)), ...Array.from(available).filter(kept)]),
        ],
    };
}
