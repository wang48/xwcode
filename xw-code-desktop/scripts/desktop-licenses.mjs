import fs from 'node:fs'
import path from 'node:path'

// electron-builder may omit npm license files from app.asar. Collect the actual
// production dependencies for the target platform alongside the runtime.
export function prepareDesktopLicenses(root) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  const texts = []
  for (const [relative, dependency] of Object.entries(lock.packages)) {
    if (!relative || dependency.dev) continue
    const directory = path.join(root, relative)
    if (dependency.optional && !fs.existsSync(directory)) continue
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
    // Koffi's platform-specific binaries are covered by the main package's MIT license.
    if (pkg.name.startsWith('@koromix/koffi-') && pkg.version === lock.packages['node_modules/koffi']?.version) continue
    const notices = fs.readdirSync(directory).filter(name => /^(?:licen[cs]e|copying|notice)(?:$|[._-])/i.test(name)).sort()
    if (!notices.length) throw new Error(`Missing npm license text for ${pkg.name}@${pkg.version}`)
    texts.push([pkg.name + '@' + pkg.version, ...notices.map(name => fs.readFileSync(path.join(directory, name), 'utf8'))].join('\n\n'))
  }
  fs.writeFileSync(path.join(root, 'resources/desktop-dependencies-LICENSES.txt'), texts.join('\n\n') + '\n')
}
