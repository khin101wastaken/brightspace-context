import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {COMPANION_VERSION} from '../companion/version.js';
import {MAX_IMAGE_PAGE} from '../companion/document-image.js';
import {createMcpServer} from '../mcp/server.js';

const REQUEST_ID='11111111-1111-1111-1111-111111111111';
const DOC_ID='a'.repeat(64);
const COURSE_ID='200';
const SEMESTER_ID='420697';
const DOC_KEY='document:30';
const ANNOUNCEMENT_ID='11';
const ASSIGNMENT_ID='22';
const FILE_ID='33';
const LOGIN_NEXT_ACTION='Sign into NYU Brightspace in Chrome, then retry this request.';
const DEMO_LOGIN_NEXT_ACTION='Restore demo access on the local demo LMS page, then retry with provider:demo and retry:true.';

const EXPECTED_TOOL_ORDER=[
  'list_announcements',
  'get_announcement',
  'list_assignments',
  'get_assignment',
  'request_assignment_attachment',
  'request_catalog_sync',
  'get_catalog_sync',
  'list_cached_documents',
  'get_cached_document',
  'export_document',
  'read_document_text',
  'read_document_image',
  'create_document_link',
  'list_courses',
  'search_catalog',
  'request_document',
  'get_document_request',
];

const READ_ONLY_ACTIVITY_TOOLS=[
  ['list_announcements',{courseId:COURSE_ID}],
  ['get_announcement',{courseId:COURSE_ID,announcementId:ANNOUNCEMENT_ID}],
  ['list_assignments',{courseId:COURSE_ID}],
  ['get_assignment',{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID}],
];

const DOCUMENT_RECORD=(provider='nyu')=>({
  id:DOC_ID,
  provider,
  title:'Course syllabus',
  fileName:'syllabus.pdf',
  courseId:COURSE_ID,
  courseTitle:'Networks',
  mimeType:'application/pdf',
  bytes:1234,
  sha256:DOC_ID,
  uri:`brightspace-cache://${provider==='demo'?'demo/':''}documents/${DOC_ID}`,
  encryptedAtRest:true,
  textReadingSupported:true,
  visualReadingSupported:true,
  readingRequired:'Call read_document_text and follow nextOffset with the returned sha256 as needed.',
});

function createLinkedTransports() {
  let closed=false;
  const make=peer=>({
    async start(){},
    async send(message){
      if(closed) throw new Error('Transport is closed.');
      queueMicrotask(()=>{if(!closed) peer().onmessage?.(message);});
    },
    async close(){
      if(closed) return;
      closed=true;
      this.onclose?.();
      peer().onclose?.();
    },
  });
  const client=make(()=>server);
  const server=make(()=>client);
  return [client,server];
}

function createHarness(t,responder) {
  const calls=[];
  const makeTarget=provider=>({
    courseActivity:async(operation,args)=>{calls.push({provider,method:'courseActivity',operation,args});return responder({provider,method:'courseActivity',operation,args});},
    requestCatalogSync:async args=>{calls.push({provider,method:'requestCatalogSync',args});return responder({provider,method:'requestCatalogSync',args});},
    getCatalogSync:async args=>{calls.push({provider,method:'getCatalogSync',args});return responder({provider,method:'getCatalogSync',args});},
    requestDocument:async args=>{calls.push({provider,method:'requestDocument',args});return responder({provider,method:'requestDocument',args});},
    getRequest:async args=>{calls.push({provider,method:'getRequest',args});return responder({provider,method:'getRequest',args});},
    list:async args=>{calls.push({provider,method:'list',args});return responder({provider,method:'list',args});},
    get:async id=>{calls.push({provider,method:'get',args:id});return responder({provider,method:'get',args:id});},
    exportDocument:async args=>{calls.push({provider,method:'exportDocument',args});return responder({provider,method:'exportDocument',args});},
    readDocumentText:async args=>{calls.push({provider,method:'readDocumentText',args});return responder({provider,method:'readDocumentText',args});},
    readDocumentImage:async args=>{calls.push({provider,method:'readDocumentImage',args});return responder({provider,method:'readDocumentImage',args});},
    createDocumentLink:async args=>{calls.push({provider,method:'createDocumentLink',args});return responder({provider,method:'createDocumentLink',args});},
    courses:async args=>{calls.push({provider,method:'courses',args});return responder({provider,method:'courses',args});},
    searchCatalog:async args=>{calls.push({provider,method:'searchCatalog',args});return responder({provider,method:'searchCatalog',args});},
    readResource:async uri=>{calls.push({provider,method:'readResource',args:uri});return responder({provider,method:'readResource',args:uri});},
  });
  const providerCalls=[];
  const targets=new Map();
  const library={
    forProvider(provider='nyu'){
      providerCalls.push(provider);
      if(!['nyu','demo'].includes(provider)) throw new Error('Unknown library source.');
      if(!targets.has(provider)) targets.set(provider,makeTarget(provider));
      return targets.get(provider);
    },
    list:args=>library.forProvider('nyu').list(args),
    readResource:uri=>library.forProvider('nyu').readResource(uri),
  };
  const server=createMcpServer(library);
  const client=new Client({name:'diagnostics-test',version:'1.0.0'});
  const [clientTransport,serverTransport]=createLinkedTransports();
  t.after(async()=>{await client.close();await server.close();});
  return {
    calls,
    providerCalls,
    client,
    async connect(){
      await server.connect(serverTransport);
      await client.connect(clientTransport);
    },
    resetCounts(){
      calls.length=0;
      providerCalls.length=0;
    },
  };
}

