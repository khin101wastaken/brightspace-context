// @ts-check
import { activityCapability } from './activity-protocol.js';
import { readerProfile } from './document-formats.js';

// This module also ships inside the standalone Chrome ZIP. Keep it free of Node
// and browser APIs. Missing capability lists mean the original PDF/Office worker.
export const genericFiles = 'generic-files';
export const queuedAttachments = 'assignment-queue';
export const catalogSyncCapability = 'catalog-sync';

/** @typedef {{extension: string | null, builtInReader: boolean, assignmentId?: string}} FileProfile */
/** @typedef {{catalogSync?: boolean, courseActivity?: boolean}} WorkerFeatures */
/** @typedef {{workerCapabilities?: string[] | null, capabilities?: string[] | null}} AvailabilityContext */
/** @typedef {{code?: 'UPDATE_COMPANION' | 'UPDATE_EXTENSION', availability?: string}} FileAvailability */

/** @param {WorkerFeatures} [features] @returns {string[]} */
export function workerCapabilities({ catalogSync = false, courseActivity = false } = {}) {
  return [
    genericFiles,
    ...(catalogSync ? [catalogSyncCapability] : []),
    ...(courseActivity ? [activityCapability, queuedAttachments] : []),
  ];
}

/** @param {string[] | null | undefined} capabilities @param {FileProfile} metadata @returns {boolean} */
export function acceptsFile(capabilities, metadata) {
  const has = (/** @type {string} */ flag) =>
    Array.isArray(capabilities) && capabilities.includes(flag);
  if (metadata.assignmentId != null && !(has(queuedAttachments) && has(activityCapability)))
    return false;
  return readerProfile(metadata.extension).builtInReader || has(genericFiles);
}

/** @param {FileProfile | null | undefined} format @param {AvailabilityContext} context @returns {FileAvailability} */
export function fileAvailability(format, { workerCapabilities, capabilities }) {
  if (!format || format.builtInReader) return {};
  if (!capabilities?.includes(genericFiles)) {
    return {
      code: 'UPDATE_COMPANION',
      availability: 'Update the desktop companion to retrieve this file type.',
    };
  }
  if (workerCapabilities && !acceptsFile(workerCapabilities, format)) {
    return {
      code: 'UPDATE_EXTENSION',
      availability: 'Update the paired Chrome extension to retrieve this file type.',
    };
  }
  return {};
}
