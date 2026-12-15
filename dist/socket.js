import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { isRecord } from './config.js';
const REQUEST_LIMIT = 1024 * 1024;
const REPLY_LIMIT = 32 * 1024 * 1024;
export const errorMessage = (error) => error instanceof Error ? error.message : String(error);
export const failure = (error) => ({
    ok: false, content: [{ type: 'text', text: errorMessage(error) }], details: null, isError: true,
});
function checkPath(path) {
    if (!isAbsolute(path) || path.includes('\0') || Buffer.byteLength(path) >= 104) {
        throw new Error('Socket path must be absolute and shorter than 104 bytes');
    }
}
export function socketPath(directory, sessionId, bootId, generation) {
    const name = createHash('sha256').update(`${sessionId}:${bootId}:${generation}`).digest('hex').slice(0, 16);
    return join(directory, `${name}.sock`);
}
async function readFrame(socket, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
        const bytes = chunk;
        const end = bytes.indexOf(10);
        const part = end < 0 ? bytes : bytes.subarray(0, end);
        size += part.length;
        if (size > limit)
            throw new Error(`NDJSON frame exceeds ${limit} bytes`);
        chunks.push(part);
        if (end < 0)
            continue;
        if (end + 1 !== bytes.length)
            throw new Error('Expected one NDJSON frame');
        return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    }
    throw new Error('Connection closed without a complete NDJSON frame');
}
function encodeFrame(value, limit) {
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) > limit)
        throw new Error(`NDJSON frame exceeds ${limit} bytes`);
    return text + '\n';
}
export async function listen(path, handle) {
    checkPath(path);
    const directory = dirname(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o700) {
        throw new Error(`Socket directory must be owned by this user with mode 0700: ${directory}`);
    }
    const clients = new Set();
    const server = createServer({ allowHalfOpen: true }, socket => {
        clients.add(socket);
        const controller = new AbortController();
        socket.on('error', () => socket.destroy());
        socket.once('close', () => { clients.delete(socket); controller.abort(); });
        socket.setTimeout(5000, () => socket.destroy());
        void (async () => {
            let reply;
            try {
                const request = await readFrame(socket, REQUEST_LIMIT);
                socket.setTimeout(0);
                controller.signal.throwIfAborted();
                reply = encodeFrame(await handle(request, controller.signal), REPLY_LIMIT);
            }
            catch (error) {
                reply = encodeFrame(failure(error), REPLY_LIMIT);
            }
            if (!socket.destroyed)
                socket.end(reply);
        })().catch(() => socket.destroy());
    });
    let closing;
    function close() {
        return closing ??= new Promise(done => {
            for (const socket of clients)
                socket.destroy();
            server.close(() => done()); // Node unlinks the Unix socket on close.
        });
    }
    await new Promise((done, reject) => {
        server.once('error', reject);
        server.listen(path, () => { server.off('error', reject); done(); });
    });
    server.on('error', () => { void close(); });
    try {
        await chmod(path, 0o600);
        server.unref();
    }
    catch (error) {
        await close();
        throw error;
    }
    return { close };
}
export async function request(path, value) {
    checkPath(path);
    const frame = encodeFrame(value, REQUEST_LIMIT);
    const socket = createConnection({ path });
    let submitted = false;
    socket.once('connect', () => { submitted = true; socket.write(frame); });
    try {
        const response = await readFrame(socket, REPLY_LIMIT);
        if (!isRecord(response) || typeof response.ok !== 'boolean')
            throw new Error('Invalid reply');
        return response;
    }
    catch (error) {
        const note = submitted ? '; no valid reply after submission (effect unknown)' : '';
        throw new Error(`Socket ${path}: ${errorMessage(error)}${note}`);
    }
    finally {
        socket.destroy();
    }
}
