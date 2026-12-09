import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const execute=promisify(execFile);
const dir=path.dirname(fileURLToPath(import.meta.url));
const local=process.env.LOCALAPPDATA;
if(!local)throw Error('LOCALAPPDATA is not set');
const configDir=path.join(local,'BenchRelayClean');
const configFile=path.join(configDir,'settings.json');
const token=crypto.randomBytes(24).toString('hex');
const historyFile=path.join(configDir,'history.json');
let historyQueue=Promise.resolve();
async function readHistory(){
 try{
  const value=JSON.parse(await fs.readFile(historyFile,'utf8'));
  if(!Array.isArray(value)||value.length>30)throw Error('Invalid history file');
  return value.map(entry=>{
   if(!entry||!/^[-a-f0-9]{24}$/.test(entry.id)||!/^COM[1-9]\d{0,3}$/.test(entry.com)||Number(entry.com.slice(3))>4096||!Number.isInteger(entry.baud)||entry.baud<1||entry.baud>4000000||!['direct','bookmark'].includes(entry.mode)||typeof entry.bookmark!=='string'||entry.bookmark.length>120||/[\x00-\x1f]/.test(entry.bookmark)||(entry.mode==='bookmark'&&!entry.bookmark.trim()))throw Error('Invalid history entry');
   return {id:entry.id,com:entry.com,baud:entry.baud,mode:entry.mode,bookmark:entry.mode==='bookmark'?entry.bookmark:''};
  });
 }catch(e){if(e.code==='ENOENT')return [];throw Error('Connection history cannot be read.');}
}
function updateHistory(change){
 const work=historyQueue.then(async()=>{
  const items=await readHistory(),next=change(items);
  await fs.mkdir(configDir,{recursive:true});const tmp=historyFile+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});await fs.rename(tmp,historyFile);}finally{await fs.unlink(tmp).catch(()=>{});}
 });
 historyQueue=work.catch(()=>{});return work;
}
async function remember(data){
 await updateHistory(items=>{
  const bookmark=data.mode==='bookmark'?data.bookmark.trim():'';
  const found=items.find(x=>x.com===data.com&&x.baud===data.baud&&x.mode===data.mode&&x.bookmark===bookmark);
  const entry={id:found?.id||crypto.randomBytes(12).toString('hex'),com:data.com,baud:data.baud,mode:data.mode,bookmark};
  return [entry,...items.filter(x=>x.id!==entry.id)].slice(0,30);
 });
}

