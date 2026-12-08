'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import Navbar from '../../components/Navbar';
import Sidebar from '../../components/Sidebar';
import ConfirmModal from '../../components/ConfirmModal';
import VolumeTable from '../../components/VolumeTable';
import PasswordChangeModal from '../../components/PasswordChangeModal';
import TwoFactorModal from '../../components/TwoFactorModal';
import IdleTimeoutGuard from '../../components/IdleTimeoutGuard';
import { AgentConfig, NodePermission, VolumeInfo } from '../../lib/types';
import { canModifyNode, normalizeNodeUrl } from '../../lib/permissions';
import { checkAgentHealthInfo, fetchVolumes, deleteVolume } from '../../lib/api';
import { HardDrive, RefreshCw, ShieldAlert, Lock } from 'lucide-react';

export default function VolumesPage() {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('all');
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<{ volume: VolumeInfo; agent: AgentConfig } | null>(null);

  const [isPasswordChangeOpen, setIsPasswordChangeOpen] = useState(false);
  const [isTwoFactorOpen, setIsTwoFactorOpen] = useState(false);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  const [currentUserRealName, setCurrentUserRealName] = useState<string | null>(null);
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null);
  const [currentUserNodePermissions, setCurrentUserNodePermissions] = useState<Record<string, NodePermission>>({});
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [hasCheckedHealth, setHasCheckedHealth] = useState(false);
  const agentsRef = useRef<AgentConfig[]>([]);
  const loadRequestIdRef = useRef(0);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  const runHealthChecks = useCallback(async (list?: AgentConfig[]) => {
    const targets = list ?? agentsRef.current;
    if (targets.length === 0) {
      setHasCheckedHealth(true);
      return;
    }

    const results = await Promise.all(
      targets.map(async (ag) => ({
        url: ag.url,
        health: await checkAgentHealthInfo(ag),
      }))
    );
    const statusMap = new Map(results.map((r) => [r.url, r.health]));

    setAgents((latest) => {
      let changed = false;
      const next = latest.map((item) => {
        const info = statusMap.get(item.url);
        if (!info) return item;
        const nextOnline = info.isOnline;
        const nextVersion = info.isOnline ? info.version : undefined;
        const nextBuiltAt = info.isOnline ? info.builtAt : undefined;
        const nextVariant = info.isOnline ? info.variant : undefined;
        if (
          nextOnline !== item.isOnline ||
          nextVersion !== item.version ||
          nextBuiltAt !== item.builtAt ||
          nextVariant !== item.variant
        ) {
          changed = true;
        }
        return {
          ...item,
          isOnline: nextOnline,
          version: nextVersion,
          builtAt: nextBuiltAt,
          variant: nextVariant,
        };
      });
      return changed ? next : latest;
    });
    setHasCheckedHealth(true);
  }, []);

  const fetchWatchListAgents = useCallback(async () => {
    try {
      const res = await fetch('/api/agents', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        const watchList: AgentConfig[] = data.agents || [];
        setHasCheckedHealth(false);
        setAgents(watchList);
        if (watchList.length > 0) {
          void runHealthChecks(watchList);
        } else {
          setHasCheckedHealth(true);
        }
      }
    } catch (e) {
      console.error('Failed to fetch watch list agents', e);
    }
  }, [runHealthChecks]);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data.authenticated && data.user && !data.user.requirePasswordChange) {
            setAuthToken('authenticated');
            setCurrentUser(data.user.username);
            setCurrentUserRealName(data.user.name);
            setCurrentUserRole(data.user.role);
            setCurrentUserNodePermissions(data.user.nodePermissions || {});
            setTwoFactorEnabled(!!data.user.twoFactorEnabled);
          }
        }
      } catch {}
      finally {
        setIsCheckingAuth(false);
      }
    };
    checkAuth();
  }, []);

  useEffect(() => {
    if (authToken) {
      fetchWatchListAgents();
    }
  }, [authToken, fetchWatchListAgents]);

  useEffect(() => {
    if (!authToken) return;
    const interval = setInterval(() => {
      void runHealthChecks();
    }, 10000);
    return () => {
      clearInterval(interval);
    };
  }, [authToken, runHealthChecks]);

  const recordHistory = async (
    agentName: string,
    agentUrl: string,
    actionType: string,
    detail: string
  ) => {
    try {
      await fetch('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentName,
          agentUrl,
          actionType,
          detail,
        }),
      });
    } catch (e) {
      console.error('Failed to record history', e);
    }
  };

  const canModifyAgent = useCallback(
    (agentUrl?: string) => {
      if (currentUserRole === 'admin') return true;
      if (!agentUrl) return false;
      const norm = normalizeNodeUrl(agentUrl);
      const matched = agents.find((a) => normalizeNodeUrl(a.url) === norm);
      if (matched?.permission) return matched.permission === 'modify';
      return canModifyNode(currentUserRole, currentUserNodePermissions, agentUrl);
    },
    [currentUserRole, currentUserNodePermissions, agents]
  );

  const onlineAgentKey = agents
    .filter((a) => a.isOnline)
    .map((a) => a.url)
    .sort()
    .join(',');
  const selectedOnline =
    selectedAgentId === 'all'
      ? onlineAgentKey
      : String(agents.find((a) => a.id === selectedAgentId)?.isOnline ?? false);

  const loadVolumes = useCallback(async () => {
    if (!authToken) return;
    const reqId = ++loadRequestIdRef.current;
    const currentAgents = agentsRef.current;
    if (currentAgents.length === 0) {
      setVolumes([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setErrorMsg('');

    try {
      if (selectedAgentId === 'all') {
        const targetAgents = currentAgents.filter((a) => a.isOnline);
        if (targetAgents.length === 0) {
          if (reqId !== loadRequestIdRef.current) return;
          if (hasCheckedHealth) {
            setErrorMsg('All registered agent nodes are currently offline.');
          }
          setVolumes([]);
          return;
        }

        const volumeResults = await Promise.all(
          targetAgents.map(async (ag) => {
            try {
              const vList = await fetchVolumes(ag);
              return vList.map((v) => ({
                ...v,
                agentName: ag.name,
                agentUrl: ag.url,
              }));
            } catch {
              return [];
            }
          })
        );

        if (reqId !== loadRequestIdRef.current) return;
        setVolumes(volumeResults.flat());
      } else {
        const targetAgent = currentAgents.find((a) => a.id === selectedAgentId);
        if (!targetAgent) {
          if (reqId !== loadRequestIdRef.current) return;
          setVolumes([]);
          return;
        }
        if (!targetAgent.isOnline && hasCheckedHealth) {
          if (reqId !== loadRequestIdRef.current) return;
          setErrorMsg(`Agent node '${targetAgent.name}' is currently offline.`);
          setVolumes([]);
          return;
        }
        if (!targetAgent.isOnline) {
          return;
        }

        const vList = await fetchVolumes(targetAgent);
        if (reqId !== loadRequestIdRef.current) return;
        setVolumes(vList.map((v) => ({ ...v, agentName: targetAgent.name, agentUrl: targetAgent.url })));
      }
    } catch (err: any) {
      if (reqId !== loadRequestIdRef.current) return;
      setErrorMsg(err.message || 'Failed to load volume list');
    } finally {
      if (reqId === loadRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [authToken, selectedAgentId, hasCheckedHealth]);

  useEffect(() => {
    if (authToken && agents.length > 0) {
      loadVolumes();
    }
  }, [authToken, agents.length, selectedAgentId, selectedOnline, hasCheckedHealth, loadVolumes]);

  const handleSessionTerminated = useCallback((reason: 'idle_timeout' | 'concurrent_session') => {
    window.location.href = `/?reason=${encodeURIComponent(reason)}`;
  }, []);

  const handleDeleteVolumeConfirm = async () => {
    if (!deleteTarget) return;
    const { volume, agent } = deleteTarget;

    try {
      await deleteVolume(agent, volume.name);
      await recordHistory(agent.name, agent.url, 'VOLUME_DELETE', `Deleted volume '${volume.name}'`);
      await loadVolumes();
    } catch (err: any) {
      alert(`볼륨 삭제 실패: ${err.message}`);
    } finally {
      setDeleteTarget(null);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    window.location.href = '/';
  };

  const [appTitle, setAppTitle] = useState<string>('DockWatch');
  const [showVersions, setShowVersions] = useState<boolean>(true);
  const [hostVersion, setHostVersion] = useState<string | null>(null);
  const [hostBuiltAt, setHostBuiltAt] = useState<string | null>(null);
  const [hostVariant, setHostVariant] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/config', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (data.appTitle) {
          setAppTitle(data.appTitle);
          document.title = `${data.appTitle} - Volumes`;
        }
        if (typeof data.showVersions === 'boolean') setShowVersions(data.showVersions);
        setHostVersion(data.hostVersion || null);
        setHostBuiltAt(data.hostBuiltAt || null);
        setHostVariant(data.hostVariant || null);
      })
      .catch(() => {});
  }, []);

  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mr-3" />
        <span>Verifying Authentication...</span>
      </div>
    );
  }

  if (!authToken) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6 text-slate-200">
        <Lock className="w-10 h-10 text-blue-400 mb-3" />
        <h2 className="text-lg font-bold mb-1">인증이 필요합니다</h2>
        <p className="text-xs text-slate-400 mb-4">볼륨 관리 페이지에 접근하려면 먼저 로그인해야 합니다.</p>
        <Link href="/" className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-xl">
          로그인 화면으로 이동
        </Link>
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden bg-slate-950 text-slate-100 flex flex-col font-sans">
      <IdleTimeoutGuard
        isAuthenticated={!!authToken}
        onSessionTerminated={handleSessionTerminated}
      />

      <Navbar
        appTitle={appTitle}
        showVersions={showVersions}
        hostVersion={hostVersion}
        hostBuiltAt={hostBuiltAt}
        hostVariant={hostVariant}
        agents={agents}
        selectedAgentId={selectedAgentId}
        onSelectAgent={setSelectedAgentId}
        onOpenAddAgent={() => {
          window.location.href = '/?addAgent=1';
        }}
        isAuthenticated={!!authToken}
        currentUser={currentUser}
        currentUserRealName={currentUserRealName}
        currentUserRole={currentUserRole}
        twoFactorEnabled={twoFactorEnabled}
        onOpenLogin={() => {
          window.location.href = '/';
        }}
        onLogout={handleLogout}
        onOpenChangePassword={() => setIsPasswordChangeOpen(true)}
        onOpenTwoFactor={() => setIsTwoFactorOpen(true)}
      />

      <div className="flex-1 flex w-full max-w-[1920px] mx-auto min-h-0 overflow-hidden">
        <Sidebar
          agents={agents}
          selectedAgentId={selectedAgentId}
          onSelectAgent={setSelectedAgentId}
          onOpenAddAgent={() => {
            window.location.href = '/?addAgent=1';
          }}
          currentUserRole={currentUserRole}
          showVersions={showVersions}
        />

        <main className="flex-1 min-w-0 h-full overflow-y-auto p-4 sm:p-6 md:p-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
            <div>
              <h1 className="text-2xl font-bold text-slate-100 flex items-center space-x-2.5">
                <HardDrive className="w-6 h-6 text-purple-400" />
                <span>도커 볼륨 관리 (Docker Volumes)</span>
              </h1>
              <p className="text-xs text-slate-400 mt-1">
                등록된 각 서버 노드의 영구 데이터 볼륨 및 연결된 컨테이너(Attached Containers) 관제
              </p>
            </div>

            <button
              onClick={loadVolumes}
              disabled={isLoading}
              className="flex items-center space-x-1.5 text-xs text-slate-300 bg-slate-900 border border-slate-800 px-3 py-2 rounded-xl hover:bg-slate-800 transition shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>볼륨 목록 새로고침</span>
            </button>
          </div>

          {errorMsg && (
            <div className="mb-6 p-4 rounded-xl bg-rose-950/40 border border-rose-800/60 text-rose-300 text-xs flex items-center space-x-2">
              <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          <VolumeTable
            key={selectedAgentId}
            volumes={volumes}
            agents={agents}
            isLoading={isLoading}
            onDeleteVolume={(volume, agent) => setDeleteTarget({ volume, agent })}
            currentUserRole={currentUserRole}
            canModifyNode={canModifyAgent}
          />
        </main>
      </div>

      {deleteTarget && (
        <ConfirmModal
          isOpen={!!deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onConfirm={handleDeleteVolumeConfirm}
          actionType="delete_volume"
          title="도커 볼륨 영구 삭제 확인"
          description={`볼륨 '${deleteTarget.volume.name}'을(를) 삭제하시겠습니까? 볼륨 내부 데이터가 완전히 제거됩니다.`}
          confirmText="볼륨 영구 삭제"
          requireMatchText={deleteTarget.volume.name}
        />
      )}

      {isPasswordChangeOpen && (
        <PasswordChangeModal
          isOpen={isPasswordChangeOpen}
          onClose={() => setIsPasswordChangeOpen(false)}
          username={currentUser || ''}
        />
      )}

      <TwoFactorModal
        isOpen={isTwoFactorOpen}
        onClose={() => setIsTwoFactorOpen(false)}
        onStatusChange={(enabled) => setTwoFactorEnabled(enabled)}
      />
    </div>
  );
}
