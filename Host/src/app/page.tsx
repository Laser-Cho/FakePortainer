'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Navbar from '../components/Navbar';
import Sidebar from '../components/Sidebar';
import ContainerTable from '../components/ContainerTable';
import ImageTable from '../components/ImageTable';
import VolumeTable from '../components/VolumeTable';
import ConfirmModal from '../components/ConfirmModal';
import LogViewerModal from '../components/LogViewerModal';
import AgentModal from '../components/AgentModal';
import PasswordChangeModal from '../components/PasswordChangeModal';
import ServerLogModal from '../components/ServerLogModal';
import HtopPanel from '../components/HtopPanel';
import IdleTimeoutGuard from '../components/IdleTimeoutGuard';
import TwoFactorModal from '../components/TwoFactorModal';
import { AgentConfig, ContainerInfo, ImageInfo, NodePermission, VolumeInfo } from '../lib/types';
import { canModifyNode, normalizeNodeUrl } from '../lib/permissions';
import {
  fetchContainers,
  controlContainer,
  fetchImages,
  pruneImages,
  fetchVolumes,
  deleteVolume,
  checkAgentHealthInfo,
} from '../lib/api';
import { Server, Box, Layers, PlayCircle, StopCircle, RefreshCw, ShieldAlert, Trash2, PlusCircle, HardDrive, BellRing, X, Activity } from 'lucide-react';

