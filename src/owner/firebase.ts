// Firebase for the owner's website (the `owner` build only). The studio PC's owner sync
// (scripts/owner-sync) writes; this site only reads, and asks for files for other dates.
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth';
import {
  addDoc, collection, connectFirestoreEmulator, deleteDoc, doc, getDoc, initializeFirestore, onSnapshot, orderBy, query, serverTimestamp,
} from 'firebase/firestore';
import type { OwnerFileInfo, OwnerRequest, OwnerRequestKind, OwnerStatus, OwnerSummary } from './ownerTypes';

const app = initializeApp({
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
});
const auth = getAuth(app);
const db = initializeFirestore(app, { ignoreUndefinedProperties: true });
if (import.meta.env.VITE_FIREBASE_AUTH_EMULATOR) connectAuthEmulator(auth, `http://${import.meta.env.VITE_FIREBASE_AUTH_EMULATOR}`, { disableWarnings: true });
if (import.meta.env.VITE_FIREBASE_EMULATOR) {
  const [host, port] = import.meta.env.VITE_FIREBASE_EMULATOR.split(':');
  connectFirestoreEmulator(db, host, Number(port));
}

export const watchUser = (onUser: (user: User | null) => void) => onAuthStateChanged(auth, onUser);

/** Signs in; returns a message the owner can act on when it fails. */
export async function signInOwner(email: string, password: string) {
  try {
    await signInWithEmailAndPassword(auth, email.trim(), password);
    return '';
  } catch (error) {
    const code = String((error as { code?: string })?.code || '');
    if (code === 'auth/network-request-failed') return 'No internet connection. Check it and try again.';
    if (code === 'auth/too-many-requests') return 'Too many tries. Wait a few minutes, then try again.';
    if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email'].includes(code)) return 'Wrong email or password.';
    return 'Could not sign in. Try again.';
  }
}
export const signOutOwner = () => signOut(auth);

const denied = (error: unknown) => (error as { code?: string })?.code === 'permission-denied';
const failMessage = (error: unknown) => denied(error)
  ? 'This account may not see the studio\'s figures. Ask for it to be added as an owner account.'
  : 'Could not reach the studio\'s figures. Check your internet connection.';

export function watchSummary(onSummary: (summary: OwnerSummary | null) => void, onError: (message: string) => void) {
  return onSnapshot(doc(db, 'owner', 'summary'), (snapshot) => {
    if (!snapshot.exists()) { onSummary(null); return; }
    try { onSummary(JSON.parse(String(snapshot.data().json)) as OwnerSummary); } catch { onError('The figures could not be read. Reload the page.'); }
  }, (error) => onError(failMessage(error)));
}

export function watchStatus(onStatus: (status: OwnerStatus | null) => void) {
  return onSnapshot(doc(db, 'owner', 'status'), (snapshot) => onStatus(snapshot.exists() ? snapshot.data() as OwnerStatus : null), () => {});
}

export function watchFiles(onFiles: (files: OwnerFileInfo[]) => void, onError: (message: string) => void) {
  return onSnapshot(collection(db, 'ownerFiles'), (snapshot) => {
    onFiles(snapshot.docs.map((file) => file.data() as OwnerFileInfo));
  }, (error) => onError(failMessage(error)));
}

/** Puts a file's pieces back together. `onProgress` gets 0…1. */
export async function downloadFile(file: OwnerFileInfo, onProgress: (share: number) => void) {
  const parts: BlobPart[] = [];
  for (let n = 0; n < file.chunks; n++) {
    const piece = await getDoc(doc(db, 'ownerChunks', `${file.key}~${file.version}~${n}`));
    if (!piece.exists()) throw new Error('A newer copy of this file arrived while it was downloading. Download it again.');
    parts.push(new Uint8Array((piece.data().data as { toUint8Array: () => Uint8Array }).toUint8Array()));
    onProgress((n + 1) / file.chunks);
  }
  const blob = new Blob(parts, { type: file.mime });
  if (blob.size !== file.size) throw new Error('The file arrived incomplete. Download it again.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function watchRequests(onRequests: (requests: OwnerRequest[]) => void) {
  return onSnapshot(query(collection(db, 'ownerRequests'), orderBy('createdAt', 'desc')), (snapshot) => {
    onRequests(snapshot.docs.map((item) => {
      const data = item.data();
      return { ...data, id: item.id, createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? '' } as OwnerRequest;
    }));
  }, () => {});
}

export async function requestFile(kind: OwnerRequestKind, from: string, to: string) {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in again.');
  await addDoc(collection(db, 'ownerRequests'), { kind, from, to, status: 'new', createdAt: serverTimestamp(), by: user.uid });
}

export const removeRequest = (id: string) => deleteDoc(doc(db, 'ownerRequests', id));
