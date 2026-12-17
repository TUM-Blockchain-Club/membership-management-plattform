'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { EventsPage } from '@/app/(dashboard)/events/_components/EventsPage'

export default function EventsPageRoute() {
  const d = use(DashboardContext)!
  return (
    <EventsPage
      events={d.events}
      formatEventDate={d.formatEventDate}
      formatEventTime={d.formatEventTime}
      handleCreateExternalEvent={d.handleCreateExternalEvent}
      handleEventRegistration={d.handleEventRegistration}
      handleUpdateExternalEvent={d.handleUpdateExternalEvent}
      handleUploadExternalEventImage={d.handleUploadExternalEventImage}
      handleToggleInterest={d.handleToggleInterest}
      handleViewInterestedMembers={d.handleViewInterestedMembers}
      interestedMembers={d.interestedMembers}
      interestedMembersLoading={d.interestedMembersLoading}
      interestedModalTitle={d.interestedModalTitle}
      showInterestedModal={d.showInterestedModal}
      setShowInterestedModal={d.setShowInterestedModal}
      member={d.member}
      canManageEvents={d.effectiveCanManageBoardTools}
      handleViewParticipants={d.handleViewParticipants}
      showParticipantsModal={d.showParticipantsModal}
      modalEventTitle={d.modalEventTitle}
      participants={d.participants}
      participantsLoading={d.participantsLoading}
      savingEvent={d.savingEvent}
      uploadingEventImage={d.uploadingEventImage}
      setShowParticipantsModal={d.setShowParticipantsModal}
    />
  )
}
