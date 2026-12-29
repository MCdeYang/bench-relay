import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function listen(server, target) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    const options = typeof target === 'string'
      ? { path: target, exclusive: true }
      : { host: '127.0.0.1', port: target, exclusive: true };
    server.listen(options, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

function endpointFor(com, directory) {
  const dirHash = crypto.createHash('sha256').update(path.resolve(directory)).digest('hex').slice(0, 16);
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\benchrelay-${dirHash}-${com}`;
  }
  const localSock = path.join(directory, `${com}.sock`);
  if (Buffer.byteLength(localSock) < 96) return localSock;
  return path.join(os.tmpdir(), `benchrelay-${dirHash}-${com}.sock`);
}

async function requestOld(endpoint, marker) {
  let data;
  try { data = JSON.parse(await fs.readFile(marker, 'utf8')); }
  catch { return 'missing-marker'; }
  const target = data.endpoint ?? data.port;
  if (!target || !/^[0-9a-f]{64}$/.test(data.secret || '')) return 'invalid-marker';
  return await new Promise(resolve => {
    const socket = typeof target === 'string'
      ? net.connect(target)
      : net.connect(target, '127.0.0.1');
    let outcome = 'sent';
    socket.setTimeout(1500, () => { outcome = 'timeout'; socket.destroy(); });
    socket.on('error', err => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') outcome = 'dead';
    });
    socket.on('connect', () => socket.write(data.secret + '\n'));
    socket.on('data', () => {});
    socket.on('close', () => resolve(outcome));
  });
}

export async function claim(com, directory, onReplace, timeoutMs = 12000) {
  const validCom = /^COM[1-9]\d{0,3}$/.test(com) && Number(com.slice(3)) <= 4096;
  const validNamed = /^(?:TELNET|SSH)_[A-Za-z0-9._-]{1,96}$/.test(com);
  if (!validCom && !validNamed) throw Error('Invalid port');
  const endpoint = endpointFor(com, directory);
  const marker = path.join(directory, `${com}.json`);
  const secret = crypto.randomBytes(32).toString('hex');
  const deadline = Date.now() + timeoutMs;
  await fs.mkdir(directory, { recursive: true });
  while (Date.now() < deadline) {
    let replacing = false;
    const sockets = new Set();
    const server = net.createServer(socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.setTimeout(3000, () => socket.destroy());
      let input = '';
      socket.on('data', async bytes => {
        input += bytes.toString('utf8');
        if (input.length > 128) return socket.destroy();
        if (!input.includes('\n')) return;
        if (input.trim() !== secret || replacing) return socket.destroy();
        replacing = true;
        try {
          await onReplace();
          socket.end('released\n');
          server.close();
        } catch {
          replacing = false;
          socket.end('not released\n');
        }
      });
    });
    try {
      await listen(server, endpoint);
      try {
        await fs.writeFile(marker, JSON.stringify({ endpoint, secret }), { mode: 0o600 });
      } catch (err) {
        server.close();
        throw err;
      }
      return {
        async release() {
          try {
            const saved = JSON.parse(await fs.readFile(marker, 'utf8'));
            if (saved.secret === secret) await fs.unlink(marker);
          } catch {}
          for (const socket of sockets) socket.destroy();
          await new Promise(resolve => server.close(() => resolve()));
          if (process.platform !== 'win32') {
            await fs.unlink(endpoint).catch(() => {});
          }
        }
      };
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
      const state = await requestOld(endpoint, marker);
      if (process.platform !== 'win32' && state === 'dead') {
        await fs.unlink(endpoint).catch(() => {});
      }
      await delay(50);
    }
  }
  throw Error('Existing session could not be safely replaced');
}