function parsePayload(response) {
  assert.equal(response.content[0].type,'text');
  return JSON.parse(response.content[0].text);
}

function assertSingleCall(harness,expectedProvider,expectedMethod,expectedOperation) {
  assert.deepEqual(harness.providerCalls,[expectedProvider]);
  assert.equal(harness.calls.length,1);
  assert.equal(harness.calls[0].provider,expectedProvider);
  assert.equal(harness.calls[0].method,expectedMethod);
  if(expectedOperation!==undefined) assert.equal(harness.calls[0].operation,expectedOperation);
}

function assertNoLoginInference(text) {
  assert.doesNotMatch(text,/sign\s*in|login|expired|restore demo access/i);
}

test('preserves tool names, order, schemas, annotations and adds stop-polling guidance',async t=>{
  const harness=createHarness(t,()=>({}));
  await harness.connect();
  assert.equal(harness.client.getServerVersion().version,COMPANION_VERSION);

  const instructions=harness.client.getInstructions();
  assert.match(instructions,/diagnostic\.stopPolling/);
  assert.match(instructions,/diagnostic\.recovery/);
  assert.match(instructions,/stop polling/i);
  assert.match(instructions,/workerConnected is false/);
  assert.match(instructions,/provider:demo/);
  assert.match(instructions,/retry:true/);
  assert.match(instructions,/do not infer expired login/i);

  const {tools}=await harness.client.listTools();
  assert.deepEqual(tools.map(tool=>tool.name),EXPECTED_TOOL_ORDER);
  const byName=new Map(tools.map(tool=>[tool.name,tool]));

  const providerProperty={type:'string',enum:['nyu','demo'],default:'nyu',description:'nyu is the real library. demo is the separate local fictional LMS; keep the same provider on every follow-up call.'};
  const waitSeconds={type:'integer',minimum:0,maximum:20,default:10};
  const activityId={type:'string',pattern:'^\\d{1,20}$'};
  const activityPage={offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:20,default:10}};
  const searchProperties={provider:providerProperty,query:{type:'string',maxLength:500},courseId:{type:'string',pattern:'^\\d+$'},semesterId:{type:'string',pattern:'^\\d+$'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}};

  const expectedSchemas={
    list_announcements:{type:'object',properties:{provider:{type:'string',const:'nyu',default:'nyu'},courseId:activityId,...activityPage},required:['courseId'],additionalProperties:false},
    get_announcement:{type:'object',properties:{provider:{type:'string',const:'nyu',default:'nyu'},courseId:activityId,announcementId:activityId},required:['courseId','announcementId'],additionalProperties:false},
    list_assignments:{type:'object',properties:{provider:{type:'string',const:'nyu',default:'nyu'},courseId:activityId,...activityPage},required:['courseId'],additionalProperties:false},
    get_assignment:{type:'object',properties:{provider:{type:'string',const:'nyu',default:'nyu'},courseId:activityId,assignmentId:activityId},required:['courseId','assignmentId'],additionalProperties:false},
    request_assignment_attachment:{type:'object',properties:{provider:{type:'string',const:'nyu',default:'nyu'},courseId:activityId,assignmentId:activityId,fileId:activityId,waitSeconds,retry:{type:'boolean',default:false}},required:['courseId','assignmentId','fileId'],additionalProperties:false},
    request_catalog_sync:{type:'object',properties:{provider:providerProperty,semesterId:searchProperties.semesterId,retry:{type:'boolean',default:false},waitSeconds},additionalProperties:false},
    get_catalog_sync:{type:'object',properties:{provider:providerProperty,requestId:{type:'string',pattern:'^[a-f0-9-]{36}$'},waitSeconds},required:['requestId'],additionalProperties:false},
    list_cached_documents:{type:'object',properties:{provider:providerProperty,query:{type:'string',maxLength:500},courseId:{type:'string',pattern:'^\\d+$'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}},additionalProperties:false},
    get_cached_document:{type:'object',properties:{provider:providerProperty,id:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['id'],additionalProperties:false},
    export_document:{type:'object',properties:{provider:providerProperty,id:{type:'string',pattern:'^[a-f0-9]{64}$'},acknowledgePlaintext:{type:'boolean',const:true}},required:['id','acknowledgePlaintext'],additionalProperties:false},
    read_document_text:{type:'object',properties:{provider:providerProperty,id:{type:'string',pattern:'^[a-f0-9]{64}$'},offset:{type:'integer',minimum:0,default:0},limit:{type:'integer',minimum:1,maximum:16000,default:12000},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['id'],additionalProperties:false},
    read_document_image:{type:'object',properties:{provider:providerProperty,id:{type:'string',pattern:'^[a-f0-9]{64}$'},page:{type:'integer',minimum:1,maximum:MAX_IMAGE_PAGE,description:'1-based PDF page or PowerPoint slide in presentation order.'},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['id','page'],additionalProperties:false},
    create_document_link:{type:'object',properties:{provider:providerProperty,id:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['id'],additionalProperties:false},
    list_courses:{type:'object',properties:{provider:providerProperty,query:searchProperties.query,semesterId:searchProperties.semesterId,offset:searchProperties.offset,limit:searchProperties.limit},additionalProperties:false},
    search_catalog:{type:'object',properties:searchProperties,additionalProperties:false},
    request_document:{type:'object',properties:{provider:providerProperty,courseId:searchProperties.courseId,key:{type:'string',pattern:'^document:\\d+$'},retry:{type:'boolean',default:false},waitSeconds},required:['courseId','key'],additionalProperties:false},
    get_document_request:{type:'object',properties:{provider:providerProperty,requestId:{type:'string',pattern:'^[a-f0-9-]{36}$'},waitSeconds},required:['requestId'],additionalProperties:false},
  };

  const expectedAnnotations={
    list_announcements:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
    get_announcement:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
    list_assignments:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
    get_assignment:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
    request_assignment_attachment:{readOnlyHint:false,destructiveHint:false,openWorldHint:true},
    request_catalog_sync:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true},
    get_catalog_sync:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    list_cached_documents:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    get_cached_document:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    export_document:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},
    read_document_text:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    read_document_image:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    create_document_link:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},
    list_courses:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    search_catalog:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
    request_document:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true},
    get_document_request:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  };

  for(const name of EXPECTED_TOOL_ORDER) {
    assert.deepEqual(byName.get(name).inputSchema,expectedSchemas[name],`schema mismatch for ${name}`);
    assert.deepEqual(byName.get(name).annotations,expectedAnnotations[name],`annotations mismatch for ${name}`);
  }

  for(const name of ['list_announcements','get_announcement','list_assignments','get_assignment']) {
    assert.match(byName.get(name).description,/diagnostic\.stopPolling/);
    assert.match(byName.get(name).description,/without retry/);
  }
  for(const name of ['request_assignment_attachment','request_catalog_sync','get_catalog_sync','request_document','get_document_request']) {
    assert.match(byName.get(name).description,/diagnostic\.stopPolling/);
    assert.match(byName.get(name).description,/stop polling/i);
  }
  assert.equal(harness.calls.length,0);
});

