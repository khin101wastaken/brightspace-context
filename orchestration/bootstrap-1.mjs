/** Standalone pure Node ESM FIFO queue with unique IDs, dependency ordering, and cycle rejection. */

function assertId(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function normalizeDependencies(dependencies) {
  if (dependencies === undefined) return [];
  if (!Array.isArray(dependencies)) {
    throw new TypeError("dependencies must be an array of strings");
  }
  const seen = new Set();
  const unique = [];
  for (const dep of dependencies) {
    const id = assertId(dep, "dependency id");
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

function findCyclePath(depsById, startId, deps) {
  if (deps.includes(startId)) return [startId, startId];
  const visited = new Set();
  function visit(node, path) {
    if (node === startId) return [startId, ...path];
    if (visited.has(node)) return null;
    visited.add(node);
    for (const next of depsById.get(node) ?? []) {
      const cycle = visit(next, [...path, next]);
      if (cycle) return cycle;
    }
    return null;
  }
  for (const dep of deps) {
    const cycle = visit(dep, [dep]);
    if (cycle) return cycle;
  }
  return null;
}

/** Create a FIFO dependency queue, optionally seeded with initial tasks. */
export function createQueue(items = []) {
  if (!Array.isArray(items)) throw new TypeError("items must be an array");
  const queue = {
    entries: new Map(),
    active: new Map(),
    completed: new Set(),
    depsById: new Map(),
    seen: new Set(),
    nextSeq: 0,
  };
  for (const item of items) enqueue(queue, item);
  return queue;
}

/** Enqueue a task after validating unique ID, dependencies, and acyclicity (supports forward references). */
export function enqueue(queue, task) {
  if (!task || typeof task !== "object") throw new TypeError("task must be an object");
  const id = assertId(task.id, "task id");
  if (queue.seen.has(id)) throw new Error(`Duplicate task id: "${id}"`);
  const dependencies = normalizeDependencies(task.dependencies);
  const cycle = findCyclePath(queue.depsById, id, dependencies);
  if (cycle) throw new Error(`Dependency cycle detected: ${cycle.join(" -> ")}`);
  const entry = Object.freeze({
    id,
    payload: task.payload,
    dependencies: Object.freeze(dependencies),
    seq: queue.nextSeq++,
  });
  queue.entries.set(id, entry);
  queue.depsById.set(id, dependencies);
  queue.seen.add(id);
  return entry;
}

/** Return the earliest-enqueued ready task without removing it, or null if none are ready. */
export function peek(queue) {
  for (const entry of queue.entries.values()) {
    if (entry.dependencies.every((dep) => queue.completed.has(dep))) return entry;
  }
  return null;
}

/** Dequeue the earliest-enqueued ready task and mark it active, or return null if none are ready. */
export function dequeue(queue) {
  const entry = peek(queue);
  if (!entry) return null;
  queue.entries.delete(entry.id);
  queue.active.set(entry.id, entry);
  return entry;
}

/** Mark an active task as completed so dependent tasks become ready. */
export function complete(queue, id) {
  const taskId = assertId(id, "task id");
  if (queue.completed.has(taskId)) throw new Error(`Task already completed: "${taskId}"`);
  const entry = queue.active.get(taskId);
  if (!entry) throw new Error(`Task is not active: "${taskId}"`);
  queue.active.delete(taskId);
  queue.completed.add(taskId);
  return entry;
}

/** Return all tasks in dependency order with FIFO tie-breaking; rejects unknown dependencies and cycles. */
export function orderTasks(items) {
  const queue = createQueue(items);
  for (const entry of queue.entries.values()) {
    for (const dep of entry.dependencies) {
      if (!queue.seen.has(dep)) {
        throw new Error(`Unknown dependency "${dep}" for task "${entry.id}"`);
      }
    }
  }
  const ordered = [];
  for (let next = dequeue(queue); next !== null; next = dequeue(queue)) {
    ordered.push(next);
    complete(queue, next.id);
  }
  return ordered;
}
