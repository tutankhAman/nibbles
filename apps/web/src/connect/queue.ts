export function serial<T, R>(
  fn: (value: T) => Promise<R>,
): (value: T) => Promise<R> {
  let tail = Promise.resolve();

  return (value: T) => {
    const result = tail.then(() => fn(value));
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
