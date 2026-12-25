/**
 * Shared image-model selection resolution for the infinite canvas.
 * Keeps an explicitly remembered choice when valid, otherwise falls back to
 * the configured default model before falling back to the first model of a
 * channel.
 */
import type { ImageModelGroup } from './settings-scope.ts'

export interface ModelPickerValue {
  channelId: string
  model: string
}

/**
 * Resolve a selection against the current groups.
 * @param groups configured channel/model groups
 * @param value remembered or drafted selection
 * @param preferredChannelId configured default channel
 * @param preferredModel configured default model (used when value has no valid model)
 */
export function resolveModelChoice(
  groups: ImageModelGroup[],
  value: Partial<ModelPickerValue> | undefined,
  preferredChannelId?: string,
  preferredModel?: string,
): ModelPickerValue {
  const requestedModel = value?.model?.trim() ?? ''
  const defaultModel = preferredModel?.trim() ?? ''
  const hasRequested = requestedModel !== '' && groups.some(group => group.models.includes(requestedModel))
  const hasDefault = defaultModel !== '' && groups.some(group => group.models.includes(defaultModel))
  const targetModel = hasRequested ? requestedModel : hasDefault ? defaultModel : ''
  const group = groups.find(candidate => candidate.id === value?.channelId && candidate.models.includes(targetModel))
    ?? groups.find(candidate => candidate.id === preferredChannelId && candidate.models.includes(targetModel))
    ?? groups.find(candidate => candidate.models.includes(targetModel))
    ?? groups.find(candidate => candidate.id === value?.channelId)
    ?? groups.find(candidate => candidate.id === preferredChannelId)
    ?? groups[0]
  return {
    channelId: group?.id ?? '',
    model: group?.models.includes(targetModel) === true ? targetModel : group?.models[0] ?? '',
  }
}
