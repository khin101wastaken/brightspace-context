import {COMPANION_VERSION} from './version.js';

export const SETUP_URL='https://brightspace-context.khin101.chatgpt.site/setup/';

const MAX_BYTES=256*1024;
const MAX_TIMEOUT_MS=8000;
const RAW_TEXT_TAGS=new Set(['script','style','textarea','noscript','title','iframe','xmp']);
const ALLOWED_CONTENT_TYPE=/^\s*(?:text\/html|text\/plain|application\/xhtml\+xml)\b/i;

const WINDOWS_X64={
  id:'windows-x64',
  label:'Windows x64',
  preview:false,
  hrefPattern:/^(?:https:\/\/brightspace-context\.khin101\.chatgpt\.site)?\/downloads\/BrightspaceContext-([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(?:\.[0-9]{1,9})?)-windows-x64-setup\.exe(?:\.html)?$/,
};

const MACOS_ARM64={
  id:'macos-arm64',
  label:'Mac arm64 preview',
  preview:true,
  hrefPattern:/^(?:https:\/\/brightspace-context\.khin101\.chatgpt\.site)?\/downloads\/BrightspaceContext-([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(?:\.[0-9]{1,9})?)-macos-arm64\.dmg(?:\.html)?$/,
};

function resolveTarget(platform,arch) {
  if(platform==='win32' && arch==='x64') return WINDOWS_X64;
  if(platform==='darwin' && arch==='arm64') return MACOS_ARM64;
  return null;
}

function parseVersion(value) {
  if(typeof value!=='string') return null;
  const match=/^([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})(?:\.([0-9]{1,9}))?$/.exec(value);
  if(!match) return null;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4]===undefined?0:Number(match[4]),
  ];
}

function compareVersions(a,b) {
  for(let i=0;i<4;i++) {
    if(a[i]!==b[i]) return a[i]<b[i]?-1:1;
  }
  return 0;
}

function result(status,target,currentVersion,latestVersion,updateAvailable,message) {
  return {
    status,
    supported:target!==null,
    currentVersion,
    latestVersion,
    updateAvailable,
    platform:target?target.id:null,
    preview:target?target.preview:false,
    setupUrl:updateAvailable?SETUP_URL:null,
    message,
  };
}

function isSpace(code) {
  return code===32 || code===9 || code===10 || code===12 || code===13;
}

function isNameChar(code) {
  return (code>=97 && code<=122) || (code>=65 && code<=90) || (code>=48 && code<=57) || code===45 || code===95 || code===58;
}

function findClosingTag(html,tagName,from) {
  const len=html.length;
  const tagLen=tagName.length;
  let i=from;
  while(i<len) {
    const lt=html.indexOf('<',i);
    if(lt===-1) return len;
    if(html.charCodeAt(lt+1)===47) {
      let match=true;
      for(let j=0;j<tagLen;j++) {
        const c=html.charCodeAt(lt+2+j);
        const lower=c>=65 && c<=90?c+32:c;
        if(lower!==tagName.charCodeAt(j)) {match=false;break;}
      }
      if(match) {
        const afterIdx=lt+2+tagLen;
        const after=html.charCodeAt(afterIdx);
        if(isSpace(after) || after===62 || after===47) {
          const end=html.indexOf('>',afterIdx);
          return end===-1?len:end+1;
        }
      }
    }
    i=lt+1;
  }
  return len;
}

