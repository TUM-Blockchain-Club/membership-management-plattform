/** Opens an Access Management tab. The tab lives in the URL hash. */
export function showTab(value: string) {
  // Replaces the entry, so switching tabs does not fill the back button's history.
  window.history.replaceState(null, '', `#${value}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}
