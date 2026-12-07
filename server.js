"use strict";
const express = require("express");
const path = require("path");
const compression = require("compression");
const bodyParser = require("body-parser");
const serverYt = require("./server/youtube.js");
const cookieParser = require("cookie-parser");
const auth = require("./server/auth.js");
const store = require("./server/store.js");

const app = express();

app.set("trust proxy", 1);
// IPアドレスBAN: BANされたIPは、ログイン画面を含むすべての画面・ファイルが使えない
app.use((req, res, next) => {
    if (!auth.isIpBanned(req.ip)) return next();
    res.set("Cache-Control", "no-store");
    return res.status(403).send("このIPアドレスからは利用できません。");
});
app.use(compression());
app.use(express.static(path.join(__dirname, "public")));
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json({ limit: "1mb" }));

// ② ログインなしで開けるページ。
//    public 配下のファイル(css/js/robots.txt など)は上の express.static が先に返すので、ここに来るのは /login だけ。
const PUBLIC_PATHS = new Set(["/login", "/login/", "/favicon.ico"]);
// ログイン前に使う API (絵文字コードの送信・ゲストログイン)
const PUBLIC_API_PATHS = new Set(["/login/api/login", "/login/api/guest", "/sso/linkhub"]);

function isPublicPath(p) {
    if (PUBLIC_API_PATHS.has(p)) return true;
    // 末尾スラッシュや大文字小文字の揺れ(/Login)でもログイン画面を開けるようにする
    return PUBLIC_PATHS.has(p) || PUBLIC_PATHS.has(p.toLowerCase()) || p.toLowerCase().replace(/\/+$/, "") === "/login";
}

// 他のサイトからの呼び出しを拒否する (他サイトのJavaScript、画像・フォーム送信など)。
// 他サイトからの「ページ移動」(リンクで開く・iframeに埋め込む。どちらもGET)だけは許可する。
// CORSは使わないので、他サイトのJavaScriptはこのサイトの中身を読めない。
function isCrossSite(req) {
    const site = req.get("sec-fetch-site");
    if (site) return site === "cross-site";
    const origin = req.get("origin"); // Sec-Fetch-* を送らない古いブラウザ向けの確認
    if (!origin) return false;
    try { return new URL(origin).host !== req.get("host"); } catch (e) { return true; }
}
app.use((req, res, next) => {
    // ログイン画面と public 配下は、他サイトからのリンク・iframe でも開けるようにする
    // (ここを塞ぐと、ログインしていない人が /login すら開けず 403 forbidden になる)
    if (isPublicPath(req.path)) return next();
    const dest = req.get("sec-fetch-dest");
    const isPage = req.get("sec-fetch-mode") === "navigate" && (dest === "document" || dest === "iframe" || dest === "frame") && (req.method === "GET" || req.method === "HEAD");
    if (isCrossSite(req) && !isPage) return res.status(403).json({ error: "forbidden" });
    next();
});
app.set("trust proxy", 1);
app.use(cookieParser());
app.use(auth.sessionMiddleware); // req.session(ログイン中のユーザー) を用意する

// 「アドレスバーで開いた」「リンクをクリックした」など、画面を表示するためのリクエストかどうか
function isPageNavigation(req) {
    if (req.get("sec-fetch-mode") === "navigate") return true; // ブラウザのページ移動
    const dest = req.get("sec-fetch-dest");
    if (dest === "document" || dest === "iframe" || dest === "frame") return true; // iframe 埋め込み
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    if (req.get("x-requested-with") === "XMLHttpRequest") return false; // 古い fetch ライブラリ
    // Sec-Fetch-* を送らない環境(古いブラウザ・bot・curl)は Accept で判断する。
    // "*/*" はページ移動とも API とも取れるので、API 扱い(401)にする
    return /\btext\/html\b/i.test(req.get("accept") || "");
}

// ① ログイン確認: 上の express.static が返す public 配下のファイルと /login だけは、ログインなしで使える。
//    それ以外はすべてログインが必要で、未ログインなら /login へ飛ばす。
app.use((req, res, next) => {
    if (isPublicPath(req.path)) return next();
    if (req.session) return next();

    // リダイレクトや 401 をブラウザ/CDN にキャッシュさせない
    res.set("Cache-Control", "no-store");

    // 画面内の通信(fetch・画像・API)には 401 を返す (リダイレクトすると HTML が返って JSON 解析で壊れるため)
    if (!isPageNavigation(req)) return res.status(401).json({ error: "login required" });

    // ページを見ようとしている場合は /login へ (ログイン画面側は一切変更しない)
    res.redirect(302, "/login");
});

// ホームに表示するリンク: 管理者は全部、ユーザーは非表示に指定されたものを除く、ゲストは全部
function visibleLinksFor(session) {
    const s = store.load();
    const me = session && session.user ? s.users.find((u) => u.id === session.user.id) : null;
    const hidden = me && me.role === "user" ? (me.hiddenLinks || []) : [];
    return s.links.filter((l) => !hidden.includes(l.id));
}

