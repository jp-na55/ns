"use strict";
// ログイン(5桁の数字コード)・セッション・管理者アカウントの管理
const crypto = require("crypto");
const store = require("./store");

// ログイン用の数字キーパッド(0〜9)。コードは数字をちょうど5桁並べたもの。
const EMOJI_POOL = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]; // 1〜9, 0 の順(並べ替えなし)
const CODE_MIN = 5;
const CODE_MAX = 5;
const COOKIE = "loginok";
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30日
const ATTEMPT_WINDOW = 15 * 60 * 1000; // 15分
const ATTEMPT_MAX = 10; // 15分に10回まで失敗を許可

const sessions = new Map(); // token -> { user: {id, name, role}, expires }
const attempts = new Map(); // ip -> { count, resetAt }

function parseCode(input) {
    if (typeof input !== "string") return null;
    const chars = Array.from(input);
    if (chars.length < CODE_MIN || chars.length > CODE_MAX) return null;
    if (!chars.every((c) => EMOJI_POOL.includes(c))) return null;
    return chars.join("");
}

function generateCode(len = 5) {
    return Array.from({ length: len }, () => EMOJI_POOL[crypto.randomInt(EMOJI_POOL.length)]).join("");
}

function hashCode(code) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(code, salt, 32);
    return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

function checkCode(code, rec) {
    if (!rec || !rec.salt || !rec.hash) return false;
    const h = crypto.scryptSync(code, Buffer.from(rec.salt, "hex"), 32);
    const expected = Buffer.from(rec.hash, "hex");
    return h.length === expected.length && crypto.timingSafeEqual(h, expected);
}

// 管理者のコードだけでログインできる(ユーザーのログインは廃止)
function findUserByCode(code) {
    return store.load().users.find((u) => u.role === "admin" && checkCode(code, u.code)) || null;
}

// IPの表記をそろえる(::ffff:1.2.3.4 は 1.2.3.4 と同じ扱い、英字は小文字)
function normIp(ip) {
    if (typeof ip !== "string") return "";
    return ip.trim().replace(/^::ffff:/i, "").toLowerCase();
}

// 訪問IPの記録。同じIPは1件にまとめ、90日を過ぎたものは消す
const VISITOR_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const VISITOR_SAVE_INTERVAL_MS = 30 * 1000;
let lastVisitorSave = 0;
function recordVisit(rawIp) {
    const ip = normIp(rawIp);
    if (!ip) return;
    const s = store.load();
    const now = Date.now();
    const v = s.visitors[ip] || { ip, name: "", firstSeen: now, lastSeen: now, count: 0, hiddenLinks: [] };
    v.lastSeen = now;
    v.count += 1;
    s.visitors[ip] = v;
    if (now - lastVisitorSave > VISITOR_SAVE_INTERVAL_MS) {
        for (const k of Object.keys(s.visitors)) {
            if (now - s.visitors[k].lastSeen > VISITOR_KEEP_MS) delete s.visitors[k];
        }
        try {
            store.save();
            lastVisitorSave = now;
        } catch (e) {}
    }
}

// 起動時の準備: 管理者アカウントが無ければ作る。
// 環境変数 ADMIN_PASSCODE(数字5桁)があればそれを管理者コードにする(起動のたびに反映)。
// 無ければランダムに作り、起動ログに一度だけ表示する。
function init() {
    const s = store.load();
    const envRaw = process.env.ADMIN_PASSCODE || "";
    const env = envRaw ? parseCode(envRaw) : null;
    if (envRaw && !env) console.error("ADMIN_PASSCODE は数字5桁で指定してください(無視します)");

    s.users = s.users.filter((u) => u.role === "admin"); // ユーザーログインは廃止: 旧ユーザーを削除
    let admin = s.users.find((u) => u.role === "admin");
    if (!admin) {
        const code = env || generateCode();
        admin = { id: crypto.randomUUID(), name: "管理者", role: "admin", code: hashCode(code), createdAt: Date.now() };
        s.users.push(admin);
        console.log(`[admin] 管理者コードを作成しました: ${code}`);
        console.log("[admin] 次回以降は ADMIN_PASSCODE 環境変数で固定できます。");
    } else if (env && !checkCode(env, admin.code)) {
        admin.code = hashCode(env);
        console.log("[admin] ADMIN_PASSCODE により管理者コードを更新しました");
    }
    try {
        store.save();
    } catch (e) {
        console.error("管理者データの保存に失敗:", e.message);
    }
}

function createSession(user) {
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { user: { id: user.id, name: user.name, role: user.role }, expires: Date.now() + SESSION_TTL });
    return token;
}

