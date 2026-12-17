'use client'

import Link from 'next/link'
import {
ArrowLeftIcon,
CalendarIcon,
CheckCircle2Icon,
HelpCircleIcon,
PlayIcon,
RefreshCwIcon,
SparklesIcon,
Trash2Icon,
UserCheckIcon,
UserMinusIcon,
UserPlusIcon,
UsersIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card,CardContent,CardDescription,CardHeader,CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Empty,EmptyDescription,EmptyHeader,EmptyMedia,EmptyTitle } from '@/components/ui/empty'
import { Table,TableBody,TableCell,TableHead,TableHeader,TableRow } from '@/components/ui/table'
import {
Dialog,
DialogClose,
DialogContent,
DialogDescription,
DialogFooter,
DialogHeader,
DialogTitle,
} from '@/components/ui/dialog'
import {
Select,
SelectContent,
SelectItem,
SelectTrigger,
SelectValue,
} from '@/components/ui/select'
import {
formatCoffeeChatDate,
formatCoffeeChatMonth
} from '@/lib/coffeeChats'
import { useCoffeeChatRound } from './useCoffeeChatRound'

export function CoffeeChatRoundDetailView({ roundId }: { roundId: string }) {
  const { loading, isPending, round, signups, pairs, leftoutMembers, allMembers, draftPairs, setDraftPairs, selectedPerson1, setSelectedPerson1, selectedPerson2, setSelectedPerson2, selectedPerson3, setSelectedPerson3, showPerson3, setShowPerson3, replaceTarget, setReplaceTarget, newReplacementMemberId, setNewReplacementMemberId, availableSignupsForDraft, draftLeftoutSignups, handleAddDraftPair, handleRemoveDraftPair, handleAutoDraftPairs, handleCommitPairing, handleReplaceMember } = useCoffeeChatRound(roundId)

  function statusVariant(status: string): 'default' | 'secondary' | 'outline' {
    if (status === 'open') return 'secondary'
    if (status === 'paired') return 'default'
    return 'outline'
  }

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    )
  }

  if (!round) {
    return (
      <Empty className="mx-auto max-w-lg border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HelpCircleIcon />
          </EmptyMedia>
          <EmptyTitle>Round not found</EmptyTitle>
          <EmptyDescription>The requested Coffee Chat round does not exist.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  const isPaired = round.status === 'paired' || round.status === 'closed'
  const isOddSignups = signups.length % 2 !== 0

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8">
      {/* Back button & Title header */}
      <div className="flex flex-col gap-3">
        <div>
          <Button variant="ghost" size="sm" asChild className="-ml-2 text-muted-foreground hover:text-foreground">
            <Link href="/coffee-chats/admin">
              <ArrowLeftIcon className="size-4 mr-1.5" />
              All rounds
            </Link>
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <h2 className="text-2xl font-bold tracking-tight text-foreground">
              {formatCoffeeChatMonth(round.month)} Round
            </h2>
            <Badge variant={statusVariant(round.status)} className="capitalize text-xs">
              {round.status}
            </Badge>
          </div>
          {round.status === 'open' && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleAutoDraftPairs}
                disabled={isPending || signups.length < 2}
              >
                <SparklesIcon className="size-4 mr-1.5" />
                Auto-suggest Pairs
              </Button>
              <Button
                size="sm"
                onClick={() => handleCommitPairing(false)}
                disabled={isPending || signups.length < 2}
              >
                {isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                Run Automatic Pairing
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Round Dates Card */}
      <Card className="border-border bg-background/50">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <CalendarIcon className="size-4 text-primary" />
            Round Dates & Deadlines
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="flex flex-col gap-1 p-3 rounded-lg border border-border bg-card/40">
              <span className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
                Round Creation Date
              </span>
              <span className="text-sm font-semibold text-foreground">
                {formatCoffeeChatDate(round.createdAt)}
              </span>
            </div>
            <div className="flex flex-col gap-1 p-3 rounded-lg border border-border bg-card/40">
              <span className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
                Registration Deadline
              </span>
              <span className="text-sm font-semibold text-foreground">
                {round.signupDeadline ? formatCoffeeChatDate(round.signupDeadline) : 'No deadline set'}
              </span>
            </div>
            <div className="flex flex-col gap-1 p-3 rounded-lg border border-border bg-card/40">
              <span className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
                Pairing Date
              </span>
              <span className="text-sm font-semibold text-foreground">
                {round.pairingDate ? (
                  formatCoffeeChatDate(round.pairingDate)
                ) : (
                  <span className="text-muted-foreground italic font-normal">Not paired yet</span>
                )}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ========================================================================= */}
      {/* 1. VIEW WHEN PAIRED                                                       */}
      {/* ========================================================================= */}
      {isPaired && (
        <div className="flex flex-col gap-6">
          {/* Leftout member banner (if total signups is odd or someone remained unpaired) */}
          {leftoutMembers.length > 0 && (
            <Card className="border-amber-500/30 bg-amber-500/5">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold text-amber-500 flex items-center gap-2">
                  <UserMinusIcon className="size-4" />
                  Leftout Member (Odd number of registrations)
                </CardTitle>
                <CardDescription className="text-xs text-muted-foreground">
                  The following member was not assigned to a 2-person pair. You can replace an existing pair spot with this member below.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-2">
                  {leftoutMembers.map((member) => (
                    <div
                      key={member.id}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-amber-500/20 bg-background text-sm"
                    >
                      <span className="font-medium text-foreground">{member.name}</span>
                      {member.department && (
                        <span className="text-xs text-muted-foreground">({member.department})</span>
                      )}
                      {member.email && (
                        <span className="text-xs text-muted-foreground">&bull; {member.email}</span>
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Matched Pairs List in order */}
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                <UsersIcon className="size-5 text-primary" />
                Matched Pairs ({pairs.length})
              </h3>
              <span className="text-xs text-muted-foreground">
                Replace a member before the meeting is completed. Completed meetings cannot be changed.
              </span>
            </div>

            {pairs.length === 0 ? (
              <Empty className="border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <UsersIcon />
                  </EmptyMedia>
                  <EmptyTitle>No pairs created</EmptyTitle>
                  <EmptyDescription>This round does not have any generated pairings yet.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex flex-col gap-3">
                {pairs.map((pair, index) => (
                  <Card key={pair.id} className="border-border bg-background/50 overflow-hidden">
                    <div className="flex items-center justify-between px-4 py-2.5 bg-muted/30 border-b border-border text-xs">
                      <span className="font-semibold text-foreground">Pair #{index + 1}</span>
                      <Badge variant={pair.status === 'met' ? 'default' : 'secondary'} className="text-[10px] py-0 px-2">
                        {pair.status === 'met' ? 'Met' : 'Pending'}
                      </Badge>
                    </div>
                    <CardContent className="p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 gap-4">
                      {/* Spot 1 */}
                      <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-card/60">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                            Spot 1
                          </span>
                          <span className="font-semibold text-foreground text-sm">{pair.person1.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {pair.person1.department ?? 'Member'} &bull; {pair.person1.email ?? 'No email'}
                          </span>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs shrink-0 ml-2"
                          disabled={isPending || pair.status === 'met'}
                          onClick={() => {
                            setReplaceTarget({
                              pairId: pair.id,
                              pairNumber: index + 1,
                              spot: 'person1',
                              currentMember: pair.person1,
                              partnerName: pair.person2.name,
                            })
                            setNewReplacementMemberId('')
                          }}
                        >
                          <RefreshCwIcon className="size-3.5 mr-1" />
                          Replace
                        </Button>
                      </div>

                      {/* Spot 2 */}
                      <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-card/60">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                            Spot 2
                          </span>
                          <span className="font-semibold text-foreground text-sm">{pair.person2.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {pair.person2.department ?? 'Member'} &bull; {pair.person2.email ?? 'No email'}
                          </span>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs shrink-0 ml-2"
                          disabled={isPending || pair.status === 'met'}
                          onClick={() => {
                            setReplaceTarget({
                              pairId: pair.id,
                              pairNumber: index + 1,
                              spot: 'person2',
                              currentMember: pair.person2,
                              partnerName: pair.person1.name,
                            })
                            setNewReplacementMemberId('')
                          }}
                        >
                          <RefreshCwIcon className="size-3.5 mr-1" />
                          Replace
                        </Button>
                      </div>

                      {/* Spot 3 if trio */}
                      {pair.person3 && (
                        <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-card/60 md:col-span-2">
                          <div className="flex flex-col gap-0.5">
                            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                              Spot 3 (Trio)
                            </span>
                            <span className="font-semibold text-foreground text-sm">{pair.person3.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {pair.person3.department ?? 'Member'} &bull; {pair.person3.email ?? 'No email'}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs shrink-0 ml-2"
                            disabled={isPending || pair.status === 'met'}
                            onClick={() => {
                              setReplaceTarget({
                                pairId: pair.id,
                                pairNumber: index + 1,
                                spot: 'person3',
                                currentMember: pair.person3!,
                                partnerName: `${pair.person1.name} & ${pair.person2.name}`,
                              })
                              setNewReplacementMemberId('')
                            }}
                          >
                            <RefreshCwIcon className="size-3.5 mr-1" />
                            Replace
                          </Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. VIEW WHEN OPEN (BEFORE PAIRING)                                        */}
      {/* ========================================================================= */}
      {!isPaired && (
        <div className="flex flex-col gap-8">
          {/* Registered Signups Table */}
          <Card className="border-border bg-background/50">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <UserCheckIcon className="size-4 text-primary" />
                    Registered Members ({signups.length})
                  </CardTitle>
                  <CardDescription className="text-xs mt-1">
                    {isOddSignups ? (
                      <span className="text-amber-500 font-medium">
                        Odd number of registered members ({signups.length}). One person will be left out or placed in a 3-person group.
                      </span>
                    ) : (
                      'All members who have signed up for this round.'
                    )}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {signups.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <UsersIcon />
                    </EmptyMedia>
                    <EmptyTitle>No registrations yet</EmptyTitle>
                    <EmptyDescription>Members who sign up for this round will appear here.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="border-border">
                      <TableHead>Member</TableHead>
                      <TableHead>Department</TableHead>
                      <TableHead>Interests</TableHead>
                      <TableHead className="text-right">Registered</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {signups.map((signup) => (
                      <TableRow key={signup.id} className="border-border">
                        <TableCell className="font-medium">
                          <div className="flex flex-col">
                            <span className="text-foreground">{signup.name}</span>
                            <span className="text-xs text-muted-foreground">{signup.email}</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {signup.department ?? '—'}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1 max-w-xs">
                            {signup.interests.slice(0, 3).map((int) => (
                              <Badge key={int} variant="secondary" className="text-[10px] py-0 px-1.5">
                                {int}
                              </Badge>
                            ))}
                            {signup.interests.length > 3 && (
                              <span className="text-[10px] text-muted-foreground">
                                +{signup.interests.length - 3} more
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground">
                          {formatCoffeeChatDate(signup.signedUpAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* Manual Pair Selection & Draft Pairing */}
          <Card className="border-border bg-background/50">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <UsersIcon className="size-4 text-primary" />
                    Manual Pair Selection (Pre-pairing)
                  </CardTitle>
                  <CardDescription className="text-xs mt-1">
                    Manually build or adjust pairs before running the pairing. You can also use &quot;Auto-suggest Pairs&quot; to prefill.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-6">
              {/* Pair Builder Form */}
              <div className="p-4 rounded-xl border border-border bg-muted/20 flex flex-col gap-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Create a custom pair
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {/* Person 1 */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">Person 1</label>
                    <Select value={selectedPerson1} onValueChange={setSelectedPerson1}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select member 1…" />
                      </SelectTrigger>
                      <SelectContent>
                        {availableSignupsForDraft
                          .filter((s) => String(s.memberId) !== selectedPerson2 && String(s.memberId) !== selectedPerson3)
                          .map((s) => (
                            <SelectItem key={s.memberId} value={String(s.memberId)}>
                              {s.name} {s.department ? `(${s.department})` : ''}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Person 2 */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">Person 2</label>
                    <Select value={selectedPerson2} onValueChange={setSelectedPerson2}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select member 2…" />
                      </SelectTrigger>
                      <SelectContent>
                        {availableSignupsForDraft
                          .filter((s) => String(s.memberId) !== selectedPerson1 && String(s.memberId) !== selectedPerson3)
                          .map((s) => (
                            <SelectItem key={s.memberId} value={String(s.memberId)}>
                              {s.name} {s.department ? `(${s.department})` : ''}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Optional Person 3 */}
                  {showPerson3 ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium text-foreground">Person 3 (Trio)</label>
                        <button
                          type="button"
                          className="text-[10px] text-destructive hover:underline"
                          onClick={() => {
                            setShowPerson3(false)
                            setSelectedPerson3('')
                          }}
                        >
                          Remove
                        </button>
                      </div>
                      <Select value={selectedPerson3} onValueChange={setSelectedPerson3}>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select member 3…" />
                        </SelectTrigger>
                        <SelectContent>
                          {availableSignupsForDraft
                            .filter((s) => String(s.memberId) !== selectedPerson1 && String(s.memberId) !== selectedPerson2)
                            .map((s) => (
                              <SelectItem key={s.memberId} value={String(s.memberId)}>
                                {s.name} {s.department ? `(${s.department})` : ''}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : (
                    <div className="flex items-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-xs text-muted-foreground hover:text-foreground h-9"
                        onClick={() => setShowPerson3(true)}
                      >
                        + Add 3rd Person (Trio)
                      </Button>
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <Button
                    size="sm"
                    onClick={handleAddDraftPair}
                    disabled={!selectedPerson1 || !selectedPerson2}
                  >
                    <UserPlusIcon className="size-4 mr-1.5" />
                    Add Pair to Draft
                  </Button>
                </div>
              </div>

              {/* Draft pairs list */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-foreground">
                    Drafted Pairs ({draftPairs.length})
                  </h4>
                  {draftPairs.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs text-destructive hover:bg-destructive/10"
                      onClick={() => setDraftPairs([])}
                    >
                      Clear Draft
                    </Button>
                  )}
                </div>

                {draftPairs.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">
                    No draft pairs added yet. Select members above or click &quot;Auto-suggest Pairs&quot;.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {draftPairs.map((dp, idx) => {
                      const m1 = signups.find((s) => s.memberId === dp.person1Id)
                      const m2 = signups.find((s) => s.memberId === dp.person2Id)
                      const m3 = dp.person3Id ? signups.find((s) => s.memberId === dp.person3Id) : null

                      return (
                        <div
                          key={dp.id}
                          className="flex items-center justify-between p-3 rounded-lg border border-border bg-card/60 text-sm"
                        >
                          <div className="flex flex-col gap-0.5">
                            <span className="text-xs font-semibold text-muted-foreground">Pair #{idx + 1}</span>
                            <span className="font-medium text-foreground">
                              {m1?.name ?? 'Member 1'} &amp; {m2?.name ?? 'Member 2'}
                              {m3 ? ` & ${m3.name}` : ''}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive hover:bg-destructive/10 h-7 w-7 p-0"
                            onClick={() => handleRemoveDraftPair(dp.id)}
                            title="Remove pair"
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Leftout preview in draft */}
                {draftLeftoutSignups.length > 0 && (
                  <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/5 text-xs">
                    <span className="font-semibold text-amber-500">Unpaired / Leftout registered members: </span>
                    <span className="text-muted-foreground">
                      {draftLeftoutSignups.map((s) => s.name).join(', ')}
                    </span>
                  </div>
                )}
              </div>

              {/* Commit Pairings action */}
              {draftPairs.length > 0 && (
                <div className="pt-3 border-t border-border flex justify-end">
                  <Button
                    onClick={() => handleCommitPairing(true)}
                    disabled={isPending}
                    className="w-full sm:w-auto"
                  >
                    {isPending ? <Spinner data-icon="inline-start" /> : <CheckCircle2Icon data-icon="inline-start" />}
                    Confirm &amp; Run Pairing ({draftPairs.length} pairs)
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 3. REPLACE MEMBER MODAL (AFTER PAIRING)                                   */}
      {/* ========================================================================= */}
      <Dialog
        open={replaceTarget !== null}
        onOpenChange={(open) => !open && setReplaceTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Replace Member in Pair #{replaceTarget?.pairNumber}
            </DialogTitle>
            <DialogDescription>
              Currently matched with <strong className="text-foreground">{replaceTarget?.partnerName}</strong>. Select another member to take this spot.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 py-2">
            <div className="p-3 rounded-lg bg-muted/40 border border-border text-sm flex flex-col gap-1">
              <span className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">
                Current Member
              </span>
              <span className="font-medium text-foreground">{replaceTarget?.currentMember.name}</span>
              <span className="text-xs text-muted-foreground">{replaceTarget?.currentMember.email}</span>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-xs font-medium text-foreground">
                Choose Replacement Member
              </label>
              <Select value={newReplacementMemberId} onValueChange={setNewReplacementMemberId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Choose a member…" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {/* Highlight leftout members if any */}
                  {leftoutMembers.length > 0 && (
                    <>
                      <div className="px-2 py-1.5 text-[11px] font-semibold text-amber-500 uppercase tracking-wider">
                        Leftout Members (Unmatched)
                      </div>
                      {leftoutMembers
                        .filter((m) => m.id !== replaceTarget?.currentMember.id)
                        .map((member) => (
                          <SelectItem key={`leftout-${member.id}`} value={String(member.id)}>
                            <span className="font-semibold text-amber-500">{member.name} (Leftout)</span>
                            {member.department && (
                              <span className="text-xs text-muted-foreground ml-2">({member.department})</span>
                            )}
                          </SelectItem>
                        ))}
                      <div className="px-2 py-1.5 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider border-t border-border mt-1">
                        All Club Members
                      </div>
                    </>
                  )}

                  {allMembers
                    .filter((m) => m.id !== replaceTarget?.currentMember.id)
                    .map((member) => (
                      <SelectItem key={member.id} value={String(member.id)}>
                        <span className="font-medium">{member.name}</span>
                        {member.department && (
                          <span className="text-xs text-muted-foreground ml-2">({member.department})</span>
                        )}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground mt-1">
                ⚠️ Confirming will update the pair spot and immediately trigger a match email to the newly replaced member.
              </p>
            </div>
          </div>

          <DialogFooter showCloseButton={false}>
            <DialogClose asChild>
              <Button variant="outline" disabled={isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              onClick={handleReplaceMember}
              disabled={isPending || !newReplacementMemberId}
            >
              {isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
              {isPending ? 'Replacing…' : 'Replace & Send Email'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