let config={};
try{config=JSON.parse(await fs.readFile(configFile,'utf8'));}catch{}
const present=async p=>{try{return (await fs.stat(p)).isFile();}catch{return false;}};
async function first(paths){for(const p of paths)if(p&&await present(p))return p;return null;}
async function findHub(){
 return first([config.hub,
  path.join(local,'Programs','hub4com','hub4com.exe'),
  path.join(process.env.ProgramFiles||'C:\\Program Files','com0com','hub4com.exe'),
  path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','com0com','hub4com.exe'),
  path.join(process.env.USERPROFILE||'','Serial','BenchRelay-Serial','hub4com.exe')]);
}
async function findMoba(){
 if(config.moba&&await present(config.moba))return config.moba;
 try{
  const script="Get-Process -Name 'MobaXterm*' -ErrorAction SilentlyContinue | ForEach-Object { try { $_.Path } catch {} }";
  const {stdout}=await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:5000});
  const running=stdout.split(/\r?\n/).map(v=>v.trim()).filter(v=>/MobaXterm[^\\/]*\.exe$/i.test(v));
  const candidate=await first(running);if(candidate)return candidate;
 }catch{}
 return first([
  path.join(process.env.ProgramFiles||'C:\\Program Files','Mobatek','MobaXterm','MobaXterm.exe'),
  path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Mobatek','MobaXterm','MobaXterm.exe')]);
}
async function ports(){
 try{
  const {stdout}=await execute('reg.exe',['query','HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'],{windowsHide:true,timeout:4000});
  return [...new Set([...stdout.matchAll(/REG_SZ\s+(COM[1-9]\d{0,3})\b/gi)].map(m=>m[1].toUpperCase()))].sort((a,b)=>Number(a.slice(3))-Number(b.slice(3)));
 }catch{return [];}
}
function quote(value){return "'"+value.replaceAll("'","'\\''")+"'";}
function unixPath(value){
 if(process.platform!=='win32'&&process.env.BENCHRELAY_TEST_URL&&path.isAbsolute(value))return value;
 if(!/^[A-Za-z]:[\\/]/.test(value))throw Error('A local drive path is required');
 return '/drives/'+value[0].toLowerCase()+value.slice(2).replaceAll('\\','/');
}
async function bookmarkSetup(){
 const scripts=path.join(configDir,'scripts');await fs.mkdir(scripts,{recursive:true});
 const dispatcher=path.join(scripts,'bookmark-dispatch.sh'),pending=path.join(scripts,'bookmark-pending.sh');
 const sh="#!/bin/bash\npending="+quote(unixPath(pending))+"\nclaimed=\"$pending.$$.run\"\nif ! mv -- \"$pending\" \"$claimed\"; then echo 'No pending BenchRelay connection.'; exit 1; fi\nexec bash \"$claimed\"\n";
 await fs.writeFile(dispatcher,sh,{mode:0o600});
 return {command:'bash '+quote(unixPath(dispatcher)),pending};
}
async function launch(com,baud,mode,bookmark,launchId){
 if(!(await ports()).includes(com))throw Error('The serial device is no longer available.');
 const [hub,moba]=await Promise.all([findHub(),findMoba()]);
 if(!hub||!moba)throw Error('Required software is missing. Check the setup section.');
 const scripts=path.join(configDir,'scripts');await fs.mkdir(scripts,{recursive:true});
 let file;
 if(mode==='bookmark'){
  if(typeof bookmark!=='string'||!bookmark.trim()||bookmark.length>120||/[\x00-\x1f]/.test(bookmark))throw Error('Enter the exact top-level custom shell script session name.');
  ({pending:file}=await bookmarkSetup());
 }else if(mode==='direct')file=path.join(scripts,crypto.randomBytes(10).toString('hex')+'.sh');
 else throw Error('Invalid launch mode.');
 const cmd=[process.execPath,path.join(dir,'session.mjs'),com,String(baud),hub,launchId].map((v,i)=>i===0?quote(unixPath(v)):quote(v.replaceAll('\\','/'))).join(' ');
 const script="#!/bin/bash\nsaved=$(stty -g) || exit 1\ntrap 'stty \"$saved\"; rm -f -- \"$0\"' EXIT\nprintf '\\033]0;BenchRelay "+com+"\\007'\nstty raw -echo || exit 1\n"+cmd+"\n";
 try{await fs.writeFile(file,script,{mode:0o600,flag:'wx'});}catch(e){if(e.code==='EEXIST')throw Error('A saved-session request is pending. Start the bookmark or cancel the pending request.');throw e;}
 const args=mode==='bookmark'?['-bookmark',bookmark.trim()]:['-newtab','bash '+quote(unixPath(file))];
 const child=spawn(moba,args,{detached:true,stdio:'ignore'});
 try{await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});}catch(e){await fs.unlink(file).catch(()=>{});throw e;}
 child.unref();
}
async function sessionControl(com,request){
 if(!/^COM[1-9]\d{0,3}$/.test(com)||Number(com.slice(3))>4096)throw Error('Invalid COM port.');
 let record;
 try{record=JSON.parse(await fs.readFile(path.join(configDir,'sessions',com+'.json'),'utf8'));}catch{throw Error('No controllable session for this port.');}
 if(!Number.isInteger(record.controlPort)||record.controlPort<1||record.controlPort>65535||!/^[a-f0-9]{64}$/.test(record.controlSecret||''))throw Error('Session does not support permission control.');
 return await new Promise((resolve,reject)=>{
  const socket=net.connect(record.controlPort,'127.0.0.1');let body='',done=false;
  function finish(err,result){if(done)return;done=true;socket.destroy();err?reject(err):resolve(result)}
  socket.setTimeout(1500,()=>finish(Error('Session is not responding.')));
  socket.on('error',()=>finish(Error('Session is not responding.')));
  socket.on('connect',()=>socket.write(JSON.stringify({...request,secret:record.controlSecret})+'\n'));
  socket.on('data',chunk=>{body+=chunk;if(body.length>2048)return finish(Error('Invalid session response.'));if(body.includes('\n')){try{const data=JSON.parse(body.slice(0,body.indexOf('\n')));if(!data.ok)return finish(Error(data.error||'Permission change failed.'));finish(null,data)}catch{finish(Error('Invalid session response.'))}}});
  socket.on('close',()=>finish(Error('Session is not responding.')));
 });
}
async function saveConfig(next){
 await fs.mkdir(configDir,{recursive:true});const tmp=configFile+'.'+crypto.randomBytes(8).toString('hex');
 try{await fs.writeFile(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});await fs.rename(tmp,configFile);config=next;}finally{await fs.unlink(tmp).catch(()=>{});}
}
const page=await fs.readFile(path.join(dir,'interface.html'),'utf8');
let lastAccess=Date.now();
const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://127.0.0.1');
  if(req.headers.host!=='127.0.0.1:'+server.address().port){res.writeHead(403).end();return;}
  if(req.method==='GET'&&url.pathname==='/'&&url.searchParams.get('key')===token){
   lastAccess=Date.now();res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"});res.end(page.replace('__TOKEN__',token));return;
  }
  if(req.headers['x-benchrelay-token']!==token){res.writeHead(403).end();return;}
  lastAccess=Date.now();
  if(req.method==='GET'&&url.pathname==='/api/status'){
   const [devices,hub,moba]=await Promise.all([ports(),findHub(),findMoba()]);
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({devices,hub:hub||'',moba:moba||'',defaultMode:config.defaultMode==='readwrite'?'readwrite':'readonly'}));return;
  }
  if(req.method==='GET'&&url.pathname==='/api/permission'){
   const com=String(url.searchParams.get('com')||'').toUpperCase();
   const state=await sessionControl(com,{action:'status'});res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(state));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/permission'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>2048)throw Error('Request too large');}
   const data=JSON.parse(body),com=String(data.com||'').toUpperCase();
   const state=await sessionControl(com,{action:'set',mode:data.mode,launchId:data.launchId,generation:data.generation});
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(state));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/preference'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>2048)throw Error('Request too large');}
   const {defaultMode}=JSON.parse(body);if(!['readonly','readwrite'].includes(defaultMode))throw Error('Invalid default mode.');
   await saveConfig({...config,defaultMode});
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,defaultMode}));return;
  }
  if(req.method==='GET'&&url.pathname==='/api/history'){
   await historyQueue;const history=await readHistory();
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({history}));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/history/edit'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>2048)throw Error('Request too large');}
   const data=JSON.parse(body),id=data.id,com=String(data.com||'').trim().toUpperCase(),baud=Number(data.baud),mode=data.mode;
   if(typeof id!=='string'||!/^[a-f0-9]{24}$/.test(id)||!/^COM[1-9]\d{0,3}$/.test(com)||Number(com.slice(3))>4096||!Number.isInteger(baud)||baud<1||baud>4000000||!['direct','bookmark'].includes(mode))throw Error('Check the port, baud rate and connection mode.');
   const bookmark=mode==='bookmark'&&typeof data.bookmark==='string'?data.bookmark.trim():'';
   if(mode==='bookmark'&&(!bookmark||bookmark.length>120||/[\x00-\x1f]/.test(bookmark)))throw Error('Enter the exact top-level saved session name.');
   await updateHistory(items=>{
    if(!items.some(x=>x.id===id))throw Error('This history entry no longer exists.');
    if(items.some(x=>x.id!==id&&x.com===com&&x.baud===baud&&x.mode===mode&&x.bookmark===bookmark))throw Error('Another history entry already has these settings.');
    return items.map(x=>x.id===id?{id,com,baud,mode,bookmark}:x);
   });
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/history/delete'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>2048)throw Error('Request too large');}
   const {id}=JSON.parse(body);if(typeof id!=='string'||!/^[-a-f0-9]{24}$/.test(id))throw Error('Invalid history entry.');
   await updateHistory(items=>items.filter(x=>x.id!==id));
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;
  }
  if(req.method==='GET'&&url.pathname==='/api/bookmark-setup'){
   const {command}=await bookmarkSetup();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({command}));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/bookmark-cancel'){
   const {pending}=await bookmarkSetup();await fs.unlink(pending).catch(e=>{if(e.code!=='ENOENT')throw e;});
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/settings'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>8192)throw Error('Request too large');}
   const data=JSON.parse(body);
   for(const key of ['hub','moba']){
    if(typeof data[key]!=='string')throw Error('Invalid path.');
    const expected=key==='hub'?/hub4com\.exe$/i:/MobaXterm[^\\/]*\.exe$/i;
    if(data[key]&&(!path.isAbsolute(data[key])||!expected.test(data[key])||!await present(data[key])))throw Error('Check the '+key+' executable path.');
   }
   await saveConfig({...config,hub:data.hub,moba:data.moba});
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;
  }
  if(req.method==='POST'&&url.pathname==='/api/open'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>2048)throw Error('Request too large');}
   const data=JSON.parse(body),com=String(data.com||'').toUpperCase(),baud=Number(data.baud);
   if(!/^COM[1-9]\d{0,3}$/.test(com)||Number(com.slice(3))>4096||!Number.isInteger(baud)||baud<1||baud>4000000)throw Error('Invalid port or baud rate.');
   const mode=data.mode||'direct',bookmark=mode==='bookmark'?data.bookmark:'';
   const launchId=crypto.randomBytes(16).toString('hex');
   await launch(com,baud,mode,bookmark,launchId);
   let historySaved=true;try{await remember({com,baud,mode,bookmark});}catch{historySaved=false;}
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,historySaved,launchId,defaultMode:config.defaultMode==='readwrite'?'readwrite':'readonly'}));return;
  }
  res.writeHead(404).end();
 }catch(err){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:err.message}));}
});
server.listen(0,'127.0.0.1',()=>{
 const url='http://127.0.0.1:'+server.address().port+'/?key='+token;
 if(process.env.BENCHRELAY_TEST_READY_FILE){fs.writeFile(process.env.BENCHRELAY_TEST_READY_FILE,url).catch(()=>{});return;}
 if(process.env.BENCHRELAY_TEST_URL){process.stdout.write(url+'\n');return;}
 const opener=spawn('rundll32.exe',['url.dll,FileProtocolHandler',url],{detached:true,stdio:'ignore',windowsHide:true});
 opener.on('error',()=>{});opener.unref();
});
setInterval(()=>{if(Date.now()-lastAccess>30000)server.close(()=>process.exit());},5000).unref();

