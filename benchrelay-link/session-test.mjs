import {spawn} from 'node:child_process';
import {mkdtemp,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import assert from 'node:assert/strict';
const root=await mkdtemp(path.join(os.tmpdir(),'br-session-'));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const processes=[];
function start(com){
 const p=spawn(process.execPath,['session.mjs',com,'115200',path.resolve('mock-hub')],{env:{...process.env,LOCALAPPDATA:root}});
 p.out=Buffer.alloc(0);p.closed=false;
 p.stdout.on('data',b=>p.out=Buffer.concat([p.out,b]));p.stderr.on('data',b=>p.out=Buffer.concat([p.out,b]));
 p.on('close',()=>p.closed=true);processes.push(p);return p;
}
async function until(test,label){for(let n=0;n<500;n++){if(test())return;await delay(20);}throw Error('timeout '+label);}
try {
 const a=start('COM4020'),other=start('COM4021');
 await until(()=>a.out.includes('DEVICE_READY')&&other.out.includes('DEVICE_READY'),'connections');
 const rec=JSON.parse(await readFile(path.join(root,'BenchRelayClean','sessions','COM4020.json'),'utf8'));
 let agent=net.connect(rec.port,'127.0.0.1');
 let logs=Buffer.alloc(0);agent.on('data',b=>logs=Buffer.concat([logs,b]));await new Promise(resolve=>agent.once('connect',resolve));
 agent.write(rec.secret+'\n');
 a.stdin.write('KEYBOARD_INPUT\r');
 await until(()=>a.out.includes('KEYBOARD_INPUT')&&logs.includes('KEYBOARD_INPUT'),'keyboard and log');
 agent.write('BLOCKED_AGENT');await delay(300);assert(!a.out.includes('BLOCKED_AGENT'));
 a.stdin.write(Buffer.from([7]));await until(()=>a.out.includes('read-write enabled'),'toggle');
 agent=net.connect(rec.port,'127.0.0.1');await new Promise(resolve=>agent.once('connect',resolve));agent.write(rec.secret+'\n');agent.write('ALLOWED_AGENT');await until(()=>a.out.includes('ALLOWED_AGENT'),'agent write');
 const next=start('COM4020');
 await until(()=>a.closed&&next.out.includes('DEVICE_READY'),'handover');
 assert(!other.closed);
 other.stdin.write('OTHER_SAFE\r');await until(()=>other.out.includes('OTHER_SAFE'),'other port');
 console.log('PASS: user input, agent read-only/read-write, same-port handover, port isolation');
 for(const p of [next,other])p.stdin.end(Buffer.from([29]));
 await until(()=>next.closed&&other.closed,'close');
} finally {for(const p of processes)if(!p.closed)p.kill();}

