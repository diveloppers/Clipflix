/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingIncludes: {
    '/api/start': [
      './pipeline/**/*',
      './remotion-bundle/**/*',
      './lib/remotionRenderScript.mjs',
      './lib/remotionSchema.mjs',
      './lib/remotionOptions.mjs',
      './lib/presenter.mjs',
      './lib/animationPlan.mjs',
      './lib/animationRender.mjs',
      './lib/animationSchema.mjs',
      './remotion/animation/vocab.mjs',
      './node_modules/zod/**/*',
    ],
    '/api/remotion/self-test': [
      './remotion-bundle/**/*',
    ],
  },
};
export default nextConfig;
