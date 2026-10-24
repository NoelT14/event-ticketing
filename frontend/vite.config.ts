import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Every API call in this app uses a relative path, and the dev server
      // forwards it to the backend. The browser therefore sees a single origin
      // in development, exactly as Nginx will provide in production (Phase 11).
      //
      // This is why the API configures no CORS: there is no cross-origin
      // request to permit. CORS only ever relaxes the browser's same-origin
      // policy, so adding it here would loosen security for no benefit.
      '/api': {
        // The browser tests point this at a backend of their own.
        target: process.env.API_TARGET ?? 'http://localhost:3000',
      },
    },
  },
});
