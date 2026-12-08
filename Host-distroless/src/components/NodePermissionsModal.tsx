'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AgentConfig, NodePermission, UserProfile } from '../lib/types';
import { getEffectiveNodePermission, normalizeNodeUrl } from '../lib/permissions';
import { X, Server, ShieldCheck, Eye, Edit3, Ban, AlertCircle } from 'lucide-react';

interface NodePermissionsModalProps {
  isOpen: boolean;
  user: UserProfile | null;
  agents: AgentConfig[];
  onClose: () => void;
  onSave: (
    userId: string,
    nodePermissions: Record<string, NodePermission>,
    approvalNote: string
  ) => Promise<void>;
}

export default function NodePermissionsModal({
  isOpen,
  user,
  agents,
  onClose,
  onSave,
}: NodePermissionsModalProps) {
  const [draft, setDraft] = useState<Record<string, NodePermission>>({});
  const [approvalNote, setApprovalNote] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const initializedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen || !user) {
      initializedUserIdRef.current = null;
      return;
    }
    if (initializedUserIdRef.current !== user.id) {
      const initial: Record<string, NodePermission> = {};
      for (const ag of agents) {
        const key = normalizeNodeUrl(ag.url);
        if (!key) continue;
        initial[key] = getEffectiveNodePermission(user.role, user.nodePermissions, ag.url);
      }
      setDraft(initial);
      setApprovalNote('');
      setIsSaving(false);
      initializedUserIdRef.current = user.id;
      return;
    }

    setDraft((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const ag of agents) {
        const key = normalizeNodeUrl(ag.url);
        if (!key) continue;
        if (!(key in next)) {
          next[key] = getEffectiveNodePermission(user.role, user.nodePermissions, ag.url);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [isOpen, user, agents]);

  if (!isOpen || !user) return null;

  const isMonitor = user.role === 'monitor';

  const setAll = (perm: NodePermission) => {
    if (isMonitor && perm === 'modify') return;
    const next: Record<string, NodePermission> = {};
    for (const ag of agents) {
      const key = normalizeNodeUrl(ag.url);
      if (key) next[key] = perm;
    }
    setDraft(next);
  };

  const setNodePerm = (url: string, perm: NodePermission) => {
    if (isMonitor && perm === 'modify') return;
    const key = normalizeNodeUrl(url);
    if (!key) return;
    setDraft((prev) => ({ ...prev, [key]: perm }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      await onSave(user.id, draft, approvalNote);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-blue-500/10 border border-blue-500/20 rounded-xl text-blue-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-100 flex items-center space-x-2">
                <span>노드별 접근·제어 권한 설정</span>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase border ${
                    user.role === 'monitor'
                      ? 'bg-emerald-950/80 text-emerald-300 border-emerald-800'
                      : 'bg-blue-950/80 text-blue-300 border-blue-800'
                  }`}
                >
                  {user.role}
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 font-mono">
                대상 계정: <strong className="text-slate-200">{user.username}</strong> ({user.name})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-4 overflow-y-auto flex-1">
            {/* Role guidance banner */}
            {isMonitor ? (
              <div className="bg-emerald-950/40 border border-emerald-800/70 rounded-xl p-3 text-xs text-emerald-200 flex items-start space-x-2">
                <AlertCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">모니터링(MONITOR) 계정은 읽기 전용 역할입니다.</p>
                  <p className="text-emerald-300/80 mt-0.5">
                    노드별 <span className="font-semibold">접근 불가</span> 또는{' '}
                    <span className="font-semibold">뷰어(조회)</span>만 지정할 수 있습니다. 제어(변경) 권한을
                    부여하려면 먼저 역할을 <span className="font-semibold text-white">USER</span>로 전환하세요.
                  </p>
                </div>
              </div>
            ) : (
              <div className="bg-blue-950/40 border border-blue-800/70 rounded-xl p-3 text-xs text-blue-200 flex items-start space-x-2">
                <AlertCircle className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">일반 사용자(USER) 노드별 권한 매트릭스</p>
                  <p className="text-blue-300/80 mt-0.5">
                    각 에이전트 노드마다 <span className="font-semibold text-rose-300">접근 불가</span> /{' '}
                    <span className="font-semibold text-emerald-300">뷰어(조회)</span> /{' '}
                    <span className="font-semibold text-amber-300">변경(제어)</span> 권한을 개별 지정할 수 있습니다.
                  </p>
                </div>
              </div>
            )}

            {/* Bulk actions */}
            {agents.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/60 border border-slate-800 rounded-xl px-3.5 py-2.5">
                <span className="text-[11px] font-semibold text-slate-400">일괄 적용:</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAll('none')}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-800/60 transition"
                  >
                    전체 접근 불가
                  </button>
                  <button
                    type="button"
                    onClick={() => setAll('view')}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300 border border-emerald-800/60 transition"
                  >
                    전체 뷰어
                  </button>
                  <button
                    type="button"
                    disabled={isMonitor}
                    onClick={() => setAll('modify')}
                    title={isMonitor ? 'USER 역할로 전환 후 부여 가능' : '모든 노드에 변경 권한 부여'}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-amber-950/50 hover:bg-amber-900/60 disabled:opacity-40 disabled:cursor-not-allowed text-amber-300 border border-amber-800/60 transition"
                  >
                    전체 변경
                  </button>
                </div>
              </div>
            )}

            {/* Per-node list */}
            {agents.length === 0 ? (
              <div className="p-8 text-center bg-slate-950/50 border border-slate-800 rounded-xl text-xs text-slate-400">
                등록된 에이전트 노드가 없습니다. 대시보드에서 먼저 노드를 등록해 주세요.
              </div>
            ) : (
              <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl overflow-hidden bg-slate-950/40">
                {agents.map((ag) => {
                  const key = normalizeNodeUrl(ag.url);
                  const current = draft[key] || 'view';
                  return (
                    <div
                      key={ag.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/50 transition"
                    >
                      <div className="flex items-center space-x-2.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            ag.isOnline ? 'bg-emerald-400' : 'bg-rose-500'
                          }`}
                          title={ag.isOnline ? 'Online' : 'Offline'}
                        />
                        <Server className="w-4 h-4 text-slate-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-100 truncate">{ag.name}</p>
                          <p className="text-[11px] font-mono text-slate-400 truncate">{ag.url}</p>
                        </div>
                      </div>

                      <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setNodePerm(ag.url, 'none')}
                          className={`flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                            current === 'none'
                              ? 'bg-rose-600 text-white shadow'
                              : 'text-slate-400 hover:text-rose-300'
                          }`}
                        >
                          <Ban className="w-3 h-3" />
                          <span>접근 불가</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setNodePerm(ag.url, 'view')}
                          className={`flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                            current === 'view'
                              ? 'bg-emerald-600 text-white shadow'
                              : 'text-slate-400 hover:text-emerald-300'
                          }`}
                        >
                          <Eye className="w-3 h-3" />
                          <span>뷰어</span>
                        </button>
                        <button
                          type="button"
                          disabled={isMonitor}
                          onClick={() => setNodePerm(ag.url, 'modify')}
                          title={isMonitor ? 'MONITOR 계정은 변경 권한 부여 불가' : '컨테이너/이미지/볼륨 제어 허용'}
                          className={`flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition disabled:opacity-35 disabled:cursor-not-allowed ${
                            current === 'modify'
                              ? 'bg-amber-600 text-white shadow'
                              : 'text-slate-400 hover:text-amber-300'
                          }`}
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>변경</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Approval note */}
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">
                권한 설정 / 변경 사유 (선택 · 감사 로그에 기록됨)
              </label>
              <input
                type="text"
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
                placeholder="예: 개발 서버 1호기 배포 담당자 지정"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {/* Footer */}
          <div className="p-4 border-t border-slate-800 bg-slate-950/60 flex items-center justify-end space-x-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl transition"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={isSaving || agents.length === 0}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 rounded-xl shadow transition"
            >
              {isSaving ? '저장 중...' : '노드 권한 저장'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
