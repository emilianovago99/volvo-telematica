import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// En desarrollo, Vite hace de proxy hacia un backend local (uvicorn en :8000).
// En producción, nginx cumple ese rol (ver nginx/default.conf).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/ws": { target: "ws://127.0.0.1:8000", ws: true },
    },
  },
  build: {
    sourcemap: false,
    // Librerías en chunks propios: cambian poco, así que el navegador las conserva en caché entre despliegues
    // (nginx sirve /assets/ como immutable) y solo se descarga de nuevo el código de la app.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          // React aparte: lo usan todos los demás chunks (evita importaciones circulares con el de la app).
          if (/[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
          if (/[\\/](three|three-stdlib|@react-three|postprocessing|maath|camera-controls)[\\/]/.test(id)) return "vendor-3d";
          if (/[\\/](motion|framer-motion|motion-dom|motion-utils)[\\/]/.test(id)) return "vendor-motion";
          if (/[\\/](recharts|d3-[^\\/]+|victory-vendor)[\\/]/.test(id)) return "vendor-charts";
        },
      },
    },
  },
});
