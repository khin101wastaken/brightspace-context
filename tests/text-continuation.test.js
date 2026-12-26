import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {LocalLibrary} from '../mcp/library.js';
import {TextContinuation} from '../mcp/text-continuation.js';
import {pdfFixture} from './pdf-fixture.js';

test('Ten-page PDF reauthorizes each chunk but reads bytes once, then discards parsed text',async()=>{
  const library=new LocalLibrary('.');
  const bytes=pdfFixture(Array.from({length:10},(_,i)=>'course material '+(i+1)));
  const id='a'.repeat(64),sha256=createHash('sha256').update(bytes).digest('hex');
  let checks=0,reads=0,allowed=true;
  library.request=async(endpoint,binary)=>{
    if(binary){reads++;return bytes;}
    checks++;
    if(!allowed)throw new Error('No longer cached');
    return {document:{id,extension:'pdf',sha256,bytes:bytes.length}};
  };
  let page=await library.readDocumentText({id,limit:90}),text=page.text;
  assert.equal(page.pages,10);
  let chunks=1;
  while(page.hasMore){
    page=await library.readDocumentText({id,limit:90,offset:page.nextOffset,sha256});
    text+=page.text;
    chunks++;
  }
  assert.match(text,/course material 10/);
  assert.ok(chunks>2);
  assert.equal(checks,chunks);
  assert.equal(reads,1);
  await library.readDocumentText({id,limit:10,offset:90,sha256});
  assert.equal(reads,2);
  allowed=false;
  await assert.rejects(library.readDocumentText({id,offset:100,sha256}),/No longer cached/);
  allowed=true;
  await library.readDocumentText({id,offset:100,sha256});
  assert.equal(reads,3);
  await assert.rejects(library.readDocumentText({id,offset:100,sha256:'b'.repeat(64)}),/changed/);
});

test('Parsed text expires and refuses oversized entries',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const cache=new TextContinuation(100);
  cache.remember('a',{text:'first'});
  cache.remember('b',{text:'second'});
  assert.equal(cache.get('a'),undefined);
  assert.equal(cache.get('b').text,'second');
  t.mock.timers.tick(101);
  assert.equal(cache.get('b'),undefined);
  cache.remember('x',{text:'a'.repeat(2*1024*1024+1)});
  assert.equal(cache.get('x'),undefined);
});
