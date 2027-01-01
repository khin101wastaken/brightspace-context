import assert from "node:assert/strict";
import test from "node:test";
import {
  complete,
  createQueue,
  dequeue,
  enqueue,
  orderTasks,
  peek,
} from "../orchestration/bootstrap-1.mjs";

test("dequeues independent tasks in FIFO order and returns null when empty", () => {
  const q = createQueue([{ id: "a", payload: 1 }, { id: "b", payload: 2 }]);
  assert.equal(peek(q).id, "a");
  assert.equal(dequeue(q).payload, 1);
  assert.equal(dequeue(q).id, "b");
  assert.equal(peek(q), null);
  assert.equal(dequeue(q), null);
});

test("enforces dependency ordering with forward references and duplicate dep deduplication", () => {
  const q = createQueue();
  const child = enqueue(q, { id: "b", dependencies: ["a", "a"] });
  assert.deepEqual(child.dependencies, ["a"]);
  assert.equal(dequeue(q), null);
  enqueue(q, { id: "a" });
  enqueue(q, { id: "c" });
  assert.equal(dequeue(q).id, "a");
  assert.equal(dequeue(q).id, "c");
  assert.equal(dequeue(q), null);
  complete(q, "a");
  assert.equal(dequeue(q).id, "b");
});

test("orderTasks respects dependencies with FIFO tie-breaking", () => {
  const ordered = orderTasks([
    { id: "a" },
    { id: "b", dependencies: ["c"] },
    { id: "c" },
    { id: "d", dependencies: ["a"] },
  ]);
  assert.deepEqual(ordered.map((t) => t.id), ["a", "c", "b", "d"]);
});

test("rejects invalid inputs and duplicate IDs across queued, active, and completed states", () => {
  assert.throws(() => createQueue("nope"), TypeError);
  const q = createQueue([{ id: "a" }]);
  assert.throws(() => enqueue(q, null), TypeError);
  assert.throws(() => enqueue(q, { id: "  " }), TypeError);
  assert.throws(() => enqueue(q, { id: "x", dependencies: "a" }), TypeError);
  assert.throws(() => enqueue(q, { id: "x", dependencies: [""] }), TypeError);
  assert.throws(() => enqueue(q, { id: "a" }), /Duplicate task id/);
  dequeue(q);
  assert.throws(() => enqueue(q, { id: "a" }), /Duplicate task id/);
  complete(q, "a");
  assert.throws(() => enqueue(q, { id: "a" }), /Duplicate task id/);
});

test("rejects self and multi-node cycles without mutating queue state", () => {
  const q = createQueue();
  assert.throws(() => enqueue(q, { id: "self", dependencies: ["self"] }), /cycle.*self -> self/);
  enqueue(q, { id: "a", dependencies: ["b"] });
  assert.throws(() => enqueue(q, { id: "b", dependencies: ["a"] }), /cycle.*b -> a -> b/);
  enqueue(q, { id: "b", dependencies: ["c"] });
  assert.throws(() => enqueue(q, { id: "c", dependencies: ["a"] }), /cycle.*c -> a -> b -> c/);
  assert.equal(q.entries.size, 2);
  assert.equal(q.seen.has("c"), false);
});

test("rejects invalid complete calls and unknown dependencies or cycles in orderTasks", () => {
  const q = createQueue([{ id: "a" }]);
  assert.throws(() => complete(q, "a"), /not active/);
  dequeue(q);
  complete(q, "a");
  assert.throws(() => complete(q, "a"), /already completed/);
  assert.throws(() => orderTasks([{ id: "a", dependencies: ["missing"] }]), /Unknown dependency/);
  assert.throws(
    () => orderTasks([{ id: "a", dependencies: ["b"] }, { id: "b", dependencies: ["a"] }]),
    /cycle/,
  );
});
