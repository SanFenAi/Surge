// Surge cron script for one personal Alipan account. Configure the token on the device.
const AUTH = "https://auth.aliyundrive.com/v2/account/token";
const MEMBER = "https://member.aliyundrive.com";
const SIGN = MEMBER + "/v1/activity/sign_in_list?_rx-s=mobile";
const CALENDAR = MEMBER + "/v2/activity/sign_in_list";
const CLAIM = MEMBER + "/v1/activity/sign_in_reward?_rx-s=mobile";
const APP = "smartdrive://webview?source_type=scheme&url=" +
  encodeURIComponent("https://pages.aliyundrive.com/mobile-page/web/dailycheck.html?disableNav=YES");
const ACCOUNT = "SanFenAi.AlipanCheckin.account";
const LOCK = "SanFenAi.AlipanCheckin.lock";
const MONTHS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

class Problem extends Error {
  constructor(message, recheck = false) {
    super(message);
    this.recheck = recheck;
  }
}

function notice(subtitle, body, openApp = false) {
  const options = openApp ? { action: "open-url", url: APP } : {};
  $notification.post("阿里云盘", subtitle, body, options);
}

function validToken(value) {
  return typeof value === "string" && value.length > 0 &&
    value.length <= 8192 && !/[\s"{}]/.test(value);
}

function loadAccount(input) {
  let saved;
  try { saved = JSON.parse($persistentStore.read(ACCOUNT) || "null"); } catch (_) {}
  if (input && !validToken(input)) {
    throw new Problem("请在模块参数中只填 refresh_token 的值。");
  }
  if (input && (!saved || input !== saved.source || !validToken(saved.token))) {
    return { source: input, token: input };
  }
  if (!saved || !validToken(saved.token)) {
    throw new Problem("先在 Surge 模块参数里填写本人的 refresh_token，再运行一次。");
  }
  if (!input) delete saved.source;
  return saved;
}

function saveAccount(account) {
  if (!$persistentStore.write(JSON.stringify(account), ACCOUNT)) {
    throw new Problem("Surge 保存本机记录失败，请检查储存空间后重试。");
  }
}

function acquireLock() {
  const now = Date.now();
  const previous = Number(($persistentStore.read(LOCK) || "").split("|")[0]);
  if (previous > now - 75000 && previous <= now) {
    throw new Problem("上一次任务仍在运行，请稍后查看结果。");
  }
  const ticket = now + "|" + $script.sessionID;
  if (!$persistentStore.write(ticket, LOCK) || $persistentStore.read(LOCK) !== ticket) {
    throw new Problem("无法取得本次任务的运行权限，请稍后重试。");
  }
  return ticket;
}

function serviceError(status, data, auth) {
  const reason = String(data.code || "") + " " + String(data.message || data.error_description || data.error || "");
  const http = "（HTTP " + status + "）";
  if (status === 429 || /TooManyRequests|Throttl|频繁/i.test(reason)) {
    return new Problem("请求过于频繁，请稍后再试。");
  }
  if (status === 401 || /invalid.?grant|(?:refresh|access)token(?:expired|invalid)|invalid(?:refresh|access)token/i.test(reason)) {
    return new Problem("登录已失效，请重新登录云盘网页版并在模块里更新 refresh_token。");
  }
  if (/signature|device.?id|captcha|升级.*客户?端|最新.*客户?端|签名|验签|设备验证|风控/i.test(reason)) {
    return new Problem("云盘要求客户端验证，请打开阿里云盘完成。");
  }
  if (status === 403) return new Problem("云盘拒绝了本次请求" + http + "，请在 App 查看。");
  if (status === 404 || status === 410) return new Problem("当前接口不可用" + http + "，请在 App 查看活动。");
  if (status >= 500) return new Problem("云盘服务暂时不可用" + http + "。", true);
  if (auth) return new Problem("刷新登录失败" + http + "，请核对模块中的 refresh_token。");
  return new Problem("云盘未确认本次操作" + http + "。", true);
}

function post(url, body, access) {
  const headers = { "Content-Type": "application/json" };
  if (access) headers.Authorization = "Bearer " + access;
  return new Promise((resolve, reject) => {
    $httpClient.post({
      url, headers, body: JSON.stringify(body), timeout: 10,
      "auto-redirect": false, "auto-cookie": false
    }, (error, response, raw) => {
      if (error || !response) return reject(new Problem("网络中断或超时，未收到云盘回执。", true));
      const status = Number(response.status);
      let data;
      try { data = JSON.parse(raw); } catch (_) {}
      const auth = url === AUTH;
      if (!(status >= 200 && status < 300)) {
        return reject(serviceError(status, data || {}, auth));
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return reject(new Problem("云盘返回了无法识别的数据。", true));
      }
      if (auth ? !validToken(data.access_token) : data.success !== true) {
        return reject(serviceError(status, data, auth));
      }
      resolve(data);
    });
  });
}

function beijingDate() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}

