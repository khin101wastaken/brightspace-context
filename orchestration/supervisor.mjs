const MAX_REPAIRS = 2;
const IO_METHODS = ['load', 'build', 'test', 'review', 'accept'];

function validateQueue(queue) {
  if (!Array.isArray(queue)) throw new TypeError('queue must be an array');
  const seen = new Set();
  for (const id of queue) {
    if (!Number.isInteger(id) || id <= 0) throw new RangeError(`Invalid id: ${String(id)}`);
    if (seen.has(id)) throw new Error(`Duplicate id: ${id}`);
    seen.add(id);
  }
}

function validateState(state, id) {
  if (!state || typeof state.done !== 'boolean' || typeof state.exists !== 'boolean'
    || !Number.isInteger(state.repairs) || state.repairs < 0) {
    throw new TypeError(`Invalid state for id ${id}`);
  }
}

function checkFeedback(value, stage, id) {
  if (typeof value !== 'string') throw new TypeError(`Invalid ${stage} feedback for id ${id}`);
  if (value !== '' && value.trim() === '') throw new Error(`Blank ${stage} feedback for id ${id}`);
  return value;
}

export async function supervise(queue, io) {
  validateQueue(queue);
  if (!io || IO_METHODS.some((m) => typeof io[m] !== 'function')) {
    throw new TypeError('io must provide load, build, test, review, and accept');
  }
  for (const id of queue) {
    const state = await io.load(id);
    validateState(state, id);
    if (state.done) continue;
    if (!state.exists) await io.build(id, '');
    let repairs = state.repairs;
    while (true) {
      const feedback = checkFeedback(await io.test(id), 'test', id)
        || checkFeedback(await io.review(id), 'review', id);
      if (!feedback) {
        await io.accept(id);
        break;
      }
      if (repairs >= MAX_REPAIRS) throw new Error(`Repair limit exceeded for id ${id}`);
      repairs += 1;
      await io.build(id, feedback);
    }
  }
}