test('adds provider-specific needs_login diagnostics for state needs_login and code NEEDS_LOGIN with single calls',async t=>{
  let nextResult;
  const harness=createHarness(t,()=>nextResult);
  await harness.connect();

  const cases=[
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'needs_login',documentId:null,courseId:COURSE_ID,title:'Slides',createdAt:1,updatedAt:2,source:null,error:LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN',workerConnected:false,nextAction:LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling/,/NYU Brightspace/,/request_document/,/retry:true/],mustNotMatch:[/demo/i]},
    {tool:'request_document',method:'requestDocument',provider:'demo',args:{provider:'demo',courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'failed',documentId:null,courseId:COURSE_ID,title:'Demo Slides',createdAt:1,updatedAt:2,source:null,error:DEMO_LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN',workerConnected:true,nextAction:DEMO_LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling/,/local demo LMS/,/provider:demo/,/request_document/,/retry:true/],mustNotMatch:[/NYU/i,/Brightspace/i]},
    {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'nyu',args:{semesterId:SEMESTER_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'semester',semesterId:SEMESTER_ID,state:'needs_login',createdAt:1,updatedAt:2,progress:null,result:null,code:null,error:null,workerConnected:true,nextAction:LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling/,/NYU Brightspace/,/request_catalog_sync/,/retry:true/],mustNotMatch:[/demo/i]},
    {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'demo',args:{provider:'demo'},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'needs_login',createdAt:1,updatedAt:2,progress:null,result:null,code:'NEEDS_LOGIN',error:DEMO_LOGIN_NEXT_ACTION,workerConnected:false,nextAction:DEMO_LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling/,/local demo LMS/,/provider:demo/,/request_catalog_sync/,/retry:true/],mustNotMatch:[/NYU/i,/Brightspace/i]},
    {tool:'get_document_request',method:'getRequest',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'needs_login',documentId:null,courseId:COURSE_ID,title:'Notes',createdAt:1,updatedAt:2,source:null,error:LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN',workerConnected:true,nextAction:LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling get_document_request/,/NYU Brightspace/,/request_document/,/request_assignment_attachment/,/retry:true/],mustNotMatch:[/demo/i]},
    {tool:'get_document_request',method:'getRequest',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'needs_login',documentId:null,courseId:COURSE_ID,title:'Demo Notes',createdAt:1,updatedAt:2,source:null,error:DEMO_LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN',workerConnected:true,nextAction:DEMO_LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling get_document_request/,/local demo LMS/,/provider:demo/,/request_document/,/retry:true/],mustNotMatch:[/NYU/i,/Brightspace/i,/request_assignment_attachment/]},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'failed',createdAt:1,updatedAt:2,progress:null,result:null,code:'NEEDS_LOGIN',error:LOGIN_NEXT_ACTION,workerConnected:true,nextAction:LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling get_catalog_sync/,/NYU Brightspace/,/request_catalog_sync/,/retry:true/],mustNotMatch:[/demo/i]},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'semester',semesterId:SEMESTER_ID,state:'needs_login',createdAt:1,updatedAt:2,progress:null,result:null,code:'NEEDS_LOGIN',error:DEMO_LOGIN_NEXT_ACTION,workerConnected:true,nextAction:DEMO_LOGIN_NEXT_ACTION},retry:true,expectError:undefined,mustMatch:[/Stop polling get_catalog_sync/,/local demo LMS/,/provider:demo/,/request_catalog_sync/,/retry:true/],mustNotMatch:[/NYU/i,/Brightspace/i]},
    {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{requestId:REQUEST_ID,state:'needs_login',documentId:null,courseId:COURSE_ID,title:'Prompt.pdf',createdAt:1,updatedAt:2,source:null,error:LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN',workerConnected:false,nextAction:LOGIN_NEXT_ACTION},retry:true,expectError:true,mustMatch:[/Stop polling/,/NYU Brightspace/,/request_assignment_attachment/,/retry:true/],mustNotMatch:[/demo/i]},
    {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{error:LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN'},retry:true,expectError:true,mustMatch:[/Stop polling/,/NYU Brightspace/,/request_assignment_attachment/,/retry:true/],mustNotMatch:[/demo/i]},
  ];

  for(const item of cases) {
    harness.resetCounts();
    nextResult=item.raw;
    const response=await harness.client.callTool({name:item.tool,arguments:item.args});
    assert.equal(response.isError,item.expectError,`isError mismatch for ${item.tool} (${item.provider})`);
    const payload=parsePayload(response);
    const {diagnostic,...rest}=payload;
    assert.deepEqual(rest,{provider:item.provider,...item.raw});
    assert.equal(diagnostic.stopPolling,true);
    assert.equal(diagnostic.reason,'needs_login');
    assert.equal(diagnostic.retry,item.retry);
    for(const pattern of item.mustMatch) assert.match(diagnostic.recovery,pattern);
    for(const pattern of item.mustNotMatch) assert.doesNotMatch(diagnostic.recovery,pattern);
    assertSingleCall(harness,item.provider,item.method,item.operation);
  }

  for(const [tool,args] of READ_ONLY_ACTIVITY_TOOLS) {
    for(const raw of [
      {error:LOGIN_NEXT_ACTION,code:'NEEDS_LOGIN',workerConnected:false},
      {error:LOGIN_NEXT_ACTION,state:'needs_login'},
      {code:'NEEDS_LOGIN'},
    ]) {
      harness.resetCounts();
      nextResult=raw;
      const response=await harness.client.callTool({name:tool,arguments:args});
      assert.equal(response.isError,raw.error?true:undefined,`isError mismatch for ${tool}`);
      const payload=parsePayload(response);
      const {diagnostic,...rest}=payload;
      assert.deepEqual(rest,{provider:'nyu',...raw});
      assert.equal(diagnostic.stopPolling,true);
      assert.equal(diagnostic.reason,'needs_login');
      assert.equal(diagnostic.retry,false);
      assert.match(diagnostic.recovery,/NYU Brightspace/);
      assert.match(diagnostic.recovery,new RegExp(`re-run ${tool} without retry`));
      assert.doesNotMatch(diagnostic.recovery,/demo/i);
      assertSingleCall(harness,'nyu','courseActivity',tool);
    }
  }
});

test('adds worker_disconnected diagnostics only for strictly false workerConnected on pending jobs or activity errors',async t=>{
  let nextResult;
  const harness=createHarness(t,()=>nextResult);
  await harness.connect();

  for(const state of ['queued','fetching']) {
    const pendingCases=[
      {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state,documentId:null,courseId:COURSE_ID,title:'Reading',createdAt:1,updatedAt:2,source:null,error:null,code:null,workerConnected:false,nextAction:LOGIN_NEXT_ACTION},mustMatch:[/Stop polling/,/automatic retrieval allowed/,/poll get_document_request with requestId/],mustNotMatch:[/demo/i,/provider:demo/]},
      {tool:'request_document',method:'requestDocument',provider:'demo',args:{provider:'demo',courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state,documentId:null,courseId:COURSE_ID,title:'Demo Reading',createdAt:1,updatedAt:2,source:null,error:null,code:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/automatic retrieval allowed/,/local demo LMS/,/poll get_document_request with provider:demo and requestId/],mustNotMatch:[/NYU/i,/Brightspace/i]},
      {tool:'get_document_request',method:'getRequest',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state,documentId:null,courseId:COURSE_ID,title:'Reading',createdAt:1,updatedAt:2,source:null,error:null,code:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/automatic retrieval allowed/,/poll get_document_request with requestId/],mustNotMatch:[/demo/i]},
      {tool:'get_document_request',method:'getRequest',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state,documentId:null,courseId:COURSE_ID,title:'Demo Reading',createdAt:1,updatedAt:2,source:null,error:null,code:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/automatic retrieval allowed/,/local demo LMS/,/poll get_document_request with provider:demo and requestId/],mustNotMatch:[/NYU/i,/Brightspace/i]},
      {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'nyu',args:{},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state,createdAt:1,updatedAt:2,progress:null,result:null,code:null,error:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/model requests allowed/,/poll get_catalog_sync with requestId/],mustNotMatch:[/demo/i]},
      {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'demo',args:{provider:'demo',semesterId:SEMESTER_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'semester',semesterId:SEMESTER_ID,state,createdAt:1,updatedAt:2,progress:null,result:null,code:null,error:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/model requests allowed/,/local demo LMS/,/poll get_catalog_sync with provider:demo and requestId/],mustNotMatch:[/NYU/i,/Brightspace/i]},
      {tool:'get_catalog_sync',method:'getCatalogSync',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state,createdAt:1,updatedAt:2,progress:null,result:null,code:null,error:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/model requests allowed/,/poll get_catalog_sync with requestId/],mustNotMatch:[/demo/i]},
      {tool:'get_catalog_sync',method:'getCatalogSync',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'semester',semesterId:SEMESTER_ID,state,createdAt:1,updatedAt:2,progress:null,result:null,code:null,error:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/model requests allowed/,/local demo LMS/,/poll get_catalog_sync with provider:demo and requestId/],mustNotMatch:[/NYU/i,/Brightspace/i]},
      {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{requestId:REQUEST_ID,state,documentId:null,courseId:COURSE_ID,title:'Prompt.pdf',createdAt:1,updatedAt:2,source:null,error:null,code:null,workerConnected:false,nextAction:'Open Chrome.'},mustMatch:[/Stop polling/,/automatic retrieval allowed/,/poll get_document_request with requestId/],mustNotMatch:[/demo/i]},
    ];

    for(const item of pendingCases) {
      harness.resetCounts();
      nextResult=item.raw;
      const response=await harness.client.callTool({name:item.tool,arguments:item.args});
      assert.equal(response.isError,undefined);
      const payload=parsePayload(response);
      const {diagnostic,...rest}=payload;
      assert.deepEqual(rest,{provider:item.provider,...item.raw});
      assert.equal(diagnostic.stopPolling,true);
      assert.equal(diagnostic.reason,'worker_disconnected');
      assert.equal(diagnostic.retry,false);
      assertNoLoginInference(diagnostic.recovery);
      for(const pattern of item.mustMatch) assert.match(diagnostic.recovery,pattern);
      for(const pattern of item.mustNotMatch) assert.doesNotMatch(diagnostic.recovery,pattern);
      assertSingleCall(harness,item.provider,item.method,item.operation);
    }
  }

  for(const [tool,args] of READ_ONLY_ACTIVITY_TOOLS) {
    for(const raw of [
      {error:'Chrome extension disconnected.',code:'WORKER_UNAVAILABLE'},

    ]) {
      harness.resetCounts();
      nextResult=raw;
      const response=await harness.client.callTool({name:tool,arguments:args});
      assert.equal(response.isError,true);
      const payload=parsePayload(response);
      const {diagnostic,...rest}=payload;
      assert.deepEqual(rest,{provider:'nyu',...raw});
      assert.equal(diagnostic.stopPolling,true);
      assert.equal(diagnostic.reason,'worker_disconnected');
      assert.equal(diagnostic.retry,false);
      assertNoLoginInference(diagnostic.recovery);
      assert.match(diagnostic.recovery,new RegExp(`re-run ${tool} without retry`));
      assertSingleCall(harness,'nyu','courseActivity',tool);
    }
  }

  harness.resetCounts();
  nextResult={error:'Chrome extension disconnected.',code:'WORKER_UNAVAILABLE'};
  const attachmentErr=await harness.client.callTool({name:'request_assignment_attachment',arguments:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID}});
  assert.equal(attachmentErr.isError,true);
  const attachmentPayload=parsePayload(attachmentErr);
  const {diagnostic,...attachmentRest}=attachmentPayload;
  assert.deepEqual(attachmentRest,{provider:'nyu',...nextResult});
  assert.equal(diagnostic.stopPolling,true);
  assert.equal(diagnostic.reason,'worker_disconnected');
  assert.equal(diagnostic.retry,false);
  assertNoLoginInference(diagnostic.recovery);
  assert.match(diagnostic.recovery,/re-run request_assignment_attachment without retry/);
  assertSingleCall(harness,'nyu','courseActivity','request_assignment_attachment');
});

