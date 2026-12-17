import 'grapesjs/dist/css/grapes.min.css'
import './grapesDark.css'


export const formatUpdatedAt = (value: string) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))

export const formatBytes = (value?: number) => {
  if (!value) return 'Unknown size'
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
