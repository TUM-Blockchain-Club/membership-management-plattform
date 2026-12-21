'use client'

import { useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { RECRUITING_REQUIRED_REVIEWS } from '@/lib/recruiting/constants'
import { RECRUITING_STATUSES, RECRUITING_STATUS_LABELS, type RecruitingStatus } from '@/lib/recruiting/indicators'
import { getActionForBoardMove, RECRUITING_ACTION_DEFINITIONS, type RecruitingAction } from '@/lib/recruiting/pipeline'
import type { RecruitingOutcome, RecruitingStage } from '@/lib/recruiting/constants'
import { MemberAvatar, STATUS_DOT, TestApplicationBadge, TONE_STYLES, WarningBadges } from '../shell/badges'
import { PotentialCell, type CellHandlers } from '../table/cells'
import type { RecruitingRow, RecruitingViewContext } from '../views/rowModel'

/** Which pipeline target a status column stands for (review statuses are not drop targets). */
export function boardTarget(status: RecruitingStatus): { stage?: RecruitingStage; outcome?: RecruitingOutcome } | null {
  switch (status) {
    case 'invited':
    case 'scheduled':
    case 'interviewed':
      return { stage: status }
    case 'accepted':
    case 'rejected':
    case 'withdrawn':
      return { outcome: status }
    default:
      return null
  }
}

type Props = {
  rows: RecruitingRow[]
  context: RecruitingViewContext
  activeId: string | null
  onOpen: (id: string) => void
  /** Called for an allowed drag; runs the same flow as the action bar button. */
  onBoardAction: (row: RecruitingRow, action: RecruitingAction) => void
  handlers: CellHandlers
}

type CardProps = { row: RecruitingRow; context: RecruitingViewContext; active: boolean; onOpen?: (id: string) => void; handlers: CardHandlers; overlay?: boolean }
type CardHandlers = CellHandlers

function CardBody({ row, context, handlers, overlay }: Omit<CardProps, 'active' | 'onOpen'>) {
  const { item, indicators } = row
  const owner = item.owner_member_id ? context.members[item.owner_member_id] : undefined
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium text-foreground">{item.full_name}</span>
          {item.is_test && <TestApplicationBadge />}
        </span>
        {owner && <MemberAvatar member={owner} />}
      </div>
      {row.warnings.length > 0 && <WarningBadges warnings={row.warnings} compact />}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className={cn('tabular-nums', item.review_count < RECRUITING_REQUIRED_REVIEWS && item.outcome === null && 'text-amber-300')}>
          {item.review_count}/{RECRUITING_REQUIRED_REVIEWS} reviews
        </span>
        {indicators.daysWaiting !== null && indicators.waitingOn === 'board' && (
          <span className={cn('tabular-nums', indicators.tone && TONE_STYLES[indicators.tone])}>waiting {indicators.daysWaiting}d</span>
        )}
      </div>
      {(row.potentialCount > 0 || handlers.onTogglePotential) && !overlay && (
        <div onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <PotentialCell row={row} context={context} handlers={handlers} />
        </div>
      )}
    </>
  )
}

const CARD_CLASS = 'flex cursor-grab flex-col gap-2 rounded-lg bg-card p-2.5 text-sm shadow-xs ring-1 ring-border transition-colors duration-100 outline-none hover:ring-foreground/20 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing'

function Card({ row, context, active, onOpen, handlers }: CardProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: row.id, data: { row } })
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      aria-roledescription="Draggable application"
      aria-label={`${row.item.full_name}, ${row.indicators.statusLabel}`}
      data-testid="board-card"
      data-application-id={row.id}
      onClick={() => onOpen?.(row.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen?.(row.id)
        else listeners?.onKeyDown?.(event)
      }}
      className={cn(CARD_CLASS, active && 'ring-2 ring-primary/70', isDragging && 'opacity-40')}
    >
      <CardBody row={row} context={context} handlers={handlers} />
    </div>
  )
}

