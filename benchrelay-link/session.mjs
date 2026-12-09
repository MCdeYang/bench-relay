import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {claim} from './coordinator.mjs';

const [com, baudText, hub, launchIdArg] = process.argv.slice(2);
const launchId=/^[a-f0-9]{32}$/.test(launchIdArg||'')?launchIdArg:crypto.randomBytes(16).toString('hex');
const baud=Number(baudText);
if(!/^COM[1-9]\d{0,3}$/.test(com)||Number(com.slice(3))>4096||!Number.isInteger(baud)||baud<1||baud>4000000||!path.isAbsolute(hub||''))throw Error('Invalid session arguments');
const home=process.env.LOCALAPPDATA;
if(!home)throw Error('LOCALAPPDATA is not set');
const state=path.join(home,'BenchRelayClean','sessions');
const owners=path.join(home,'BenchRelayClean','owners');
await fs.mkdir(state,{recursive:true});
let closed=false,writeAllowed=false,quoted=false,bridge=null,wire=null,timer=null,generation=null;
const controlSecret=crypto.randomBytes(32).toString('hex');
const agentSecret=crypto.randomBytes(32).toString('hex');
const watchers=new Set();
const note=text=>process.stdout.write('\r\n[BenchRelay '+com+'] '+text+'\r\n');
function waitChild(p){return new Promise(resolve=>{if(p.exitCode!==null||p.signalCode!==null)return resolve();p.once('close',resolve);});}
function clearWrite(){
 writeAllowed=false;
 for(const peer of watchers)peer.destroy();
}
function setWrite(value){
 if(!wire||wire.destroyed||!generation)throw Error('No active device connection');
 const wasWritable=writeAllowed;clearWrite();
 if(!value&&wasWritable){wire.destroy();if(bridge)bridge.kill();}
 else if(value)writeAllowed=true;
 note(writeAllowed?'Agent read-write enabled. Reconnect sharing clients. Your keyboard remains active.':'Agent read-only enabled. Bridge reconnects to discard pending data. Your keyboard remains active.');
}
function currentStatus(){return {launchId,connected:!!wire&&!wire.destroyed,mode:writeAllowed&&wire&&!wire.destroyed?'readwrite':'readonly',generation};}
async function endBridge(){
  clearWrite();generation=null;
  clearTimeout(timer); timer=null;
  if(wire){wire.destroy();wire=null;}
  if(bridge){const child=bridge;bridge=null;child.kill();await waitChild(child);}
}
let sharing,control;
async function shutdown(){
  if(closed)return;
  closed=true;
  note('Closing this session.');
  process.stdin.pause();
  await endBridge();
  for(const socket of watchers)socket.destroy();
  if(sharing)await new Promise(resolve=>sharing.close(resolve));
  if(control)await new Promise(resolve=>control.close(resolve));
  try {
    const file=path.join(state,com+'.json');
    const current=JSON.parse(await fs.readFile(file,'utf8'));
    if(current.secret===agentSecret)await fs.unlink(file);
  } catch {}
}
const owner=await claim(com,owners,async()=>{
  await shutdown();
  setTimeout(()=>process.exit(0),50);
});
sharing=net.createServer(socket=>{
  socket.setTimeout(5000,()=>socket.destroy());
  let auth=Buffer.alloc(0),accepted=false;
  socket.on('error',()=>{});
  socket.on('close',()=>watchers.delete(socket));
  socket.on('data',data=>{
    if(!accepted){
      auth=Buffer.concat([auth,data]);
      if(auth.length>1024)return socket.destroy();
      const index=auth.indexOf(10);
      if(index<0)return;
      if(auth.subarray(0,index).toString('ascii').trim()!==agentSecret)return socket.destroy();
      accepted=true;socket.setTimeout(0);watchers.add(socket);
      data=auth.subarray(index+1);auth=null;
    }
    if(data.length && writeAllowed && wire && !wire.destroyed)wire.write(data);
  });
});
await new Promise((resolve,reject)=>{
  sharing.once('error',reject);sharing.listen(0,'127.0.0.1',resolve);
});
control=net.createServer(socket=>{
 socket.setTimeout(1500,()=>socket.destroy());socket.on('error',()=>{});let input='';
 socket.on('data',bytes=>{
  input+=bytes.toString('utf8');if(input.length>2048)return socket.destroy();
  if(!input.includes('\n'))return;
  try{
   const request=JSON.parse(input.slice(0,input.indexOf('\n')));
   if(request.secret!==controlSecret)return socket.destroy();
   if(request.action==='set'){
    if(request.launchId!==launchId||!generation||request.generation!==generation)throw Error('Connection changed; refresh and confirm again.');
    if(!['readonly','readwrite'].includes(request.mode))throw Error('Invalid mode');
    setWrite(request.mode==='readwrite');
   }else if(request.action!=='status')throw Error('Invalid action');
   socket.end(JSON.stringify({ok:true,...currentStatus()})+'\n');
  }catch(e){socket.end(JSON.stringify({ok:false,error:e.message})+'\n');}
 });
});
await new Promise((resolve,reject)=>{control.once('error',reject);control.listen(0,'127.0.0.1',resolve);});
await fs.writeFile(path.join(state,com+'.json'),JSON.stringify({port:sharing.address().port,secret:agentSecret,controlPort:control.address().port,controlSecret,launchId})+'\n',{mode:0o600});
async function startBridge(){
  if(closed)return;
  const listener=net.createServer(socket=>{
    if(wire||closed)return socket.destroy();
    clearWrite();wire=socket;generation=crypto.randomBytes(16).toString('hex');
    note('Connected. Agent sharing is read-only. Your keyboard remains active. Ctrl+G toggles agent write access; Ctrl+] exits.');
    socket.on('data',bytes=>{
      if(!process.stdout.write(bytes)){socket.pause();process.stdout.once('drain',()=>{if(!socket.destroyed)socket.resume();});}
      for(const peer of watchers){
        if(peer.writableLength>1048576){peer.destroy();continue;}
        peer.write(bytes);
      }
    });
    socket.on('error',()=>{});
    socket.on('close',()=>{if(wire===socket){clearWrite();generation=null;wire=null;}});
  });
  await new Promise((resolve,reject)=>{listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);});
  if(closed){listener.close();return;}
  const port=listener.address().port;
  const child=spawn(hub,['--write-limit=1048576','--baud='+baud,'--data=8','--parity=no','--stop=1','--octs=off','--odsr=off','--idsr=off','--use-driver=serial','\\\\.\\'+com,'--use-driver=tcp','--write-limit=1048576','--interface=127.0.0.1','*127.0.0.1:'+port],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  bridge=child;
  let errText='';
  child.stderr.on('data',b=>{errText=(errText+b.toString()).slice(-2048);});
  child.on('error',err=>note('Could not start bridge: '+err.message));
  child.once('close',()=>{
    listener.close();if(bridge===child)bridge=null;
    clearWrite();generation=null;
    if(wire){wire.destroy();wire=null;}
    if(closed)return;
    note('Bridge disconnected or could not open the port. Check connection and port availability. Retrying in 2 seconds.');
    if(errText)note('Bridge details: '+errText.replace(/[^\x20-\x7e\r\n]/g,'?'));
    timer=setTimeout(()=>startBridge().catch(e=>note(e.message)),2000);
  });
}
process.stdin.on('data',buffer=>{
  const forward=[];
  for(const byte of buffer){
    if(quoted){quoted=false;forward.push(byte);continue;}
    if(byte===22){quoted=true;continue;}
    if(byte===29){shutdown().then(()=>owner.release()).finally(()=>process.exit());return;}
    if(byte===7){try{setWrite(!writeAllowed);}catch{note('No device connected; agent sharing remains read-only.');}continue;}
    forward.push(byte);
  }
  if(forward.length && wire && !wire.destroyed)wire.write(Buffer.from(forward));
});
process.stdin.on('end',()=>shutdown().then(()=>owner.release()).finally(()=>process.exit()));
process.once('SIGTERM',()=>shutdown().then(()=>owner.release()).finally(()=>process.exit()));
process.stdin.resume();
await startBridge();

