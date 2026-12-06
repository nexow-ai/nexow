// Correctness rules only: no stylistic rules, so linting never produces a reformat diff.
// Errors fail CI. Warnings are existing debt held by the --max-warnings ratchet in the
// `lint` script (package.json): lower that number as debt is paid, never raise it.
import withNuxt from './.nuxt/eslint.config.mjs'

export default withNuxt(
  {
    ignores: ['starter/**', 'desktop/**', 'extension/**', 'workers/**', 'agents/**', 'supabase/**', 'public/**', 'shared/widget-contract/generated.ts', 'app/types/database.types.ts']
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Style or conventions, not bugs.
      'import/first': 'off',
      'prefer-spread': 'off',
      '@typescript-eslint/no-dynamic-delete': 'off',
      '@typescript-eslint/unified-signatures': 'off',
      '@typescript-eslint/no-extraneous-class': 'off',
      '@typescript-eslint/consistent-type-imports': 'off',
      '@typescript-eslint/no-import-type-side-effects': 'off',
      '@typescript-eslint/no-invalid-void-type': 'off',
      'vue/attributes-order': 'off',
      'vue/attribute-hyphenation': 'off',
      'vue/html-self-closing': 'off',
      'vue/first-attribute-linebreak': 'off',
      'vue/require-default-prop': 'off', // typed optional props are undefined by design
      'vue/no-multiple-template-root': 'off', // Vue 3; no page transitions configured

      // Code execution from strings: every use must be a reviewed, commented exception.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',

      // Real smells with existing hits: warnings, paid down under the ratchet.
      'max-lines': ['warn', { max: 800, skipBlankLines: true, skipComments: true }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-useless-assignment': 'warn',
      'no-useless-escape': 'warn',
      'no-control-regex': 'warn', // intentional matches carry a disable comment
      'no-misleading-character-class': 'warn',
      'no-irregular-whitespace': 'warn',
      'preserve-caught-error': 'warn',
      'prefer-const': 'warn',
      'import/no-duplicates': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-unused-expressions': 'warn',
      '@typescript-eslint/no-unsafe-function-type': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-useless-constructor': 'warn',
      'vue/no-mutating-props': 'warn',
      'vue/no-dupe-keys': 'warn',
      'vue/no-required-prop-with-default': 'warn'
    }
  },
  {
    files: ['test/**'],
    // Tests evaluate generated widget code on purpose, and fakes are loosely typed.
    rules: { '@typescript-eslint/no-explicit-any': 'off', 'no-new-func': 'off' }
  },
  {
    // shared/ is imported by both app and server: it may only depend on itself.
    files: ['shared/**'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['vue', 'h3', '#imports', '#app', 'nitropack', '~/*', '~~/app/*', '~~/server/*', '**/app/*', '**/server/*'],
          message: 'shared/ must stay framework-free and may only import from shared/.'
        }]
      }]
    }
  }
)
