/** Both screens carry the same conversation, in the workspace's own colors. */
export function ConnectedDevices() {
  return <svg className="connected-devices" viewBox="0 0 184 106" fill="none" aria-hidden="true"
    stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="16" y="7" width="132" height="82" rx="8" fill="var(--workspace-canvas)"/>
    <rect x="21" y="12" width="122" height="72" rx="4" fill="var(--workspace-input)" stroke="none"/>
    <path d="M4 88h156c0 4-4 7-9 7H13c-5 0-9-3-9-7Z" fill="var(--workspace-selection)"/>
    <path d="M70 88h24" strokeWidth="3.5"/>
    <path d="M58 39a10 10 0 0 1 10-10h28a10 10 0 0 1 10 10v13a10 10 0 0 1-10 10H78L67 70v-8a10 10 0 0 1-9-10Z" fill="var(--text)" stroke="none"/>
    <path d="m76 40-6 5.5 6 5.5m12-11 6 5.5-6 5.5m-4-13-4 15" stroke="var(--text-inverse)" strokeWidth="2.6"/>
    <rect x="139" y="29" width="40" height="73" rx="9" fill="var(--workspace-canvas)" stroke="var(--workspace-canvas)" strokeWidth="8"/>
    <rect x="139" y="29" width="40" height="73" rx="9" fill="var(--workspace-input)"/>
    <path d="M155 35h8m-10 61h12"/>
    <path d="M147 61a5 5 0 0 1 5-5h14a5 5 0 0 1 5 5v7a5 5 0 0 1-5 5h-9l-6 4v-4a5 5 0 0 1-4-5Z" fill="var(--text)" stroke="none"/>
    <path d="m156 62-3 2.5 3 2.5m6-5 3 2.5-3 2.5m-2-6-2 7" stroke="var(--text-inverse)" strokeWidth="1.6"/>
  </svg>
}
