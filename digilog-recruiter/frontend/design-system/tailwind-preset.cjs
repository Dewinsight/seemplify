/* Seemplify Tailwind v3 preset. Source: design-system/suite/tailwind-preset.cjs.
 * Existing class names keep working; they resolve to the shared scale. */
const raised = 'var(--suite-shadow)';
const overlay = 'var(--suite-shadow-overlay)';

module.exports = {
  theme: {
    extend: {
      fontFamily: { sans: ['var(--suite-font)'], mono: ['var(--suite-font-mono)'] },
      fontWeight: { light: '400', extrabold: '700', black: '700' },
      borderRadius: {
        sm: 'var(--suite-radius-sm)',
        md: 'var(--suite-radius)',
        lg: 'var(--suite-radius)',
        xl: 'var(--suite-radius-lg)',
        '2xl': 'var(--suite-radius-lg)',
        '3xl': 'var(--suite-radius-lg)',
      },
      boxShadow: { sm: raised, DEFAULT: raised, md: raised, lg: raised, xl: overlay, '2xl': overlay },
      colors: {
        suite: {
          canvas: 'var(--suite-canvas)',
          surface: 'var(--suite-surface)',
          'surface-muted': 'var(--suite-surface-muted)',
          ink: 'var(--suite-ink)',
          muted: 'var(--suite-muted)',
          subtle: 'var(--suite-subtle)',
          line: 'var(--suite-line)',
          'line-strong': 'var(--suite-line-strong)',
          accent: 'var(--suite-accent)',
          'accent-soft': 'var(--suite-accent-soft)',
          positive: 'var(--suite-positive)',
          'positive-soft': 'var(--suite-positive-soft)',
          warning: 'var(--suite-warning)',
          'warning-soft': 'var(--suite-warning-soft)',
          danger: 'var(--suite-danger)',
          'danger-soft': 'var(--suite-danger-soft)',
        },
      },
    },
  },
};
