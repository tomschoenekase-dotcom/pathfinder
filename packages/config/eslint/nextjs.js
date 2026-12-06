module.exports = {
  extends: ['./base.js', 'next/core-web-vitals'],
  rules: {
    // A button without a type submits its form; say which one is meant.
    'react/button-has-type': 'error',
  },
  overrides: [
    {
      files: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
      rules: { 'react/button-has-type': 'off' },
    },
  ],
}
