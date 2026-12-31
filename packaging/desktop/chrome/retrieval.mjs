export function createRetrievalControl(ops) {
  let queue = Promise.resolve();
  return async (action) => {
    const run = queue
      .then(async () => {
        if (action !== 'read' && action !== 'pause' && action !== 'resume') {
          throw new Error();
        }
        const current = await ops.read();
        if (typeof current !== 'boolean') throw new Error();
        if (action === 'read') return current;
        const target = action === 'resume';
        if (current !== target) await ops.write(target);
        const verified = await ops.read();
        if (verified !== target) throw new Error();
        await ops.apply(verified);
        return verified;
      })
      .catch(() => {
        throw new Error('Retrieval unavailable');
      });
    queue = run.catch(() => {});
    return run;
  };
}
