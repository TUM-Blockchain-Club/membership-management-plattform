# Plausible Tracking

The production site `plattform.tum-blockchain.com` loads the self-hosted Plausible tracker from the shared TBC Plausible instance:

```tsx
<Script
  defer
  data-domain="plattform.tum-blockchain.com"
  src="https://plausible.rbg.tum-blockchain.com/js/script.js"
  strategy="afterInteractive"
/>
```

The script is installed in `app/layout.tsx` so it is present across the App Router tree, including dashboard routes.

Verify locally after a build by inspecting rendered HTML or by checking the deployed page source for `plausible.rbg.tum-blockchain.com/js/script.js`.

## Web Vitals (real-user performance)

`components/shared/WebVitalsReporter.tsx` sends each visit's final LCP, CLS and INP as a `Web Vitals` custom event with three props:

| Prop | Values |
| --- | --- |
| `metric` | `LCP`, `CLS`, `INP` |
| `rating` | `good`, `needs-improvement`, `poor` (Google's thresholds) |
| `route` | the path with numeric and UUID segments replaced by `:id` |

No user data, query strings or identifiers are sent. To read it, add a custom-event goal named `Web Vitals` in Plausible, then break the goal down by `route`, `metric` and `rating`. A route passes when at least 75% of its visits are `good` for all three metrics. Plausible ignores events from localhost; set `NEXT_PUBLIC_LOG_WEB_VITALS=true` to log the same metrics to the console while developing.
