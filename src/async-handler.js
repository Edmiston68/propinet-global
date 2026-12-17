let active = 0;
const waiters = new Set();

const track = operation => {
  active += 1;
  let result;
  try {
    result = operation();
  } catch (error) {
    result = Promise.reject(error);
  }
  return Promise.resolve(result).finally(() => {
    active -= 1;
    if (active === 0) {
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
  });
};

const asyncHandler = handler => (req, res, next) => {
  return track(() => {
    try {
      return Promise.resolve(handler(req, res, next)).catch(next);
    } catch (error) {
      return next(error);
    }
  });
};

asyncHandler.track = track;
asyncHandler.waitForIdle = () => active === 0
  ? Promise.resolve()
  : new Promise(resolve => waiters.add(resolve));

module.exports = asyncHandler;
