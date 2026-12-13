'use client'

import { useDashboardResource } from '@/app/dashboard/lib/useDashboardResource'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { formatEventDate, formatEventTime } from '@/app/dashboard/lib/eventFormatters'
import {
  canEditDashboardMember,
  canEditProfileField,
  getEditableMemberPayload,
  getPictureUrl,
  isDashboardMemberAdmin,
  makeEmptyMember,
} from '@/app/dashboard/lib/memberUtils'
import { TAB_ROUTES } from '@/app/dashboard/lib/routes'
import { useDashboardEvents } from '@/app/dashboard/tabs/events/useDashboardEvents'
import { useMembersDirectory } from '@/app/dashboard/tabs/members/useMembersDirectory'
import { useProfileSections } from '@/app/dashboard/tabs/profile/useProfileSections'
import { useDashboardStats } from '@/app/dashboard/tabs/stats/useDashboardStats'
import { auth } from '@/lib/auth'
import { memberService } from '@/lib/members'
import { supabase } from '@/lib/supabase'
import { canShowCoffeeChatAdmin } from '@/lib/coffee-chats'
import { canManageBoardTools } from '@/lib/member-permissions'
import { canShowRecruitingWorkspace } from '@/lib/recruiting/permissions'
import type {
  DashboardMember,
  DashboardMessage,
  DashboardTab,
  EditableMember,
} from '@/app/components/dashboard/types'
import type { DashboardInitialData } from '@/app/dashboard/lib/initialDataTypes'

type AccessResponse = boolean | null

type DashboardControllerOptions = {
  initialData: DashboardInitialData
}

