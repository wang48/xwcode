import type { AgentBackend } from '../lib/types.js'

export interface HostPreferences {
  alias: string
  sources: AgentBackend[]
}

export const defaultHostPreferences: HostPreferences = { alias: '', sources: ['harness', 'codex', 'claude'] }

export function withNativeSource(preference: HostPreferences): HostPreferences {
  return preference.sources.includes('harness')
    ? preference
    : { ...preference, sources: ['harness', ...preference.sources] }
}

export function readHostPreferences(key: string): Record<string, HostPreferences> {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || '{}')
    return Object.fromEntries(Object.entries(stored).flatMap(([id, value]) => {
      const preference = value as Partial<HostPreferences> | null
      if (typeof preference?.alias !== 'string' || !Array.isArray(preference.sources)) return []
      return [[id, withNativeSource({ alias: preference.alias, sources: preference.sources })]]
    }))
  } catch {
    return {}
  }
}
