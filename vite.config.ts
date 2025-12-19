import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
const proxyUrl = process.env.VITE_REACT_PROXY_URL;
// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': proxyUrl || 'http://localhost:3000',
    },
  },
})
