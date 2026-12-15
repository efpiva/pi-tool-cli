import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, matchesGlob, resolve } from 'node:path';

export type Config = {
  hide: string[];
  keep: string[];
  stripSystemPromptSections: string[];
  socketDir: string;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function patterns(value: unknown, key: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(s => typeof s !== 'string' || !s.trim() || /[\r\n]/.test(s))) {
    throw new Error(`${key} must be an array of nonempty single-line strings`);
  }
  return value;
}

export async function loadConfig(agentDir: string, override = process.env.PI_TOOL_CLI_CONFIG): Promise<Config> {
  let settings: unknown;
  // An override replaces the entire package config, not Pi's settings.
  if (override === undefined) {
    const text = await readFile(join(agentDir, 'settings.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) throw new Error('Pi settings must be an object');
    settings = parsed['pi-tool-cli'] ?? {};
  } else {
    settings = JSON.parse(override);
  }
  if (!isRecord(settings)) throw new Error('pi-tool-cli config must be an object');
  const { hide, keep, socketDir = join(homedir(), '.pi-tool-cli', 'run'), stripSystemPromptSections } = settings;
  if (typeof socketDir !== 'string' || !socketDir.trim()) throw new Error('socketDir must be a nonempty path');
  return {
    hide: patterns(hide, 'hide'),
    keep: patterns(keep, 'keep'),
    stripSystemPromptSections: patterns(stripSystemPromptSections, 'stripSystemPromptSections'),
    socketDir: resolve(socketDir.startsWith('~/') ? join(homedir(), socketDir.slice(2)) : socketDir),
  };
}

function matches(name: string, glob: string): boolean {
  return name === glob || matchesGlob(name, glob);
}

export function toolPolicy(config: Pick<Config, 'hide' | 'keep'>) {
  const kept = (name: string) => config.keep.some(glob => matches(name, glob));
  const hidden = (name: string) => !kept(name) && config.hide.some(glob => matches(name, glob));
  return {
    hidden,
    active: (active: string[], available: Iterable<string>) => [
      ...new Set([...active.filter(name => !hidden(name)), ...Array.from(available).filter(kept)]),
    ],
  };
}
