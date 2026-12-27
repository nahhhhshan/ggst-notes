/* GitHub Pages 版の保存先（Firebase）。ggst_notes.html は Claude のページの保存の仕組み（window.claude.use("user"/"db")）を
 * 使って書かれているので、同じ形の窓口を Firebase で作って差し込む。ページ本体のコードはほぼそのまま動く。
 *
 * Firebase は GGST 専用のプロジェクト ggst-memo（設定は config.js）。データは全部 apps/ggst/ の下に置く:
 *   apps/ggst/shared/<キャラ>（/setups, /history） … みんなのメモ（読むのはサインインした人、書くのは持ち主と編集者）
 *   apps/ggst/mains/<uid>    … 使用キャラ（本人だけ書ける）
 *   apps/ggst/profiles/<uid> … 表示名とアイコン（本人だけ書ける。ほかの人の一覧に出すため）
 *   apps/ggst/meta/owner     … 持ち主の uid（最初に「持ち主として登録」した人。あとから変えられない）
 *   apps/ggst/editors/<uid>  … 編集者（持ち主が作った招待リンクから本人が登録する）
 *   apps/ggst/invites/<code> … 招待リンク（持ち主だけが作る・消す。7日で無効）
 * サインインは Google。サインインしていない人は匿名で入り、見るだけ。決まりは firestore.rules。 */
