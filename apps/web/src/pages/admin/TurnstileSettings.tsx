import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

const path = '/api/admin/settings/turnstile';
const scenes = {
  login: '登录（连续失败 3 次后）', register: '注册', email: '邮箱验证码与找回密码',
  creator: '创作者认证', submission: '投稿与重新提交', comment: '评论（每分钟第 4 次起）',
};
type Settings = {enabled:boolean; configured:boolean; hostname:string; sitekey:string; scenes:string[]};

export function TurnstileSettings() {
  const [config, setConfig] = useState<Settings>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.get<Settings>(path).then(data => { if (active) setConfig(data); })
      .catch(() => { if (active) setMessage('配置读取失败，请刷新页面。'); });
    return () => { active = false; };
  }, []);
  return <section className="space-y-4 rounded-2xl border border-current/10 p-5 text-ink">
    <h2 className="text-lg font-bold">Cloudflare Turnstile 人机验证</h2>
    {config && <form onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      setBusy(true); setMessage('');
      try {
        setConfig(await api.put<Settings>(path, {
          enabled:data.has('enabled'), scenes:data.getAll('scene'), hostname:data.get('hostname'),
          sitekey:data.get('sitekey'), secret:data.get('secret'),
        }));
        (form.elements.namedItem('secret') as HTMLInputElement).value = '';
        setMessage('设置已保存');
      } catch (error) { setMessage(error instanceof Error ? error.message : '保存失败'); }
      finally { setBusy(false); }
    }}>
      <fieldset disabled={busy} className="space-y-4">
        <label><input name="enabled" type="checkbox" defaultChecked={config.enabled}/> 启用人机验证</label>
        {(['hostname','sitekey','secret'] as const).map(field => <label key={field} className="block text-sm">
          {{hostname:'站点主机名（不含协议和端口）',sitekey:'Site Key',secret:'Secret Key'}[field]}
          <input name={field} type={field==='secret'?'password':'text'} autoComplete="off"
            className="mt-1 block w-full rounded-xl border border-current/20 bg-transparent p-3"
            defaultValue={field==='secret'?'':config[field]}
            placeholder={field==='secret' && config.configured?'已配置，留空保留原值':''}/>
        </label>)}
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          {Object.entries(scenes).map(([id,label]) => <label key={id}>
            <input type="checkbox" name="scene" value={id} defaultChecked={config.scenes.includes(id)}/> {label}
          </label>)}
        </div>
        <button className="rounded-full bg-amber px-5 py-2 font-semibold text-black">保存验证设置</button>
      </fieldset>
    </form>}
    <p role="status">{message}</p>
  </section>;
}
