import { NextResponse } from 'next/server';
import { getSessionUser } from '../../../../lib/server/session';
import { markReauthVerified, recordLoginAttempt, verifyPassword } from '../../../../lib/server/userStore';
import { addSystemLog, getClientIp } from '../../../../lib/server/systemLogStore';
import { checkRateLimit } from '../../../../lib/server/rateLimit';
import { parseJsonBody } from '../../../../lib/server/requestUtil';

function clearAuthCookie(response: NextResponse) {
  response.cookies.set('fakeportainer_session', '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true',
    path: '/',
    maxAge: 0,
  });
}

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);

  if (!session || !user) {
    return NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 });
  }

  const rl = checkRateLimit(`reauth:${user.id}:${clientIp}`, 10, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `비밀번호 재확인 시도가 너무 많습니다. ${rl.retryAfterSec}초 후 다시 시도해 주세요.` },
      { status: 429 }
    );
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { password } = parsedBody.data;
    if (typeof password !== 'string' || !password) {
      return NextResponse.json({ error: '현재 비밀번호를 입력해 주세요.' }, { status: 400 });
    }

    const valid = verifyPassword(password, user.passwordHash, user.salt);
    if (!valid) {
      const attempt = recordLoginAttempt(user.username, false, clientIp);
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'WARN',
        action: 'REAUTH_FAILED',
        detail: `중요 기능 접근 비밀번호 재확인 실패 (사용자: ${user.username}, 실패 횟수: ${attempt.user?.failedLoginAttempts || 1}/5, IP: ${clientIp})`,
      });
      if (attempt.lockedNow) {
        const res = NextResponse.json(
          { error: '비밀번호 5회 연속 불일치로 계정이 잠겼습니다.', isLocked: true },
          { status: 403 }
        );
        clearAuthCookie(res);
        return res;
      }
      return NextResponse.json({ error: '비밀번호가 일치하지 않습니다.' }, { status: 401 });
    }

    markReauthVerified(user.id);
    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'EVENT',
      level: 'INFO',
      action: 'REAUTH_SUCCESS',
      detail: `중요 기능 접근을 위한 비밀번호 재확인 완료 (사용자: ${user.username}, IP: ${clientIp})`,
    });

    return NextResponse.json({ success: true, validMinutes: 5 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || '재확인 실패' }, { status: 500 });
  }
}
