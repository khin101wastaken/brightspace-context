import {parentPort, workerData} from 'node:worker_threads';
import {readFile} from 'node:fs/promises';
import {imageUnit, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE} from './document-image.js';
import {normalizeSlideStrokes} from './slide-strokes.js';

// Never fetch linked pictures or fonts. Only
// renderer assets shipped in the companion are loaded from the filesystem.
globalThis.fetch = () => Promise.reject(new Error('Network access is disabled in the image reader.'));
class ImageReadError extends Error {}

function checkRange(page, total, unit) {
  if (page > total) throw new ImageReadError(`Requested ${unit} ${page} is outside this document (${total} total).`);
}

// A scan can compress poorly. Redraw at a lower resolution instead of
// truncating the PNG or returning a partial page.
async function boundedImage(draw) {
  for (const edge of [MAX_IMAGE_EDGE, 1024, 680]) {
    const {width, height, png} = await draw(edge);
    if (!(width > 0 && height > 0 && Math.max(width, height) <= edge)) throw new ImageReadError('Unsupported page dimensions.');
    if (png.length <= MAX_IMAGE_BYTES) return {width, height, png};
  }
  throw new ImageReadError('The image exceeds the 2 MiB response limit.');
}

async function renderPdf(bytes, page) {
  const {PDFiumLibrary} = await import('@hyzyla/pdfium');
  const {PNG} = await import('pngjs');
  const library = await PDFiumLibrary.init();
  let document;
  try {
    document = await library.loadDocument(bytes);
    const total = document.getPageCount();
    checkRange(page, total, 'page');
    const pdfPage = document.getPage(page - 1);
    const {originalWidth, originalHeight} = pdfPage.getOriginalSize();
    const longest = Math.max(originalWidth, originalHeight);
    if (!(Math.min(originalWidth, originalHeight) > 0 && Number.isFinite(longest))) {
      throw new ImageReadError('Unsupported PDF page dimensions.');
    }
    const image = await boundedImage(async edge => {
      const width = Math.max(1, Math.round(originalWidth / longest * edge));
      const height = Math.max(1, Math.round(originalHeight / longest * edge));
      const {data} = await pdfPage.render({width, height, renderFormFields: false});
      const png = PNG.sync.write({width, height, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength)});
      return {png, width, height};
    });
    return {...image, total, coverage: 'Static PDF page including scans, diagrams and text. No interactive forms or OCR.'};
  } finally {
    document?.destroy();
    library.destroy();
  }
}

async function renderSlide(bytes, page) {
  const {inspectSlidePackage} = await import('./document-text.js');
  const total = inspectSlidePackage(bytes);
  checkRange(page, total, 'slide');
  const {convertPptxToSvg} = await import('pptx-glimpse');
  const {Resvg, initWasm} = await import('@resvg/resvg-wasm');
  const fonts = await Promise.all(['Regular', 'Bold', 'Italic', 'BoldItalic'].map(async face => ({
    name: face === 'Regular' ? 'Liberation Sans' : 'Liberation Sans ' + face,
    data: await readFile(new URL(`./pdfjs/standard_fonts/LiberationSans-${face}.ttf`, import.meta.url)),
  })));
  const report = await convertPptxToSvg(bytes, {
    slides: [page], fonts, skipSystemFonts: true, textOutput: 'path',
    fontMapping: {Calibri: 'Liberation Sans', Arial: 'Liberation Sans', Aptos: 'Liberation Sans'},
  });
  const slide = report.slides.find(s => s.slideNumber === page);
  if (!slide) throw new ImageReadError('The selected PowerPoint slide could not be rendered.');
  const support = report.supportCoverage.slides.find(s => s.slideNumber === page);
  const incomplete = Boolean(support?.skippedElements || support?.unresolvedElements || support?.fallbackElements ||
    report.diagnostics.some(d => d.severity === 'error' && (!d.slideNumber || d.slideNumber === page)));

  // Rasterize only the selected slide. Never expose SVG markup to a browser
  // or resolve linked images. Bound the longer side even for portrait decks.
  await initWasm(await readFile(new URL(import.meta.resolve('@resvg/resvg-wasm/index_bg.wasm'))));
  const svg = normalizeSlideStrokes(slide.svg);
  let mode = 'width';
  const image = await boundedImage(edge => {
    const create = () => new Resvg(svg, {
      fitTo: {mode, value: edge}, background: 'white',
      font: {fontBuffers: fonts.map(f => f.data), defaultFontFamily: 'Liberation Sans'},
    });
    let renderer = create();
    if (mode === 'width' && renderer.height > renderer.width) {
      renderer.free();
      mode = 'height';
      renderer = create();
    }
    let rendered;
    try {
      rendered = renderer.render();
      return {png: rendered.asPng(), width: rendered.width, height: rendered.height};
    } finally {
      rendered?.free();
      renderer.free();
    }
  });
  return {...image, total, incomplete,
    coverage: 'Static PowerPoint slide. Fonts and complex drawings can differ. No animation, video, linked media, speaker notes or OCR.' +
      (incomplete ? ' Some elements could not be rendered exactly. Verify missing details in the original.' : '')};
}

const {bytes, options: {extension, page}} = workerData;
try {
  const image = extension === 'pdf' ? await renderPdf(bytes, page) : await renderSlide(bytes, page);
  parentPort.postMessage({result: {...image, page, unit: imageUnit(extension)}});
} catch (error) {
  // Do not relay parser diagnostics that could include document text or paths.
  let message = 'This document could not be rendered. It may be malformed or use unsupported features. The original remains cached.';
  if (error instanceof ImageReadError) message = error.message;
  else if (extension === 'pdf' && /password/i.test(error.message)) message = 'This PDF requires a password. Use the original document.';
  else if (extension === 'pptx' && /reading limit|XML declarations/.test(error?.message)) message = 'Presentation outside the supported image reading limits. Use the original document.';
  parentPort.postMessage({error: message});
}