function extractAnchorHrefs(html) {
  const hrefs=[];
  let templateDepth=0,hasBase=false;
  const len=html.length;
  let i=0;

  while(i<len) {
    const lt=html.indexOf('<',i);
    if(lt===-1) break;
    i=lt+1;

    if(html.startsWith('!--',i)) {
      const end=html.indexOf('-->',i+3);
      if(end===-1) break;
      i=end+3;
      continue;
    }

    const first=html.charCodeAt(i);
    if(first===47 && templateDepth && /^\/template[\t\n\f\r />]/i.test(html.slice(i,i+10))) templateDepth--;
    if(first===33 || first===63 || first===47) {
      const end=html.indexOf('>',i+1);
      if(end===-1) break;
      i=end+1;
      continue;
    }

    const nameStart=i;
    while(i<len && isNameChar(html.charCodeAt(i))) i++;
    if(i===nameStart) continue;
    const tagName=html.slice(nameStart,i).toLowerCase();
    if(tagName==='template') templateDepth++;
    if(!templateDepth && tagName==='base') hasBase=true;
    const isAnchor=!templateDepth && tagName==='a';

    let seenHref=false;
    let foundHref=null;
    let closed=false;
    let selfClosing=false;
    while(i<len) {
      while(i<len && isSpace(html.charCodeAt(i))) i++;
      if(i>=len) break;
      const ch=html.charCodeAt(i);
      if(ch===62) {i++;closed=true;break;}
      if(ch===47) {
        i++;
        if(i<len && html.charCodeAt(i)===62) {i++;closed=true;break;}
        continue;
      }

      const attrStart=i;
      while(i<len) {
        const c=html.charCodeAt(i);
        if(isSpace(c) || c===61 || c===62 || c===47) break;
        i++;
      }
      if(i===attrStart) {i++;continue;}
      const attrName=html.slice(attrStart,i).toLowerCase();

      while(i<len && isSpace(html.charCodeAt(i))) i++;
      if(i<len && html.charCodeAt(i)===61) {
        i++;
        while(i<len && isSpace(html.charCodeAt(i))) i++;
        if(i>=len) break;
        const quote=html.charCodeAt(i);
        if(quote===34 || quote===39) {
          const valStart=i+1;
          const valEnd=html.indexOf(html[i],valStart);
          if(valEnd===-1) {i=len;break;}
          if(isAnchor && attrName==='href' && !seenHref) {
            seenHref=true;
            foundHref=html.slice(valStart,valEnd);
          }
          i=valEnd+1;
        } else {
          if(isAnchor && attrName==='href' && !seenHref) {
            seenHref=true;
          }
          while(i<len && !isSpace(html.charCodeAt(i)) && html.charCodeAt(i)!==62) i++;
        }
      }
    }

    if(isAnchor && closed && foundHref!==null) {
      hrefs.push(foundHref);
    }

    if(closed && RAW_TEXT_TAGS.has(tagName)) {
      i=findClosingTag(html,tagName,i);
    }
  }

  // A base element can redirect root-relative installer paths away from the setup origin.
  return hasBase?hrefs.filter(href=>href.startsWith('https://')):hrefs;
}

function findLatestVersion(html,hrefPattern) {
  let bestVersion=null;
  let bestParts=null;
  for(const href of extractAnchorHrefs(html)) {
    const match=hrefPattern.exec(href);
    if(!match) continue;
    const version=match[1];
    const parts=parseVersion(version);
    if(!parts) continue;
    if(!bestParts || compareVersions(parts,bestParts)>0) {
      bestVersion=version;
      bestParts=parts;
    }
  }
  return bestVersion?{version:bestVersion,parts:bestParts}:null;
}

function raceAbort(promise,signal) {
  if(signal.aborted) return Promise.reject(signal.reason || new Error('Update check timed out.'));
  return new Promise((resolve,reject)=>{
    const onAbort=()=>reject(signal.reason || new Error('Update check timed out.'));
    signal.addEventListener('abort',onAbort,{once:true});
    Promise.resolve(promise).then(
      value=>{signal.removeEventListener('abort',onAbort);resolve(value);},
      error=>{signal.removeEventListener('abort',onAbort);reject(error);},
    );
  });
}

async function cancelCall(fn,signal) {
  try {
    const promise=Promise.resolve(fn()).catch(()=>{});
    if(!signal.aborted) await raceAbort(promise,signal).catch(()=>{});
  } catch {}
}

async function readTextWithLimit(body,signal) {
  const decoder=new TextDecoder('utf-8');
  let encoder=null;
  let total=0;
  let text='';
  const append=chunk=>{
    let bytes;
    if(typeof chunk==='string') {
      encoder??=new TextEncoder();
      bytes=encoder.encode(chunk);
    } else if(ArrayBuffer.isView(chunk)) {
      bytes=new Uint8Array(chunk.buffer,chunk.byteOffset,chunk.byteLength);
    } else if(chunk instanceof ArrayBuffer) {
      bytes=new Uint8Array(chunk);
    } else {
      throw new Error('Invalid response chunk.');
    }
    total+=bytes.byteLength;
    if(total>MAX_BYTES) return false;
    text+=decoder.decode(bytes,{stream:true});
    return true;
  };

  if(typeof body.getReader==='function') {
    const reader=body.getReader();
    try {
      while(true) {
        const {done,value}=await raceAbort(reader.read(),signal);
        if(done) break;
        if(value!==undefined && !append(value)) {
          await cancelCall(()=>reader.cancel(),signal);
          return {oversized:true,invalid:false,text:''};
        }
      }
    } finally {
      try {reader.releaseLock?.();} catch {}
    }
  } else if(typeof body[Symbol.asyncIterator]==='function') {
    const iterator=body[Symbol.asyncIterator]();
    while(true) {
      const {done,value}=await raceAbort(iterator.next(),signal);
      if(done) break;
      if(value!==undefined && !append(value)) {
        if(typeof iterator.return==='function') {
          await cancelCall(()=>iterator.return(),signal);
        }
        return {oversized:true,invalid:false,text:''};
      }
    }
  } else {
    return {oversized:false,invalid:true,text:''};
  }

  text+=decoder.decode();
  return {oversized:false,invalid:false,text};
}