function matchesDate(row, today) {
  const value = String(row.date || row.calendarDay || "").trim();
  if (/^\d{4}[-/]\d{2}[-/]\d{2}(?:$|T| )/.test(value)) {
    return value.slice(0, 10).replace(/\//g, "-") === today;
  }
  if (/^\d{8}$/.test(value)) return value === today.replace(/-/g, "");
  if (!/^\d{1,2}日?$/.test(value) || parseInt(value, 10) !== Number(today.slice(8))) return false;
  const month = String(row.calendarMonth || "").replace(/月$/, "");
  return !month || Number(month) === Number(today.slice(5, 7)) ||
    MONTHS.indexOf(month) + 1 === Number(today.slice(5, 7));
}

function uniqueToday(rows, today, signedIndex) {
  if (!Array.isArray(rows)) return null;
  const entries = rows.filter(row => row && typeof row === "object");
  const dated = entries.filter(row => row.date || row.calendarDay);
  // Older calendars can omit dates. Use the ordinal only when today's dated sign-in independently confirms it.
  const matches = dated.length ? dated.filter(row => matchesDate(row, today)) :
    entries.filter(row => signedIndex > 0 && Number(row.day) === signedIndex);
  return matches.length === 1 ? matches[0] : null;
}

function positiveDay(value) {
  const day = Number(value);
  return Number.isSafeInteger(day) && day > 0 ? day : 0;
}

async function dailyStatus(access, today, signedIndex) {
  const reply = await post(CALENDAR, {}, access);
  const result = reply.result || {};
  const row = uniqueToday(result.signInInfos, today, signedIndex);
  const rewards = row && Array.isArray(row.rewards) ? row.rewards : null;
  const reward = rewards && rewards.find(item => item && item.type === "dailySignIn");
  return { row, rewards, reward, count: positiveDay(result.signInCount) };
}

function signed(status) {
  if (!status.row || ["miss", "notStart", "unfinished"].includes(status.row.status)) return false;
  return status.row.status === "normal" ||
    Boolean(status.reward && ["finished", "verification"].includes(status.reward.status));
}

function rewardLabel(reward) {
  const name = typeof reward.name === "string" ? reward.name.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 60) : "";
  return name ? "「" + name + "」" : "今日签到奖励";
}

async function run() {
  const input = typeof $argument === "string" ? $argument.trim() : "";
  let lock;
  let subtitle = "签到未执行";
  let openApp = false;
  try {
    lock = acquireLock();
    if (input === "clear") {
      if ($persistentStore.read(ACCOUNT) && !$persistentStore.write(null, ACCOUNT)) throw new Problem("Surge 清除本机记录失败。");
      return notice("已清除本机记录", "请清空模块参数中的 clear，或填入新账号的 refresh_token。");
    }
    const account = loadAccount(input);
    const login = await post(AUTH, { grant_type: "refresh_token", refresh_token: account.token });
    if (validToken(login.refresh_token)) account.token = login.refresh_token;
    saveAccount(account); // A rotated credential must survive failures in later steps.
    const access = login.access_token;
    openApp = true;
    const today = beijingDate();
    subtitle = "签到未确认";
    const reply = await post(SIGN, { isReward: false }, access);
    const result = reply.result || {};
    const entry = uniqueToday(result.signInLogs, today, 0);
    const signedIndex = entry && entry.status === "normal" ? positiveDay(entry.day) : 0;
    subtitle = signedIndex ? "今日已签到" : "签到请求已提交";
    const state = await dailyStatus(access, today, signedIndex);
    if (!signed(state)) {
      return notice(subtitle, "云盘日历尚未确认今天的签到或奖励，请在 App 查看。", true);
    }
    const count = state.count || positiveDay(result.signInCount);
    subtitle = "今日已签到" + (count ? " · 本月 " + count + " 天" : "");
    if (!state.rewards) return notice(subtitle, "云盘未返回可识别的奖励清单，请在 App 核对。", true);
    if (!state.reward) return notice(subtitle, "今天的清单里没有签到奖励。");
    const label = rewardLabel(state.reward);
    if (state.reward.status === "verification") return notice(subtitle, label + "已领取。");
    if (state.reward.status !== "finished") {
      const pending = ["unfinished", "notStart"].includes(state.reward.status);
      return notice(subtitle, label + (pending ? "尚未达到领取条件。" : "的领取状态待确认。"), true);
    }

    const day = positiveDay(state.row.day ?? (signedIndex || count));
    if (!day || today !== beijingDate()) return notice(subtitle, "签到日期已变化或奖励序号不明，请重新运行。", true);
    const sinceClaim = Date.now() - account.claimTime;
    if (account.claimDate === today && sinceClaim >= 0 && sinceClaim < 5 * 60000) {
      return notice(subtitle, account.lastIssue || "最近 5 分钟已提交过领奖，云盘仍显示待领，请稍后查看。", true);
    }
    account.claimDate = today;
    account.claimTime = Date.now();
    delete account.lastIssue;
    saveAccount(account);
    let claimError;
    try {
      await post(CLAIM, { signInDay: day }, access);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      if (!error.recheck) {
        account.lastIssue = "领奖未完成。" + error.message;
        saveAccount(account);
        return notice(subtitle, account.lastIssue, true);
      }
      claimError = error;
    }

    // A receipt or a timeout can both precede settlement. Only the refreshed calendar confirms it.
    let checked;
    try {
      checked = await dailyStatus(access, today, signedIndex);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return notice(subtitle, "领奖结果待确认。" + error.message, true);
    }
    if (signed(checked) && checked.reward && checked.reward.status === "verification" &&
        positiveDay(checked.row.day ?? (signedIndex || checked.count)) === day && today === beijingDate()) {
      return notice(subtitle, label + "已领取，云盘已确认。");
    }
    const detail = claimError ? claimError.message : "领奖已提交，云盘尚未确认到账。";
    notice(subtitle, detail + "请在 App 核对。", true);
  } catch (error) {
    const detail = error instanceof Problem ? error.message : "运行遇到异常，请重新运行并查看云盘活动页。";
    notice(subtitle, detail, openApp);
  } finally {
    try {
      if (lock && $persistentStore.read(LOCK) === lock) $persistentStore.write(null, LOCK);
    } finally {
      $done();
    }
  }
}

run();
