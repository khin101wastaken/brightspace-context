export async function selectCompanion(preview, legacy) {
  if (typeof preview !== 'function' || (legacy !== undefined && typeof legacy !== 'function')) {
    throw new Error('Companion unavailable');
  }
  try {
    // A tray can start while the signed pipe is answering its challenge.
    if (legacy && (await legacy()) !== 'clear') throw Error();
    const handle = await preview();
    if (handle !== null && (typeof handle !== 'object' || Array.isArray(handle) || typeof handle.status !== 'function'))
      throw Error();
    if (legacy && (await legacy()) !== 'clear') throw Error();
    return handle;
  } catch {
    throw new Error('Companion unavailable');
  }
}
