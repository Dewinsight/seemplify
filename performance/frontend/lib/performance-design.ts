/** Performance-only design values shared by SSR CSS, Tailwind and Material UI. */
export const suiteFont = 'var(--suite-font)';

// The neutral and status colours repeat design-system/suite/suite.css, because
// Material UI needs real values. Change both together.
export const performancePalettes = {
  light: {
    canvas: '#efede7', surface: '#fffdfa', mutedSurface: '#f5f2ec',
    ink: '#191816', muted: '#5d584f', subtle: '#6d675f',
    line: '#d7d2c8', strongLine: '#8a8478', accent: '#0066cc', accentSoft: '#eaf3ff',
    actionInk: '#ffffff', positive: '#12705f', warning: '#955509', danger: '#b03a3a',
    chrome: 'rgba(255, 253, 250, .94)', shadow: '0 1px 3px rgba(20, 24, 40, .05)',
    overlayShadow: '0 8px 32px rgba(20, 24, 40, .14)',
  },
  dark: {
    canvas: '#0f0e13', surface: '#19171f', mutedSurface: '#141219',
    ink: '#f7f5fa', muted: '#aaa3b2', subtle: '#8f8899',
    line: '#302d38', strongLine: '#777081', accent: '#64a7ff', accentSoft: '#172c48',
    actionInk: '#071426', positive: '#36c69e', warning: '#e1a34e', danger: '#ef7777',
    chrome: 'rgba(25, 23, 31, .94)', shadow: '0 1px 3px rgba(0, 0, 0, .18)',
    overlayShadow: '0 8px 32px rgba(0, 0, 0, .38)',
  },
} as const;

function rgb(hex: string) {
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16)).join(' ');
}

function cssPalette(mode: keyof typeof performancePalettes) {
  const p = performancePalettes[mode];
  const aliases = {
    '--suite-canvas': p.canvas, '--suite-surface': p.surface, '--suite-surface-muted': p.mutedSurface,
    '--suite-ink': p.ink, '--suite-muted': p.muted, '--suite-subtle': p.subtle,
    '--suite-line': p.line, '--suite-line-strong': p.strongLine, '--suite-accent': p.accent,
    '--suite-accent-soft': p.accentSoft, '--suite-positive': p.positive, '--suite-warning': p.warning,
    '--suite-danger': p.danger, '--suite-action': p.accent, '--suite-action-ink': p.actionInk,
    '--suite-shadow': p.shadow, '--performance-chrome': p.chrome, '--performance-overlay-shadow': p.overlayShadow,
    '--background-rgb': rgb(p.canvas), '--foreground-rgb': rgb(p.ink), '--card-rgb': rgb(p.surface),
    '--muted-rgb': rgb(p.mutedSurface), '--muted-foreground-rgb': rgb(p.muted),
    '--border-rgb': rgb(p.line), '--input-rgb': rgb(p.strongLine), '--primary-rgb': rgb(p.accent),
    '--primary-foreground-rgb': rgb(p.actionInk), '--accent-rgb': rgb(p.accentSoft),
    '--danger-rgb': rgb(p.danger), '--positive-rgb': rgb(p.positive), '--warning-rgb': rgb(p.warning),
    '--background-start-rgb': rgb(p.canvas).replaceAll(' ', ', '),
    '--background-end-rgb': rgb(p.canvas).replaceAll(' ', ', '),
  };
  return Object.entries(aliases).map(([name, value]) => `${name}:${value}`).join(';');
}

// Deterministic, public constants only: stable before hydration and in every portal.
export const performanceCssTokens = `:root,[data-theme="light"]{color-scheme:light;${cssPalette('light')}}html.dark,[data-theme="dark"]{color-scheme:dark;${cssPalette('dark')}}`;
