import {lstat,readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const BUILD_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const PAYLOAD_SOURCES=['extension','companion','mcp','package.json','package-lock.json','LICENSE'];
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
// Local development appends a fourth component to the public version.
export function validExtensionVersion(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2,3}$/.test(value)) return false;
  const parts=value.split('.').map(Number);
  return parts.some(Boolean) && parts.every(number=>number<=65535);
}

const windowsVersion=/^\d+\.\d+\.\d+(?:\.\d+)?$/;

export function compareWindowsVersions(a,b) {
  if(!windowsVersion.test(a) || !windowsVersion.test(b)) throw new Error('Invalid companion version.');
  const left=a.split('.').map(Number),right=b.split('.').map(Number);
  for(let i=0;i<4;i++) {
    const difference=(left[i]??0)-(right[i]??0);
    if(difference) return Math.sign(difference);
  }
  return 0;
}

export function verifyChecksum(bytes,expected) {
  if(!/^[a-f0-9]{64}$/.test(expected) || sha256(bytes)!==expected) throw new Error('Download checksum mismatch. Refusing to package the runtime.');
}

export async function inventory(directory,prefix='') {
  const files=[];
  for(const name of (await readdir(path.join(directory,prefix))).sort()) {
    const relative=prefix?`${prefix}/${name}`:name,filename=path.join(directory,relative),stat=await lstat(filename);
    if(stat.isSymbolicLink()) throw new Error(`Payload contains a symlink: ${relative}`);
    if(stat.isDirectory()) files.push(...await inventory(directory,relative));
    else if(stat.isFile()) files.push({path:relative,bytes:stat.size,sha256:sha256(await readFile(filename))});
    else throw new Error(`Unsupported payload entry: ${relative}`);
  }
  return files;
}

// Local preview builds may be dirty. Distribution requires two clean builds
// from the same commit, as enforced by the public-download preparer.
export function sourceMetadata(root=BUILD_ROOT) {
  const git=args=>{
    const result=spawnSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}});
    if(result.error || result.status!==0) throw new Error('Cannot identify the source Git commit.');
    return result.stdout.trim();
  };
  const sourceCommit=git(['rev-parse','--verify','HEAD']);
  if(!/^[a-f0-9]{40,64}$/.test(sourceCommit)) throw new Error('Invalid source Git commit.');
  return {sourceCommit,sourceDirty:!!git(['status','--porcelain=v1','--untracked-files=normal']),buildNodeVersion:process.version};
}

export function assertSourceUnchanged(before,after=sourceMetadata()) {
  if(before.sourceCommit!==after.sourceCommit || before.sourceDirty!==after.sourceDirty) throw new Error('Source changed during the build.');
}
