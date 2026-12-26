import {runDocumentWorker} from './document-worker.js';
import {textPage,validateTextOptions} from './text-page.js';

export function pdfTextPage(bytes, options = {}, controls) {
  validateTextOptions(options);
  return extractPdfText(bytes,controls).then(({text,...metadata})=>({...textPage(text,options),...metadata}));
}

export function extractPdfText(bytes, controls) {
  return runDocumentWorker(new URL('./pdf-text-worker.js', import.meta.url), 'PDF text reader', bytes, {}, controls);
}
