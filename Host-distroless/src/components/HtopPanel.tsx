'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AgentConfig } from '../lib/types';
import ColumnFilterHeader, { ActiveFilterBar, buildFilterOptions } from './ColumnFilterHeader';
import { Activity, AlertCircle, AlertTriangle, HardDrive, RefreshCw, Server } from 'lucide-react';

interface ProcessInfo {
  pid: number;
  name: string;
  cpu: number;
  mem: number;
  memRssBytes?: number;
  user: string;
  state: string;
}

interface SystemRes {
  scope?: 'host' | 'container';
  procSource?: string;
  cpu: { load: number; user: number; sys: number; cores?: number };
  mem: { total: number; used: number; free: number };
  loadAvg?: number[];
  uptimeSec?: number;
  processes: ProcessInfo[];
}

interface HtopPanelProps {
  agent: AgentConfig | null;
  agents: AgentConfig[];
  onSelectAgent: (id: string) => void;
  currentUserRole?: string | null;
  refreshTrigger?: number;
}

export default function HtopPanel({
  agent,
  agents,
  onSelectAgent,
  currentUserRole,
  refreshTrigger = 0,
}: HtopPanelProps) {
  const [sysData, setSysData] = useState<SystemRes | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [sortBy, setSortBy] = useState<'cpu' | 'mem'>('cpu');
  const [sortDesc, setSortDesc] = useState(true);
  const [userFilter, setUserFilter] = useState<string[]>([]);
  const [stateFilter, setStateFilter] = useState<string[]>([]);

  const agentUrl = agent?.url || '';

  useEffect(() => {
    setUserFilter([]);
    setStateFilter([]);
  }, [agentUrl]);

  useEffect(() => {
    if (!agentUrl) {
      setSysData(null);
      setErrorMsg('');
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    let activeController: AbortController | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    setSysData(null);
    setErrorMsg('');

    const fetchStatus = async (showSpinner: boolean) => {
      if (cancelled) return;
      if (activeController) {
        activeController.abort();
      }
      const controller = new AbortController();
      activeController = controller;

      if (showSpinner && !cancelled) {
        setIsLoading(true);
      }

      try {
        const res = await fetch('/api/proxy', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Background-Poll': 'true',
          },
          body: JSON.stringify({
            agentUrl,
            endpoint: '/api/system/htop',
            method: 'GET',
          }),
          signal: controller.signal,
        });
        const data = await res.json();
        if (cancelled) return;
        if (res.ok) {
          setSysData(data);
          setErrorMsg('');
        } else {
          setErrorMsg(data.error || 'Failed to fetch server status');
        }
      } catch (err: any) {
        if (cancelled || err?.name === 'AbortError') return;
        setErrorMsg(err?.message || 'Error communicating with proxy');
      } finally {
        if (activeController === controller) {
          activeController = null;
          if (!cancelled) {
            setIsLoading(false);
            pollTimer = setTimeout(() => {
              void fetchStatus(false);
            }, 5000);
          }
        }
      }
    };

    void fetchStatus(true);

    return () => {
      cancelled = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    };
  }, [agentUrl, refreshTrigger]);

  const handleSort = (field: 'cpu' | 'mem') => {
    if (sortBy === field) {
      setSortDesc((prev) => !prev);
    } else {
      setSortBy(field);
      setSortDesc(true);
    }
  };

  const userOptions = useMemo(
    () => buildFilterOptions((sysData?.processes || []).map((p) => p.user || 'unknown')),
    [sysData]
  );
  const stateOptions = useMemo(
    () => buildFilterOptions((sysData?.processes || []).map((p) => p.state || 'UNK')),
    [sysData]
  );

  const sortedProcesses = useMemo(() => {
    if (!sysData || !sysData.processes) return [];
    const filtered = sysData.processes.filter((p) => {
      if (userFilter.length > 0 && !userFilter.includes(p.user || 'unknown')) return false;
      if (stateFilter.length > 0 && !stateFilter.includes(p.state || 'UNK')) return false;
      return true;
    });
    return [...filtered].sort((a, b) => {
      const valA = a[sortBy] || 0;
      const valB = b[sortBy] || 0;
      return sortDesc ? valB - valA : valA - valB;
    });
  }, [sysData, sortBy, sortDesc, userFilter, stateFilter]);

  if (!agent) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[260px] bg-slate-900/60 border border-slate-800 rounded-xl p-8 text-center">
        <Server className="w-11 h-11 text-slate-600 mb-3" />
        {agents.length === 0 ? (
          <p className="text-slate-400 text-sm font-medium">
            {currentUserRole !== 'admin'
              ? '접근 가능한 에이전트 노드가 없습니다. 관리자에게 노드 접근 권한을 요청해 주세요.'
              : '등록된 에이전트 노드가 없습니다.'}
          </p>
        ) : (
          <>
            <p className="text-slate-300 text-sm font-medium mb-4">
              좌측 사이드바의 Agent Nodes 또는 아래 목록에서 서버 상태(htop)를 조회할 노드를 선택해 주세요.
            </p>
            <div className="flex flex-wrap justify-center gap-2 max-w-2xl">
              {agents.map((ag) => (
                <button
                  key={ag.id}
                  onClick={() => onSelectAgent(ag.id)}
                  className="flex items-center space-x-2 px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-blue-500/50 text-xs transition"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      ag.isOnline ? 'bg-emerald-400' : 'bg-rose-500'
                    }`}
                  />
                  <span className="font-semibold text-slate-200">{ag.name}</span>
                  <span className="font-mono text-[11px] text-slate-500">{ag.url}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  const cpuLoad = Math.min(100, Math.max(0, sysData?.cpu?.load ?? 0));
  const memTotal = sysData?.mem?.total ?? 0;
  const memUsed = sysData?.mem?.used ?? 0;
  const memPct = memTotal > 0 ? Math.min(100, Math.max(0, (memUsed / memTotal) * 100)) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="px-3 py-1.5 bg-blue-900/40 text-blue-300 rounded-lg border border-blue-800/50 flex items-center space-x-2">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                agent.isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-rose-500'
              }`}
            />
            <Server className="w-4 h-4" />
            <span className="text-sm font-semibold">{agent.name}</span>
            <span className="text-[11px] font-mono text-blue-300/70 hidden sm:inline">({agent.url})</span>
          </div>
          <span className="text-[11px] text-slate-500">5초 자동 갱신</span>
          {sysData?.scope === 'host' && (
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-950/70 text-emerald-300 border border-emerald-800/70">
              Host Server{sysData.cpu?.cores ? ` · ${sysData.cpu.cores} Cores` : ''}
            </span>
          )}
          {isLoading && <RefreshCw className="w-4 h-4 text-slate-400 animate-spin" />}
        </div>

        <div className="flex space-x-2">
          <button
            onClick={() => handleSort('cpu')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center space-x-1.5 border ${
              sortBy === 'cpu'
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>CPU 점유율 순 {sortBy === 'cpu' ? (sortDesc ? '↓' : '↑') : ''}</span>
          </button>
          <button
            onClick={() => handleSort('mem')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center space-x-1.5 border ${
              sortBy === 'mem'
                ? 'bg-purple-600 border-purple-500 text-white'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>메모리 점유율 순 {sortBy === 'mem' ? (sortDesc ? '↓' : '↑') : ''}</span>
          </button>
        </div>
      </div>

      {sysData?.scope === 'container' && (
        <div className="bg-amber-950/50 border border-amber-800/80 text-amber-200 px-4 py-3 rounded-xl flex items-start space-x-2.5 text-xs">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold">현재 호스트 서버가 아닌 Agent 컨테이너 내부 프로세스만 조회되고 있습니다.</p>
            <p className="text-amber-300/90">
              실제 서버의 프로세스/CPU/메모리를 보려면 해당 서버의 Agent <code className="font-mono text-white">docker-compose.yml</code>에{' '}
              <code className="font-mono text-white">pid: &quot;host&quot;</code> (또는 볼륨{' '}
              <code className="font-mono text-white">/proc:/host/proc:ro</code>)를 추가하고 Agent 컨테이너를 재생성하세요.
            </p>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="bg-rose-950/40 border border-rose-900/50 text-rose-400 px-4 py-3 rounded-xl flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span className="text-sm">{errorMsg}</span>
        </div>
      )}

      {sysData && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-center space-y-2">
              <div className="flex items-center justify-between text-slate-400">
                <div className="flex items-center space-x-2">
                  <Activity className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-bold uppercase tracking-wider">CPU Usage</span>
                </div>
                <span className="text-[11px] font-mono text-slate-500">
                  user {(sysData.cpu?.user ?? 0).toFixed(1)}% · sys {(sysData.cpu?.sys ?? 0).toFixed(1)}%
                </span>
              </div>
              <div className="flex items-baseline justify-between space-x-2">
                <span className="text-3xl font-bold text-slate-100">{cpuLoad.toFixed(1)}%</span>
                {sysData.loadAvg && sysData.loadAvg.length >= 3 && (
                  <span className="text-[11px] font-mono text-slate-400">
                    Load Avg: {sysData.loadAvg.slice(0, 3).map((v) => v.toFixed(2)).join(' / ')}
                  </span>
                )}
              </div>
              <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${cpuLoad}%` }}
                />
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-center space-y-2">
              <div className="flex items-center space-x-2 text-slate-400">
                <HardDrive className="w-4 h-4 text-purple-400" />
                <span className="text-xs font-bold uppercase tracking-wider">Memory Usage</span>
              </div>
              <div className="flex items-baseline space-x-2">
                <span className="text-3xl font-bold text-slate-100">{memPct.toFixed(1)}%</span>
                <span className="text-xs text-slate-400 font-mono">
                  {(memUsed / 1024 / 1024 / 1024).toFixed(1)} GB / {(memTotal / 1024 / 1024 / 1024).toFixed(1)} GB
                </span>
              </div>
              <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-purple-500 transition-all duration-300"
                  style={{ width: `${memPct}%` }}
                />
              </div>
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
            <ActiveFilterBar
              filteredCount={sortedProcesses.length}
              totalCount={sysData.processes?.length || 0}
              onClearAll={() => {
                setUserFilter([]);
                setStateFilter([]);
              }}
              items={[
                { key: 'user', label: 'User', selected: userFilter, onClear: () => setUserFilter([]) },
                { key: 'state', label: 'State', selected: stateFilter, onClear: () => setStateFilter([]) },
              ]}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-950 text-slate-400 border-b border-slate-800 text-[11px] uppercase tracking-wider">
                    <th className="px-4 py-3 font-semibold">PID</th>
                    <th className="px-4 py-3 font-semibold">
                      <ColumnFilterHeader
                        label="User"
                        options={userOptions}
                        selected={userFilter}
                        onChange={setUserFilter}
                      />
                    </th>
                    <th className="px-4 py-3 font-semibold">Command</th>
                    <th className="px-4 py-3 font-semibold w-24">CPU %</th>
                    <th className="px-4 py-3 font-semibold w-24">MEM %</th>
                    <th className="px-4 py-3 font-semibold w-28">
                      <ColumnFilterHeader
                        label="State"
                        options={stateOptions}
                        selected={stateFilter}
                        onChange={setStateFilter}
                      />
                    </th>
                  </tr>
                </thead>
                <tbody className="text-sm divide-y divide-slate-800/50">
                  {sortedProcesses.slice(0, 100).map((proc, idx) => (
                    <tr key={`${proc.pid}-${idx}`} className="hover:bg-slate-800/30 transition">
                      <td className="px-4 py-2 text-slate-300 font-mono text-xs">{proc.pid}</td>
                      <td className="px-4 py-2 text-slate-400 text-xs">{proc.user}</td>
                      <td className="px-4 py-2 font-medium text-slate-200 truncate max-w-[340px]" title={proc.name}>
                        {proc.name}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs text-emerald-400">{(proc.cpu ?? 0).toFixed(1)}%</td>
                      <td
                        className="px-4 py-2 font-mono text-xs text-purple-400"
                        title={
                          proc.memRssBytes
                            ? `RSS: ${(proc.memRssBytes / 1024 / 1024).toFixed(1)} MB`
                            : undefined
                        }
                      >
                        {(proc.mem ?? 0).toFixed(1)}%
                      </td>
                      <td className="px-4 py-2">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-800 text-slate-300 uppercase tracking-wide">
                          {proc.state || 'UNK'}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {sortedProcesses.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500 text-sm">
                        프로세스 정보가 없습니다.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
