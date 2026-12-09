export async function getServer() {
  const { server } = await chrome.storage.sync.get('server');
  return server || '';
}
export function normalize(input) {
  let v = String(input || '').trim();
  if (!v) return '';
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  const u = new URL(v);
  return u.origin + (u.pathname === '/' ? '/' : u.pathname.replace(/\/?$/, '/'));
}
