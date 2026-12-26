import {readerProfile} from '../extension/document-formats.js';
import {runDocumentWorker} from './document-worker.js';

export const MAX_IMAGE_PAGE = 500;
export const MAX_IMAGE_EDGE = 1536;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export const imageUnit = extension => readerProfile(extension).imageUnit;

export function validateImagePage(page) {
  if (!Number.isInteger(page) || page < 1 || page > MAX_IMAGE_PAGE) {
    throw new Error(`Use a 1-based PDF page or PowerPoint slide number from 1 to ${MAX_IMAGE_PAGE}.`);
  }
}

export function documentImage(bytes, extension, page, controls) {
  validateImagePage(page);
  if (!imageUnit(extension)) throw new Error('Image reading supports cached PDF and PPTX files only.');
  return runDocumentWorker(new URL('./document-image-worker.js', import.meta.url),
    'Document image reader', bytes, {extension, page}, controls);
}
