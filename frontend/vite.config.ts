import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app talks to the backend directly at VITE_API_URL (default http://localhost:8000).
// Make sure the backend allows CORS from http://localhost:5173.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
