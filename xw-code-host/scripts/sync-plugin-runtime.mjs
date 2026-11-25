/**
 * Copy the MIT host-side runtime from an installed `ds-harness-remote` package
 * into `vendor/ds-harness-remote/dist`.
 *
 * Fetch the pinned npm release and verify its SHA256 before extraction.
 *
 * The runtime is vendored verbatim with its MIT LICENSE; see vendor/README.md.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const target = join(root, 'vendor', 'ds-harness-remote')
const VERSION = '0.6.4'
const SHA256 = '6055a0e45096062524b44a2c36f9bd8238f15eea724d234ceb4a666bbb21cb39'

function packFromNpm() {
  const temp = join(root, '.tmp-pack')
  mkdirSync(temp, { recursive: true })
  console.log(`[sync-plugin-runtime] fetching ds-harness-remote@${VERSION} from npm…`)
  const output = execFileSync('npm', ['pack', `ds-harness-remote@${VERSION}`, '--pack-destination', temp], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32',
  }).trim().split(/\r?\n/).pop()
  const tarball = join(temp, output)
  const hash = createHash('sha256').update(readFileSync(tarball)).digest('hex')
  if (hash !== SHA256) throw new Error('Upstream package checksum mismatch')
  execFileSync('tar', ['-xzf', tarball, '-C', temp], { stdio: 'inherit', shell: process.platform === 'win32' })
  return join(temp, 'package')
}

const source = packFromNpm()
if (!existsSync(join(source, 'dist', 'service.js'))) {
  console.error(`[sync-plugin-runtime] source does not contain dist/service.js: ${source}`)
  process.exit(1)
}

mkdirSync(target, { recursive: true })
cpSync(join(source, 'dist'), join(target, 'dist'), { recursive: true, force: true })
cpSync(join(source, 'LICENSE'), join(target, 'LICENSE'), { force: true })
writeFileSync(join(target, 'package.json'), JSON.stringify({
  name: 'ds-harness-remote-vendored',
  version: JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version,
  license: 'MIT',
  type: 'module',
  note: 'Vendored verbatim from the MIT ds-harness-remote package; see LICENSE and ../README.md.',
}, null, 2) + '\n')
console.log(`[sync-plugin-runtime] vendored from ${source}`)
