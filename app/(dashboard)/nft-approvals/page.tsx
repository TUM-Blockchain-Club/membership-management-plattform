import { redirect } from 'next/navigation'

export default function NftApprovalsPageRoute() {
  redirect('/nft-status?tab=approvals')
}
