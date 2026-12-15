#!/usr/bin/env node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { argumentObject, callFlags, optionValue, parseCall } from './cli-args.js';
import { isRecord } from './config.js';
import { errorMessage, request } from './socket.js';
const help = `Usage: pi-tool [--socket PATH] COMMAND
  status
  list [--prefix PREFIX] [--all] [--json]
  describe TOOL [--json]
  call TOOL [--json ARGUMENTS | --stdin | --PARAM VALUE ...] [--raw | --json]
  gen-skills [--out DIR] [--group-by-prefix]`;
const printJson = (value) => console.log(JSON.stringify(value, null, 2));
const summary = (description) => description.trim().split(/\r?\n/, 1)[0];
const mimeExtensions = new Map([
    ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
    ['image/bmp', 'bmp'], ['image/svg+xml', 'svg'],
]);
async function printCall(reply, raw) {
    if (raw)
        printJson(reply);
    else {
        let dir;
        let index = 0;
        for (const block of Array.isArray(reply.content) ? reply.content : []) {
            if (!isRecord(block))
                continue;
            if (block.type === 'text' && typeof block.text === 'string') {
                const stream = reply.ok ? process.stdout : process.stderr;
                stream.write(block.text + (block.text.endsWith('\n') ? '' : '\n'));
            }
            else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
                dir ??= await mkdtemp(join(tmpdir(), 'pi-tool-'));
                const path = join(dir, `image-${++index}.${mimeExtensions.get(block.mimeType) ?? 'bin'}`);
                await writeFile(path, Buffer.from(block.data, 'base64'), { mode: 0o600 });
                console.log(path);
            }
        }
    }
    if (!reply.ok || reply.isError === true)
        process.exitCode = 1;
}
async function stdinText() {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > 1024 * 1024)
            throw new Error('Stdin exceeds 1 MiB');
        chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
}
async function generateSkills(tools, out, group) {
    const groups = new Map();
    for (const { name } of tools) {
        const prefix = group ? name.split(/[_-]/, 1)[0].toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 48) : '';
        const skill = prefix ? `pi-tool-${prefix}` : 'pi-tool-bridged';
        const names = groups.get(skill) ?? [];
        names.push(name);
        groups.set(skill, names);
    }
    for (const [skill, names] of groups) {
        const directory = resolve(out, skill);
        await mkdir(directory, { recursive: true });
        const path = join(directory, 'SKILL.md');
        await writeFile(path, `---\nname: ${skill}\ndescription: Use these hidden Pi tools through the live session's pi-tool CLI.\n---\n\nUse \`pi-tool describe TOOL\` for arguments and \`pi-tool call TOOL --json '{...}'\` to run it.\n\n${names.map(name => `- ${JSON.stringify(name)}`).join('\n')}\n`, { flag: 'wx' });
        console.log(path);
    }
}
async function main(args) {
    let path = process.env.PI_TOOL_SOCKET;
    if (args[0] === '--socket') {
        args.shift();
        path = optionValue(args, '--socket');
    }
    const command = args.shift();
    if (!command || command === '--help' || command === '-h') {
        console.log(help);
        return;
    }
    const send = (value) => {
        if (!path)
            throw new Error('PI_TOOL_SOCKET is not set; run in the live Pi session or pass --socket PATH');
        return request(path, value);
    };
    const data = async (value) => {
        const reply = await send(value);
        if (!reply.ok) {
            const text = Array.isArray(reply.content) ? reply.content[0]?.text : undefined;
            throw new Error(typeof text === 'string' ? text : 'Pi rejected the request');
        }
        return reply.data;
    };
    const toolName = () => {
        const name = args.shift();
        if (!name || name.startsWith('--'))
            throw new Error(`${command} requires a tool name`);
        return name;
    };
    switch (command) {
        case 'status': {
            if (args.length)
                throw new Error(`Unexpected argument: ${args[0]}`);
            const status = await data({ op: 'status' });
            console.log(`ok ${status.socket}\n${status.active} active, ${status.hidden} hidden`);
            break;
        }
        case 'list': {
            let prefix = '';
            let all = false;
            let json = false;
            while (args.length) {
                const option = args.shift();
                if (option === '--prefix')
                    prefix = optionValue(args, option);
                else if (option === '--all')
                    all = true;
                else if (option === '--json')
                    json = true;
                else
                    throw new Error(`Unknown option: ${option}`);
            }
            const tools = (await data({ op: 'list', all })).filter(tool => tool.name.startsWith(prefix));
            const rows = tools.map(({ name, description, active, hidden }) => ({ name, description: summary(description), active, hidden }));
            if (json)
                printJson(rows);
            else
                for (const row of rows)
                    console.log(`${row.name}\t${row.description}${all ? `\t${row.hidden ? 'bridged' : row.active ? 'active' : 'inactive'}` : ''}`);
            break;
        }
        case 'describe': {
            const name = toolName();
            const json = args[0] === '--json' && Boolean(args.shift());
            if (args.length)
                throw new Error(`Unknown option: ${args[0]}`);
            const tool = await data({ op: 'describe', name });
            if (json)
                printJson(tool);
            else {
                console.log(`${tool.name}\n${tool.description}`);
                printJson(tool.parameters);
            }
            break;
        }
        case 'call': {
            const name = toolName();
            const input = parseCall(args);
            const parameters = input.stdin ? argumentObject(await stdinText())
                : input.json !== undefined ? argumentObject(input.json)
                    : input.flags.length ? callFlags(input.flags, (await data({ op: 'describe', name })).parameters)
                        : {};
            await printCall(await send({ op: 'call', name, args: parameters }), input.raw);
            break;
        }
        case 'gen-skills': {
            let out = 'skills';
            let group = false;
            while (args.length) {
                const option = args.shift();
                if (option === '--out')
                    out = optionValue(args, option);
                else if (option === '--group-by-prefix')
                    group = true;
                else
                    throw new Error(`Unknown option: ${option}`);
            }
            await generateSkills(await data({ op: 'list' }), out, group);
            break;
        }
        default: throw new Error(`Unknown command: ${command}\n${help}`);
    }
}
// Commands such as `head` may close a pipeline before the entire result is read.
process.stdout.on('error', (error) => {
    if (error.code !== 'EPIPE')
        throw error;
});
await main(process.argv.slice(2)).catch(error => {
    console.error(`pi-tool: ${errorMessage(error)}`);
    process.exitCode = 1;
});
