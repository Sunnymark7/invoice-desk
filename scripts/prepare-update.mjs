// Produce local release material only. This script never uploads a package.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const installer=path.resolve(process.argv[2]||'');
if(!process.argv[2]||!installer.endsWith('.exe'))throw new Error('Pass the signed NSIS installer path');
const config=JSON.parse(await fs.readFile(new URL('../src-tauri/tauri.conf.json',import.meta.url),'utf8'));
const signature=(await fs.readFile(installer+'.sig','utf8')).trim();
if(!signature||Buffer.from(signature,'base64').length<64)throw new Error('Missing updater signature');
const bytes=await fs.readFile(installer);
const name=`invoice-desk_${config.version}_x64-setup.exe`;
const output=new URL(`../delivery/update-${config.version}/`,import.meta.url);
await fs.mkdir(output,{recursive:true});
await fs.copyFile(installer,new URL(name,output));
await fs.copyFile(installer+'.sig',new URL(name+'.sig',output));
const manifest={version:config.version,notes:'新增应用内检查更新、签名安装保护、今日访客显示，并修复打车发票被误分为住宿。',pub_date:new Date().toISOString(),platforms:{'windows-x86_64':{signature,url:`https://github.com/Sunnymark7/invoice-desk/releases/download/v${config.version}/${name}`}}};
await fs.writeFile(new URL('latest.json',output),JSON.stringify(manifest,null,2)+'\n');
await fs.writeFile(new URL('SHA256.txt',output),createHash('sha256').update(bytes).digest('hex')+'  '+name+'\n');
console.log(`Prepared local release v${config.version}; no upload performed.`);
