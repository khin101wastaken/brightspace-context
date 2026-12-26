import {readFile,writeFile,mkdir,cp,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {renderSitePages} from './render-privacy-policy.js';
import {PRODUCT_LINKS} from '../extension/product-links.js';
import {COMPANION_VERSION} from '../companion/version.js';
import {BUILD_ROOT,sourceMetadata} from './build-common.js';

function cleanSourceCommit(root) {
  const source=sourceMetadata(root);
  if(source.sourceDirty) throw new Error('Prepare a public download from a clean source checkout.');
  return source.sourceCommit;
}

async function verifiedArtifact(root,filename,record) {
  const artifact=path.join(root,'dist',filename);
  const info=await lstat(artifact),checksumInfo=await lstat(artifact+'.sha256');
  if(!info.isFile() || info.isSymbolicLink() || !checksumInfo.isFile() || checksumInfo.isSymbolicLink()) throw new Error('Installer and checksum must be regular files.');
  const bytes=await readFile(artifact),digest=createHash('sha256').update(bytes).digest('hex');
  const checksum=await readFile(artifact+'.sha256','utf8');
  if(digest!==record.sha256 || checksum.trim()!==`${digest}  ${filename}`) throw new Error('Installer checksum differs from the verified build.');
  return {artifact,info,bytes,digest};
}

export async function preparePublicDownload({root=BUILD_ROOT,site=path.join(root,'sites/brightspace-context-privacy/dist'),expectedCommit=cleanSourceCommit(root),companionVersion=COMPANION_VERSION}={}) {
if(!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(companionVersion)) throw new Error('Invalid companion version.');
const manifest=JSON.parse(await readFile(path.join(root,'extension/manifest.json'),'utf8'));
const build=JSON.parse(await readFile(path.join(root,'dist/latest-build.json'),'utf8'));
const mac=JSON.parse(await readFile(path.join(root,'dist/latest-macos-build.json'),'utf8'));
for(const [record,platform] of [[build,'windows-x64'],[mac,'macos-arm64']]) {
  if(record.version!==companionVersion || record.extensionVersion!==manifest.version || record.platform!==platform) throw new Error('Build must match the companion and bundled extension versions.');
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedCommit) || record.sourceCommit!==expectedCommit || record.sourceDirty!==false) throw new Error('Desktop builds must come from the same clean source commit.');
  if(!/^v\d+\.\d+\.\d+$/.test(record.buildNodeVersion) || !/^\d+\.\d+\.\d+$/.test(record.nodeVersion) || !/^[a-f0-9]{64}$/.test(record.nodeArchiveSha256)) throw new Error('Desktop build runtime metadata is missing.');
}
const windowsFilename=`BrightspaceContext-${companionVersion}-windows-x64-setup.exe`;
const macFilename=`BrightspaceContext-${companionVersion}-macos-arm64.dmg`;
if(build.artifactName!==windowsFilename || mac.artifactName!==macFilename) throw new Error('Unexpected installer name.');
if(typeof mac.developerId!=='boolean' || typeof mac.notarized!=='boolean' || (mac.notarized && !mac.developerId)) throw new Error('Mac signing metadata is missing.');
const windowsArtifact=await verifiedArtifact(root,windowsFilename,build);
const macArtifact=await verifiedArtifact(root,macFilename,mac);
await mkdir(path.join(site,'downloads'),{recursive:true});await mkdir(path.join(site,'setup'),{recursive:true});
await renderSitePages(site,root);
const downloads={};
for(const [platform,filename,{artifact:expected,info,bytes:installer,digest}] of [['windows',windowsFilename,windowsArtifact],['macos',macFilename,macArtifact]]) {
const size=`${(info.size/1024/1024).toFixed(1)} MiB`;
const split=info.size>25*1024*1024;
const scriptName=`download-${companionVersion}-${platform}.js`;
if(split) {
  const partSize=16*1024*1024;
  const parts=Math.ceil(info.size/partSize);
  for(let part=0;part<parts;part++) await writeFile(path.join(site,'downloads',`${filename}.part${part+1}`),installer.subarray(part*partSize,(part+1)*partSize));
  let downloadPage=await readFile(path.join(root,'store/installer-download.html'),'utf8');
  let downloadScript=await readFile(path.join(root,'store/installer-download.js'),'utf8');
  const values={VERSION:companionVersion,FILENAME:filename,SIZE:size,SHA256:digest,BYTES:String(info.size),PARTS:String(parts),SCRIPT_NAME:scriptName,PLATFORM_LABEL:platform==='windows'?'Windows 10/11 x64 · unsigned installer':'macOS 13 or later · Apple silicon',DOWNLOAD_LABEL:platform==='windows'?'Download Windows installer':'Download Mac disk image'};
  for(const [key,value] of Object.entries(values)) {
    downloadPage=downloadPage.replaceAll(`{{${key}}}`,value);
    downloadScript=downloadScript.replaceAll(`{{${key}}}`,value);
  }
  if(/\{\{[A-Z_]+\}\}/.test(downloadPage+downloadScript)) throw new Error('Unfilled installer download placeholder.');
  await writeFile(path.join(site,'downloads',filename+'.html'),downloadPage);
  await writeFile(path.join(site,'downloads',scriptName),downloadScript);
} else {
  await cp(expected,path.join(site,'downloads',filename));
}
await cp(expected+'.sha256',path.join(site,'downloads',path.basename(expected)+'.sha256'));
const checksumUrl=new URL(`/downloads/${filename}.sha256`,PRODUCT_LINKS.setup).href;
downloads[platform]={url:new URL(`/downloads/${filename}${split?'.html':''}`,PRODUCT_LINKS.setup).href,checksumUrl,size};
}
let html=await readFile(path.join(root,'store/setup-guide.html'),'utf8');
const macSigningNote=mac.notarized?'This build is signed with a Developer ID and notarized.':mac.developerId?'This build is signed with a Developer ID and has not been notarized.':'This build is ad hoc signed and has not been notarized.';
for(const [key,value] of Object.entries({EXTENSION_VERSION:manifest.version,WINDOWS_VERSION:build.version,WINDOWS_URL:downloads.windows.url,WINDOWS_CHECKSUM_URL:downloads.windows.checksumUrl,WINDOWS_SIZE:downloads.windows.size,MAC_VERSION:mac.version,MAC_URL:downloads.macos.url,MAC_CHECKSUM_URL:downloads.macos.checksumUrl,MAC_SIZE:downloads.macos.size,MAC_SIGNING_NOTE:macSigningNote})) html=html.replaceAll(`{{${key}}}`,value);
if(/\{\{[A-Z_]+\}\}/.test(html)) throw new Error('Unfilled setup placeholder.');
await writeFile(path.join(site,'setup/index.html'),html);
console.log(`Prepared public setup and checksum-verified desktop downloads: ${companionVersion}.`);
return downloads;
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  preparePublicDownload().catch(error=>{console.error(error.message);process.exitCode=1;});
}
