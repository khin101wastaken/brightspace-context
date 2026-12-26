import {unzipSync,strFromU8} from 'fflate';
import {downloadableFile} from '../extension/file-downloads.js';

const formats={
  pdf:{extension:'pdf',imageUnit:'page',mimeType:'application/pdf'},
  pptx:{extension:'pptx',imageUnit:'slide',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation',part:'ppt/presentation.xml',contentType:'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'},
  docx:{extension:'docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',part:'word/document.xml',contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'},
};
export const MAX_FILE_BYTES=50*1024*1024;
const mimeTypes={zip:'application/zip',ipynb:'application/x-ipynb+json',py:'text/x-python',csv:'text/csv',tsv:'text/tab-separated-values',txt:'text/plain',md:'text/markdown',json:'application/json',xml:'application/xml',html:'text/html',htm:'text/html',xhtml:'application/xhtml+xml',shtml:'text/html',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml',mp3:'audio/mpeg',mp4:'video/mp4'};
const htmlTypes=new Set(['text/html','application/xhtml+xml']);

/** @typedef {{builtInReader:boolean, textReader:'pdf'|'office'|'utf8', imageUnit:'page'|'slide'|null}} ReaderProfile */
/** @returns {ReaderProfile} */
export function readerProfile(extension) {
  const format=Object.hasOwn(formats,extension)?formats[extension]:null;
  return {
    builtInReader:!!format,
    textReader:format?.part?'office':format?'pdf':'utf8',
    imageUnit:format?.imageUnit ?? null,
  };
}

export function fileFormat(fileName) {
  if(typeof fileName!=='string' || !fileName.trim() || /[/\\\x00-\x1f\x7f]/.test(fileName) || ['.','..'].includes(fileName))return null;
  const extension=/\.([a-z0-9][a-z0-9_+-]{0,19})$/i.exec(fileName)?.[1].toLowerCase() ?? null;
  const builtIn=Object.hasOwn(formats,extension)?formats[extension]:null;
  return {fileName,extension,mimeType:builtIn?.mimeType ?? (Object.hasOwn(mimeTypes,extension)?mimeTypes[extension]:'application/octet-stream'),builtInReader:!!builtIn};
}
export function documentFormat(value,{provider='nyu'}={}) {
  if(!['nyu','demo'].includes(provider)) return null;
  const file=downloadableFile({contentType:'file',sourceUrl:value},{provider});
  return file && fileFormat(file.name);
}

export function isUnexpectedHtml(mime,format) {
  return htmlTypes.has(mime) && !htmlTypes.has(format.mimeType);
}
export function validateDocument(bytes,format) {
  if(!(bytes instanceof Uint8Array) || bytes.length>MAX_FILE_BYTES) throw new Error('Document exceeds the 50 MB per-file limit.');
  if(!format) throw new Error('Invalid file format metadata.');
  if(!format.builtInReader) {
    const prefix=new TextDecoder().decode(bytes.subarray(0,8192));
    const html=/^\s*(?:<!doctype\s+html\b|<(?:html|head|body)\b)/i.test(prefix);
    const login=/<title[^>]*>[^<]*(?:\blog\s*in\b|\bsign\s*in\b|single sign.on)[^<]*<\/title\s*>/i.test(prefix)
      || /<form\b[^>]*\baction\s*=\s*["'][^"']*(?:\/d2l\/login|\/cas\/login|\/saml|login\.microsoftonline\.com|shibboleth)/i.test(prefix);
    if((html && !htmlTypes.has(format.mimeType)) || ((html || htmlTypes.has(format.mimeType)) && login)) {
      throw Object.assign(new Error('Brightspace returned a web page instead of the requested file. Check your sign-in.'),{code:'NEEDS_LOGIN'});
    }
    return;
  }
  const expected=formats[format.extension];
  const invalid=()=>Object.assign(new Error(format?.extension==='pdf'?'The response is not a PDF file.':'The response is not a valid PPTX or DOCX package of the requested type.'),{code:format?.extension==='pdf'?'INVALID_PDF':'INVALID_FILE'});
  if(format.extension==='pdf') {
    if(bytes.length<5 || strFromU8(bytes.subarray(0,5))!=='%PDF-') throw invalid();
    return;
  }
  // Read only package manifests. Never extract media or expand the document's
  // XML body, and never execute Office content. Bound declared archive sizes.
  try {
    if(bytes[0]!==0x50 || bytes[1]!==0x4b || bytes[2]!==3 || bytes[3]!==4) throw invalid();
    const names=new Set();let total=0,count=0;
    const manifests=unzipSync(bytes,{filter:entry=>{
      total+=entry.originalSize;
      if(++count>20000 || total>512*1024*1024 || names.has(entry.name) || /(?:^|\/)\.\.(?:\/|$)|\\|^\//.test(entry.name) || /(?:vbaProject\.bin|macroEnabled)/i.test(entry.name)) throw invalid();
      names.add(entry.name);
      const selected=['[Content_Types].xml','_rels/.rels'].includes(entry.name);
      if(selected && entry.originalSize>1024*1024) throw invalid();
      return selected;
    }});
    const types=manifests['[Content_Types].xml'],relationships=manifests['_rels/.rels'];
    if(!names.has(expected.part) || !types || !relationships) throw invalid();
    const xml=strFromU8(types),rels=strFromU8(relationships);
    if(/<!DOCTYPE|<!ENTITY|macroEnabled|vbaProject/i.test(xml+rels) || !xml.includes(expected.contentType) || !xml.includes('/'+expected.part) || !rels.includes('officeDocument')) throw invalid();
  } catch {throw invalid();}
}
