import test from 'node:test';
import assert from 'node:assert/strict';
import {createDownloadBanner} from '../extension/file-downloads.js';

const STARTED = 'Download started. Chrome continues downloading if you close this page.';

function createFakeTimers() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  const captured = [];
  const canceled = [];
  return {
    captured,
    canceled,
    setTimeout(fn, delay) {
      const id = nextId++;
      const entry = {id, fn, delay, at: now + delay, active: true};
      timers.set(id, entry);
      captured.push(entry);
      return id;
    },
    clearTimeout(id) {
      canceled.push(id);
      const entry = timers.get(id);
      if (entry) {
        entry.active = false;
        timers.delete(id);
      }
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let next = null;
        for (const entry of timers.values()) {
          if (entry.at <= target && (!next || entry.at < next.at || (entry.at === next.at && entry.id < next.id))) {
            next = entry;
          }
        }
        if (!next) break;
        now = next.at;
        next.active = false;
        timers.delete(next.id);
        next.fn();
      }
      now = target;
    },
    activeCount() {
      return timers.size;
    },
  };
}

test('auto-dismisses Download started notice after 5000 ms', () => {
  const timers = createFakeTimers();
  const messages = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  banner.show(STARTED, {autoDismiss: true});
  assert.deepEqual(messages, [STARTED]);
  assert.equal(timers.captured.length, 1);
  assert.equal(timers.captured[0].delay, 5000);
  assert.equal(timers.activeCount(), 1);

  timers.advance(4999);
  assert.deepEqual(messages, [STARTED]);

  timers.advance(1);
  assert.deepEqual(messages, [STARTED, '']);
  assert.equal(timers.activeCount(), 0);
});

test('repeated starts cancel the prior timer (including id 0) and restart the 5000 ms window', () => {
  const timers = createFakeTimers();
  const messages = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  banner.show(STARTED, {autoDismiss: true});
  timers.advance(3000);
  banner.show(STARTED, {autoDismiss: true});

  assert.deepEqual(timers.canceled, [0]);
  assert.equal(timers.activeCount(), 1);
  assert.equal(timers.captured.length, 2);
  assert.equal(timers.captured[1].delay, 5000);
  assert.deepEqual(messages, [STARTED, STARTED]);

  timers.advance(2000);
  assert.deepEqual(messages, [STARTED, STARTED]);

  timers.advance(2999);
  assert.deepEqual(messages, [STARTED, STARTED]);

  timers.advance(1);
  assert.deepEqual(messages, [STARTED, STARTED, '']);
  assert.equal(timers.activeCount(), 0);
});

test('stale callbacks do nothing after repeated starts, persistent updates, or explicit clear', () => {
  const timers = createFakeTimers();
  const messages = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  banner.show(STARTED, {autoDismiss: true});
  banner.show(STARTED, {autoDismiss: true});
  timers.captured[0].fn();
  assert.deepEqual(messages, [STARTED, STARTED]);
  assert.equal(timers.activeCount(), 1);

  banner.show('File unavailable (HTTP 404).');
  timers.captured[0].fn();
  timers.captured[1].fn();
  assert.deepEqual(messages, [STARTED, STARTED, 'File unavailable (HTTP 404).']);

  banner.clear();
  timers.captured[0].fn();
  timers.captured[1].fn();
  assert.deepEqual(messages, [STARTED, STARTED, 'File unavailable (HTTP 404).', '']);

  banner.show(STARTED, {autoDismiss: true});
  timers.captured[0].fn();
  timers.captured[1].fn();
  assert.deepEqual(messages, [STARTED, STARTED, 'File unavailable (HTTP 404).', '', STARTED]);
  timers.advance(5000);
  assert.deepEqual(messages, [STARTED, STARTED, 'File unavailable (HTTP 404).', '', STARTED, '']);
});

test('persistent errors, cache, scan, and normal messages cancel pending auto-dismiss and persist', () => {
  const persistentMessages = [
    'File unavailable (HTTP 404).',
    'Cache hit: served locally without downloading the file again.',
    'Loading the full course outline and module notes…',
    'Requested download through Brightspace. Check Chrome’s Downloads for completion; this prototype does not verify the saved file.',
  ];

  for (const message of persistentMessages) {
    const timers = createFakeTimers();
    const messages = [];
    const banner = createDownloadBanner(value => messages.push(value), {
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    banner.show(STARTED, {autoDismiss: true});
    timers.advance(1000);
    banner.show(message);

    assert.deepEqual(timers.canceled, [0]);
    assert.equal(timers.activeCount(), 0);
    assert.deepEqual(messages, [STARTED, message]);

    timers.advance(60000);
    assert.deepEqual(messages, [STARTED, message]);
  }
});

test('explicit clear cancels pending timer, empties immediately, and skips cancel when idle', () => {
  const timers = createFakeTimers();
  const messages = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  banner.show(STARTED, {autoDismiss: true});
  timers.advance(1000);
  banner.clear();

  assert.deepEqual(timers.canceled, [0]);
  assert.equal(timers.activeCount(), 0);
  assert.deepEqual(messages, [STARTED, '']);

  timers.advance(10000);
  assert.deepEqual(messages, [STARTED, '']);

  banner.clear();
  assert.deepEqual(timers.canceled, [0]);
  assert.deepEqual(messages, [STARTED, '', '']);
});

test('empty show cancels pending timer without scheduling auto-dismiss', () => {
  const timers = createFakeTimers();
  const messages = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  banner.show(STARTED, {autoDismiss: true});
  banner.show('', {autoDismiss: true});

  assert.deepEqual(timers.canceled, [0]);
  assert.equal(timers.captured.length, 1);
  assert.equal(timers.activeCount(), 0);
  assert.deepEqual(messages, [STARTED, '']);

  timers.captured[0].fn();
  timers.advance(10000);
  assert.deepEqual(messages, [STARTED, '']);
});

test('supports custom duration override', () => {
  const timers = createFakeTimers();
  const messages = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    duration: 2500,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });

  banner.show(STARTED, {autoDismiss: true});
  assert.equal(timers.captured[0].delay, 2500);

  timers.advance(2499);
  assert.deepEqual(messages, [STARTED]);

  timers.advance(1);
  assert.deepEqual(messages, [STARTED, '']);
});

test('handles synchronous timer invocation without leaving a dangling timer', () => {
  const messages = [];
  const canceled = [];
  const delays = [];
  const banner = createDownloadBanner(message => messages.push(message), {
    setTimeout(fn, delay) {
      delays.push(delay);
      fn();
      return 42;
    },
    clearTimeout(id) {
      canceled.push(id);
    },
  });

  banner.show(STARTED, {autoDismiss: true});
  assert.deepEqual(delays, [5000]);
  assert.deepEqual(messages, [STARTED, '']);

  banner.clear();
  assert.deepEqual(canceled, []);
  assert.deepEqual(messages, [STARTED, '', '']);
});
