import { Agent } from 'node:http';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = Number(process.env.PORT ?? 8787);
// Reuse connections to the API. Without keep-alive every proxied request (the UI polls every few seconds) opens a new
// TCP connection that lingers in TIME_WAIT; on Windows thousands of those exhaust the 16k ephemeral ports and new
// connections start failing with ERR_CONNECTION_TIMED_OUT (seen 2026-12-15: 15k TIME_WAIT sockets).
const apiAgent = new Agent({ keepAlive: true, maxSockets: 32 });

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // Allow access through `tailscale serve` (private tailnet only); still bound to localhost.
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': { target: `http://127.0.0.1:${apiPort}`, agent: apiAgent },
      '/ws': { target: `ws://127.0.0.1:${apiPort}`, ws: true }
    }
  }
});
