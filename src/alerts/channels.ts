import { run } from '../exec.ts'
import { getSecret } from '../secrets.ts'
import type { TelegramSettings, WebhookSettings } from '../types.ts'

// Short alerts: desktop notification, Telegram, generic webhook (Slack, Discord, ntfy…).

export function desktop(title: string, message: string): boolean {
  if (process.platform === 'darwin') {
    const q = (s: string) => JSON.stringify(String(s))
    return run('osascript', ['-e', `display notification ${q(message)} with title ${q(title)}`]).code === 0
  }
  if (process.platform === 'linux') return run('notify-send', [title, message]).code === 0
  return false
}

export async function telegram(conf: Pick<TelegramSettings, 'tokenSecret' | 'chatSecret'>, text: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const token = getSecret(conf.tokenSecret)
  const chat = getSecret(conf.chatSecret)
  if (!token || !chat) return false
  const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, link_preview_options: { is_disabled: true } }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  return Boolean(res?.ok)
}

/** POSTs { text, project, items, url }. Slack and Discord read `text` / `content`. */
export interface WebhookPayload {
  text: string
  [field: string]: unknown
}

export async function webhook(conf: Pick<WebhookSettings, 'url'>, payload: WebhookPayload, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!conf.url) return false
  const res = await fetchImpl(conf.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...payload, content: payload.text }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  return Boolean(res?.ok)
}
