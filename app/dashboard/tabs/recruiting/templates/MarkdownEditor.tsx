'use client'

// The only module that imports @uiw/react-md-editor. RecruitingTemplatesPage loads it with
// next/dynamic (ssr: false), so the editor and its CSS ship only with /recruiting/templates.
// The `nohighlight` build skips the Prism syntax highlighter; the email preview is ours
// (rendered with renderEmail), so the editor's own preview pane is turned off.
import MDEditor, { commands } from '@uiw/react-md-editor/nohighlight'
import './markdown-editor.css'

const TOOLBAR = [
  commands.bold,
  commands.italic,
  commands.divider,
  commands.link,
  commands.quote,
  commands.divider,
  commands.unorderedListCommand,
  commands.orderedListCommand,
]

export type MarkdownEditorProps = {
  id: string
  value: string
  onChange: (value: string) => void
  readOnly: boolean
  colorMode: 'light' | 'dark'
  height: number
  invalid?: boolean
  describedBy?: string
  maxLength?: number
}

export default function MarkdownEditor({ id, value, onChange, readOnly, colorMode, height, invalid, describedBy, maxLength }: MarkdownEditorProps) {
  return (
    <div data-color-mode={colorMode}>
      <MDEditor
        className="recruiting-md-editor"
        data-readonly={readOnly ? 'true' : 'false'}
        value={value}
        onChange={(next) => onChange(next ?? '')}
        preview="edit"
        commands={readOnly ? [] : TOOLBAR}
        extraCommands={[]}
        hideToolbar={readOnly}
        height={height}
        minHeight={200}
        visibleDragbar={!readOnly}
        highlightEnable={false}
        defaultTabEnable={false}
        textareaProps={{
          id,
          readOnly,
          maxLength,
          spellCheck: true,
          placeholder: readOnly ? undefined : 'Write the email in Markdown…',
          'aria-invalid': invalid || undefined,
          'aria-describedby': describedBy,
        }}
      />
    </div>
  )
}
