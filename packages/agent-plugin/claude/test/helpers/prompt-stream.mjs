/** 試験側から push / close できる継続入力。close すると反復が終わる。 */
export function promptStream() {
  const queue = [];
  const waiters = [];
  let closed = false;

  const wake = () => {
    const pending = waiters.splice(0);
    for (const w of pending) w();
  };

  return {
    push(item) {
      if (closed) throw new Error("prompt stream is closed");
      queue.push(item);
      wake();
    },
    close() {
      if (closed) return;
      closed = true;
      wake();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift();
          continue;
        }
        if (closed) return;
        await new Promise((resolve) => {
          waiters.push(resolve);
        });
      }
    },
  };
}
