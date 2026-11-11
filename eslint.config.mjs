import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', '.superpowers/', '*.vsix'] },
  ...tseslint.configs.recommended,
);
