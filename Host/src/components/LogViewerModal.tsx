'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ContainerInfo, AgentConfig } from '../lib/types';
import { X, Terminal, Trash2, Pause, Play, RotateCw } from 'lucide-react';

const MAX_LOG_ENTRIES = 2000;

function appendLog(prev: string[], entry: string): string[] {
  const next = [...prev, entry];
  return next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next;
}

interface LogViewerModalProps {
  container: ContainerInfo | null;
  agent: AgentConfig | null;
  onClose: () => void;
}

export default function LogViewerModal({ container, agent, onClose }: LogViewerModalProps) {
  const [logs, setLogs] = useState<string[]>([]);
  const [autoScroll, setAutoScroll] = useState(true);
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'closed' | 'error'>('connecting');
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const logEndRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const containerId = container?.id;
  const agentUrl = agent?.url;

  useEffect(() => {
    if (!containerId || !agentUrl) return;

    let cancelled = false;
    setLogs([]);
    setAutoScroll(true);
    setConnState('connecting');

    const connectWebSocket = async () => {
      try {
        const tokenRes = await fetch('/api/ws-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentUrl, containerId }),
        });

        if (!tokenRes.ok) {
          const errData = await tokenRes.json().catch(() => ({}));
          if (!cancelled) {
            setLogs((prev) =>
              appendLog(prev, `[ERR] Failed to obtain WS session token: ${errData.error || tokenRes.status}\n`)
            );
            setConnState('error');
          }
          return;
        }

        const { wsToken } = await tokenRes.json();
        if (cancelled) return;

        const wsBaseUrl = agentUrl.replace(/^http/, 'ws');
        const wsUrl = `${wsBaseUrl}/api/containers/${containerId}/logs?token=${encodeURIComponent(wsToken)}`;

        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!cancelled) setConnState('connected');
        };

        ws.onmessage = (event) => {
          if (cancelled) return;
          try {
            const payload = JSON.parse(event.data);
            if (payload.data) {
              setLogs((prev) => appendLog(prev, payload.data));
            }
          } catch {
            setLogs((prev) => appendLog(prev, event.data));
          }
        };

        ws.onerror = () => {
          if (cancelled) return;
          setConnState('error');
          setLogs((prev) => appendLog(prev, '\n[ERR] WebSocket connection error'));
        };

        ws.onclose = () => {
          if (cancelled) return;
          setConnState('closed');
          setLogs((prev) => appendLog(prev, '\n[INFO] WebSocket stream closed'));
        };
      } catch (err: any) {
        if (!cancelled) {
          setLogs((prev) => appendLog(prev, `\n[ERR] ${err.message || 'WebSocket init error'}`));
          setConnState('error');
        }
      }
    };

    connectWebSocket();

    return () => {
      cancelled = true;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)
      ) {
        wsRef.current.close();
      }
      wsRef.current = null;
    };
  }, [containerId, agentUrl, reconnectSeq]);

  useEffect(() => {
    if (autoScroll) {
      logEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [logs, autoScroll]);

  if (!container || !agent) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-950 border border-slate-800 rounded-xl w-full max-w-4xl h-[80vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="bg-slate-900 border-b border-slate-800 px-5 py-3.5 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <Terminal className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-100 flex items-center space-x-2">
                <span>{container.name}</span>
                <span className="text-xs text-slate-400 font-mono">({container.id})</span>
              </h2>
              <p className="text-[11px] text-slate-400">
                Agent: <span className="text-slate-300 font-medium">{agent.name}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            {(connState === 'closed' || connState === 'error') && (
              <button
                onClick={() => setReconnectSeq((s) => s + 1)}
                className="flex items-center space-x-1 text-xs text-emerald-300 bg-emerald-950/60 px-3 py-1.5 rounded border border-emerald-700 hover:bg-emerald-900/60"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Reconnect</span>
              </button>
            )}

            <button
              onClick={() => setAutoScroll(!autoScroll)}
              className="flex items-center space-x-1 text-xs text-slate-300 bg-slate-800 px-3 py-1.5 rounded border border-slate-700 hover:bg-slate-700"
            >
              {autoScroll ? (
                <>
                  <Pause className="w-3.5 h-3.5 text-amber-400" />
                  <span>Pause Scroll</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Auto Scroll</span>
                </>
              )}
            </button>

            <button
              onClick={() => setLogs([])}
              className="text-slate-400 hover:text-slate-200 p-1.5 rounded hover:bg-slate-800"
              title="Clear Logs"
            >
              <Trash2 className="w-4 h-4" />
            </button>

            <button
              onClick={onClose}
              className="text-slate-400 hover:text-slate-200 p-1.5 rounded hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-black p-4 font-mono text-xs text-slate-200 overflow-y-auto whitespace-pre-wrap leading-relaxed select-text">
          {logs.length === 0 ? (
            <div className="text-slate-500 italic">Waiting for log stream output...</div>
          ) : (
            logs.map((logLine, idx) => <span key={idx}>{logLine}</span>)
          )}
          <div ref={logEndRef} />
        </div>
      </div>
    </div>
  );
}
