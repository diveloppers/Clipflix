/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingIncludes: {
    '/api/start': ['./pipeline/**/*', './remotion-bundle/**/*', './lib/remotionRenderScript.mjs'],
  },
};
export default nextConfig;
