import { NextRequest, NextResponse } from 'next/server';
import { sanitizeTwinStateForPersistence } from '@/lib/storage-sanitizer';
import baselineDefaults from '@/lib/baseline-warehouse-defaults.json';

const HUB_PROJECT_ID = 'hghub-20865';
const FIRESTORE_URL = `https://firestore.googleapis.com/v1/projects/${HUB_PROJECT_ID}/databases/(default)/documents/warehouseTwin/warehouse_twin_state`;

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
    if (!token) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Missing session token.' },
        { status: 401 }
      );
    }

    const res = await fetch(FIRESTORE_URL, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
    });

    if (res.status === 404) {
      return NextResponse.json({
        success: true,
        data: null,
        envConfigured: {
          odoo: Boolean(process.env.ODOO_API_KEY),
          unifi: Boolean(process.env.UNIFI_API_KEY),
        },
        updatedAt: null,
      });
    }

    if (!res.ok) {
      return NextResponse.json(
        { success: false, error: `Firestore fetch failed (${res.status}).` },
        { status: res.status }
      );
    }

    const doc = await res.json();
    const payloadStr = doc.fields?.payload?.stringValue;
    const updatedAt = doc.fields?.updatedAt?.stringValue || null;
    const deviceId = doc.fields?.deviceId?.stringValue || null;

    if (!payloadStr) {
      return NextResponse.json({ success: true, data: null, updatedAt });
    }

    const parsed = JSON.parse(payloadStr);

    if (!Array.isArray(parsed.blueprintItems) || parsed.blueprintItems.length === 0) {
      parsed.blueprintItems = (baselineDefaults as any)?.blueprintItems || [];
    }
    if (Array.isArray(parsed.blueprintItems)) {
      parsed.blueprintItems = parsed.blueprintItems.map((item: any) => ({
        ...item,
        visible: item.visible !== false,
      }));
    }
    if (!Array.isArray(parsed.markers)) {
      parsed.markers = (baselineDefaults as any)?.markers || [];
    }
    const legacyBinIds = new Set(['BIN-101', 'BIN-102', 'BIN-103', 'BIN-104', 'BIN-105']);
    parsed.markers = parsed.markers.filter((m: any) => m && !legacyBinIds.has(m.id));

    // Never return server API keys or secrets to the browser
    const envOdooConfigured = Boolean(process.env.ODOO_API_KEY);
    const envUnifiConfigured = Boolean(process.env.UNIFI_API_KEY);

    parsed.odooConfig = {
      ...parsed.odooConfig,
      baseUrl: process.env.ODOO_BASE_URL || process.env.ODOO_URL || parsed.odooConfig?.baseUrl || 'https://4hg-source.odoo.com',
      database: process.env.ODOO_DB || process.env.ODOO_DATABASE || parsed.odooConfig?.database || '4hg-source-live-18731883',
      username: process.env.ODOO_USERNAME || process.env.ODOO_LOGIN || parsed.odooConfig?.username || '',
      apiKey: '',
      stockLocationPrefix:
        parsed.odooConfig?.stockLocationPrefix || 'WH/Stock, WH/Packing Zone',
    };

    parsed.unifiConfig = {
      ...parsed.unifiConfig,
      baseUrl: process.env.UNIFI_BASE_URL || process.env.UNIFI_IP || parsed.unifiConfig?.baseUrl || '',
      apiKey: '',
      consoleId: '',
      rtspHost: process.env.UNIFI_RTSP_HOST || parsed.unifiConfig?.rtspHost || '',
      allowSelfSigned: parsed.unifiConfig?.allowSelfSigned ?? true,
    };

    return NextResponse.json({
      success: true,
      data: parsed,
      envConfigured: {
        odoo: envOdooConfigured,
        unifi: envUnifiConfigured,
      },
      updatedAt,
      deviceId,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || 'Unknown error' },
      { status: 500 }
    );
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
        { success: false, error: 'Invalid state payload provided.' },
        { status: 400 }
      );
    }

    const cleanState = sanitizeTwinStateForPersistence(state);

    if (!Array.isArray(cleanState.blueprintItems) || cleanState.blueprintItems.length === 0) {
      cleanState.blueprintItems = (baselineDefaults as any)?.blueprintItems || [];
    }
    cleanState.blueprintItems = cleanState.blueprintItems.map((item: any) => ({
      ...item,
      visible: item.visible !== false,
    }));

    const now = new Date().toISOString();
    const payloadStr = JSON.stringify(cleanState);

    const firestoreBody = {
      fields: {
        payload: { stringValue: payloadStr },
        updatedAt: { stringValue: now },
        deviceId: { stringValue: String(deviceId || 'unknown') },
      },
    };

    const res = await fetch(FIRESTORE_URL, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(firestoreBody),
      cache: 'no-store',
    });

    if (!res.ok) {
      return NextResponse.json(
        { success: false, error: `Firestore save failed (${res.status}).` },
        { status: res.status }
      );
    }

    return NextResponse.json({
      success: true,
      updatedAt: now,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || 'Unknown error' },
      { status: 500 }
    );
  }
}
