import {calculate} from './engine.mjs';

import './network.mjs';

async function run(){
 try{
  const {result,state}=await calculate(JSON.parse(Native.local()),JSON.parse(Native.remote()),Native.refresh(),
   (done,total)=>Native.progress(done,total),JSON.parse(Native.mode()));
  Native.finish(JSON.stringify(result),JSON.stringify(state));
 }catch(e){Native.fail(String(e.message).slice(0,150));}
}
run();
