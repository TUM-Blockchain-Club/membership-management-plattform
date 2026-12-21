'use client'

import { useMemo, useRef, useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { renderEmail } from '@/lib/recruiting/templates'

// Fragments (the renderer stub) get a minimal email-like document; a full document from the real
// renderer is used as is. Links open in a new tab instead of navigating the frame.
function toDocument(html: string): string {
  const base = '<base target="_blank">'
  if (/<html[\s>]/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}${base}`)
  return `<!doctype html><html><head><meta charset="utf-8">${base}<style>
body{margin:0;padding:24px;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#1f2328;background:#fff}
a{color:#2563eb}p{margin:0 0 1em}</style></head><body>${html}</body></html>`
}

/**
 * The email as applicants receive it, rendered by the same `renderEmail` that sends it, with the
 * sample values from templateDefinitions.ts. The HTML goes into a sandboxed iframe (no scripts);
 * `allow-same-origin` is only there so the frame can be sized to its content.
 */
export function EmailPreview({ subject, bodyMd, variables }: { subject: string; bodyMd: string; variables: Record<string, string> }) {
  const rendered = useMemo(() => renderEmail({ subject, body_md: bodyMd }, variables), [subject, bodyMd, variables])
  const srcDoc = useMemo(() => toDocument(rendered.html), [rendered.html])
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(320)

  const measure = () => {
    const doc = frame.current?.contentDocument
    if (doc?.documentElement) setHeight(Math.max(240, Math.min(doc.documentElement.scrollHeight + 2, 2000)))
  }

  const senderName = variables.sender_name?.trim()

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1">
          <span className="text-muted-foreground">From</span>
          <span className="truncate">TUM Blockchain Club &lt;recruiting@tum-blockchain.com&gt;</span>
          <span className="text-muted-foreground">To</span>
          <span className="truncate">{variables.full_name} &lt;applicant@example.invalid&gt;</span>
          <span className="text-muted-foreground">Subject</span>
          <span className="font-medium break-words">{rendered.subject || <span className="text-muted-foreground italic">No subject</span>}</span>
        </div>
      </div>
      <Tabs defaultValue="html" className="gap-2">
        <TabsList>
          <TabsTrigger value="html">Email</TabsTrigger>
          <TabsTrigger value="text">Plain text</TabsTrigger>
        </TabsList>
        <TabsContent value="html">
          <div className="overflow-hidden rounded-lg border border-border bg-white">
            <iframe
              ref={frame}
              title="Email preview"
              sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
              srcDoc={srcDoc}
              onLoad={measure}
              className="block w-full"
              style={{ height }}
            />
          </div>
        </TabsContent>
        <TabsContent value="text">
          <pre className="max-h-[32rem] overflow-auto rounded-lg border border-border bg-muted/30 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
            {rendered.text}
          </pre>
        </TabsContent>
      </Tabs>
      <p className="text-xs text-muted-foreground">
        {senderName
          ? `Sample values: ${variables.full_name}, sent by ${senderName}. Real emails use the applicant's and the sender's details.`
          : `Sample values: ${variables.full_name}. Real emails use the applicant's details.`}
      </p>
    </div>
  )
}