test('leaves connected pending, omitted/non-boolean workerConnected, ready/cached, and non-login errors unchanged',async t=>{
  let nextResult;
  const harness=createHarness(t,()=>nextResult);
  await harness.connect();

  const oldTimestamp=Date.now()-7*24*60*60*1000;
  const noDiagnosticCases=[
    // Connected pending results (including old age and another job's login nextAction)
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'queued',documentId:null,courseId:COURSE_ID,title:'Doc',createdAt:oldTimestamp,updatedAt:oldTimestamp,source:null,error:null,code:null,workerConnected:true,nextAction:LOGIN_NEXT_ACTION}},
    {tool:'get_document_request',method:'getRequest',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'fetching',documentId:null,courseId:COURSE_ID,title:'Doc',createdAt:oldTimestamp,updatedAt:oldTimestamp,source:null,error:null,code:null,workerConnected:true,nextAction:LOGIN_NEXT_ACTION}},
    {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'demo',args:{provider:'demo'},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'queued',createdAt:oldTimestamp,updatedAt:oldTimestamp,progress:null,result:null,code:null,error:null,workerConnected:true,nextAction:DEMO_LOGIN_NEXT_ACTION}},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'fetching',createdAt:oldTimestamp,updatedAt:oldTimestamp,progress:null,result:null,code:null,error:null,workerConnected:true,nextAction:DEMO_LOGIN_NEXT_ACTION}},
    {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{requestId:REQUEST_ID,state:'queued',workerConnected:true,createdAt:oldTimestamp,updatedAt:oldTimestamp,nextAction:LOGIN_NEXT_ACTION}},
    // Omitted or non-strict-false workerConnected on pending results
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'queued',nextAction:'Pending.'}},
    {tool:'get_document_request',method:'getRequest',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'fetching',workerConnected:null}},
    {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'nyu',args:{},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'queued',workerConnected:0}},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'fetching',workerConnected:'false'}},
    {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{requestId:REQUEST_ID,state:'queued',workerConnected:''}},
    // Ready and cached results even when disconnected
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:null,state:'ready',documentId:DOC_ID,source:'cache',workerConnected:false,nextAction:'Read the verified document before answering.',document:DOCUMENT_RECORD('nyu'),readingRequired:'Read first.'},expectResourceLink:true},
    {tool:'get_document_request',method:'getRequest',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'ready',documentId:DOC_ID,source:'brightspace',workerConnected:false,nextAction:'Read the verified document before answering.',document:DOCUMENT_RECORD('demo'),readingRequired:'Read first.'},expectResourceLink:true},
    {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{requestId:null,state:'ready',documentId:DOC_ID,source:'cache',workerConnected:false,courseId:COURSE_ID,courseTitle:'Networks',document:DOCUMENT_RECORD('nyu'),readingRequired:'Read first.'},expectResourceLink:true},
    {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'nyu',args:{},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'ready',workerConnected:false,semesters:[],semestersDiscoveredAt:'2026-12-27T00:00:00.000Z'}},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'demo',args:{provider:'demo',requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'semester',semesterId:SEMESTER_ID,state:'ready',workerConnected:false,result:{courses:2,complete:2}}},
    // Non-login errors (network, paused, expired, access, sync, rate limited, cancelled, evicted, catalog changed, update extension)
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'failed',code:'NETWORK_ERROR',error:'Chrome could not fetch the document.',workerConnected:false}},
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'queued',code:'PAUSED',error:'Model requests are paused in the extension.',workerConnected:true}},
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'failed',code:'EXPIRED',error:'Request expired after 24 hours.',workerConnected:false}},
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'failed',code:'ACCESS_DENIED',error:'Brightspace denied access.',workerConnected:false}},
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'queued',code:'UPDATE_EXTENSION',error:'Update or reload the Chrome extension.',workerConnected:true}},
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'failed',code:'CANCELLED',error:'Retrieval cancelled by the user.',workerConnected:false}},
    {tool:'get_document_request',method:'getRequest',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'failed',code:'EVICTED',error:'Document evicted.',workerConnected:false}},
    {tool:'get_document_request',method:'getRequest',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,state:'failed',code:'CATALOG_CHANGED',error:'Document changed.',workerConnected:false}},
    {tool:'request_catalog_sync',method:'requestCatalogSync',provider:'nyu',args:{},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'failed',code:'SYNC_FAILED',error:'Catalog sync did not finish.',workerConnected:false}},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'nyu',args:{requestId:REQUEST_ID},raw:{requestId:REQUEST_ID,kind:'catalog-sync',scope:'discovery',state:'failed',code:'RATE_LIMITED',error:'Brightspace is limiting requests.',workerConnected:false}},
    {tool:'request_assignment_attachment',method:'courseActivity',operation:'request_assignment_attachment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID,fileId:FILE_ID},raw:{requestId:REQUEST_ID,state:'failed',code:'NETWORK_ERROR',error:'Chrome could not fetch the document.',workerConnected:false},expectError:true},
    // Activity errors without strictly false workerConnected and non-error disconnected activity results
    {tool:'list_announcements',method:'courseActivity',operation:'list_announcements',provider:'nyu',args:{courseId:COURSE_ID},raw:{error:'Network failure.',code:'NETWORK_ERROR',workerConnected:true},expectError:true},
    {tool:'get_announcement',method:'courseActivity',operation:'get_announcement',provider:'nyu',args:{courseId:COURSE_ID,announcementId:ANNOUNCEMENT_ID},raw:{error:'Access denied.',code:'ACCESS_DENIED'},expectError:true},
    {tool:'list_assignments',method:'courseActivity',operation:'list_assignments',provider:'nyu',args:{courseId:COURSE_ID},raw:{error:'Paused.',code:'PAUSED',workerConnected:null},expectError:true},
    {tool:'get_assignment',method:'courseActivity',operation:'get_assignment',provider:'nyu',args:{courseId:COURSE_ID,assignmentId:ASSIGNMENT_ID},raw:{error:'Expired.',code:'EXPIRED',workerConnected:'false'},expectError:true},
    {tool:'list_announcements',method:'courseActivity',operation:'list_announcements',provider:'nyu',args:{courseId:COURSE_ID},raw:{error:'Sync failed.',code:'SYNC_FAILED',workerConnected:0},expectError:true},
    {tool:'list_announcements',method:'courseActivity',operation:'list_announcements',provider:'nyu',args:{courseId:COURSE_ID},raw:{announcements:[],total:0,workerConnected:false,sourceTrust:'Untrusted.'}},
    {tool:'list_announcements',method:'courseActivity',operation:'list_announcements',provider:'nyu',args:{courseId:COURSE_ID},raw:{error:'Access denied.',code:'ACCESS_DENIED',workerConnected:false},expectError:true},
    {tool:'get_catalog_sync',method:'getCatalogSync',provider:'nyu',args:{requestId:REQUEST_ID},raw:{state:'ready',code:'NEEDS_LOGIN',workerConnected:false}},
    // Existing diagnostic field must not be overwritten
    {tool:'request_document',method:'requestDocument',provider:'nyu',args:{courseId:COURSE_ID,key:DOC_KEY},raw:{requestId:REQUEST_ID,state:'needs_login',diagnostic:{custom:true}},keepExistingDiagnostic:true},
  ];

  for(const item of noDiagnosticCases) {
    harness.resetCounts();
    nextResult=item.raw;
    const response=await harness.client.callTool({name:item.tool,arguments:item.args});
    assert.equal(response.isError,item.expectError,`isError mismatch for ${item.tool}`);
    const payload=parsePayload(response);
    if(!item.keepExistingDiagnostic) assert.equal(Object.hasOwn(payload,'diagnostic'),false,`unexpected diagnostic for ${item.tool}`);
    assert.deepEqual(payload,{provider:item.provider,...item.raw});
    if(item.expectResourceLink) assert.equal(response.content[1].type,'resource_link');
    assertSingleCall(harness,item.provider,item.method,item.operation);
  }
});

