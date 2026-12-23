// Only IdentityStore and ServerCredentialStore import this facade in the Host
// bundle. Keep their atomic writes, permissions and refresh locks intact.
export * from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { basename, dirname, resolve } from 'node:path'

let vault
export function unlockDesktopStore(directory, secret) {
  const key = Buffer.from(secret, 'base64')
  if (key.length !== 32 || vault) throw new Error('Invalid desktop Host vault')
  vault = { directory: resolve(directory), key }
}

function secretName(path) {
  if (!vault || resolve(dirname(path)) !== vault.directory) return
  return /^(device\.key|server-credentials\.json)(?:\..*\.tmp)?$/.exec(basename(path))?.[1]
}

export async function writeFile(path, value, options) {
  const name = secretName(path)
  if (!name) return fs.writeFile(path, value, options)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', vault.key, iv)
  cipher.setAAD(Buffer.from(name))
  const encoded = Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()])
  await fs.writeFile(path, 'xw1:' + encoded.toString('base64'), options)
}

export async function readFile(path, options) {
  const name = secretName(path)
  if (!name) return fs.readFile(path, options)
  const value = await fs.readFile(path, 'utf8')
  if (!value.startsWith('xw1:')) throw new Error('Expected a protected desktop Host file')
  const bytes = Buffer.from(value.slice(4), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', vault.key, bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(name))
  decipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8')
}

// A child receives its own scoped vault key only, never via environment or argv.
export function desktopBootstrap() {
  if (!process.send) throw new Error('Desktop IPC is required')
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Desktop did not unlock this Host')), 15000)
    function finish(error, request) {
      clearTimeout(timeout)
      process.off('message', receive)
      if (error) reject(error)
      else resolve(request)
    }
    function receive(data) {
      if (data?.type === 'xw-host-unlock') finish(null, data)
    }
    process.on('message', receive)
    process.send({ type: 'xw-host-locked' })
  })
}
