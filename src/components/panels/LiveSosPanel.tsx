'use client';

import React, { useMemo, useState, useEffect } from 'react';
import {
  Siren,
  Phone,
  MapPin,
  Battery,
  Crosshair,
  CheckCircle2,
  Send,
  Trash2,
  RefreshCw,
  Copy,
  Link2,
  Flame,
  Radio,
  ShieldCheck,
  AlertOctagon,
} from 'lucide-react';
import { useIntelligence } from '@/context/IntelligenceContext';
import { SosAlert } from '@/types';

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371.0;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatSosTime(ts: string) {
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return ts;
    return d.toLocaleString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return ts;
  }
}

export default function LiveSosPanel() {
  const {
    sosAlerts,
    activeSosCount,
    selectedSos,
    selectSos,
    hotspots,
    selectHotspot,
    refreshSosAlerts,
    updateSosStatus,
    deleteSosAlert,
    sosBackendUrl,
    sosUpstreamStatus,
    sosUpstreamError,
    saveSosBackendUrl,
    addToast,
    theme,
  } = useIntelligence();

  const isDark = theme === 'dark';
  const [activeTab, setActiveTab] = useState<'feed' | 'setup'>('feed');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'OPEN' | 'DISPATCHED' | 'RESOLVED'>('OPEN');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [backendInput, setBackendInput] = useState(sosBackendUrl || '');
  const [isSavingUrl, setIsSavingUrl] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [origin, setOrigin] = useState('http://localhost:3000');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    setBackendInput(sosBackendUrl || '');
  }, [sosBackendUrl]);

  const counts = useMemo(() => {
    return {
      open: sosAlerts.filter((a) => a.status !== 'RESOLVED').length,
      active: sosAlerts.filter((a) => a.status === 'ACTIVE').length,
      acknowledged: sosAlerts.filter((a) => a.status === 'ACKNOWLEDGED').length,
      dispatched: sosAlerts.filter((a) => a.status === 'DISPATCHED').length,
      resolved: sosAlerts.filter((a) => a.status === 'RESOLVED').length,
    };
  }, [sosAlerts]);

  const filteredAlerts = useMemo(() => {
    if (statusFilter === 'OPEN') return sosAlerts.filter((a) => a.status !== 'RESOLVED');
    return sosAlerts.filter((a) => a.status === statusFilter);
  }, [sosAlerts, statusFilter]);

  const intakeUrl = `${origin}/api/sos`;
  const curlSnippet = `curl -X POST ${intakeUrl} \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "Field Reporter",
    "phone": "+919876543210",
    "lat": 21.7125,
    "lng": 72.5842,
    "type": "FIRE_SOS",
    "severity": "CRITICAL",
    "battery": 78,
    "message": "Visible smoke and flames near highway"
  }'`;

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await refreshSosAlerts(true);
    setIsRefreshing(false);
    addToast('Synced live SOS HTTP queue', 'info');
  };

  const handleDispatch = async (sos: SosAlert) => {
    try {
      await fetch('/api/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: sos.sosCode,
          facilityName: sos.locationName,
          agency: 'District Fire & Emergency Response',
          method: 'LIVE_SOS_HTTP',
          payload: {
            sosId: sos.id,
            senderName: sos.senderName,
            phone: sos.phone,
            latitude: sos.latitude,
            longitude: sos.longitude,
            message: sos.message,
          },
        }),
      });
    } catch {}
    await updateSosStatus(sos.id, 'DISPATCHED');
  };

  const handleCopy = (text: string, label: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
      addToast(`Copied ${label} to clipboard`, 'success');
    }
  };

  const handleSaveBackendUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingUrl(true);
    const result = await saveSosBackendUrl(backendInput.trim());
    setIsSavingUrl(false);
    if (result.ok) {
      addToast(
        backendInput.trim()
          ? 'Saved mobile HTTP backend URL & triggered sync'
          : 'Cleared external mobile HTTP backend URL',
        'success'
      );
    } else {
      addToast(result.error || 'Failed to save backend URL', 'error');
    }
  };

  const handleSendTestPost = async () => {
    setIsTesting(true);
    try {
      const refSpot = hotspots[0];
      const lat = refSpot ? refSpot.coordinates[1] : 21.7125;
      const lng = refSpot ? refSpot.coordinates[0] : 72.5842;
      const res = await fetch('/api/sos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Mobile HTTP Self-Test',
          phone: '+910000000000',
          lat,
          lng,
          type: 'FIRE_SOS',
          severity: 'CRITICAL',
          battery: 92,
          message: 'Manual self-test POST sent to /api/sos from LIVE SOS Setup.',
        }),
      });
      if (res.ok) {
        await refreshSosAlerts(false);
        setActiveTab('feed');
        setStatusFilter('OPEN');
        addToast('Test SOS delivered via HTTP POST /api/sos', 'success');
      } else {
        addToast('Test SOS POST failed', 'error');
      }
    } catch {
      addToast('Network error sending test SOS POST', 'error');
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 2x2 Live SOS KPI Grid */}
      <div className="flarex-kpi-grid">
        <div className="flarex-kpi">
          <span className="flarex-kpi-label">Active SOS</span>
          <span className={`flarex-kpi-value ${activeSosCount > 0 ? 'text-red-500' : isDark ? 'text-white' : 'text-[#0c2340]'}`}>
            {counts.active}
          </span>
          <span className="flarex-kpi-meta">Awaiting Response</span>
        </div>

        <div className="flarex-kpi">
          <span className="flarex-kpi-label">Dispatched</span>
          <span className="flarex-kpi-value text-amber-400">{counts.dispatched}</span>
          <span className="flarex-kpi-meta">Units En Route</span>
        </div>

        <div className="flarex-kpi">
          <span className="flarex-kpi-label">Resolved</span>
          <span className="flarex-kpi-value text-emerald-400">{counts.resolved}</span>
          <span className="flarex-kpi-meta">Closed Incidents</span>
        </div>

        <div className="flarex-kpi">
          <span className="flarex-kpi-label">HTTP Listener</span>
          <div className="flex items-center gap-1.5 mt-1">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className={`text-[12.5px] font-bold ${isDark ? 'text-white' : 'text-[#0c2340]'}`}>
              LIVE 5s POLL
            </span>
          </div>
          <span className="flarex-kpi-meta">POST /api/sos Ready</span>
        </div>
      </div>

      {/* Mode Switcher Tabs */}
      <div
        className={`flex rounded-xl p-1 border ${
          isDark ? 'bg-black/40 border-white/10' : 'bg-[#f0f5fa] border-[#cfe0f0]'
        }`}
      >
        <button
          type="button"
          onClick={() => setActiveTab('feed')}
          className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
            activeTab === 'feed'
              ? 'bg-red-600 text-white shadow-xs'
              : isDark
              ? 'text-slate-400 hover:text-white'
              : 'text-[#4e6b8c] hover:text-[#0c2340]'
          }`}
        >
          <Siren size={13} />
          <span>Live Feed ({counts.open})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('setup')}
          className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
            activeTab === 'setup'
              ? 'bg-red-600 text-white shadow-xs'
              : isDark
              ? 'text-slate-400 hover:text-white'
              : 'text-[#4e6b8c] hover:text-[#0c2340]'
          }`}
        >
          <Link2 size={13} />
          <span>HTTP Backend Setup</span>
        </button>
      </div>

      {activeTab === 'feed' ? (
        <>
          {/* Filter Chips + Refresh */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              {(['OPEN', 'ACTIVE', 'DISPATCHED', 'RESOLVED'] as const).map((st) => {
                const count =
                  st === 'OPEN'
                    ? counts.open
                    : st === 'ACTIVE'
                    ? counts.active
                    : st === 'DISPATCHED'
                    ? counts.dispatched
                    : counts.resolved;
                const active = statusFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-all cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-red-600 border-red-500 text-white'
                        : isDark
                        ? 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
                        : 'bg-white border-[#cfe0f0] text-[#4e6b8c] hover:text-[#0c2340]'
                    }`}
                  >
                    {st === 'OPEN' ? 'Open' : st.charAt(0) + st.slice(1).toLowerCase()} ({count})
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                isDark
                  ? 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
                  : 'bg-white border-[#cfe0f0] text-[#0c2340] hover:bg-[#f0f5fa]'
              }`}
              title="Refresh Live SOS Queue"
            >
              <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            </button>
          </div>

          {/* Empty State — NO Mock SOS Data */}
          {filteredAlerts.length === 0 ? (
            <div
              className={`p-6 rounded-2xl border text-center flex flex-col items-center gap-2.5 ${
                isDark ? 'bg-white/[0.03] border-white/10' : 'bg-[#f8fbfe] border-[#cfe0f0]'
              }`}
            >
              <div
                className={`w-11 h-11 rounded-2xl border flex items-center justify-center ${
                  isDark
                    ? 'bg-red-500/15 border-red-500/30 text-red-400'
                    : 'bg-red-50 border-red-200 text-red-600'
                }`}
              >
                <Radio size={20} className="animate-pulse" />
              </div>
              <div>
                <h4 className={`text-[13px] font-extrabold ${isDark ? 'text-white' : 'text-[#0c2340]'}`}>
                  No {statusFilter.toLowerCase()} SOS reports
                </h4>
                <p className={`text-[11px] mt-1 max-w-[290px] leading-relaxed ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                  Listening live for mobile HTTP alerts on{' '}
                  <code className="font-mono text-[10px] text-red-400">POST /api/sos</code>
                  {sosBackendUrl ? ' and your configured external backend.' : '.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('setup')}
                className="mt-1 px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold border border-red-500 cursor-pointer transition-colors"
              >
                Configure Mobile HTTP Backend
              </button>
            </div>
          ) : (
            <div className="flarex-status-list">
              {filteredAlerts.map((sos) => {
                const isSelected = selectedSos?.id === sos.id;
                const isActive = sos.status === 'ACTIVE';

                // Correlate with nearest real-time classified fire (within 25 km)
                let nearestFire: { name: string; classification: string; distKm: number; frp: number; spot: typeof hotspots[number] } | null = null;
                for (const h of hotspots) {
                  const d = haversineKm(sos.latitude, sos.longitude, h.coordinates[1], h.coordinates[0]);
                  if (d <= 25 && (!nearestFire || d < nearestFire.distKm)) {
                    nearestFire = {
                      name: h.name,
                      classification: h.classification,
                      distKm: d,
                      frp: h.frp,
                      spot: h,
                    };
                  }
                }

                const statusBadge =
                  sos.status === 'ACTIVE'
                    ? 'bg-red-500/25 border-red-500/50 text-red-300'
                    : sos.status === 'ACKNOWLEDGED'
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                    : sos.status === 'DISPATCHED'
                    ? 'bg-orange-500/20 border-orange-500/40 text-orange-300'
                    : 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300';

                return (
                  <div
                    key={sos.id}
                    className={`p-3 rounded-2xl border flex flex-col gap-2 transition-all ${
                      isSelected
                        ? isDark
                          ? 'bg-red-500/15 border-red-500 shadow-[0_0_16px_rgba(239,68,68,0.25)]'
                          : 'bg-red-50 border-red-500'
                        : isActive
                        ? isDark
                          ? 'bg-red-500/10 border-red-500/35'
                          : 'bg-red-50/60 border-red-200'
                        : isDark
                        ? 'bg-white/[0.03] border-white/10'
                        : 'bg-white border-[#cfe0f0]'
                    }`}
                  >
                    {/* Header Row */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider border flex items-center gap-1 ${statusBadge}`}
                        >
                          {isActive && <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-ping" />}
                          {sos.status}
                        </span>
                        <span className="font-mono text-[10px] font-bold text-[#ff7a45]">
                          {sos.sosCode}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[8.5px] font-mono font-bold border ${
                            isDark
                              ? 'bg-black/40 border-white/10 text-slate-300'
                              : 'bg-[#f0f5fa] border-[#cfe0f0] text-[#4e6b8c]'
                          }`}
                        >
                          {sos.emergencyType}
                        </span>
                      </div>
                      <span className={`font-mono text-[9px] shrink-0 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                        {formatSosTime(sos.createdAt)}
                      </span>
                    </div>

                    {/* Reporter & Message */}
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h4 className={`text-[13px] font-extrabold truncate ${isDark ? 'text-white' : 'text-[#0c2340]'}`}>
                          {sos.senderName}
                        </h4>
                        <span className="text-[9px] font-bold uppercase text-red-400">
                          {sos.severity}
                        </span>
                      </div>
                      <p className={`text-[11px] mt-0.5 leading-snug ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>
                        {sos.message}
                      </p>
                    </div>

                    {/* Coordinates, Phone, Battery */}
                    <div
                      className={`p-2 rounded-xl border text-[10px] flex flex-col gap-1 ${
                        isDark ? 'bg-black/40 border-white/10' : 'bg-[#f8fbfe] border-[#cfe0f0]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`flex items-center gap-1 truncate ${isDark ? 'text-slate-300' : 'text-slate-700'}`}>
                          <MapPin size={11} className="text-red-400 shrink-0" />
                          {sos.locationName}
                        </span>
                        <span className={`font-mono font-bold shrink-0 ${isDark ? 'text-white' : 'text-[#0c2340]'}`}>
                          {sos.latitude.toFixed(4)}°N, {sos.longitude.toFixed(4)}°E
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-3">
                          {sos.phone && (
                            <a
                              href={`tel:${sos.phone}`}
                              className="flex items-center gap-1 text-emerald-400 hover:underline font-mono font-semibold"
                            >
                              <Phone size={10} />
                              {sos.phone}
                            </a>
                          )}
                          {sos.batteryPct !== null && sos.batteryPct !== undefined && (
                            <span className={`flex items-center gap-1 font-mono ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                              <Battery size={11} />
                              {sos.batteryPct}%
                            </span>
                          )}
                          {sos.accuracyMeters !== null && sos.accuracyMeters !== undefined && (
                            <span className={`font-mono ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                              ±{Math.round(sos.accuracyMeters)}m
                            </span>
                          )}
                        </div>
                        <span className={`font-mono text-[9px] ${isDark ? 'text-slate-500' : 'text-slate-400'}`}>
                          {sos.source}
                        </span>
                      </div>
                    </div>

                    {/* Nearest Classified Fire Correlation */}
                    {nearestFire && (
                      <button
                        type="button"
                        onClick={() => selectHotspot(nearestFire!.spot, true)}
                        className={`p-2 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                          isDark
                            ? 'bg-orange-500/10 border-orange-500/30 hover:bg-orange-500/20 text-orange-200'
                            : 'bg-orange-50 border-orange-200 hover:bg-orange-100 text-orange-900'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Flame size={13} className="text-orange-400 shrink-0" />
                          <span className="text-[10px] font-bold truncate">
                            Nearby Fire: {nearestFire.classification} ({nearestFire.frp} MW)
                          </span>
                        </div>
                        <span className="font-mono text-[9.5px] font-bold shrink-0">
                          {nearestFire.distKm.toFixed(1)} km away
                        </span>
                      </button>
                    )}

                    {/* Action Buttons */}
                    <div className="flex items-center gap-1.5 pt-0.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => selectSos(sos, true)}
                        disabled={sos.status === 'RESOLVED'}
                        className={`py-1.5 px-2.5 rounded-xl text-[10px] font-bold border flex items-center gap-1 cursor-pointer transition-colors ${
                          isDark
                            ? 'bg-white/5 border-white/10 text-white hover:bg-white/10'
                            : 'bg-white border-[#cfe0f0] text-[#0c2340] hover:bg-[#f0f5fa]'
                        }`}
                      >
                        <Crosshair size={12} />
                        Focus
                      </button>

                      {sos.status === 'ACTIVE' && (
                        <button
                          type="button"
                          onClick={() => updateSosStatus(sos.id, 'ACKNOWLEDGED')}
                          className="py-1.5 px-2.5 rounded-xl text-[10px] font-bold border border-amber-500/40 bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 flex items-center gap-1 cursor-pointer"
                        >
                          <ShieldCheck size={12} />
                          Ack
                        </button>
                      )}

                      {sos.status !== 'DISPATCHED' && sos.status !== 'RESOLVED' && (
                        <button
                          type="button"
                          onClick={() => handleDispatch(sos)}
                          className="py-1.5 px-2.5 rounded-xl text-[10px] font-bold border border-red-500 bg-red-600 hover:bg-red-700 text-white flex items-center gap-1 cursor-pointer"
                        >
                          <AlertOctagon size={12} />
                          Dispatch
                        </button>
                      )}

                      {sos.status !== 'RESOLVED' && (
                        <button
                          type="button"
                          onClick={() => updateSosStatus(sos.id, 'RESOLVED')}
                          className="py-1.5 px-2.5 rounded-xl text-[10px] font-bold border border-emerald-500/40 bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 flex items-center gap-1 cursor-pointer"
                        >
                          <CheckCircle2 size={12} />
                          Resolve
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => deleteSosAlert(sos.id)}
                        className={`ml-auto p-1.5 rounded-xl border cursor-pointer transition-colors ${
                          isDark
                            ? 'bg-white/5 border-white/10 text-slate-400 hover:text-red-400 hover:border-red-500/40'
                            : 'bg-white border-[#cfe0f0] text-slate-500 hover:text-red-600 hover:border-red-300'
                        }`}
                        title="Delete SOS record"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        /* HTTP Backend Setup Tab */
        <div className="flex flex-col gap-3">
          {/* 1. Direct Mobile HTTP Intake Endpoint */}
          <div
            className={`p-3 rounded-2xl border flex flex-col gap-2 ${
              isDark ? 'bg-white/[0.03] border-white/10' : 'bg-white border-[#cfe0f0]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className={`text-[11px] font-extrabold uppercase tracking-wider ${isDark ? 'text-white' : 'text-[#0c2340]'}`}>
                1. Direct Mobile App HTTP Intake
              </span>
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 text-[9px] font-mono font-bold">
                CORS ENABLED
              </span>
            </div>
            <p className={`text-[10.5px] leading-snug ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
              Point your Android, iOS, or Flutter SOS button to send an HTTP <code className="font-mono">POST</code> request directly to this endpoint:
            </p>
            <div
              className={`flex items-center gap-2 p-2 rounded-xl border font-mono text-[10.5px] ${
                isDark ? 'bg-black/50 border-white/10 text-emerald-300' : 'bg-[#f8fbfe] border-[#cfe0f0] text-[#0c2340]'
              }`}
            >
              <span className="truncate flex-1">{intakeUrl}</span>
              <button
                type="button"
                onClick={() => handleCopy(intakeUrl, 'HTTP Intake URL')}
                className="p-1 rounded-lg hover:bg-white/10 cursor-pointer shrink-0"
                title="Copy URL"
              >
                <Copy size={13} />
              </button>
            </div>

            <div className="flex items-center justify-between mt-1">
              <span className={`text-[9.5px] font-bold uppercase ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                Sample Mobile HTTP POST (JSON)
              </span>
              <button
                type="button"
                onClick={() => handleCopy(curlSnippet, 'cURL command')}
                className="text-[9.5px] font-bold text-[#ff7a45] hover:underline cursor-pointer flex items-center gap-1"
              >
                <Copy size={10} /> Copy cURL
              </button>
            </div>
            <pre
              className={`p-2.5 rounded-xl border text-[9.5px] font-mono overflow-x-auto leading-relaxed ${
                isDark ? 'bg-black/60 border-white/10 text-slate-300' : 'bg-slate-900 border-slate-800 text-slate-100'
              }`}
            >
              {curlSnippet}
            </pre>

            <button
              type="button"
              onClick={handleSendTestPost}
              disabled={isTesting}
              className="w-full py-2 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 border border-red-500 cursor-pointer disabled:opacity-50"
            >
              <Send size={13} />
              <span>{isTesting ? 'Sending HTTP POST...' : 'Send Test HTTP POST to /api/sos'}</span>
            </button>
          </div>

          {/* 2. External Mobile HTTP Backend URL */}
          <form
            onSubmit={handleSaveBackendUrl}
            className={`p-3 rounded-2xl border flex flex-col gap-2 ${
              isDark ? 'bg-white/[0.03] border-white/10' : 'bg-white border-[#cfe0f0]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className={`text-[11px] font-extrabold uppercase tracking-wider ${isDark ? 'text-white' : 'text-[#0c2340]'}`}>
                2. External Mobile HTTP Backend
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold border ${
                  sosUpstreamStatus === 'CONNECTED'
                    ? 'bg-emerald-500/20 border-emerald-500/30 text-emerald-400'
                    : sosUpstreamStatus === 'ERROR'
                    ? 'bg-red-500/20 border-red-500/30 text-red-400'
                    : isDark
                    ? 'bg-white/5 border-white/10 text-slate-400'
                    : 'bg-[#f0f5fa] border-[#cfe0f0] text-slate-500'
                }`}
              >
                {sosUpstreamStatus}
              </span>
            </div>
            <p className={`text-[10.5px] leading-snug ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
              Optional: If your mobile app posts to a separate HTTP backend, paste its JSON <code className="font-mono">GET</code> endpoint here. FLAREX will pull new SOS alerts every 5 seconds.
            </p>
            <input
              type="url"
              placeholder="https://your-mobile-backend.example/api/sos"
              value={backendInput}
              onChange={(e) => setBackendInput(e.target.value)}
              className={`w-full px-3 py-2 rounded-xl text-[11px] font-mono border focus:outline-none ${
                isDark
                  ? 'bg-black/50 border-white/10 text-white placeholder-slate-500 focus:border-red-500'
                  : 'bg-[#f8fbfe] border-[#cfe0f0] text-[#0c2340] placeholder-slate-400 focus:border-[#0284c7]'
              }`}
            />
            {sosUpstreamError && (
              <p className="text-[10px] text-red-400 font-mono">{sosUpstreamError}</p>
            )}
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={isSavingUrl}
                className="flex-1 py-2 px-3 rounded-xl bg-[#ff5533] hover:bg-[#ff7a45] text-white text-[11px] font-bold border border-[#ff7a45] cursor-pointer disabled:opacity-50"
              >
                {isSavingUrl ? 'Saving & Syncing...' : 'Save & Sync'}
              </button>
              <button
                type="button"
                disabled={isSavingUrl || !sosBackendUrl}
                onClick={async () => {
                  setBackendInput('');
                  setIsSavingUrl(true);
                  await saveSosBackendUrl('');
                  setIsSavingUrl(false);
                  addToast('Cleared external mobile HTTP backend URL', 'info');
                }}
                className={`py-2 px-3 rounded-xl text-[11px] font-bold border cursor-pointer disabled:opacity-40 ${
                  isDark
                    ? 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
                    : 'bg-white border-[#cfe0f0] text-[#0c2340] hover:bg-[#f0f5fa]'
                }`}
              >
                Clear
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export { LiveSosPanel };
