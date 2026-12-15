/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingIncludes: { '/api/start': ['./pipeline/**/*'] },
};
export default nextConfig;
