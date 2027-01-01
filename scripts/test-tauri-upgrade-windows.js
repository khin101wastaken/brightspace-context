import {openVault} from '../companion/vault.js';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {verifyPayload,startCompanion} from './smoke-windows.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const psScript=path.join(root,'scripts/test-tauri-upgrade-windows.ps1');
const psExe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function ps(action,args=[],timeout=45000) {
  const result=spawnSync(psExe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',psScript,'-Action',action,...args],{windowsHide:true,encoding:'utf8',timeout,maxBuffer:4*1024*1024});
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error(`PS ${action} failed (${result.status}): ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
function run(command,args,options={}) {
  const result=spawnSync(command,args,{windowsHide:true,encoding:'utf8',maxBuffer:8*1024*1024,timeout:180000,...options});
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error(`${path.basename(command)} failed (${result.status}): ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
async function freePort() {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}
async function waitRemoved(dir) {
  const deadline=Date.now()+15000;
  for(;;) {
    try {await stat(dir);} catch(error) {if(error.code==='ENOENT') return;throw error;}
    if(Date.now()>deadline) throw new Error(`Install directory not removed: ${dir}`);
    await delay(100);
  }
}
async function waitExited(child,timeout=12000) {
  const deadline=Date.now()+timeout;
  while(child.exitCode===null && child.signalCode===null) {
    if(Date.now()>deadline) throw new Error(`Process ${child.pid} did not exit.`);
    await delay(100);
  }
}
async function waitNoWorkers(pid,installDir,timeout=10000) {
  const deadline=Date.now()+timeout;
  for(;;) {
    const workers=JSON.parse(ps('child-workers',['-TargetPid',String(pid),'-InstallDir',installDir]) || '[]');
    const list=Array.isArray(workers)?workers:[workers];
    if(list.length===0) return;
    if(Date.now()>deadline) throw new Error(`Companion workers still running: ${list.join(',')}`);
    await delay(150);
  }
}
async function waitWorkers(pid,installDir,timeout=10000) {
  const deadline=Date.now()+timeout;
  for(;;) {
    const workers=JSON.parse(ps('child-workers',['-TargetPid',String(pid),'-InstallDir',installDir]) || '[]');
    const list=Array.isArray(workers)?workers:[workers];
    if(list.length>0) return list;
    if(Date.now()>deadline) throw new Error('Expected companion worker did not start.');
    await delay(150);
  }
}
function spawnDesktop(installDir,env,args=[]) {
  const child=spawn(path.join(installDir,'Brightspace Context.exe'),args,{env:{...process.env,...env},stdio:'ignore',windowsHide:false});
  const exited=once(child,'exit');
  exited.catch(()=>{});
  return {child,exited};
}
function compileInstaller(compiler,issPath,payloadDir,releaseDir,version,identity,group,fallbackDir,extraFlags=[]) {
  run(compiler,['/Q',`/DPayloadDir=${payloadDir}`,`/DReleaseDir=${releaseDir}`,`/DAppVersion=${version}`,`/DAppIdentity=${identity}`,`/DAppGroupName=${group}`,`/DAppDefaultDir=${fallbackDir}`,'/DFastTestBuild',...extraFlags,issPath]);
  return path.join(releaseDir,`BrightspaceContext-${version}-windows-x64-setup.exe`);
}

async function main() {
  if(process.platform!=='win32') throw new Error('Windows acceptance requires win32.');
  const oldPayload=path.resolve(process.argv[2]);
  const latest=JSON.parse(await readFile(path.join(root,'dist/latest-build.json'),'utf8'));
  const newPayload=path.resolve(process.argv[3] || latest.payload);
  const oldManifest=await verifyPayload(oldPayload),newManifest=await verifyPayload(newPayload);
  assert.equal(newManifest.desktopShell,'tauri','Expected Tauri payload');
  assert.ok(newManifest.files.some(file=>file.path==='app/companion/sync-scheduler.js'),'Missing sync-scheduler.js');
  const compiler=process.env.BRIGHTSPACE_ISCC || path.join(root,'.cache/build-tools/inno/ISCC.exe');

  const testRoot=path.join(root,'.cache/tauri-upgrade-tests');
  await mkdir(testRoot,{recursive:true});
  const work=await mkdtemp(path.join(testRoot,'run '));
  const install=path.join(work,'Application With Spaces');
  const home=path.join(work,'user profile');
  const cache=path.join(work,'user data','cache');
  const webview=path.join(work,'webview data');
  const codexHome=path.join(work,'codex home');
  const oldIssDir=path.join(work,'old-iss');
  await Promise.all([mkdir(home,{recursive:true}),mkdir(cache,{recursive:true}),mkdir(webview,{recursive:true}),mkdir(codexHome,{recursive:true}),mkdir(oldIssDir,{recursive:true})]);

  // Build the rollback installer using the real 0.10.1.8 Inno template + Stop-Tray.ps1.
  const oldIss=path.join(oldIssDir,'installer.iss');
  await writeFile(oldIss,execFileSync('git',['show','c9108fe:packaging/windows/installer.iss'],{cwd:root,encoding:'utf8'}));
  await writeFile(path.join(oldIssDir,'Stop-Tray.ps1'),execFileSync('git',['show','c9108fe:packaging/windows/Stop-Tray.ps1'],{cwd:root,encoding:'utf8'}));
  const newIss=path.join(root,'packaging/windows/installer.iss');

  const identity='BrightspaceContext.TauriTest.'+randomUUID();
  const group=identity;
  const fallback=path.join(work,'Fallback Must Not Be Used');
  const oldOut=path.join(work,'old-setup'),newOut=path.join(work,'new-setup');
  await Promise.all([mkdir(oldOut),mkdir(newOut)]);
  const oldExe=compileInstaller(compiler,oldIss,oldPayload,oldOut,oldManifest.version,identity,group,fallback);
  const newExe=compileInstaller(compiler,newIss,newPayload,newOut,newManifest.version,identity,group,fallback);
  const flags=['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART'];

  const report={from:oldManifest.version,to:newManifest.version,installDir:install,checks:[],skipped:[],limitations:[]};
  const initialRun=JSON.parse(ps('run-key'));
  const preProbe=JSON.parse(ps('probe-legacy'));
  const preLiveTrays=JSON.parse(ps('live-tray-pids',['-InstallDir',install]) || '[]');
  const legacyBusy=preProbe.mutex!=='clear' || preProbe.listener!=='clear';
  report.hostPreflight={runKeyReadable:initialRun.readable,runKeyExists:initialRun.exists,legacyMutex:preProbe.mutex,legacyListener:preProbe.listener,liveTrayCount:preLiveTrays.length};
  let installed=false,passed=false,activeProc=null,client=null,companion=null,mutexHolder=null,tcpServer=null;
  const desktopEnv=port=>({USERPROFILE:home,BRIGHTSPACE_CACHE_DIR:cache,BRIGHTSPACE_COMPANION_PORT:String(port),WEBVIEW2_USER_DATA_FOLDER:webview,CODEX_HOME:codexHome});
  const cleanupRunKey=({strict=false}={})=>{
    if(!initialRun.readable || initialRun.exists) return;
    const current=JSON.parse(ps('run-key'));
    if(!current.readable) {
      if(strict) throw new Error('Unable to verify HKCU Run key cleanup.');
      return;
    }
    if(current.exists && current.value.toLowerCase().includes(install.toLowerCase())) {
      const del=spawnSync(psExe,['-NoProfile','-NonInteractive','-Command',"Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'BrightspaceContextCompanion' -ErrorAction Stop"],{windowsHide:true,encoding:'utf8'});
      if(strict && del.status!==0) throw new Error('Failed to remove test HKCU Run key.');
      const after=JSON.parse(ps('run-key'));
      if(strict && (!after.readable || after.exists)) throw new Error('Test HKCU Run key still present after cleanup.');
    }
  };
  const uninstallMandatory=async(logName)=>{
    const unins=path.join(install,'unins000.exe');
    await stat(unins);
    run(unins,[...flags,`/LOG=${path.join(work,logName)}`]);
    await waitRemoved(install);
    installed=false;
  };
  const cleanupInstallBestEffort=async()=>{
    const unins=path.join(install,'unins000.exe');
    try {
      await stat(unins);
      run(unins,[...flags,`/LOG=${path.join(work,'uninstall-cleanup.log')}`]);
      await waitRemoved(install);
      installed=false;
    } catch(error) {
      console.error('Best-effort uninstall cleanup failed:',error.message);
    }
  };

  try {
    // ── Suite A: Clean install (first-run, pairing, Codex registration, MCP stdio read, uninstall retention)
    console.log('Suite A: Clean install…');
    run(newExe,[...flags,`/DIR=${install}`,`/LOG=${path.join(work,'clean-install.log')}`]);
    installed=true;
    assert.equal((await verifyPayload(install)).version,newManifest.version);
    const portA=await freePort();
    if(!legacyBusy) {
      const first=spawnDesktop(install,desktopEnv(portA));activeProc=first.child;
      const winA=JSON.parse(ps('wait-window',['-TargetPid',String(first.child.pid)]));
      const workersA=await waitWorkers(first.child.pid,install);
      assert.equal(ps('check-production-ui',['-TargetPid',String(first.child.pid),'-Handle',String(winA.handle),'-ExpectedVersion',newManifest.version,'-ExpectedBackground','off']),'ok');
      assert.equal(ps('click-quit',['-TargetPid',String(first.child.pid),'-Handle',String(winA.handle)]),'ok');
      await waitExited(first.child);activeProc=null;
      await waitNoWorkers(winA.pid,install);
      assert.ok(workersA.length>0);
    } else {
      report.skipped.push(`Clean-install Tauri UI first-run skipped because live legacy guard is active (mutex=${preProbe.mutex}, listener=${preProbe.listener}).`);
    }

    // Exercise pairing, Codex registration, and fresh MCP stdio read against the installed companion.
    const mgmtToken=randomBytes(32).toString('hex');
    const compA=spawn(path.join(install,'runtime/node.exe'),[path.join(install,'app/companion/start.js'),'--tray'],{
      env:{...process.env,...desktopEnv(portA),BRIGHTSPACE_MANAGEMENT_TOKEN:mgmtToken},stdio:['pipe','pipe','pipe'],windowsHide:true,
    });
    const compAExit=once(compA,'exit');
    let outA='',errA='';
    compA.stderr.on('data',c=>{errA+=c;});
    const readyA=await new Promise((resolve,reject)=>{
      const t=setTimeout(()=>reject(new Error('Installed companion did not start: '+errA)),20000);
      compA.stdout.on('data',c=>{
        outA+=c;
        const url=outA.match(/Address: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        const code=outA.match(/Pairing code: ([a-f0-9]{10})/)?.[1];
        if(url && code) {clearTimeout(t);resolve({url,code});}
      });
      compA.once('exit',()=>reject(new Error('Installed companion exited: '+errA)));
    });
    try {
      const origin=`chrome-extension://${'c'.repeat(32)}`;
      const pairRes=await fetch(readyA.url+'/v1/pair',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({code:readyA.code})});
      assert.equal(pairRes.status,200);
      const {token}=await pairRes.json();
      const headers={Origin:origin,Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
      const pdfBytes=Buffer.from('%PDF-1.4\nCLEAN_INSTALL_FIXTURE\n%%EOF');
      const meta={courseId:'101',topicId:'1',title:'Clean PDF',courseTitle:'Clean Course',modulePath:['Week 1'],sourceUrl:'https://brightspace.nyu.edu/content/enforced/101/clean.pdf',lastModifiedAt:'2026-01-01T00:00:00Z'};
      await (await fetch(readyA.url+'/v1/catalog/semesters',{method:'PUT',headers,body:JSON.stringify({semesterId:'5',title:'Spring 2027',updatedAt:new Date().toISOString(),courses:[{courseId:'101',title:'Clean Course',status:'complete',coverage:'full-toc',lastScannedAt:new Date().toISOString(),entries:[{key:'module:1',id:'1',kind:'module',contentType:'module',title:'Week 1'},{key:'document:1',id:'1',kind:'document',contentType:'file',title:'Clean PDF',parentKey:'module:1',sourceUrl:meta.sourceUrl,lastModifiedAt:meta.lastModifiedAt}]}]})})).json();
      const lookup=await (await fetch(readyA.url+'/v1/cache/lookup',{method:'POST',headers,body:JSON.stringify(meta)})).json();
      const up=await fetch(readyA.url+'/v1/cache/uploads/'+lookup.uploadId,{method:'PUT',headers:{Origin:origin,Authorization:`Bearer ${token}`},body:pdfBytes});
      assert.equal(up.status,200);
      const regRes=await fetch(readyA.url+'/manage/api/codex',{method:'POST',headers:{Origin:readyA.url,Authorization:`Bearer ${mgmtToken}`}});
      assert.equal(regRes.status,200);
      assert.equal((await regRes.json()).state,'added');
      const configToml=await readFile(path.join(codexHome,'config.toml'),'utf8');
      assert.ok(configToml.includes('brightspace-context'));
      client=new Client({name:'clean-install-mcp',version:'1.0.0'});
      await client.connect(new StdioClientTransport({command:path.join(install,'runtime/node.exe'),args:[path.join(install,'app/mcp/start.js')],env:{BRIGHTSPACE_CACHE_DIR:cache,BRIGHTSPACE_COMPANION_PORT:String(portA)},stderr:'pipe'}));
      const doc=JSON.parse((await client.callTool({name:'request_document',arguments:{courseId:'101',key:'document:1'}})).content[0].text);
      assert.equal(doc.source,'cache');
      const blob=await client.readResource({uri:doc.document.uri});
      assert.deepEqual(Buffer.from(blob.contents[0].blob,'base64'),pdfBytes);
      await client.close();client=null;
      compA.stdin.end();
      await compAExit;
      // Uninstall data retention check.
      await uninstallMandatory('uninstall-clean.log');
      const vaultA=await openVault(cache);
      assert.equal((await vaultA.readJson('pairing.json')).token,token);
      assert.deepEqual(await vaultA.read(doc.documentId+'.pdf'),pdfBytes);
      await assert.rejects(stat(path.join(cache,'pairing.json')),e=>e.code==='ENOENT');
      report.checks.push(legacyBusy
        ? 'clean install: pairing, Codex registration, fresh MCP stdio read, and uninstall vault retention passed (Tauri UI first-run blocked by live 0.10.1.8)'
        : 'clean install: first-run Tauri owner UI & Quit, pairing, Codex registration, fresh MCP stdio read, and uninstall vault retention passed');
    } finally {
      if(compA.exitCode===null) {compA.stdin.end();await compAExit.catch(()=>{});}
    }

    // ── Suite B: Production owner lifecycle (background off/on, tray menu, reopen, --background, Launch at sign-in)
    console.log('Suite B: Production owner lifecycle…');
    run(newExe,[...flags,`/DIR=${install}`,`/LOG=${path.join(work,'lifecycle-install.log')}`]);
    installed=true;
    if(!legacyBusy) {
      const bgFile=path.join(home,'BrightspaceContext','desktop','background.json');
      const portB=await freePort();
      // 1. Close with background.json absent (default off) exits app & worker.
      const b1=spawnDesktop(install,desktopEnv(portB));activeProc=b1.child;
      const w1=JSON.parse(ps('wait-window',['-TargetPid',String(b1.child.pid)]));
      await waitWorkers(b1.child.pid,install);
      ps('close-window',['-TargetPid',String(b1.child.pid),'-Handle',String(w1.handle)]);
      await waitExited(b1.child);activeProc=null;
      await waitNoWorkers(w1.pid,install);

      // 2. Enable background.json -> verify persisted -> Close hides & keeps worker alive -> tray menu checks -> Open restores HWND -> Quit stops app & worker.
      const b2=spawnDesktop(install,desktopEnv(portB));activeProc=b2.child;
      const w2=JSON.parse(ps('wait-window',['-TargetPid',String(b2.child.pid)]));
      const workers2=await waitWorkers(b2.child.pid,install);
      assert.equal(ps('toggle-background',['-TargetPid',String(b2.child.pid),'-Handle',String(w2.handle),'-ExpectedBackground','on']),'ok');
      assert.deepEqual(JSON.parse(await readFile(bgFile,'utf8')),{version:1,background:true});
      ps('close-window',['-TargetPid',String(b2.child.pid),'-Handle',String(w2.handle)]);
      await delay(400);
      assert.equal(ps('observe-window',['-TargetPid',String(b2.child.pid),'-Handle',String(w2.handle)]),'hidden');
      assert.ok((await waitWorkers(b2.child.pid,install)).includes(workers2[0]),'Worker stopped when hiding to tray');
      const menuLabels=ps('tray-open',['-TargetPid',String(b2.child.pid)]);
      assert.equal(menuLabels,'Open Brightspace Context|Setup guide|Quit');
      await delay(300);
      assert.equal(ps('observe-window',['-TargetPid',String(b2.child.pid),'-Handle',String(w2.handle)]),'visible');
      ps('close-window',['-TargetPid',String(b2.child.pid),'-Handle',String(w2.handle)]);
      await delay(400);
      assert.equal(ps('observe-window',['-TargetPid',String(b2.child.pid),'-Handle',String(w2.handle)]),'hidden');
      ps('tray-quit',['-TargetPid',String(b2.child.pid)]);
      await waitExited(b2.child);activeProc=null;
      await waitNoWorkers(w2.pid,install);
      report.checks.push('lifecycle: Close exits when background.json off, hides when on, tray menu verified (Open Brightspace Context, Setup guide, Quit), reopen restored original HWND, Quit stopped app & worker');

      // 3. Relaunch with --background when background.json is true -> starts hidden, second launch activates original window.
      const b3=spawnDesktop(install,desktopEnv(portB),['--background']);activeProc=b3.child;
      const w3=JSON.parse(ps('wait-hidden-window',['-TargetPid',String(b3.child.pid)]));
      await waitWorkers(b3.child.pid,install);
      await delay(500);
      assert.equal(ps('observe-window',['-TargetPid',String(b3.child.pid),'-Handle',String(w3.handle)]),'hidden');
      const activator=spawnDesktop(install,desktopEnv(portB));
      const [actCode]=await activator.exited;
      assert.equal(actCode,0,'Second launch should signal primary and exit 0');
      await delay(500);
      assert.equal(ps('observe-window',['-TargetPid',String(b3.child.pid),'-Handle',String(w3.handle)]),'visible');

      // 4. Launch at sign-in toggle (only if Run key is readable and absent right before mutation).
      const runBefore=JSON.parse(ps('run-key'));
      if(initialRun.readable && !initialRun.exists && runBefore.readable && !runBefore.exists) {
        try {
          ps('toggle-startup',['-TargetPid',String(b3.child.pid),'-Handle',String(w3.handle)]);
          const deadline=Date.now()+4000;
          let onState;
          while(Date.now()<deadline) {
            onState=JSON.parse(ps('run-key'));
            assert.equal(onState.readable,true,'HKCU Run key became unreadable');
            if(onState.exists) break;
            await delay(100);
          }
          assert.equal(onState.exists,true,'Expected Run key to be written');
          assert.equal(onState.value,`"${path.join(install,'Brightspace Context.exe')}" --background`);
          ps('toggle-startup',['-TargetPid',String(b3.child.pid),'-Handle',String(w3.handle)]);
          const deadlineOff=Date.now()+4000;
          let offState;
          while(Date.now()<deadlineOff) {
            offState=JSON.parse(ps('run-key'));
            assert.equal(offState.readable,true,'HKCU Run key became unreadable');
            if(!offState.exists) break;
            await delay(100);
          }
          assert.equal(offState.exists,false,'Expected Run key to be removed');
          report.checks.push('lifecycle: --background starts hidden, second launch activates original HWND, Launch at sign-in sets and removes exact HKCU Run value');
        } finally {
          cleanupRunKey({strict:true});
        }
      } else {
        report.skipped.push('Launch at sign-in mutation skipped because HKCU Run BrightspaceContextCompanion was unreadable or already existed.');
      }
      assert.equal(ps('click-quit',['-TargetPid',String(b3.child.pid),'-Handle',String(w3.handle)]),'ok');
      await waitExited(b3.child);activeProc=null;
      await waitNoWorkers(w3.pid,install);
    } else {
      report.skipped.push(`Production owner lifecycle skipped because live legacy guard is active (mutex=${preProbe.mutex}, listener=${preProbe.listener}).`);
      if(initialRun.exists) report.skipped.push('Launch at sign-in mutation skipped because HKCU Run BrightspaceContextCompanion already existed for live install.');
    }

    // ── Suite C: Legacy tray collision guard (real live 0.10.1.8 when occupied, or synthetic holders when clear)
    console.log('Suite C: Legacy tray collision guard…');
    if(!legacyBusy) {
      // C1: synthetic legacy mutex
      mutexHolder=spawn(psExe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',psScript,'-Action','hold-mutex'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
      const [readyBuf]=await once(mutexHolder.stdout,'data',{signal:AbortSignal.timeout(8000)});
      assert.equal(readyBuf.toString().trim(),'ready');
      const g1=spawnDesktop(install,desktopEnv(await freePort()));activeProc=g1.child;
      const d1=JSON.parse(ps('inspect-msgbox',['-TargetPid',String(g1.child.pid)]));
      assert.match(d1.body,/Exit companion/);
      const [code1]=await Promise.race([g1.exited,delay(15000).then(()=>{throw new Error('Mutex dialog process did not exit within 15s.');})]);activeProc=null;
      assert.equal(code1,2,'Expected exit code 2 when legacy mutex is occupied');
      await waitNoWorkers(g1.child.pid,install);
      mutexHolder.stdin.end();
      await once(mutexHolder,'exit');mutexHolder=null;

      // C2: synthetic listener on 127.0.0.1:47653 verifying zero bytes sent
      let receivedBytes=0;
      tcpServer=createServer(sock=>{sock.on('data',buf=>{receivedBytes+=buf.length;});});
      await new Promise((resolve,reject)=>{tcpServer.once('error',reject);tcpServer.listen(47653,'127.0.0.1',resolve);});
      const g2=spawnDesktop(install,desktopEnv(await freePort()));activeProc=g2.child;
      const d2=JSON.parse(ps('inspect-msgbox',['-TargetPid',String(g2.child.pid)]));
      assert.match(d2.body,/47653/);
      const [code2]=await Promise.race([g2.exited,delay(15000).then(()=>{throw new Error('Listener dialog process did not exit within 15s.');})]);activeProc=null;
      assert.equal(code2,2,'Expected exit code 2 when port 47653 is occupied');
      assert.equal(receivedBytes,0,'Collision probe must send zero bytes');
      await waitNoWorkers(g2.child.pid,install);
      await new Promise(resolve=>tcpServer.close(resolve));tcpServer=null;
      report.checks.push('collision guard: synthetic legacy mutex and port 47653 listener (0 bytes received) each showed native MessageBoxW copy and exited with code 2');
    } else {
      const guardCache=path.join(work,'collision-cache');
      await mkdir(guardCache,{recursive:true});
      const live=spawnDesktop(install,{...desktopEnv(await freePort()),BRIGHTSPACE_CACHE_DIR:guardCache});activeProc=live.child;
      // Poll for child workers while the collision process is active (before dismissing MessageBoxW).
      const observedWorkers=[];
      let pollError=null;
      const pollDone=(async()=>{
        while(live.child.exitCode===null && live.child.signalCode===null) {
          try {
            const list=JSON.parse(ps('child-workers',['-TargetPid',String(live.child.pid),'-InstallDir',install]) || '[]');
            const arr=Array.isArray(list)?list:[list];
            if(arr.length>0) observedWorkers.push(...arr);
          } catch(error) {pollError=error;break;}
          await delay(200);
        }
      })();
      const dlg=JSON.parse(ps('inspect-msgbox',['-TargetPid',String(live.child.pid)]));
      console.log('Collision dialog:',JSON.stringify(dlg));
      assert.equal(dlg.title,'Brightspace Context');
      if(preProbe.mutex==='occupied') assert.match(dlg.body,/Exit companion/);
      else assert.match(dlg.body,/47653/);
      const [exitCode]=await Promise.race([live.exited,delay(15000).then(()=>{throw new Error('Dialog process did not exit within 15s after dismissal.');})]);activeProc=null;
      await pollDone;
      assert.equal(pollError,null,'Worker polling failed during collision check');
      assert.equal(exitCode,2,'Expected exit code 2 when live legacy tray/listener is occupied');
      assert.deepEqual(observedWorkers,[],'Collision process spawned a worker while active');
      await waitNoWorkers(live.child.pid,install);
      assert.deepEqual(await readdir(guardCache),[],'Collision process wrote to cache directory');
      const postProbe=JSON.parse(ps('probe-legacy'));
      const postLiveTrays=JSON.parse(ps('live-tray-pids',['-InstallDir',install]) || '[]');
      const postRun=JSON.parse(ps('run-key'));
      assert.deepEqual(postProbe,preProbe,'Live legacy mutex/listener state changed during collision check');
      assert.deepEqual(postLiveTrays,preLiveTrays,'Live tray process list changed during collision check');
      assert.deepEqual(postRun,initialRun,'HKCU Run key changed during collision check');
      report.checks.push(`collision guard (live host, mutex=${preProbe.mutex}, listener=${preProbe.listener}): native MessageBoxW showed "${dlg.body}", exited with code 2, no workers observed during polling or after exit, cache remained empty, and live tray PIDs/listener/Run key matched preflight`);
    }

    // ── Suite D: Rollback 0.10.1.9 -> 0.10.1.8 (with Tauri + MCP active, preserving settings/vault/pairing/sync-schedule.json.vault) and re-upgrade
    console.log('Suite D: Rollback to 0.10.1.8 and re-upgrade…');
    const rbCache=path.join(work,'rollback data','cache');await mkdir(rbCache,{recursive:true});
    const portD=await freePort();
    companion=await startCompanion(path.join(install,'runtime/node.exe'),install,rbCache,portD,true);
    const originD=`chrome-extension://${'d'.repeat(32)}`;
    const pairD=await (await fetch(companion.url+'/v1/pair',{method:'POST',headers:{Origin:originD,'Content-Type':'application/json'},body:JSON.stringify({code:companion.code})})).json();
    const headersD={Origin:originD,Authorization:`Bearer ${pairD.token}`,'Content-Type':'application/json'};
    const pdfD=Buffer.from('%PDF-1.4\nROLLBACK_FIXTURE\n%%EOF');
    const metaD={courseId:'200',topicId:'50',title:'Rollback PDF',courseTitle:'Rollback Course',modulePath:['Week 1'],sourceUrl:'https://brightspace.nyu.edu/content/enforced/200/rb.pdf',lastModifiedAt:'2026-01-01T00:00:00Z'};
    await fetch(companion.url+'/v1/catalog/semesters',{method:'PUT',headers:headersD,body:JSON.stringify({semesterId:'9',title:'Winter 2027',updatedAt:new Date().toISOString(),courses:[{courseId:'200',title:'Rollback Course',status:'complete',coverage:'full-toc',lastScannedAt:new Date().toISOString(),entries:[{key:'module:50',id:'50',kind:'module',contentType:'module',title:'Week 1'},{key:'document:50',id:'50',kind:'document',contentType:'file',title:'Rollback PDF',parentKey:'module:50',sourceUrl:metaD.sourceUrl,lastModifiedAt:metaD.lastModifiedAt}]}]})});
    const lookupD=await (await fetch(companion.url+'/v1/cache/lookup',{method:'POST',headers:headersD,body:JSON.stringify(metaD)})).json();
    await fetch(companion.url+'/v1/cache/uploads/'+lookupD.uploadId,{method:'PUT',headers:{Origin:originD,Authorization:`Bearer ${pairD.token}`},body:pdfD});
    const handoverRes=await fetch(companion.url+'/v1/sync-schedule/handover',{method:'POST',headers:headersD,body:JSON.stringify({version:1,legacySchedule:{semesterId:'9',enabledAt:Date.now()-60000},legacyAttempt:null,legacyScheduleUpdatedAt:Date.now()-60000})});
    assert.equal(handoverRes.status,200);
    const schedState=await handoverRes.json();
    assert.equal(schedState.owner,'companion');assert.equal(schedState.semesterId,'9');
    const setRes=await fetch(companion.url+'/v1/settings',{method:'POST',headers:headersD,body:JSON.stringify({allowTemporaryExports:false})});
    assert.equal(setRes.status,200);
    client=new Client({name:'rollback-mcp',version:'1.0.0'});
    await client.connect(new StdioClientTransport({command:path.join(install,'runtime/node.exe'),args:[path.join(install,'app/mcp/start.js')],env:{BRIGHTSPACE_CACHE_DIR:rbCache,BRIGHTSPACE_COMPANION_PORT:String(portD)},stderr:'pipe'}));
    const docD=JSON.parse((await client.callTool({name:'request_document',arguments:{courseId:'200',key:'document:50'}})).content[0].text);
    assert.equal(docD.source,'cache');
    await companion.stop();companion=null;

    const schedFile=path.join(rbCache,'sync-schedule.json.vault');
    const settingsFile=path.join(rbCache,'settings.json.vault');
    const pairingFile=path.join(rbCache,'pairing.json.vault');
    const schedHash=sha256(await readFile(schedFile));
    const settingsHash=sha256(await readFile(settingsFile));
    const pairingHash=sha256(await readFile(pairingFile));

    // Leave 0.10.1.9 Tauri exe (+ worker when legacy guard is clear) + MCP active while rolling back to 0.10.1.8 (no /DIR).
    const running9=spawnDesktop(install,{USERPROFILE:home,BRIGHTSPACE_CACHE_DIR:rbCache,BRIGHTSPACE_COMPANION_PORT:String(portD),WEBVIEW2_USER_DATA_FOLDER:webview});
    activeProc=running9.child;
    if(!legacyBusy) await waitWorkers(running9.child.pid,install);
    else await delay(2500);
    const rollbackLog=path.join(work,'rollback.log');
    run(oldExe,[...flags,`/LOG=${rollbackLog}`]);
    await waitExited(running9.child);activeProc=null;
    const rbLogText=await readFile(rollbackLog,'utf8');
    assert.match(rbLogText,/Stopped the installed companion tray and waited for its worker/);
    assert.equal((await verifyPayload(install)).version,oldManifest.version);
    assert.ok(await stat(path.join(install,'Brightspace Context.exe.config')),'0.10.1.8 exe.config should be restored');
    // MCP stays connected across rollback on identical Node 22.23.4.
    await client.ping();
    companion=await startCompanion(path.join(install,'runtime/node.exe'),install,rbCache,portD,true);
    const st8=await (await fetch(companion.url+'/v1/status',{headers:headersD})).json();
    assert.equal(st8.files,1);assert.equal(st8.allowTemporaryExports,false);
    const reread=JSON.parse((await client.callTool({name:'request_document',arguments:{courseId:'200',key:'document:50'}})).content[0].text);
    assert.equal(reread.source,'cache');
    assert.deepEqual(Buffer.from((await client.readResource({uri:reread.document.uri})).contents[0].blob,'base64'),pdfD);
    await companion.stop();companion=null;
    // sync-schedule.json.vault must survive untouched!
    assert.equal(sha256(await readFile(schedFile)),schedHash,'sync-schedule.json.vault was altered during 0.10.1.8 rollback');
    assert.equal(sha256(await readFile(settingsFile)),settingsHash,'settings.json.vault changed during rollback');
    assert.equal(sha256(await readFile(pairingFile)),pairingHash,'pairing.json.vault changed during rollback');

    // Re-upgrade back to 0.10.1.9 (no /DIR) and verify sync-schedule.json.vault is still readable.
    run(newExe,[...flags,`/LOG=${path.join(work,'reupgrade.log')}`]);
    assert.equal((await verifyPayload(install)).version,newManifest.version);
    await assert.rejects(stat(path.join(install,'Brightspace Context.exe.config')),e=>e.code==='ENOENT');
    await client.ping();await client.close();client=null;
    companion=await startCompanion(path.join(install,'runtime/node.exe'),install,rbCache,portD,true);
    const schedAfter=await (await fetch(companion.url+'/v1/sync-schedule',{headers:headersD})).json();
    assert.equal(schedAfter.owner,'companion');assert.equal(schedAfter.semesterId,'9');
    await companion.stop();companion=null;
    report.checks.push(legacyBusy
      ? 'rollback: 0.10.1.8 stopped Tauri exe (blocked on live legacy guard without worker), kept MCP alive, restored exe.config, preserved settings/pairing/vault and exact sync-schedule.json.vault SHA-256; re-upgrade to 0.10.1.9 removed exe.config and read schedule intact'
      : 'rollback: 0.10.1.8 stopped Tauri exe/worker, kept MCP alive, preserved settings/pairing/vault and exact sync-schedule.json.vault SHA-256; re-upgrade to 0.10.1.9 removed exe.config and read schedule intact');

    await uninstallMandatory('uninstall-final.log');
    report.limitations.push('CompanionPanel does not yet display pairing codes or a production Codex registration button; Suite A verified those via the installed companion /v1/pair and /manage/api/codex endpoints.');
    report.limitations.push('Setup guide tray item label verified without invoking ShellExecuteW against the user default browser.');
    report.limitations.push('Phase A disposable Chrome handover/rollback checks and real signed-in NYU Windows acceptance + reboot sign-in check remain separate manual/live gates.');
    await writeFile(path.join(testRoot,'latest-report.json'),JSON.stringify({...report,passed:true},null,2)+'\n');
    passed=true;
    console.log(JSON.stringify({...report,passed:true},null,2));
  } finally {
    if(mutexHolder) {mutexHolder.stdin.end();await once(mutexHolder,'exit').catch(()=>{});}
    if(tcpServer) await new Promise(resolve=>tcpServer.close(resolve)).catch(()=>{});
    await client?.close().catch(()=>{});
    await companion?.stop().catch(()=>{});
    if(activeProc && activeProc.exitCode===null) {activeProc.kill();await waitExited(activeProc,5000).catch(()=>{});}
    cleanupRunKey({strict:false});
    if(installed) await cleanupInstallBestEffort();
    if(!passed) await writeFile(path.join(testRoot,'last-failure.json'),JSON.stringify({...report,passed:false},null,2)+'\n');
    if(passed && !installed) {
      const resolved=path.resolve(work);
      if(resolved.startsWith(path.resolve(testRoot)+path.sep) && path.basename(resolved).startsWith('run ')) {
        await rm(resolved,{recursive:true,force:true,maxRetries:20,retryDelay:100});
      }
    } else console.error('Logs retained at '+work);
  }
}

main().catch(error=>{console.error(error.stack || error.message);process.exitCode=1;});
