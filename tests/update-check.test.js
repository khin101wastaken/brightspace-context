import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {checkUpdate,SETUP_URL} from '../companion/update-check.js';
import {COMPANION_VERSION} from '../companion/version.js';
import {createManagement} from '../companion/manage.js';

function htmlResponse(html,{status=200,headers={'content-type':'text/html; charset=utf-8'},url='',redirected=false}={}) {
  const bytes=new TextEncoder().encode(html);
  const stream=new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    ok:status>=200 && status<300,
    status,
    url,
    redirected,
    headers:new Headers(headers),
    body:stream,
    text() {throw new Error('response.text() must not be called');},
    arrayBuffer() {throw new Error('response.arrayBuffer() must not be called');},
  };
}

function pageWithLinks(...hrefs) {
  return `<!doctype html><html><body>${hrefs.map(h=>`<a href="${h}">Download</a>`).join('')}</body></html>`;
}

function mockRes() {
  const headers={};
  let status=0;
  let body='';
  return {
    setHeader(name,value) {headers[name.toLowerCase()]=value;},
    writeHead(code,extra={}) {
      status=code;
      for(const [k,v] of Object.entries(extra)) headers[k.toLowerCase()]=v;
    },
    end(chunk='') {body+=String(chunk);},
    get status() {return status;},
    get headers() {return headers;},
    json() {return JSON.parse(body);},
  };
}

test('unsupported platforms and architectures skip fetch',async()=>{
  let calls=0;
  const fetch=()=>{calls++;throw new Error('must not fetch');};
  for(const [platform,arch] of [['linux','x64'],['darwin','x64'],['win32','arm64'],['win32','ia32'],['freebsd','x64'],['win32:x64','']]) {
    const result=await checkUpdate({fetch,platform,arch,currentVersion:'0.10.1.6'});
    assert.equal(result.status,'unsupported');
    assert.equal(result.supported,false);
    assert.equal(result.updateAvailable,false);
    assert.equal(result.setupUrl,null);
    assert.equal(result.latestVersion,null);
  }
  assert.equal(calls,0);
});

test('invalid currentVersion returns error without calling fetch',async()=>{
  let calls=0;
  const fetch=()=>{calls++;throw new Error('must not fetch');};
  for(const bad of ['','invalid','0.10','0.10.1.2.3','v0.10.1',null,123]) {
    const result=await checkUpdate({fetch,platform:'win32',arch:'x64',currentVersion:bad});
    assert.equal(result.status,'error');
    assert.equal(result.updateAvailable,false);
    assert.equal(result.setupUrl,null);
  }
  assert.equal(calls,0);
});

test('numeric version comparisons and missing 4th segment default to 0',async()=>{
  const fetchWin=version=>async()=>htmlResponse(pageWithLinks(`/downloads/BrightspaceContext-${version}-windows-x64-setup.exe`));

  const newer3=await checkUpdate({fetch:fetchWin('0.10.2'),platform:'win32',arch:'x64',currentVersion:'0.10.1.6'});
  assert.equal(newer3.status,'update_available');
  assert.equal(newer3.updateAvailable,true);
  assert.equal(newer3.latestVersion,'0.10.2');
  assert.equal(newer3.setupUrl,SETUP_URL);
  assert.equal(newer3.preview,false);

  const newer4=await checkUpdate({fetch:fetchWin('0.10.1.7'),platform:'win32',arch:'x64',currentVersion:'0.10.1.6'});
  assert.equal(newer4.status,'update_available');
  assert.equal(newer4.latestVersion,'0.10.1.7');

  const numeric=await checkUpdate({fetch:fetchWin('0.10.10'),platform:'win32',arch:'x64',currentVersion:'0.10.2'});
  assert.equal(numeric.status,'update_available');
  assert.equal(numeric.latestVersion,'0.10.10');

  const equalMissing4=await checkUpdate({fetch:fetchWin('0.10.1.0'),platform:'win32',arch:'x64',currentVersion:'0.10.1'});
  assert.equal(equalMissing4.status,'up_to_date');
  assert.equal(equalMissing4.updateAvailable,false);
  assert.equal(equalMissing4.setupUrl,null);

  const equalImplicit4=await checkUpdate({fetch:fetchWin('0.10.1'),platform:'win32',arch:'x64',currentVersion:'0.10.1.0'});
  assert.equal(equalImplicit4.status,'up_to_date');
  assert.equal(equalImplicit4.updateAvailable,false);
  assert.equal(equalImplicit4.setupUrl,null);

  const newerImplicit4=await checkUpdate({fetch:fetchWin('0.10.1.1'),platform:'win32',arch:'x64',currentVersion:'0.10.1'});
  assert.equal(newerImplicit4.status,'update_available');
  assert.equal(newerImplicit4.latestVersion,'0.10.1.1');

  const aheadPublic=await checkUpdate({fetch:fetchWin('0.10.1'),platform:'win32',arch:'x64',currentVersion:'0.10.1.6'});
  assert.equal(aheadPublic.status,'ahead');
  assert.equal(aheadPublic.updateAvailable,false);
  assert.equal(aheadPublic.setupUrl,null);

  const aheadRev=await checkUpdate({fetch:fetchWin('0.10.1.5'),platform:'win32',arch:'x64',currentVersion:'0.10.1.6'});
  assert.equal(aheadRev.status,'ahead');
  assert.equal(aheadRev.updateAvailable,false);
  assert.equal(aheadRev.setupUrl,null);

  const aheadNumeric=await checkUpdate({fetch:fetchWin('0.9.99'),platform:'win32',arch:'x64',currentVersion:'0.10.1.6'});
  assert.equal(aheadNumeric.status,'ahead');
  assert.equal(aheadNumeric.updateAvailable,false);

  const sameExact=await checkUpdate({fetch:fetchWin(COMPANION_VERSION),platform:'win32',arch:'x64'});
  assert.equal(sameExact.status,'up_to_date');
  assert.equal(sameExact.currentVersion,COMPANION_VERSION);
  assert.equal(sameExact.updateAvailable,false);
  assert.equal(sameExact.setupUrl,null);
});

