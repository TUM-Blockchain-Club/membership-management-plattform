'use client'

import type { DashboardEvent } from '@/components/dashboard/types'
import Link from 'next/link'
import Image from 'next/image'
import { isOptimizableImageUrl } from '@/lib/images'
import { use } from 'react'
import {
  TriangleAlertIcon,
  ArrowRightIcon,
  CalendarDaysIcon,
  CheckCircle2Icon,
  CircleIcon,
  CoffeeIcon,
  HexagonIcon,
  MapPinIcon,
} from 'lucide-react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarLazyImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { CoffeeChatPartnerSummary } from '@/app/(dashboard)/coffee-chats/_components/CoffeeChatPartnerSummary'
import { CoffeeChatNextRoundNotice } from '@/app/(dashboard)/coffee-chats/_components/CoffeeChatNextRoundNotice'
import { NftPreview } from '@/components/shared/NftPreview'
import { Progress } from '@/components/ui/progress'
import { getCoffeeChatNextStep, getAdditionalCoffeeChatRound, type CoffeeChatHomeData } from '@/lib/coffeeChats'

const PROFILE_CHECKLIST = [
  { key: 'Department', label: 'Department' },
  { key: 'Picture', label: 'Profile photo' },
  { key: 'Area of Expertise', label: 'Area of expertise' },
  { key: 'Linkedin', label: 'LinkedIn' },
] as const

function hasValue(value: unknown) {
  return typeof value === 'string' ? value.trim().length > 0 : Boolean(value)
}

function firstName(name: string | null | undefined) {
  return name?.trim().split(/\s+/)[0] || 'Member'
}

function initials(name: string | null | undefined) {
  return (
    name
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase() || 'TBC'
  )
}

function formatMonth(value: string | null | undefined) {
  if (!value) return null
  const [year, month] = value.split('-').map(Number)
  if (!year || !month) return value

  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)))
}

function getCoffeeChatOverview(data: CoffeeChatHomeData | null) {
  if (!data) {
    return {
      action: 'Open Coffee Chats',
      description: 'Check the current round and update your matching preferences.',
      href: '/coffee-chats',
      label: 'Coffee Chats',
    }
  }

  const activeMatch =
    data.match &&
    (data.match.pair.status !== 'met' || !data.openRound || data.match.round.month >= data.openRound.month)
      ? data.match
      : null
  const nextStep = getCoffeeChatNextStep({
    hasMatch: Boolean(activeMatch),
    isProfileComplete: data.isProfileComplete,
    isSignedUp: data.isSignedUp,
    matchIsComplete: activeMatch?.pair.status === 'met',
    roundIsOpen: Boolean(data.openRound),
  })
  const round = activeMatch?.round ?? data.openRound

  const descriptions = {
    completed: 'Your meeting is logged. See your match details and shared memories.',
    idle: 'Your preferences are ready. The next round will appear here when it opens.',
    join: `Your preferences are ready. Join the ${formatMonth(round?.month) ?? 'current'} round.`,
    match: `Your ${formatMonth(round?.month) ?? 'Coffee Chat'} match is ready.`,
    preferences: 'Add your interests and favourite spots so we can find a fitting match.',
    waiting: 'You are signed up. We will notify you as soon as your match is ready.',
  }

  return {
    action:
      nextStep.kind === 'match'
        ? 'View your match'
        : nextStep.kind === 'preferences'
          ? 'Set preferences'
          : 'Open Coffee Chats',
    description: descriptions[nextStep.kind],
    href:
      nextStep.kind === 'match' || nextStep.kind === 'completed'
        ? '/coffee-chats/my-match'
        : (nextStep.href ?? '/coffee-chats'),
    label: nextStep.label,
  }
}

