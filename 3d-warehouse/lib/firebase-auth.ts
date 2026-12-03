'use client';

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  onIdTokenChanged,
  User,
} from 'firebase/auth';
import { getFirestore, doc, getDoc } from 'firebase/firestore';

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDUo8yzIcUAxNL8rMuSAaBhZBVhyYvkYm8',
  authDomain: 'hghub-20865.firebaseapp.com',
  projectId: 'hghub-20865',
  storageBucket: 'hghub-20865.firebasestorage.app',
  messagingSenderId: '258182779688',
  appId: '1:258182779688:web:69c2a7c111c0b1ae9df61d',
  measurementId: 'G-HTBWW8C0QD',
};

const app = getApps().length > 0 ? getApp() : initializeApp(FIREBASE_CONFIG);
export const auth = getAuth(app);
export const db = getFirestore(app);

let currentTokenMem: string | null = null;
let fetchInterceptorInstalled = false;

/**
 * Installs a window.fetch wrapper so all requests to internal /api/ routes
 * carry the in-memory Authorization: Bearer <idToken> header in addition to
 * the HttpOnly session cookie.
 */
export function installAuthFetchInterceptor() {
  if (typeof window === 'undefined' || fetchInterceptorInstalled) return;
  fetchInterceptorInstalled = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;

    const isInternalApi =
      urlStr.includes('/api/') &&
      (urlStr.startsWith('/') || urlStr.includes(window.location.origin));

    if (isInternalApi && currentTokenMem) {
      const headers = new Headers(init?.headers || {});
      if (!headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${currentTokenMem}`);
      }
      return originalFetch(input, { ...init, headers });
    }

    return originalFetch(input, init);
  };
}

/**
 * Syncs the verified ID token to an HttpOnly session cookie on the server
 * (never stored in localStorage or JS-accessible cookies).
 */
export async function setAuthCookie(token: string | null) {
  currentTokenMem = token;
  if (typeof window === 'undefined') return;
  installAuthFetchInterceptor();

  // Clean up any legacy client-side tokens
  try {
    localStorage.removeItem('HGS_ID_TOKEN');
    document.cookie = 'hgs_id_token=; Path=/; Max-Age=0; SameSite=Lax';
  } catch {}

  if (token) {
    try {
      await fetch('/3d-warehouse/api/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
      });
    } catch {}
  } else {
    try {
      localStorage.removeItem('HGS_ACTIVE_USER_ID');
      await fetch('/3d-warehouse/api/auth/session', { method: 'DELETE' });
    } catch {}
  }
}

/**
 * Checks whether the authenticated 4HG Hub user has permission to access
 * the 3D Warehouse app ('warehouse-3d') or holds an Admin/El Presidente role.
 * Fails closed if no explicit permission is found.
 */
export async function checkWarehousePermission(user: User): Promise<{
  allowed: boolean;
  role: string;
  userName: string;
}> {
  const email = (user.email || '').toLowerCase();
  const fallbackName = user.displayName || email.split('@')[0] || 'User';

  if (!user.emailVerified) {
    return { allowed: false, role: 'Unverified', userName: fallbackName };
  }

  if (email === 'cole@4hgs.com') {
    return { allowed: true, role: 'Admin', userName: fallbackName };
  }

  try {
    const [userSnap, permSnap] = await Promise.all([
      getDoc(doc(db, 'users', user.uid)),
      getDoc(doc(db, 'permissions', user.uid)),
    ]);

    let role = 'Staff';
    let userName = fallbackName;
    if (userSnap.exists()) {
      const uData = userSnap.data();
      role = uData.role || 'Staff';
      userName = uData.name || fallbackName;
    }

    if (role === 'Admin' || role === 'El Presidente') {
      return { allowed: true, role, userName };
    }

    if (permSnap.exists()) {
      const appIds: string[] = permSnap.data()?.appIds || [];
      if (appIds.includes('warehouse-3d')) {
        return { allowed: true, role, userName };
      }
      return { allowed: false, role, userName };
    }

    // Check pre-provisioned email_ permissions if UID doc not yet migrated
    if (email) {
      const emailPermSnap = await getDoc(doc(db, 'permissions', `email_${email}`));
      if (emailPermSnap.exists()) {
        const appIds: string[] = emailPermSnap.data()?.appIds || [];
        return { allowed: appIds.includes('warehouse-3d'), role, userName };
      }
    }
  } catch {
    return { allowed: false, role: 'Unknown', userName: fallbackName };
  }

  // Fail closed when no explicit permission record exists
  return { allowed: false, role: 'Member', userName: fallbackName };
}

export { signInWithEmailAndPassword, firebaseSignOut, onIdTokenChanged };
export type { User };
