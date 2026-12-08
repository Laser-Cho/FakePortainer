import { NextResponse } from 'next/server';
import { getClientIp, addSystemLog } from '../../../lib/server/systemLogStore';
import { getSessionUser } from '../../../lib/server/session';
import {
  appendHistoryLog,
  readHistoryLogs,
  verifyHistoryLogsIntegrity,
} from '../../../lib/server/historyStore';
import { canModifyNode, canViewNode, normalizeNodeUrl } from '../../../lib/permissions';
import { getWatchListAgents } from '../../../lib/server/agentStore';
import { parseJsonBody } from '../../../lib/server/requestUtil';

export const dynamic = 'force-dynamic';

const ALLOWED_HISTORY_ACTIONS = new Set([
  'START',
  'STOP',
  'RESTART',
  'DELETE',
  'REMOVE',
  'PRUNE_IMAGES',
  'ADD_AGENT',
  'REMOVE_AGENT',
  'VOLUME_DELETE',
  'DELETE_VOLUME',
  'DETECTED_CHANGE',
]);

function escapeCsv(val: unknown): string {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export async function GET(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);

  if (!session || !user) {
    return NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const agentName = searchParams.get('agentName');
  const actionType = searchParams.get('actionType');
  const limitStr = searchParams.get('limit');
  const verify = searchParams.get('verify') === 'true';
  const format = searchParams.get('format');

  let logs = readHistoryLogs();

  if (user.role !== 'admin') {
    logs = logs.filter((l) => !!l.agentUrl && canViewNode(user.role, user.nodePermissions, l.agentUrl));
  }

  if (agentName) {
    logs = logs.filter((l) => l.agentName.toLowerCase().includes(agentName.toLowerCase()));
  }
  if (actionType) {
    logs = logs.filter((l) => l.actionType === actionType);
  }

  logs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  if (limitStr) {
    const limit = parseInt(limitStr, 10);
    if (!isNaN(limit) && limit > 0) logs = logs.slice(0, limit);
  }

  if (format === 'csv') {
    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'EVENT',
      level: 'INFO',
      action: 'HISTORY_LOG_EXPORTED',
      detail: `사용자 '${user.username}'가 작업 내역 CSV 파일(${logs.length}건)을 다운로드했습니다. (IP: ${clientIp})`,
    });

    const header = ['ID', 'Timestamp', 'User', 'RealName', 'ClientIP', 'AgentName', 'ActionType', 'Container', 'Detail', 'EntryHash'];
    const rows = logs.map((l) =>
      [
        l.id,
        l.timestamp,
        l.user || '',
        l.userRealName || '',
        l.clientIp || '',
        l.agentName,
        l.actionType,
        l.containerName || '',
        l.detail,
        l.entryHash || '',
      ]
        .map(escapeCsv)
        .join(',')
    );
    const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="dockwatch-activity-history-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const integrity = verify ? verifyHistoryLogsIntegrity() : undefined;
  return NextResponse.json({ history: logs, integrity }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  try {
    const clientIp = getClientIp(request);
    const { session, user: sessionUser } = getSessionUser(request);

    if (!session || !sessionUser) {
      return NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 });
    }
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { agentName, agentUrl, containerId, containerName, actionType, detail } = parsedBody.data;

    const cleanAction = String(actionType || '').trim().toUpperCase();
    const cleanDetail = String(detail || '').trim().slice(0, 1000);
    if (!cleanAction || !cleanDetail) {
      return NextResponse.json({ error: 'actionType and detail are required' }, { status: 400 });
    }
    if (!ALLOWED_HISTORY_ACTIONS.has(cleanAction)) {
      return NextResponse.json({ error: '허용되지 않은 작업 유형입니다.' }, { status: 400 });
    }

    const registeredAgents = getWatchListAgents();
    const normAgentUrl = agentUrl ? normalizeNodeUrl(String(agentUrl)) : '';
    const matchedAgent = normAgentUrl
      ? registeredAgents.find((a) => normalizeNodeUrl(a.url) === normAgentUrl)
      : undefined;

    if (sessionUser.role !== 'admin') {
      if (!normAgentUrl || !matchedAgent || !canModifyNode(sessionUser.role, sessionUser.nodePermissions, matchedAgent.url)) {
        return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
      }
    }

    const resolvedAgentName = (matchedAgent?.name || String(agentName || 'System')).trim().slice(0, 200);
    const resolvedAgentUrl = matchedAgent?.url || normAgentUrl;
    const cleanContainerId = containerId ? String(containerId).trim().slice(0, 128) : undefined;
    const cleanContainerName = containerName ? String(containerName).trim().slice(0, 200) : undefined;

    // Enforce authenticated operator identity (prevent spoofing another user)
    const resolvedUser = sessionUser.username;
    const resolvedRealName = sessionUser.name;

    const newItem = appendHistoryLog({
      agentName: resolvedAgentName,
      agentUrl: resolvedAgentUrl,
      containerId: cleanContainerId,
      containerName: cleanContainerName,
      actionType: cleanAction,
      detail: cleanDetail,
      user: resolvedUser,
      userRealName: resolvedRealName,
      clientIp: clientIp || '127.0.0.1',
    });

    try {
      addSystemLog({
        clientIp,
        user: resolvedUser,
        userRealName: resolvedRealName,
        category: 'OPERATION',
        level: cleanAction.includes('DELETE') ? 'WARN' : 'INFO',
        action: cleanAction,
        detail: `[${resolvedAgentName}] ${cleanDetail}`,
      });
    } catch (e) {}

    return NextResponse.json({ success: true, item: newItem });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to record history log' }, { status: 500 });
  }
}
