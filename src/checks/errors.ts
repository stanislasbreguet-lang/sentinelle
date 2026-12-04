import { getSecret } from '../secrets.ts'
import type { CheckContext, CheckResult, Item, Translate } from '../types.ts'

// Production errors kept by the collector (collector/), last 30 days. Only error
// fingerprints never seen before are new. The collector already pushed an instant
// alert for them when Telegram is set up there; this check files them in the issue.

/** One error row from the collector, the fields read. */
export interface ErrorRow {
  fingerprint: string
  type: string
  message?: string | null
  page?: string | null
  count: number
  first_seen: number
  release?: string | null
  stack?: string | null
}

export const applies = (ctx: CheckContext): boolean => Boolean(ctx.project.errors && ctx.config.collector?.url)

const clean = (s: unknown): string => String(s ?? '').replace(/[`\n\r]/g, ' ').slice(0, 300)

export function toItems(rows: ErrorRow[], t: Translate, language: string): Item[] {
  const date = (ms: number) =>
    new Date(ms).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  return rows.map((r) => {
    const frame = String(r.stack ?? '').split('\n').map((l) => l.trim()).find((l) => /\.(m?js|tsx?|php)\b/.test(l))
    return {
      key: `error:${r.fingerprint}`,
      section: 'errors',
      text:
        t('error.item', {
          message: clean(r.message),
          kind: t(`error.kind.${r.type}`),
          page: clean(r.page) || '/',
          count: r.count,
          first: date(r.first_seen),
          release: String(r.release ?? '').slice(0, 7) || '?',
        }) + (frame ? ` — \`${clean(frame)}\`` : ''),
    }
  })
}

export async function check(ctx: CheckContext): Promise<CheckResult> {
  const { url, readSecret } = ctx.config.collector
  const token = getSecret(readSecret)
  if (!token) throw new Error(`collector read token missing (secret "${readSecret}")`)
  const res = await ctx.fetch(`${url.replace(/\/$/, '')}/errors?project=${encodeURIComponent(ctx.project.name)}&days=30`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`collector answered ${res.status}`)
  // Accumulate: an error that drops out of the collector's window must not come back as new.
  return { items: toItems((await res.json()) as ErrorRow[], ctx.t, ctx.config.language), accumulate: true }
}
