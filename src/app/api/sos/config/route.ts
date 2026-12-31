import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import {
  SOS_CORS_HEADERS,
  getConfiguredSosBackendUrl,
  syncExternalSosBackend,
} from '@/lib/sos';

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: SOS_CORS_HEADERS });
}

export async function GET() {
  try {
    const url = getConfiguredSosBackendUrl();
    return NextResponse.json(
      {
        success: true,
        sosBackendUrl: url,
        configured: Boolean(url),
      },
      { status: 200, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load SOS backend config' },
      { status: 500, headers: SOS_CORS_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const rawUrl = String(body?.sosBackendUrl ?? body?.url ?? '').trim();

    if (rawUrl) {
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return NextResponse.json(
          { success: false, error: 'Please enter a valid http:// or https:// backend URL.' },
          { status: 400, headers: SOS_CORS_HEADERS }
        );
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return NextResponse.json(
          { success: false, error: 'Only http:// and https:// URLs are supported.' },
          { status: 400, headers: SOS_CORS_HEADERS }
        );
      }
    }

    const db = getDb();
    db.prepare(`
      INSERT OR IGNORE INTO user_settings (id, sos_backend_url)
      VALUES ('default_user', '')
    `).run();
    db.prepare(`
      UPDATE user_settings
      SET sos_backend_url = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = 'default_user'
    `).run(rawUrl);

    const syncResult = rawUrl
      ? await syncExternalSosBackend(rawUrl)
      : {
          configured: false,
          url: '',
          status: 'UNCONFIGURED' as const,
          syncedCount: 0,
          error: null,
          lastSync: null,
        };

    return NextResponse.json(
      {
        success: true,
        sosBackendUrl: rawUrl,
        configured: Boolean(rawUrl),
        sync: syncResult,
      },
      { status: 200, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in POST /api/sos/config:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to save SOS backend URL' },
      { status: 500, headers: SOS_CORS_HEADERS }
    );
  }
}
