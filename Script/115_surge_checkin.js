/**
 * 115 生活 / 115 网盘每日自动签到（Surge）
 *
 * 功能：
 * 1. 首次打开 115 生活 App 的签到页时，自动保存 App 登录 Cookie；
 * 2. 定时任务每天生成新的签到 token，并调用新版枫叶签到接口；
 * 3. 通过 Surge 通知显示签到结果。
 *
 * 使用前请把本文件保存到 Surge 的脚本目录，并在配置中加入：
 *
 * [Script]
 * 115 获取签到凭证 = type=http-request,pattern=^https:\/\/proapi\.115\.com\/[A-Za-z0-9_-]+\/2\.0\/user\/points_sign(?:\?|$),requires-body=0,script-path=115_surge_checkin.js
 * 115 每日自动签到 = type=cron,cronexp="15 8 * * *",script-path=115_surge_checkin.js,timeout=20
 *
 * [MITM]
 * hostname = %APPEND% proapi.115.com
 *
 * 安装并信任 Surge CA 证书后，打开一次 115 生活 App：
 * “生活” -> “签到”，看到“签到凭证获取成功”通知即可。
 * 当天手动签到不影响脚本从第二天开始自动运行。
 *
 * 安全说明：Cookie 只保存在本机 Surge 的持久化存储中，不会上传到第三方。
 */

