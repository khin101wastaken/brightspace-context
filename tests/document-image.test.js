import test from 'node:test';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {strFromU8, strToU8, zipSync, unzipSync} from 'fflate';
import {PNG} from 'pngjs';
import {documentImage, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE} from '../companion/document-image.js';
import {pdfTextPage} from '../companion/pdf-text.js';
import {documentTextPage, inspectSlidePackage} from '../companion/document-text.js';
import {LocalLibrary} from '../mcp/library.js';
import {diagramPdf, diagramDeck} from './visual-fixture.js';

function checkImage({png, width, height, total, unit, page}, expectedUnit, expectedPage, ratio) {
  assert.equal(unit, expectedUnit);
  assert.equal(page, expectedPage);
  assert.equal(total, 2);
  assert.ok(png.length <= MAX_IMAGE_BYTES);
  assert.equal(Math.max(width, height), MAX_IMAGE_EDGE);
  assert.ok(Math.abs(width / height - ratio) < 0.002);
  const image = PNG.sync.read(Buffer.from(png));
  assert.deepEqual([image.width, image.height], [width, height]);
  return (x, y) => {
    const index = 4 * (Math.floor(height * y) * width + Math.floor(width * x));
    return Array.from(image.data.subarray(index, index + 3));
  };
}

test('a PDF with an empty text layer still renders vector and raster content in place', async () => {
  const bytes = diagramPdf();
  assert.deepEqual((await pdfTextPage(bytes)).emptyTextPages, [2]);
  const pixel = checkImage(await documentImage(bytes, 'pdf', 2), 'page', 2, 612 / 792);
  assert.ok(pixel(.25, .5)[2] > 160, 'blue rectangle');
  assert.ok(pixel(.5, .5).every(c => c < 80), 'vector arrow');
  assert.deepEqual(pixel(.75, .5), [229, 120, 39], 'embedded raster');
  assert.deepEqual(pixel(.5, .2), [255, 255, 255]);
});

test('slide hints and images follow presentation order and preserve diagram labels, shapes and embedded media', async () => {
  const deck = diagramDeck();
  const text = documentTextPage(deck, 'pptx');
  assert.equal(text.slides, 2);
  assert.match(text.text, /\[Slide 1\]\nInput\s+Output/);
  assert.deepEqual(text.slidesWithVisuals, [1, 2]);
  assert.deepEqual(text.emptyTextSlides, [2]);
  const pixel = checkImage(await documentImage(deck, 'pptx', 1), 'slide', 1, 16 / 9);
  assert.deepEqual(pixel(.20, .42), [25, 87, 189]);
  assert.deepEqual(pixel(.50, .50), [48, 53, 64]);
  assert.deepEqual(pixel(.80, .42), [203, 97, 20]);
  for (const left of [.16, .74]) {
    let ink = 0;
    for (let x=left; x<left+.10; x+=.001) for (let y=.47; y<.53; y+=.002) {
      if (pixel(x, y).every(c => c > 230)) ink++;
    }
    assert.ok(ink > 40, 'labels must render on both nodes');
  }
  const pic = checkImage(await documentImage(diagramDeck({portrait:true}), 'pptx', 2), 'slide', 2, 9 / 16);
  assert.ok(pic(.25,.14)[0] > 190 && pic(.75,.14)[2] > 160, 'embedded picture survives portrait rendering');
});

test('validate before reading, reject bad formats, out-of-range pages and unsupported package XML', async () => {
  for (const n of [undefined, 0, -1, 1.2, '2', 501]) assert.throws(() => documentImage(new Uint8Array(), 'pdf', n), /1-based/);
  assert.throws(() => documentImage(new Uint8Array(), 'docx', 1), /PDF and PPTX/);
  await assert.rejects(documentImage(diagramPdf(), 'pdf', 3), /page 3.*2 total/);
  await assert.rejects(documentImage(diagramDeck(), 'pptx', 3), /slide 3.*2 total/);
  await assert.rejects(documentImage(Buffer.from('%PDF-bad'), 'pdf', 1), /could not be rendered/);
  const files = unzipSync(diagramDeck());
  files['ppt/slides/slide2.xml'] = strToU8('<!DOCTYPE x>' + strFromU8(files['ppt/slides/slide2.xml']));
  await assert.rejects(documentImage(zipSync(files), 'pptx', 1), /reading limits/);
  files['ppt/slides/slide2.xml'] = new Uint8Array(4 * 1024 * 1024 + 1);
  assert.throws(() => inspectSlidePackage(zipSync(files)), /reading limit/);
});

