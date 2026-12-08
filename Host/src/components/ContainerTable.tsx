'use client';

import React, { useMemo, useState } from 'react';
import { ContainerInfo, VolumeInfo } from '../lib/types';
import ConfirmModal from './ConfirmModal';
import ColumnFilterHeader, { ActiveFilterBar, buildFilterOptions } from './ColumnFilterHeader';
import { Play, Square, RotateCw, Trash2, FileText, Box, FileCode, Network, Server } from 'lucide-react';

interface ContainerTableProps {
  containers: ContainerInfo[];
  allVolumes?: VolumeInfo[];
  isLoading: boolean;
  onControl: (
    containerId: string,
    action: 'start' | 'stop' | 'restart' | 'remove',
    removeVolumes?: boolean,
    agentUrl?: string
  ) => void;
  onOpenLogs: (container: ContainerInfo) => void;
  currentUserRole?: string | null;
  canModifyNode?: (agentUrl?: string) => boolean;
}

export default function ContainerTable({
  containers,
  allVolumes,
  isLoading,
  onControl,
  onOpenLogs,
  currentUserRole,
  canModifyNode,
}: ContainerTableProps) {
  const hasNodeColumn = containers.some((c) => !!c.agentName);

  // Column Filter State
  const [filters, setFilters] = useState<{
    state: string[];
    node: string[];
    name: string[];
    image: string[];
    compose: string[];
    network: string[];
    ports: string[];
  }>({
    state: [],
    node: [],
    name: [],
    image: [],
    compose: [],
    network: [],
    ports: [],
  });

  const clearAllFilters = () =>
    setFilters({ state: [], node: [], name: [], image: [], compose: [], network: [], ports: [] });

  const getNetworkTokens = (c: ContainerInfo) => {
    if (!c.networks || c.networks.length === 0) return ['-'];
    const tokens = new Set<string>();
    for (const net of c.networks) {
      if (net.name) tokens.add(net.name);
      if (net.ip) tokens.add(net.ip);
    }
    return tokens.size > 0 ? Array.from(tokens) : ['-'];
  };

  const getPortTokens = (c: ContainerInfo) => {
    if (!c.ports || c.ports.length === 0) return ['-'];
    const tokens = new Set<string>();
    for (const p of c.ports) {
      tokens.add(`${p.publicPort ? `${p.publicPort}:` : ''}${p.privatePort}/${p.type}`);
    }
    return tokens.size > 0 ? Array.from(tokens) : ['-'];
  };

  const stateOptions = useMemo(
    () => buildFilterOptions(containers.map((c) => c.state)),
    [containers]
  );
  const nodeOptions = useMemo(
    () => buildFilterOptions(containers.map((c) => c.agentName || 'Unknown Node')),
    [containers]
  );
  const nameOptions = useMemo(
    () => buildFilterOptions(containers.map((c) => c.name)),
    [containers]
  );
  const imageOptions = useMemo(
    () => buildFilterOptions(containers.map((c) => c.image)),
    [containers]
  );
  const composeOptions = useMemo(
    () => buildFilterOptions(containers.map((c) => c.composeFile || 'Standalone')),
    [containers]
  );
  const networkOptions = useMemo(
    () => buildFilterOptions(containers.flatMap((c) => getNetworkTokens(c))),
    [containers]
  );
  const portOptions = useMemo(
    () => buildFilterOptions(containers.flatMap((c) => getPortTokens(c))),
    [containers]
  );

  const filteredContainers = useMemo(() => {
    return containers.filter((c) => {
      if (filters.state.length > 0 && !filters.state.includes(c.state)) return false;
      if (hasNodeColumn && filters.node.length > 0 && !filters.node.includes(c.agentName || 'Unknown Node')) return false;
      if (filters.name.length > 0 && !filters.name.includes(c.name)) return false;
      if (filters.image.length > 0 && !filters.image.includes(c.image)) return false;
      if (filters.compose.length > 0 && !filters.compose.includes(c.composeFile || 'Standalone')) return false;
      if (filters.network.length > 0 && !getNetworkTokens(c).some((t) => filters.network.includes(t))) return false;
      if (filters.ports.length > 0 && !getPortTokens(c).some((t) => filters.ports.includes(t))) return false;
      return true;
    });
    }, [containers, filters, hasNodeColumn]);

  // Modal State
  const [activeModal, setActiveModal] = useState<{
    container: ContainerInfo;
    action: 'start' | 'stop' | 'restart' | 'remove';
  } | null>(null);

  const handleConfirmAction = (options?: { removeVolumes?: boolean }) => {
    if (!activeModal) return;
    onControl(activeModal.container.id, activeModal.action, options?.removeVolumes, activeModal.container.agentUrl);
    setActiveModal(null);
  };

  if (isLoading) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-12 text-center">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mb-3" />
        <p className="text-slate-400 text-sm">Fetching containers from agent engine...</p>
      </div>
    );
  }

  if (containers.length === 0) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-12 text-center">
        <Box className="w-12 h-12 text-slate-600 mx-auto mb-3" />
        <h3 className="text-slate-200 font-semibold text-base">No Containers Found</h3>
        <p className="text-slate-400 text-xs mt-1">There are no Docker containers on this agent engine.</p>
      </div>
    );
  }

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-lg">
      <ActiveFilterBar
        filteredCount={filteredContainers.length}
        totalCount={containers.length}
        onClearAll={clearAllFilters}
        items={[
          { key: 'state', label: 'Status', selected: filters.state, onClear: () => setFilters((f) => ({ ...f, state: [] })) },
          { key: 'node', label: 'Node', selected: filters.node, onClear: () => setFilters((f) => ({ ...f, node: [] })) },
          { key: 'name', label: 'Name', selected: filters.name, onClear: () => setFilters((f) => ({ ...f, name: [] })) },
          { key: 'image', label: 'Image', selected: filters.image, onClear: () => setFilters((f) => ({ ...f, image: [] })) },
          { key: 'compose', label: 'Compose', selected: filters.compose, onClear: () => setFilters((f) => ({ ...f, compose: [] })) },
          { key: 'network', label: 'Network/IP', selected: filters.network, onClear: () => setFilters((f) => ({ ...f, network: [] })) },
          { key: 'ports', label: 'Ports', selected: filters.ports, onClear: () => setFilters((f) => ({ ...f, ports: [] })) },
        ]}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-950/80 text-xs uppercase font-semibold text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-6 py-4">
                <ColumnFilterHeader
                  label="Status"
                  options={stateOptions}
                  selected={filters.state}
                  onChange={(state) => setFilters((f) => ({ ...f, state }))}
                />
              </th>
              {hasNodeColumn && (
                <th className="px-6 py-4">
                  <ColumnFilterHeader
                    label="Node / Machine"
                    options={nodeOptions}
                    selected={filters.node}
                    onChange={(node) => setFilters((f) => ({ ...f, node }))}
                  />
                </th>
              )}
              <th className="px-6 py-4">
                <ColumnFilterHeader
                  label="Name"
                  options={nameOptions}
                  selected={filters.name}
                  onChange={(name) => setFilters((f) => ({ ...f, name }))}
                />
              </th>
              <th className="px-6 py-4">
                <ColumnFilterHeader
                  label="Image"
                  options={imageOptions}
                  selected={filters.image}
                  onChange={(image) => setFilters((f) => ({ ...f, image }))}
                />
              </th>
              <th className="px-6 py-4">
                <ColumnFilterHeader
                  label="Docker Compose File"
                  options={composeOptions}
                  selected={filters.compose}
                  onChange={(compose) => setFilters((f) => ({ ...f, compose }))}
                />
              </th>
              <th className="px-6 py-4">
                <ColumnFilterHeader
                  label="Docker Network / Bridge"
                  options={networkOptions}
                  selected={filters.network}
                  onChange={(network) => setFilters((f) => ({ ...f, network }))}
                />
              </th>
              <th className="px-6 py-4">
                <ColumnFilterHeader
                  label="Ports"
                  options={portOptions}
                  selected={filters.ports}
                  onChange={(ports) => setFilters((f) => ({ ...f, ports }))}
                />
              </th>
              <th className="px-6 py-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {filteredContainers.length === 0 ? (
              <tr>
                <td colSpan={hasNodeColumn ? 8 : 7} className="px-6 py-12 text-center text-slate-400 text-xs space-y-2">
                  <p>선택한 필터 조건에 일치하는 컨테이너가 없습니다.</p>
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold transition"
                  >
                    전체 필터 초기화
                  </button>
                </td>
              </tr>
            ) : (
              filteredContainers.map((container) => {
              const isRunning = container.state === 'running';
              const canModify = canModifyNode
                ? canModifyNode(container.agentUrl)
                : currentUserRole === 'admin';

              return (
                <tr key={`${container.agentUrl || ''}-${container.id}`} className="hover:bg-slate-800/50 transition">
                  <td className="px-6 py-4">
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${
                        isRunning
                          ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800/60'
                          : 'bg-rose-950/60 text-rose-300 border-rose-800/60'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                          isRunning ? 'bg-emerald-400 animate-pulse' : 'bg-rose-500'
                        }`}
                      />
                      {container.state}
                    </span>
                  </td>

                  {hasNodeColumn && (
                    <td className="px-6 py-4">
                      <span className="inline-flex items-center text-xs font-medium text-blue-300 bg-blue-950/60 border border-blue-800/60 px-2 py-0.5 rounded-md">
                        <Server className="w-3.5 h-3.5 mr-1.5 text-blue-400 shrink-0" />
                        <span>{container.agentName || 'Unknown Node'}</span>
                      </span>
                    </td>
                  )}

                  <td className="px-6 py-4 font-semibold text-slate-100">
                    <div className="flex flex-col">
                      <span>{container.name}</span>
                      <span className="text-[11px] font-mono text-slate-400">{container.id}</span>
                    </div>
                  </td>

                  <td className="px-6 py-4 text-slate-300 font-mono text-xs break-all">
                    {container.image}
                  </td>

                  <td className="px-6 py-4">
                    {container.composeFile ? (
                      <div className="flex flex-col space-y-1">
                        <span
                          className="inline-flex items-center text-xs font-mono font-medium text-purple-300 bg-purple-950/60 border border-purple-800/60 px-2 py-0.5 rounded-md break-all"
                          title={container.composeFile}
                        >
                          <FileCode className="w-3.5 h-3.5 mr-1.5 text-purple-400 shrink-0" />
                          <span>{container.composeFile}</span>
                        </span>
                        <div className="text-[10px] text-slate-400 flex items-center space-x-2">
                          {container.composeProject && (
                            <span>
                              Project: <strong className="text-slate-300">{container.composeProject}</strong>
                            </span>
                          )}
                          {container.composeService && (
                            <span>
                              Service: <strong className="text-slate-300">{container.composeService}</strong>
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400 italic">Standalone (docker run)</span>
                    )}
                  </td>

                  <td className="px-6 py-4 text-xs font-mono">
                    {container.networks && container.networks.length > 0 ? (
                      <div className="flex flex-col space-y-1">
                        {container.networks.map((net, idx) => (
                          <div
                            key={idx}
                            className="flex items-center space-x-1.5"
                            title={`Gateway: ${net.gateway || 'N/A'} | MAC: ${net.mac || 'N/A'}`}
                          >
                            <span className="inline-flex items-center text-[11px] font-medium text-cyan-300 bg-cyan-950/60 border border-cyan-800/60 px-2 py-0.5 rounded-md">
                              <Network className="w-3 h-3 mr-1 text-cyan-400 shrink-0" />
                              <span>{net.name}</span>
                            </span>
                            {net.ip && (
                              <span className="text-[11px] text-slate-300 font-mono">
                                ({net.ip})
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-500 italic text-xs">-</span>
                    )}
                  </td>

                  <td className="px-6 py-4 text-xs font-mono text-slate-400">
                    {(container.ports || []).length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {(container.ports || []).map((p, idx) => (
                          <span
                            key={idx}
                            className="bg-slate-950 border border-slate-800 px-1.5 py-0.5 rounded text-[11px] text-blue-300"
                          >
                            {p.publicPort ? `${p.publicPort}:` : ''}
                            {p.privatePort}/{p.type}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-400">-</span>
                    )}
                  </td>

                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end space-x-1">
                      {canModify && (
                        <>
                          {isRunning ? (
                            <button
                              onClick={() => setActiveModal({ container, action: 'stop' })}
                              title="Stop Container"
                              className="p-1.5 rounded-md hover:bg-rose-950/50 text-rose-400 hover:text-rose-300 transition"
                            >
                              <Square className="w-4 h-4" />
                            </button>
                          ) : (
                            <button
                              onClick={() => setActiveModal({ container, action: 'start' })}
                              title="Start Container"
                              className="p-1.5 rounded-md hover:bg-emerald-950/50 text-emerald-400 hover:text-emerald-300 transition"
                            >
                              <Play className="w-4 h-4" />
                            </button>
                          )}

                          <button
                            onClick={() => setActiveModal({ container, action: 'restart' })}
                            title="Restart Container"
                            className="p-1.5 rounded-md hover:bg-blue-950/50 text-blue-400 hover:text-blue-300 transition"
                          >
                            <RotateCw className="w-4 h-4" />
                          </button>
                        </>
                      )}

                      <button
                        onClick={() => onOpenLogs(container)}
                        title="View Realtime Logs"
                        className="p-1.5 rounded-md hover:bg-slate-800 text-amber-400 hover:text-amber-300 transition"
                      >
                        <FileText className="w-4 h-4" />
                      </button>

                      {canModify && (
                        <button
                          onClick={() => setActiveModal({ container, action: 'remove' })}
                          title="Remove Container"
                          className="p-1.5 rounded-md hover:bg-rose-950/50 text-rose-500 hover:text-rose-400 transition"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })
            )}
          </tbody>
        </table>
      </div>

      {/* Confirmation Modal */}
      {activeModal && (() => {
        const attachedVols = (activeModal.container.mounts || [])
          .filter((m) => !m.type || m.type.toLowerCase() === 'volume')
          .map((m) => {
            let rawName = m.name || m.source || '';
            if (rawName.includes('/volumes/')) {
              rawName = rawName.replace(/^.*[\/\\]volumes[\/\\]([^\/\\]+).*$/, '$1');
            }
            return {
              name: rawName,
              type: 'volume',
              destination: m.destination || undefined,
            };
          })
          .filter((m) => m.name && m.name.trim() !== '' && !m.name.startsWith('/'));

        return (
          <ConfirmModal
            isOpen={!!activeModal}
            onClose={() => setActiveModal(null)}
            onConfirm={handleConfirmAction}
            actionType={activeModal.action}
            title={
              activeModal.action === 'remove'
                ? '컨테이너 강제 삭제 확인'
                : activeModal.action === 'start'
                ? '컨테이너 시작 확인'
                : activeModal.action === 'stop'
                ? '컨테이너 정지 확인'
                : '컨테이너 재시작 확인'
            }
            description={
              activeModal.action === 'remove'
                ? `컨테이너 '${activeModal.container.name}'을(를) 정말 삭제하시겠습니까? 데이터 손실 가능성에 유의하세요.`
                : `컨테이너 '${activeModal.container.name}'을(를) [${activeModal.action}] 하시겠습니까?`
            }
            confirmText={
              activeModal.action === 'remove'
                ? '삭제 확정'
                : activeModal.action === 'start'
                ? '시작'
                : activeModal.action === 'stop'
                ? '정지'
                : '재시작'
            }
            requireMatchText={activeModal.action === 'remove' ? activeModal.container.name : undefined}
            showRemoveVolumesOption={activeModal.action === 'remove'}
            attachedVolumes={attachedVols}
          />
        );
      })()}
    </div>
  );
}

