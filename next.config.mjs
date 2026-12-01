/** @type {import('next').NextConfig} */
const nextConfig = {
  // SKILL.md files are read at runtime, so make sure Vercel ships them with every function.
  outputFileTracingIncludes: {
    '/**': ['./skills/**/*'],
  },
};

export default nextConfig;
