import {sourceConfig} from './sources.js';
import {descriptionText} from './rich-text.js';
import {searchOutline as searchEntries} from './search-highlight.js';
import {downloadableFile} from './file-downloads.js';

export function flattenOutline(payload,courseId,{provider='nyu'}={}) {
  if(!/^\d+$/.test(String(courseId)) || !Array.isArray(payload?.Modules)) throw new Error('Invalid course outline.');
  const origin=sourceConfig(provider).base, entries=[], seen=new Set();
  const safeUrl=value=>{
    try {const url=new URL(value,origin); return ['https:','http:'].includes(url.protocol)?url.href:null;} catch {return null;}
  };
  function visit(item,parentKey,kind,depth) {
    if(depth>100) throw new Error('Course outline nesting exceeds the supported depth.');
    if(item.IsHidden===true) return;
    const id=String(kind==='module'?item.ModuleId:item.TopicId);
    if(!/^\d+$/.test(id)) throw new Error('Course outline contains an invalid identifier.');
    const key=`${kind}:${id}`;
    if(seen.has(key)) throw new Error('Course outline contains a duplicate identifier.');
    seen.add(key);
    const contentType=kind==='module'?'module':item.ToolId===2000?'assignment':item.TypeIdentifier==='File'?'file':'link';
    const page=provider==='hosted-demo'?`${origin}/#${kind}-${id}`:`${origin}/d2l/le/lessons/${courseId}/${kind==='module'?'units':'topics'}/${id}`;
    entries.push({...(provider!=='nyu'?{provider}:{}),key,id,kind,contentType,title:String(item.Title || 'Untitled'),parentKey,
      order:Number.isFinite(item.SortOrder)?item.SortOrder:entries.length,
      url:page,
      sourceUrl:item.Url?safeUrl(item.Url):null,
      ...descriptionText(item.Description,`${origin}/d2l/le/lessons/${courseId}/units/${id}`),
      descriptionStatus:item.DescriptionStatus || (Object.hasOwn(item,'Description')?'synced':'not_synced'),
      lastModifiedAt:item.LastModifiedDate || null,locked:item.IsLocked===true,
    });
    if(kind==='module') {
      if(!Array.isArray(item.Modules) || !Array.isArray(item.Topics)) throw new Error('Course outline is missing nested content arrays.');
      const children=[...item.Modules.map(value=>({value,kind:'module'})),...item.Topics.map(value=>({value,kind:'document'}))];
      children.sort((a,b)=>(a.value.SortOrder??0)-(b.value.SortOrder??0));
      for(const child of children) visit(child.value,key,child.kind,depth+1);
    }
  }
  for(const item of [...payload.Modules].sort((a,b)=>(a.SortOrder??0)-(b.SortOrder??0))) visit(item,null,'module',0);
  return entries;
}

export function searchOutline(entries,query) {
  return searchEntries(entries,query,{filenameFor:entry=>downloadableFile({...entry,locked:false})?.name});
}

export const filterOutline=(entries,query)=>searchOutline(entries,query).entries;
