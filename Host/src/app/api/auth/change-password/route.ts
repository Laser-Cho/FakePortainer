import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  findUserByUsername,
  verifyPassword,
  updateUserPassword,
  validatePasswordComplexity,
  recordLoginAttempt,
  setUserActiveSession,
  recordTotpStep,
} from '../../../../lib/server/userStore';
import { createSessionToken, getGlobalAllowedIps, getSessionUser } from '../../../../lib/server/session';
import { addSystemLog, getClientIp } from '../../../../lib/server/systemLogStore';
import { isIpAllowed, verifyTotpTokenWithStep } from '../../../../lib/server/cryptoUtil';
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

  const rl = checkRateLimit(`chpw:${clientIp}`, 10, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json({ error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { status: 429 });
  }

  const globalAllowed = getGlobalAllowedIps();
  if (globalAllowed.length > 0 && !isIpAllowed(clientIp, globalAllowed)) {
    addSystemLog({
      clientIp,
      user: 'anonymous',
      category: 'ACCESS_DENIED',
      level: 'ERROR',
      action: 'GLOBAL_IP_DENIED',
      detail: `허용되지 않은 전역 IP(${clientIp})에서 비밀번호 변경 시도 차단`,
    });
    return NextResponse.json({ error: '허용된 접속 IP 주소가 아닙니다.' }, { status: 403 });
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { username, currentPassword, newPassword, totpCode } = parsedBody.data;

    const { user: sessionUser } = getSessionUser(request, { allowExpiredPassword: true });
    const targetUsername = sessionUser ? sessionUser.username : (typeof username === 'string' ? username.trim() : '');

    if (!targetUsername || typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return NextResponse.json(
        { error: '아이디, 현재 비밀번호, 새로운 비밀번호를 모두 입력해 주세요.' },
        { status: 400 }
      );
    }

    const user = findUserByUsername(targetUsername);
    if (!user) {
      return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 });
    }

    if (user.allowedIps && user.allowedIps.length > 0 && !isIpAllowed(clientIp, user.allowedIps)) {
      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'ACCESS_DENIED',
        level: 'ERROR',
        action: 'USER_IP_WHITELIST_DENIED',
        detail: `계정 '${user.username}'의 허용 IP 목록 외 비밀번호 변경 시도 차단 (IP: ${clientIp})`,
      });
      return NextResponse.json({ error: '이 계정에 허용된 IP 주소에서만 비밀번호를 변경할 수 있습니다.' }, { status: 403 });
    }

    if (user.isLocked) {
      return NextResponse.json(
        { error: '잠긴 계정은 관리자의 잠금 해제 및 초기화 후 비밀번호를 변경할 수 있습니다.' },
        { status: 403 }
      );
    }

    // Verify current password (항목 10: 추가 본인 확인)
    const isMatch = verifyPassword(currentPassword, user.passwordHash, user.salt);
    if (!isMatch) {
      const attemptResult = recordLoginAttempt(user.username, false, clientIp);
      const currentFailCount = attemptResult.user?.failedLoginAttempts || 1;
      const remainingAttempts = Math.max(0, 5 - currentFailCount);

      if (attemptResult.lockedNow) {
        addSystemLog({
          clientIp,
          user: user.username,
          userRealName: user.name,
          category: 'LOGIN_FAILURE',
          level: 'ERROR',
          action: 'ACCOUNT_LOCKED',
          detail: `비밀번호 변경 시도 중 현재 비밀번호 5회 연속 실패로 계정이 잠금 처리되었습니다. (사용자: ${user.username}, IP: ${clientIp})`,
        });
        const res = NextResponse.json(
          {
            error: '비밀번호 5회 연속 실패로 계정이 잠겼습니다. 관리자에게 문의하십시오.',
            isLocked: true,
          },
          { status: 403 }
        );
        clearAuthCookie(res);
        return res;
      }

      addSystemLog({
        clientIp,
        user: user.username,
        userRealName: user.name,
        category: 'LOGIN_FAILURE',
        level: 'WARN',
        action: 'PASSWORD_CHANGE_FAILED',
        detail: `비밀번호 변경 실패 - 현재 비밀번호 불일치 (사용자: ${user.username}, 실패 횟수: ${currentFailCount}/5, IP: ${clientIp})`,
      });
      return NextResponse.json(
        { error: `현재 비밀번호가 일치하지 않습니다. (연속 ${remainingAttempts}회 더 실패 시 계정이 잠깁니다.)` },
        { status: 401 }
      );
    }

    if (!sessionUser && user.twoFactorEnabled && user.twoFactorSecret) {
      if (!totpCode) {
        return NextResponse.json(
          {
            requiresTwoFactor: true,
            error: '2단계 인증(OTP) 6자리 코드를 입력해 주세요.',
          },
          { status: 401 }
        );
      }

      const otpRes = verifyTotpTokenWithStep(user.twoFactorSecret, String(totpCode), 1, user.lastTotpStep);
      if (!otpRes.valid) {
        const attemptResult = recordLoginAttempt(user.username, false, clientIp);
        const currentFailCount = attemptResult.user?.failedLoginAttempts || 1;
        addSystemLog({
          clientIp,
          user: user.username,
          userRealName: user.name,
          category: 'LOGIN_FAILURE',
          level: 'WARN',
          action: '2FA_OTP_FAILED',
          detail: `비밀번호 변경 중 2단계 인증(OTP) 코드 불일치 (사용자: ${user.username}, 실패 횟수: ${currentFailCount}/5, IP: ${clientIp})`,
        });
        if (attemptResult.lockedNow) {
          const res = NextResponse.json(
            {
              error: '인증 5회 연속 실패로 계정이 잠겼습니다.',
              isLocked: true,
            },
            { status: 403 }
          );
          clearAuthCookie(res);
          return res;
        }
        return NextResponse.json(
          {
            requiresTwoFactor: true,
            error: '2단계 인증(OTP) 코드가 올바르지 않습니다.',
          },
          { status: 401 }
        );
      }
      if (otpRes.step !== undefined) {
        recordTotpStep(user.id, otpRes.step);
      }
    }

    const complexity = validatePasswordComplexity(newPassword, user.username);
    if (!complexity.valid) {
      return NextResponse.json({ error: complexity.reason }, { status: 400 });
    }

    const updateResult = updateUserPassword(user.id, newPassword);
    if (!updateResult.success) {
      return NextResponse.json({ error: updateResult.error || '비밀번호 변경 실패' }, { status: 400 });
    }

    addSystemLog({
      clientIp,
      user: user.username,
      userRealName: user.name,
      category: 'USER_MGMT',
      level: 'INFO',
      action: 'PASSWORD_CHANGE',
      detail: `사용자 '${user.username}' (${user.name}) 비밀번호 변경 성공 - 90일 유효기간 갱신 완료 (IP: ${clientIp})`,
    });

    const response = NextResponse.json({
      success: true,
      message: '비밀번호가 성공적으로 변경되었습니다. (90일 유효기간 갱신)',
    });

    if (sessionUser) {
      const freshSessionId = crypto.randomUUID();
      setUserActiveSession(user.id, freshSessionId, clientIp);
      const freshToken = createSessionToken(user, freshSessionId);
      response.cookies.set('fakeportainer_session', freshToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.COOKIE_SECURE === 'true',
        path: '/',
        maxAge: 60 * 60 * 24 * 7,
      });
    } else {
      clearAuthCookie(response);
    }

    return response;
  } catch (err: any) {
    return NextResponse.json({ error: err.message || '비밀번호 변경 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
