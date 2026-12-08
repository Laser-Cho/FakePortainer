import { NextResponse } from 'next/server';
import {
  readWatchListContentStrict,
  writeWatchListContent,
  getSafeWatchListAgents,
  makeStableAgentId,
} from '../../../lib/server/agentStore';
import { addSystemLog, getClientIp } from '../../../lib/server/systemLogStore';
import { getSessionUser } from '../../../lib/server/session';
import { getEffectiveNodePermission, normalizeNodeUrl } from '../../../lib/permissions';
import { removeNodePermissionsByUrls } from '../../../lib/server/userStore';
import { parseJsonBody } from '../../../lib/server/requestUtil';

export const dynamic = 'force-dynamic';

function sortAgentsByName<T extends { name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) =>
    a.name.localeCompare(b.name, 'ko', { numeric: true, sensitivity: 'base' })
  );
}

export async function GET(request: Request) {
  const { session, user } = getSessionUser(request, {
    isBackgroundPoll: request.headers.get('x-background-poll') === 'true',
  });
  if (!session || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const agents = sortAgentsByName(
    getSafeWatchListAgents()
      .map((ag) => ({
        ...ag,
        permission: getEffectiveNodePermission(user.role, user.nodePermissions, ag.url),
      }))
      .filter((ag) => ag.permission !== 'none')
  );

  return NextResponse.json({ agents }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);
  if (!session || !user || user.isLocked) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (user.role !== 'admin') {
    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'ACCESS_DENIED',
      level: 'ERROR',
      action: 'AGENT_ADD_ADMIN_REQUIRED',
      detail: `비관리자 계정 '${user.username}' (${user.role})의 에이전트 노드 등록 시도 차단 (IP: ${clientIp})`,
    });
    return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { name, url, token } = parsedBody.data;

    if (typeof url !== 'string' || !url.trim()) {
      return NextResponse.json({ error: 'URL is required' }, { status: 400 });
    }
    if (/[|\r\n]/.test(url)) {
      return NextResponse.json({ error: 'URL에 허용되지 않는 문자(|, 줄바꿈)가 포함되어 있습니다.' }, { status: 400 });
    }

    let targetUrl = url.trim();
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = `http://${targetUrl}`;
    }

    let canonicalUrl = '';
    try {
      const parsed = new URL(targetUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return NextResponse.json({ error: 'Invalid protocol' }, { status: 400 });
      }
      if (parsed.username || parsed.password) {
        return NextResponse.json({ error: 'URL에 인증 정보(사용자명/비밀번호)를 포함할 수 없습니다.' }, { status: 400 });
      }
      if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
        return NextResponse.json({ error: '에이전트 URL은 경로·쿼리·프래그먼트 없이 호스트/포트까지만 입력해 주세요.' }, { status: 400 });
      }
      canonicalUrl = normalizeNodeUrl(parsed.origin);
    } catch {
      return NextResponse.json({ error: '유효한 에이전트 URL 형식이 아닙니다.' }, { status: 400 });
    }
    targetUrl = canonicalUrl;

    const targetName = String(name || `Agent (${targetUrl})`)
      .replace(/[|\r\n]/g, '')
      .trim();
    const targetToken = String(token || '1')
      .replace(/[|\r\n]/g, '')
      .trim();

    const existingContent = readWatchListContentStrict();
    const existingLines = existingContent ? existingContent.split(/\r?\n/) : [];

    const normalizedNewUrl = normalizeNodeUrl(targetUrl);
    const lineExists = existingLines.some((l) => {
      const trimmed = l.trim();
      if (!trimmed || trimmed.startsWith('#')) return false;
      const parts = trimmed.split('|').map((p) => p.trim());
      const existingUrl = parts.length >= 2 ? parts[1] : parts[0];
      return normalizeNodeUrl(existingUrl) === normalizedNewUrl;
    });

    if (!lineExists) {
      const newLine = `${targetName}|${targetUrl}|${targetToken}`;
      const newContent =
        existingLines.length > 0
          ? `${existingLines.join('\n').trim()}\n${newLine}\n`
          : `# DockWatch Agent Watch List\n${newLine}\n`;

      writeWatchListContent(newContent);

      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'USER_MGMT',
        level: 'INFO',
        action: 'AGENT_NODE_ADDED',
        detail: `새로운 에이전트 노드 등록: [${targetName}] URL: ${targetUrl} (IP: ${clientIp})`,
      });
    }

    const agents = sortAgentsByName(
      getSafeWatchListAgents().map((ag) => ({
        ...ag,
        permission: getEffectiveNodePermission(user.role, user.nodePermissions, ag.url),
      }))
    );
    return NextResponse.json({ agents, success: true, added: !lineExists }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err: any) {
    console.error('[WatchList API POST Error]', err);
    return NextResponse.json({ error: err.message || 'Failed to add agent to watch_list' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);
  if (!session || !user || user.isLocked) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (user.role !== 'admin') {
    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'ACCESS_DENIED',
      level: 'ERROR',
      action: 'AGENT_DELETE_ADMIN_REQUIRED',
      detail: `비관리자 계정 '${user.username}' (${user.role})의 에이전트 노드 삭제 시도 차단 (IP: ${clientIp})`,
    });
    return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { url, id } = parsedBody.data;

    if (!url && !id) {
      return NextResponse.json({ error: 'URL or ID is required' }, { status: 400 });
    }

    const existingContent = readWatchListContentStrict();
    if (!existingContent) {
      return NextResponse.json({ error: '삭제할 에이전트 노드를 찾을 수 없습니다.' }, { status: 404 });
    }

    let normalizedTargetUrl = '';
    if (url) {
      normalizedTargetUrl = String(url).trim();
      if (!normalizedTargetUrl.startsWith('http://') && !normalizedTargetUrl.startsWith('https://')) {
        normalizedTargetUrl = `http://${normalizedTargetUrl}`;
      }
      normalizedTargetUrl = normalizedTargetUrl.replace(/\/$/, '');
    }

    const lines = existingContent.split(/\r?\n/);
    let removedCount = 0;
    const removedUrls: string[] = [];
    const filteredLines = lines.filter((line, index) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return true;

      const parts = trimmed.split('|').map((p) => p.trim());
      let lineUrl = parts.length >= 2 ? parts[1] : parts[0];
      if (!lineUrl.startsWith('http://') && !lineUrl.startsWith('https://')) {
        lineUrl = `http://${lineUrl}`;
      }
      lineUrl = lineUrl.replace(/\/$/, '');

      const stableId = makeStableAgentId(lineUrl);
      const legacyId = `watch-agent-${index + 1}`;
      if (id && (stableId === String(id) || legacyId === String(id))) {
        removedCount++;
        removedUrls.push(lineUrl);
        return false;
      }

      if (normalizedTargetUrl && normalizeNodeUrl(lineUrl) === normalizeNodeUrl(normalizedTargetUrl)) {
        removedCount++;
        removedUrls.push(lineUrl);
        return false;
      }

      return true;
    });

    if (removedCount === 0) {
      return NextResponse.json({ error: '삭제할 에이전트 노드를 찾을 수 없습니다.' }, { status: 404 });
    }

    const newContent = filteredLines.join('\n').trim() + '\n';
    writeWatchListContent(newContent);
    removeNodePermissionsByUrls(removedUrls);

    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'USER_MGMT',
      level: 'WARN',
      action: 'AGENT_NODE_REMOVED',
      detail: `에이전트 노드 등록 해제: ${url || id} (IP: ${clientIp})`,
    });

    const agents = sortAgentsByName(
      getSafeWatchListAgents().map((ag) => ({
        ...ag,
        permission: getEffectiveNodePermission(user.role, user.nodePermissions, ag.url),
      }))
    );
    return NextResponse.json({ agents, success: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err: any) {
    console.error('[WatchList API DELETE Error]', err);
    return NextResponse.json({ error: err.message || 'Failed to delete agent from watch_list' }, { status: 500 });
  }
}
