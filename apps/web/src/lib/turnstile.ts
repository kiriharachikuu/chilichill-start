interface Widget {
  render(node: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
}

let loading: Promise<Widget> | undefined;

// 按需加载 Cloudflare Turnstile 脚本（render=explicit），15 秒超时防止网络异常时永久挂起
function load() {
  return (loading ??= new Promise<Widget>((resolve, reject) => {
    const script = document.createElement('script');
    const timeout = setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timeout);
      script.remove();
      loading = undefined;
      reject(new Error('turnstile script failed'));
    }
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timeout);
      const widget = (window as Window & { turnstile?: Widget }).turnstile;
      if (widget) resolve(widget);
      else fail();
    };
    document.head.append(script);
  }));
}

// 弹窗面板走 glass-card 令牌体系，亮/暗主题自动适配；小组件主题跟随站点主题
function siteTheme(): 'dark' | 'light' {
  return document.documentElement.classList.contains('theme-dark') ? 'dark' : 'light';
}

/**
 * 弹出 Cloudflare Turnstile 人机验证框，返回验证令牌。
 * 视觉规范对齐站点 Modal 组件（eyebrow 标题 + 分隔头部 + 底部操作区）。
 * 用户取消、验证失败或超时（3 分钟）都会 reject，由请求层转为业务错误。
 */
export async function challenge(sitekey: string, action: string, signal?: AbortSignal | null) {
  const widget = await load();
  if (signal?.aborted) throw new Error('cancelled');

  const dialog = document.createElement('dialog');
  dialog.className =
    'glass-card m-auto w-[22rem] max-w-[92vw] p-0 backdrop:bg-space-950/80 backdrop:backdrop-blur-sm';
  dialog.setAttribute('aria-label', '人机验证');

  // 头部：eyebrow + 标题 + 说明，与 Modal 组件的头部结构一致
  const header = document.createElement('div');
  header.className = 'border-b border-space-200 px-5 py-4';
  const eyebrow = document.createElement('p');
  eyebrow.className = 'mb-1 text-[11px] uppercase tracking-[0.28em] text-amber/80';
  eyebrow.textContent = 'Security Check';
  const title = document.createElement('h3');
  title.className = 'text-lg font-semibold text-ink';
  title.textContent = '人机验证';
  const description = document.createElement('p');
  description.className = 'mt-1 text-xs leading-relaxed text-muted';
  description.textContent = '为保障站点安全，请完成验证后继续当前操作';
  header.append(eyebrow, title, description);

  // 主体：验证小组件（min-h 占位避免加载时跳动）
  const body = document.createElement('div');
  body.className = 'flex justify-center px-5 py-5';
  const node = document.createElement('div');
  node.className = 'min-h-[65px]';
  body.append(node);

  // 底部：取消按钮，样式对齐站点锐利描边按钮
  const footer = document.createElement('div');
  footer.className = 'flex justify-end border-t border-space-200 bg-white/[0.02] px-5 py-3';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = '取消验证';
  cancel.className =
    'h-9 border border-space-200 px-4 text-sm font-bold text-muted transition hover:border-amber/40 hover:text-ink';
  footer.append(cancel);

  dialog.append(header, body, footer);
  document.body.append(dialog);

  let widgetId: string | undefined;
  let timer: number | undefined;
  const close = () => dialog.close();

  try {
    dialog.showModal();
    return await new Promise<string>((resolve, reject) => {
      cancel.onclick = close;
      // Esc 触发原生 cancel 后走 close，统一由 onclose 收尾
      dialog.onclose = () => reject(new Error('cancelled'));
      signal?.addEventListener('abort', close);
      timer = window.setTimeout(close, 180000);
      widgetId = widget.render(node, {
        sitekey,
        action,
        theme: siteTheme(),
        size: window.innerWidth < 380 ? 'compact' : 'normal',
        callback: resolve,
        'error-callback': () => {
          reject(new Error('challenge failed'));
          close();
          return true;
        },
        'expired-callback': () => {
          reject(new Error('expired'));
          close();
          return true;
        },
        'timeout-callback': () => {
          reject(new Error('timeout'));
          close();
          return true;
        },
      });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', close);
    if (widgetId) widget.remove(widgetId);
    dialog.remove();
  }
}
