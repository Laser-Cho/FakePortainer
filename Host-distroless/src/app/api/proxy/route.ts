import { NextResponse } from 'next/server';
import { getSessionUser } from '../../../lib/server/session';
import { addSystemLog, getClientIp } from '../../../lib/server/systemLogStore';
import { getWatchListAgents } from '../../../lib/server/agentStore';
import { getEffectiveNodePermission, normalizeNodeUrl } from '../../../lib/permissions';
import { getAppSettings } from '../../../lib/server/settingsStore';
import { parseJsonBody } from '../../../lib/server/requestUtil';

const ALLOWED_ENDPOINTS: { pattern: RegExp; methods: string[] }[] = [
  { pattern: /^\/health$/, methods: ['GET'] },
  { pattern: /^\/api\/containers$/, methods: ['GET'] },
  { pattern: /^\/api\/containers\/[a-zA-Z0-9_.-]+\/(start|stop|restart)$/, methods: ['POST'] },
  { pattern: /^\/api\/containers\/[a-zA-Z0-9_.-]+\/?(\?[^#]*)?$/, methods: ['DELETE'] },
  { pattern: /^\/api\/images$/, methods: ['GET'] },
  { pattern: /^\/api\/images\/prune$/, methods: ['POST'] },
  { pattern: /^\/api\/volumes$/, methods: ['GET'] },
  { pattern: /^\/api\/volumes\/[a-zA-Z0-9_.%-]+$/, methods: ['DELETE'] },
  { pattern: /^\/api\/system\/logs$/, methods: ['GET'] },
  { pattern: /^\/api\/system\/htop$/, methods: ['GET'] },
];

function isAllowedEndpoint(endpoint: string, method: string): boolean {
  if (!endpoint || endpoint.includes('..') || endpoint.includes('\\') || endpoint.includes('#')) {
    return false;
  }
  const pathPart = endpoint.split('?')[0];
  let decodedPath = pathPart;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    return false;
  }
  if (decodedPath.includes('..') || decodedPath.includes('\\')) return false;
  const segments = decodedPath.split('/').filter(Boolean);
  if (segments.some((s) => s === '.' || s === '..')) return false;

  const matched = ALLOWED_ENDPOINTS.find((entry) => entry.pattern.test(endpoint));
  return !!matched && matched.methods.includes(method);
}

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  try {
    const isBgPoll = request.headers.get('x-background-poll') === 'true';
    const { session, user, errorReason } = getSessionUser(request, { isBackgroundPoll: isBgPoll });
    if (!session || !user || user.isLocked) {
      return NextResponse.json(
        {
          error:
            errorReason === 'IDLE_TIMEOUT'
              ? '10분 이상 활동이 없어 자동 로그아웃되었습니다.'
              : errorReason === 'CONCURRENT_SESSION'
              ? '다른 위치에서 로그인되어 세션이 종료되었습니다.'
              : 'Unauthorized',
          idleTimedOut: errorReason === 'IDLE_TIMEOUT',
          concurrentSessionBlocked: errorReason === 'CONCURRENT_SESSION',
        },
        { status: 401 }
      );
    }

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { agentUrl, endpoint, method = 'GET', payload } = parsedBody.data;

    if (typeof agentUrl !== 'string' || typeof endpoint !== 'string' || !agentUrl.trim() || !endpoint.trim()) {
      return NextResponse.json({ error: 'agentUrl and endpoint are required' }, { status: 400 });
    }
    const upperMethod = String(method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'DELETE'].includes(upperMethod)) {
      return NextResponse.json({ error: 'Unsupported HTTP method' }, { status: 400 });
    }

    const cleanBaseUrl = normalizeNodeUrl(agentUrl);
    const cleanEndpoint = endpoint.trim().startsWith('/') ? endpoint.trim() : `/${endpoint.trim()}`;

    // SSRF protection: allow proxying only to registered watch_list agents
    const registeredAgents = getWatchListAgents();
    const matchedAgent = registeredAgents.find((a) => normalizeNodeUrl(a.url) === cleanBaseUrl);
    if (!matchedAgent) {
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'ERROR',
        action: 'PROXY_SSRF_BLOCKED',
        detail: `미등록 에이전트 URL('${cleanBaseUrl}')로의 프록시 요청이 차단되었습니다. (IP: ${clientIp})`,
      });
      return NextResponse.json({ error: 'Forbidden: Unregistered agent URL' }, { status: 403 });
    }

    if (!isAllowedEndpoint(cleanEndpoint, upperMethod)) {
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'WARN',
        action: 'PROXY_ENDPOINT_BLOCKED',
        detail: `허용되지 않은 에이전트 엔드포인트([${upperMethod}] '${cleanEndpoint}') 호출 차단 (IP: ${clientIp})`,
      });
      return NextResponse.json({ error: 'Forbidden endpoint or method' }, { status: 403 });
    }

    const nodePerm = getEffectiveNodePermission(user.role, user.nodePermissions, matchedAgent.url);
    if (nodePerm === 'none') {
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'WARN',
        action: 'NODE_ACCESS_DENIED',
        detail: `사용자 '${user.username}' (${user.role})의 미허용 노드 '${matchedAgent.name}' (${matchedAgent.url}) [${upperMethod}] ${cleanEndpoint} 접근 차단 (IP: ${clientIp})`,
      });
      return NextResponse.json({ error: '이 노드에 대한 접근 권한이 없습니다.' }, { status: 403 });
    }
    if (upperMethod !== 'GET' && nodePerm !== 'modify') {
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'WARN',
        action: 'NODE_MODIFY_DENIED',
        detail: `사용자 '${user.username}' (${user.role}, 노드권한: ${nodePerm})의 노드 '${matchedAgent.name}' [${upperMethod}] ${cleanEndpoint} 변경 요청 차단 (IP: ${clientIp})`,
      });
      return NextResponse.json(
        { error: '이 노드에 대한 변경(제어) 권한이 없습니다. (현재 권한: 뷰어)' },
        { status: 403 }
      );
    }

    const targetUrl = `${matchedAgent.url}${cleanEndpoint}`;

    // Inject Agent token strictly on server side (browser never handles raw AGENT_SECRET_TOKEN)
    const fetchOptions: RequestInit = {
      method: upperMethod,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${matchedAgent.token || '1'}`,
      },
    };

    if (payload && upperMethod === 'POST') {
      fetchOptions.body = JSON.stringify(payload);
    }

    const timeoutMs = upperMethod === 'GET' ? (cleanEndpoint === '/health' ? 5000 : 10000) : 30000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    fetchOptions.signal = controller.signal;

    try {
      const res = await fetch(targetUrl, fetchOptions);

      if (res.status === 204 || res.status === 304) {
        if (upperMethod !== 'GET' && res.ok) {
          try {
            addSystemLog({
              clientIp,
              user: user.username,
              userRealName: user.name,
              category: 'OPERATION',
              level: upperMethod === 'DELETE' ? 'WARN' : 'INFO',
              action: 'PROXY_OPERATION',
              detail: `[${matchedAgent.name}] ${upperMethod} ${cleanEndpoint} 실행 완료 (HTTP ${res.status})`,
            });
          } catch {}
        }
        return new NextResponse(null, { status: res.status });
      }

      const contentType = res.headers.get('content-type') || '';
      let data: any = {};
      if (contentType.includes('application/json')) {
        data = await res.json().catch(() => ({}));
      } else {
        const text = await res.text().catch(() => '');
        data = { rawText: text };
      }

      if (cleanEndpoint === '/health' && data && typeof data === 'object' && !getAppSettings().showVersions) {
        delete data.version;
        delete data.builtAt;
        delete data.variant;
      }

      if (upperMethod !== 'GET' && res.ok) {
        try {
          addSystemLog({
            clientIp,
            user: user.username,
            userRealName: user.name,
            category: 'OPERATION',
            level: upperMethod === 'DELETE' ? 'WARN' : 'INFO',
            action: 'PROXY_OPERATION',
            detail: `[${matchedAgent.name}] ${upperMethod} ${cleanEndpoint} 실행 완료 (HTTP ${res.status})`,
          });
        } catch {}
      }

      return NextResponse.json(data, { status: res.status });
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      return NextResponse.json(
        { error: isTimeout ? `Request timed out after ${timeoutMs / 1000}s` : 'Agent request failed' },
        { status: isTimeout ? 504 : 502 }
      );
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (err: any) {
    return NextResponse.json({ error: 'Invalid proxy request' }, { status: 500 });
  }
}
