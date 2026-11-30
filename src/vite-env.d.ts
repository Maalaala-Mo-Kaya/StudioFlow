/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `kiosk` for the client-port build, `owner` for the owner's website, `staff` otherwise (set by vite.config.ts from the mode). */
  readonly VITE_SURFACE: 'kiosk' | 'staff' | 'owner';
  /** Firebase web config of the owner's website (.env.owner; public values, not secrets). */
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  /** host:port of the Firestore emulator (tests). */
  readonly VITE_FIREBASE_EMULATOR?: string;
  /** host:port of the Auth emulator (tests). */
  readonly VITE_FIREBASE_AUTH_EMULATOR?: string;
  /** Client port (guest Wi-Fi, scripts/client-gateway.cjs). Default 8090. */
  readonly VITE_CLIENT_PORT?: string;
  /** Staff port (PocketBase). Default 8091. */
  readonly VITE_STAFF_PORT?: string;
  /** Full client-port address, when it isn't <this host>:<VITE_CLIENT_PORT>. */
  readonly VITE_CLIENT_URL?: string;
  /** Full PocketBase (staff) address, when it isn't the page origin / <this host>:<VITE_STAFF_PORT>. */
  readonly VITE_PB_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
