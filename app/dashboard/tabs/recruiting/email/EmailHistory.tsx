'use client'

// STUB owned by E4 (email history with "Open in Gmail" links). Props are the final contract.
export type EmailHistoryProps = { applicationId: string }

export function EmailHistory({ applicationId }: EmailHistoryProps) {
  return (
    <section data-recruiting-stub="email" data-application-id={applicationId} className="text-sm text-muted-foreground">
      Email history is coming soon.
    </section>
  )
}
