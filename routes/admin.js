"use strict";
const express = require("express");
const crypto = require("crypto");
const net = require("net");
const router = express.Router();
const store = require("../server/store");
const auth = require("../server/auth");

const NAME_MAX = 20;
const NOTICE_LINE_MAX = 200;
const NOTICE_LINES_MAX = 30;
const HELP_ITEMS_MAX = 100;
const HELP_TITLE_MAX = 100;
const HELP_BODY_MAX = 50000;
const LINK_MAX = 100;
const LINK_TITLE_MAX = 40;
const LINK_URL_MAX = 2000;

// 保存に失敗したら 500 を返す
function trySave(res) {
    try {
        store.save();
        return true;
    } catch (e) {
        res.status(500).json({ error: "保存に失敗しました" });
        return false;
    }
}

// 管理者以外は入れない
router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.session && req.session.user.role === "admin") return next();
    if (req.path.startsWith("/api/")) return res.status(403).json({ error: "forbidden" });
    return res.status(403).render("error.ejs", { title: "403 Forbidden", content: "管理者のみが利用できます。" });
});

router.get("/", (req, res) => {
    res.render("admin/home", {
        emojiPool: auth.EMOJI_POOL,
        codeMin: auth.CODE_MIN,
        codeMax: auth.CODE_MAX,
    });
});

router.get("/api/state", (req, res) => {
    const s = store.load();
    res.json({
        users: s.users.map((u) => ({
            id: u.id,
            name: u.name,
            role: u.role,
            createdAt: u.createdAt,
            banned: !!u.banned,
            hiddenLinks: u.hiddenLinks || [],
            lastIp: u.lastIp || "",
        })),
        links: s.links,
        bans: s.bans,
        notice: s.notice,
        help: s.help,
        me: req.session.user,
    });
});

// ユーザー作成 (名前 + 数字コード)
router.post("/api/users", (req, res) => {
    const s = store.load();
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!name || Array.from(name).length > NAME_MAX) {
        return res.status(400).json({ error: `名前は1〜${NAME_MAX}文字で入力してください` });
    }
    const code = auth.parseCode(req.body.code);
    if (!code) {
        return res.status(400).json({ error: `コードは数字を${auth.CODE_MIN}桁で入力してください` });
    }
    if (auth.findUserByCode(code)) {
        return res.status(409).json({ error: "同じコードのユーザーがすでにいます。別のコードにしてください" });
    }
    s.users.push({
        id: crypto.randomUUID(),
        name,
        role: "user",
        code: auth.hashCode(code),
        createdAt: Date.now(),
    });
    try {
        store.save();
    } catch (e) {
        return res.status(500).json({ error: "保存に失敗しました" });
    }
    res.status(201).json({ ok: true });
});

// ユーザー削除 (管理者アカウントは消せない)
router.delete("/api/users/:id", (req, res) => {
    const s = store.load();
    const idx = s.users.findIndex((u) => u.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: "見つかりません" });
    if (s.users[idx].role === "admin") return res.status(400).json({ error: "管理者は削除できません" });
    s.users.splice(idx, 1);
    auth.revokeUser(req.params.id);
    try {
        store.save();
    } catch (e) {
        return res.status(500).json({ error: "保存に失敗しました" });
    }
    res.json({ ok: true });
});

// ログイン画面のお知らせ (1行1項目)
router.put("/api/notice", (req, res) => {
    const lines = req.body.lines;
    if (!Array.isArray(lines)) return res.status(400).json({ error: "形式が正しくありません" });
    const clean = lines.map((l) => (typeof l === "string" ? l.trim() : "")).filter(Boolean);
    if (clean.length > NOTICE_LINES_MAX) return res.status(400).json({ error: `お知らせは${NOTICE_LINES_MAX}行までです` });
    if (clean.some((l) => Array.from(l).length > NOTICE_LINE_MAX)) {
        return res.status(400).json({ error: `1行は${NOTICE_LINE_MAX}文字までです` });
    }
    store.load().notice = clean;
    try {
        store.save();
    } catch (e) {
        return res.status(500).json({ error: "保存に失敗しました" });
    }
    res.json({ ok: true });
});

