/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      { source: '/products/core-hr-onboarding', destination: '/products/people-transitions', permanent: true },
      { source: '/africa/:path*', destination: '/', permanent: true },
    ]
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'images.pexels.com',
      },
    ],
    domains: ['images.unsplash.com', 'images.pexels.com'],
  },
}

module.exports = nextConfig
