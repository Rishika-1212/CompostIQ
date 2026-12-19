/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Warm alabaster canvas, white cards, hairline borders
        canvas: '#F6F7F4',
        card: '#FFFFFF',
        hairline: '#E2E6DF',
        well: '#EFF2ED',
        // Deep forest ink: headings, primary buttons
        ink: { DEFAULT: '#1B332A', hover: '#24443A', soft: '#E7ECE9' },
        // Sage leaf: healthy / verified
        sage: { DEFAULT: '#4B7F6A', deep: '#3C6957', tint: '#E6F0EB', wash: '#F1F6F3' },
        // Terracotta amber: thermal / warning
        terracotta: { DEFAULT: '#D47B2B', deep: '#A65A17', tint: '#F8E6D4', wash: '#FCF4EC' },
        // Slate gray: body copy
        muted: { DEFAULT: '#5C6B64', light: '#7A877F' },
        // Mandatory demo banner
        demo: { bg: '#FEF3C7', text: '#92400E', rule: '#F3DD9B' },
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans Variable"', '"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontSize: {
        '2xs': ['11px', '16px'],
      },
      borderRadius: {
        panel: '14px',
        control: '9px',
      },
      boxShadow: {
        overlay: '0 24px 60px -20px rgba(27, 51, 42, 0.30), 0 2px 6px rgba(27, 51, 42, 0.06)',
        menu: '0 12px 32px -12px rgba(27, 51, 42, 0.22)',
      },
    },
  },
  plugins: [],
};
