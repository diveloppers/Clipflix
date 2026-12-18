/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingIncludes: {
    '/api/start': [
      './pipeline/**/*',
      './remotion-bundle/**/*',
      './lib/remotionRenderScript.mjs',
      './lib/remotionSchema.mjs',
      './lib/remotionOptions.mjs',
      './node_modules/zod/**/*',
    ],
    '/api/remotion/self-test': [
      './remotion-bundle/**/*',
    ],
  },
};
export default nextConfig;
