import { NextRequest, NextResponse } from 'next/server';
import { fetchLiveFirmsData } from '@/services/firms';

export async function POST(request: NextRequest) {
  try {
    const liveData = await fetchLiveFirmsData();

    if (!liveData.success && (liveData.status === 'OFFLINE' || liveData.status === 'DEGRADED')) {
      return NextResponse.json(
        { success: false, error: liveData.error || 'Failed to connect to FIRMS upstream provider' },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      source: liveData.source,
      status: liveData.status,
      provider: liveData.provider,
      ingested: liveData.ingestedCount,
      deduplicated: liveData.deduplicatedCount,
      dataAgeMinutes: liveData.dataAgeMinutes,
      totalReceived: liveData.records ? liveData.records.length : liveData.ingestedCount,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('Error in /api/firms/sync:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Sync failed' },
      { status: 500 }
    );
  }
}