export function MemberHomePage({
  coffeeChatData,
  upcomingEvents,
}: {
  coffeeChatData: CoffeeChatHomeData | null
  upcomingEvents: DashboardEvent[]
}) {
  const dashboard = use(DashboardContext)!
  const member = dashboard.member
  const checklist = PROFILE_CHECKLIST.map((item) => ({
    ...item,
    complete: hasValue(member?.[item.key]),
  }))
  const completedProfileItems = checklist.filter((item) => item.complete).length
  const profileProgress = Math.round((completedProfileItems / checklist.length) * 100)
  const coffeeChat = getCoffeeChatOverview(coffeeChatData)
  const pendingMatch = coffeeChatData?.match?.pair.status !== 'met' ? coffeeChatData?.match : null
  const nextRound = coffeeChatData ? getAdditionalCoffeeChatRound(coffeeChatData) : null
  const pictureUrl = dashboard.getPictureUrl(member?.Picture)
  const profileReminder = !hasValue(member?.Department)
    ? {
        message: "You haven't selected a department yet. Choose your department in your profile.",
        action: 'Choose department',
      }
    : !pictureUrl
      ? {
          message: "You haven't added a profile photo yet. Upload a photo so other members can recognise you.",
          action: 'Add profile photo',
        }
      : null

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Welcome back, {firstName(member?.Name)}
        </h1>
        <div className="flex flex-wrap gap-2">
          {member?.Role && <Badge variant="secondary">{member.Role}</Badge>}
          {member?.Department && <Badge variant="outline">{member.Department}</Badge>}
        </div>
      </header>

      <section className="grid gap-4 md:grid-cols-2">
        <Card className="h-full ring-border">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CoffeeIcon aria-hidden="true" />
              Coffee Chats
            </CardTitle>
            <CardDescription>Your next step in the monthly member matching.</CardDescription>
            <CardAction>
              <Badge variant="secondary">{coffeeChat.label}</Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex-1 space-y-4">
            {pendingMatch ? (
              <CoffeeChatPartnerSummary
                partners={pendingMatch.partners}
                meetDeadline={pendingMatch.round.meetDeadline}
              />
            ) : (
              <p className="max-w-2xl text-base leading-relaxed text-foreground">{coffeeChat.description}</p>
            )}
            {nextRound && coffeeChatData && (
              <CoffeeChatNextRoundNotice
                round={nextRound}
                isSignedUp={coffeeChatData.isSignedUp}
                profileIsComplete={coffeeChatData.isProfileComplete}
              />
            )}
          </CardContent>
          <CardFooter className="mt-auto justify-end border-border bg-muted/30">
            <Button asChild>
              <Link href={coffeeChat.href}>
                {coffeeChat.action}
                <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          </CardFooter>
        </Card>

        <Card className="h-full ring-border">
          <CardHeader>
            <div className="flex items-center gap-3">
              <Avatar size="lg">
                <AvatarLazyImage src={pictureUrl} displaySize={40} alt={member?.Name || 'Member'} loading="eager" />
                <AvatarFallback>{initials(member?.Name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <CardTitle className="flex items-center gap-2">Your profile</CardTitle>
                <CardDescription>
                  {completedProfileItems} of {checklist.length} key details completed
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-4">
            {profileReminder && (
              <Alert className="border-orange-500/30 bg-orange-500/10 text-orange-300">
                <TriangleAlertIcon aria-hidden="true" />
                <AlertDescription className="text-orange-200">{profileReminder.message}</AlertDescription>
              </Alert>
            )}
            <Progress value={profileProgress} aria-label={`Profile ${profileProgress}% complete`} />
            <ul className="flex flex-col gap-2">
              {checklist.map((item) => (
                <li key={item.key} className="flex items-center gap-2 text-sm">
                  {item.complete ? (
                    <CheckCircle2Icon className="size-4 text-foreground" aria-hidden="true" />
                  ) : (
                    <CircleIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span className={item.complete ? 'text-foreground' : 'text-muted-foreground'}>{item.label}</span>
                </li>
              ))}
            </ul>
          </CardContent>
          <CardFooter className="mt-auto justify-end border-border bg-muted/30">
            <Button asChild variant="outline">
              <Link href="/profile">
                {profileReminder?.action ?? 'Edit profile'}
                <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          </CardFooter>
        </Card>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <Card className="h-full ring-border">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarDaysIcon aria-hidden="true" />
              Upcoming events
            </CardTitle>
            <CardDescription>The next two opportunities to meet and build with the community.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-3">
            {upcomingEvents.length > 0 ? (
              upcomingEvents.map((event) => {
                const location = event.city || event.location
                const eventSummary = (
                  <article className="flex gap-3 rounded-lg bg-muted/40 p-3 ring-1 ring-border transition-colors group-hover:bg-muted/60">
                    {event.image_url && (
                      <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-muted sm:w-32">
                        <Image
                          src={event.image_url}
                          alt=""
                          fill
                          sizes="128px"
                          className="object-cover"
                          unoptimized={!isOptimizableImageUrl(event.image_url)}
                        />
                      </div>
                    )}
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="font-medium text-foreground">{event.title}</p>
                        {event.event_type && <Badge variant="outline">{event.event_type}</Badge>}
                      </div>
                      <p className="text-sm text-muted-foreground">
                        {dashboard.formatEventDate(event.start_at, event.end_at)}
                      </p>
                      {location && (
                        <p className="flex items-center gap-2 text-sm text-muted-foreground">
                          <MapPinIcon className="size-4" aria-hidden="true" />
                          {location}
                        </p>
                      )}
                    </div>
                  </article>
                )

                return event.event_link_url ? (
                  <a
                    key={event.id}
                    href={event.event_link_url}
                    target="_blank"
                    rel="noreferrer"
                    className="group rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {eventSummary}
                  </a>
                ) : (
                  <div key={event.id}>{eventSummary}</div>
                )
              })
            ) : (
              <p className="text-sm text-muted-foreground">No upcoming events yet.</p>
            )}
          </CardContent>
          <CardFooter className="mt-auto justify-end border-border bg-muted/30">
            <Button asChild variant="outline">
              <Link href="/events">
                View all events
                <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          </CardFooter>
        </Card>

        <Card className="h-full ring-border">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HexagonIcon aria-hidden="true" />
              Membership NFT
            </CardTitle>
            <CardDescription>Your digital TUM Blockchain Club membership collectible.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col items-start gap-4 sm:flex-row sm:items-center sm:gap-6">
            <div className="mx-auto w-44 shrink-0 sm:mx-0 sm:w-40 lg:w-44">
              <NftPreview compact />
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <p className="text-sm font-medium text-foreground">A collectible. Uniquely yours.</p>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Your portrait, your story, your place in the club. Create your membership NFT.
              </p>
              <p className="text-xs text-muted-foreground">Interactive collectible preview</p>
            </div>
          </CardContent>
          <CardFooter className="mt-auto justify-end border-border bg-muted/30">
            <Button asChild>
              <Link href="/nft-status">
                View NFT status
                <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          </CardFooter>
        </Card>
      </section>
    </main>
  )
}
