import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: true, // bind 0.0.0.0 so phones/tablets on the same network can connect
    port: 5199,
  },
  preview: {
    host: true,
    port: 5199,
  },
});
