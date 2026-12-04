import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'

// The shell uses the first RT_GROUP_ICON resource (index 0), independently of
// Electron's BrowserWindow icon. Exercise the artifact Explorer actually reads.
export function checkWindowsExecutableIcon(executable, iconFile) {
  const expected = Data.IconFile.from(readFileSync(iconFile)).icons
  const exe = NtExecutable.from(readFileSync(executable), { ignoreCert: true })
  const { entries } = NtExecutableResource.from(exe)
  const [group] = Resource.IconGroupEntry.fromEntries(entries)
  assert.ok(group, 'executable has no Windows icon group')
  // Explorer draws a 24-DIP taskbar icon at 100%, 125%, 150%, 175% and 200%.
  const sizes = group.icons.map(item => item.width || 256)
  for (const size of [24, 30, 36, 42, 48]) {
    assert.ok(sizes.includes(size), 'missing native taskbar icon at ' + size + 'px')
  }
  assert.equal(group.icons.length, expected.length, 'number of icon sizes')
  for (const icon of expected) {
    const actual = group.icons.find(item => (item.width || 256) === (icon.width || 256))
    assert.ok(actual, 'missing icon size ' + (icon.width || 256))
    const pixels = entries.find(entry => entry.type === 3 && entry.lang === group.lang && entry.id === actual.iconID)
    const bytes = icon.data.isRaw() ? icon.data.bin : icon.data.generate()
    assert.ok(pixels && Buffer.from(pixels.bin).equals(Buffer.from(bytes)), 'different artwork at size ' + (icon.width || 256))
  }
  return expected.map(icon => icon.width || 256)
}
