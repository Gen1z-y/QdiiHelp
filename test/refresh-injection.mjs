// Test-only upstream fault injection; never imported by normal application entrypoints.
import readline from 'node:readline';
await import('./preview-fixture.mjs');
const original=globalThis.fetch;let failing=true,release;
const gate=new Promise(resolve=>{release=resolve;});
readline.createInterface({input:process.stdin}).on('line',line=>{try{const {command}=JSON.parse(line);if(command==='test-recover')failing=false;if(command==='test-release')release();}catch{}});
globalThis.fetch=async input=>{
 const url=String(input);await new Promise(r=>setTimeout(r,70));
 if(failing&&url.includes('lsjz')&&url.includes('fundCode=123456')){await gate;throw Error('测试上游暂时不可用');}
 return original(input);
};
