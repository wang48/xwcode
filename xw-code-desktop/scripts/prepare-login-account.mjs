import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function prepareLoginAccount(relayDist) {
  const file = join(relayDist, 'server.js')
  let source = readFileSync(file, 'utf8')
  for (const [before, after] of [
    ['const profile = () => ({ account: store.account, profile: { displayName: store.account }',
      'const loginAccount = process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT ?? store.account;\n    const profile = () => ({ account: loginAccount, profile: { displayName: loginAccount }'],
    ['equal(credentials.email.trim(), store.account)', 'equal(credentials.email.trim(), loginAccount)'],
  ]) {
    if (source.includes(after)) continue
    if (source.split(before).length !== 2) throw new Error('Relay account login changed. Review the desktop login account adapter.')
    source = source.replace(before, after)
  }
  writeFileSync(file, source)
}
