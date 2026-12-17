import 'server-only'

/**
 * The one OpenAI call of the picture-wall pipeline: replace the background of a square portrait.
 * The key is passed in by the caller and never logged; error text is scrubbed of anything key-shaped.
 */
import type { WallEditRequest } from './pipeline'

export const WALL_EDIT_ENDPOINT = 'https://api.openai.com/v1/images/edits'
const WALL_EDIT_MODEL = 'gpt-image-2.6-sunburst'
const WALL_EDIT_PROMPT =
  'Replace only the background with a plain flat off-white wall, colour about RGB 229 233 216, ' +
  'soft even light, no cast shadow, nothing else on the wall. Keep the person exactly as they are: ' +
  'identical face, hair including loose strands, clothing, pose, position, scale and framing. ' +
  'Do not retouch or relight the person.'

/** The account is out of budget: stop calling until someone looks at it. */
export class OpenAiSpendLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpenAiSpendLimitError'
  }
}

export class OpenAiError extends Error {
  constructor(
    message: string,
    public status: number | null,
  ) {
    super(message)
    this.name = 'OpenAiError'
  }
}

type Usage = {
  output_tokens?: number
  input_tokens_details?: { image_tokens?: number; text_tokens?: number }
}

/** Price in USD for one edit, from the response's own token counts. */
export function editCostUsd(usage: Usage | undefined): number {
  if (!usage) return 0
  const image = usage.input_tokens_details?.image_tokens ?? 0
  const text = usage.input_tokens_details?.text_tokens ?? 0
  return (image * 8 + text * 5 + (usage.output_tokens ?? 0) * 30) / 1e6
}

/** Removes anything shaped like an API key from text that may be stored or logged. */
export function redactSecrets(text: string): string {
  return text.replace(/sk-[A-Za-z0-9_*-]{6,}/g, 'sk-…')
}

type Options = {
  fetch?: typeof fetch
  timeoutMs?: number
  /** Extra attempts after a rate-limit or server error. */
  retries?: number
  sleep?: (ms: number) => Promise<void>
}

const SPEND_WORDS = ['quota', 'billing', 'spend limit', 'budget', 'insufficient_funds']

export function createWallEditRequest(apiKey: string, options: Options = {}): WallEditRequest {
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 150_000
  const retries = options.retries ?? 2
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  return async (png) => {
    for (let attempt = 0; ; attempt++) {
      const form = new FormData()
      form.set('model', WALL_EDIT_MODEL)
      form.set('prompt', WALL_EDIT_PROMPT)
      form.set('size', '1024x1024')
      form.set('quality', 'low')
      form.set('complexity', 'low')
      form.set('output_format', 'png')
      form.set('image[]', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'portrait.png')

      let response: Response
      try {
        response = await doFetch(WALL_EDIT_ENDPOINT, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        if (attempt < retries) {
          await sleep(5_000 * (attempt + 1))
          continue
        }
        throw new OpenAiError(
          redactSecrets(`Request failed: ${error instanceof Error ? error.message : String(error)}`),
          null,
        )
      }

      const body = (await response.json().catch(() => null)) as {
        error?: { code?: string | null; type?: string | null; message?: string | null }
        data?: Array<{ b64_json?: string }>
        usage?: Usage
      } | null

      if (response.ok && body?.data?.[0]?.b64_json) {
        return { png: Buffer.from(body.data[0].b64_json, 'base64'), costUsd: editCostUsd(body.usage) }
      }

      const detail = `${body?.error?.code ?? ''} ${body?.error?.type ?? ''} ${body?.error?.message ?? ''}`.trim()
      const lower = detail.toLowerCase()
      if (SPEND_WORDS.some((word) => lower.includes(word))) throw new OpenAiSpendLimitError(redactSecrets(detail))
      const retryable = response.status === 429 || response.status >= 500
      if (retryable && attempt < retries) {
        await sleep(10_000 * (attempt + 1))
        continue
      }
      throw new OpenAiError(redactSecrets(detail || `HTTP ${response.status}`), response.status)
    }
  }
}
