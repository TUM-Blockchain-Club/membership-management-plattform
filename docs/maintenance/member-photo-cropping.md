# Member photo cropping

## 2026-12-08

"Change photo" on the profile page and in the member editor opens a crop step before the picture is used.

- Library: [`react-easy-crop`](https://github.com/ValentinH/react-easy-crop) (MIT, about 7 kB gzipped, one small dependency). It handles drag, pinch, wheel, keyboard and a round mask. It was chosen over `react-image-crop` (smaller, but drag-a-rectangle rather than pan-and-zoom) and `cropperjs` (about twice the size).
- The cropper is loaded only when a member chooses a file.
- The stored file is a square JPEG of at most 800px (`lib/profile-photo.ts`). EXIF orientation is applied and transparency becomes white. Smaller selections are not upscaled.
- Nothing is uploaded until the profile is saved. Cancelling the crop keeps the current picture.
- HEIC/HEIF photos (the iPhone default) are accepted. Safari opens them itself. Other browsers convert them to JPEG with [`heic-to`](https://github.com/hoppergee/heic-to), a build of libheif that runs in a web worker. It is about 785 kB gzipped and is only downloaded when such a file is chosen. Nothing is sent to a server for conversion.
- `heic-to` and libheif are LGPL-3.0, unlike the MIT cropper. We use the package unmodified. Keep it updated: it decodes untrusted files, and it follows libheif releases.
- Other files the browser cannot decode show an error instead of opening the cropper.
- Only member profile photos convert HEIC. Yearbook, NFT portrait and Coffee Chat uploads are unchanged.
- The crop dialog does not zoom in when it opens: the library measures its box once on load, and a scaled box makes the saved crop differ from the preview.

Upload location, object naming and storage permissions are unchanged (`memberService.uploadProfilePicture`).

Also fixed: an unsaved photo is now discarded when another member is opened for editing, so it cannot be saved to the wrong member.
