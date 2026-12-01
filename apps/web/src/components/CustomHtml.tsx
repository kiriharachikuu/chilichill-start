import { useEffect, useRef } from 'react';

// 渲染管理员自定义的 HTML 并执行其中的 <script>（内容仅管理员可编辑，视为受信任）。
// 内联脚本通过 new Function 执行，注入受控的 setInterval/setTimeout，
// 组件卸载（如路由切换）时统一清理定时器，避免脚本在后台持续运行。
export default function CustomHtml({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.innerHTML = html;

    const intervals: number[] = [];
    const timeouts: number[] = [];
    const scopedSetInterval: typeof window.setInterval = (handler, timeout, ...args) => {
      const id = window.setInterval(handler, timeout, ...args);
      intervals.push(id);
      return id;
    };
    const scopedSetTimeout: typeof window.setTimeout = (handler, timeout, ...args) => {
      const id = window.setTimeout(handler, timeout, ...args);
      timeouts.push(id);
      return id;
    };

    root.querySelectorAll('script').forEach((old) => {
      if (old.src) {
        // 外部脚本：重建节点触发加载执行（无法纳入定时器清理）
        const next = document.createElement('script');
        for (const attr of Array.from(old.attributes)) next.setAttribute(attr.name, attr.value);
        old.replaceWith(next);
        return;
      }
      try {
        new Function('setInterval', 'setTimeout', old.textContent ?? '')(
          scopedSetInterval,
          scopedSetTimeout,
        );
      } catch (error) {
        console.error('自定义 HTML 脚本执行失败:', error);
      }
    });

    return () => {
      intervals.forEach((id) => window.clearInterval(id));
      timeouts.forEach((id) => window.clearTimeout(id));
      root.innerHTML = '';
    };
  }, [html]);

  return <div ref={ref} />;
}