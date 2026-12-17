# Member picture wall

Every member picture shows the person in front of the same off-white wall (the onboarding-weekend wall). New
uploads get this automatically: the member's own photo is saved first, and a minute or so later the platform
swaps in the same photo on the wall. If anything goes wrong the member simply keeps what they uploaded.

The first 126 pictures were processed offline in December 2026 (122 older pictures, the board member's own, and
three that were missing). This document describes the automatic version for new uploads.

## Flow

1. The browser saves the picture as before: it uploads to `member-pictures` and sets `members_main."Picture"`
   (`memberService.uploadProfilePicture`, `memberService.updateMember`).
2. `updateMember` sees a `Picture` in the update and calls `requestPictureWall(memberId)`
   (`lib/pictureWall.ts`). It is fire and forget and can never fail a profile save.
3. `POST /api/member-pictures/wall` (`app/api/member-pictures/wall/route.ts`) checks that the caller is that
   member or a board member (`canManageBoardTools`), claims a job in `member_picture_jobs` and answers `202`.
   The work continues after the response with `after()`; the route has `maxDuration = 300`.
4. `runPictureWallJob` (`lib/server/picture-wall/job.ts`) reads the member's **current** picture from the
   database (the client never sends a URL), downloads that object from storage, runs the pipeline, uploads the
   result as a **new** object `<id>-wall-<timestamp>.jpg` and sets `Picture` to it **only if `Picture` is still
   exactly the value it started from** (`update ... where id = ? and "Picture" = <value read>`). If the member
   uploaded something else meanwhile, the result is thrown away.
5. The member's own upload is never overwritten, so it can be restored: the job row keeps `source_url`.

## Pipeline (`lib/server/picture-wall/`)

| File | Role |
| --- | --- |
| `pipeline.ts` | `renderWallPicture`: decode, ask the model, cut out, blend, check. The model call is injected (tests never spend money). |
| `openai.ts` | The one OpenAI request (`/v1/images/edits`, model `gpt-image-2.6-sunburst`, 1024x1024, quality `low`, about 3 cents). Retries rate limits, classifies "out of budget", scrubs key-shaped text from errors. |
| `matte.ts` | Person cut-out from the **AI image alone**: its wall is flat, so the wall colour is fitted from the border and the person is whatever differs from it. No ML model, no native add-ons, nothing to download. |
| `blend.ts` | Original person pixels inside, AI wall and outline outside, wall colour locked to the shared plate. |
| `imageMath.ts` | Float blur, min/max filters, connected regions on typed arrays (no extra dependency beyond `sharp`). |
| `imaging.ts` | `sharp` decode (EXIF rotation, transparency on white, sRGB, long edge at most 1200 px), resize and JPEG encode (quality 92, 4:4:4). |
| `wallPlate.ts` | The shared wall colour and light, a 64x64 sample embedded as base64 (the blend only uses it after a very wide blur). |
| `wallCheck.ts` | `isOnWall`: a picture whose border already matches the wall is skipped without an AI call. |
| `storagePath.ts` | Maps a stored URL to an object name (only our own bucket, only plain file names) and names new files. |
| `job.ts` | Claim, limits, run, swap, job row. |
| `access.ts` | Who may start a run. |

How the blend works, in short: the AI image supplies the wall and the outline (hair strands, edges). The wall in the
AI image is first moved onto the plate colour so every member has the same wall. The person's "core" (where the
cut-out says person, eroded a little) keeps the member's exact pixels. The AI outline is tone-matched to the
original so there is no bright rim. Near the outline, where the two images disagree by a lot (old background
between strands), the AI wall wins. The blend is a TypeScript port of the offline script; on all 126 stored
pictures it differs from that script by 0.7 of an 8-bit level at most on average, and from the pictures that
were reviewed by eye by 0.7 on average (1.2 at the 95th percentile; the worst, 3.0, is a picture whose black
scan corner had been filled by hand).

### Why the cut-out comes from the AI image

