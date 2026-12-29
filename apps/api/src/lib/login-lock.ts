import { HttpError } from './errors';

/**
 * 登录连续失败锁定（进程内实现，与限流器同策略，单实例部署够用）：
 * 同一邮箱在 15 分钟窗口内连续失败 5 次 → 锁定 15 分钟，锁定期间无论密码是否正确一律拒绝。
 * 与按 IP/邮箱的固定窗口限流互补：限流挡高频爆破，本机制挡「换 IP 慢速撞库」。
 * 登录成功即清零；管理员在后台改密等操作不影响此状态。
 */
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
const LOCK_MS = 15 * 60_000;

interface LoginFailureState {
  count: number;
  firstAt: number;
  lockedUntil: number;
}

const states = new Map<string, LoginFailureState>();

export function needsLoginChallenge(email: string) {
  const state = states.get(email.trim().toLowerCase());
  return !!state && state.count >= 3 && Date.now() - state.firstAt < 900000;
}

/** 锁定期间直接拒绝（放在密码校验之前，不泄露账号是否存在）。 */
export function assertNotLoginLocked(email: string): void {
  const state = states.get(email.toLowerCase());
  if (!state) {
    return;
  }
  const now = Date.now();
  if (state.lockedUntil > now) {
    throw new HttpError(
      429,
      'LOGIN_LOCKED',
      '登录失败次数过多，该账号已被临时锁定，请稍后再试',
      Math.ceil((state.lockedUntil - now) / 1000),
    );
  }
}

/** 登录失败计数：窗口内连续失败达上限即锁定。 */
export function recordLoginFailure(email: string): void {
  const key = email.toLowerCase();
  const now = Date.now();
  const state = states.get(key);

  if (!state || now - state.firstAt > FAILURE_WINDOW_MS) {
    states.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
    return;
  }

  state.count += 1;
  if (state.count >= MAX_FAILURES) {
    state.lockedUntil = now + LOCK_MS;
  }
}

/** 登录成功清零。 */
export function clearLoginFailures(email: string): void {
  states.delete(email.toLowerCase());
}

/** 清空全部状态，仅用于测试。 */
export function resetLoginLocksForTest(): void {
  states.clear();
}
