"use strict";
const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const store = require("../server/store");
const auth = require("../server/auth");

const NAME_MAX = 20;
const NOTICE_LINE_MAX = 200;
const NOTICE_LINES_MAX = 30;
const HELP_ITEMS_MAX = 100;
const HELP_TITLE_MAX = 100;
const HELP_BODY_MAX = 50000;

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
        users: s.users.map((u) => ({ id: u.id, name: u.name, role: u.role, createdAt: u.createdAt })),
        notice: s.notice,
        help: s.help,
        me: req.session.user,
    });
});

// ユーザー作成 (名前 + 絵文字コード)
router.post("/api/users", (req, res) => {
    const s = store.load();
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!name || Array.from(name).length > NAME_MAX) {
        return res.status(400).json({ error: `名前は1〜${NAME_MAX}文字で入力してください` });
    }
    const code = auth.parseCode(req.body.code);
    if (!code) {
        return res.status(400).json({ error: `コードは絵文字を${auth.CODE_MIN}〜${auth.CODE_MAX}個選んでください` });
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

module.exports = router;
