import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Build with the same architectures as Electron before the outer app is signed.
export async function afterPack({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'darwin') return
  const contents = path.join(appOutDir, 'XW Code.app', 'Contents')
  const archs = execFileSync('/usr/bin/lipo', ['-archs', path.join(contents, 'MacOS', 'XW Code')], { encoding: 'utf8' }).trim().split(/\s+/)
  const folder = path.join(contents, 'Helpers')
  mkdirSync(folder, { recursive: true })
  const binary = path.join(folder, 'XW Code Update')
  const source = fileURLToPath(new URL('./macos-update-helper.m', import.meta.url))
  execFileSync('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-Os', '-mmacosx-version-min=12.0',
    ...archs.flatMap(arch => ['-arch', arch]), '-framework', 'AppKit', source, '-o', binary], { stdio: 'inherit' })
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', binary], { stdio: 'inherit' })
}
