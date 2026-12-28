// Produce local release material only. This script never uploads a package.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createDelta} from './delta.mjs';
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
const notes=process.argv[3] ? await fs.readFile(process.argv[3],'utf8') : '票据台更新，详情请查看 Release 说明。';
const manifest={version:config.version,notes,pub_date:new Date().toISOString(),platforms:{'windows-x86_64':{signature,url:`https://github.com/Sunnymark7/invoice-desk/releases/download/v${config.version}/${name}`}}};
const sha256 = data => createHash('sha256').update(data).digest('hex');
let hashes = sha256(bytes)+'  '+name+'\n';
for (let i=4; i<process.argv.length; i+=2) {
  const [from,previousExe]=process.argv.slice(i,i+2);
  if (!/^\d+\.\d+\.\d+$/.test(from) || !previousExe || from === config.version) throw new Error('Pass previous version and installed executable');
  const base = await fs.readFile(previousExe);
  // Tauri restores the build directory's UNK marker after NSIS packaging.
  // A patch for those bytes passes local replay but never matches installed clients.
  if (base.includes('BUNDLE_TYPE_VAR_UNK')) throw new Error('Use the installed NSIS executable for ' + from);
  const patch = createDelta(base, bytes);
  if (patch.length < bytes.length * 0.9) {
    const filename = name + '.from-' + from + '.delta';
    await fs.writeFile(new URL(filename, output), patch);
    manifest.deltas ??= {};
    manifest.deltas[from] = {baseSha256: sha256(base), sha256: sha256(patch), size: patch.length};
    hashes += sha256(patch)+'  '+filename+'\n';
    console.log('Delta checked:', from, patch.length, 'bytes vs full', bytes.length);
  } else console.warn('No useful delta, publishing full update only');
}
await fs.writeFile(new URL('latest.json',output),JSON.stringify(manifest,null,2)+'\n');
await fs.writeFile(new URL('SHA256.txt',output),hashes);
console.log('Prepared local release v'+config.version);
