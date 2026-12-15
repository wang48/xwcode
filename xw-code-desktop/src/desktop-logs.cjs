const fs = require('node:fs/promises')
const path = require('node:path')

// Packaged apps may inherit dead handles from an older installer. Never even
// open those streams. In development a terminal can also disappear mid-write.
function diagnosticOutput(disabled, source = process, channel = 'stdout') {
  if (disabled) return () => {}
  let stream
  try {
    stream = source[channel]
    stream.on('error', () => { stream = null })
  } catch {
    return () => {}
  }
  return line => {
    try {
      if (stream?.writable && !stream.writableNeedDrain) stream.write(line + '\n')
    } catch {
      stream = null
    }
  }
}

// One writer per name, including across child restarts. Batch asynchronous
// writes and bound both pending memory and disk use if a child floods stdout.
function createLog(directory, name, limit = 2 * 1024 * 1024) {
  const file = path.join(directory, name + '.log')
  const previous = path.join(directory, name + '.1.log')
  const append = data => fs.appendFile(file, data, { mode: 0o600 })
  let size = 0
  let pending = []
  let bytes = 0
  let closed = false
  let flushing

  async function rotate() {
    await fs.rename(file, previous)
    size = 0
  }
  async function open() {
    await fs.mkdir(directory, { recursive: true })
    await append('')
    size = (await fs.stat(file)).size
    if (size > limit) {
      await rotate()
      await append('')
    }
  }
  async function flush() {
    while (pending.length) {
      const batch = Buffer.concat(pending, bytes)
      pending = []
      bytes = 0
      if (size + batch.length > limit) await rotate()
      await append(batch)
      size += batch.length
    }
  }
  function failed() {
    // Disk full, inaccessible directory or failed rotation. Logging must
    // never reach the exception handler (which itself writes to this log).
    closed = true
    pending = []
    bytes = 0
  }
  function schedule(ready = Promise.resolve()) {
    flushing = ready.then(flush).catch(failed).finally(() => {
      flushing = null
      if (pending.length) schedule()
    })
  }
  schedule(open())

  return {
    write(chunk) {
      if (closed || pending.length >= 2048 || bytes >= limit) return
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (!data.length || (bytes && bytes + data.length > limit)) return
      const part = data.length > limit ? Buffer.from(data.subarray(-limit)) : data
      pending.push(part)
      bytes += part.length
      if (!flushing) schedule()
    },
    async end() {
      closed = true
      while (flushing) await flushing
    },
  }
}

module.exports = { createLog, diagnosticOutput }
