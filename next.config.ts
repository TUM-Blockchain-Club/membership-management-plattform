import type { NextConfig } from 'next'

// Member, event and newsletter images live in public Supabase Storage buckets.
// Allowlisting them lets `/_next/image` serve resized WebP copies (see lib/images.ts).
const supabaseHostname = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname : null
  } catch {
    return null
  }
})()

const nextConfig: NextConfig = {
  experimental: {
    optimizePackageImports: ['lucide-react', 'date-fns'],
  },
  // NFT artwork fonts are loaded by fontconfig (native), so tracing cannot see them.
  // lib/server/buildNftImage.ts reads its overlays, icons and wordmark from public/images.
  outputFileTracingIncludes: {
    '/api/nft-requests/**/*': ['./lib/server/fonts/**/*', './public/images/nft/**/*', './public/images/brand/**/*'],
  },
  allowedDevOrigins: ['178.105.221.156'],
  // The legacy /dashboard entry point now lives in the (dashboard) route group.
  async redirects() {
    return [{ source: '/dashboard', destination: '/home', permanent: false }]
  },
  // Brand images moved to public/images in December 2026. Keep the old public URLs
  // working for links outside this repository (sent emails, other sites, bookmarks).
  async rewrites() {
    return [
      { source: '/assets/tbc-logo.png', destination: '/images/brand/tbc-logo.png' },
      { source: '/assets/tbc-mark-white.svg', destination: '/images/brand/tbc-mark-white.svg' },
      { source: '/assets/style-reference.jpeg', destination: '/images/nft/style-reference.jpeg' },
      { source: '/tbc-wordmark.png', destination: '/images/brand/tbc-wordmark.png' },
    ]
  },
  images: {
    // Uploads get a new `?t=` URL when replaced, so optimized copies can be kept long.
    minimumCacheTTL: 2678400, // 31 days
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'hebbkx1anhila5yf.public.blob.vercel-storage.com',
        port: '',
        pathname: '/**',
      },
      ...(supabaseHostname
        ? [
            {
              protocol: 'https' as const,
              hostname: supabaseHostname,
              port: '',
              pathname: '/storage/v1/object/public/**',
            },
          ]
        : []),
    ],
  },
}

export default nextConfig
