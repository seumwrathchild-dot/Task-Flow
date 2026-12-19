import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      '.next/**/*',
      'node_modules/**/*',
      'public/vendor/**/*',
      'build/**/*',
      'examples/**/*',
      'supabase/**/*',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
