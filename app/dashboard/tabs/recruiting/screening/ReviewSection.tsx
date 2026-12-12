'use client'

// STUB owned by E3 (review form, independence rule, skip). Props are the final contract.
export type ReviewSectionProps = { applicationId: string; onChanged?: () => void }

export function ReviewSection({ applicationId }: ReviewSectionProps) {
  return (
    <section data-recruiting-stub="review" data-application-id={applicationId} className="text-sm text-muted-foreground">
      Reviews are coming soon.
    </section>
  )
}
