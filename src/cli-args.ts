import { isRecord } from './config.js';

export function argumentObject(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value)) throw new Error('Tool arguments must be a JSON object');
  return value;
}

export function optionValue(args: string[], option: string): string {
  const value = args.shift();
  if (value === undefined || value.startsWith('--')) throw new Error(`${option} requires a value`);
  return value;
}

function schemaTypes(schema: unknown): Set<string> {
  const types = new Set<string>();
  if (!isRecord(schema)) return types;
  if (typeof schema.type === 'string') types.add(schema.type);
  if (Array.isArray(schema.type)) for (const type of schema.type) if (typeof type === 'string') types.add(type);
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const alternatives = schema[key];
    if (Array.isArray(alternatives)) for (const item of alternatives) for (const type of schemaTypes(item)) types.add(type);
  }
  if ('const' in schema && schema.const !== undefined) types.add(typeof schema.const);
  if (Array.isArray(schema.enum)) for (const value of schema.enum) types.add(typeof value);
  return types;
}

export function callFlags(flags: [string, string][], schema: unknown): Record<string, unknown> {
  const properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
  return Object.fromEntries(flags.map(([name, raw]) => {
    const types = schemaTypes(Object.hasOwn(properties, name) ? properties[name] : undefined);
    if (types.has('string') || types.size === 0) return [name, raw];
    const parsed: unknown = JSON.parse(raw);
    const type = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    if (!types.has(type) && !(type === 'number' && types.has('integer') && Number.isInteger(parsed))) {
      throw new Error(`--${name} expects ${[...types].join(' or ')}`);
    }
    return [name, parsed];
  }));
}

export function parseCall(args: string[]) {
  const flags = new Map<string, string>();
  let json: string | undefined;
  let stdin = false;
  let raw = false;
  while (args.length) {
    const option = args.shift()!;
    if (option === '--raw') { raw = true; continue; }
    if (option === '--json') {
      raw = true;
      if (args[0] !== undefined && !args[0].startsWith('--')) {
        if (json !== undefined) throw new Error('Use --json only once for input');
        json = args.shift()!;
      }
      continue;
    }
    if (option === '--stdin') { stdin = true; continue; }
    if (!option.startsWith('--') || option.length === 2) throw new Error(`Unexpected argument: ${option}`);
    const [name, ...inline] = option.slice(2).split('=');
    if (!name || flags.has(name)) throw new Error(`Invalid or repeated flag: ${option}`);
    flags.set(name, inline.length ? inline.join('=') : optionValue(args, option));
  }
  if (Number(json !== undefined) + Number(stdin) + Number(flags.size > 0) > 1) {
    throw new Error('Use only one input mode: --json VALUE, --stdin, or parameter flags');
  }
  return { flags: [...flags], json, stdin, raw };
}
