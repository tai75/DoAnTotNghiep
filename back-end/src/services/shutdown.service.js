function createShutdown({ stopIngress, drain, disconnect, exit, logger = console, budgetMs = 55_000 }) {
  let completion;
  let timer;
  let timedOut = false;

  return function shutdown(signal) {
    if (completion) return completion;
    logger.info({ component: 'server-shutdown', signal });
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('SHUTDOWN_DEADLINE'));
      }, budgetMs);
    });
    const graceful = async () => {
      // Fail closed. A rejected drain does not prove that all DB users have stopped.
      await Promise.all([Promise.resolve().then(stopIngress), Promise.resolve().then(drain)]);
      if (!timedOut) await disconnect();
    };
    completion = Promise.race([deadline, Promise.resolve().then(graceful)]).then(() => {
      clearTimeout(timer);
      exit(0);
    }, () => {
      clearTimeout(timer);
      logger.error({ component: 'server-shutdown', code: 'SHUTDOWN_INCOMPLETE' });
      exit(1);
    });
    return completion;
  };
}

module.exports = { createShutdown };
