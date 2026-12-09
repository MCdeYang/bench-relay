import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'br-history-')),bin=path.join(root,'bin'),local=path.join(root,'local'),config=path.join(local,'BenchRelayClean');
await fs.mkdir(bin,{recursive:true});await fs.mkdir(path.join(local,'Programs','hub4com'),{recursive:true});await fs.mkdir(config,{recursive:true});
const reg=path.join(bin,'reg.exe'),moba=path.join(root,'MobaXterm.exe'),hub=path.join(local,'Programs','hub4com','hub4com.exe');
await fs.writeFile(reg,'#!/bin/sh\nprintf "REG_SZ    COM42\\n"\n',{mode:0o700});
await fs.writeFile(moba,'#!/bin/sh\nprintf "%s\\n" "$@" >> "$LOCALAPPDATA/moba-args"\n',{mode:0o700});await fs.copyFile('mock-hub',hub);await fs.chmod(hub,0o700);await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({moba}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const env={...process.env,LOCALAPPDATA:local,USERPROFILE:root,PATH:bin+path.delimiter+process.env.PATH,BENCHRELAY_TEST_URL:'1'};
let app;
async function start(){let out='';app=spawn(process.execPath,['app.mjs'],{env});app.stdout.on('data',b=>out+=b);app.stderr.on('data',b=>out+=b);for(let i=0;i<200&&!out.includes('http://');i++)await delay(20);return out.trim();}
class Element{
 constructor(){this.children=[];this.value='';this.disabled=false;this.classList={toggle(){}};this.textContent='';this.hidden=false;}
 append(...v){this.children.push(...v)} replaceChildren(...v){this.children=[...v];this.value=''}
 add(option){this.children.push(option);if(!this.value)this.value=option.value}
}
async function mount(url){
 const response=await fetch(url),html=await response.text();assert.equal(response.status,200);
 const ids=['com','baud','status','open','hub','moba','launchmode','bookmark','bookmark-options','bookmark-command','cancel-pending','save','history-list','history-editor','edit-com','edit-baud','edit-mode','edit-bookmark','edit-bookmark-wrap','edit-save','edit-cancel','connection-state','permission-status','perm-readonly','perm-readwrite','default-mode','save-default'];
 const elements=Object.fromEntries(ids.map(id=>[id,new Element()]));elements.baud.value='9600';elements.launchmode.value='direct';
 const document={getElementById:id=>elements[id],createElement:()=>new Element()};
 const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const context=vm.createContext({document,Option:class{constructor(text,value){this.text=text;this.value=value}},fetch:(u,o)=>fetch(new URL(u,url),o),setInterval:()=>0,setTimeout:()=>0,confirm:()=>false,console});
 vm.runInContext(script,context);for(let i=0;i<200&&!elements.com.value;i++)await delay(20);
 assert.equal(elements.com.value,'COM42');return {elements,context};
}
function cardWith(ui,text){return ui.elements['history-list'].children.find(x=>x.children.some(y=>y.textContent.includes(text)))}
try{
 let url=await start(),ui=await mount(url);
 await ui.elements.open.onclick();assert(cardWith(ui,'COM42 · 9600'));
 ui.elements.launchmode.value='bookmark';await ui.elements.launchmode.onchange();ui.elements.bookmark.value='My Saved Session';ui.elements.baud.value='115200';await ui.elements.open.onclick();
 assert(cardWith(ui,'COM42 · 115200'));await ui.elements['cancel-pending'].onclick();app.kill();await new Promise(r=>app.once('close',r));
 url=await start();ui=await mount(url);await delay(150);let card=cardWith(ui,'My Saved Session');assert(card);
 await card.children[2].children[0].onclick();const pending=await fs.readFile(path.join(config,'scripts','bookmark-pending.sh'),'utf8');assert(pending.includes("'COM42'")&&pending.includes("'115200'"));
 await ui.elements['cancel-pending'].onclick();card=cardWith(ui,'COM42 · 9600');await card.children[2].children[0].onclick();assert.equal(ui.elements['history-list'].children.length,2);
 await delay(100);const args=await fs.readFile(path.join(local,'moba-args'),'utf8');assert(args.includes('-bookmark\nMy Saved Session'));assert(args.includes('-newtab'));
 const entries=JSON.parse(await fs.readFile(path.join(config,'history.json'),'utf8'));assert.equal(entries.length,2);for(const e of entries)assert.deepEqual(Object.keys(e).sort(),['baud','bookmark','com','id','mode']);
 card=cardWith(ui,'COM42 · 9600');const before=await fs.readFile(path.join(local,'moba-args'),'utf8');
 await card.children[2].children[1].onclick();assert(!ui.elements['history-editor'].hidden);
 ui.elements['edit-baud'].value='57600';await vm.runInContext('refresh()',ui.context);assert.equal(ui.elements['edit-baud'].value,'57600');
 await ui.elements['edit-cancel'].onclick();assert(cardWith(ui,'COM42 · 9600'));
 card=cardWith(ui,'COM42 · 9600');await card.children[2].children[1].onclick();
 ui.elements['edit-mode'].value='bookmark';ui.elements['edit-bookmark'].value='My Saved Session';ui.elements['edit-baud'].value='115200';
 await ui.elements['edit-save'].onclick();assert(!ui.elements['history-editor'].hidden,'duplicate rejected without closing editor');
 ui.elements['edit-mode'].value='direct';ui.elements['edit-baud'].value='0';await ui.elements['edit-save'].onclick();assert(!ui.elements['history-editor'].hidden,'invalid baud rejected');
 ui.elements['edit-baud'].value='57600';await ui.elements['edit-save'].onclick();assert(ui.elements['history-editor'].hidden);assert(cardWith(ui,'COM42 · 57600'));
 assert.equal(await fs.readFile(path.join(local,'moba-args'),'utf8'),before,'edit did not launch any session');
 app.kill();await new Promise(r=>app.once('close',r));url=await start();ui=await mount(url);await delay(150);assert(cardWith(ui,'COM42 · 57600'),'edit persists after restart');
 card=cardWith(ui,'COM42 · 57600');await card.children[2].children[0].onclick();await delay(100);assert.equal(ui.elements['history-list'].children.length,2);
 card=cardWith(ui,'COM42 · 57600');await card.children[2].children[2].onclick();assert(!cardWith(ui,'COM42 · 57600'));
 card=cardWith(ui,'My Saved Session');await card.children[2].children[1].onclick();
 ui.elements['edit-com'].value='COM43';ui.elements['edit-bookmark'].value='Updated Session';await ui.elements['edit-save'].onclick();
 card=cardWith(ui,'Updated Session');assert(card);assert(card.children[2].children[0].disabled,'edited offline COM disabled');
 await card.children[2].children[1].onclick();ui.elements['edit-com'].value='COM42';await ui.elements['edit-save'].onclick();
 card=cardWith(ui,'Updated Session');await card.children[2].children[0].onclick();
 await delay(100);assert((await fs.readFile(path.join(local,'moba-args'),'utf8')).includes('-bookmark\nUpdated Session'));
 await ui.elements['cancel-pending'].onclick();
 await fs.writeFile(reg,'#!/bin/sh\nexit 0\n',{mode:0o700});await vm.runInContext('refresh()',ui.context);card=cardWith(ui,'Updated Session');assert(card.children[2].children[0].disabled);
 console.log('PASS: simulated page edits, cancel, invalid and duplicate rejection, refresh preservation, no launch during edit, persisted restart and one-click; both modes and port isolation');
}finally{if(app)app.kill();}
