import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const {sharedZodPlugin} = await import(new URL('../scripts/shared-zod-plugin.mjs', import.meta.url).href)

test('standalone build shares identical Zod releases without changing subpath or import conditions', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'xw-shared-zod-'))
  t.after(() => rm(temp, {recursive:true, force:true}))
  const root = join(temp, 'host')
  for (const project of ['host', 'web', 'other', 'fallback']) {
    const directory = join(temp, project)
    await mkdir(directory)
    await writeFile(join(directory, 'use.js'), [
      "import main from 'zod'",
      "import v4 from 'zod/v4'",
      "export default [main, v4, require('zod'), require('zod/v4')]",
    ].join('\n'))
    if (project === 'fallback') continue
    const pkg = join(directory, 'node_modules', 'zod')
    await mkdir(pkg, {recursive:true})
    await writeFile(join(pkg, 'package.json'), JSON.stringify({
      name:'zod', version:project === 'other' ? '4.6.6' : '4.6.7',
      exports:{
        './package.json':'./package.json',
        '.':{import:'./root.mjs', require:'./root.cjs'},
        './v4':{import:'./alternate.mjs', require:'./alternate.cjs'},
      },
    }))
    for (const file of ['root', 'alternate']) {
      await writeFile(join(pkg, file + '.mjs'), `export default '${project}/${file}/import'`)
      await writeFile(join(pkg, file + '.cjs'), `module.exports = '${project}/${file}/require'`)
    }
  }
  const outfile = join(temp, 'bundle.cjs')
  const result = await build({
    absWorkingDir:root, nodePaths:[join(root, 'node_modules')],
    stdin:{resolveDir:root, contents:[
      "export {default as host} from './use.js'",
      "export {default as web} from '../web/use.js'",
      "export {default as other} from '../other/use.js'",
      "export {default as fallback} from '../fallback/use.js'",
    ].join('\n')},
    platform:'node', format:'cjs', bundle:true, outfile, metafile:true, plugins:[sharedZodPlugin],
  })
  const values = (await import(pathToFileURL(outfile).href)).default
  const expected = (project:string) => ['root/import', 'alternate/import', 'root/require', 'alternate/require']
    .map(entry => project + '/' + entry)
  for (const name of ['host', 'web', 'fallback']) assert.deepEqual(values[name], expected('host'))
  assert.deepEqual(values.other, expected('other'))
  assert.equal(Object.keys(result.metafile.inputs).filter(file => file.includes('node_modules/zod/')).length, 8)
})
