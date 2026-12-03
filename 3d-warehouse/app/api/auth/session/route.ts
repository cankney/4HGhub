import { NextRequest, NextResponse } from 'next/server';

const FIREBASE_API_KEY =
  process.env.FIREBASE_WEB_API_KEY || 'AIzaSyDUo8yzIcUAxNL8rMuSAaBhZBVhyYvkYm8';
const AUTH_COOKIE_NAME = 'hgs_id_token';

function parseJwtExpSeconds(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const idToken = typeof body?.idToken === 'string' ? body.idToken.trim() : '';

    if (!idToken || idToken.length < 40) {
      return NextResponse.json({ success: false, error: 'Missing or invalid token.' }, { status: 400 });
    }

    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );

    if (!res.ok) {
      return NextResponse.json({ success: false, error: 'Invalid Firebase session token.' }, { status: 401 });
    }

    const data = await res.json();
    const user = Array.isArray(data.users) ? data.users[0] : null;
    if (!user?.localId || !user?.emailVerified) {
      return NextResponse.json(
        { success: false, error: 'Verified corporate account required.' },
        { status: 403 }
      );
    }

    const exp = parseJwtExpSeconds(idToken);
    const nowSec = Math.floor(Date.now() / 1000);
    const maxAge = exp && exp > nowSec ? Math.min(exp - nowSec, 3600) : 3600;

    const response = NextResponse.json({ success: true });
    response.cookies.set(AUTH_COOKIE_NAME, idToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge,
    });
    return response;
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to establish session.' }, { status: 500 });
  }
}

export async function DELETE() {
  const response = NextResponse.json({ success: true });
  response.cookies.set(AUTH_COOKIE_NAME, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  response.headers.set('Clear-Site-Data', '"cookies", "storage"');
  return response;
}