const SCRIPT_NAME = "115 自动签到";
const STORE_KEY = "115.surge.checkin.auth.v2";
const SIGN_URL_RE = /^https:\/\/proapi\.115\.com\/([A-Za-z0-9_-]+)\/2\.0\/user\/points_sign(?:[?#]|$)/i;

if (typeof $request !== "undefined") {
  captureCredential();
} else {
  runCheckin();
}

function captureCredential() {
  const requestUrl = String($request.url || "");
  const urlMatch = requestUrl.match(SIGN_URL_RE);

  if (!urlMatch) {
    $done({});
    return;
  }

  const cookie = getHeader($request.headers || {}, "Cookie");
  if (!cookie) {
    console.log(`[${SCRIPT_NAME}] 未在签到请求中发现 Cookie`);
    $done({});
    return;
  }

  const uid = getUidFromCookie(cookie);
  if (!uid) {
    console.log(`[${SCRIPT_NAME}] Cookie 中未找到 UID，请确认 115 App 已登录`);
    $done({});
    return;
  }

  const auth = {
    uid,
    app: urlMatch[1],
    url: `https://proapi.115.com/${urlMatch[1]}/2.0/user/points_sign`,
    cookie,
    userAgent: getHeader($request.headers || {}, "User-Agent") || "Mozilla/5.0",
    capturedAt: Date.now(),
  };

  const oldAuth = readAuth();
  const saved = $persistentStore.write(JSON.stringify(auth), STORE_KEY);

  if (!saved) {
    notify("凭证保存失败", "请在 Surge 日志中查看原因");
    $done({});
    return;
  }

  if (!oldAuth) {
    notify("签到凭证获取成功", `账号：${maskUid(uid)}，之后将按计划自动签到`);
  } else if (String(oldAuth.uid) !== String(uid)) {
    notify("签到账号已更新", `当前账号：${maskUid(uid)}`);
  } else {
    console.log(`[${SCRIPT_NAME}] 已刷新账号 ${maskUid(uid)} 的签到凭证`);
  }

  $done({});
}

function runCheckin() {
  const auth = readAuth();
  if (!isValidAuth(auth)) {
    notify("缺少签到凭证", "请先打开 115 生活 App 的签到页面获取凭证");
    $done();
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const token = sha1(`${auth.uid}-Points_Sign@#115-${now}`);
  const body = `token=${encodeURIComponent(token)}&token_time=${now}`;

  const options = {
    url: auth.url,
    headers: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Cookie: auth.cookie,
      "User-Agent": auth.userAgent || "Mozilla/5.0",
    },
    body,
    timeout: 15,
    "auto-cookie": false,
  };

  $httpClient.post(options, (error, response, data) => {
    if (error) {
      notify("签到请求失败", String(error));
      $done();
      return;
    }

    const status = Number((response && response.status) || 0);
    if (status < 200 || status >= 300) {
      notify("签到请求异常", `HTTP ${status || "未知"}`);
      $done();
      return;
    }

    const result = parseJson(data);
    if (!result) {
      notify("签到结果无法解析", truncate(String(data || "服务器未返回内容"), 100));
      $done();
      return;
    }

    const verdict = interpretResult(result);
    notify(verdict.ok ? "签到成功" : "签到失败", verdict.message);
    $done();
  });
}

function readAuth() {
  const raw = $persistentStore.read(STORE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    console.log(`[${SCRIPT_NAME}] 本地凭证解析失败：${error}`);
    return null;
  }
}

function isValidAuth(auth) {
  return Boolean(
    auth &&
      /^\d+$/.test(String(auth.uid || "")) &&
      SIGN_URL_RE.test(String(auth.url || "")) &&
      typeof auth.cookie === "string" &&
      auth.cookie.length > 0,
  );
}

function getUidFromCookie(cookie) {
  let decoded = String(cookie);
  try {
    decoded = decodeURIComponent(decoded);
  } catch (_) {
    // Cookie 中存在不完整的百分号编码时，直接使用原字符串匹配。
  }
  const match = decoded.match(/(?:^|;\s*)UID=(\d+)(?:_|;|$)/i);
  return match ? match[1] : "";
}

function getHeader(headers, targetName) {
  const wanted = targetName.toLowerCase();
  for (const name in headers) {
    if (String(name).toLowerCase() === wanted) return String(headers[name] || "");
  }
  return "";
}

function parseJson(value) {
  if (value && typeof value === "object") return value;
  try {
    return JSON.parse(String(value || ""));
  } catch (_) {
    return null;
  }
}

function interpretResult(result) {
  const message = firstText([
    result.message,
    result.msg,
    result.error,
    result.data && result.data.message,
    result.data && result.data.msg,
  ]);
  const alreadySigned = /(?:已经|今日|今天)?.{0,4}(?:签过到|已签到|已经签到|重复签到)/.test(message);
  const code = result.code ?? result.errno ?? result.error_code;
  const ok =
    result.state === true ||
    result.success === true ||
    code === 0 ||
    code === "0" ||
    code === 200 ||
    code === "200" ||
    alreadySigned;

  const details = collectDetails(result.data);
  const defaultMessage = ok ? "服务器已确认签到" : `服务器返回：${JSON.stringify(result)}`;
  return {
    ok,
    message: truncate([message || defaultMessage, details].filter(Boolean).join("；"), 180),
  };
}

function collectDetails(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "";

  const labels = {
    continuous_day: "连续签到",
    continuous_days: "连续签到",
    sign_day: "签到天数",
    sign_days: "签到天数",
    days: "签到天数",
    points: "获得枫叶",
    reward: "获得奖励",
  };
  const parts = [];

  for (const key in labels) {
    const value = data[key];
    if (value !== undefined && value !== null && typeof value !== "object") {
      const suffix = /day|days/.test(key) ? "天" : "";
      parts.push(`${labels[key]}：${value}${suffix}`);
    }
  }

  return parts.slice(0, 3).join("，");
}

function firstText(values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return "";
}

function maskUid(uid) {
  const value = String(uid || "");
  if (value.length <= 4) return `${value.slice(0, 1)}***`;
  return `${value.slice(0, 3)}***${value.slice(-2)}`;
}

function truncate(value, maxLength) {
  const text = String(value || "");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function notify(subtitle, body) {
  $notification.post(SCRIPT_NAME, subtitle, body);
}

// 纯 JavaScript SHA-1，避免依赖 Surge 版本差异较大的加密扩展 API。
function sha1(input) {
  const bytes = utf8Bytes(String(input));
  const bitLength = bytes.length * 8;
  const words = [];

  for (let i = 0; i < bytes.length; i += 1) {
    words[i >> 2] = (words[i >> 2] || 0) | (bytes[i] << (24 - (i % 4) * 8));
  }
  words[bytes.length >> 2] =
    (words[bytes.length >> 2] || 0) | (0x80 << (24 - (bytes.length % 4) * 8));
  words[(((bytes.length + 8) >> 6) << 4) + 15] = bitLength;

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  for (let block = 0; block < words.length; block += 16) {
    const w = new Array(80);
    for (let i = 0; i < 16; i += 1) w[i] = words[block + i] || 0;
    for (let i = 16; i < 80; i += 1) {
      w[i] = rotateLeft(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f;
      let k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp = add32(add32(rotateLeft(a, 5), f), add32(add32(e, k), w[i]));
      e = d;
      d = c;
      c = rotateLeft(b, 30);
      b = a;
      a = temp;
    }

    h0 = add32(h0, a);
    h1 = add32(h1, b);
    h2 = add32(h2, c);
    h3 = add32(h3, d);
    h4 = add32(h4, e);
  }

  return [h0, h1, h2, h3, h4].map(toHex32).join("");
}

function utf8Bytes(text) {
  const encoded = unescape(encodeURIComponent(text));
  const output = new Array(encoded.length);
  for (let i = 0; i < encoded.length; i += 1) output[i] = encoded.charCodeAt(i);
  return output;
}

function rotateLeft(value, bits) {
  return (value << bits) | (value >>> (32 - bits));
}

function add32(a, b) {
  return (a + b) | 0;
}

function toHex32(value) {
  return (value >>> 0).toString(16).padStart(8, "0");
}