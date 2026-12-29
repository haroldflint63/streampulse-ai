import type { Config } from 'tailwindcss';

export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#0b0c10',
        panel: '#13151b',
        panel2: '#1b1e27',
        line: '#2a2e3a',
        ink: '#eceef4',
        ink2: '#aab0bf',
        ink3: '#8a91a3',
        accent: '#8b7cff', // purple: actions and the main series
        accent2: '#4aa8ff', // electric blue: links and what is selected
        good: '#3ecf9b',
        warn: '#f0b24a',
        bad: '#ff6b74',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(0, 0, 0, 0.4)',
        cardHover: '0 16px 40px rgba(0, 0, 0, 0.5)',
        glow: 'none',
      },
      animation: {
        'pulse-soft': 'pulseSoft 2.2s ease-in-out infinite',
        'rise-in': 'riseIn 240ms cubic-bezier(.2,.7,.2,1)',
        'fade-in': 'fadeIn 400ms ease-out',
      },
      keyframes: {
        pulseSoft: {
          '0%,100%': { opacity: '1' },
          '50%': { opacity: '0.55' },
        },
        riseIn: {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