test('Mac arm64 is labeled preview and uses dmg links only',async()=>{
  const html=pageWithLinks(
    'https://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe',
    'https://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg',
  );
  const newer=await checkUpdate({
    fetch:async()=>htmlResponse(html),
    platform:'darwin',
    arch:'arm64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(newer.status,'update_available');
  assert.equal(newer.platform,'macos-arm64');
  assert.equal(newer.preview,true);
  assert.equal(newer.latestVersion,'0.10.2');
  assert.equal(newer.setupUrl,SETUP_URL);
  assert.match(newer.message,/Mac arm64 preview/);

  const ahead=await checkUpdate({
    fetch:async()=>htmlResponse(pageWithLinks('/downloads/BrightspaceContext-0.10.1-macos-arm64.dmg')),
    platform:'darwin',
    arch:'arm64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(ahead.status,'ahead');
  assert.equal(ahead.preview,true);
  assert.equal(ahead.updateAvailable,false);
  assert.equal(ahead.setupUrl,null);
  assert.match(ahead.message,/Mac arm64 preview/);
});

test('selects highest valid link across single-quoted, double-quoted, absolute, and /downloads/ hrefs',async()=>{
  const html=`<!doctype html><html><body>
    <a class="btn" href='/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe'>Old</a>
    <a
      HREF="https://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-0.10.10-windows-x64-setup.exe"
      data-label="latest">Latest</a>
    <a href="/downloads/BrightspaceContext-0.10.3.9-windows-x64-setup.exe">Middle</a>
  </body></html>`;
  const result=await checkUpdate({
    fetch:async()=>htmlResponse(html),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(result.status,'update_available');
  assert.equal(result.latestVersion,'0.10.10');
  assert.equal(result.setupUrl,SETUP_URL);
});

test('ignores malicious, external, query, fragment, bad, unquoted, commented, script, and other-platform links',async()=>{
  const maliciousHtml=`<!doctype html><html><head>
    <title><a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">title</a></title>
    <link rel="alternate" href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">
    <style>a { content: '<a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">'; }</style>
    <script>const x = '<a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">';</script>
  </head><body>
    <!-- <a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">comment</a> -->
    <textarea><a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">textarea</a></textarea>
    <noscript><a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">noscript</a></noscript>
    <a href="https://evil.example/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">external</a>
    <a href="https://brightspace-context.khin101.chatgpt.site.evil.example/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">suffix</a>
    <a href="https://evil.brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">subdomain</a>
    <a href="https://brightspace-context.khin101.chatgpt.site@evil.example/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">userinfo</a>
    <a href="http://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">http</a>
    <a href="https://brightspace-context.khin101.chatgpt.site:8443/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">port</a>
    <a href="//brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">protocol-relative</a>
    <a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe?ref=x">query</a>
    <a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe#top">fragment</a>
    <a href="/downloads/../other/BrightspaceContext-9.9.9-windows-x64-setup.exe">traversal</a>
    <a href="/downloads/sub/BrightspaceContext-9.9.9-windows-x64-setup.exe">nested</a>
    <a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe.zip">extra-ext</a>
    <a href="/downloads/BrightspaceContext-v9.9.9-windows-x64-setup.exe">v-prefix</a>
    <a href="/downloads/BrightspaceContext-9.9-windows-x64-setup.exe">two-part</a>
    <a href="/downloads/BrightspaceContext-9.9.9.9.9-windows-x64-setup.exe">five-part</a>
    <a href="/downloads/BrightspaceContext-9.9.9-beta-windows-x64-setup.exe">prerelease</a>
    <a href="/downloads/BrightspaceContext-9.9.9-macos-arm64.dmg">other-platform</a>
    <a href=/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe>unquoted</a>
    <a data-href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">data-href</a>
    <a href=" /downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe ">padded</a>
    <a href="https://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe">real</a>
  </body></html>`;

  const withReal=await checkUpdate({
    fetch:async()=>htmlResponse(maliciousHtml),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(withReal.status,'update_available');
  assert.equal(withReal.latestVersion,'0.10.2');
  assert.equal(withReal.setupUrl,SETUP_URL);

  const mismatchedQuotes=`<a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe'>mismatched</a>`;
  const onlyMismatched=await checkUpdate({
    fetch:async()=>htmlResponse(mismatchedQuotes),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(onlyMismatched.status,'malformed');
  assert.equal(onlyMismatched.updateAvailable,false);
  assert.equal(onlyMismatched.setupUrl,null);
});

test('fetch request uses exact setup URL with no redirects, credentials, referrer, or local data',async()=>{
  let capturedUrl=null;
  let capturedOptions=null;
  const result=await checkUpdate({
    fetch:async(url,options)=>{
      capturedUrl=url;
      capturedOptions=options;
      return htmlResponse(pageWithLinks(
      '/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe',
      '/downloads/BrightspaceContext-9.9.9-macos-arm64.dmg',
    ));
    },
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(result.status,'update_available');
  assert.equal(capturedUrl,SETUP_URL);
  assert.equal(capturedOptions.method,'GET');
  assert.equal(capturedOptions.redirect,'error');
  assert.equal(capturedOptions.cache,'no-store');
  assert.equal(capturedOptions.credentials,'omit');
  assert.equal(capturedOptions.referrerPolicy,'no-referrer');
  assert.ok(capturedOptions.signal instanceof AbortSignal);
  assert.deepEqual(capturedOptions.headers,{Accept:'text/html'});
});

test('timeoutMs is clamped to max 8000ms',async()=>{
  const delays=[];
  const originalSetTimeout=globalThis.setTimeout;
  globalThis.setTimeout=(fn,ms,...args)=>{
    delays.push(ms);
    return originalSetTimeout(fn,ms,...args);
  };
  try {
    const fetch=async()=>htmlResponse(pageWithLinks('/downloads/BrightspaceContext-0.10.1.6-windows-x64-setup.exe'));
    for(const timeoutMs of [60000,Infinity,NaN,0,-5,250]) {
      await checkUpdate({fetch,platform:'win32',arch:'x64',currentVersion:'0.10.1.6',timeoutMs});
    }
  } finally {
    globalThis.setTimeout=originalSetTimeout;
  }
  assert.deepEqual(delays,[8000,8000,8000,8000,8000,250]);
});

test('handles offline, HTTP error, redirect, timeout, malformed, and oversized responses gracefully',async()=>{
  const offline=await checkUpdate({
    fetch:async()=>{throw new TypeError('fetch failed');},
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(offline.status,'error');
  assert.equal(offline.updateAvailable,false);
  assert.equal(offline.setupUrl,null);

  const syncThrow=await checkUpdate({
    fetch:()=>{throw new Error('sync failure');},
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(syncThrow.status,'error');

  const noFetch=await checkUpdate({fetch:null,platform:'win32',arch:'x64',currentVersion:'0.10.1.6'});
  assert.equal(noFetch.status,'error');

  const serverError=await checkUpdate({
    fetch:async()=>htmlResponse('error',{status:503}),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(serverError.status,'error');

  const redirectedFlag=await checkUpdate({
    fetch:async()=>htmlResponse(pageWithLinks('/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe'),{redirected:true}),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(redirectedFlag.status,'error');

  const redirectedUrl=await checkUpdate({
    fetch:async()=>htmlResponse(pageWithLinks('/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe'),{url:'https://evil.example/setup/'}),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(redirectedUrl.status,'error');

  const redirectStatus=await checkUpdate({
    fetch:async()=>htmlResponse('',{status:302}),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(redirectStatus.status,'error');

  const badType=await checkUpdate({
    fetch:async()=>htmlResponse('{}',{headers:{'content-type':'application/json'}}),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(badType.status,'malformed');

  const emptyHtml=await checkUpdate({
    fetch:async()=>htmlResponse('<html><body>no installers</body></html>'),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(emptyHtml.status,'malformed');

  const missingBody=await checkUpdate({
    fetch:async()=>({ok:true,status:200,url:'',redirected:false,headers:new Headers({'content-type':'text/html'}),body:null}),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(missingBody.status,'malformed');

  const timedOut=await checkUpdate({
    fetch:async(_url,{signal})=>new Promise((_resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason || new Error('aborted')),{once:true});
    }),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
    timeoutMs:25,
  });
  assert.equal(timedOut.status,'timeout');
  assert.equal(timedOut.updateAvailable,false);
  assert.equal(timedOut.setupUrl,null);

  const stalledStream=await checkUpdate({
    fetch:async()=>({
      ok:true,
      status:200,
      url:'',
      redirected:false,
      headers:new Headers({'content-type':'text/html'}),
      body:new ReadableStream({pull() {return new Promise(()=>{});}}),
    }),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
    timeoutMs:25,
  });
  assert.equal(stalledStream.status,'timeout');

  let headerCancelled=false;
  const headerOversized=await checkUpdate({
    fetch:async()=>({
      ok:true,
      status:200,
      url:'',
      redirected:false,
      headers:new Headers({'content-type':'text/html','content-length':String(256*1024+1)}),
      body:new ReadableStream({
        pull() {throw new Error('must not read oversized body');},
        cancel() {headerCancelled=true;},
      },{highWaterMark:0}),
    }),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(headerOversized.status,'oversized');
  assert.equal(headerCancelled,true);

  let pulls=0;
  let streamCancelled=false;
  const streamOversized=await checkUpdate({
    fetch:async()=>({
      ok:true,
      status:200,
      url:'',
      redirected:false,
      headers:new Headers({'content-type':'text/html'}),
      body:new ReadableStream({
        pull(controller) {
          pulls++;
          if(pulls===1) controller.enqueue(new Uint8Array(200*1024));
          else if(pulls===2) controller.enqueue(new Uint8Array(56*1024+1));
          else throw new Error('must stop pulling after exceeding 256KB');
        },
        cancel() {streamCancelled=true;},
      },{highWaterMark:0}),
    }),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(streamOversized.status,'oversized');
  assert.equal(pulls,2);
  assert.equal(streamCancelled,true);

  const link='<a href="/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe">Download</a>';
  const padded=link+' '.repeat(256*1024-Buffer.byteLength(link));
  assert.equal(Buffer.byteLength(padded),256*1024);
  const exactLimit=await checkUpdate({
    fetch:async()=>htmlResponse(padded),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(exactLimit.status,'update_available');
  assert.equal(exactLimit.latestVersion,'0.10.2');

  const splitBytes=new TextEncoder().encode('<p>café</p>'+link);
  const splitStream=new ReadableStream({
    start(controller) {
      controller.enqueue(splitBytes.slice(0,7));
      controller.enqueue(splitBytes.slice(7));
      controller.close();
    },
  });
  const utf8Split=await checkUpdate({
    fetch:async()=>({
      ok:true,
      status:200,
      url:'',
      redirected:false,
      headers:new Headers({'content-type':'text/html; charset=utf-8'}),
      body:splitStream,
    }),
    platform:'win32',
    arch:'x64',
    currentVersion:'0.10.1.6',
  });
  assert.equal(utf8Split.status,'update_available');
  assert.equal(utf8Split.latestVersion,'0.10.2');
});

test('manage POST /manage/api/check-update enforces auth and origin before getScope',async()=>{
  const token='a'.repeat(64);
  const origin='http://127.0.0.1:4321';
  let getScopeCalls=0;
  const manage=createManagement({
    token,
    directory:'',
    pairingCode:'123456',
    getScope() {getScopeCalls++;throw new Error('getScope must not be called');},
    connected:()=>false,
    browserPaired:()=>false,
    revoke:()=>{},
    getAnalytics:()=>null,
    port:()=>4321,
  });

  const originalFetch=globalThis.fetch;
  let fetchCalls=0;
  let fetchedUrl=null;
  globalThis.fetch=async url=>{
    fetchCalls++;
    fetchedUrl=url;
    return htmlResponse(pageWithLinks(
      '/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe',
      '/downloads/BrightspaceContext-9.9.9-macos-arm64.dmg',
    ));
  };
  try {
    const url=new URL(`${origin}/manage/api/check-update?library=invalid`);

    const unauthRes=mockRes();
    await manage({method:'POST',headers:{origin}},unauthRes,url);
    assert.equal(unauthRes.status,401);
    assert.equal(getScopeCalls,0);
    assert.equal(fetchCalls,0);

    const badOriginRes=mockRes();
    await manage({method:'POST',headers:{authorization:`Bearer ${token}`,origin:'https://evil.example'}},badOriginRes,url);
    assert.equal(badOriginRes.status,403);
    assert.equal(getScopeCalls,0);
    assert.equal(fetchCalls,0);

    const okRes=mockRes();
    await manage({method:'POST',headers:{authorization:`Bearer ${token}`,origin}},okRes,url);
    assert.equal(okRes.status,200);
    assert.equal(getScopeCalls,0);
    if(process.platform==='win32' && process.arch==='x64' || process.platform==='darwin' && process.arch==='arm64') {
      assert.equal(fetchCalls,1);
      assert.equal(fetchedUrl,SETUP_URL);
      assert.equal(okRes.json().setupUrl,SETUP_URL);
    } else {
      assert.equal(fetchCalls,0);
      assert.equal(okRes.json().status,'unsupported');
    }
  } finally {
    globalThis.fetch=originalFetch;
  }
});

test('management UI assets keep manual update check accessible and safe',async()=>{
  const html=await readFile(new URL('../companion/manage-assets/index.html',import.meta.url),'utf8');
  const js=await readFile(new URL('../companion/manage-assets/manage.js',import.meta.url),'utf8');
  assert.match(html,/id="check-update"[^>]*type="button"[^>]*aria-describedby="update-status"/);
  assert.match(html,/id="update-status"[^>]*role="status"/);
  assert.match(html,/id="update-link-row"[^>]*hidden/);
  assert.ok(html.includes(SETUP_URL));
  assert.doesNotMatch(js,/innerHTML|outerHTML|insertAdjacentHTML|setInterval/);
  assert.match(js,/request\('check-update','POST'\)/);
  assert.match(js,/clearUpdateState\(\)/);
});

test('ignores inert markup and ambiguous base-relative installers',async()=>{
  const link='<a href="/downloads/BrightspaceContext-9.9.9-windows-x64-setup.exe">future</a>';
  for(const html of ['<script/>'+link+'</script>','<template><template></template>'+link+'</template>',link+'<base href="https://example.org/">']){
    const result=await checkUpdate({platform:'win32',arch:'x64',fetch:async()=>htmlResponse(html)});
    assert.equal(result.status,'malformed');
  }
});

test('H07 accepts exact split installer links and rejects chunks, checksums, suffixes and wrong platforms',async()=>{
  for(const [platform,arch,accepted,rejected] of [
    ['win32','x64',[
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.html',
      'https://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.html',
    ],[
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.part1',
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.sha256',
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.html.zip',
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.htm',
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.html?x=1',
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.html',
      'https://evil.example/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.html',
    ]],
    ['darwin','arm64',[
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.html',
      'https://brightspace-context.khin101.chatgpt.site/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.html',
    ],[
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.part1',
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.sha256',
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.html.bak',
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.htm',
      '/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.html#top',
      '/downloads/BrightspaceContext-0.10.2-windows-x64-setup.exe.html',
      'https://evil.example/downloads/BrightspaceContext-0.10.2-macos-arm64.dmg.html',
    ]],
  ]) {
    for(const href of accepted) {
      const res=await checkUpdate({platform,arch,currentVersion:'0.10.1.6',fetch:async()=>htmlResponse(pageWithLinks(href))});
      assert.equal(res.status,'update_available',href);
      assert.equal(res.latestVersion,'0.10.2');
    }
    const bad=await checkUpdate({platform,arch,currentVersion:'0.10.1.6',fetch:async()=>htmlResponse(pageWithLinks(...rejected))});
    assert.equal(bad.status,'malformed',platform);
  }
});