export function useDashboardController(routeTab: DashboardTab = 'home', options: DashboardControllerOptions) {
  const router = useRouter()
  const { initialData } = options

  const [member, setMember] = useState<DashboardMember | null>(initialData.member)
  const [viewedMember, setViewedMember] = useState<DashboardMember | null>(initialData.member)
  const membersResource = useDashboardResource<DashboardMember>('members', Boolean(member) && ['members', 'stats', 'attendance'].includes(routeTab))
  const allMembers = membersResource.data ?? initialData.allMembers
  const setAllMembers = membersResource.setData

  const [editing, setEditing] = useState(false)
  const [editedMember, setEditedMember] = useState<EditableMember | null>(null)
  const [saving, setSaving] = useState(false)

  const [message, setMessage] = useState<DashboardMessage | null>(initialData.message)
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [departmentFilter, setDepartmentFilter] = useState('all')
  const [roleFilter, setRoleFilter] = useState('all')

  const [clickCount, setClickCount] = useState(0)
  const [lastClickTime, setLastClickTime] = useState(0)

  const [selectedImageFile, setSelectedImageFile] = useState<File | null>(null)
  const [hasSpecialAccess] = useState(initialData.hasSpecialAccess)
  const [viewedMemberHasSpecialAccess, setViewedMemberHasSpecialAccess] = useState(
    initialData.viewedMemberHasSpecialAccess
  )
  const [canManageNftRequests] = useState(initialData.canManageNftRequests)
  const [creatingMember, setCreatingMember] = useState(false)
  const [showMemberEditorModal, setShowMemberEditorModal] = useState(false)
  const [forceMemberView, setForceMemberView] = useState(false)
  const [recruitingBookingUrl, setRecruitingBookingUrl] = useState<string | null>(initialData.recruitingBookingUrl ?? null)
  const {
    events,
    eventsLoading,
    eventsError,
    retryEvents,
    prefetchEvents,
    handleCreateExternalEvent,
    handleEventRegistration,
    handleUpdateExternalEvent,
    handleUploadExternalEventImage,
    handleViewParticipants,
    handleToggleInterest,
    handleViewInterestedMembers,
    interestedMembers,
    interestedMembersLoading,
    interestedModalTitle,
    modalEventTitle,
    participants,
    participantsLoading,
    savingEvent,
    setShowInterestedModal,
    setShowParticipantsModal,
    showInterestedModal,
    showParticipantsModal,
    uploadingEventImage,
  } = useDashboardEvents(member, setMessage, routeTab === 'events')

  const effectiveHasSpecialAccess = hasSpecialAccess && !forceMemberView
  const effectiveIsBoardMember = member?.Role === 'Board Member' && !forceMemberView
  const effectiveCanManageBoardTools = canManageBoardTools(member, hasSpecialAccess) && !forceMemberView
  const showLinkAnalyticsTab = effectiveCanManageBoardTools
  const showNftApprovalsTab = canManageNftRequests && !forceMemberView
  const showGrantAdminTab = (effectiveIsBoardMember || initialData.canManageGrants === true) && !forceMemberView
  const showAdminAccessTab = effectiveIsBoardMember
  const showNewsletterTab = (effectiveIsBoardMember || initialData.canManageNewsletter === true) && !forceMemberView
  const showYearbookAdminTab = (effectiveIsBoardMember || initialData.canManageYearbook === true) && !forceMemberView
  const canManageRecruiting = initialData.canManageRecruiting === true
  const showRecruitingTab = canShowRecruitingWorkspace({
    isBoardMember: member?.Role?.trim() === 'Board Member' && canManageRecruiting,
    hasRecruitingScope: canManageRecruiting,
    forceMemberView,
  })
  const canManageCoffeeChats = canShowCoffeeChatAdmin({
    forceMemberView,
    isBoardMember: member?.Role === 'Board Member',
    isCoffeeChatAdmin: initialData.canManageCoffeeChats,
  })

  const activeTab = routeTab

  const loadViewedMemberAccess = useCallback(async (email: string | null | undefined) => {
    if (!email) {
      setViewedMemberHasSpecialAccess(false)
      return
    }

    const { data } = await supabase.rpc('check_email_has_special_access', {
      check_email: email,
    })
    setViewedMemberHasSpecialAccess((data as AccessResponse) === true)
  }, [])

  useEffect(() => {
    if (activeTab === 'admin-access' && !showAdminAccessTab) router.replace(TAB_ROUTES.home)
  }, [activeTab, router, showAdminAccessTab])

  useEffect(() => {
    if (activeTab === 'coffee-chats-admin' && !canManageCoffeeChats) {
      router.replace(TAB_ROUTES['coffee-chats'])
    }
  }, [activeTab, router, canManageCoffeeChats])

  useEffect(() => {
    if (activeTab === 'nft-approvals' && !showNftApprovalsTab) {
      router.replace(TAB_ROUTES['nft-status'])
    }
  }, [activeTab, router, showNftApprovalsTab])

  useEffect(() => {
    if (activeTab === 'link-analytics' && !showLinkAnalyticsTab) {
      router.replace(TAB_ROUTES.profile)
    }
  }, [activeTab, router, showLinkAnalyticsTab])

  useEffect(() => {
    if (activeTab === 'newsletter' && !showNewsletterTab) {
      router.replace(TAB_ROUTES.profile)
    }
  }, [activeTab, router, showNewsletterTab])

  useEffect(() => {
    if (activeTab === 'yearbook-admin' && !showYearbookAdminTab) {
      router.replace(TAB_ROUTES.yearbook)
    }
  }, [activeTab, router, showYearbookAdminTab])

  useEffect(() => {
    if (activeTab === 'recruiting' && !showRecruitingTab) router.replace(TAB_ROUTES.home)
  }, [activeTab, router, showRecruitingTab])

  const handleSignOut = useCallback(async () => {
    await auth.signOut()
    router.push('/signin')
  }, [router])

  const canEditMember = useCallback((targetMember: DashboardMember) => {
    return canEditDashboardMember({
      actor: member,
      target: targetMember,
      hasSpecialAccess: effectiveHasSpecialAccess,
      isBoardMember: effectiveIsBoardMember,
    })
  }, [effectiveHasSpecialAccess, effectiveIsBoardMember, member])

  const canEditField = useCallback((fieldKey: string, isOwnProfile: boolean) => {
    const currentValue = (viewedMember as Record<string, unknown> | null)?.[fieldKey]

    return canEditProfileField({
      fieldKey,
      isOwnProfile,
      currentValue,
      hasSpecialAccess: effectiveHasSpecialAccess,
      isBoardMember: effectiveIsBoardMember,
      targetHasSpecialAccess: viewedMemberHasSpecialAccess,
    })
  }, [effectiveHasSpecialAccess, effectiveIsBoardMember, viewedMember, viewedMemberHasSpecialAccess])

  const triggerBlockchainEffect = useCallback(async () => {
    const { default: confetti } = await import('canvas-confetti')
    const duration = 3000
    const animationEnd = Date.now() + duration
    const colors = ['#4F46E5', '#06B6D4', '#8B5CF6', '#EC4899', '#10B981']

    const frame = () => {
      confetti({
        particleCount: 3,
        angle: 60,
        spread: 55,
        origin: { x: 0, y: 0.6 },
        colors,
        shapes: ['square'],
        gravity: 0.8,
        scalar: 0.8,
        drift: 0.2,
      })
      confetti({
        particleCount: 3,
        angle: 120,
        spread: 55,
        origin: { x: 1, y: 0.6 },
        colors,
        shapes: ['square'],
        gravity: 0.8,
        scalar: 0.8,
        drift: -0.2,
      })

      if (Date.now() < animationEnd) {
        requestAnimationFrame(frame)
      }
    }

    frame()

    confetti({
      particleCount: 100,
      spread: 70,
      origin: { y: 0.4 },
      colors,
      shapes: ['square', 'circle'],
      scalar: 1.2,
    })

    setMessage({ type: 'success', text: 'You found the TBC Easter Egg!' })
    setTimeout(() => setMessage(null), 4000)
  }, [])

  const handleTitleClick = useCallback(() => {
    router.push(TAB_ROUTES.home)
    const now = Date.now()

    if (now - lastClickTime > 2000) {
      setClickCount(1)
      setLastClickTime(now)
      return
    }

    const newCount = clickCount + 1
    setClickCount(newCount)
    setLastClickTime(now)

    if (newCount === 10) {
      void triggerBlockchainEffect()
      setClickCount(0)
    }
  }, [clickCount, lastClickTime, router, triggerBlockchainEffect])

  const handleAddMember = useCallback(() => {
    if (!effectiveCanManageBoardTools) return
    setCreatingMember(true)
    setViewedMember(null)
    setEditedMember(makeEmptyMember())
    setEditing(true)
    setShowMemberEditorModal(true)
    setMessage(null)
    setSelectedImageFile(null)
  }, [effectiveCanManageBoardTools])

  const handleEditClick = useCallback(async () => {
    setCreatingMember(false)
    setEditedMember(viewedMember ? { ...viewedMember } : null)
    setSelectedImageFile(null)
    setEditing(true)
    setShowMemberEditorModal(true)

    await loadViewedMemberAccess(viewedMember?.['TBC Email'])
  }, [loadViewedMemberAccess, viewedMember])

  const handleEditOtherMember = useCallback(async (targetMember: DashboardMember) => {
    setCreatingMember(false)
    setViewedMember(targetMember)
    setEditedMember({ ...targetMember })
    setSelectedImageFile(null)
    setEditing(true)
    setShowMemberEditorModal(true)

    await loadViewedMemberAccess(targetMember['TBC Email'])
  }, [loadViewedMemberAccess])

  const handleBackToMyProfile = useCallback(() => {
    setViewedMember(member)
    setEditing(false)
    setEditedMember(null)
    setSelectedImageFile(null)
    setViewedMemberHasSpecialAccess(false)
    setShowMemberEditorModal(false)
    router.push(TAB_ROUTES.profile)
  }, [member, router])

  const handleCancel = useCallback(() => {
    setEditing(false)
    setEditedMember(null)
    setSelectedImageFile(null)
    setViewedMemberHasSpecialAccess(false)
    setShowMemberEditorModal(false)

    if (activeTab === 'members') {
      setViewedMember(member)
      setCreatingMember(false)
    }
  }, [activeTab, member])

  const handleInputChange = useCallback((field: string, value: string | number | null) => {
    setEditedMember((prev) => {
      if (!prev) return prev
      const nextValue = value === '' ? null : value
      const next = { ...prev, [field]: nextValue }
      if (field === 'Status' && nextValue === 'Passive' && (prev.Role ?? '').trim() !== 'Board Member') {
        next.Role = 'Ex-Core Member'
      }
      return next
    })
  }, [])

  const handleSave = useCallback(async () => {
    if (!editedMember) return

    setSaving(true)
    setMessage(null)

    try {
      const updatedData = getEditableMemberPayload(editedMember)

      if (creatingMember) {
        const { data: created, error } = await memberService.createMember(updatedData)
        if (error || !created) {
          setMessage({ type: 'error', text: `Failed to create member: ${error?.message || 'Unknown error'}` })
          return
        }

        if (selectedImageFile) {
          const { data: pictureUrl, error: uploadError } = await memberService.uploadProfilePicture(
            String(created.id), selectedImageFile
          )
          if (uploadError || !pictureUrl) {
            setMessage({ type: 'error', text: `Member created but picture upload failed: ${uploadError?.message || 'Unknown error'}` })
          } else {
            const { data: withPicture } = await memberService.updateMember(created.id, { Picture: pictureUrl })
            if (withPicture) {
              setAllMembers((prev) => [withPicture, ...prev])
              setViewedMember(withPicture)
              setCreatingMember(false)
              setEditing(false)
              setShowMemberEditorModal(false)
              setEditedMember(null)
              setSelectedImageFile(null)
              setMessage({ type: 'success', text: 'Member created successfully!' })
              setTimeout(() => setMessage(null), 3000)
              return
            }
          }
        }

        setAllMembers((prev) => [created, ...prev])
        setViewedMember(created)
        setCreatingMember(false)
        setEditing(false)
        setShowMemberEditorModal(false)
        setEditedMember(null)
        setSelectedImageFile(null)
        setMessage({ type: 'success', text: 'Member created successfully!' })
        setTimeout(() => setMessage(null), 3000)
        return
      }

      if (!viewedMember) return

      if (selectedImageFile) {
        const existingUrl = typeof viewedMember.Picture === 'string' ? viewedMember.Picture : undefined
        const { data: pictureUrl, error: uploadError } = await memberService.uploadProfilePicture(
          String(viewedMember.id), selectedImageFile, existingUrl
        )
        if (uploadError || !pictureUrl) {
          setMessage({ type: 'error', text: `Failed to upload picture: ${uploadError?.message || 'Unknown error'}` })
          return
        }
        updatedData.Picture = pictureUrl
      }

      const { data: updatedMember, error: updateError } = await memberService.updateMember(viewedMember.id, updatedData)
      if (updateError || !updatedMember) {
        setMessage({ type: 'error', text: `Failed to update profile: ${updateError?.message || 'Unknown error'}` })
        return
      }

      setViewedMember(updatedMember)
      if (viewedMember.id === member?.id) setMember(updatedMember)
      setAllMembers((prev) => prev.map((m) => (m.id === updatedMember.id ? updatedMember : m)))

      setMessage({ type: 'success', text: 'Profile updated successfully!' })
      setEditing(false)
      setShowMemberEditorModal(false)
      setEditedMember(null)
      setSelectedImageFile(null)
      setTimeout(() => setMessage(null), 3000)
    } finally {
      setSaving(false)
    }
  }, [creatingMember, editedMember, member, selectedImageFile, viewedMember, setAllMembers])

  const handleProfileTabSelected = useCallback(() => {
    setViewedMember(member)
    setEditing(false)
    setShowMemberEditorModal(false)
    setEditedMember(null)
    setSelectedImageFile(null)
    setCreatingMember(false)
    router.push(TAB_ROUTES.profile)
  }, [member, router])

  const handleTabChange = useCallback((tab: DashboardTab) => {
    if (tab === 'profile') {
      handleProfileTabSelected()
      return
    }

    if (tab === 'admin-access' && !showAdminAccessTab) {
      router.push(TAB_ROUTES.home)
      return
    }

    if (tab === 'coffee-chats-admin' && !canManageCoffeeChats) {
      router.push(TAB_ROUTES['coffee-chats'])
      return
    }

    if (tab === 'nft-approvals' && !showNftApprovalsTab) {
      router.push(TAB_ROUTES['nft-status'])
      return
    }

    router.push(TAB_ROUTES[tab])
  }, [router, showNftApprovalsTab, showAdminAccessTab, canManageCoffeeChats, handleProfileTabSelected])

  const prefetchMembers = membersResource.prefetch
  const prefetchTabData = useCallback((tab: DashboardTab) => {
    if (!member) return
    if (tab === 'members' || tab === 'stats' || tab === 'attendance') prefetchMembers()
    if (tab === 'events') prefetchEvents()
  }, [member, prefetchEvents, prefetchMembers])

  const canViewRemovedMembers = effectiveIsBoardMember || effectiveHasSpecialAccess

  const {
    boardMembers,
    coreMembers,
    exCoreAdvisors,
    exCoreAlumni,
    exCoreHonorary,
    exCoreOthers,
    filteredMembers,
    membersVisibleByRole,
    otherMembers,
    uniqueDepartments,
    uniqueRoles,
    uniqueStatuses,
  } = useMembersDirectory(allMembers, canViewRemovedMembers, {
    departmentFilter,
    roleFilter,
    searchQuery,
    statusFilter,
  })

  const stats = useDashboardStats(membersVisibleByRole)

  const sections = useProfileSections(viewedMember)

  return {
    routeDataLoading: membersResource.loading || eventsLoading,
    routeDataError: ['members', 'stats', 'attendance'].includes(routeTab) ? membersResource.error : routeTab === 'events' ? eventsError : null,
    retryRouteData: routeTab === 'events' ? retryEvents : membersResource.retry,
    activeTab,
    boardMembers,
    canEditField,
    canEditMember,
    canManageCoffeeChats,
    canManageNftRequests,
    coreMembers,
    creatingMember,
    departmentFilter,
    editedMember,
    editing,
    effectiveHasSpecialAccess,
    effectiveCanManageBoardTools,
    events,
    exCoreAdvisors,
    exCoreAlumni,
    exCoreHonorary,
    exCoreOthers,
    filteredMembers,
    formatEventDate,
    formatEventTime,
    forceMemberView,
    getPictureUrl,
    handleAddMember,
    handleBackToMyProfile,
    handleCancel,
    handleEditClick,
    handleEditOtherMember,
    handleCreateExternalEvent,
    handleEventRegistration,
    handleUpdateExternalEvent,
    handleUploadExternalEventImage,
    handleInputChange,
    handleProfileTabSelected,
    handleSave,
    handleSignOut,
    handleTabChange,
    handleTitleClick,
    prefetchTabData,
    handleViewParticipants,
    handleToggleInterest,
    handleViewInterestedMembers,
    hasSpecialAccess,
    member,
    canUseMemberViewToggle: hasSpecialAccess || isDashboardMemberAdmin(member),
    membersVisibleByRole,
    message,
    interestedMembers,
    interestedMembersLoading,
    interestedModalTitle,
    modalEventTitle,
    otherMembers,
    participants,
    participantsLoading,
    roleFilter,
    saving,
    savingEvent,
    searchQuery,
    sections,
    setDepartmentFilter,
    setEditedMember,
    setForceMemberView,
    setRoleFilter,
    setSearchQuery,
    setSelectedImageFile,
    setShowInterestedModal,
    setShowParticipantsModal,
    setStatusFilter,
    showInterestedModal,
    showLinkAnalyticsTab,
    showMemberEditorModal,
    showAdminAccessTab,
    showGrantAdminTab,
    showNewsletterTab,
    showYearbookAdminTab,
    showRecruitingTab,
    canManageRecruiting,
    recruitingBookingUrl,
    setRecruitingBookingUrl,
    showNftApprovalsTab,
    showParticipantsModal,
    stats,
    statusFilter,
    uniqueDepartments,
    uniqueRoles,
    uniqueStatuses,
    uploadingEventImage,
    viewedMember,
  }
}