// ヘルプ (項目ごとに 見出し + 本文(HTML可))
router.put("/api/help", (req, res) => {
    const items = req.body.items;
    if (!Array.isArray(items)) return res.status(400).json({ error: "形式が正しくありません" });
    if (items.length > HELP_ITEMS_MAX) return res.status(400).json({ error: `項目は${HELP_ITEMS_MAX}個までです` });
    const clean = [];
    for (const it of items) {
        const title = it && typeof it.title === "string" ? it.title.trim() : "";
        const body = it && typeof it.body === "string" ? it.body : "";
        if (!title) return res.status(400).json({ error: "見出しが空の項目があります" });
        if (Array.from(title).length > HELP_TITLE_MAX) return res.status(400).json({ error: `見出しは${HELP_TITLE_MAX}文字までです` });
        if (body.length > HELP_BODY_MAX) return res.status(400).json({ error: "本文が長すぎます" });
        clean.push({ title, body });
    }
    store.load().help = clean;
    try {
        store.save();
    } catch (e) {
        return res.status(500).json({ error: "保存に失敗しました" });
    }
    res.json({ ok: true });
});

// ----- ホームのリンク -----
router.post("/api/links", (req, res) => {
    const s = store.load();
    const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
    if (!title || Array.from(title).length > LINK_TITLE_MAX) {
        return res.status(400).json({ error: `リンク名は1〜${LINK_TITLE_MAX}文字で入力してください` });
    }
    const raw = typeof req.body.url === "string" ? req.body.url.trim() : "";
    if (raw.length > LINK_URL_MAX) return res.status(400).json({ error: "URLが長すぎます" });
    let url;
    try {
        url = new URL(raw);
    } catch (e) {
        return res.status(400).json({ error: "URLの形式が正しくありません（https:// から入力してください）" });
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        return res.status(400).json({ error: "URLは http:// か https:// で始めてください" });
    }
    if (s.links.length >= LINK_MAX) return res.status(400).json({ error: `リンクは${LINK_MAX}個までです` });
    s.links.push({ id: crypto.randomUUID(), title, url: url.href, createdAt: Date.now() });
    if (!trySave(res)) return;
    res.status(201).json({ ok: true });
});

router.delete("/api/links/:id", (req, res) => {
    const s = store.load();
    const idx = s.links.findIndex((l) => l.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: "見つかりません" });
    s.links.splice(idx, 1);
    s.users.forEach((u) => {
        if (u.hiddenLinks) u.hiddenLinks = u.hiddenLinks.filter((id) => id !== req.params.id);
    });
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- ユーザーごとのリンク表示 (hidden = 見せないリンクのID一覧) -----
router.put("/api/users/:id/hidden-links", (req, res) => {
    const s = store.load();
    const u = s.users.find((x) => x.id === req.params.id && x.role === "user");
    if (!u) return res.status(404).json({ error: "見つかりません" });
    if (!Array.isArray(req.body.hidden)) return res.status(400).json({ error: "形式が正しくありません" });
    const valid = new Set(s.links.map((l) => l.id));
    u.hiddenLinks = [...new Set(req.body.hidden.filter((id) => typeof id === "string" && valid.has(id)))];
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- ユーザーBAN (ログイン停止・すぐにログアウト) -----
router.put("/api/users/:id/ban", (req, res) => {
    const s = store.load();
    const u = s.users.find((x) => x.id === req.params.id);
    if (!u) return res.status(404).json({ error: "見つかりません" });
    if (u.role === "admin") return res.status(400).json({ error: "管理者はBANできません" });
    u.banned = req.body.banned === true;
    if (u.banned) auth.revokeUser(u.id);
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- IPアドレスBAN -----
router.post("/api/bans", (req, res) => {
    const s = store.load();
    const ip = typeof req.body.ip === "string" ? req.body.ip.trim() : "";
    if (!net.isIP(ip)) return res.status(400).json({ error: "IPアドレスの形式が正しくありません" });
    if (ip === req.ip) return res.status(400).json({ error: "自分が今使っているIPはBANできません" });
    const reason = typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, 40) : "";
    if (!s.bans.some((b) => b.ip === ip)) s.bans.push({ ip, reason, createdAt: Date.now() });
    if (!trySave(res)) return;
    res.status(201).json({ ok: true });
});

router.delete("/api/bans/:ip", (req, res) => {
    const s = store.load();
    s.bans = s.bans.filter((b) => b.ip !== req.params.ip);
    if (!trySave(res)) return;
    res.json({ ok: true });
});

module.exports = router;
