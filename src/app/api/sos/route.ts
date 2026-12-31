import { NextRequest, NextResponse } from 'next/server';
import {
  SOS_CORS_HEADERS,
  normalizeMobileSosPayload,
  upsertSosAlert,
  syncExternalSosBackend,
  getSosAlertsAndCounts,
} from '@/lib/sos';

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: SOS_CORS_HEADERS });
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const statusFilter = searchParams.get('status');
    const limit = parseInt(searchParams.get('limit') || '100', 10) || 100;
    const skipSync = searchParams.get('sync') === 'false';

    const syncResult = skipSync
      ? {
          configured: false,
          url: '',
          status: 'UNCONFIGURED' as const,
          syncedCount: 0,
          error: null,
          lastSync: null,
        }
      : await syncExternalSosBackend();

    const { alerts, counts } = getSosAlertsAndCounts(statusFilter, limit);

    return NextResponse.json(
      {
        success: true,
        alerts,
        counts,
        backendConfig: {
          externalBackendUrl: syncResult.url,
          upstreamStatus: syncResult.status,
          upstreamError: syncResult.error,
          syncedCount: syncResult.syncedCount,
          lastSync: syncResult.lastSync,
        },
        timestamp: new Date().toISOString(),
      },
      { status: 200, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in GET /api/sos:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to retrieve live SOS alerts' },
      { status: 500, headers: SOS_CORS_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const rawItems: any[] = Array.isArray(body)
      ? body
      : Array.isArray(body?.alerts)
      ? body.alerts
      : Array.isArray(body?.sos)
      ? body.sos
      : [body];

    const createdAlerts = [];
    let invalidCount = 0;

    for (const item of rawItems) {
      const normalized = normalizeMobileSosPayload(item, 'MOBILE_HTTP');
      if (!normalized) {
        invalidCount++;
        continue;
      }
      const { alert } = upsertSosAlert(normalized);
      createdAlerts.push(alert);
    }

    if (createdAlerts.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid SOS payload. Valid latitude (-90..90) and longitude (-180..180) are required.',
        },
        { status: 400, headers: SOS_CORS_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        sos: createdAlerts[0],
        alerts: createdAlerts,
        count: createdAlerts.length,
        invalidCount,
        timestamp: new Date().toISOString(),
      },
      { status: 201, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in POST /api/sos:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Invalid JSON body for SOS intake' },
      { status: 400, headers: SOS_CORS_HEADERS }
    );
  }
}
