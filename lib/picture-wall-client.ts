/**
 * Ask the server to put the shared wall behind a member's freshly saved picture.
 * Fire and forget: the picture is already saved and visible, the server swaps in the processed one a
 * minute or so later (or leaves the upload as it is), and nothing here may block or break a profile save.
 */
export function requestPictureWall(memberId: number): void {
  if (typeof window === 'undefined') return
  void fetch('/api/member-pictures/wall', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberId }),
    keepalive: true,
  }).catch(() => undefined)
}
