const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const { PNG } = require('pngjs')

test('Windows taskbar sizes have transparent corners and no partially transparent rim', async () => {
  const { Data } = await import('resedit')
  const { icons } = Data.IconFile.from(readFileSync(join(__dirname, '../assets/icon.ico')))
  for (const size of [16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64]) {
    const icon = icons.find(item => item.width === size)
    assert.ok(icon, 'missing ' + size + 'px icon')
    const { data, width, height } = PNG.sync.read(Buffer.from(icon.data.bin))
    assert.equal(width, size)
    assert.equal(height, size)
    for (const corner of [0, size - 1, size * (size - 1), size * size - 1]) {
      assert.equal(data[4 * corner + 3], 0, 'opaque corner at ' + size + 'px')
    }
    let smoothMark = false
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]
      assert.ok(alpha === 0 || alpha === 255, 'partial alpha at ' + size + 'px')
      if (alpha === 255 && data[i] > 32 && data[i] < 240) smoothMark = true
    }
    assert.ok(smoothMark, 'missing antialiasing on the mark at ' + size + 'px')
  }
})
