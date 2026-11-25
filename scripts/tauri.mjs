// Same Windows toolchain discovery used by wheel_tx; reuse installed tools without modifying that project.
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const env={...process.env},pathKey=Object.keys(env).find(key=>key.toLowerCase()==='path')||'PATH';
env[pathKey]=[path.join(os.homedir(),'.cargo/bin'),env[pathKey]||''].join(path.delimiter);
const cli=process.env.INVOICE_TAURI_CLI||path.join(root,'node_modules/@tauri-apps/cli/tauri.js');
const child=spawn(process.execPath,[cli,...process.argv.slice(2)],{cwd:root,env,stdio:'inherit',windowsHide:true});
child.on('exit',code=>process.exit(code??1));
child.on('error',error=>{console.error(error.message);process.exit(1);});
