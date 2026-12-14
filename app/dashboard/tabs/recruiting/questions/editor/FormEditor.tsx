'use client'

// The only module that imports @puckeditor/core at runtime. FormEditorPage loads it with
// next/dynamic (ssr: false), so Puck and its CSS ship only with /recruiting/questions/edit.
// `no-external.css` is Puck's stylesheet without the Inter web font from rsms.me; form-editor.css
// maps Puck's colour tokens onto the dashboard theme.
import { Puck, type Data } from '@puckeditor/core'
import '@puckeditor/core/no-external.css'
import './form-editor.css'
import type { EditorData } from '@/lib/recruiting/formEditorAdapter'
import { formEditorConfig } from './editorConfig'

export type FormEditorProps = {
  /** Read once on mount (Puck does not accept new data afterwards). */
  initialData: EditorData
  onChange: (data: EditorData) => void
}

export default function FormEditor({ initialData, onChange }: FormEditorProps) {
  return (
    <div className="recruiting-form-editor h-full" data-testid="form-editor">
      <Puck
        config={formEditorConfig}
        data={initialData as unknown as Data}
        onChange={(data) => onChange(data as unknown as EditorData)}
        headerTitle="Application form"
        // Saving is ours (validation + new version); Puck's own Publish button is not used.
        overrides={{ headerActions: () => <></> }}
        // Render the canvas in the page, not an iframe, so it uses the dashboard's Tailwind styles.
        iframe={{ enabled: false }}
        height="100%"
      />
    </div>
  )
}
