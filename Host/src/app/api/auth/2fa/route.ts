import { NextResponse } from 'next/server';
import { getSessionUser } from '../../../../lib/server/session';
import { recordLoginAttempt, recordTotpStep, setUserTwoFactor, verifyPassword } from '../../../../lib/server/userStore';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpTokenWithStep } from '../../../../lib/server/cryptoUtil';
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

// GET /api/auth/2fa - Check status or generate a new setup secret
export async function GET(request: Request) {
  const { session, user } = getSessionUser(request);
  if (!session || !user) {
    return NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 });
  }

  const secret = generateTotpSecret();
  const otpAuthUri = buildOtpAuthUri(user.username, secret, process.env.APP_TITLE || 'DockWatch');

  return NextResponse.json({
    enabled: !!user.twoFactorEnabled,
    pendingSecret: secret,
    otpAuthUri,
  });
}

// POST /api/auth/2fa - Enable or disable TOTP 2FA (requires current password confirmation)
export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const { session, user } = getSessionUser(request);
  if (!session || !user) {
    return NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 });
  }

  const rl = checkRateLimit(`2fa:${user.id}:${clientIp}`, 10, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `요청이 너무 많습니다. ${rl.retryAfterSec}초 후 다시 시도해 주세요.` },
      { status: 429 }
    );
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { action, currentPassword, secret, totpCode } = parsedBody.data;

    if (typeof currentPassword !== 'string' || !currentPassword || !verifyPassword(currentPassword, user.passwordHash, user.salt)) {
      const attempt = recordLoginAttempt(user.username, false, clientIp);
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'WARN',
        action: '2FA_PASSWORD_VERIFY_FAILED',
        detail: `2FA 설정 변경 시 현재 비밀번호 확인 실패 (사용자: ${user.username}, 실패 횟수: ${attempt.user?.failedLoginAttempts || 1}/5, IP: ${clientIp})`,
      });
      if (attempt.lockedNow) {
        const res = NextResponse.json(
          { error: '비밀번호 5회 연속 불일치로 계정이 잠겼습니다.', isLocked: true },
          { status: 403 }
        );
        clearAuthCookie(res);
        return res;
      }
      return NextResponse.json({ error: '현재 비밀번호가 일치하지 않습니다.' }, { status: 401 });
    }

    if (action === 'enable') {
      if (user.twoFactorEnabled) {
        return NextResponse.json(
          { error: '이미 2단계 인증이 활성화되어 있습니다. 변경하려면 먼저 비활성화해 주세요.' },
          { status: 400 }
        );
      }
      if (typeof secret !== 'string' || !secret || !totpCode) {
        return NextResponse.json({ error: 'OTP 시크릿과 6자리 인증 코드를 입력해 주세요.' }, { status: 400 });
      }
      const otpRes = verifyTotpTokenWithStep(secret, String(totpCode), 1);
      if (!otpRes.valid || otpRes.step === undefined) {
        return NextResponse.json({ error: '입력하신 6자리 OTP 코드 또는 시크릿이 올바르지 않습니다.' }, { status: 400 });
      }
      const setRes = setUserTwoFactor(user.id, true, secret);
      if (!setRes.success) {
        return NextResponse.json({ error: setRes.error || '2FA 활성화 실패' }, { status: 400 });
      }
      recordTotpStep(user.id, otpRes.step);
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'USER_MGMT',
        level: 'INFO',
        action: '2FA_ENABLED',
        detail: `사용자 '${user.username}' 2단계 인증(TOTP OTP) 활성화 완료 (IP: ${clientIp})`,
      });
      return NextResponse.json({ success: true, enabled: true, message: '2단계 인증(OTP)이 활성화되었습니다.' });
    }

    if (action === 'disable') {
      setUserTwoFactor(user.id, false);
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'USER_MGMT',
        level: 'WARN',
        action: '2FA_DISABLED',
        detail: `사용자 '${user.username}' 2단계 인증(TOTP OTP) 비활성화 (IP: ${clientIp})`,
      });
      return NextResponse.json({ success: true, enabled: false, message: '2단계 인증(OTP)이 비활성화되었습니다.' });
    }

    return NextResponse.json({ error: '지원되지 않는 작업입니다.' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || '2FA 설정 중 오류 발생' }, { status: 500 });
  }
}
