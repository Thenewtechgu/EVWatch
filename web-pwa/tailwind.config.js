/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      keyframes: {
        "fire-pulse": {
          "0%, 100%": { opacity: "1", transform: "scale(1)" },
          "50%": { opacity: "0.45", transform: "scale(0.99)" },
        },
      },
      animation: {
        "fire-pulse": "fire-pulse 1.1s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
