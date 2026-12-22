export default {
  input: {
    index: 'src/index.ts',
    host: 'src/host.ts',
    keeper: 'src/keeper.ts',
  },
  platform: 'node',
  // pi provides its own package to extensions; bundling a copy breaks its module mapping (docs/packages.md).
  external: [/^@earendil-works\//, /^node:/, /^typebox/],
  output: { dir: 'dist', format: 'esm', cleanDir: true },
};