(function(){
  const ROOT = "apps/ggst/";
  const cfg = window.FIREBASE_CONFIG || {};
  const $ = s => document.querySelector(s);
  const esc = t => String(t == null ? "" : t).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  let app, auth, fs, me = null, isGoogle = false, owner = null, editor = false;
  const inviteCode = (location.hash.match(/invite=([a-z0-9]{16,64})/) || [])[1] || null;
  let acctMsg = "";

  function box(){ return $("#acct"); }
  function newCode(){ const a = new Uint8Array(18); crypto.getRandomValues(a); return Array.from(a, b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join(""); }
  function dropInviteHash(){ history.replaceState(null, "", location.pathname + location.search); }

  async function signIn(){
    try { await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()); location.reload(); }
    catch(e){ if (e && e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") { acctMsg = "サインインできませんでした（" + (e.code || e.message) + "）"; renderAcct(); } }
  }
  async function signOut(){ await auth.signOut(); location.reload(); }

  // サイドバーの「アカウント」欄
  function renderAcct(){
    const b = box(); if (!b) return;
    let h = "";
    if (!auth) h = '<span class="am">保存先（Firebase）につながりません</span>';
    else if (!isGoogle) {
      h = (inviteCode ? '<span class="am"><b>編集者として招待されています。</b>Google でサインインすると登録されます。</span>'
                      : '<span class="am">メモは見るだけです。Google でサインインすると、使用キャラをみんなに見せられます。</span>')
        + '<button type="button" class="btn" data-a="in">Google でサインイン</button>';
    } else {
      const role = owner === me.uid ? "持ち主" : editor ? "編集者" : "見るだけ";
      h = '<span class="am">' + (me.photoURL ? '<img class="aav" alt="" referrerpolicy="no-referrer" src="' + esc(me.photoURL) + '">' : "")
        + esc(me.displayName || "サインイン中") + '（' + role + '）</span>'
        + '<button type="button" class="btn" data-a="out">サインアウト</button>';
      if (!owner) h += '<button type="button" class="btn" data-a="claim">このページの持ち主として登録</button>';
      if (owner === me.uid) h += '<button type="button" class="btn" data-a="members">編集者の招待・管理</button>';
      if (owner && owner !== me.uid && !editor) h += '<span class="am sub">使用キャラは登録できます。メモを書くには、持ち主から招待リンクをもらってください。</span>';
    }
    if (acctMsg) h += '<span class="am warn">' + esc(acctMsg) + '</span>';
    b.innerHTML = h + '<div id="members" hidden></div>';
    b.onclick = e => {
      const a = e.target.closest("[data-a]"); if (!a) return;
      ({in: signIn, out: signOut, claim, members: toggleMembers, invite: makeInvite, copy: () => copyText(a.dataset.v),
        rmInv: () => rmInvite(a.dataset.v), rmEd: () => rmEditor(a.dataset.v)})[a.dataset.a]?.();
    };
  }
  async function claim(){
    try { await fs.doc(ROOT + "meta/owner").set({uid: me.uid, at: firebase.firestore.FieldValue.serverTimestamp()}); location.reload(); }
    catch(e){ acctMsg = "登録できませんでした（" + (e.code || e.message) + "）。すでにほかの人が持ち主かもしれません"; renderAcct(); }
  }
  function copyText(t){ navigator.clipboard?.writeText(t).then(() => { acctMsg = "リンクをコピーしました"; renderAcct(); toggleMembers(true); }, () => {}); }
  async function toggleMembers(force){
    const m = $("#members"); if (!m) return;
    if (force !== true && !m.hidden) { m.hidden = true; return; }
    m.hidden = false; m.innerHTML = '<span class="am">読み込み中…</span>';
    try {
      const [inv, eds] = await Promise.all([fs.collection(ROOT + "invites").get(), fs.collection(ROOT + "editors").get()]);
      const base = location.origin + location.pathname;
      let h = '<div class="mh">編集者</div>';
      h += eds.empty ? '<span class="am sub">まだいません</span>' : eds.docs.map(d => '<div class="mrow"><span>' + esc(d.data().name || d.id) + '</span><button type="button" class="btn sm" data-a="rmEd" data-v="' + esc(d.id) + '">外す</button></div>').join("");
      h += '<div class="mh">招待リンク（7日間有効・何人でも使える）</div>';
      h += inv.docs.map(d => { const u = base + "#invite=" + d.id; const at = d.data().at && d.data().at.toDate ? d.data().at.toDate().toLocaleDateString("ja-JP") : "";
        return '<div class="mrow"><input readonly value="' + esc(u) + '" onclick="this.select()"><button type="button" class="btn sm" data-a="copy" data-v="' + esc(u) + '">コピー</button><button type="button" class="btn sm" data-a="rmInv" data-v="' + esc(d.id) + '" title="' + esc(at) + ' に作成">消す</button></div>'; }).join("");
      h += '<button type="button" class="btn sm" data-a="invite">招待リンクを作る</button>';
      m.innerHTML = h;
    } catch(e){ m.innerHTML = '<span class="am warn">読み込めませんでした（' + esc(e.code || e.message) + '）</span>'; }
  }
  async function makeInvite(){ try { await fs.doc(ROOT + "invites/" + newCode()).set({by: me.uid, at: firebase.firestore.FieldValue.serverTimestamp()}); toggleMembers(true); } catch(e){ acctMsg = "作れませんでした（" + (e.code || e.message) + "）"; renderAcct(); } }
  async function rmInvite(id){ try { await fs.doc(ROOT + "invites/" + id).delete(); } catch(e){} toggleMembers(true); }
  async function rmEditor(id){ if (!confirm("この人を編集者から外しますか？")) return; try { await fs.doc(ROOT + "editors/" + id).delete(); } catch(e){} toggleMembers(true); }

  // 起動: サインイン状態を確かめ、持ち主・編集者かを調べ、招待リンクで来たなら編集者に登録する
  const ready = (async () => {
    if (!cfg.apiKey || typeof firebase === "undefined") return false;
    app = firebase.initializeApp(cfg, "ggst-notes");
    auth = app.auth(); fs = app.firestore();
    let u = await new Promise(res => { const un = auth.onAuthStateChanged(x => { un(); res(x); }); });
    if (!u) { await auth.signInAnonymously(); u = auth.currentUser; }
    me = u; isGoogle = !!u && !u.isAnonymous && u.providerData.some(p => p.providerId === "google.com");
    try { const o = await fs.doc(ROOT + "meta/owner").get(); owner = o.exists ? o.data().uid : null; } catch(e){ owner = null; }
    if (isGoogle) {
      fs.doc(ROOT + "profiles/" + u.uid).set({name: String(u.displayName || "").slice(0, 40), avatarUrl: String(u.photoURL || "").slice(0, 500), updated: Date.now()}).catch(() => {});
      try { editor = owner === u.uid || (await fs.doc(ROOT + "editors/" + u.uid).get()).exists; } catch(e){ editor = false; }
      if (inviteCode && !editor && owner !== u.uid) {
        try { await fs.doc(ROOT + "editors/" + u.uid).set({name: String(u.displayName || "").slice(0, 40), invite: inviteCode, at: firebase.firestore.FieldValue.serverTimestamp()}); editor = true; acctMsg = "編集者として登録しました"; }
        catch(e){ acctMsg = "招待リンクが使えませんでした（期限切れか、消されています）"; }
      }
      if (inviteCode) dropInviteHash();
    }
    return true;
  })().catch(e => { console.error(e); acctMsg = "保存先につながりません（" + (e.code || e.message) + "）"; auth = null; return false; })
     .then(ok => { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderAcct); else renderAcct(); return ok; });

  const userApi = {
    id: async () => isGoogle ? me.uid : null,
    get canShareMains(){ return isGoogle; },   // 編集者でなくても、サインインしていれば自分の使用キャラは保存できる（firestore.rules の mains）
    can: async () => isGoogle && (editor || owner === me.uid),
    get isOwner(){ return isGoogle && owner === me.uid; },
    me: async () => ({name: me.displayName || "", avatarUrl: me.photoURL || ""}),
    profiles: async ids => {
      const out = {};
      await Promise.all(ids.map(id => fs.doc(ROOT + "profiles/" + id).get().then(d => { if (d.exists) out[id] = d.data(); }, () => {})));
      return out;
    },
  };
  const dbApi = {
    mergeSet: true,   // set(…, {merge:true}) で入れ子の中身を混ぜられる
    collection: p => fs.collection(ROOT + p),
    doc: p => fs.doc(ROOT + p),
  };
  window.claude = {
    use: async name => {
      const ok = await ready;
      if (!ok) return null;
      if (name === "user") return userApi;
      if (name === "db") return dbApi;
      return null;   // downloads などは無し（ページ側が普通のダウンロードに切り替える）
    },
  };
})();
