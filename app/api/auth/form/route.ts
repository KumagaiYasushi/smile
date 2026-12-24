import { NextRequest, NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth';
import { authStore, sameOrigin, privateJson, setAuthCookie, clearAuthCookies, SESSION_COOKIE, CHALLENGE_COOKIE } from '@/lib/auth-server';

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return privateJson({ error: '送信元を確認できません' }, 403);
  const redirectTo = (path: string) => {
    const response = NextResponse.redirect(new URL(path, process.env.APP_ORIGIN ?? request.nextUrl.origin), 303);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  };
  let mfa = false;
  try {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return privateJson({ error: '入力形式が不正です' }, 400);
    }
    const form = await request.formData();
    const stage = form.get('stage');
    if (!['password', 'mfa'].includes(String(stage))) return redirectTo('/login/basic?error=format&restart=1');
    mfa = stage === 'mfa';
    const keys = mfa ? ['stage', 'code'] : ['stage', 'email', 'password'];
    if ([...form.keys()].some(key => !keys.includes(key)) || keys.some(key => form.getAll(key).length !== 1 || typeof form.get(key) !== 'string')) {
      return redirectTo('/login/basic?error=format' + (mfa ? '' : '&restart=1'));
    }
    const store = authStore();
    if (mfa) {
      const token = store.verifyMfa(request.cookies.get(CHALLENGE_COOKIE)?.value, form.get('code') as string);
      const response = redirectTo('/');
      clearAuthCookies(response);
      setAuthCookie(response, SESSION_COOKIE, token);
      return response;
    }
    const result = await store.login(form.get('email') as string, form.get('password') as string);
    store.logout(request.cookies.get(SESSION_COOKIE)?.value);
    store.logout(request.cookies.get(CHALLENGE_COOKIE)?.value);
    const response = redirectTo(result.stage === 'full' ? '/' : '/login/basic');
    clearAuthCookies(response);
    setAuthCookie(response, result.stage === 'full' ? SESSION_COOKIE : CHALLENGE_COOKIE, result.token);
    return response;
  } catch (error) {
    const message = error instanceof AuthError ? (error.status === 429 ? 'retry' : error.status === 503 ? 'unavailable' : mfa ? 'mfa' : 'credentials') : 'unavailable';
    return redirectTo(`/login/basic?error=${message}${mfa ? '' : '&restart=1'}`);
  }
}
