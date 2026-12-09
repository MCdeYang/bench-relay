import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import net from 'node:net';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'br-permission-')),bin=path.join(root,'bin'),local=path.join(root,'local'),cfg=path.join(local,'BenchRelayClean');
await fs.mkdir(bin,{recursive:true});await fs.mkdir(path.join(local,'Programs','hub4com'),{recursive:true});await fs.mkdir(cfg,{recursive:true});
await fs.writeFile(path.join(bin,'reg.exe'),'#!/bin/sh\nprintf "REG_SZ    COM42\\nREG_SZ    COM43\\n"\n',{mode:0o700});
const hub=path.join(local,'Programs','hub4com','hub4com.exe'),moba=path.join(root,'MobaXterm.exe');
await fs.writeFile(moba,'#!/bin/sh\nexit 0\n',{mode:0o700});
await fs.writeFile(hub,`#!/usr/bin/env node
const net=require('node:net'),arg=process.argv.find(x=>/^\\*127\\.0\\.0\\.1:\\d+$/.test(x)),s=net.connect(Number(arg.split(':').pop()),'127.0.0.1',()=>s.write('DEVICE_READY\\n'));
s.on('data',b=>{if(b.toString().includes('FORCE_DROP'))process.exit(0);else s.write(b)});s.on('error',()=>process.exit(1));
`,{mode:0o700});
await fs.writeFile(path.join(cfg,'settings.json'),JSON.stringify({moba}));
const env={...process.env,LOCALAPPDATA:local,USERPROFILE:root,PATH:bin+path.delimiter+process.env.PATH,BENCHRELAY_TEST_URL:'1'},delay=ms=>new Promise(r=>setTimeout(r,ms)),children=[];
function child(file,args){const p=spawn(process.execPath,[file,...args],{env});p.out='';p.stdout.on('data',b=>p.out+=b);p.stderr.on('data',b=>p.out+=b);children.push(p);return p}
async function until(fn,msg){for(let i=0;i<400;i++){if(await fn())return;await delay(20)}throw Error('timeout '+msg)}
const app=child('app.mjs',[]),one=child('session.mjs',['COM42','115200',hub,'11111111111111111111111111111111']),two=child('session.mjs',['COM43','115200',hub,'22222222222222222222222222222222']);
class El{constructor(){this.children=[];this.value='';this.disabled=false;this.classList={toggle(){}};this.textContent='';this.hidden=false}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=x;this.value=''}add(x){this.children.push(x);if(!this.value)this.value=x.value}}
try{
 await until(()=>app.out.includes('http://')&&one.out.includes('DEVICE_READY')&&two.out.includes('DEVICE_READY'),'startup');
 const url=app.out.trim(),html=await (await fetch(url)).text(),token=new URL(url).searchParams.get('key');
 const ids=['com','baud','status','open','hub','moba','launchmode','bookmark','bookmark-options','bookmark-command','cancel-pending','save','history-list','history-editor','edit-com','edit-baud','edit-mode','edit-bookmark','edit-bookmark-wrap','edit-save','edit-cancel','connection-state','permission-status','perm-readonly','perm-readwrite','default-mode','save-default'];
 const els=Object.fromEntries(ids.map(id=>[id,new El()]));els.baud.value='115200';els.launchmode.value='direct';
 let answer=false,prompts=0;
 const doc={getElementById:id=>els[id],createElement:()=>new El()};
 const context=vm.createContext({document:doc,Option:class{constructor(text,value){this.text=text;this.value=value}},fetch:(u,o)=>fetch(new URL(u,url),o),setInterval:()=>0,setTimeout:(f)=>setTimeout(f,1),confirm:()=>{prompts++;return answer},console});
 vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],context);
 await until(()=>els['permission-status'].textContent.includes('只读'),'initial status');
 await els['perm-readwrite'].onclick();assert.equal(prompts,1);assert(els['permission-status'].textContent.includes('只读'),'cancel preserved readonly');
 const recBefore=JSON.parse(await fs.readFile(path.join(cfg,'sessions','COM42.json'),'utf8')),oldAgent=net.connect(recBefore.port,'127.0.0.1');
 await new Promise(r=>oldAgent.once('connect',r));oldAgent.write(recBefore.secret+'\n');let oldClosed=false;oldAgent.on('close',()=>oldClosed=true);
 answer=true;await els['perm-readwrite'].onclick();assert(els['permission-status'].textContent.includes('读写'));await until(()=>oldClosed,'old share connection closed on grant');
 els.com.value='COM43';await vm.runInContext('refreshPermission()',context);assert(els['permission-status'].textContent.includes('只读'),'other COM unchanged');
 els.com.value='COM42';one.stdin.write(Buffer.from([7]));await until(()=>one.out.includes('read-only enabled'),'shortcut');await vm.runInContext('refreshPermission()',context);assert(els['permission-status'].textContent.includes('只读'),'shortcut synced');
 await until(async()=>{await vm.runInContext('refreshPermission()',context);return !els['perm-readwrite'].disabled},'reconnect after revoke');
 one.stdin.write('USER_KEY\r');await until(()=>one.out.includes('USER_KEY'),'user keyboard');
 const headers={'X-BenchRelay-Token':token,'Content-Type':'application/json'},get=async()=>await (await fetch(new URL('/api/permission?com=COM42',url),{headers})).json();
 const old=await get();
 vm.runInContext("connectionAttempt={port:'COM42',id:'11111111111111111111111111111111'};setConnection('busy','正在连接')",context);
 assert.equal(els['connection-state'].textContent,'正在连接');
 await vm.runInContext("monitorConnection('COM42','11111111111111111111111111111111')",context);
 assert.equal(els['connection-state'].textContent,'桥已连接');
 vm.runInContext("connectionAttempt={port:'COM42',id:'33333333333333333333333333333333'};setConnection('busy','正在连接')",context);
 await vm.runInContext("monitorConnection('COM42','33333333333333333333333333333333')",context);
 assert.equal(els['connection-state'].textContent,'连接未确认','unrelated session is not success');
 await els['perm-readwrite'].onclick();
 const rec=JSON.parse(await fs.readFile(path.join(cfg,'sessions','COM42.json'),'utf8'));const agent=net.connect(rec.port,'127.0.0.1');await new Promise(r=>agent.once('connect',r));agent.write(rec.secret+'\nBLOCKED_AFTER_DROP');
 one.stdin.write('FORCE_DROP');await until(async()=>{const s=await get();return s.connected&&s.generation!==old.generation},'reconnect');
 const fresh=await get();assert.equal(fresh.mode,'readonly');
 const stale=await fetch(new URL('/api/permission',url),{method:'POST',headers,body:JSON.stringify({com:'COM42',mode:'readwrite',launchId:old.launchId,generation:old.generation})});assert.equal(stale.status,400);
 await vm.runInContext('refreshPermission()',context);assert(els['permission-status'].textContent.includes('只读'));
 els['default-mode'].value='readwrite';await els['save-default'].onclick();const settings=JSON.parse(await fs.readFile(path.join(cfg,'settings.json'),'utf8'));assert.equal(settings.defaultMode,'readwrite');
 assert.equal((await get()).mode,'readonly','preference is not authorization');
 const another=child('app.mjs',[]);await until(()=>another.out.includes('http://'),'restart app');const secondURL=another.out.trim(),secondToken=new URL(secondURL).searchParams.get('key');
 const afterRestart=await (await fetch(new URL('/api/status',secondURL),{headers:{'X-BenchRelay-Token':secondToken}})).json();assert.equal(afterRestart.defaultMode,'readwrite');another.kill();
 const beforeWrong=prompts;await vm.runInContext("offerInitialWrite('COM42','33333333333333333333333333333333')",context);assert.equal(prompts,beforeWrong,'different session cannot inherit consent');
 answer=false;const count=prompts;await vm.runInContext("offerInitialWrite('COM42','11111111111111111111111111111111')",context);assert.equal(prompts,count+1);assert.equal((await get()).mode,'readonly');
 answer=true;await vm.runInContext("offerInitialWrite('COM42','11111111111111111111111111111111')",context);assert.equal((await get()).mode,'readwrite');
 await els['perm-readonly'].onclick();assert.equal((await get()).mode,'readonly');
 console.log('PASS: page permission buttons and preference, confirmation and cancel, shortcut sync, COM isolation, keyboard, reconnect reset and stale grant rejection');
}finally{for(const p of children)p.kill()}
