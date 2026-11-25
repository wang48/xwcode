#!/usr/bin/env node
// Ensure the Electron binary is present after `npm install`.
//
// Electron 43's npm package no longer downloads the binary from a postinstall
// lifecycle hook (the package ships only JS + install.js). Without this script a
// fresh `npm install` leaves node_modules/electron/dist empty and `npm run dev`
// fails. Honors the standard ELECTRON_MIRROR / electron_config_cache env vars.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ELECTRON_DIR = path.join(ROOT, 'node_modules', 'electron')
const platformPath =
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'
const binary = path.join(ELECTRON_DIR, 'dist', platformPath)

if (!fs.existsSync(ELECTRON_DIR)) {
  console.log('[postinstall] electron package not installed; skipping binary check')
  process.exit(0)
}
if (fs.existsSync(binary)) {
  console.log('[postinstall] Electron binary already present')
  process.exit(0)
}

console.log('[postinstall] Electron binary missing; downloading via node_modules/electron/install.js ...')
console.log('[postinstall] (set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ to use a mirror)')
try {
  execFileSync(process.execPath, [path.join(ELECTRON_DIR, 'install.js')], { stdio: 'inherit' })
} catch (error) {
  console.error(`[postinstall] Electron download failed: ${error.message}`)
  console.error('[postinstall] Run "node node_modules/electron/install.js" manually with a working ELECTRON_MIRROR.')
  process.exit(1)
}
if (!fs.existsSync(binary)) {
  console.error(`[postinstall] Electron binary still missing: ${binary}`)
  process.exit(1)
}
console.log('[postinstall] Electron binary ready')