app.get('/', (req, res) => {
  if (req.query.r === 'y') {
    res.render("home/index", { links: visibleLinksFor(req.session) });
  } else {
    res.redirect('/wkt');
  }
});

app.get('/app', (req, res) => {
  res.render("app/list");
});

app.use("/wkt", require("./routes/wakametube"));
app.use("/game", require("./routes/game"));
app.use("/tools", require("./routes/tools"));
app.use("/other", require("./routes/other"));
app.use("/wakams", require("./routes/music"));
app.use("/blog", require("./routes/blog"));

app.get('/login', (req, res) => {
    res.render('home/login', {
        notice: store.load().notice,
        emojiPool: auth.EMOJI_POOL,
        codeMin: auth.CODE_MIN,
        codeMax: auth.CODE_MAX,
    });
});

// 絵文字コードでログイン (ユーザー or 管理者)
app.post('/login/api/login', (req, res) => {
    res.set("Cache-Control", "no-store");
    const ip = req.ip;
    if (auth.tooManyAttempts(ip)) {
        return res.status(429).json({ error: "試行回数が多すぎます。しばらく待ってから再度お試しください。" });
    }
    const code = auth.parseCode(req.body && req.body.code);
    const user = code ? auth.findUserByCode(code) : null;
    if (user && user.banned) return res.status(403).json({ error: "banned" });
    if (!user) {
        auth.recordFailure(ip);
        return res.status(401).json({ error: "invalid" });
    }
    auth.clearAttempts(ip);
    user.lastIp = ip; // 管理画面から「このIPをBAN」するために記録
    try { store.save(); } catch (e) {}
    const token = auth.createSession({ id: user.id, name: user.name, role: user.role });
    auth.setSessionCookie(req, res, token);
    res.json({ ok: true, role: user.role });
});

// ゲストとしてログイン (従来どおりパスワードなし)
app.post('/login/api/guest', (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = auth.createSession({ id: "guest-" + Math.random().toString(36).slice(2), name: "ゲスト", role: "guest" });
    auth.setSessionCookie(req, res, token);
    res.json({ ok: true, role: "guest" });
});

// リンク集から来た人を、チケットでそのままログインさせる
app.get('/sso/linkhub', (req, res) => {
    res.set("Cache-Control", "no-store");
    const who = auth.verifyLinkTicket(req.query.t);
    if (!who) {
        return res.status(403).render("error.ejs", {
            title: "403 Forbidden",
            content: "リンク集からのログインの期限が切れたか、無効です。リンク集から開き直してください。",
        });
    }
    const token = auth.createSession({ id: who.id, name: who.name, role: "user" });
    auth.setSessionCookie(req, res, token);
    res.redirect(302, "/wkt");
});

app.post('/logout', (req, res) => {
    res.set("Cache-Control", "no-store");
    auth.revokeToken(req.cookies && req.cookies[auth.COOKIE]);
    auth.clearSessionCookie(req, res);
    res.json({ ok: true });
});

app.use("/admin", require("./routes/admin"));

app.get('/watch', (req, res) => {
  const videoId = req.query.v;
  if (videoId) {
    res.redirect(`/wkt/watch/${videoId}`);
  } else {
    res.redirect(`/wkt/trend`);
  }
});
app.get('/channel/:id', (req, res) => {
  const id = req.params.id;
    res.redirect(`/wkt/c/${id}`);
});
app.get('/channel/:id/join', (req, res) => {
  const id = req.params.id;
  res.redirect(`/wkt/c/${id}`);
});
app.get('/hashtag/:des', (req, res) => {
  const des = req.params.des;
  res.redirect(`/wkt/s?q=${des}`);
});

app.use("/sandbox", require("./routes/sandbox"));

app.use((req, res) => {
  res.status(404).render("error.ejs", {
    title: "404 Not found",
    content: "そのページは存在しません。",
  });
});
app.on("error", console.error);

// 起動と同時にYouTubeクライアントの準備を始めておく(ここでは待たない)。
// アクセスが来たときは server/youtube.js 側が「準備が終わるまで待つ」ので、
// 準備中のアクセスで失敗することはない。
function warmUpYouTube() {
  serverYt.getClient()
    .then(() => console.log("YouTube client initialized successfully"))
    .catch((e) => {
      console.error("YouTube client initialization failed:", e.message, "cause:", e.cause);
      if (require.main === module) {
        // 常駐サーバー(Render/Railwayなど)では、30秒後に準備をやり直す
        console.log("Retrying YouTube client initialization in 30s...");
        setTimeout(warmUpYouTube, 30000);
      }
      // サーバーレス(Vercel/Netlify)では、次のアクセス時に自動でやり直される
    });
}

process.on("unhandledRejection", console.error);
auth.init();
warmUpYouTube();

module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 5000;

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on ${PORT}`);
  });
}
