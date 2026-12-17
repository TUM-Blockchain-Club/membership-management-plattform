import 'server-only'

import { createAdapterRegistry, type AdapterRegistry } from '../registry'
import { accessManagementAdapter } from './access-management'
import { ghostAdapter } from './ghost'
import { githubAdapter } from './github'
import { googleWorkspaceAdapter } from './google-workspace'
import { mailgunAdapter } from './mailgun'
import { manualTaskAdapter } from './manual-task'
import { notionAdapter } from './notion'
import { pitchAdapter } from './pitch'
import { plausibleAdapter } from './plausible'
import { supabaseAdapter } from './supabase'
import { tallyAdapter } from './tally'
import { vaultwardenAdapter } from './vaultwarden'
import { vercelAdapter } from './vercel'
import { whatsappAdapter } from './whatsapp'

export const defaultAdapterRegistry: AdapterRegistry = createAdapterRegistry()

// Built-in adapters (14 total)
defaultAdapterRegistry.register(manualTaskAdapter)
defaultAdapterRegistry.register(githubAdapter)
defaultAdapterRegistry.register(vercelAdapter)
defaultAdapterRegistry.register(vaultwardenAdapter)
defaultAdapterRegistry.register(supabaseAdapter)
defaultAdapterRegistry.register(mailgunAdapter)
defaultAdapterRegistry.register(plausibleAdapter)
defaultAdapterRegistry.register(googleWorkspaceAdapter)
defaultAdapterRegistry.register(tallyAdapter)
defaultAdapterRegistry.register(notionAdapter)
defaultAdapterRegistry.register(whatsappAdapter)
defaultAdapterRegistry.register(ghostAdapter)
defaultAdapterRegistry.register(pitchAdapter)
defaultAdapterRegistry.register(accessManagementAdapter)

// Add new platform adapters below with a single registration line, e.g.:
// import { figmaAdapter } from "./figma"
// defaultAdapterRegistry.register(figmaAdapter)

export {
  accessManagementAdapter,
  ghostAdapter,
  githubAdapter,
  googleWorkspaceAdapter,
  mailgunAdapter,
  manualTaskAdapter,
  notionAdapter,
  pitchAdapter,
  plausibleAdapter,
  supabaseAdapter,
  tallyAdapter,
  vaultwardenAdapter,
  vercelAdapter,
  whatsappAdapter,
}
