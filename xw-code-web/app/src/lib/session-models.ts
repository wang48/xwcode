/**
 * Pure mapping helpers for the newer `RemoteClient` surface:
 * session creation, model catalog and model selection.
 *
 * Kept separate from `connection.ts` so the mappings can be exercised offline
 * (`scripts/smoke-lib.mjs`) without the browser/WebSocket stack: this module
 * only imports types, which are erased at build time.
 */
import type { HarnessSessionModels } from '@dsh-remote/client-core'
import type { AgentBackend, ModelGroup, ModelOption, ModelSelection, SessionInfo, SessionModels } from './types.js'

/** Default title shown for a freshly created (blank) session. */
export const NEW_SESSION_TITLE = '新会话'

/** DSH returns a string projection or a session/title record with a title field. */
export function harnessTitle(value: unknown): string | undefined {
  const text = typeof value === 'object' && value !== null && 'title' in value ? value.title : value
  return typeof text === 'string' && text.trim().length > 0 ? text.trim() : undefined
}

/**
 * Turn a `HarnessAlphaClient.sessionModels()` result into the UI contract.
 *
 * The Host catalog is normalized defensively: malformed groups/models are
 * skipped, while a malformed *current* selection is a hard error (the picker
 * would otherwise show an inconsistent state).
 */
export function toSessionModels(raw: HarnessSessionModels): SessionModels {
  const current = toModelSelection(raw?.current)
  const groups: ModelGroup[] = []
  for (const group of Array.isArray(raw?.groups) ? raw.groups : []) {
    if (!isRecord(group) || typeof group.id !== 'string' || group.id.length === 0) continue
    const models: ModelOption[] = []
    for (const model of Array.isArray(group.models) ? group.models : []) {
      if (!isRecord(model) || typeof model.id !== 'string' || model.id.length === 0) continue
      const option: ModelOption = {
        id: model.id,
        name: typeof model.name === 'string' && model.name.length > 0 ? model.name : model.id,
        ...(typeof model.description === 'string' ? { description: model.description } : {}),
      }
      const reasoning = reasoningEfforts(model.reasoning)
      if (reasoning !== undefined) option.reasoning = reasoning
      models.push(option)
    }
    groups.push({
      id: group.id,
      name: typeof group.name === 'string' && group.name.length > 0 ? group.name : group.id,
      models,
    })
  }
  return { current, ...(raw.usesDefault ? {usesDefault:true} : {}), routable: raw?.routable === true, groups }
}

/** A DSH projection can override the catalog default, including with a retired route. */
export function withSessionModel(models: SessionModels, current: ModelSelection, backend: AgentBackend): SessionModels {
  const routable = backend === 'harness'
    ? models.groups.some(group => group.id === current.provider && group.models.some(option => option.id === current.model))
    : models.routable
  return { ...models, current, routable, usesDefault: false }
}

/** Normalize the paged Codex App Server `model/list` result for the picker. */
export function toCodexModelOptions(raw: unknown, supportsServiceTier = true): ModelOption[] {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return []
  const seen = new Set<string>()
  const models: ModelOption[] = []
  for (const value of raw.data) {
    if (!isRecord(value) || value.hidden === true) continue
    const id = typeof value.model === 'string' && value.model.length > 0
      ? value.model
      : typeof value.id === 'string' && value.id.length > 0 ? value.id : undefined
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    const model: ModelOption = {
      id,
      name: typeof value.displayName === 'string' && value.displayName.length > 0 ? value.displayName : id,
      ...(typeof value.description === 'string' && value.description.length > 0 ? { description: value.description } : {}),
    }
    if (supportsServiceTier && Array.isArray(value.serviceTiers)) {
      const tiers = value.serviceTiers.flatMap(tier => {
        if (!isRecord(tier) || typeof tier.id !== 'string' || !tier.id.trim()) return []
        return [{ id: tier.id, name: typeof tier.name === 'string' && tier.name.trim() ? tier.name : tier.id,
          ...(typeof tier.description === 'string' && tier.description.trim() ? { description: tier.description } : {}) }]
      })
      if (tiers.length) model.serviceTiers = tiers
    }
    if (Array.isArray(value.supportedReasoningEfforts)) {
      const efforts = value.supportedReasoningEfforts.flatMap(effort => {
        if (!isRecord(effort) || typeof effort.reasoningEffort !== 'string' || effort.reasoningEffort.length === 0) return []
        return [{
          id: effort.reasoningEffort,
          name: effort.reasoningEffort,
          ...(typeof effort.description === 'string' && effort.description.length > 0 ? { description: effort.description } : {}),
        }]
      })
      if (efforts.length > 0) {
        const defaultEffort = efforts.find(effort => effort.id === value.defaultReasoningEffort)?.id
        model.reasoning = defaultEffort === undefined ? { efforts } : { efforts, defaultEffort }
      }
    }
    models.push(model)
  }
  return models
}

/** Validate + normalize a model selection returned by or sent to the Host. */
export function toModelSelection(raw: unknown): ModelSelection {
  if (!isRecord(raw) || typeof raw.provider !== 'string' || raw.provider.length === 0
    || typeof raw.model !== 'string' || raw.model.length === 0) {
    throw new Error('The Host returned an invalid model selection.')
  }
  return {
    provider: raw.provider,
    model: raw.model,
    ...(typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.length > 0
      ? { reasoningEffort: raw.reasoningEffort }
      : {}),
  }
}

/** Build the `SessionInfo` returned by `createSession` (the Host returns only an id). */
export function createdSessionInfo(
  sessionId: string,
  options: { workspaceId?: string; cwd?: string; now?: number } = {},
): SessionInfo {
  return {
    sessionId,
    ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    title: NEW_SESSION_TITLE,
    updatedAt: options.now ?? Date.now(),
    running: false,
    blank: true,
  }
}

function reasoningEfforts(value: unknown): ModelOption['reasoning'] {
  if (!isRecord(value) || !Array.isArray(value.efforts)) return undefined
  const efforts = value.efforts.flatMap(effort => {
    if (!isRecord(effort) || typeof effort.id !== 'string' || effort.id.length === 0) return []
    return [{
      id: effort.id,
      name: typeof effort.name === 'string' && effort.name.length > 0 ? effort.name : effort.id,
      ...(typeof effort.description === 'string' ? { description: effort.description } : {}),
    }]
  })
  if (!efforts.length) return undefined
  const defaultEffort = efforts.find(effort => effort.id === value.defaultEffort)?.id
  return defaultEffort === undefined ? { efforts } : { efforts, defaultEffort }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
