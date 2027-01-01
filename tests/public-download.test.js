import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {BUILD_ROOT,assertSourceUnchanged} from '../scripts/build-common.js';
import {preparePublicDownload} from '../scripts/prepare-public-download.js';
import {checkUpdate,SETUP_URL} from '../companion/update-check.js';

const commit='a'.repeat(40),runtimeHash='b'.repeat(64);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const root=await mkdtemp(path.join(os.tmpdir(),'brightspace-download-'));
  t.after(async()=>{
    if(path.dirname(root)!==path.resolve(os.tmpdir()) || !path.basename(root).startsWith('brightspace-download-')) throw new Error('Unsafe test cleanup path.');
    await rm(root,{recursive:true,force:true});
  });
  for(const dir of ['extension','dist','store']) await mkdir(path.join(root,dir));
  await mkdir(path.join(root,'extension/icons'));
  await cp(path.join(BUILD_ROOT,'extension/icons/icon-32.png'),path.join(root,'extension/icons/icon-32.png'));
  await writeFile(path.join(root,'extension/manifest.json'),JSON.stringify({version:'0.10.0'}));
  for(const file of ['setup-guide.html','installer-download.html','installer-download.js','site.css']) await cp(path.join(BUILD_ROOT,'store',file),path.join(root,'store',file));
  for(const name of ['store/site-static','store/privacy-policy.md','store/assets/screenshots','companion/demo-assets','extension/icons/icon-48.png']) {
    await cp(path.join(BUILD_ROOT,name),path.join(root,name),{recursive:true});
  }
  const version='0.10.9.1';
  const writeBuild=async(platform,bytes)=>{
    const windows=platform==='windows-x64';
    const filename=`BrightspaceContext-${version}-${windows?'windows-x64-setup.exe':'macos-arm64.dmg'}`;
    const sha256=digest(bytes);
    const record={version,extensionVersion:'0.10.0',platform,sourceCommit:commit,sourceDirty:false,buildNodeVersion:'v22.23.4',nodeVersion:'22.23.4',nodeArchiveSha256:runtimeHash,artifactName:filename,sha256,...(windows?{}:{developerId:false,notarized:false})};
    await writeFile(path.join(root,'dist',filename),bytes);
    await writeFile(path.join(root,'dist',filename+'.sha256'),`${sha256}  ${filename}\n`);
    await writeFile(path.join(root,'dist',windows?'latest-build.json':'latest-macos-build.json'),JSON.stringify(record));
    return record;
  };
  const windows=await writeBuild('windows-x64',Buffer.from('synthetic Windows package'));
  const mac=await writeBuild('macos-arm64',Buffer.from('synthetic Mac package'));
  const site=path.join(root,'site');
  const prepare=()=>preparePublicDownload({root,site,expectedCommit:commit,companionVersion:version});
  return {root,site,version,windows,mac,writeBuild,prepare};
}

test('independent companion releases retain both platform links, instructions and checksums on regeneration',async t=>{
  const {site,version,windows,mac,writeBuild,prepare}=await fixture(t);
  const first=await prepare();
  const macBytes=await readFile(path.join(site,'downloads',mac.artifactName));
  await writeBuild('windows-x64',Buffer.from('replacement synthetic Windows package'));
  await prepare();
  const html=await readFile(path.join(site,'setup/index.html'),'utf8');
  assert.match(html,/Chrome extension 0\.10\.0/);
  assert.ok(html.includes(`Companion ${version}`));
  for(const record of [windows,mac]) {
    assert.ok(html.includes(`/downloads/${record.artifactName}.sha256`));
    const checksum=await readFile(path.join(site,'downloads',record.artifactName+'.sha256'),'utf8');
    assert.ok(checksum.endsWith(`${record.artifactName}\n`));
  }
  assert.ok(html.includes(first.macos.url));
  assert.match(html,/Windows 10\/11 x64/);assert.match(html,/macOS 13 or later/);
  assert.match(html,/Open controls/);assert.match(html,/Open dashboard/);assert.match(html,/ad hoc signed/);
  assert.ok((await readFile(path.join(site,'assets/icon.png'))).length);
  assert.deepEqual(await readFile(path.join(site,'downloads',mac.artifactName)),macBytes);
  assert.equal(await readFile(path.join(site,'downloads',windows.artifactName),'utf8'),'replacement synthetic Windows package');
});

test('paired preparation rejects mismatched commits, dirty builds and changed artifacts',async t=>{
  const {root,mac,prepare}=await fixture(t);
  const recordPath=path.join(root,'dist/latest-macos-build.json');
  await writeFile(recordPath,JSON.stringify({...mac,sourceCommit:'c'.repeat(40)}));
  await assert.rejects(prepare(),/same clean source commit/);
  await writeFile(recordPath,JSON.stringify({...mac,sourceDirty:true}));
  await assert.rejects(prepare(),/same clean source commit/);
  await writeFile(recordPath,JSON.stringify(mac));
  await writeFile(path.join(root,'dist',mac.artifactName),'modified');
  await assert.rejects(prepare(),/checksum differs/);
  assert.throws(()=>assertSourceUnchanged({sourceCommit:commit,sourceDirty:false},{sourceCommit:commit,sourceDirty:true}),/Source changed/);
});

