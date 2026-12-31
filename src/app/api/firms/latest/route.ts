import { NextRequest, NextResponse } from 'next/server';
import { getThermalEvents, fetchLiveFirmsData, getKeyPoolTelemetry, reclassifyStoredFirmsEvents } from '@/services/firms';
import { dbRowToHotspot } from '@/lib/adapters';
import { getDb } from '@/lib/db';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const confidenceMin = searchParams.get('confidence') ? parseFloat(searchParams.get('confidence')!) : undefined;
    const riskLevel = searchParams.get('risk_level') || undefined;
    const classification = searchParams.get('classification') || undefined;
    const status = searchParams.get('status') || undefined;
    const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!, 10) : 150;
    const forceSync = searchParams.get('sync') === 'true';

    const keyPool = getKeyPoolTelemetry();
    const hasMapKey = keyPool.totalKeys > 0;

    let ingestionMeta = {
      source: hasMapKey ? 'NASA_FIRMS_LIVE' : 'CACHED_DATABASE',
      status: hasMapKey ? 'LIVE_NRT' : 'CACHED',
      provider: hasMapKey ? 'NASA FIRMS VIIRS NOAA-20 NRT (Live Multi-Key Stream)' : 'NASA FIRMS VIIRS/MODIS (Durable Storage Cache)',
      dataAgeMinutes: 45,
      acquisitionTime: new Date().toISOString(),
      ingestionTime: new Date().toISOString(),
    };

    const db = getDb();
    const lastRun = db.prepare(`SELECT sync_time, status, satellite, error_message FROM ingestion_runs ORDER BY sync_time DESC LIMIT 1`).get() as { sync_time: string; status: string; satellite: string; error_message?: string } | undefined;
    const realCount = (db.prepare(`SELECT count(*) as c FROM thermal_events WHERE id LIKE 'FIRMS-%'`).get() as { c: number }).c;

    // Synchronize with NASA FIRMS if:
    // 1) Explicit sync requested (?sync=true)
    // 2) Zero real FIRMS detections in DB and has valid API key
    // 3) Has valid API key and no successful sync in the last 15 minutes
    let shouldSync = forceSync;
    if (!shouldSync && hasMapKey) {
      if (realCount === 0 || !lastRun || lastRun.status !== 'SUCCESS') {
        shouldSync = true;
      } else {
        const lastSyncTime = new Date(lastRun.sync_time).getTime();
        const ageMs = Date.now() - lastSyncTime;
        if (isNaN(lastSyncTime) || ageMs > 15 * 60 * 1000) {
          shouldSync = true;
        }
      }
    }

    if (shouldSync && hasMapKey) {
      const liveData = await fetchLiveFirmsData();
      if (liveData.success) {
        ingestionMeta = {
          source: liveData.source,
          status: liveData.status,
          provider: liveData.provider,
          dataAgeMinutes: liveData.dataAgeMinutes,
          acquisitionTime: liveData.acquisitionTime,
          ingestionTime: liveData.ingestionTime,
        };
      }
    } else if (hasMapKey && lastRun && lastRun.status === 'SUCCESS') {
      const latestLiveEvent = db.prepare(`SELECT timestamp, acquisition_time, satellite FROM thermal_events WHERE id LIKE 'FIRMS-%' ORDER BY timestamp DESC LIMIT 1`).get() as { timestamp: string; acquisition_time: string; satellite: string } | undefined;
      if (latestLiveEvent) {
        const eventTime = new Date(latestLiveEvent.timestamp).getTime();
        const ageMins = !isNaN(eventTime) ? Math.max(5, Math.round((Date.now() - eventTime) / 60000)) : 35;
        ingestionMeta = {
          source: 'NASA_FIRMS_LIVE',
          status: 'LIVE_NRT',
          provider: `NASA FIRMS ${latestLiveEvent.satellite || 'VIIRS NOAA-20'} NRT (Live Stream)`,
          dataAgeMinutes: ageMins,
          acquisitionTime: latestLiveEvent.acquisition_time || latestLiveEvent.timestamp,
          ingestionTime: lastRun.sync_time,
        };
      }
    }

    // Reclassify any legacy FIRMS rows stored before the normalized pipeline update
    try {
      reclassifyStoredFirmsEvents();
    } catch (e) {
      console.warn('Reclassification skipped:', e);
    }

    const rawRows = getThermalEvents({
      confidenceMin,
      riskLevel,
      classification,
      status,
      limit,
    });

    const events = rawRows.map(dbRowToHotspot);

    return NextResponse.json({
      success: true,
      source: ingestionMeta.source,
      status: ingestionMeta.status,
      provider: ingestionMeta.provider,
      dataAgeMinutes: ingestionMeta.dataAgeMinutes,
      acquisitionTime: ingestionMeta.acquisitionTime,
      ingestionTime: ingestionMeta.ingestionTime,
      keyPool: {
        totalKeys: keyPool.totalKeys,
        activeKeys: keyPool.activeKeys,
        rateLimitedKeys: keyPool.rateLimitedKeys,
        autoSwitchingEnabled: true,
      },
      count: events.length,
      timestamp: new Date().toISOString(),
      events,
    });
  } catch (error: any) {
    console.error('Error in /api/firms/latest:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Failed to retrieve thermal detections',
      },
      { status: 500 }
    );
  }
}
