import test from 'node:test';
import assert from 'node:assert/strict';
import {COMPANION_URL,cacheDocumentMetadata} from '../extension/companion-client.js';

const pdfMetadata=id=>({
  courseId:'100',
  topicId:String(id),
  title:`Reading ${id}`,
  courseTitle:'Networks',
  modulePath:['Week 1','Readings'],
  sourceUrl:`https://brightspace.nyu.edu/content/enforced/100/${id}.pdf`,
  lastModifiedAt:'2026-01-01T00:00:00Z',
});

function mockFetcher({hit=false,onDocument}={}) {
  const calls={documents:[],uploads:[]};
  const fetcher=async(url,options={})=>{
    if(url===`${COMPANION_URL}/v1/cache/lookup`) {
      return Response.json(hit?{hit:true,id:'cached-1'}:{hit:false,uploadId:'upload-1',maxFileBytes:1024*1024});
    }
    if(url.startsWith(`${COMPANION_URL}/v1/cache/uploads/`)) {
      calls.uploads.push(url);
      throw new Error('Unexpected upload call');
    }
    if(url.startsWith('https://brightspace.nyu.edu/')) {
      calls.documents.push({url,options});
      return onDocument(url,options);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  return {fetcher,calls};
}

for(const [id,name,onDocument,code] of [
  [1,'opaque redirect',()=>({type:'opaqueredirect',status:0,redirected:false,ok:false,headers:new Headers(),body:null}),'NEEDS_LOGIN'],
  [2,'401 response',()=>new Response('',{status:401}),'NEEDS_LOGIN'],
  [3,'403 response',()=>new Response('',{status:403}),'ACCESS_DENIED'],
  [4,'fetch rejection',()=>{throw new TypeError('Failed to fetch');},'NETWORK_ERROR'],
]) {
  test(`document ${name} classifies as ${code} without uploading`,async()=>{
    const mock=mockFetcher({onDocument});
    await assert.rejects(cacheDocumentMetadata(pdfMetadata(id),'test-token',mock.fetcher),{code});
    assert.equal(mock.calls.documents.length,1);
    assert.equal(mock.calls.documents[0].options.credentials,'include');
    assert.equal(mock.calls.documents[0].options.redirect,'manual');
    assert.equal(mock.calls.uploads.length,0);
  });
}

test('cache lookup hit returns source cache without document fetch or upload',async()=>{
  const mock=mockFetcher({hit:true,onDocument:()=>{throw new Error('Unexpected document fetch');}});
  const result=await cacheDocumentMetadata(pdfMetadata(5),'test-token',mock.fetcher);
  assert.equal(result.source,'cache');
  assert.equal(result.id,'cached-1');
  assert.equal(mock.calls.documents.length,0);
  assert.equal(mock.calls.uploads.length,0);
});