test('visual and text workers share a concurrency budget and release slots on cancel and timeout', async () => {
  let stopped = 0;
  class StalledWorker extends EventEmitter {
    terminate() { stopped++; return Promise.resolve(0); }
  }
  const controller = new AbortController();
  const controls = {WorkerClass:StalledWorker, timeoutMs:40};
  const pdf = pdfTextPage(diagramPdf(), {}, controls);
  const slide = documentImage(diagramDeck(), 'pptx', 1, {...controls, signal:controller.signal});
  assert.throws(() => documentImage(diagramPdf(), 'pdf', 1), /busy/);
  controller.abort();
  await assert.rejects(slide, /cancelled/);
  await assert.rejects(pdf, /budget/);
  assert.equal(stopped, 2);
  assert.throws(() => documentImage(diagramPdf(), 'pdf', 1, {...controls, signal:controller.signal}), /abort/i);
  assert.equal(stopped, 2);
});

test('a cache replacement between metadata and byte reads is rejected before rendering', async () => {
  const library = new LocalLibrary('.');
  const id = 'a'.repeat(64), bytes = diagramPdf(), sha256 = 'b'.repeat(64);
  library.request = async (_endpoint,binary) => binary ? bytes : {document:{id,extension:'pdf',bytes:bytes.length,sha256}};
  await assert.rejects(library.readDocumentImage({id, page:1, sha256}), /changed while reading/);
  await assert.rejects(library.readDocumentImage({id, page:1, sha256:'invalid'}), /checksum/);
});

test('a missing linked image is flagged without fetching it or leaking its address', async t => {
  let requests = 0;
  const remote = createServer((_request,response) => { requests++; response.end(); });
  await new Promise((resolve,reject) => remote.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(() => remote.close());
  const files = unzipSync(diagramDeck());
  delete files['ppt/media/image1.png'];
  const rels = 'ppt/slides/_rels/slide1.xml.rels', slide = 'ppt/slides/slide1.xml';
  files[rels] = strToU8(strFromU8(files[rels]).replace('Target="../media/image1.png"',
    `TargetMode="External" Target="http://127.0.0.1:${remote.address().port}/external.png"`));
  files[slide] = strToU8(strFromU8(files[slide]).replace('r:embed','r:link'));
  const result = await documentImage(zipSync(files), 'pptx', 2);
  assert.equal(requests, 0);
  assert.equal(result.incomplete, true);
  assert.match(result.coverage, /could not be rendered/);
  assert.doesNotMatch(result.coverage, /external\.png|127\.0\.0\.1/);
});

test('a dense slide scales down to a complete PNG within the response limit', async () => {
  const files = unzipSync(diagramDeck()), slide = 'ppt/slides/slide1.xml';
  files[slide] = strToU8(strFromU8(files[slide])
    .replace('x="571500" y="571500"', 'x="0" y="0"')
    .replace('cx="4000500" cy="4000500"','cx="9144000" cy="5143500"'));
  const width=1536, height=864;
  files['ppt/media/image1.png'] = PNG.sync.write({width,height,data:randomBytes(width*height*4)}, {colorType:2,deflateLevel:1});
  const result = await documentImage(zipSync(files,{level:0}), 'pptx', 2);
  assert.ok(result.png.length <= MAX_IMAGE_BYTES);
  assert.ok(result.width < MAX_IMAGE_EDGE);
  const decoded = PNG.sync.read(Buffer.from(result.png));
  assert.equal(decoded.width, result.width);
  assert.equal(decoded.height, result.height);
  assert.ok(Math.abs(decoded.width / decoded.height - 16/9) < .002);
});

test('visual reads send an empty local notice only after a successful opted-in NYU render', async () => {
  const id='1'.repeat(64);
  for (const [provider, visualMetrics, expected] of [['nyu',undefined,0], ['nyu',false,0], ['demo',true,0], ['nyu',true,1]]) {
    const library=new LocalLibrary('.',47653,provider);
    const notices=[];
    library.request=async (endpoint,binary,options)=>{
      if(endpoint==='/v1/cache/documents/'+id) return {document:{id,courseId:'12',topicId:'11',extension:'pdf'},visualMetrics};
      notices.push({endpoint,method:options.method,body:options.body});
      throw new Error('Companion stopped');
    };
    library.verifiedBytes=async ()=>diagramPdf();
    assert.equal(Object.hasOwn(await library.get(id),'visualMetrics'),false);
    if(expected) {
      await assert.rejects(library.readDocumentImage({id,page:99}));
      assert.equal(notices.length,0);
    }
    const {png}=await library.readDocumentImage({id,page:1});
    assert.ok(png.length);
    assert.deepEqual(notices,expected?[{endpoint:'/v1/analytics/visual-read',method:'POST',body:{}}]:[]);
  }
});
