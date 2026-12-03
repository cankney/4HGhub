import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const FIREBASE_API_KEY =
  process.env.FIREBASE_WEB_API_KEY || 'AIzaSyDUo8yzIcUAxNL8rMuSAaBhZBVhyYvkYm8';
const HUB_PROJECT_ID = 'hghub-20865';
const AUTH_COOKIE_NAME = 'hgs_id_token';

interface CachedIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
  hasWarehouseAccess: boolean;
  expiresAtMs: number;
}

const MAX_CACHE_ENTRIES = 200;
const verifiedTokenCache = new Map<string, CachedIdentity>();

function parseJwtExpMs(token: string): number {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return 0;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function cacheIdentity(token: string, identity: CachedIdentity) {
  if (verifiedTokenCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = verifiedTokenCache.keys().next().value;
    if (oldestKey) verifiedTokenCache.delete(oldestKey);
  }
  verifiedTokenCache.set(token, identity);
}

async function verifyFirebaseSession(idToken: string): Promise<CachedIdentity | null> {
  if (!idToken || idToken.length < 40) return null;

  const now = Date.now();
  const cached = verifiedTokenCache.get(idToken);
  if (cached && cached.expiresAtMs > now) {
    return cached;
  }

  const jwtExpMs = parseJwtExpMs(idToken);
  if (jwtExpMs > 0 && jwtExpMs <= now) {
    verifiedTokenCache.delete(idToken);
    return null;
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );

    if (!lookupRes.ok) return null;
    const lookupData = await lookupRes.json();
    const user = Array.isArray(lookupData.users) ? lookupData.users[0] : null;
    if (!user?.localId || !user?.emailVerified) {
      return null;
    }

    const uid = String(user.localId);
    const email = String(user.email || '').toLowerCase();
    let isAdmin = email === 'cole@4hgs.com';
    let hasWarehouseAccess = isAdmin;

    if (!isAdmin) {
      const headers = { Authorization: `Bearer ${idToken}` };
      const base = `https://firestore.googleapis.com/v1/projects/${HUB_PROJECT_ID}/databases/(default)/documents`;

      const [userRes, permRes] = await Promise.all([
        fetch(`${base}/users/${encodeURIComponent(uid)}`, { headers, cache: 'no-store' }),
        fetch(`${base}/permissions/${encodeURIComponent(uid)}`, { headers, cache: 'no-store' }),
      ]);

      if (userRes.ok) {
        const uDoc = await userRes.json();
        const role = uDoc?.fields?.role?.stringValue || '';
        if (role === 'Admin' || role === 'El Presidente') {
          isAdmin = true;
          hasWarehouseAccess = true;
        }
      }

      if (!hasWarehouseAccess && permRes.ok) {
        const pDoc = await permRes.json();
        const values = pDoc?.fields?.appIds?.arrayValue?.values || [];
        hasWarehouseAccess = values.some((v: any) => v?.stringValue === 'warehouse-3d');
      }
    }

    const ttlEnd = now + 2 * 60 * 1000;
    const expiresAtMs = jwtExpMs > 0 ? Math.min(jwtExpMs, ttlEnd) : ttlEnd;

    const identity: CachedIdentity = {
      uid,
      email,
      emailVerified: true,
      isAdmin,
      hasWarehouseAccess,
      expiresAtMs,
    };
    cacheIdentity(idToken, identity);
    return identity;
  } catch {
    return null;
  }
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Session cookie exchange endpoint validates tokens itself
  if (pathname.endsWith('/api/auth/session')) {
    return NextResponse.next();
  }

  const cookieToken = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : undefined;

  const token = cookieToken ? decodeURIComponent(cookieToken) : bearerToken;

  if (!token) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized: Active 4HG Hub login session required.',
      },
      { status: 401 }
    );
  }

  const identity = await verifyFirebaseSession(token);
  if (!identity) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized: Invalid, unverified, or expired 4HG Hub session.',
      },
      { status: 401 }
    );
  }

  if (pathname.includes('/api/docs/')) {
    return NextResponse.next();
  }

  if (pathname.includes('/api/admin/') && !identity.isAdmin) {
    return NextResponse.json(
      {
        success: false,
        error: 'Forbidden: Administrator role required.',
      },
      { status: 403 }
    );
  }

  if (!identity.hasWarehouseAccess) {
    return NextResponse.json(
      {
        success: false,
        error: 'Forbidden: 3D Warehouse permission required.',
      },
      { status: 403 }
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/api/:path*'],
};
