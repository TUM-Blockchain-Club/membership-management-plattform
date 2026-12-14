import type { NextConfig } from "next";

// Member, event and newsletter images live in public Supabase Storage buckets.
// Allowlisting them lets `/_next/image` serve resized WebP copies (see lib/images.ts).
const supabaseHostname = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname : null
  } catch {
    return null
  }
})()

const cvWorker = ['./scripts/recruiting-cv/process.py', './scripts/recruiting-cv/install.sh']

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_RECRUITING_PREVIEW: String(process.env.VERCEL_ENV === 'preview') },
  experimental: {
    optimizePackageImports: ['lucide-react', 'date-fns'],
  },
  // NFT artwork fonts are loaded by fontconfig (native), so tracing cannot see them.
  outputFileTracingIncludes: {
    '/api/cron/recruiting/*': cvWorker,
    '/api/recruiting/applications/*/cv': cvWorker,
    '/api/nft-requests/**/*': ['./lib/server/fonts/**/*'],
  },
  allowedDevOrigins: ['178.105.221.156'],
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
        ? [{ protocol: 'https' as const, hostname: supabaseHostname, port: '', pathname: '/storage/v1/object/public/**' }]
        : []),
    ],
  },
};

export default nextConfig;
