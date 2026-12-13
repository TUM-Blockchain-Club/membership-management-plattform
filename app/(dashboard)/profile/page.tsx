'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { ProfilePage } from '@/app/dashboard/tabs/profile/ProfilePage'
import { BookingLinkCard } from '@/app/dashboard/tabs/recruiting/booking-link/BookingLinkCard'

export default function ProfilePageRoute() {
  const d = use(DashboardContext)!
  const isOwnProfile = Boolean(d.member && d.viewedMember?.id === d.member.id)
  return (
    <div className="flex flex-col gap-4">
      <ProfilePage
        viewedMember={d.viewedMember}
        member={d.member}
        editing={d.editing}
        editedMember={d.editedMember}
        creatingMember={d.creatingMember}
        hasSpecialAccess={d.effectiveHasSpecialAccess}
        sections={d.sections}
        saving={d.saving}
        canEditField={d.canEditField}
        getPictureUrl={d.getPictureUrl}
        handleBackToMyProfile={d.handleBackToMyProfile}
        handleEditClick={d.handleEditClick}
        handleSave={d.handleSave}
        handleCancel={d.handleCancel}
        handleInputChange={d.handleInputChange}
        setSelectedImageFile={d.setSelectedImageFile}
        setEditedMember={d.setEditedMember}
      />
      {/* Saved through the recruiting API (managed separately from the profile form's fields). */}
      {isOwnProfile && d.canManageRecruiting && <BookingLinkCard />}
    </div>
  )
}
