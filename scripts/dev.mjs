import { spawn } from 'node:child_process';

const root=process.cwd();
const api=spawn(process.execPath,['server.mjs'],{cwd:root,stdio:'inherit',env:{...process.env,NODE_ENV:'development'}});
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1'],{cwd:root,stdio:'inherit',env:process.env});
let stopping=false;
function stop(code=0){if(stopping)return;stopping=true;api.kill();vite.kill();process.exitCode=code;}
api.on('error',()=>stop(1));vite.on('error',()=>stop(1));
api.on('exit',code=>{if(!stopping)stop(code||0);});vite.on('exit',code=>{if(!stopping)stop(code||0);});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>stop(0));