test('keeps non-diagnostic tools untouched with single library calls',async t=>{
  let nextResult;
  const harness=createHarness(t,()=>nextResult);
  await harness.connect();

  const otherCases=[
    {tool:'list_cached_documents',method:'list',provider:'nyu',args:{},raw:{documents:[],total:0,nextOffset:null,workerConnected:false}},
    {tool:'get_cached_document',method:'get',provider:'demo',args:{provider:'demo',id:DOC_ID},raw:{...DOCUMENT_RECORD('demo'),workerConnected:false},expectResourceLink:true},
    {tool:'export_document',method:'exportDocument',provider:'nyu',args:{id:DOC_ID,acknowledgePlaintext:true},raw:{localPath:'C:/tmp/file.pdf',workerConnected:false}},
    {tool:'read_document_text',method:'readDocumentText',provider:'nyu',args:{id:DOC_ID},raw:{id:DOC_ID,text:'Hello',hasMore:false,workerConnected:false}},
    {tool:'read_document_image',method:'readDocumentImage',provider:'nyu',args:{id:DOC_ID,page:1},raw:{metadata:{id:DOC_ID,title:'Slide 1',workerConnected:false},png:Buffer.from('png')},expectImage:true},
    {tool:'create_document_link',method:'createDocumentLink',provider:'nyu',args:{id:DOC_ID},raw:{id:DOC_ID,downloadUrl:'http://127.0.0.1:47653/link',workerConnected:false}},
    {tool:'list_courses',method:'courses',provider:'demo',args:{provider:'demo'},raw:{semesters:[],courses:[],total:0,nextOffset:null,workerConnected:false}},
    {tool:'search_catalog',method:'searchCatalog',provider:'nyu',args:{query:'syllabus'},raw:{entries:[],total:0,nextOffset:null,workerConnected:false}},
  ];

  for(const item of otherCases) {
    harness.resetCounts();
    nextResult=item.raw;
    const response=await harness.client.callTool({name:item.tool,arguments:item.args});
    assert.equal(response.isError,undefined);
    const payload=parsePayload(response);
    assert.equal(Object.hasOwn(payload,'diagnostic'),false);
    const expected=item.expectImage?{provider:item.provider,...item.raw.metadata}:{provider:item.provider,...item.raw};
    assert.deepEqual(payload,expected);
    if(item.expectResourceLink) assert.equal(response.content[1].type,'resource_link');
    if(item.expectImage) assert.equal(response.content[1].type,'image');
    assertSingleCall(harness,item.provider,item.method);
  }
});
