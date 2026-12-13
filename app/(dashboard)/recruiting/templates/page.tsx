import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { RecruitingNotice } from '@/app/dashboard/tabs/recruiting/settings/RecruitingNotice'
import { loadRecruitingTemplates, type RecruitingTemplatesData } from '@/app/dashboard/tabs/recruiting/templates/loadTemplates'
import { RecruitingTemplatesPage } from '@/app/dashboard/tabs/recruiting/templates/RecruitingTemplatesPage'
import { RECRUITING_TEMPLATE_KEYS, type RecruitingTemplateKey } from '@/lib/recruiting/constants'
import { getRecruitingAccess } from '@/lib/server/recruiting/access'
import { RecruitingSetupError } from '@/lib/server/recruiting/db'

export const metadata: Metadata = {
  title: 'Email Templates – TBC Member Portal',
}

export default async function Page({ searchParams }: { searchParams: Promise<{ template?: string | string[] }> }) {
  const { template } = await searchParams
  let access
  let data: RecruitingTemplatesData | undefined
  try {
    access = await getRecruitingAccess()
    if (access?.capabilities.access) data = await loadRecruitingTemplates(access.db)
  } catch (error) {
    if (error instanceof RecruitingSetupError) {
      return <RecruitingNotice kind="unavailable" title={error.message}>The IT team needs to finish the recruiting setup first.</RecruitingNotice>
    }
    throw error
  }
  if (!access) redirect('/signin')
  if (!access.capabilities.access || !data) {
    return (
      <RecruitingNotice kind="forbidden" title="Recruiting is for board members and recruiting helpers">
        Ask a board member to give you the recruiting role in Admin Access.
      </RecruitingNotice>
    )
  }

  const requested = Array.isArray(template) ? template[0] : template
  const initialKey: RecruitingTemplateKey = (RECRUITING_TEMPLATE_KEYS as readonly string[]).includes(requested ?? '')
    ? requested as RecruitingTemplateKey
    : RECRUITING_TEMPLATE_KEYS[0]

  return (
    <RecruitingTemplatesPage
      templates={data.templates}
      editors={data.editors}
      canEdit={access.capabilities.edit_templates}
      viewer={{ id: access.member.id, name: access.member.name }}
      initialKey={initialKey}
    />
  )
}
