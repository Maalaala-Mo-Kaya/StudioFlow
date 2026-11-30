import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
// Two builds from one source: the staff app (default mode -> dist/, published to pb_public/ and
// served by PocketBase on the staff port 8091) and the kiosk (`--mode kiosk` -> dist-kiosk/,
// published to pb_public_kiosk/ and served by scripts/client-gateway.cjs on the client port 8090).
// A third build, `--mode owner` -> owner/dist/, is the owner's website on Firebase Hosting
// (owner/firebase.json): the studio's figures, the cashier day close and the Excel files, which the
// owner sync on the studio PC (scripts/owner-sync) sends to Firebase.
export default defineConfig(({ mode }) => {
  const kiosk = mode === 'kiosk'
  const owner = mode === 'owner'
  return {
    plugins: [
      react(), tailwindcss(),
      babel({ presets: [reactCompilerPreset()] })
    ],
    define: {
      'import.meta.env.VITE_SURFACE': JSON.stringify(owner ? 'owner' : kiosk ? 'kiosk' : 'staff'),
    },
    // The owner's website needs only the icon (not the OCR engine or the staff manuals).
    publicDir: owner ? 'owner/public' : 'public',
    build: {
      outDir: owner ? 'owner/dist' : kiosk ? 'dist-kiosk' : 'dist',
    },
    server: {
      port: owner ? 5175 : kiosk ? 5174 : 5173,
      strictPort: true,
    },
  }
})
