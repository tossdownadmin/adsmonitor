/** @type {import('next').NextConfig} */
const nextConfig = {
  // SKILL.md files are read at runtime, so make sure Vercel ships them with every function.
  outputFileTracingIncludes: {
    '/**': ['./skills/**/*'],
  },
  // Setup screens moved under /settings; the daily brief screen was removed.
  async redirects() {
    return [
      { source: '/accounts', destination: '/settings/accounts', permanent: false },
      { source: '/skills', destination: '/settings/skills', permanent: false },
      { source: '/runs', destination: '/settings/sync-log', permanent: false },
      { source: '/access', destination: '/settings/access', permanent: false },
      { source: '/help', destination: '/settings/help', permanent: false },
      { source: '/brief', destination: '/', permanent: false },
    ];
  },
};

export default nextConfig;
