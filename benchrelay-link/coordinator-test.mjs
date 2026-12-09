import {spawn} from 'node:child_process';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const dir=await mkdtemp(path.join(tmpdir(),'br-clean-'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const children=[];
function run(port){
 const p=spawn(process.execPath,['fixture.mjs',port,dir],{stdio:['pipe','pipe','pipe']});
 p.out='';p.done=false;p.stdout.on('data',d=>p.out+=d);p.stderr.on('data',d=>p.out+=d);
 p.on('close',()=>p.done=true);children.push(p);return p;
}
async function until(fn,label){for(let n=0;n<500;n++){if(fn())return;await wait(20);}throw Error('timeout '+label);}
try {
 const a=run('COM4001'),other=run('COM4002');
 await until(()=>a.out.includes('READY')&&other.out.includes('READY'),'first');
 const b=run('COM4001');
 await until(()=>a.out.includes('BRIDGE_RELEASED')&&b.out.includes('READY'),'replacement');
 assert(!other.done);
 other.stdin.write('x');
 await until(()=>other.out.includes('OTHER_STILL_ACTIVE'),'isolation');
 const c=run('COM4001'),d=run('COM4001'),e=run('COM4001');
 await until(()=>[b,c,d,e].filter(p=>!p.done&&p.out.includes('READY')).length===1 && [b,c,d,e].filter(p=>p.done).length===3,'rapid replacement');
 assert(!other.done);
 console.log('PASS: handover waits for release, rapid openings settle, other COM unaffected');
} finally {for(const p of children)if(!p.done)p.kill();}

