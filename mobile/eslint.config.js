// https://docs.expo.dev/guides/using-eslint/
const { defineConfig, globalIgnores } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
const prettierConfig = require('eslint-config-prettier');

const LETTER = /\p{L}/u;
const TEXT_PROPS = new Set(['accessibilityLabel', 'accessibilityHint', 'placeholder', 'title', 'label']);
const RAW_COLOR = /^\s*(#[0-9a-f]{3,8}|(rgb|hsl)a?\(.*\))\s*$/i;

/**
 * Local rules (no extra dependency).
 * no-raw-ui-text: user-facing text must come from t(); flags JSX text with letters and
 * string literals in text-like props.
 * no-raw-color: colour values live only in src/theme (tokens); flags hex, rgb() and hsl()
 * literals anywhere else.
 */
const local = {
  rules: {
    'no-raw-ui-text': {
      meta: { type: 'problem', messages: { raw: 'User-facing text must go through t() (src/i18n).' } },
      create(context) {
        return {
          JSXText(node) {
            if (LETTER.test(node.value)) context.report({ node, messageId: 'raw' });
          },
          JSXAttribute(node) {
            const name = node.name && node.name.name;
            const value = node.value;
            if (
              TEXT_PROPS.has(name) &&
              value &&
              value.type === 'Literal' &&
              LETTER.test(String(value.value))
            ) {
              context.report({ node, messageId: 'raw' });
            }
          },
        };
      },
    },
    'no-raw-color': {
      meta: { type: 'problem', messages: { raw: 'Use a colour token from src/theme, not a raw colour.' } },
      create(context) {
        const check = (node, text) => {
          if (typeof text === 'string' && RAW_COLOR.test(text)) context.report({ node, messageId: 'raw' });
        };
        return {
          Literal(node) {
            check(node, node.value);
          },
          TemplateElement(node) {
            check(node, node.value && node.value.cooked);
          },
        };
      },
    },
  },
};

module.exports = defineConfig([
  globalIgnores(['dist/*', 'android/*', '.expo/*', 'src/api/generated/*', 'coverage/*']),
  expoConfig,
  prettierConfig,
  {
    plugins: { local },
    rules: {
      // logging goes through src/lib/log (redacting), never console directly.
      'no-console': 'error',
      // tokens only in expo-secure-store.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@react-native-async-storage/async-storage',
              message: 'Never store credentials in AsyncStorage; use expo-secure-store via src/auth.',
            },
            {
              name: 'openapi-fetch',
              message: 'Use the client from src/api; only src/api/client.ts creates it.',
            },
          ],
          patterns: [
            {
              group: ['**/api/generated/*', '**/generated/schema'],
              message: 'Import API types via src/api (Schemas), not the generated file directly.',
            },
          ],
        },
      ],
    },
  },
  {
    // src/api is the one place allowed to touch openapi-fetch and the generated schema.
    files: ['src/api/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // The offline read cache (item 13, D-M4-10) is the ONE file allowed to use AsyncStorage. It
    // stores only an allowlist of non-sensitive reads (never tokens, PIN-gated data or other
    // members' details) and is wiped on sign-out; see the file's own comment.
    files: ['src/lib/offlineCache.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // UI-only preferences (the eye toggle, D-UI-07): booleans about how the app is drawn, never
    // figures, tokens or PIN-gated data; reset on sign-out. See the file's own comment.
    files: ['src/lib/uiPreferences.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    files: ['app/**/*.tsx', 'src/**/*.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx'],
    rules: { 'local/no-raw-ui-text': 'error' },
  },
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    ignores: ['src/theme/**', '**/__tests__/**', '**/*.test.ts', '**/*.test.tsx'],
    plugins: { local },
    rules: { 'local/no-raw-color': 'error' },
  },
  {
    files: ['**/__tests__/**', '**/*.test.ts', '**/*.test.tsx', '**/*.test.js', 'jest.setup.js'],
    languageOptions: {
      globals: Object.fromEntries(
        ['describe', 'it', 'test', 'expect', 'jest', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll'].map(
          (g) => [g, 'readonly'],
        ),
      ),
    },
  },
  {
    files: ['scripts/**/*.{js,mjs}', 'plugins/**/*.js', '*.config.js'],
    languageOptions: {
      globals: {
        require: 'readonly',
        module: 'writable',
        __dirname: 'readonly',
        process: 'readonly',
        console: 'readonly',
      },
    },
    rules: { 'no-console': 'off' },
  },
]);
