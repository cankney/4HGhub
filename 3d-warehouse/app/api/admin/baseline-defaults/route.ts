import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeTwinStateForPersistence } from '@/lib/storage-sanitizer';

const HUB_PROJECT_ID = 'hghub-20865';
const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${HUB_PROJECT_ID}/databases/(default)/documents/warehouseTwin`;
const BASELINE_DOC_URL = `${FIRESTORE_BASE_URL}/warehouse_twin_baseline_defaults`;
const STATE_DOC_URL = `${FIRESTORE_BASE_URL}/warehouse_twin_state`;

function extractBearerToken(req: NextRequest): string | null {
  const cookieToken = req.cookies.get('hgs_id_token')?.value;
  if (cookieToken) return decodeURIComponent(cookieToken);
  const authHeader = req.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function GET(req: NextRequest) {
  try {
    const token = extractBearerToken(req);
    if (token) {
      const res = await fetch(BASELINE_DOC_URL, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        cache: 'no-store',
      });

      if (res.ok) {
        const doc = await res.json();
        const payloadStr = doc.fields?.payload?.stringValue;
        const updatedAt = doc.fields?.updatedAt?.stringValue || null;
        if (payloadStr) {
          const parsed = sanitizeTwinStateForPersistence(JSON.parse(payloadStr));
          if (Array.isArray(parsed.blueprintItems)) {
            parsed.blueprintItems = parsed.blueprintItems.map((b: any) => ({
              ...b,
              visible: b.visible !== false,
            }));
          }
          if (Array.isArray(parsed.markers)) {
            const legacyBinIds = new Set(['BIN-101', 'BIN-102', 'BIN-103', 'BIN-104', 'BIN-105']);
            parsed.markers = parsed.markers.filter((m: any) => m && !legacyBinIds.has(m.id));
          }
          return NextResponse.json({
            success: true,
            data: parsed,
            updatedAt,
            source: 'cloud',
          });
        }
      }
    }

    // Fall back to read-only bundled defaults if Firestore baseline doesn't exist yet
    const localPath = path.join(process.cwd(), 'lib', 'baseline-warehouse-defaults.json');
    if (fs.existsSync(localPath)) {
      const raw = fs.readFileSync(localPath, 'utf-8');
      return NextResponse.json({
        success: true,
        data: sanitizeTwinStateForPersistence(JSON.parse(raw)),
        source: 'filesystem',
      });
    }

    return NextResponse.json({ success: false, error: 'No baseline defaults found.' }, { status: 404 });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message || 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Missing session token.' },
        { status: 401 }
      );
    }

    const body = await req.json();
    const { state, deviceId } = body || {};

    if (!state || typeof state !== 'object') {
      return NextResponse.json(
        { success: false, error: 'Invalid warehouse state payload provided.' },
        { status: 400 }
      );
    }

    const clean = sanitizeTwinStateForPersistence(state);

    const localFallbackPath = path.join(process.cwd(), 'lib', 'baseline-warehouse-defaults.json');
    let fallbackData: any = {};
    if (fs.existsSync(localFallbackPath)) {
      try {
        fallbackData = JSON.parse(fs.readFileSync(localFallbackPath, 'utf-8'));
      } catch {}
    }

    if (!Array.isArray(clean.blueprintItems) || clean.blueprintItems.length === 0) {
      clean.blueprintItems = fallbackData.blueprintItems || [];
    }
    clean.blueprintItems = clean.blueprintItems.map((b: any) => ({
      ...b,
      visible: b.visible !== false,
    }));
    if (!Array.isArray(clean.markers)) {
      clean.markers = fallbackData.markers || [];
    }

    const now = new Date().toISOString();
    const payloadWithMeta = {
      ...clean,
      savedAt: now,
    };

    const firestoreBody = {
      fields: {
        payload: { stringValue: JSON.stringify(payloadWithMeta) },
        updatedAt: { stringValue: now },
        deviceId: { stringValue: String(deviceId || 'admin-lock') },
      },
    };

    const [baselineRes, stateRes] = await Promise.all([
      fetch(BASELINE_DOC_URL, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(firestoreBody),
        cache: 'no-store',
      }),
      fetch(STATE_DOC_URL, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(firestoreBody),
        cache: 'no-store',
      }),
    ]);

    if (!baselineRes.ok || !stateRes.ok) {
      const status = !baselineRes.ok ? baselineRes.status : stateRes.status;
      return NextResponse.json(
        { success: false, error: `Failed to persist baseline defaults (${status}).` },
        { status }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Current warehouse layout, shelves, and markers successfully locked as master baseline default.',
      savedAt: now,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to save baseline default.' },
      { status: 500 }
    );
  }
}
