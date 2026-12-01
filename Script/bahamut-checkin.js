// Surge iOS: Bahamut main-site daily sign-in. Configure the Cookie on your device.
const endpoint = "https://api.gamer.com.tw/user/v1/signin.php";
function finish(title, detail) {
  try { $notification.post("巴哈姆特每日签到", title, detail); }
  finally { $done(); }
}
function signIn() {
  const cookie = (typeof $argument === "string" ? $argument : "").trim();
  if (!cookie || /[\r\n]/.test(cookie)) return finish("请配置登录信息", "在模块参数 cookie 中填写自己账号签到请求的 Cookie 值。");
  const match = /(?:^|;\s*)ckBahamutCsrfToken=([^;\s]+)/.exec(cookie);
  if (!match) return finish("缺少签到令牌", "重新打开巴哈姆特首页，从 signin.php 请求复制含 ckBahamutCsrfToken 的完整 Cookie。");
  $httpClient.post({
    url: endpoint, timeout: 12, "auto-redirect": false, "auto-cookie": false,
    headers: { Cookie: cookie, "X-Bahamut-Csrf-Token": match[1], Origin: "https://www.gamer.com.tw",
      Referer: "https://www.gamer.com.tw/", "Content-Type": "application/x-www-form-urlencoded" },
    body: "action=1"
  }, (error, response, body) => {
    if (error || !response) return finish("结果待确认", "连接失败或超时，请在巴哈姆特首页核对。");
    const status = Number(response.status);
    let reply;
    try { reply = JSON.parse(body); } catch (_) {}
    const issue = reply && reply.error;
    if (status === 401 || (issue && (issue.status === "NO_LOGIN" || Number(issue.code) === 401))) return finish("登录已失效", "请重新登录，并更新模块中的 Cookie。");
    if (status === 403 || (issue && issue.status === "CSRF_TOKEN_ERROR")) return finish("请求未获授权", "请打开官网完成验证，再更新签到请求的完整 Cookie。");
    if (status !== 200) return finish("结果待确认", "接口返回 HTTP " + status + "，请稍后核对。");
    if (issue) {
      if (/已[經经]?\s*[簽签]到[過过]?|重[複复][簽签]到/.test(String(issue.message || ""))) return finish("今天已签到", "官网已记录今天的签到。");
      return finish("签到未确认", "请在官网登录后检查签到状态。");
    }
    const days = reply && reply.data && reply.data.days;
    if (!/^\d+$/.test(String(days)) || Number(days) < 1) return finish("签到未确认", "服务器没有返回有效的签到天数。");
    finish("签到成功", "已连续签到 " + days + " 天。");
  });
}
signIn();
