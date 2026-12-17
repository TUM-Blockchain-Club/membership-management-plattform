import { requestPictureWall } from './pictureWall'
import { supabase } from './supabase'
import type { Member } from './types/database.types'

const MEMBER_PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MEMBER_PICTURE_MAX_BYTES = 5 * 1024 * 1024

export const memberService = {
  getAllMembers: async () => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .order('Name', { ascending: true })
    
    return { data, error }
  },

  getMemberById: async (id: number) => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .eq('id', id)
      .single()
    
    return { data, error }
  },

  getMemberByEmail: async (email: string) => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .ilike('TBC Email', email)
      .maybeSingle()
    
    return { data, error }
  },

  getActiveMembers: async () => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .eq('Status', 'Active')
      .order('Name', { ascending: true })
    
    return { data, error }
  },

  getMembersByDepartment: async (department: string) => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .eq('Department', department)
      .eq('Status', 'Active')
      .order('Name', { ascending: true })
    
    return { data, error }
  },

  getMembersByRole: async (role: string) => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .eq('Role', role)
      .order('Name', { ascending: true })
    
    return { data, error }
  },

  createMember: async (member: Partial<Member>) => {
    const { data, error } = await supabase
      .from('members_main')
      .insert(member)
      .select()
      .single()
    
    return { data, error }
  },

  updateMember: async (id: number, updates: Partial<Member>) => {
    const { data, error } = await supabase
      .from('members_main')
      .update(updates)
      .eq('id', id)
      .select()
      .single()

    // A new picture gets the shared wall behind it in the background (docs/architecture/member-picture-wall.md).
    if (!error && updates.Picture) requestPictureWall(id)

    return { data, error }
  },

  deleteMember: async (id: number) => {
    const { error } = await supabase
      .from('members_main')
      .delete()
      .eq('id', id)
    
    return { error }
  },

  uploadProfilePicture: async (userId: string, file: File, existingPictureUrl?: string) => {
    // The cropper already produces a JPEG of at most 800px; this guards every
    // other path. Mirrors supabase/migrations/2026-12-10_01_member_pictures_limits.sql.
    if (!MEMBER_PICTURE_TYPES.includes(file.type)) {
      return { data: null, error: new Error('Profile photos must be JPEG, PNG or WebP.') }
    }
    if (file.size > MEMBER_PICTURE_MAX_BYTES) {
      return { data: null, error: new Error('Profile photos must be smaller than 5 MB.') }
    }

    let fileName: string
    const fileExt = file.name.split('.').pop()
    
    if (existingPictureUrl && typeof existingPictureUrl === 'string') {
      const urlParts = existingPictureUrl.split('/')
      const lastPart = urlParts[urlParts.length - 1].split('?')[0]
      
      if (lastPart && lastPart.includes('.')) {
        fileName = lastPart
      } else {
        fileName = `${userId}.${fileExt}`
      }
    } else {
      fileName = `${userId}.${fileExt}`
    }
    
    const { error } = await supabase.storage
      .from('member-pictures')
      .upload(fileName, file, {
        cacheControl: '1209600',
        upsert: true
      })
    
    if (error) return { data: null, error }
    
    const { data: { publicUrl } } = supabase.storage
      .from('member-pictures')
      .getPublicUrl(fileName)
    
    const urlWithCacheBuster = `${publicUrl}?t=${Date.now()}`
    
    return { data: urlWithCacheBuster, error: null }
  },

  deleteProfilePicture: async (userId: string) => {
    const { data: files, error: listError } = await supabase.storage
      .from('member-pictures')
      .list()
    
    if (listError || !files || files.length === 0) {
      return { error: listError }
    }
    
    const typedFiles = files as Array<{ name: string }>
    const userFiles = typedFiles.filter((file) => file.name.startsWith(`${userId}-`))
    const filePaths = userFiles.map((file) => file.name)
    
    if (filePaths.length === 0) return { error: null }
    
    const { error } = await supabase.storage
      .from('member-pictures')
      .remove(filePaths)
    
    return { error }
  },

  searchMembers: async (searchTerm: string) => {
    const { data, error } = await supabase
      .from('members_main')
      .select('*')
      .or(`Name.ilike.%${searchTerm}%,"TBC Email".ilike.%${searchTerm}%`)
      .order('Name', { ascending: true })
    
    return { data, error }
  },
}