The offline run used Apple Vision for the person cut-outs, which does not exist on Vercel. Segmentation models
for Node (onnxruntime with MODNet or similar) were rejected: a native runtime plus a 40-170 MB model against the
250 MB function bundle, a model download at cold start, and licences that are unclear or copyleft (for example
imgly is AGPL). Because the AI image has a flat wall, a plain colour fit does the job (median IoU against Apple
Vision's cut-out of the same image: 0.986, worst 0.951). Two outputs are used: a solid person region and a soft
coverage that stays 0 on the wall between hair strands. Using the solid region alone left a grey halo around hair.

Trade-off: there is no independent cut-out of the member's original photo, so a patch of old background that the
AI failed to replace cannot be seen directly. The checks below catch the usual failures (person moved or
redrawn, wall not flat, nothing found), and the original upload is kept.

## Quality checks

An AI edit is rejected (the member keeps the upload, the job is recorded as `rejected` with the numbers) unless:

| Check | Limit | Seen on the 126 offline pictures |
| --- | --- | --- |
| person share of the frame | 0.12 to 0.85 | 0.33 to 0.70 |
| safe inner part of the person | at least 5% of the frame | 23% to 59% |
| flat wall (far-from-person pixels within 14 levels of the wall) | at least 90% | 100% |
| drift: how much the AI redrew the person's inner pixels | at most 25 levels | 2.5 to 14.8 |
| mismatch: inner pixels the AI changed by more than 48 levels | at most 15% | 0% to 9.5% |
| inner pixels the blend changed | at most 60% | 0% to 36% |
| person pixels kept exactly | at least 25% | 42% to 93% |

Measured by shifting real AI results sideways, the drift and mismatch limits catch an edit that moved or resized the
person by about 2% or more. Synthetic tests cover the failure paths (`tests/picture-wall.spec.ts`); no real member
photo is in the repository.

## Limits, cost and safety

- About 3.3 cents per run. Limits (`PICTURE_WALL_LIMITS` in `job.ts`): 3 runs per member per 24 hours, 60 runs per day
  in total (skipped runs do not count), one running job per member (unique index), and a 6 hour pause after OpenAI
  reports that the budget is used up. The OpenAI project also has its own spending cap, which is the real ceiling.
- A job still `processing` after 10 minutes counts as crashed and no longer blocks the member.
- A picture that is already on the wall (`isOnWall`), the same bytes that were rejected before, files over 15 MB,
  and anything that is not an image of at least 64 px are skipped before any AI call.
- Only files in our own `member-pictures` bucket are read (plain object names, no folders, no `..`), through the
  service-role storage client: the server never fetches a URL it was given.
- `OPENAI_API_KEY` is server-only and read in `job.ts` only. It is sent as a bearer header, never logged, and
  error text is scrubbed of anything key-shaped before it is stored.
- Set `PICTURE_WALL_ENABLED=false` (or remove `OPENAI_API_KEY`) to switch the feature off; saving pictures is
  unaffected.

## Setup

1. Apply `supabase/migrations/2026-12-11_01_member_picture_wall.sql` (creates `member_picture_jobs`; safe to re-run).
2. Set `OPENAI_API_KEY` in the Vercel project (Production and Preview). Without it the route answers
   `{ "status": "skipped", "reason": "disabled" }`.
3. Pictures still show the upload until the job finishes; a page reload shows the new one.

## Operating it

- Recent runs: `select member_id, status, reason, cost_usd, created_at from member_picture_jobs order by created_at desc;`
- Spend: `select sum(cost_usd) from member_picture_jobs;`
- A member was rejected and wants the wall anyway: they can upload the photo again from a slightly different crop
  (same bytes are not retried), or a board member can run the offline script.
- Restore a member's own photo: set `Picture` back to the job's `source_url` (the file is still in storage).
- Old `-wall-` files from earlier runs stay in storage (about 150 KB each). Delete them by hand if it ever matters.
- Not verified on Vercel itself: the pipeline was run locally against all stored pictures and, with the real API,
  on one real photo. First production run: check the function log line `[picture-wall]` and the job row.
