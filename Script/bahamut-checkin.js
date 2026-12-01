// A manual binding window accepts one authenticated response from the official sign-in endpoint.
const accountKey = "SanFenAi.Bahamut.cookie";
const bindKey = "SanFenAi.Bahamut.bindUntil";
const explicit = typeof $argument === "string" ? $argument.trim() : "";
function receiveSession() {
  try {
    if (!(Number($persistentStore.read(bindKey)) > Date.now())) return;
    if (!/^https:\/\/api\.gamer\.com\.tw\/user\/v1\/signin\.php(?:\?[^#]*)?$/.test($request.url) ||
        $request.method !== "POST" || Number($response.status) !== 200) return;
    let result;
    try { result = JSON.parse($response.body); } catch (_) { return; }
    if (!result) return;
    const accepted = result.data && (Number(result.data.days) > 0 || [true,1,"1"].includes(result.data.signin));
    const duplicate = /已[經经]?[簽签]到/.test(String(result.error && result.error.message || ""));
    if (!accepted && !duplicate) return;
    const headers = $request.headers || {};
    const key = Object.keys(headers).find(k => k.toLowerCase() === "cookie");
    const raw = headers[key];
    if (typeof raw !== "string" || /[\r\n]/.test(raw)) return;
    const parts = raw.split(";").map(x => x.trim()).filter(x => /^(?:BAHA[A-Za-z0-9_]*|ckBahamutCsrfToken)=.+$/.test(x));
    if (!parts.some(x => x.startsWith("BAHA")) || !parts.some(x => x.startsWith("ckBahamutCsrfToken="))) return;
    if (!$persistentStore.write(parts.join("; "), accountKey)) return;
    $persistentStore.write(null, bindKey);
    $notification.post("巴哈姆特每日签到", "Cookie 已保存到本机", "现在可以运行签到任务。");
  } finally { $done({}); }
}
function armBinding() {
  if (!$persistentStore.write(String(Date.now() + 180000), bindKey)) {
    $notification.post("巴哈姆特每日签到", "无法开始绑定", "请检查 Surge 本机存储。");
  } else {
    $notification.post("巴哈姆特每日签到", "请在 3 分钟内打开巴哈姆特首页", "登录后刷新首页，或点每日签到。", {url:"https://www.gamer.com.tw/"});
  }
  $done();
}
const api = "https://api.gamer.com.tw";
const anime = "https://ani.gamer.com.tw";
const guild = "https://guild.gamer.com.tw";
const cookie = explicit || $persistentStore.read(accountKey) || "";
const csrf = /(?:^|;\s*)ckBahamutCsrfToken=([^;\s]+)/.exec(cookie);
const alreadySigned = /已[經经]?[簽签]到|重[複复][簽签]到/;

function request(url, body, authenticated = true) {
  const origin = url.split("/").slice(0, 3).join("/");
  if (authenticated && ![api, anime, guild].includes(origin)) throw new Error("请求域名无效");
  const headers = {};
  if (authenticated) {
    headers.Cookie = cookie;
    headers.Origin = origin === api ? "https://www.gamer.com.tw" : origin;
    headers.Referer = headers.Origin + "/";
    if (origin === api && csrf) headers["X-Bahamut-Csrf-Token"] = csrf[1];
  }
  const options = {url, headers, timeout: 8, "auto-cookie": false, "auto-redirect": !authenticated};
  if (body !== undefined) {
    options.body = body;
    headers["Content-Type"] = "application/x-www-form-urlencoded";
  }
  return new Promise((resolve, reject) => {
    $httpClient[body === undefined ? "get" : "post"](options, (err, resp, raw) => {
      const status = Number(resp && resp.status);
      if (err || !status) return reject(new Error("网络未返回结果"));
      if (status !== 200) return reject(new Error("HTTP " + status));
      try {
        const data = JSON.parse(raw);
        if (!data || typeof data !== "object") throw new Error();
        resolve(data);
      } catch (_) { reject(new Error("返回格式异常")); }
    });
  });
}
function message(r) {
  return String(r.msg || (r.error && r.error.message) || r.message || "").replace(/[\r\n]/g, " ").slice(0,80);
}
async function homeTask() {
  if (!csrf) return "请更新含 ckBahamutCsrfToken 的 Cookie";
  const r = await request(api + "/user/v1/signin.php", "action=1");
  if (alreadySigned.test(message(r))) return "今天已签到";
  if (r.error) return message(r) || "未确认";
  return Number(r.data && r.data.days) > 0 ? "连续签到 " + r.data.days + " 天" : "未确认";
}
async function guildTask() {
  const r = await request(api + "/guild/v2/guild_my.php");
  const list = r.data && r.data.list;
  if (!Array.isArray(list)) return message(r) || "无法读取公会列表";
  if (!list.length) return "未加入公会";
  const ids = [...new Set(list.map(g => String(g && g.sn)).filter(id => /^\d+$/.test(id)))];
  let success = 0, previous = 0;
  const failed = [];
  let index = 0;
  async function worker() {
    while (index < ids.length) {
      const id = ids[index++];
      try {
        const result = await request(guild + "/ajax/guildSign.php", "sn=" + id);
        if (String(result.ok) === "1") success++;
        else if (alreadySigned.test(message(result))) previous++;
        else failed.push(id);
      } catch (_) { failed.push(id); }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (!ids.length) return "未识别到公会编号";
  return "新签 " + success + "，已签 " + previous + (failed.length ? "，未确认 " + failed.length + "（" + failed.slice(0,4).join("、") + "）" : "");
}
function normal(text) {
  return String(text || "").replace(/<[^>]*>|&nbsp;|\s/g, "").trim();
}
async function articleAnswer(q) {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(5,10).split("-").map(Number);
  const listing = await request(api + "/home/v2/creation_list.php?owner=blackXblue", undefined, false);
  const posts = listing.data && listing.data.list;
  if (!Array.isArray(posts)) return null;
  for (const post of posts) {
    const date = String(post.title).match(/(?:^|\D)(\d{1,2})[/-](\d{1,2})(?!\d)/);
    if (!date || Number(date[1]) !== today[0] || Number(date[2]) !== today[1] || !/^\d+$/.test(String(post.csn))) continue;
    const detail = await request(api + "/mobile_app/bahamut/v1/home_creation_detail.php?sn=" + post.csn, undefined, false);
    const text = normal(detail.content);
    const pos = text.indexOf(normal(q.question));
    if (pos < 0) continue;
    const ans = text.slice(pos + normal(q.question).length).match(/[AＡ][:：]([1-4１-４])/i);
    if (ans) return ans[1].normalize("NFKC");
  }
  return null;
}
async function quizTask() {
  const q = await request(anime + "/ajax/animeGetQuestion.php?t=" + Date.now());
  if (q.error || !q.token || typeof q.question !== "string" || !q.question.trim()) return message(q) || "未取得今日题目";
  let answer;
  try { answer = await articleAnswer(q); } catch (_) {}
  if (!answer) {
    const lookup = "https://script.google.com/macros/s/AKfycbxYKwsjq6jB2Oo0xwz4bmkd3-5hdguopA6VJ5KD/exec?type=quiz&question=";
    try {
      const result = await request(lookup + encodeURIComponent(q.question), undefined, false);
      if (result.success && result.data && (!result.data.question || normal(result.data.question) === normal(q.question))) {
        answer = String(result.data.answer || "").trim();
      }
    } catch (_) {}
  }
  if (!/^[1-4]$/.test(answer || "") || !q["a" + answer]) return "未找到可用答案，已保留答题机会";
  const r = await request(anime + "/ajax/animeAnsQuestion.php", "ans=" + answer + "&token=" + encodeURIComponent(q.token) + "&t=" + Date.now());
  if (String(r.ok) === "1") return String(r.gift || "答题成功").slice(0,80);
  return message(r) || "提交结果未确认";
}
async function report(label, task) {
  try { return label + "：" + await task(); }
  catch (error) { return label + "：" + error.message; }
}
async function run() {
  try {
    if (!cookie || /[\r\n]/.test(cookie)) {
      $notification.post("巴哈姆特每日签到", "请配置登录信息", "请手动运行「绑定巴哈姆特 Cookie」，或在模块参数中填写 Cookie。");
      return;
    }
    const lines = await Promise.all([report("主站", homeTask), report("公会", guildTask), report("动画疯", quizTask)]);
    $notification.post("巴哈姆特每日签到", "", lines.join("\n"));
  } finally { $done(); }
}
if (typeof $request !== "undefined") receiveSession();
else if (explicit === "bind") armBinding();
else run();
