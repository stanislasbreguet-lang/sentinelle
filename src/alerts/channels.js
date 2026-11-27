import { run } from '../exec.js'
import { getSecret } from '../secrets.js'

// Short alerts: desktop notification, Telegram, generic webhook (Slack, Discord, ntfy…).

export function desktop(title, message) {
  if (process.platform === 'darwin') {
    const q = (s) => JSON.stringify(String(s))
    return run('osascript', ['-e', `display notification ${q(message)} with title ${q(title)}`]).code === 0
  }
  if (process.platform === 'linux') return run('notify-send', [title, message]).code === 0
  return false
}

export async function telegram(conf, text, fetchImpl = fetch) {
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
export async function webhook(conf, payload, fetchImpl = fetch) {
  if (!conf.url) return false
  const res = await fetchImpl(conf.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...payload, content: payload.text }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  return Boolean(res?.ok)
}