function getSession(token) {
    if (!token) return null;
    const s = sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) {
        sessions.delete(token);
        return null;
    }
    // 管理者がBANしたユーザーは、ログイン中でもすぐ締め出す
    if (s.user.role === "user") {
        const u = store.load().users.find((x) => x.id === s.user.id);
        if (u && u.banned) {
            sessions.delete(token);
            return null;
        }
    }
    return s;
}

// IPアドレスがBANされているか
function isIpBanned(ip) {
    const x = normIp(ip);
    if (!x) return false;
    return store.load().bans.some((b) => b.ip === x);
}

function revokeToken(token) {
    if (token) sessions.delete(token);
}

// そのユーザーのログインを全部取り消す(削除時など)
function revokeUser(userId) {
    for (const [token, s] of sessions) if (s.user.id === userId) sessions.delete(token);
}

// Cookie は JS から読めないように HttpOnly にする。
// 他サイトの iframe に埋め込まれても保持されるよう、HTTPS では SameSite=None; Secure (Partitioned 版も併せて付ける)
function setSessionCookie(req, res, token) {
    const base = `${COOKIE}=${token}; path=/; max-age=${SESSION_TTL / 1000}; HttpOnly`;
    if (!req.secure) {
        res.append("Set-Cookie", `${base}; SameSite=Lax`);
        return;
    }
    res.append("Set-Cookie", `${base}; SameSite=None; Secure`);
    res.append("Set-Cookie", `${base}; SameSite=None; Secure; Partitioned`);
}

function clearSessionCookie(req, res) {
    const base = `${COOKIE}=; path=/; max-age=0; HttpOnly`;
    res.append("Set-Cookie", `${base}; SameSite=Lax`);
    if (req.secure) {
        res.append("Set-Cookie", `${base}; SameSite=None; Secure`);
        res.append("Set-Cookie", `${base}; SameSite=None; Secure; Partitioned`);
    }
}

// リクエストにログイン情報を載せる (req.session / res.locals.user)
function sessionMiddleware(req, res, next) {
    const s = getSession(req.cookies && req.cookies[COOKIE]);
    req.session = s;
    res.locals.user = s ? s.user : null;
    next();
}

// ログイン失敗の回数制限(総当たり防止)
function tooManyAttempts(ip) {
    const a = attempts.get(ip);
    return !!a && a.resetAt > Date.now() && a.count >= ATTEMPT_MAX;
}
function recordFailure(ip) {
    const now = Date.now();
    let a = attempts.get(ip);
    if (!a || a.resetAt <= now) a = { count: 0, resetAt: now + ATTEMPT_WINDOW };
    a.count++;
    attempts.set(ip, a);
}
function clearAttempts(ip) {
    attempts.delete(ip);
}

// ===== リンク集からの自動ログイン(短時間・一回限りの入場チケット) =====
// チケット = base64url(JSON) + "." + base64url(HMAC-SHA256(LINKHUB_SECRET, 前半))
// JSON: { n: 表示名, uid: ユーザーID, exp: 期限(秒), j: 一意なID }
const LINKHUB_SECRET = process.env.LINKHUB_SECRET || "";
const usedTickets = new Map(); // jti -> 期限(ms)。一度使ったチケットは再利用させない

function verifyLinkTicket(token) {
    if (!LINKHUB_SECRET || typeof token !== "string") return null;
    const dot = token.indexOf(".");
    if (dot < 0) return null;
    const body = token.slice(0, dot);
    const expect = crypto.createHmac("sha256", LINKHUB_SECRET).update(body).digest();
    const got = Buffer.from(token.slice(dot + 1), "base64url");
    if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
    let p;
    try { p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch (e) { return null; }
    if (!p || typeof p.exp !== "number" || typeof p.j !== "string" || typeof p.n !== "string") return null;
    const now = Date.now();
    if (p.exp * 1000 < now || p.exp * 1000 > now + 120000) return null; // 期限切れ・未来すぎるものを拒否
    for (const [k, v] of usedTickets) if (v < now) usedTickets.delete(k);
    if (usedTickets.has(p.j)) return null;
    usedTickets.set(p.j, p.exp * 1000);
    return { id: "linkhub-" + String(p.uid || p.n).slice(0, 80), name: p.n.slice(0, 40) };
}

module.exports = {
    verifyLinkTicket,
    isIpBanned,
    normIp,
    recordVisit,
    EMOJI_POOL,
    CODE_MIN,
    CODE_MAX,
    parseCode,
    generateCode,
    hashCode,
    checkCode,
    findUserByCode,
    init,
    createSession,
    revokeToken,
    revokeUser,
    setSessionCookie,
    clearSessionCookie,
    sessionMiddleware,
    tooManyAttempts,
    recordFailure,
    clearAttempts,
    COOKIE,
};
