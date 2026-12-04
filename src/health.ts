import type { Failures } from './state.ts'
import type { Item, Translate } from './types.ts'

// Checks that keep failing: a scheduled run only writes to its log, which nobody reads.
// A check failing for more than FAILING_HOURS becomes an item, so it reaches the usual channels
// once, and again only if it recovers and then fails again.

export const FAILING_HOURS = 48

/**
 * Updates { name: first failure time } after a run: `ran` are the checks attempted, `failed` those
 * that failed, `scope` the checks this kind of pass decides on: one of them that did not run
 * (disabled, no longer applies) is forgotten.
 */
export function trackFailures(previous: Failures, { ran, failed, scope = [] }: { ran: string[]; failed: string[]; scope?: string[] }, now: number): Failures {
  const out = { ...previous }
  for (const name of scope) if (!ran.includes(name)) delete out[name]
  for (const name of ran) {
    if (failed.includes(name)) out[name] ??= now
    else delete out[name]
  }
  return out
}

export function failureItems(failures: Failures, now: number, t: Translate): Item[] {
  return Object.entries(failures)
    .filter(([, since]) => now - since > FAILING_HOURS * 3600e3)
    .map(([check, since]) => ({
      key: `failing:${check}`,
      section: 'misc' as const,
      text: t('health.failing', { check, since: new Date(since).toISOString().slice(0, 10) }),
    }))
}
