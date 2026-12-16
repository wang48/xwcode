// Run all changes to the embedded services in order. A stop supersedes every
// older start, including a restart still draining the previous child processes.
function createServiceQueue() {
  let tail = Promise.resolve()
  let generation = new AbortController()
  let count = 0

  function enqueue(operation) {
    count++
    const result = tail.then(operation).finally(() => { count-- })
    tail = result.catch(() => {})
    return result
  }

  function run(operation) {
    const { signal } = generation
    return enqueue(() => {
      signal.throwIfAborted()
      return operation(signal)
    })
  }

  function stop(operation) {
    generation.abort(new Error('本机服务已请求停止，已取消启动。'))
    generation = new AbortController()
    return enqueue(operation)
  }

  return { run, stop, get busy() { return count > 0 } }
}

// Host detection may take a minute. Stopping the services will dispose of its
// child process, so don't block the queued stop on that same child becoming ready.
async function waitForHost(attempt, signal) {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers()
  const cancel = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  try { return await Promise.race([attempt, cancelled.promise]) }
  finally { signal.removeEventListener('abort', cancel) }
}

module.exports = { createServiceQueue, waitForHost }
