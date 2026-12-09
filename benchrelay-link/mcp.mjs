import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';

const local = process.env.LOCALAPPDATA;
if (!local) throw Error('LOCALAPPDATA is not set');
const configDir = path.join(local, 'BenchRelayClean');
const sessionsDir = path.join(configDir, 'sessions');
const settingsFile = path.join(configDir, 'settings.json');

async function readAliases() {
  try {
    const cfg = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    return cfg && typeof cfg.aliases === 'object' && cfg.aliases ? cfg.aliases : {};
  } catch {
    return {};
  }
}

async function readSessionRecord(com) {
  const portName = String(com || '').trim().toUpperCase();
  if (!/^COM[1-9]\d{0,3}$/.test(portName) || Number(portName.slice(3)) > 4096) {
    throw Error('Invalid COM port name.');
  }
  const file = path.join(sessionsDir, `${portName}.json`);
  let rec;
  try {
    rec = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    throw Error(`No active BenchRelay session found for ${portName}.`);
  }
  return { com: portName, ...rec };
}

function controlRequest(rec, req, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(rec.controlPort, '127.0.0.1');
    let body = '';
    let done = false;
    function finish(err, data) {
      if (done) return;
      done = true;
      socket.destroy();
      err ? reject(err) : resolve(data);
    }
    socket.setTimeout(timeoutMs, () => finish(Error('Session control timeout.')));
    socket.on('error', () => finish(Error('Session is not responding.')));
    socket.on('connect', () => socket.write(JSON.stringify({ ...req, secret: rec.controlSecret }) + '\n'));
    socket.on('data', chunk => {
      body += chunk.toString('utf8');
      if (body.length > 65536) return finish(Error('Response too large.'));
      if (body.includes('\n')) {
        try {
          const data = JSON.parse(body.slice(0, body.indexOf('\n')));
          if (!data.ok) return finish(Error(data.error || 'Session request failed.'));
          finish(null, data);
        } catch {
          finish(Error('Invalid JSON response from session.'));
        }
      }
    });
    socket.on('close', () => finish(Error('Session closed connection.')));
  });
}

async function listSessions() {
  let files = [];
  try { files = await fs.readdir(sessionsDir); } catch { return []; }
  const aliases = await readAliases();
  const coms = files
    .map(f => f.match(/^(COM[1-9]\d{0,3})\.json$/i)?.[1]?.toUpperCase())
    .filter(Boolean)
    .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  const items = await Promise.all(coms.map(async com => {
    try {
      const rec = await readSessionRecord(com);
      const st = await controlRequest(rec, { action: 'status' }, 500);
      return {
        com,
        alias: aliases[com] || '',
        baud: st.baud,
        connected: st.connected,
        mode: st.mode,
        watchers: st.watchers,
        launchMode: st.launchMode,
        lastError: st.lastError || ''
      };
    } catch {
      return null;
    }
  }));
  return items.filter(Boolean);
}

function stripAnsiCodes(text) {
  return String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

async function readSerialOutput(com, bytes = 8192, stripAnsi = true) {
  const rec = await readSessionRecord(com);
  const res = await controlRequest(rec, { action: 'tail', bytes });
  const text = stripAnsi ? stripAnsiCodes(res.text) : res.text;
  return {
    com: rec.com,
    connected: res.connected,
    mode: res.mode,
    bytes: res.bytes,
    text
  };
}

async function sendSerialInput(com, text, appendNewline = false, waitMs = 300) {
  if (typeof text !== 'string' || !text.length) throw Error('text must be a non-empty string.');
  const rec = await readSessionRecord(com);
  const st = await controlRequest(rec, { action: 'status' });
  if (!st.connected) throw Error(`${rec.com} bridge is not connected to the physical port.`);
  if (st.mode !== 'readwrite') {
    throw Error(`${rec.com} is currently read-only. Ask the engineer to authorize read-write in BenchRelay Link UI or press Ctrl+G.`);
  }
  const payload = appendNewline ? `${text}\r` : text;
  const wait = Math.min(3000, Math.max(50, Number(waitMs) || 300));
  return await new Promise((resolve, reject) => {
    const socket = net.connect(rec.port, '127.0.0.1');
    let captured = '';
    let settled = false;
    function done(err, out) {
      if (settled) return;
      settled = true;
      socket.destroy();
      err ? reject(err) : resolve(out);
    }
    socket.setTimeout(wait + 1000, () => done(null, { sentBytes: Buffer.byteLength(payload), output: stripAnsiCodes(captured) }));
    socket.on('error', e => done(Error(`Failed to connect sharing socket: ${e.message}`)));
    socket.on('data', chunk => {
      captured += chunk.toString('utf8');
      if (captured.length > 32768) captured = captured.slice(-32768);
    });
    socket.on('connect', () => {
      socket.write(`${rec.secret}\n${payload}`);
      setTimeout(() => done(null, { sentBytes: Buffer.byteLength(payload), output: stripAnsiCodes(captured) }), wait);
    });
  });
}

const TOOLS = [
  {
    name: 'list_serial_sessions',
    description: 'List active BenchRelay Link serial bridge sessions, including COM port, user alias, baud rate, connection status, and read-only/read-write authorization mode.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_serial_output',
    description: 'Read recent serial console output from the in-memory ring buffer of an active BenchRelay Link session (always allowed in read-only mode; never reads disk logs).',
    inputSchema: {
      type: 'object',
      properties: {
        com: { type: 'string', description: 'COM port name, e.g. COM3' },
        bytes: { type: 'integer', description: 'Max trailing bytes to read (256-16384, default 8192)' },
        stripAnsi: { type: 'boolean', description: 'Strip ANSI escape sequences (default true)' }
      },
      required: ['com'],
      additionalProperties: false
    }
  },
  {
    name: 'send_serial_input',
    description: 'Send command/bytes to an active serial session. Only succeeds if the engineer has explicitly authorized read-write mode in BenchRelay Link UI or via Ctrl+G.',
    inputSchema: {
      type: 'object',
      properties: {
        com: { type: 'string', description: 'COM port name, e.g. COM3' },
        text: { type: 'string', description: 'Command or text to write to the serial port' },
        appendNewline: { type: 'boolean', description: 'Append carriage return (\\r) after text (default false)' },
        waitMs: { type: 'integer', description: 'Milliseconds to capture immediate output after sending (50-3000, default 300)' }
      },
      required: ['com', 'text'],
      additionalProperties: false
    }
  }
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handle(req) {
  if (!req || typeof req.method !== 'string') return;
  const { id, method, params } = req;
  if (method === 'notifications/initialized' || id === undefined) return;

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'benchrelay-link-mcp', version: '0.2.0' }
        }
      });
      return;
    }
    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }
    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments || {};
      let payload;
      if (name === 'list_serial_sessions') {
        payload = { sessions: await listSessions() };
      } else if (name === 'read_serial_output') {
        payload = await readSerialOutput(args.com, args.bytes, args.stripAnsi !== false);
      } else if (name === 'send_serial_input') {
        payload = await sendSerialInput(args.com, args.text, Boolean(args.appendNewline), args.waitMs);
      } else {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } });
        return;
      }
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
      });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    if (method === 'tools/call') {
      send({
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: err.message }] }
      });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed);
    handle(msg);
  } catch {}
});
