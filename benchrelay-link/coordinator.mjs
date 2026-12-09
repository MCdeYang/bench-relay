import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({host:'127.0.0.1', port, exclusive:true}, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

async function requestOld(port, marker) {
  let data;
  try { data = JSON.parse(await fs.readFile(marker, 'utf8')); }
  catch { return; }
  if (data.port !== port || !/^[0-9a-f]{64}$/.test(data.secret || '')) return;
  await new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setTimeout(1500, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('connect', () => socket.write(data.secret + '\n'));
    socket.on('data', () => {});
    socket.on('close', resolve);
  });
}

export async function claim(com, directory, onReplace, timeoutMs=12000) {
  if (!/^COM[1-9]\d{0,3}$/.test(com) || Number(com.slice(3))>4096) throw Error('Invalid port');
  const port=41000+Number(com.slice(3));
  const marker=path.join(directory, com+'.json');
  const secret=crypto.randomBytes(32).toString('hex');
  const deadline=Date.now()+timeoutMs;
  await fs.mkdir(directory, {recursive:true});
  while (Date.now()<deadline) {
    let replacing=false;
    const sockets=new Set();
    const server=net.createServer(socket => {
      sockets.add(socket);
      socket.on('close',()=>sockets.delete(socket));
      socket.setTimeout(3000,()=>socket.destroy());
      let input='';
      socket.on('data', async bytes => {
        input+=bytes.toString('utf8');
        if(input.length>128) return socket.destroy();
        if(!input.includes('\n')) return;
        if(input.trim()!==secret || replacing) return socket.destroy();
        replacing=true;
        try {
          await onReplace();
          socket.end('released\n');
          server.close();
        } catch {
          replacing=false;
          socket.end('not released\n');
        }
      });
    });
    try {
      await listen(server,port);
      try { await fs.writeFile(marker,JSON.stringify({port,secret}),{mode:0o600}); }
      catch (err) { server.close(); throw err; }
      return {
        async release() {
          try {
            const saved=JSON.parse(await fs.readFile(marker,'utf8'));
            if(saved.secret===secret) await fs.unlink(marker);
          } catch {}
          for(const socket of sockets)socket.destroy();
          await new Promise(resolve=>server.close(()=>resolve()));
        }
      };
    } catch (err) {
      if(err.code!=='EADDRINUSE') throw err;
      await requestOld(port,marker);
      await delay(100);
    }
  }
  throw Error('Existing session could not be safely replaced');
}

