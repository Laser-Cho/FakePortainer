import { NextResponse } from 'next/server';
import { createUser } from '../../../../lib/server/userStore';
import { addSystemLog, getClientIp } from '../../../../lib/server/systemLogStore';
import { checkRateLimit } from '../../../../lib/server/rateLimit';
import { parseJsonBody } from '../../../../lib/server/requestUtil';

export async function POST(request: Request) {
  const clientIp = getClientIp(request);

  const rl = checkRateLimit(`register:${clientIp}`, 10, 10 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `요청이 너무 많습니다. ${rl.retryAfterSec}초 후 다시 시도해 주세요.` },
      { status: 429 }
    );
  }

  try {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const { username, password, name, email } = parsedBody.data;

    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      typeof name !== 'string' ||
      typeof email !== 'string' ||
      !username.trim() ||
      !password ||
      !name.trim() ||
      !email.trim()
    ) {
      return NextResponse.json(
        { error: '아이디, 비밀번호, 실명, 이메일을 모두 입력해 주세요.' },
        { status: 400 }
      );
    }

    // Security policy: all public self-registrations start as read-only 'monitor'.
    // Promotion to 'user' or 'admin' must be performed by an existing administrator.
    const safeRole: 'monitor' = 'monitor';

    const result = createUser({
      username,
      password,
      name,
      email,
      role: safeRole,
    });

    if (result.error) {
      addSystemLog({
        clientIp,
        user: username || 'anonymous',
        category: 'USER_MGMT',
        level: 'WARN',
        action: 'USER_REGISTER_FAILED',
        detail: `회원가입 실패 (아이디: ${username}, 실명: ${name}, 사유: ${result.error})`,
      });
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    const created = result.user!;

    addSystemLog({
      clientIp,
      user: created.username,
      userRealName: created.name,
      category: 'USER_MGMT',
      level: 'INFO',
      action: 'USER_REGISTER',
      detail: `신규 사용자 회원가입 완료: '${created.username}' (실명: ${created.name}, 이메일: ${created.email}, 초기역할: ${created.role}, IP: ${clientIp})`,
    });

    return NextResponse.json(
      {
        success: true,
        message: '회원가입이 완료되었습니다. 초기 권한은 보기 전용(모니터링)이며, 제어 권한이 필요한 경우 관리자에게 승격을 요청해 주세요.',
        user: {
          username: created.username,
          name: created.name,
          email: created.email,
          role: created.role,
        },
      },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message || '회원가입 처리 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
