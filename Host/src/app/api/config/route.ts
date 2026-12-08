import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { getAppSettings, updateAppSettings } from '../../../lib/server/settingsStore';
import { parseJsonBody } from '../../../lib/server/requestUtil';
import { getSessionUser } from '../../../lib/server/session';
import { addSystemLog, getClientIp } from '../../../lib/server/systemLogStore';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function loadHostBuildInfo(): { version: string; builtAt: string | null; variant: string } {
  const candidates = ['/app/build-info.json', path.join(process.cwd(), 'build-info.json')];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (parsed && parsed.version) {
          return {
            version: String(parsed.version),
            builtAt: parsed.builtAt ? String(parsed.builtAt) : null,
            variant: parsed.variant ? String(parsed.variant) : 'unknown',
          };
        }
      }
    } catch {}
  }
  return { version: 'dev', builtAt: null, variant: 'local' };
}

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
};

export async function GET() {
  const appTitle = process.env.APP_TITLE || process.env.NEXT_PUBLIC_APP_TITLE || 'DockWatch';
  const rawMins = parseInt(process.env.SESSION_IDLE_TIMEOUT_MINUTES || '10', 10);
  const idleTimeoutMinutes = !isNaN(rawMins) && rawMins > 0 ? rawMins : 10;
  const buildInfo = loadHostBuildInfo();
  const settings = getAppSettings();

  return NextResponse.json(
    {
      appTitle,
      idleTimeoutMinutes,
      idleTimeoutSeconds: idleTimeoutMinutes * 60,
      showVersions: settings.showVersions,
      hostVersion: settings.showVersions ? buildInfo.version : null,
      hostBuiltAt: settings.showVersions ? buildInfo.builtAt : null,
      hostVariant: settings.showVersions ? buildInfo.variant : null,
    },
    { headers: NO_STORE_HEADERS }
  );
}

export async function PATCH(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);

  if (!session || !user) {
    return NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 });
  }

  if (user.role !== 'admin') {
    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'ACCESS_DENIED',
      level: 'WARN',
      action: 'CONFIG_UPDATE_DENIED',
      detail: `비관리자 계정 '${user.username}' (${user.role})의 버전 표기 설정 변경 시도 차단 (IP: ${clientIp})`,
    });
    return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    if (typeof body?.showVersions !== 'boolean') {
      return NextResponse.json({ error: '유효한 showVersions(boolean) 값이 필요합니다.' }, { status: 400 });
    }

    const updated = updateAppSettings({ showVersions: body.showVersions });
    const buildInfo = loadHostBuildInfo();

    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'EVENT',
      level: 'INFO',
      action: 'VERSION_DISPLAY_TOGGLED',
      detail: `관리자 '${user.username}'가 Host/Agent 버전 표기 기능을 [${
        updated.showVersions ? 'ON' : 'OFF'
      }](으)로 변경했습니다. (IP: ${clientIp})`,
    });

    return NextResponse.json(
      {
        success: true,
        showVersions: updated.showVersions,
        hostVersion: updated.showVersions ? buildInfo.version : null,
        hostBuiltAt: updated.showVersions ? buildInfo.builtAt : null,
        hostVariant: updated.showVersions ? buildInfo.variant : null,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message || '설정 변경 실패' }, { status: 500 });
  }
}
