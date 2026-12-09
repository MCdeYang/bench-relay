import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const work=fs.mkdtempSync(path.join(os.tmpdir(),'benchrelay-build-'));
const go=process.env.BENCHRELAY_GO||'go';
const version='v0.0.0-20260205173254-56598839c808';
const expectedModuleSum='h1:ftnsTqIUH57XQEF+PnXX9++nlHCzdkuB5zbWyMMruZo=';
const expectedSource='576eceece788f3ed7ac41ab1018f42cdfb7877973c9f1a777e2e2f621963dcdb';
const input=['launcher.go','setup.go','app.mjs','session.mjs','coordinator.mjs','interface.html','benchrelay.ico','third-party-licenses.txt','go.mod','go.sum'];
const env={...process.env,GOWORK:'off',GOTOOLCHAIN:'local',GOOS:'windows',GOARCH:'amd64',CGO_ENABLED:'0'};
function run(args,capture=false){return execFileSync(go,args,{cwd:work,env,stdio:capture?'pipe':'inherit',encoding:'utf8'});}
try{
 for(const name of input)fs.copyFileSync(path.join(root,name),path.join(work,name));
 const info=JSON.parse(run(['mod','download','-json','github.com/jchv/go-webview2@'+version],true));
 if(info.Sum!==expectedModuleSum||!info.Dir)throw Error('Unexpected WebView2 module checksum.');
 fs.cpSync(info.Dir,path.join(work,'upstream'),{recursive:true});
 function writableDirs(dir){
  fs.chmodSync(dir,0o700);
  for(const entry of fs.readdirSync(dir,{withFileTypes:true}))if(entry.isDirectory())writableDirs(path.join(dir,entry.name));
 }
 writableDirs(path.join(work,'upstream'));
 const source=path.join(work,'upstream','webview.go');
 fs.chmodSync(source,0o600);
 const original=fs.readFileSync(source,'utf8');
 if(crypto.createHash('sha256').update(original).digest('hex')!==expectedSource)throw Error('Unexpected WebView2 source.');
 const old='\tchromium.SetPermission(edge.CoreWebView2PermissionKindClipboardRead, edge.CoreWebView2PermissionStateAllow)';
 if(!original.includes(old)||original.indexOf(old)!==original.lastIndexOf(old))throw Error('Unable to apply clipboard policy patch.');
 fs.writeFileSync(source,original.replace(old,'\t// Clipboard permission remains under the WebView2 default policy.'));
 run(['mod','edit','-replace=github.com/jchv/go-webview2=./upstream']);
 run(['build','-ldflags','-H=windowsgui -s -w','-o','BenchRelay-Link.exe','launcher.go']);
 const dist=path.join(root,'dist');fs.mkdirSync(dist,{recursive:true});
 const output=path.join(dist,'BenchRelay-Link-Setup.exe');
 run(['build','-ldflags','-H=windowsgui -s -w','-o',output,'setup.go']);
 const digest=crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex');
 console.log('Built '+output+'\nSHA-256 '+digest);
}finally{fs.rmSync(work,{recursive:true,force:true});}