export async function checkUpdate({
  fetch:fetchImpl=globalThis.fetch,
  platform=process.platform,
  arch=process.arch,
  currentVersion=COMPANION_VERSION,
  timeoutMs=MAX_TIMEOUT_MS,
}={}) {
  const safeVersion=typeof currentVersion==='string'?currentVersion:null;
  const target=resolveTarget(platform,arch);
  if(!target) {
    return result('unsupported',null,safeVersion,null,false,'Update checks are only available for Windows x64 and Mac arm64 preview.');
  }

  const currentParts=parseVersion(currentVersion);
  if(!currentParts) {
    return result('error',target,safeVersion,null,false,'Could not compare the installed companion version.');
  }

  if(typeof fetchImpl!=='function') {
    return result('error',target,currentVersion,null,false,'Update check is unavailable.');
  }

  const effectiveTimeout=typeof timeoutMs==='number' && Number.isFinite(timeoutMs) && timeoutMs>0
    ?Math.min(timeoutMs,MAX_TIMEOUT_MS)
    :MAX_TIMEOUT_MS;
  const controller=new AbortController();
  let timedOut=false;
  const timer=setTimeout(()=>{
    timedOut=true;
    const error=new Error('Update check timed out.');
    error.name='TimeoutError';
    controller.abort(error);
  },effectiveTimeout);

  try {
    const response=await raceAbort(fetchImpl(SETUP_URL,{
      method:'GET',
      redirect:'error',
      cache:'no-store',
      credentials:'omit',
      referrerPolicy:'no-referrer',
      signal:controller.signal,
      headers:{Accept:'text/html'},
    }),controller.signal);

    if(!response || typeof response!=='object') {
      return result('error',target,currentVersion,null,false,'Could not reach the setup page to check for updates.');
    }

    const cancelBody=()=>response.body && typeof response.body.cancel==='function'
      ?cancelCall(()=>response.body.cancel(),controller.signal)
      :Promise.resolve();

    if(response.redirected===true || (typeof response.url==='string' && response.url!=='' && response.url!==SETUP_URL)) {
      await cancelBody();
      controller.abort();
      return result('error',target,currentVersion,null,false,'Update check was blocked because the setup page redirected.');
    }
    if(typeof response.status==='number' && response.status>=300 && response.status<400) {
      await cancelBody();
      controller.abort();
      return result('error',target,currentVersion,null,false,'Update check was blocked because the setup page redirected.');
    }
    if(!response.ok || (typeof response.status==='number' && response.status!==200)) {
      await cancelBody();
      controller.abort();
      return result('error',target,currentVersion,null,false,'Could not reach the setup page to check for updates.');
    }

    const contentType=response.headers?.get?.('content-type');
    if(typeof contentType==='string' && !ALLOWED_CONTENT_TYPE.test(contentType)) {
      await cancelBody();
      controller.abort();
      return result('malformed',target,currentVersion,null,false,'The setup page returned an unexpected format.');
    }

    const contentLength=response.headers?.get?.('content-length');
    if(typeof contentLength==='string' && /^\s*[0-9]+\s*$/.test(contentLength) && Number(contentLength)>MAX_BYTES) {
      await cancelBody();
      controller.abort();
      return result('oversized',target,currentVersion,null,false,'The setup page was too large to check safely.');
    }

    if(!response.body) {
      return result('malformed',target,currentVersion,null,false,'The setup page response could not be read.');
    }

    const body=await readTextWithLimit(response.body,controller.signal);
    if(body.oversized) {
      controller.abort();
      return result('oversized',target,currentVersion,null,false,'The setup page was too large to check safely.');
    }
    if(body.invalid) {
      return result('malformed',target,currentVersion,null,false,'The setup page response could not be read.');
    }

    const latest=findLatestVersion(body.text,target.hrefPattern);
    if(!latest) {
      return result('malformed',target,currentVersion,null,false,`No published ${target.label} installer was found on the setup page.`);
    }

    const comparison=compareVersions(latest.parts,currentParts);
    if(comparison>0) {
      return result('update_available',target,currentVersion,latest.version,true,
        `Version ${latest.version} is available for ${target.label} (installed: ${currentVersion}).`);
    }
    if(comparison<0) {
      return result('ahead',target,currentVersion,latest.version,false,
        `Installed version ${currentVersion} is newer than the latest ${target.label} release (${latest.version}).`);
    }
    return result('up_to_date',target,currentVersion,latest.version,false,
      `You are up to date on ${target.label} (version ${currentVersion}).`);
  } catch {
    if(timedOut) {
      return result('timeout',target,currentVersion,null,false,'Update check timed out. Try again later.');
    }
    return result('error',target,currentVersion,null,false,'Could not check for updates. Check your internet connection and try again.');
  } finally {
    clearTimeout(timer);
  }
}
