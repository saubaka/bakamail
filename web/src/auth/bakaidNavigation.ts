// 前往 Baka ID 的连接页需要整页跳转（连接页不能放进框架里）。
// 集中在这里：登录页本身不出现整页刷新或跳转，冷却与验证码只能在页面里走完。

/** 整页打开服务器给出的 Baka ID 地址 */
export function goToBakaId(url: string): void {
  window.location.assign(url);
}

/** 读取地址 # 后面的 Baka ID 二步验证票据，读取后立即从地址里去掉 */
export function takeBakaIdTicket(): string {
  const match = /(?:^#|&)bakaid-ticket=([A-Za-z0-9_-]{16,200})/.exec(window.location.hash);
  if (!match) return "";
  history.replaceState(history.state, "", window.location.pathname + window.location.search);
  return match[1]!;
}