test('large Mac preview downloads have their own verification page and script',async t=>{
  const {site,version,mac,writeBuild,prepare}=await fixture(t);
  const bytes=Buffer.alloc(26*1024*1024,7);
  const updated=await writeBuild('macos-arm64',bytes);
  const downloads=await prepare();
  assert.ok(downloads.macos.url.endsWith(mac.artifactName+'.html'));
  const page=await readFile(path.join(site,'downloads',mac.artifactName+'.html'),'utf8');
  assert.ok(page.includes(`download-${version}-macos.js`));assert.match(page,/macOS 13 or later/);
  const script=await readFile(path.join(site,'downloads',`download-${version}-macos.js`),'utf8');
  assert.ok(script.includes(updated.sha256));
  const parts=await Promise.all([1,2].map(i=>readFile(path.join(site,'downloads',`${mac.artifactName}.part${i}`))));
  assert.equal(digest(Buffer.concat(parts)),updated.sha256);
});

test('clean release staging contains the policy, review steps, demo API and all referenced local assets',async t=>{
  const {site,prepare}=await fixture(t);
  await prepare();
  const origin='https://brightspace-context.khin101.chatgpt.site';
  const file=url=>path.join(site,url,url.endsWith('/')?'index.html':'');
  for(const page of ['/','/setup/','/review/','/demo/']){
    const html=await readFile(file(page),'utf8');
    assert.doesNotMatch(html,/\{\{[A-Z_]+\}\}/);
    for(const [,value] of html.matchAll(/(?:href|src)="([^"]+)"/g)){
      const url=new URL(value,origin+page);
      if(url.origin===origin)assert.ok((await readFile(file(url.pathname))).length,value);
    }
  }
  const policy=await readFile(file('/'),'utf8');
  assert.match(policy,/assignment instructions/);
  assert.match(policy,/macOS Keychain/);
  assert.match(policy,/rendered images/);
  assert.match(await readFile(file('/review/'),'utf8'),/Open demo LMS/);
  const demo=async name=>JSON.parse(await readFile(file('/demo/'+name+'.json'),'utf8'));
  const {Courses}=await demo('d2l/le/manageCourses/api/mycourses');
  assert.equal(Courses.length,2);
  const terms=await demo('d2l/le/manageCourses/api/mysemesters');
  assert.equal(terms[0].Name,'Demo 2026 Fall');
  const files=new Set();
  function walk(modules){
    for(const m of modules){
      walk(m.Modules||[]);
      for(const item of m.Topics||[])if(item.TypeIdentifier==='File'&&!item.IsLocked)files.add(item.Url);
    }
  }
  for(const course of Courses)walk((await demo('d2l/api/le/1.82/'+course.OrgUnitId+'/content/toc')).Modules);
  assert.equal(files.size,3);
  for(const url of files)assert.deepEqual(await readFile(file(url)),await readFile(path.join(BUILD_ROOT,'companion/demo-assets',path.basename(url))));
  const attributes=await readFile(path.join(site,'.gitattributes'),'utf8');
  assert.match(attributes,/^demo\/content\/\* binary$/m);
  assert.match(attributes,/^downloads\/\*\.part\* binary$/m);
  const pdf=(await readFile(file('/demo/content/field-guide.pdf'))).toString('latin1');
  const start=Number(/startxref\s+(\d+)/.exec(pdf)?.[1]);
  assert.ok(Number.isInteger(start));
  assert.equal(pdf.slice(start,start+4),'xref');
  assert.match((await demo('d2l/api/le/1.82/990101/content/modules/991002')).Description.Html,/east gate/);
  assert.equal((await demo('library')).initial.length,2);
});

test('H07 generated setup HTML at 25 MiB and 25 MiB + 1 byte works with checkUpdate for both platforms',async t=>{
  const {site,version,writeBuild,prepare}=await fixture(t);
  for(const size of [25*1024*1024,25*1024*1024+1]) {
    await writeBuild('windows-x64',Buffer.alloc(size,1));
    await writeBuild('macos-arm64',Buffer.alloc(size,2));
    const downloads=await prepare();
    const expectedSuffix=size>25*1024*1024?'.html':'';
    assert.ok(downloads.windows.url.endsWith(`-windows-x64-setup.exe${expectedSuffix}`));
    assert.ok(downloads.macos.url.endsWith(`-macos-arm64.dmg${expectedSuffix}`));
    const html=await readFile(path.join(site,'setup/index.html'),'utf8');
    const fetchSetup=async()=>({
      ok:true,status:200,url:SETUP_URL,redirected:false,
      headers:new Headers({'content-type':'text/html; charset=utf-8'}),
      body:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(html));c.close();}}),
    });
    for(const [platform,arch,currentVersion,expectedStatus,expectedAvailable] of [
      ['win32','x64','0.10.9.0','update_available',true],
      ['win32','x64',version,'up_to_date',false],
      ['win32','x64','0.10.9.2','ahead',false],
      ['darwin','arm64','0.10.9.0','update_available',true],
      ['darwin','arm64',version,'up_to_date',false],
      ['darwin','arm64','0.10.9.2','ahead',false],
    ]) {
      const checked=await checkUpdate({fetch:fetchSetup,platform,arch,currentVersion});
      assert.equal(checked.status,expectedStatus,`${size} ${platform} ${currentVersion}`);
      assert.equal(checked.updateAvailable,expectedAvailable);
      assert.equal(checked.latestVersion,version);
    }
  }
});
