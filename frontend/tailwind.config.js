/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Crisp neutral-warm ground, flat white surfaces, hairline rules
        canvas: '#F4F4F2',
        card: '#FFFFFF',
        hairline: '#DCDBD6',
        well: '#ECEBE7',
        // Forest charcoal: primary actions & active nav
        ink: { DEFAULT: '#1C2E26', hover: '#263D33', soft: '#E8EAE7' },
        // Sage green: verified / normal states only
        sage: { DEFAULT: '#2F6F4E', deep: '#24583D', tint: '#EBF3EE', wash: '#F3F7F4' },
        // Terracotta amber: warnings, >55°C heat, lid-open interlocks only
        terracotta: { DEFAULT: '#C25E1A', deep: '#9A4812', tint: '#F9ECE3', wash: '#FCF5F0' },
        // Neutral slate grays
        muted: { DEFAULT: '#5F6461', light: '#666B68' },
        // Status strip
        demo: { bg: '#F9ECE3', text: '#9A4812', rule: '#EBCAB3' },
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontSize: {
        '2xs': ['11px', '15px'],
      },
      borderRadius: {
        panel: '6px',
        control: '4px',
      },
      boxShadow: {
        overlay: '0 16px 40px -16px rgba(20, 25, 22, 0.24), 0 1px 3px rgba(20, 25, 22, 0.08)',
        menu: '0 8px 20px -8px rgba(20, 25, 22, 0.18), 0 1px 2px rgba(20, 25, 22, 0.06)',
      },
    },
  },
  plugins: [],
};
