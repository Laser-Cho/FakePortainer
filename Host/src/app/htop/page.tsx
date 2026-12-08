'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import Navbar from '../../components/Navbar';
import Sidebar from '../../components/Sidebar';
import PasswordChangeModal from '../../components/PasswordChangeModal';
import TwoFactorModal from '../../components/TwoFactorModal';
import IdleTimeoutGuard from '../../components/IdleTimeoutGuard';
import HtopPanel from '../../components/HtopPanel';
import { AgentConfig } from '../../lib/types';
import { checkAgentHealthInfo } from '../../lib/api';
import { Activity, Lock } from 'lucide-react';

export default function HtopPage() {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('all');

  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  const [currentUserRealName, setCurrentUserRealName] = useState<string | null>(null);
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [isPasswordChangeOpen, setIsPasswordChangeOpen] = useState(false);
  const [isTwoFactorOpen, setIsTwoFactorOpen] = useState(false);
  const [appTitle, setAppTitle] = useState<string>('DockWatch');
  const [showVersions, setShowVersions] = useState<boolean>(true);
  const [hostVersion, setHostVersion] = useState<string | null>(null);
  const [hostBuiltAt, setHostBuiltAt] = useState<string | null>(null);
  const [hostVariant, setHostVariant] = useState<string | null>(null);
  const agentsRef = useRef<AgentConfig[]>([]);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    fetch('/api/config', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (data.appTitle) {
          setAppTitle(data.appTitle);
          document.title = `${data.appTitle} - Server Htop`;
        }
        if (typeof data.showVersions === 'boolean') setShowVersions(data.showVersions);
        setHostVersion(data.hostVersion || null);
        setHostBuiltAt(data.hostBuiltAt || null);
        setHostVariant(data.hostVariant || null);
      })
      .catch(() => {});
  }, []);

  const handleSessionTerminated = useCallback((reason: 'idle_timeout' | 'concurrent_session') => {
    window.location.href = `/?reason=${encodeURIComponent(reason)}`;
  }, []);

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

  const runHealthChecks = useCallback(async (list?: AgentConfig[]) => {
    const targets = list ?? agentsRef.current;
    if (targets.length === 0) return;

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
  }, []);

  const fetchWatchListAgents = useCallback(async () => {
    try {
      const res = await fetch('/api/agents', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        const watchList: AgentConfig[] = data.agents || [];
        setAgents(watchList);
        if (watchList.length > 0) {
          void runHealthChecks(watchList);
        }
      }
    } catch (e) {
      console.error('Failed to fetch watch list agents', e);
    }
  }, [runHealthChecks]);

  useEffect(() => {
    if (authToken) {
      fetchWatchListAgents();
    }
  }, [authToken, fetchWatchListAgents]);

  useEffect(() => {
    if (!authToken) return;
    const intervalId = setInterval(() => {
      void runHealthChecks();
    }, 30000);
    return () => {
      clearInterval(intervalId);
    };
  }, [authToken, runHealthChecks]);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) || null;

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
        <p className="text-xs text-slate-400 mb-4">서버 상황 조회(htop) 페이지에 접근하려면 먼저 로그인해야 합니다.</p>
        <Link href="/" className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-xl">
          로그인 화면으로 이동
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-slate-950 text-slate-100">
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
        onLogout={async () => {
          await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
          window.location.href = '/';
        }}
        onOpenChangePassword={() => setIsPasswordChangeOpen(true)}
        onOpenTwoFactor={() => setIsTwoFactorOpen(true)}
      />

      <div className="flex flex-1 w-full max-w-[1920px] mx-auto min-h-0 overflow-hidden">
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

        <main className="flex-1 min-w-0 h-full p-6 overflow-y-auto">
          <div className="mb-6">
            <h1 className="text-xl font-bold flex items-center space-x-2">
              <Activity className="w-6 h-6 text-emerald-400" />
              <span>서버 상황 조회 (htop)</span>
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              에이전트 노드의 실시간 프로세스 및 리소스 점유율을 확인합니다.
            </p>
          </div>

          <HtopPanel
            agent={selectedAgentId === 'all' ? null : selectedAgent}
            agents={agents}
            onSelectAgent={setSelectedAgentId}
            currentUserRole={currentUserRole}
          />
        </main>
      </div>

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
