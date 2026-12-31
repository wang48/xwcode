// Use the physical filesystem. Even a stat inside app.asar via Electron's
// patched fs can pin the original archive until the main process exits.
const raw = process.versions.electron ? require('original-fs') : require('node:fs')
const fs = raw.promises
const path = require('node:path')
const { createHash } = require('node:crypto')

async function batches(items, action) {
  for (let index = 0; index < items.length; index += 16) {
    const results = await Promise.allSettled(items.slice(index, index + 16).map(action))
    const failed = results.find(item => item.status === 'rejected')
    if (failed) throw failed.reason
  }
}

// Record nested files too: an updater may replace only a DLL or native addon.
// Refuse junctions and symlinks rather than following them outside a payload.
async function inventory(source, include) {
  const digest = createHash('sha256').update(source)
  const files = [], directories = []
  async function visit(dir) {
    const entries = (await fs.readdir(path.join(source, dir))).sort()
      .filter(name => include(dir, name))
    const children = []
    const rows = entries.map(name => ({ file: path.join(dir, name) }))
    await batches(rows, async row => { row.stat = await fs.lstat(path.join(source, row.file), { bigint: true }) })
    for (const { file, stat } of rows) {
      if (stat.isSymbolicLink()) throw new Error('Unsupported runtime link')
      digest.update([file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('|') + '\n')
      if (stat.isFile()) files.push(file)
      else if (stat.isDirectory()) {
        directories.push(file)
        children.push(file)
      } else throw new Error('Unexpected runtime file type')
    }
    for (const child of children) await visit(child)
  }
  await visit('')
  return { files, directories, key: digest.digest('hex') }
}

function harnessFile(dir, name) {
  if (!dir) return /^(?:DeepSeek Harness\.exe|locales|resources|.+\.(?:dll|pak|bin|dat|json))$/i.test(name)
  if (dir === 'resources') return ['app.asar', 'app.asar.unpacked', 'runtime'].includes(name)
  return true
}

function codexFile(dir, name) {
  return Boolean(dir) || /^(?:codex(?:-.*)?\.exe|rg\.exe|.+\.dll|codex-(?:resources|path|package\.json))$/i.test(name)
}

// The desktop holds the single-instance lock for this profile. Only reuse
// copies created during this run. Never execute a previous session's files.
function createAgentRuntimes(profile, platform = process.platform) {
  const root = path.join(profile, 'agent-runtimes')
  const copies = new Map()
  const preparing = new Set()
  let ready, closing
  const closed = () => new Error('Agent runtimes are closed')
  async function prepare() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await fs.lstat(root)).isDirectory()) throw new Error('Unexpected runtime directory')
    for (const name of await fs.readdir(root)) {
      if (/^(dsh|codex)-[A-Za-z0-9]{6}$/.test(name)) {
        await fs.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  function snapshot(...args) {
    if (closing) return Promise.reject(closed())
    const pending = prepareSnapshot(...args)
    preparing.add(pending)
    pending.then(() => preparing.delete(pending), () => preparing.delete(pending))
    return pending
  }

  async function prepareSnapshot(kind, source, include, required, rename) {
    const { files, directories, key } = await inventory(source, include)
    if (closing) throw closed()
    if (copies.has(key)) return copies.get(key)
    // Register the copy before any further I/O lets a concurrent caller pass.
    const pending = (async () => {
      for (const file of required) await fs.access(path.join(source, file))
      await (ready ??= prepare().catch(error => { ready = undefined; throw error }))
      const dir = await fs.mkdtemp(path.join(root, kind + '-'))
      try {
        for (const subdir of directories) await fs.mkdir(path.join(dir, subdir))
        await batches(files, file => fs.copyFile(path.join(source, file), path.join(dir, rename?.(file) ?? file),
          raw.constants.COPYFILE_FICLONE | raw.constants.COPYFILE_EXCL))
        if ((await inventory(source, include)).key !== key) throw new Error('Agent installation changed during startup')
        if (closing) throw closed()
        return dir
      } catch (error) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
        throw error
      }
    })()
    copies.set(key, pending)
    try { return await pending } catch (error) { copies.delete(key); throw error }
  }

  async function harness(runtime) {
    if (platform !== 'win32' || runtime.executable === process.execPath) return runtime
    const source = path.dirname(runtime.executable)
    const archive = path.join('resources', 'app.asar')
    const entry = path.relative(source, runtime.cli)
    if (!entry.startsWith(archive + path.sep)) throw new Error('Unexpected Harness CLI location')
    // Harness validates its own Electron/V8 build. Retain that build and
    // layout, with a distinct image name for updaters that search by name.
    const image = 'XW-DSH-Host.exe'
    const dir = await snapshot('dsh', source, harnessFile, [path.basename(runtime.executable), archive],
      file => /^DeepSeek Harness\.exe$/i.test(file) ? image : file)
    return { executable: path.join(dir, image), cli: path.join(dir, entry) }
  }

  async function codex(binary) {
    if (platform !== 'win32' || !path.isAbsolute(binary)) return binary
    // Never mirror an arbitrary PATH directory or an independent CLI.
    const file = binary.replaceAll('\\', '/')
    if (!/\/WindowsApps\/OpenAI\.Codex_[\d.]+_(?:x64|arm64|x86|neutral)__2p2nqsd0c76g0\/app\/resources\/codex\.exe$/i.test(file) &&
        !/\/OpenAI\/Codex\/bin\/[^/]+\/codex\.exe$/i.test(file)) return binary
    const dir = await snapshot('codex', path.dirname(binary), codexFile, ['codex.exe'])
    return path.join(dir, 'codex.exe')
  }

  function close() {
    return closing ??= (async () => {
      // Discovery may still be running before a copy enters the cache.
      await Promise.allSettled([...preparing])
      for (const pending of copies.values()) {
        const dir = await pending.catch(() => undefined)
        if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      }
      copies.clear()
    })()
  }

  return { harness, codex, close }
}

module.exports = { createAgentRuntimes }