function Column({ status, rows, children, droppable }: { status: RecruitingStatus; rows: RecruitingRow[]; children: React.ReactNode; droppable: boolean }) {
  const { setNodeRef, isOver, active } = useDroppable({ id: status, disabled: !droppable })
  return (
    <section
      ref={setNodeRef}
      aria-label={`${RECRUITING_STATUS_LABELS[status]}, ${rows.length}`}
      data-testid={`board-column-${status}`}
      className={cn(
        'flex w-64 shrink-0 flex-col gap-2 rounded-xl bg-muted/25 p-2 ring-1 ring-border/60 transition-colors duration-100',
        isOver && 'bg-primary/10 ring-primary/50',
        active && !droppable && 'opacity-60',
      )}
    >
      <header className="flex items-center gap-2 px-1 pt-0.5 text-sm font-medium">
        <span className={cn('size-2 rounded-full', STATUS_DOT[status])} aria-hidden />
        {RECRUITING_STATUS_LABELS[status]}
        <span className="text-xs font-normal text-muted-foreground">{rows.length}</span>
      </header>
      <div className="flex min-h-16 flex-col gap-2">{children}</div>
    </section>
  )
}

export function ApplicationsBoard({ rows, context, activeId, onOpen, onBoardAction, handlers }: Props) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor))
  const [dragging, setDragging] = useState<RecruitingRow | null>(null)
  const byStatus = new Map<RecruitingStatus, RecruitingRow[]>(RECRUITING_STATUSES.map((status) => [status, []]))
  for (const row of rows) byStatus.get(row.indicators.status)?.push(row)

  function onDragEnd(event: DragEndEvent) {
    setDragging(null)
    const row = event.active.data.current?.row as RecruitingRow | undefined
    const status = event.over?.id as RecruitingStatus | undefined
    if (!row || !status || status === row.indicators.status) return
    const target = boardTarget(status)
    const action = target ? getActionForBoardMove(row.item, target) : null
    if (!action) {
      toast.error(`${row.item.full_name} can’t move from ${row.indicators.statusLabel} to ${RECRUITING_STATUS_LABELS[status]}.`)
      return
    }
    onBoardAction(row, action)
    toast.message(`${RECRUITING_ACTION_DEFINITIONS[action].label}: confirm in the side panel.`)
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={(event) => setDragging((event.active.data.current?.row as RecruitingRow) ?? null)}
      onDragCancel={() => setDragging(null)}
      onDragEnd={onDragEnd}
      accessibility={{ announcements: {
        onDragStart: ({ active }) => `Picked up ${(active.data.current?.row as RecruitingRow)?.item.full_name ?? 'application'}.`,
        onDragOver: ({ over }) => (over ? `Over ${RECRUITING_STATUS_LABELS[over.id as RecruitingStatus]}.` : 'Not over a column.'),
        onDragEnd: ({ over }) => (over ? `Dropped on ${RECRUITING_STATUS_LABELS[over.id as RecruitingStatus]}.` : 'Dropped.'),
        onDragCancel: () => 'Move cancelled.',
      } }}
    >
      <div className="-mx-1 min-w-0 overflow-x-auto px-1 pb-2" data-testid="applications-board">
        <div className="flex items-start gap-3">
          {RECRUITING_STATUSES.map((status) => {
            const list = byStatus.get(status) ?? []
            const droppable = boardTarget(status) !== null
            return (
              <Column key={status} status={status} rows={list} droppable={droppable}>
                {list.map((row) => <Card key={row.id} row={row} context={context} active={activeId === row.id} onOpen={onOpen} handlers={handlers} />)}
                {list.length === 0 && <p className="px-1 py-3 text-center text-xs text-muted-foreground/70">Empty</p>}
              </Column>
            )
          })}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging && <div className={cn(CARD_CLASS, 'rotate-1 shadow-lg ring-primary/60')}><CardBody row={dragging} context={context} handlers={handlers} overlay /></div>}
      </DragOverlay>
    </DndContext>
  )
}
