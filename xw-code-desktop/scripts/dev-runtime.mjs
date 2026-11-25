import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)

export async function devRuntime() {
  const installed = require('electron')
  if (process.platform !== 'win32') return installed

  const filename = 'XW Code Dev.exe'
  const icon = await readFile(new URL('../assets/icon.ico', import.meta.url))
  const iconHash = createHash('sha256').update(icon).digest('hex').slice(0, 16)
  const version = require('electron/package.json').version
  // Keep the dev executable out of low-integrity checkouts. Including the icon in
  // its cache key also gives Explorer a fresh executable path after a brand change.
  const cache = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'XW Code', 'dev-runtime')
  const directory = path.join(cache, [version, process.arch, iconHash].join('-'))
  const executable = path.join(directory, filename)
  if (existsSync(executable)) return executable

  await mkdir(cache, { recursive: true })
  const temporary = await mkdtemp(path.join(cache, 'prepare-'))
  try {
    const { Data, NtExecutable, NtExecutableResource, Resource } = await import('resedit')
    const exe = NtExecutable.from(await readFile(installed), { ignoreCert: true })
    const resources = NtExecutableResource.from(exe)
    const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
    if (!groups.length) throw new Error('Electron executable has no icon resource')
    const icons = Data.IconFile.from(icon).icons.map(entry => entry.data)
    for (const group of groups) {
      Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons)
    }
    resources.outputResource(exe)
    await cp(path.dirname(installed), temporary, { recursive: true, filter: file => file !== installed })
    await writeFile(path.join(temporary, filename), Buffer.from(exe.generate()))
    try {
      await rename(temporary, directory)
    } catch (error) {
      if (!existsSync(executable)) throw error
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
  return executable
}
