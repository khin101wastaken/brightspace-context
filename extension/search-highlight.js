export function searchTermPattern(terms,{global=false,prefixTerms=terms}={}) {
  const prefixes=new Set(prefixTerms);
  const needles=[...new Set(terms.filter(Boolean))].sort((a,b)=>b.length-a.length);
  if(!needles.length) return null;
  const alternatives=needles.map(term=>{
    const escaped=term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    // Only explicitly unfinished terms may match prefixes. Single letters
    // always stay standalone, so "I" never matches "Introduction" or "Film".
    return escaped+(!prefixes.has(term) || [...term].length===1?'(?![\\p{L}\\p{N}\\p{M}])':'');
  });
  // Every term starts at a word boundary; filename separators count too.
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(?:${alternatives.join('|')})`,global?'giu':'iu');
}

// Course text stays text: matching never inserts LMS content with innerHTML.
export function appendHighlightedText(element,text,terms,{prefixTerms=terms}={}) {
  const value=String(text??''),document=element.ownerDocument,pattern=searchTermPattern(terms,{global:true,prefixTerms});
  if(!pattern) {element.append(document.createTextNode(value));return;}
  let start=0;
  for(const match of value.matchAll(pattern)) {
    if(match.index>start) element.append(document.createTextNode(value.slice(start,match.index)));
    const mark=document.createElement('mark');mark.className='search-highlight';mark.textContent=match[0];element.append(mark);
    start=match.index+match[0].length;
  }
  if(start<value.length) element.append(document.createTextNode(value.slice(start)));
}

// Descriptions retain logical line/paragraph breaks from Brightspace. Terms
// from separate schedule entries must not combine into one apparent match.
export function matchingPassages(text,patterns) {
  if(!patterns.length) return [];
  const ranges=[];
  for(const line of String(text??'').matchAll(/[^\r\n]+/g)) {
    if(patterns.every(pattern=>pattern.test(line[0]))) ranges.push({start:line.index,end:line.index+line[0].length});
  }
  return ranges;
}

// The browser and companion share direct-match rules. Paths provide context
// for files, while each description line is searched independently.
export function searchOutline(entries,query,{filenameFor=()=>null}={}) {
  const terms=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const prefixTerms=/\s$/.test(query)?[]:terms.slice(-1);
  const patterns=terms.map((term,index)=>searchTermPattern([term],{prefixTerms:index===terms.length-1?prefixTerms:[]}));
  const matches=new Set(),noteMatches=new Set(),deepestMatches=new Set(),expandedModules=new Set(),titleMatches=new Set(),filenameMatches=new Set();
  if(!terms.length) return {entries,terms,prefixTerms,matches,noteMatches,deepestMatches,expandedModules,filenameMatches,resourceMatches:0,moduleMatches:0};
  const byKey=new Map(entries.map(e=>[e.key,e])),included=new Set(),ancestorsByKey=new Map();
  const allIn=value=>patterns.every(pattern=>pattern.test(value || ''));
  for(const entry of entries) {
    const ancestors=[],visited=new Set([entry.key]);
    for(let p=byKey.get(entry.parentKey);p && !visited.has(p.key);p=byKey.get(p.parentKey)) {ancestors.push(p);visited.add(p.key);}
    ancestorsByKey.set(entry.key,ancestors);
    const title=entry.title || '',filename=filenameFor(entry) || '',ancestorTitles=ancestors.map(e=>e.title).join(' ');
    if(allIn(title)) titleMatches.add(entry.key);
    if(filename && allIn(filename) && !allIn(title)) filenameMatches.add(entry.key);
    const ownNotes=matchingPassages(entry.description,patterns).length>0;
    if(entry.kind==='module' && ownNotes) noteMatches.add(entry.key);
    const scopedFile=entry.kind==='document' && !allIn(ancestorTitles) && (allIn(`${ancestorTitles} ${title}`) || (!!filename && allIn(`${ancestorTitles} ${filename}`)));
    if(scopedFile && filename && !allIn(`${ancestorTitles} ${title}`)) filenameMatches.add(entry.key);
    if(titleMatches.has(entry.key) || filenameMatches.has(entry.key) || ownNotes || scopedFile) matches.add(entry.key);
  }
  for(const entry of entries) {
    const ancestors=ancestorsByKey.get(entry.key);
    if(matches.has(entry.key) || ancestors.some(e=>e.kind==='module' && titleMatches.has(e.key))) {
      included.add(entry.key);ancestors.forEach(e=>included.add(e.key));
    }
  }
  for(const key of matches) {
    ancestorsByKey.get(key).forEach(e=>expandedModules.add(e.key));
    if(noteMatches.has(key)) expandedModules.add(key);
    deepestMatches.add(key);
  }
  for(const key of matches) for(const ancestor of ancestorsByKey.get(key)) deepestMatches.delete(ancestor.key);
  return {entries:entries.filter(e=>included.has(e.key)),terms,prefixTerms,matches,noteMatches,deepestMatches,expandedModules,filenameMatches,
    resourceMatches:entries.filter(e=>e.kind==='document' && matches.has(e.key)).length,
    moduleMatches:entries.filter(e=>e.kind==='module' && matches.has(e.key)).length};
}

export function appendHighlightedPassages(element,text,terms,{prefixTerms=terms}={}) {
  const value=String(text??''),document=element.ownerDocument;
  const patterns=terms.filter(Boolean).map(term=>searchTermPattern([term],{prefixTerms}));
  let start=0;
  for(const range of matchingPassages(value,patterns)) {
    if(range.start>start) element.append(document.createTextNode(value.slice(start,range.start)));
    appendHighlightedText(element,value.slice(range.start,range.end),terms,{prefixTerms});
    start=range.end;
  }
  if(start<value.length || !value.length) element.append(document.createTextNode(value.slice(start)));
}
