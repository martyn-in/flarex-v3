import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { SOS_CORS_HEADERS, dbRowToSosAlert } from '@/lib/sos';
import { SosStatus } from '@/types';

const VALID_STATUSES: SosStatus[] = ['ACTIVE', 'ACKNOWLEDGED', 'DISPATCHED', 'RESOLVED'];

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: SOS_CORS_HEADERS });
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM sos_alerts WHERE id = ? OR sos_code = ?`)
      .get(id, id) as Record<string, any> | undefined;

    if (!row) {
      return NextResponse.json(
        { success: false, error: `SOS alert '${id}' not found.` },
        { status: 404, headers: SOS_CORS_HEADERS }
      );
    }

    return NextResponse.json(
      { success: true, sos: dbRowToSosAlert(row) },
      { status: 200, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in GET /api/sos/[id]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load SOS alert' },
      { status: 500, headers: SOS_CORS_HEADERS }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await request.json();
    const nextStatus = String(body?.status || '').toUpperCase() as SosStatus;

    if (!VALID_STATUSES.includes(nextStatus)) {
      return NextResponse.json(
        { success: false, error: `Invalid status. Allowed: ${VALID_STATUSES.join(', ')}` },
        { status: 400, headers: SOS_CORS_HEADERS }
      );
    }

    const db = getDb();
    const existing = db
      .prepare(`SELECT * FROM sos_alerts WHERE id = ? OR sos_code = ?`)
      .get(id, id) as Record<string, any> | undefined;

    if (!existing) {
      return NextResponse.json(
        { success: false, error: `SOS alert '${id}' not found.` },
        { status: 404, headers: SOS_CORS_HEADERS }
      );
    }

    const now = new Date().toISOString();
    const ackAt =
      nextStatus === 'ACKNOWLEDGED' || nextStatus === 'DISPATCHED'
        ? existing.acknowledged_at || now
        : existing.acknowledged_at;
    const resolvedAt = nextStatus === 'RESOLVED' ? now : existing.resolved_at;

    db.prepare(`
      UPDATE sos_alerts SET
        status = ?,
        acknowledged_at = ?,
        resolved_at = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextStatus, ackAt, resolvedAt, existing.id);

    try {
      db.prepare(`
        INSERT INTO audit_logs (id, action, actor, resource_type, resource_id, details)
        VALUES (?, 'SOS_STATUS_UPDATE', 'OPERATOR_CONSOLE', 'SOS_ALERT', ?, ?)
      `).run(
        `AUD-SOS-${Date.now()}`,
        existing.id,
        `Updated SOS ${existing.sos_code} status to ${nextStatus}`
      );
    } catch {}

    const updated = db.prepare(`SELECT * FROM sos_alerts WHERE id = ?`).get(existing.id) as Record<string, any>;
    return NextResponse.json(
      { success: true, sos: dbRowToSosAlert(updated) },
      { status: 200, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in PATCH /api/sos/[id]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to update SOS status' },
      { status: 500, headers: SOS_CORS_HEADERS }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const db = getDb();
    const existing = db
      .prepare(`SELECT id, sos_code FROM sos_alerts WHERE id = ? OR sos_code = ?`)
      .get(id, id) as { id: string; sos_code: string } | undefined;

    if (!existing) {
      return NextResponse.json(
        { success: false, error: `SOS alert '${id}' not found.` },
        { status: 404, headers: SOS_CORS_HEADERS }
      );
    }

    db.prepare(`DELETE FROM sos_alerts WHERE id = ?`).run(existing.id);

    return NextResponse.json(
      { success: true, deletedId: existing.id, sosCode: existing.sos_code },
      { status: 200, headers: SOS_CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in DELETE /api/sos/[id]:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to delete SOS alert' },
      { status: 500, headers: SOS_CORS_HEADERS }
    );
  }
}