export default function Home() {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('all');

  const [activeTab, setActiveTab] = useState<'containers' | 'images' | 'volumes' | 'htop' | 'agents'>('containers');
  const [htopRefreshKey, setHtopRefreshKey] = useState(0);

  const [containers, setContainers] = useState<ContainerInfo[]>([]);
  const [images, setImages] = useState<ImageInfo[]>([]);
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Modals & Auth State
  const [isAddAgentOpen, setIsAddAgentOpen] = useState(false);
  const [isTwoFactorOpen, setIsTwoFactorOpen] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  const [currentUserRealName, setCurrentUserRealName] = useState<string | null>(null);
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null);
  const [currentUserNodePermissions, setCurrentUserNodePermissions] = useState<Record<string, NodePermission>>({});
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [isPasswordChangeOpen, setIsPasswordChangeOpen] = useState(false);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [selectedLogContainer, setSelectedLogContainer] = useState<ContainerInfo | null>(null);
  const [serverLogAgent, setServerLogAgent] = useState<AgentConfig | null>(null);
  const [deleteVolumeTarget, setDeleteVolumeTarget] = useState<{ volume: VolumeInfo; agent: AgentConfig } | null>(null);

  // Security Gate States
  const [gateExpiredUsername, setGateExpiredUsername] = useState('');
  const [gateTab, setGateTab] = useState<'login' | 'register'>('login');
  const [gateRegComplexityMet, setGateRegComplexityMet] = useState(false);
  const [gateRequires2FA, setGateRequires2FA] = useState(false);
  const [gateNotice, setGateNotice] = useState('');
  const [adminAlertBanner, setAdminAlertBanner] = useState<any>(null);

  // Config / App Title State
  const [appTitle, setAppTitle] = useState<string>('DockWatch');
  const [showVersions, setShowVersions] = useState<boolean>(true);
  const [hostVersion, setHostVersion] = useState<string | null>(null);
  const [hostBuiltAt, setHostBuiltAt] = useState<string | null>(null);
  const [hostVariant, setHostVariant] = useState<string | null>(null);
  const [hasCheckedHealth, setHasCheckedHealth] = useState(false);
  const agentsRef = useRef<AgentConfig[]>([]);
  const loadRequestIdRef = useRef(0);
  const controlRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadAgentDataRef = useRef<() => Promise<void>>(async () => {});
  const gateTabTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gateLoginFormRef = useRef<HTMLFormElement | null>(null);
  const pendingAddAgentParamRef = useRef(false);

  const mergeAgentStatuses = useCallback((nextList: AgentConfig[], prevList: AgentConfig[]) => {
    const prevByUrl = new Map(prevList.map((a) => [normalizeNodeUrl(a.url), a]));
    return nextList.map((ag) => {
      const existing = prevByUrl.get(normalizeNodeUrl(ag.url));
      if (!existing) return ag;
      return {
        ...ag,
        isOnline: existing.isOnline,
        version: existing.version,
        builtAt: existing.builtAt,
        variant: existing.variant,
      };
    });
  }, []);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    return () => {
      if (controlRefreshTimerRef.current) clearTimeout(controlRefreshTimerRef.current);
      if (gateTabTimerRef.current) clearTimeout(gateTabTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const reason = params.get('reason');
    const addAgent = params.get('addAgent');
    if (reason === 'concurrent_session') {
      setGateNotice('동일 계정으로 다른 위치에서 로그인하여 현재 세션이 종료되었습니다.');
    } else if (reason === 'idle_timeout') {
      setGateNotice('보안 정책에 따라 10분 이상 미활동으로 자동 로그아웃되었습니다. 다시 로그인해 주세요.');
    }
    if (addAgent === '1') {
      pendingAddAgentParamRef.current = true;
    }
    if (reason || addAgent) {
      window.history.replaceState({}, '', '/');
    }
  }, []);

  useEffect(() => {
    fetch('/api/config', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (data.appTitle) {
          setAppTitle(data.appTitle);
          document.title = `${data.appTitle} - Control Plane`;
        }
        if (typeof data.showVersions === 'boolean') setShowVersions(data.showVersions);
        setHostVersion(data.hostVersion || null);
        setHostBuiltAt(data.hostBuiltAt || null);
        setHostVariant(data.hostVariant || null);
      })
      .catch(() => {});
  }, []);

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
          setSelectedAgentId((prev) =>
            prev === 'all' || (prev && watchList.some((a) => a.id === prev)) ? prev : 'all'
          );
          void runHealthChecks(watchList);
        } else {
          setSelectedAgentId('all');
          setHasCheckedHealth(true);
        }
      }
    } catch (e) {
      console.error('Failed to fetch watch list agents', e);
    }
  }, [runHealthChecks]);

  // Initial Auth Check (/api/auth/me)
  useEffect(() => {
    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data.authenticated && data.user) {
            if (data.user.requirePasswordChange) {
              setGateExpiredUsername(data.user.username);
              setIsPasswordChangeOpen(true);
            } else {
              setAuthToken('authenticated');
              setCurrentUser(data.user.username);
              setCurrentUserRealName(data.user.name);
              setCurrentUserRole(data.user.role);
              setCurrentUserNodePermissions(data.user.nodePermissions || {});
              setTwoFactorEnabled(!!data.user.twoFactorEnabled);
            }
          }
        }
      } catch (e) {
        console.error('Auth check error', e);
      } finally {
        setIsCheckingAuth(false);
      }
    };
    checkAuth();
  }, []);

  useEffect(() => {
    if (authToken) {
      fetchWatchListAgents();
    } else {
      setAgents([]);
      setContainers([]);
      setImages([]);
      setVolumes([]);
      setHasCheckedHealth(false);
    }
  }, [authToken, fetchWatchListAgents]);

  const recordHistory = async (
    agentName: string,
    agentUrl: string,
    actionType: string,
    detail: string,
    containerId?: string,
    containerName?: string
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
          containerId,
          containerName,
        }),
      });
    } catch (e) {
      console.error('Failed to record history', e);
    }
  };

  const handleLoginSuccess = (
    username: string,
    name?: string,
    role?: string,
    extras?: {
      twoFactorEnabled?: boolean;
      adminAlertInfo?: any;
      nodePermissions?: Record<string, NodePermission>;
    }
  ) => {
    setAuthToken('authenticated');
    setCurrentUser(username);
    if (name) setCurrentUserRealName(name);
    if (role) setCurrentUserRole(role);
    setCurrentUserNodePermissions(extras?.nodePermissions || {});
    setTwoFactorEnabled(!!extras?.twoFactorEnabled);
    if (extras?.adminAlertInfo) {
      setAdminAlertBanner(extras.adminAlertInfo);
    }
    setGateNotice('');
  };

  const resetSessionState = useCallback(() => {
    if (controlRefreshTimerRef.current) {
      clearTimeout(controlRefreshTimerRef.current);
      controlRefreshTimerRef.current = null;
    }
    loadRequestIdRef.current += 1;
    setAuthToken(null);
    setCurrentUser(null);
    setCurrentUserRealName(null);
    setCurrentUserRole(null);
    setCurrentUserNodePermissions({});
    setTwoFactorEnabled(false);
    setAdminAlertBanner(null);
    setIsAddAgentOpen(false);
    setIsPasswordChangeOpen(false);
    setIsTwoFactorOpen(false);
    setSelectedLogContainer(null);
    setServerLogAgent(null);
    setDeleteVolumeTarget(null);
    setErrorMsg('');
    setSelectedAgentId('all');
    setActiveTab('containers');
    setGateRequires2FA(false);
    setGateExpiredUsername('');
  }, []);

  useEffect(() => {
    if (pendingAddAgentParamRef.current && authToken && currentUserRole === 'admin') {
      pendingAddAgentParamRef.current = false;
      setIsAddAgentOpen(true);
    }
  }, [authToken, currentUserRole]);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (e) {}
    resetSessionState();
    setGateNotice('');
  };

  const handleSessionTerminated = useCallback(
    (reason: 'idle_timeout' | 'concurrent_session') => {
      resetSessionState();
      setGateNotice(
        reason === 'concurrent_session'
          ? '동일 계정으로 다른 위치에서 로그인하여 현재 세션이 종료되었습니다.'
          : '보안 정책에 따라 10분 이상 미활동으로 자동 로그아웃되었습니다. 다시 로그인해 주세요.'
      );
    },
    [resetSessionState]
  );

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

  const selectedAgent =
    selectedAgentId === 'all' ? undefined : agents.find((a) => a.id === selectedAgentId);

  const onlineAgentKey = agents
    .filter((a) => a.isOnline)
    .map((a) => a.url)
    .sort()
    .join(',');
  const selectedOnline =
    selectedAgentId === 'all'
      ? onlineAgentKey
      : String(agents.find((a) => a.id === selectedAgentId)?.isOnline ?? false);

  // Health checks: Polling every 10s when authenticated
  useEffect(() => {
    if (!authToken) return;
    const interval = setInterval(() => {
      void runHealthChecks();
    }, 10000);
    return () => {
      clearInterval(interval);
    };
  }, [authToken, runHealthChecks]);

  const loadAgentData = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;

    if (!authToken || !selectedAgentId) {
      setContainers([]);
      setImages([]);
      setVolumes([]);
      setErrorMsg('');
      setIsLoading(false);
      return;
    }

    const currentAgents = agentsRef.current;
    setIsLoading(true);
    setErrorMsg('');

    try {
      if (selectedAgentId === 'all') {
        const targetAgents = currentAgents.filter((a) => a.isOnline);
        if (targetAgents.length === 0 && currentAgents.length > 0) {
          if (reqId !== loadRequestIdRef.current) return;
          if (hasCheckedHealth) {
            setErrorMsg('All registered agent nodes are currently offline.');
          }
          setContainers([]);
          setImages([]);
          setVolumes([]);
          return;
        }

        const results = await Promise.all(
          targetAgents.map(async (ag) => {
            const [cList, iList, vList] = await Promise.all([
              fetchContainers(ag).catch(() => []),
              fetchImages(ag).catch(() => []),
              fetchVolumes(ag).catch(() => []),
            ]);
            const taggedContainers = cList.map((c) => ({
              ...c,
              agentName: ag.name,
              agentUrl: ag.url,
            }));
            const taggedVolumes = vList.map((v) => ({
              ...v,
              agentName: ag.name,
              agentUrl: ag.url,
            }));
            return { containers: taggedContainers, images: iList, volumes: taggedVolumes };
          })
        );

        if (reqId !== loadRequestIdRef.current) return;
        setContainers(results.flatMap((r) => r.containers));
        setImages(results.flatMap((r) => r.images));
        setVolumes(results.flatMap((r) => r.volumes));
      } else {
        const targetAgent = currentAgents.find((a) => a.id === selectedAgentId);
        if (!targetAgent) {
          if (reqId !== loadRequestIdRef.current) return;
          setContainers([]);
          setImages([]);
          setVolumes([]);
          return;
        }

        if (!targetAgent.isOnline && hasCheckedHealth) {
          if (reqId !== loadRequestIdRef.current) return;
          setErrorMsg(`Agent node '${targetAgent.name}' is currently offline.`);
          setContainers([]);
          setImages([]);
          setVolumes([]);
          return;
        }
        if (!targetAgent.isOnline) {
          return;
        }

        let singleError = '';
        const [cList, iList, vList] = await Promise.all([
          fetchContainers(targetAgent).catch((e) => {
            singleError = e.message;
            return [];
          }),
          fetchImages(targetAgent).catch(() => []),
          fetchVolumes(targetAgent).catch(() => []),
        ]);

        if (reqId !== loadRequestIdRef.current) return;
        if (singleError) setErrorMsg(singleError);
        setContainers(
          cList.map((c) => ({
            ...c,
            agentName: targetAgent.name,
            agentUrl: targetAgent.url,
          }))
        );
        setImages(iList);
        setVolumes(
          vList.map((v) => ({
            ...v,
            agentName: targetAgent.name,
            agentUrl: targetAgent.url,
          }))
        );
      }
    } catch (err: any) {
      if (reqId !== loadRequestIdRef.current) return;
      setErrorMsg(err.message || 'Failed to communicate with Agent(s)');
    } finally {
      if (reqId === loadRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [authToken, selectedAgentId, hasCheckedHealth]);

  useEffect(() => {
    loadAgentDataRef.current = loadAgentData;
  }, [loadAgentData]);

  useEffect(() => {
    if (authToken && selectedAgentId) {
      loadAgentData();
    }
  }, [authToken, selectedAgentId, selectedOnline, hasCheckedHealth, loadAgentData]);

  const handleControlContainer = async (
    containerId: string,
    action: 'start' | 'stop' | 'restart' | 'remove',
    removeVolumes?: boolean,
    agentUrl?: string
  ) => {
    const resolvedUrl = agentUrl
      ? normalizeNodeUrl(agentUrl)
      : (() => {
          const tc = containers.find((c) => c.id === containerId);
          return tc?.agentUrl ? normalizeNodeUrl(tc.agentUrl) : '';
        })();
    const targetAgent = resolvedUrl
      ? agents.find((a) => normalizeNodeUrl(a.url) === resolvedUrl) || selectedAgent
      : selectedAgent;

    if (!targetAgent) return;
    const targetContainer = containers.find(
      (c) => c.id === containerId && (!resolvedUrl || (c.agentUrl && normalizeNodeUrl(c.agentUrl) === resolvedUrl))
    );
    try {
      await controlContainer(targetAgent, containerId, action, removeVolumes);

      const actionUpper = action === 'remove' ? 'DELETE' : action.toUpperCase();
      const containerName = targetContainer?.name || containerId;
      const volText = removeVolumes ? ' (with associated volumes)' : '';
      await recordHistory(
        targetAgent.name,
        targetAgent.url,
        actionUpper,
        `Container '${containerName}' ${action}ed successfully on ${targetAgent.name}${volText}`,
        containerId,
        containerName
      );

      if (controlRefreshTimerRef.current) {
        clearTimeout(controlRefreshTimerRef.current);
      }
      controlRefreshTimerRef.current = setTimeout(() => {
        controlRefreshTimerRef.current = null;
        void loadAgentDataRef.current();
      }, 1000);
    } catch (e: any) {
      alert(`Action error: ${e.message}`);
    }
  };

  const handlePruneImages = async () => {
    if (selectedAgentId === 'all') {
      const targetAgents = agents.filter((a) => a.isOnline && canModifyAgent(a.url));
      if (targetAgents.length === 0) {
        alert('변경 권한이 있는 온라인 에이전트 노드가 없습니다.');
        return;
      }
      try {
        const results = await Promise.allSettled(
          targetAgents.map(async (ag) => {
            const res = await pruneImages(ag);
            const reclaimedMB = Math.round((res.spaceReclaimed || 0) / 1024 / 1024);
            await recordHistory(
              ag.name,
              ag.url,
              'PRUNE_IMAGES',
              `Pruned dangling images on ${ag.name}, reclaimed ${reclaimedMB} MB`
            );
            return res.spaceReclaimed || 0;
          })
        );
        const succeeded = results.filter((r): r is PromiseFulfilledResult<number> => r.status === 'fulfilled');
        const failed = results.filter((r) => r.status === 'rejected');
        const totalReclaimedMB = Math.round(
          succeeded.reduce((acc, r) => acc + r.value, 0) / 1024 / 1024
        );
        if (failed.length > 0) {
          alert(`Pruned ${succeeded.length}/${targetAgents.length} nodes (${failed.length} failed). Reclaimed ${totalReclaimedMB} MB`);
        } else {
          alert(`Pruned successfully across ${succeeded.length} node(s)! Reclaimed ${totalReclaimedMB} MB`);
        }
        await loadAgentData();
      } catch (err: any) {
        alert(`Prune error: ${err.message}`);
      }
      return;
    }

    const targetAgent = agents.find((a) => a.id === selectedAgentId);
    if (!targetAgent) return;
    try {
      const res = await pruneImages(targetAgent);
      const reclaimedMB = Math.round((res.spaceReclaimed || 0) / 1024 / 1024);
      alert(`Pruned successfully! Reclaimed ${reclaimedMB} MB`);

      await recordHistory(
        targetAgent.name,
        targetAgent.url,
        'PRUNE_IMAGES',
        `Pruned dangling images on ${targetAgent.name}, reclaimed ${reclaimedMB} MB`
      );

      await loadAgentData();
    } catch (err: any) {
      alert(`Prune error: ${err.message}`);
    }
  };

  const handleDeleteVolumeConfirm = async () => {
    if (!deleteVolumeTarget) return;
    const { volume, agent } = deleteVolumeTarget;

    try {
      await deleteVolume(agent, volume.name);
      await recordHistory(
        agent.name,
        agent.url,
        'VOLUME_DELETE',
        `Deleted volume '${volume.name}' on ${agent.name}`
      );
      await loadAgentData();
    } catch (err: any) {
      alert(`볼륨 삭제 실패: ${err.message}`);
    } finally {
      setDeleteVolumeTarget(null);
    }
  };

  const handleAddAgent = async (newAgent: AgentConfig) => {
    try {
      const res = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newAgent.name,
          url: newAgent.url,
          token: newAgent.token,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const rawList: AgentConfig[] = data.agents || [];
        const updatedList = mergeAgentStatuses(rawList, agentsRef.current);
        setAgents(updatedList);
        const normNewUrl = normalizeNodeUrl(newAgent.url);
        const added =
          updatedList.find((a) => normalizeNodeUrl(a.url) === normNewUrl) ||
          updatedList[updatedList.length - 1];
        if (added) {
          setSelectedAgentId(added.id);
        }
        void runHealthChecks(updatedList);

        if (data.added !== false) {
          await recordHistory(
            newAgent.name,
            newAgent.url,
            'ADD_AGENT',
            `Added new agent node '${newAgent.name}' (${newAgent.url}) to watch list`
          );
        }
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Failed to add agent to watch list');
      }
    } catch (e: any) {
      alert(`Add agent error: ${e.message}`);
    }
  };

  const handleRemoveAgent = async (id: string) => {
    const target = agents.find((a) => a.id === id);
    if (!target) return;

    try {
      const res = await fetch('/api/agents', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target.url, id }),
      });

      if (res.ok) {
        const data = await res.json();
        const rawList: AgentConfig[] = data.agents || [];
        const updatedList = mergeAgentStatuses(rawList, agentsRef.current);
        setAgents(updatedList);
        if (selectedAgentId === id || (selectedAgentId !== 'all' && !updatedList.some((a) => a.id === selectedAgentId))) {
          setSelectedAgentId('all');
        }
        void runHealthChecks(updatedList);

        await recordHistory(
          target.name,
          target.url,
          'REMOVE_AGENT',
          `Removed agent node '${target.name}' from watch list`
        );
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Failed to remove agent from watch list');
      }
    } catch (e: any) {
      alert(`Delete agent error: ${e.message}`);
    }
  };

  const runningCount = containers.filter((c) => c.state === 'running').length;
  const stoppedCount = containers.filter((c) => c.state !== 'running').length;
  const onlineAgentsCount = agents.filter((a) => a.isOnline).length;

  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300 font-sans">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mr-3" />
        <span>Verifying Control Plane Authentication...</span>
      </div>
    );
  }

  if (!authToken) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4 font-sans text-slate-100 relative overflow-hidden select-none">
        <div className="absolute -top-40 -left-40 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-40 -right-40 w-96 h-96 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

        <div className="w-full max-w-md bg-slate-900/90 border border-slate-800 rounded-2xl p-6 md:p-8 shadow-2xl backdrop-blur-xl z-10">
          <div className="flex items-center space-x-3 mb-5">
            <div className="bg-blue-600/20 p-2.5 rounded-xl border border-blue-500/30">
              <Server className="w-7 h-7 text-blue-400" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-100">{appTitle}</h1>
              <p className="text-xs text-slate-400">Control Plane Dashboard Login & Registration</p>
            </div>
          </div>

          {gateNotice && (
            <div className="mb-4 bg-amber-950/60 border border-amber-800/80 text-amber-200 text-xs font-semibold p-3 rounded-xl">
              {gateNotice}
            </div>
          )}

          <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800 mb-5">
            <button
              onClick={() => {
                setGateTab('login');
                setGateRequires2FA(false);
                const err = document.getElementById('gate-error-msg');
                if (err) err.innerText = '';
                const succ = document.getElementById('gate-success-msg');
                if (succ) succ.innerText = '';
              }}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition ${
                gateTab === 'login' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              로그인 (Sign In)
            </button>
            <button
              onClick={() => {
                setGateTab('register');
                setGateRequires2FA(false);
                const err = document.getElementById('gate-error-msg');
                if (err) err.innerText = '';
                const succ = document.getElementById('gate-success-msg');
                if (succ) succ.innerText = '';
              }}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition ${
                gateTab === 'register' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              회원가입 (Sign Up)
            </button>
          </div>

          <div id="gate-error-msg" className="mb-4 text-rose-300 text-xs font-semibold empty:hidden bg-rose-950/60 border border-rose-800/80 p-3 rounded-xl" />
          <div id="gate-success-msg" className="mb-4 text-emerald-300 text-xs font-semibold empty:hidden bg-emerald-950/60 border border-emerald-800/80 p-3 rounded-xl" />

          {gateTab === 'login' ? (
            <form
              ref={gateLoginFormRef}
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.target as HTMLFormElement;
                const username = (form.elements.namedItem('username') as HTMLInputElement).value;
                const password = (form.elements.namedItem('password') as HTMLInputElement).value;
                const totpInput = form.elements.namedItem('totpCode') as HTMLInputElement | null;
                const totpCode = totpInput ? totpInput.value : undefined;
                const errorEl = document.getElementById('gate-error-msg');
                const successEl = document.getElementById('gate-success-msg');
                if (errorEl) errorEl.innerText = '';
                if (successEl) successEl.innerText = '';

                try {
                  const res = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password, totpCode }),
                  });
                  const data = await res.json();
                  if (data.requiresTwoFactor && !data.authenticated) {
                    setGateRequires2FA(true);
                    if (data.error && errorEl) errorEl.innerText = data.error;
                    return;
                  }
                  if (res.ok && data.success) {
                    if (data.requirePasswordChange) {
                      setGateExpiredUsername(data.username || username);
                      setIsPasswordChangeOpen(true);
                      return;
                    }
                    setGateRequires2FA(false);
                    handleLoginSuccess(data.username || username, data.name, data.role, {
                      twoFactorEnabled: data.twoFactorEnabled,
                      adminAlertInfo: data.adminAlertInfo,
                      nodePermissions: data.nodePermissions,
                    });
                  } else {
                    if (errorEl) errorEl.innerText = data.error || '아이디 또는 비밀번호가 올바르지 않습니다.';
                  }
                } catch (err: any) {
                  if (errorEl) errorEl.innerText = err.message || '로그인 요청 중 오류가 발생했습니다.';
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">사용자 아이디 (ID)</label>
                <input
                  name="username"
                  type="text"
                  required
                  placeholder="아이디 입력"
                  onChange={() => setGateRequires2FA(false)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500 transition"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">비밀번호 (Password)</label>
                <input
                  name="password"
                  type="password"
                  required
                  placeholder="비밀번호 입력 (연속 5회 실패 시 계정 잠금)"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500 transition"
                />
              </div>

              {gateRequires2FA && (
                <div className="bg-emerald-950/30 border border-emerald-800/60 rounded-xl p-3 space-y-1.5">
                  <label className="block text-xs font-semibold text-emerald-300">2단계 인증 (OTP) 6자리 코드</label>
                  <input
                    name="totpCode"
                    type="text"
                    required
                    maxLength={6}
                    autoFocus
                    placeholder="123456"
                    className="w-full bg-slate-950 border border-emerald-700 rounded-xl px-4 py-2 text-sm font-mono tracking-widest text-slate-100 focus:outline-none focus:border-emerald-400"
                  />
                </div>
              )}

              <button
                type="submit"
                className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm py-2.5 rounded-xl shadow-lg hover:shadow-blue-500/25 transition mt-2 flex items-center justify-center space-x-2"
              >
                <ShieldAlert className="w-4 h-4" />
                <span>{gateRequires2FA ? 'OTP 인증 후 로그인' : '대시보드 로그인 (Sign In)'}</span>
              </button>

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => setIsPasswordChangeOpen(true)}
                  className="text-[11px] text-slate-500 hover:text-blue-400 underline transition"
                >
                  비밀번호 90일 만료 재설정 / 변경
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.target as HTMLFormElement;
                const username = (form.elements.namedItem('reg_username') as HTMLInputElement).value;
                const password = (form.elements.namedItem('reg_password') as HTMLInputElement).value;
                const confirmPassword = (form.elements.namedItem('reg_confirm') as HTMLInputElement).value;
                const name = (form.elements.namedItem('reg_name') as HTMLInputElement).value;
                const email = (form.elements.namedItem('reg_email') as HTMLInputElement).value;

                const errorEl = document.getElementById('gate-error-msg');
                const successEl = document.getElementById('gate-success-msg');
                if (errorEl) errorEl.innerText = '';
                if (successEl) successEl.innerText = '';

                if (password !== confirmPassword) {
                  if (errorEl) errorEl.innerText = '비밀번호와 비밀번호 확인이 일치하지 않습니다.';
                  return;
                }

                try {
                  const res = await fetch('/api/auth/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password, name, email }),
                  });
                  const data = await res.json();
                  if (res.ok && data.success) {
                    if (successEl) {
                      successEl.innerText =
                        data.message || '회원가입이 완료되었습니다! 초기 권한은 보기 전용(모니터링)입니다. 로그인 탭에서 로그인해 주세요.';
                    }
                    if (gateTabTimerRef.current) clearTimeout(gateTabTimerRef.current);
                    gateTabTimerRef.current = setTimeout(() => {
                      setGateTab('login');
                      gateTabTimerRef.current = null;
                    }, 1500);
                  } else {
                    if (errorEl) errorEl.innerText = data.error || '회원가입에 실패했습니다.';
                  }
                } catch (err: any) {
                  if (errorEl) errorEl.innerText = err.message || '회원가입 중 오류가 발생했습니다.';
                }
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">사용자 아이디 (ID)</label>
                <input
                  name="reg_username"
                  type="text"
                  required
                  placeholder="개별 ID 최소 3자 (admin/root 불가)"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">실명 (Full Name)</label>
                  <input
                    name="reg_name"
                    type="text"
                    required
                    placeholder="홍길동"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">이메일 (Email)</label>
                  <input
                    name="reg_email"
                    type="email"
                    required
                    placeholder="user@example.com"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-400">비밀번호</label>
                  <span className={`text-[10px] font-semibold ${gateRegComplexityMet ? 'text-emerald-400' : 'text-slate-500'}`}>
                    {gateRegComplexityMet ? '✓ 복잡도 만족' : '영대/소문자, 숫자, 특수문자 중 3종류 8자'}
                  </span>
                </div>
                <input
                  name="reg_password"
                  type="password"
                  required
                  placeholder="영대/소문자, 숫자, 특수문자 조합"
                  onChange={(e) => {
                    const pw = e.target.value;
                    let count = 0;
                    if (/[a-z]/.test(pw)) count++;
                    if (/[A-Z]/.test(pw)) count++;
                    if (/[0-9]/.test(pw)) count++;
                    if (/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~`]/.test(pw)) count++;
                    setGateRegComplexityMet(pw.length >= 8 && count >= 3);
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">비밀번호 확인</label>
                <input
                  name="reg_confirm"
                  type="password"
                  required
                  placeholder="비밀번호 다시 입력"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="bg-slate-950/80 border border-slate-800/80 px-3 py-2 rounded-xl text-[11px] text-slate-400">
                신규 가입 계정은 <span className="text-emerald-300 font-semibold">보기 전용(MONITOR)</span>으로 가입되며, 관리자가 일반 사용자(USER) 전환 후 노드별 뷰어·변경 권한을 부여할 수 있습니다.
              </div>

              <button
                type="submit"
                className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm py-2 rounded-xl shadow-lg hover:shadow-blue-500/25 transition mt-2 flex items-center justify-center space-x-2"
              >
                <span>회원가입 완료</span>
              </button>
            </form>
          )}
        </div>

        {isPasswordChangeOpen && (
          <PasswordChangeModal
            isOpen={isPasswordChangeOpen}
            onClose={() => {
              setIsPasswordChangeOpen(false);
              setGateExpiredUsername('');
            }}
            username={gateExpiredUsername || ''}
            isExpiredPrompt={!!gateExpiredUsername}
            onSuccess={() => {
              setIsPasswordChangeOpen(false);
              setGateExpiredUsername('');
              setGateRequires2FA(false);
              gateLoginFormRef.current?.reset();
              setGateNotice('비밀번호가 변경되었습니다. 새 비밀번호로 로그인해 주세요.');
            }}
          />
        )}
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
        onOpenAddAgent={() => setIsAddAgentOpen(true)}
        isAuthenticated={!!authToken}
        currentUser={currentUser}
        currentUserRealName={currentUserRealName}
        currentUserRole={currentUserRole}
        twoFactorEnabled={twoFactorEnabled}
        onOpenLogin={() => {}}
        onLogout={handleLogout}
        onOpenChangePassword={() => setIsPasswordChangeOpen(true)}
        onOpenTwoFactor={() => setIsTwoFactorOpen(true)}
      />

      <div className="flex-1 flex w-full max-w-[1920px] mx-auto min-h-0 overflow-hidden">
        <Sidebar
          agents={agents}
          selectedAgentId={selectedAgentId}
          onSelectAgent={setSelectedAgentId}
          onOpenAddAgent={() => setIsAddAgentOpen(true)}
          onOpenServerLogs={(ag) => setServerLogAgent(ag)}
          currentUserRole={currentUserRole}
          showVersions={showVersions}
        />

        <main className="flex-1 min-w-0 h-full overflow-y-auto p-4 sm:p-6 md:p-8">
          {/* Admin Login Security Alert Banner (항목 14-③) */}
          {adminAlertBanner && (
            <div className="mb-6 bg-amber-950/70 border border-amber-700/80 text-amber-100 px-4 py-3 rounded-xl flex items-start justify-between text-xs shadow-lg">
              <div className="flex items-start space-x-3">
                <BellRing className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-amber-200">{adminAlertBanner.message}</p>
                  <p className="text-amber-300/90 font-mono">
                    현재 접속 IP: {adminAlertBanner.currentIp} | 이전 접속 IP: {adminAlertBanner.previousLoginIp || '최초'} (
                    {adminAlertBanner.previousLoginAt ? new Date(adminAlertBanner.previousLoginAt).toLocaleString() : '-'}) |
                    최근 로그인 실패: {adminAlertBanner.recentFailedAttempts || 0}건
                  </p>
                </div>
              </div>
              <button
                onClick={() => setAdminAlertBanner(null)}
                className="text-amber-300 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="mb-6 bg-rose-950/70 border border-rose-800 text-rose-200 px-4 py-3 rounded-xl flex items-center justify-between text-sm shadow-md">
              <div className="flex items-center space-x-2">
                <ShieldAlert className="w-5 h-5 text-rose-400" />
                <span>{errorMsg}</span>
              </div>
              <button
                onClick={loadAgentData}
                className="text-xs bg-rose-900/50 hover:bg-rose-900 border border-rose-700/50 px-2.5 py-1 rounded-md transition"
              >
                Retry
              </button>
            </div>
          )}

          {/* Dashboard Stats */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 mb-8">
            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 shadow-lg flex items-center justify-between">
              <div>
                <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Agents Online</p>
                <h3 className="text-3xl font-bold mt-1 text-emerald-400">
                  {onlineAgentsCount} <span className="text-slate-500 text-sm font-normal">/ {agents.length}</span>
                </h3>
              </div>
              <div className="p-3 bg-emerald-500/10 rounded-xl border border-emerald-500/20">
                <Server className="w-6 h-6 text-emerald-400" />
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 shadow-lg flex items-center justify-between">
              <div>
                <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Running Containers</p>
                <h3 className="text-3xl font-bold mt-1 text-blue-400">{runningCount}</h3>
              </div>
              <div className="p-3 bg-blue-500/10 rounded-xl border border-blue-500/20">
                <PlayCircle className="w-6 h-6 text-blue-400" />
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 shadow-lg flex items-center justify-between">
              <div>
                <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Stopped Containers</p>
                <h3 className="text-3xl font-bold mt-1 text-rose-400">{stoppedCount}</h3>
              </div>
              <div className="p-3 bg-rose-500/10 rounded-xl border border-rose-500/20">
                <StopCircle className="w-6 h-6 text-rose-400" />
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 shadow-lg flex items-center justify-between">
              <div>
                <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Total Images</p>
                <h3 className="text-3xl font-bold mt-1 text-purple-400">{images.length}</h3>
              </div>
              <div className="p-3 bg-purple-500/10 rounded-xl border border-purple-500/20">
                <Layers className="w-6 h-6 text-purple-400" />
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 shadow-lg flex items-center justify-between">
              <div>
                <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Total Volumes</p>
                <h3 className="text-3xl font-bold mt-1 text-indigo-400">{volumes.length}</h3>
              </div>
              <div className="p-3 bg-indigo-500/10 rounded-xl border border-indigo-500/20">
                <HardDrive className="w-6 h-6 text-indigo-400" />
              </div>
            </div>
          </section>

          {/* Tab Navigation & Refresh */}
          <div className="flex items-center justify-between border-b border-slate-800 mb-6 pb-2">
            <div className="flex space-x-2">
              <button
                onClick={() => setActiveTab('containers')}
                className={`flex items-center space-x-2 px-4 py-2 text-xs font-semibold rounded-lg transition ${
                  activeTab === 'containers'
                    ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                <Box className="w-4 h-4" />
                <span>Containers ({containers.length})</span>
              </button>

              <button
                onClick={() => setActiveTab('images')}
                className={`flex items-center space-x-2 px-4 py-2 text-xs font-semibold rounded-lg transition ${
                  activeTab === 'images'
                    ? 'bg-purple-600/20 text-purple-300 border border-purple-500/40'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                <Layers className="w-4 h-4" />
                <span>Images ({images.length})</span>
              </button>

              <button
                onClick={() => setActiveTab('volumes')}
                className={`flex items-center space-x-2 px-4 py-2 text-xs font-semibold rounded-lg transition ${
                  activeTab === 'volumes'
                    ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                <HardDrive className="w-4 h-4 text-indigo-400" />
                <span>Volumes ({volumes.length})</span>
              </button>

              <button
                onClick={() => setActiveTab('htop')}
                className={`flex items-center space-x-2 px-4 py-2 text-xs font-semibold rounded-lg transition ${
                  activeTab === 'htop'
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                <Activity className="w-4 h-4 text-emerald-400" />
                <span>Server Status (htop)</span>
              </button>

              <button
                onClick={() => setActiveTab('agents')}
                className={`flex items-center space-x-2 px-4 py-2 text-xs font-semibold rounded-lg transition ${
                  activeTab === 'agents'
                    ? 'bg-cyan-600/20 text-cyan-300 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                <Server className="w-4 h-4" />
                <span>Agent Nodes ({agents.length})</span>
              </button>
            </div>

            <button
              onClick={() => {
                if (activeTab === 'htop') {
                  setHtopRefreshKey((k) => k + 1);
                } else if (activeTab === 'agents') {
                  void fetchWatchListAgents();
                } else {
                  loadAgentData();
                }
              }}
              disabled={activeTab !== 'htop' && activeTab !== 'agents' && isLoading}
              className="flex items-center space-x-1.5 text-xs text-slate-300 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg hover:bg-slate-800 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${activeTab !== 'htop' && activeTab !== 'agents' && isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {(() => {
            const isTableLoading = isLoading || (selectedAgentId === 'all' && agents.length > 0 && !hasCheckedHealth);
            return (
              <>
                {activeTab === 'containers' && (
                  <ContainerTable
                    key={selectedAgentId}
                    containers={containers}
                    allVolumes={volumes}
                    isLoading={isTableLoading}
                    onControl={handleControlContainer}
                    onOpenLogs={setSelectedLogContainer}
                    currentUserRole={currentUserRole}
                    canModifyNode={canModifyAgent}
                  />
                )}

                {activeTab === 'images' && (
                  <ImageTable
                    key={selectedAgentId}
                    images={images}
                    isLoading={isTableLoading}
                    onPrune={handlePruneImages}
                    currentUserRole={currentUserRole}
                    canPrune={
                      selectedAgentId === 'all'
                        ? agents.some((a) => a.isOnline && canModifyAgent(a.url))
                        : !!selectedAgent && canModifyAgent(selectedAgent.url)
                    }
                  />
                )}

                {activeTab === 'volumes' && (
                  <VolumeTable
                    key={selectedAgentId}
                    volumes={volumes}
                    agents={agents}
                    isLoading={isTableLoading}
                    onDeleteVolume={(vol, ag) => setDeleteVolumeTarget({ volume: vol, agent: ag })}
                    currentUserRole={currentUserRole}
                    canModifyNode={canModifyAgent}
                  />
                )}
              </>
            );
          })()}

          {activeTab === 'htop' && (
            <HtopPanel
              agent={selectedAgentId === 'all' ? null : selectedAgent || null}
              agents={agents}
              onSelectAgent={setSelectedAgentId}
              currentUserRole={currentUserRole}
              refreshTrigger={htopRefreshKey}
            />
          )}

          {activeTab === 'agents' && (
            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-lg">
              <div className="p-4 border-b border-slate-800 bg-slate-950/40 flex items-center justify-between font-semibold text-slate-200">
                <span>Registered Agent Engine Nodes</span>
                {currentUserRole === 'admin' && (
                  <button
                    onClick={() => setIsAddAgentOpen(true)}
                    className="text-xs bg-blue-600 hover:bg-blue-500 text-white px-3 py-1.5 rounded-lg flex items-center space-x-1"
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>Add New Agent</span>
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-800">
                {agents.length === 0 ? (
                  <div className="p-8 text-center text-slate-400 text-sm">
                    <Server className="w-10 h-10 mx-auto mb-3 text-slate-600 opacity-60" />
                    <p className="font-semibold text-slate-300">
                      {currentUserRole === 'admin'
                        ? 'No Agent Nodes registered yet'
                        : '접근 가능한 에이전트 노드가 없습니다'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {currentUserRole === 'admin'
                        ? "Click 'Add New Agent' above or in the navigation bar to register your Docker agent."
                        : '관리자에게 노드별 뷰어 또는 변경 권한을 요청해 주세요.'}
                    </p>
                  </div>
                ) : (
                  agents.map((ag) => (
                    <div key={ag.id} className="p-4 flex items-center justify-between hover:bg-slate-800/40 transition">
                      <div>
                        <h4 className="font-bold text-slate-100 text-sm flex items-center space-x-2">
                          <span>{ag.name}</span>
                          {ag.isOnline ? (
                            <span className="text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-800 px-2 py-0.5 rounded">
                              Online
                            </span>
                          ) : (
                            <span className="text-[10px] bg-rose-950 text-rose-300 border border-rose-800 px-2 py-0.5 rounded">
                              Offline
                            </span>
                          )}
                          {showVersions && ag.isOnline && (
                            ag.version ? (
                              <span
                                className="text-[10px] font-mono bg-slate-800 text-cyan-300 border border-slate-700 px-2 py-0.5 rounded"
                                title={`Agent 버전: ${ag.version}${ag.variant ? ` (${ag.variant})` : ''}${
                                  ag.builtAt ? ` · 빌드: ${new Date(ag.builtAt).toLocaleString()}` : ''
                                }`}
                              >
                                {ag.version}
                              </span>
                            ) : (
                              <span
                                className="text-[10px] font-mono bg-slate-900 text-slate-500 border border-slate-800 px-2 py-0.5 rounded"
                                title="버전 정보 미지원 구버전 에이전트"
                              >
                                legacy
                              </span>
                            )
                          )}
                          {currentUserRole === 'admin' ? (
                            <span className="text-[10px] bg-amber-950/70 text-amber-300 border border-amber-800/70 px-2 py-0.5 rounded">
                              관리자
                            </span>
                          ) : canModifyAgent(ag.url) ? (
                            <span className="text-[10px] bg-amber-950/70 text-amber-300 border border-amber-800/70 px-2 py-0.5 rounded">
                              변경 가능
                            </span>
                          ) : (
                            <span className="text-[10px] bg-slate-800 text-emerald-300 border border-slate-700 px-2 py-0.5 rounded">
                              뷰어 전용
                            </span>
                          )}
                        </h4>
                        <p className="text-xs text-slate-400 font-mono mt-0.5">{ag.url}</p>
                      </div>
                      <div className="flex items-center space-x-2">
                        <button
                          onClick={() => setServerLogAgent(ag)}
                          className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-blue-300 transition flex items-center space-x-1"
                        >
                          <Server className="w-3.5 h-3.5" />
                          <span>서버 로그</span>
                        </button>
                        <button
                          onClick={() => setSelectedAgentId(ag.id)}
                          className={`text-xs px-3 py-1.5 rounded-lg border transition ${
                            selectedAgentId === ag.id
                              ? 'bg-blue-600 text-white border-blue-500'
                              : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                          }`}
                        >
                          {selectedAgentId === ag.id ? 'Active Node' : 'Select Node'}
                        </button>
                        {currentUserRole === 'admin' && (
                          <button
                            onClick={() => handleRemoveAgent(ag.id)}
                            className="text-xs p-1.5 bg-rose-950/40 hover:bg-rose-900/60 text-rose-400 border border-rose-900/50 rounded-lg transition"
                            title="Remove Agent"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      <AgentModal
        isOpen={isAddAgentOpen}
        onClose={() => setIsAddAgentOpen(false)}
        onAddAgent={handleAddAgent}
      />

      <PasswordChangeModal
        isOpen={isPasswordChangeOpen}
        onClose={() => setIsPasswordChangeOpen(false)}
        username={currentUser || ''}
        onSuccess={() => {
          setIsPasswordChangeOpen(false);
        }}
      />

      <TwoFactorModal
        isOpen={isTwoFactorOpen}
        onClose={() => setIsTwoFactorOpen(false)}
        onStatusChange={(enabled) => setTwoFactorEnabled(enabled)}
      />

      <LogViewerModal
        container={selectedLogContainer}
        agent={
          (selectedLogContainer?.agentUrl
            ? agents.find((a) => normalizeNodeUrl(a.url) === normalizeNodeUrl(selectedLogContainer.agentUrl!)) || selectedAgent
            : selectedAgent) || null
        }
        onClose={() => setSelectedLogContainer(null)}
      />

      <ServerLogModal
        agent={serverLogAgent}
        isOpen={!!serverLogAgent}
        onClose={() => setServerLogAgent(null)}
      />

      {deleteVolumeTarget && (
        <ConfirmModal
          isOpen={!!deleteVolumeTarget}
          onClose={() => setDeleteVolumeTarget(null)}
          onConfirm={handleDeleteVolumeConfirm}
          actionType="delete_volume"
          title="도커 볼륨 영구 삭제 확인"
          description={`볼륨 '${deleteVolumeTarget.volume.name}'을(를) 삭제하시겠습니까? 볼륨 내부 데이터가 완전히 제거됩니다.`}
          confirmText="볼륨 영구 삭제"
          requireMatchText={deleteVolumeTarget.volume.name}
        />
      )}
    </div>
  );
}
