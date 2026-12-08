import { NextResponse } from 'next/server';
import { getSessionUser } from '../../../lib/server/session';
import { getWatchListAgents } from '../../../lib/server/agentStore';
import { signAgentJwt } from '../../../lib/server/cryptoUtil';
import { canViewNode, normalizeNodeUrl } from '../../../lib/permissions';
import { addSystemLog, getClientIp } from '../../../lib/server/systemLogStore';
import { parseJsonBody } from '../../../lib/server/requestUtil';

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);
  if (!session || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { agentUrl, containerId } = parsedBody.data;
    if (typeof agentUrl !== 'string' || !agentUrl.trim()) {
      return NextResponse.json({ error: 'agentUrl is required' }, { status: 400 });
    }
    const cleanContainerId = typeof containerId === 'string' ? containerId.trim() : '';
    if (!cleanContainerId || cleanContainerId === '.' || cleanContainerId === '..' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(cleanContainerId)) {
      return NextResponse.json({ error: 'Valid containerId is required' }, { status: 400 });
    }

    const normalized = normalizeNodeUrl(agentUrl);
    const agents = getWatchListAgents();
    const matched = agents.find((a) => normalizeNodeUrl(a.url) === normalized);
    if (!matched || !matched.token) {
      return NextResponse.json({ error: 'Registered agent not found' }, { status: 403 });
    }

    if (!canViewNode(user.role, user.nodePermissions, matched.url)) {
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'WARN',
        action: 'NODE_WS_LOG_DENIED',
        detail: `사용자 '${user.username}'의 미허용 노드 '${matched.name}' 컨테이너 실시간 로그(WS) 접근 차단 (IP: ${clientIp})`,
      });
      return NextResponse.json({ error: '이 노드의 컨테이너 로그에 접근할 권한이 없습니다.' }, { status: 403 });
    }

    // Short-lived 5-minute scoped JWT so raw AGENT_SECRET_TOKEN is never exposed to the browser
    const wsToken = signAgentJwt(
      matched.token,
      {
        sub: user.username,
        role: user.role,
        scope: 'ws-logs',
        containerId: cleanContainerId,
      },
      300
    );

    return NextResponse.json({ wsToken });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to issue WS token' }, { status: 500 });
  }
}
