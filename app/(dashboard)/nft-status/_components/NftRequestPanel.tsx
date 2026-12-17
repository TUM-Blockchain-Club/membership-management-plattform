import { NftConsentRenewal } from './NftConsentRenewal'
import { SolanaNetworkNotice } from '@/components/shared/SolanaNetworkNotice'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import { NftApplicationForm } from './NftApplicationForm'
import { NftRequestSummary } from './NftRequestSummary'
import type { NftStatusSectionsProps } from './types'

export function NftRequestPanel({ state }: NftStatusSectionsProps) {
  const { existingRequest, hasMintedNft, loadingExistingRequest, network } = state

  return (
    <Card className="border-white/10 bg-white/5">
      <CardHeader>
        <h1 className="text-xl font-bold text-white">
          {existingRequest
            ? hasMintedNft
              ? 'Your Minted Membership NFT'
              : 'Your NFT Request Summary'
            : 'NFT Application Form'}
        </h1>
        <SolanaNetworkNotice network={network} className="mt-2" />
      </CardHeader>

      <CardContent>
        <NftStatusMessages state={state} />
        {loadingExistingRequest ? (
          <NftRequestSkeleton />
        ) : existingRequest ? (
          <div className="flex flex-col gap-8">
            <NftConsentRenewal state={state} />
            <NftRequestSummary state={state} />
            {hasMintedNft && (
              <>
                <Separator className="bg-white/10" />
                <div>
                  <h3 className="mb-2 text-lg font-semibold text-white">Request a profile update</h3>
                  <p className="mb-5 text-sm text-white/55">
                    Submit a new portrait or public profile details. A board member reviews the update before Solana
                    changes.
                  </p>
                  <NftApplicationForm state={state} />
                </div>
              </>
            )}
          </div>
        ) : (
          <NftApplicationForm state={state} />
        )}
      </CardContent>
    </Card>
  )
}

function NftStatusMessages({ state }: NftStatusSectionsProps) {
  const { requestLookupError, submissionMessage } = state

  return (
    <>
      {requestLookupError && (
        <Alert variant="destructive" className="mb-6 border-red-500/30 bg-red-500/10 text-red-300">
          <AlertDescription className="text-current">{requestLookupError}</AlertDescription>
        </Alert>
      )}

      {submissionMessage && (
        <Alert
          variant={submissionMessage.type === 'success' ? 'default' : 'destructive'}
          className={`mb-6 ${
            submissionMessage.type === 'success'
              ? 'border-green-500/30 bg-green-500/10 text-green-300'
              : 'border-red-500/30 bg-red-500/10 text-red-300'
          }`}
        >
          <AlertDescription className="text-current">{submissionMessage.text}</AlertDescription>
        </Alert>
      )}
    </>
  )
}

function NftRequestSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-24 rounded-2xl border border-white/10 bg-white/[0.03]" />
      <Skeleton className="h-40 rounded-2xl border border-white/10 bg-white/[0.03]" />
    </div>
  )
}
