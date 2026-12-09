import {claim} from './coordinator.mjs';
const [name,dir]=process.argv.slice(2);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let bridgeActive=true;
const owner=await claim(name,dir,async()=>{
  console.log('STOP_REQUEST');
  await delay(250);
  bridgeActive=false;
  console.log('BRIDGE_RELEASED');
  setTimeout(()=>process.exit(0),50);
});
console.log('READY');
process.stdin.resume();
process.stdin.on('data',async data=>{
  if(bridgeActive)console.log('OTHER_STILL_ACTIVE');
  if(data.toString().includes('q')){await owner.release();process.exit(0);}
});

