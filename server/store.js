"use strict";
// 管理者が編集するデータ(ユーザー・ログイン画面のお知らせ・ヘルプ)を JSON ファイルに保存する。
// 保存先は環境変数 DATA_DIR (省略時は プロジェクト直下の data/)。VPS ではこのフォルダを消さないこと。
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "store.json");
const DEFAULT_NOTICE = require("./default-notice.json");
const DEFAULT_HELP = require("./default-help.json");

let state = null;

function load() {
    if (state) return state;
    try {
        state = JSON.parse(fs.readFileSync(FILE, "utf8"));
    } catch (e) {
        if (e.code !== "ENOENT") console.error("store.json の読み込みに失敗:", e.message);
        state = {};
    }
    if (!Array.isArray(state.users)) state.users = [];
    if (!Array.isArray(state.links)) state.links = []; // ホームに表示するリンク
    if (!Array.isArray(state.bans)) state.bans = [];   // IPアドレスBAN
    if (!state.visitors || typeof state.visitors !== "object" || Array.isArray(state.visitors)) state.visitors = {}; // 訪問したIP
    if (!state.announcement || typeof state.announcement !== "object") state.announcement = { enabled: false, text: "", updatedAt: 0 }; // お知らせポップアップ
    if (!Array.isArray(state.notice)) state.notice = DEFAULT_NOTICE.slice();
    if (!Array.isArray(state.help)) state.help = DEFAULT_HELP.map((i) => ({ ...i }));
    return state;
}

function save() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(load(), null, 2), "utf8");
    fs.renameSync(tmp, FILE); // 書き込み途中で壊れないように、一時ファイルから置き換える
}

module.exports = { load, save, DEFAULT_HELP, DEFAULT_NOTICE };
