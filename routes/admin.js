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
const REASON_MAX = 40;
const ANNOUNCE_TEXT_MAX = 500;
const ANNOUNCE_LINES_MAX = 20;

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

// 画面に必要なデータをまとめて返す
router.get("/api/state", (req, res) => {
    const s = store.load();
    const bannedIps = new Set(s.bans.map((b) => b.ip));
    const visitors = Object.values(s.visitors)
        .map((v) => ({
            ip: v.ip,
            name: v.name || "",
            firstSeen: v.firstSeen,
            lastSeen: v.lastSeen,
            count: v.count,
            hiddenLinks: v.hiddenLinks || [],
            banned: bannedIps.has(v.ip),
        }))
        .sort((a, b) => b.lastSeen - a.lastSeen);
    res.json({
        users: visitors, // 画面では「アクセスしたIP」の一覧として使う
        links: s.links,
        bans: s.bans,
        announcement: s.announcement,
        notice: s.notice,
        help: s.help,
        me: req.session.user,
    });
});

// ----- IPに名前を付ける -----
router.put("/api/visitors/:ip/name", (req, res) => {
    const s = store.load();
    const v = s.visitors[auth.normIp(req.params.ip)];
    if (!v) return res.status(404).json({ error: "見つかりません" });
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (Array.from(name).length > NAME_MAX) return res.status(400).json({ error: `名前は${NAME_MAX}文字までです` });
    v.name = name;
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- IPごとのリンク表示 (hidden = 見せないリンクのID一覧) -----
router.put("/api/visitors/:ip/hidden-links", (req, res) => {
    const s = store.load();
    const v = s.visitors[auth.normIp(req.params.ip)];
    if (!v) return res.status(404).json({ error: "見つかりません" });
    if (!Array.isArray(req.body.hidden)) return res.status(400).json({ error: "形式が正しくありません" });
    const valid = new Set(s.links.map((l) => l.id));
    v.hiddenLinks = [...new Set(req.body.hidden.filter((id) => typeof id === "string" && valid.has(id)))];
    if (!trySave(res)) return;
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
    Object.values(s.visitors).forEach((v) => {
        if (v.hiddenLinks) v.hiddenLinks = v.hiddenLinks.filter((id) => id !== req.params.id);
    });
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- IPアドレスBAN -----
router.post("/api/bans", (req, res) => {
    const s = store.load();
    const ip = auth.normIp(typeof req.body.ip === "string" ? req.body.ip : "");
    if (!net.isIP(ip)) return res.status(400).json({ error: "IPアドレスの形式が正しくありません" });
    if (ip === auth.normIp(req.ip)) return res.status(400).json({ error: "自分が今使っているIPはBANできません" });
    const reason = typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, REASON_MAX) : "";
    if (!s.bans.some((b) => b.ip === ip)) s.bans.push({ ip, reason, createdAt: Date.now() });
    if (!trySave(res)) return;
    res.status(201).json({ ok: true });
});

router.delete("/api/bans/:ip", (req, res) => {
    const s = store.load();
    const ip = auth.normIp(req.params.ip);
    s.bans = s.bans.filter((b) => b.ip !== ip);
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- お知らせポップアップ (ON のとき、トップページで文面を表示) -----
router.put("/api/announcement", (req, res) => {
    const enabled = req.body.enabled === true;
    const text = typeof req.body.text === "string" ? req.body.text.replace(/\r\n/g, "\n").trim() : "";
    if (Array.from(text).length > ANNOUNCE_TEXT_MAX) return res.status(400).json({ error: `文面は${ANNOUNCE_TEXT_MAX}文字までです` });
    if (text.split("\n").length > ANNOUNCE_LINES_MAX) return res.status(400).json({ error: `文面は${ANNOUNCE_LINES_MAX}行までです` });
    if (enabled && !text) return res.status(400).json({ error: "ONにするには文面を入力してください" });
    const s = store.load();
    s.announcement = { enabled, text, updatedAt: Date.now() };
    if (!trySave(res)) return;
    res.json({ ok: true, announcement: s.announcement });
});

// ----- お知らせ (ログイン画面に表示、1行1項目) -----
router.put("/api/notice", (req, res) => {
    const lines = req.body.lines;
    if (!Array.isArray(lines)) return res.status(400).json({ error: "形式が正しくありません" });
    const clean = lines.map((l) => (typeof l === "string" ? l.trim() : "")).filter(Boolean);
    if (clean.length > NOTICE_LINES_MAX) return res.status(400).json({ error: `お知らせは${NOTICE_LINES_MAX}行までです` });
    if (clean.some((l) => Array.from(l).length > NOTICE_LINE_MAX)) {
        return res.status(400).json({ error: `1行は${NOTICE_LINE_MAX}文字までです` });
    }
    store.load().notice = clean;
    if (!trySave(res)) return;
    res.json({ ok: true });
});

// ----- ヘルプ (項目ごとに 見出し + 本文(HTML可)) -----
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
    if (!trySave(res)) return;
    res.json({ ok: true });
});

module.exports = router;
