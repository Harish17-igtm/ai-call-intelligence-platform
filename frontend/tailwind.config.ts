import type { Config } from "tailwindcss";
import forms from "@tailwindcss/forms";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        ink: "var(--ui-text, #172554)",
        canvas: "var(--ui-canvas, #f5f7fb)",
        line: "var(--ui-line, #e6eaf0)",
        brand: {
          50: "var(--ui-brand-50, #eff6ff)",
          100: "var(--ui-brand-100, #dbeafe)",
          600: "var(--ui-brand-600, #2563eb)",
          700: "var(--ui-brand-700, #1d4ed8)",
        },
      },
      boxShadow: { soft: "var(--ui-shadow-soft, 0 8px 28px rgba(15, 23, 42, 0.05))" },
    },
  },
  plugins: [forms],
};

export default config;
