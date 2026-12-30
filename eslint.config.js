import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'pacote-ha', 'gestao3d', 'dados', 'node_modules'] },
  ...tseslint.configs.recommended,
  { files: ['tela/**/*.{ts,tsx}'], ...reactHooks.configs.flat.recommended },
);
