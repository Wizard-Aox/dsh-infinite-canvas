/**
 * Regression tests for the infinite canvas default-model resolver.
 * Covers the bug where channels listed gpt-image-2 first and the canvas kept
 * selecting it even though settings stored another defaultModel.
 */
import assert from 'node:assert/strict'
import { resolveModelChoice } from '../src/client/model-choice.ts'
import type { ImageModelGroup } from '../src/client/settings-scope.ts'

const groups: ImageModelGroup[] = [
  { id: 'preferred', name: '特惠渠道', models: ['gpt-image-2', 'gpt-image-2.5', 'gpt-image-2.6-sunburst'] },
  { id: 'other', name: '其他渠道', models: ['gpt-image-2', 'gpt-image-2.6-flare'] },
]

// 1. No remembered selection: configured defaultModel wins over first model.
assert.deepEqual(
  resolveModelChoice(groups, undefined, 'preferred', 'gpt-image-2.6-sunburst'),
  { channelId: 'preferred', model: 'gpt-image-2.6-sunburst' },
)
// 2. Empty draft (new config node fallback) also uses configured defaultModel.
assert.deepEqual(
  resolveModelChoice(groups, { channelId: '', model: '' }, 'preferred', 'gpt-image-2.6-sunburst'),
  { channelId: 'preferred', model: 'gpt-image-2.6-sunburst' },
)
// 3. Explicit valid remembered model stays honored.
assert.deepEqual(
  resolveModelChoice(groups, { channelId: 'preferred', model: 'gpt-image-2.5' }, 'preferred', 'gpt-image-2.6-sunburst'),
  { channelId: 'preferred', model: 'gpt-image-2.5' },
)
// 4. Stale remembered config-node model (e.g. after config edits) falls back to defaultModel.
assert.deepEqual(
  resolveModelChoice(groups, { channelId: 'preferred', model: 'removed-model' }, 'preferred', 'gpt-image-2.6-sunburst'),
  { channelId: 'preferred', model: 'gpt-image-2.6-sunburst' },
)
// 5. defaultModel belonging to another channel selects that owning channel.
assert.deepEqual(
  resolveModelChoice(groups, undefined, 'preferred', 'gpt-image-2.6-flare'),
  { channelId: 'other', model: 'gpt-image-2.6-flare' },
)
// 6. Without a configured (or valid) defaultModel the first model remains the legacy fallback.
assert.deepEqual(
  resolveModelChoice(groups, undefined, 'preferred'),
  { channelId: 'preferred', model: 'gpt-image-2' },
)
assert.deepEqual(
  resolveModelChoice(groups, undefined, 'preferred', 'missing-model'),
  { channelId: 'preferred', model: 'gpt-image-2' },
)
// 7. Empty channel list never throws.
assert.deepEqual(resolveModelChoice([], undefined, undefined, 'gpt-image-2.6-sunburst'), { channelId: '', model: '' })

console.log('model-choice.test.ts: all default-model regression tests passed')
