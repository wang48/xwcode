import { StringDecoder } from 'node:string_decoder'

// The pinned Codex and ACP clients share the same stdio lifecycle. Their
// default framers concatenate the whole response after every pipe read and
// retain a slice of the final buffer until another response arrives.
export function withStdioJsonLines(Base, oversizeCode, oversizeMessage) {
  return class extends Base {
    #decoder = new StringDecoder('utf8')
    #partial = ''
    #bytes = 0
    #limit

    constructor(limit, ...args) {
      super(...args)
      this.#limit = limit
    }

    #discardPartial() {
      this.#partial = ''
      this.#bytes = 0
      this.#decoder.end()
    }

    startOnce() {
      if (this.process === undefined) this.#discardPartial()
      return super.startOnce()
    }

    // Release interrupted lines before an exit listener can restart the client.
    notifyUnavailable(code) {
      this.#discardPartial()
      return super.notifyUnavailable(code)
    }

    close() {
      this.#discardPartial()
      return super.close()
    }

    consumeStdout(chunk) {
      let start = 0
      while (start < chunk.length && !this.closed && !this.failureNotified) {
        const newline = chunk.indexOf(0x0a, start)
        const end = newline < 0 ? chunk.length : newline
        this.#bytes += end - start
        if (this.#bytes > this.#limit) {
          this.handleProcessFailure(oversizeCode, new Error(oversizeMessage))
          return
        }
        this.#partial += this.#decoder.write(chunk.subarray(start, end))
        if (newline < 0) return
        const line = this.#partial + this.#decoder.end()
        this.#bytes = 0
        this.#partial = ''
        // Both upstream dispatchers accept any line with toString('utf8').
        if (line.length) this.handleLine(line)
        start = newline + 1
      }
    }
  }
}
