/** Media: outbound dispatch by extension, inbound download to the media dir. */
import { randomUUID } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { MEDIA_ROOT, safeName } from './util.js'

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])
const VIDEO = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm'])
const VOICE = new Set(['.mp3', '.wav', '.ogg', '.aac', '.silk', '.amr'])

/** Send one local file through the SDK's image/video/voice/file channel. */
export async function sendMediaFile(bot, target, filePath, fileName = basename(filePath)) {
  let info
  try { info = await stat(filePath) } catch { return { outcome: 'missing' } }
  if (!info.isFile()) return { outcome: 'missing' }
  const source = { localPath: filePath }
  const ext = extname(filePath).toLowerCase()
  try {
    const result = IMAGE.has(ext) || ext === '.gif'
      ? await bot.sendImage(target, source)
      : VIDEO.has(ext)
        ? await bot.sendVideo(target, source)
        : VOICE.has(ext)
          ? await bot.sendVoice(target, source)
          : await bot.sendFile(target, source, { fileName })
    return {
      outcome: 'sent',
      size: info.size,
      fileUuid: result?.upload?.file_uuid,
      messageId: result?.message?.id,
    }
  } catch (error) {
    return { outcome: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

/** Read at most `maxBytes` from a Fetch response, cancelling early on overflow. */
async function readBounded(response, maxBytes) {
  if (!response.body) {
    const data = Buffer.from(await response.arrayBuffer())
    if (data.byteLength > maxBytes) throw new Error(`attachment exceeds ${maxBytes} bytes`)
    return data
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`attachment exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks, total)
  } finally {
    try { reader.releaseLock() } catch {}
  }
}

/** Download one inbound attachment into the media dir (bounded by maxBytes). */
export async function downloadAttachment(url, name, maxBytes, signal) {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`download failed: HTTP ${response.status}`)
  }
  const length = Number(response.headers.get('content-length') || 0)
  if (length > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`attachment exceeds ${maxBytes} bytes`)
  }
  const data = await readBounded(response, maxBytes)
  await mkdir(MEDIA_ROOT, { recursive: true })
  const cleanName = safeName(name)
  const filePath = join(MEDIA_ROOT, `${Date.now()}-${randomUUID().slice(0, 8)}-${cleanName}`)
  await writeFile(filePath, data)
  return { data, filePath, name: cleanName }
}
