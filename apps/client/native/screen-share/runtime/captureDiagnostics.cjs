'use strict';

// Diagnostic lines the Windows capture host writes to stderr next to OBS's own log (host.cpp): its GPU
// scheduling once the device exists, and its frame counters every two seconds while capturing. Anything
// that is not exactly one of these stays ordinary stderr text.

const GPU_PRIORITIES = Object.freeze(['default', 'normal', 'high', 'realtime']);
const PRIORITY_CLASSES = new Set(['idle', 'below-normal', 'normal', 'above-normal', 'high', 'realtime']);
const GPU_RESULTS = new Set(['not-requested', 'applied', 'refused']);
const HAGS_STATES = new Set(['enabled', 'disabled', 'unsupported', 'unknown']);
const HEALTH_FIELDS = ['obsTotalFrames', 'obsLaggedFrames', 'encoderTotalFrames', 'encoderSkippedFrames',
  'outputPackets', 'outputBytes', 'keyframes'];
const HEALTH_PREFIX = '{"schemaVersion":1,"kind":"screen-capture-health",';
const GPU_PREFIX = '{"schemaVersion":1,"kind":"screen-capture-gpu-scheduling",';

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value, keys) => isRecord(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const counter = (value, maximum) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;

function health(value) {
  if (!exactKeys(value, ['schemaVersion', 'kind', ...HEALTH_FIELDS])) return null;
  for (const name of HEALTH_FIELDS)
    if (!counter(value[name], name.endsWith('Frames') ? 0xffffffff : Number.MAX_SAFE_INTEGER)) return null;
  if (value.obsLaggedFrames > value.obsTotalFrames || value.keyframes > value.outputPackets) return null;
  return Object.freeze(Object.fromEntries(HEALTH_FIELDS.map(name => [name, value[name]])));
}

function gpuScheduling(value) {
  if (!exactKeys(value, ['schemaVersion', 'kind', 'requested', 'result', 'priorityClass', 'threadPriority', 'hags'])) return null;
  if (!GPU_PRIORITIES.includes(value.requested) || !GPU_RESULTS.has(value.result) || !HAGS_STATES.has(value.hags)) return null;
  if ((value.result === 'not-requested') !== (value.requested === 'default')) return null;
  if (value.priorityClass !== null && !PRIORITY_CLASSES.has(value.priorityClass)) return null;
  if (value.threadPriority !== null && !(Number.isInteger(value.threadPriority)
    && value.threadPriority >= -7 && value.threadPriority <= 7)) return null;
  const { requested, result, priorityClass, threadPriority, hags } = value;
  return Object.freeze({ requested, result, priorityClass, threadPriority, hags });
}

/** One stderr line as `{ kind: 'health' | 'gpu-scheduling', value }`, or null when it is not one of them. */
function parseCaptureDiagnostic(line) {
  if (typeof line !== 'string' || line.length > 1024) return null;
  const kind = line.startsWith(HEALTH_PREFIX) ? 'health' : line.startsWith(GPU_PREFIX) ? 'gpu-scheduling' : null;
  if (!kind) return null;
  let parsed;
  try { parsed = JSON.parse(line); } catch { return null; }
  const value = kind === 'health' ? health(parsed) : gpuScheduling(parsed);
  return value ? { kind, value } : null;
}

module.exports = { GPU_PRIORITIES, parseCaptureDiagnostic };
